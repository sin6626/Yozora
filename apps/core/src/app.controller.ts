import { Get, HttpCode, Post, UseInterceptors } from '@nestjs/common'
import { ApiController } from '~/common/decorators/api-controller.decorator'
import { Auth } from '~/common/decorators/auth.decorator'
import { BizException } from '~/common/exceptions/biz.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { InjectModel } from '~/transformers/model.transformer'
import { PKG } from '~/utils/pkg.util'
import dayjs from 'dayjs'
import { HttpCache } from './common/decorators/cache.decorator'
import { HTTPDecorators } from './common/decorators/http.decorator'
import { IpLocation } from './common/decorators/ip.decorator'
import type { IpRecord } from './common/decorators/ip.decorator'
import { AllowAllCorsInterceptor } from './common/interceptors/allow-all-cors.interceptor'
import { RedisKeys } from './constants/cache.constant'
import { OptionModel } from './modules/configs/configs.model'
import { RedisService } from './processors/redis/redis.service'
import { getRedisKey } from './utils/redis.util'

@ApiController()
export class AppController {
  constructor(
    private readonly redisService: RedisService,
    @InjectModel(OptionModel)
    private readonly optionModel: MongooseModel<OptionModel>,
  ) {}

  @Get('/uptime')
  @HttpCache.disable
  @HTTPDecorators.Bypass
  async getUptime() {
    const ts = (process.uptime() * 1000) | 0
    return {
      timestamp: ts,
      humanize: dayjs.duration(ts).locale('en').humanize(),
    }
  }

  @UseInterceptors(AllowAllCorsInterceptor)
  @Get(['/', '/info'])
  async appInfo() {
    return {
      name: PKG.name,
      author: PKG.author,
      version: isDev ? 'dev' : String(PKG.version),
      homepage: PKG.homepage,
      issues: PKG.issues,
    }
  }

  @Get('/ping')
  @UseInterceptors(AllowAllCorsInterceptor)
  ping(): 'pong' {
    return 'pong'
  }

  @Post('/like_this')
  @HttpCache.disable
  @HttpCode(204)
  async likeThis(@IpLocation() { ip }: IpRecord) {
    if (!ip) {
      throw new BizException(ErrorCodeEnum.CannotGetIp)
    }
    const redis = this.redisService.getClient()
    const likeKey = getRedisKey(RedisKeys.LikeSite)

    // 原子去重：仅 SADD 返回 1 时才执行计数自增；重复返回标准 12003 业务码；写库失败回滚 SREM 并透传真实 5xx 错误。
    const added = await redis.sadd(likeKey, ip)
    if (added === 0) {
      throw new BizException(ErrorCodeEnum.AlreadySupported, '一天一次就够啦')
    }

    try {
      await this.optionModel.updateOne(
        {
          name: 'like',
        },
        {
          $inc: {
            value: 1,
          },
        },
        { upsert: true },
      )
    } catch (error) {
      await redis.srem(likeKey, ip).catch(() => {})
      throw error
    }
  }

  @Get('/like_this')
  @HttpCache.disable
  async getLikeNumber() {
    const doc = await this.optionModel.findOne({ name: 'like' }).lean()
    return doc ? doc.value : 0
  }

  @Get('/clean_catch')
  @HttpCache.disable
  @Auth()
  async cleanCatch() {
    await this.redisService.cleanCatch()
  }

  @Get('/clean_redis')
  @HttpCache.disable
  @Auth()
  async cleanAllRedisKey() {
    await this.redisService.cleanAllRedisKey()
  }
}
