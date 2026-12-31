import { Injectable, Logger } from '@nestjs/common'
import { BizException } from '~/common/exceptions/biz.exception'
import type { ArticleTypeEnum } from '~/constants/article.constant'
import { RedisKeys } from '~/constants/cache.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { getRedisKey } from '~/utils/redis.util'
import { DatabaseService } from '../database/database.service'
import { RedisService } from '../redis/redis.service'

@Injectable()
export class CountingService {
  private logger: Logger
  constructor(
    private readonly redisService: RedisService,
    private readonly databaseService: DatabaseService,
  ) {
    this.logger = new Logger(CountingService.name)
  }

  private checkIdAndIp(id: string, ip: string) {
    if (!ip) {
      this.logger.debug('无法更新阅读计数，IP 无效')
      return false
    }
    if (!id) {
      this.logger.debug('无法更新阅读计数，ID 不存在')
      return false
    }
    return true
  }

  public async updateLikeCountWithIp(
    type: ArticleTypeEnum,
    id: string,
    ip: string,
  ): Promise<boolean> {
    if (!this.checkIdAndIp(id, ip)) {
      throw new BizException(ErrorCodeEnum.CannotGetIp)
    }

    const model = this.databaseService.getModelByRefType(type)
    const doc = await model.findById(id)

    if (!doc) {
      throw new BizException(ErrorCodeEnum.EntryNotFound)
    }

    const redis = this.redisService.getClient()
    const likeKey = getRedisKey(RedisKeys.Like, doc.id)
    // 原子去重：仅 Redis SADD 返回 1（首次写入该 IP）时才执行数据库自增，避免并发请求重复计数。
    const added = await redis.sadd(likeKey, ip)
    if (added === 0) {
      this.logger.debug(`已经增加过计数了，${id}`)
      return false
    }

    try {
      await doc.updateOne({ $inc: { 'count.like': 1 } })
    } catch (error) {
      // 写库失败时回滚去重标记，确保用户可重试且不永久丢赞。
      await redis.srem(likeKey, ip).catch(() => {})
      throw error
    }

    this.logger.debug(`增加喜欢计数，(${doc.title}`)
    return true
  }

  public async updateReadCount(type: ArticleTypeEnum, id: string) {
    const model = this.databaseService.getModelByRefType(type)
    const doc = await model.findById(id)

    if (!doc) throw ''
    await doc.updateOne({ $inc: { 'count.read': 1 } }).lean()
    this.logger.debug(`增加阅读计数，(${doc.title}`)
    return doc
  }

  async getThisRecordIsLiked(id: string, ip: string) {
    if (!this.checkIdAndIp(id, ip)) {
      throw new BizException(ErrorCodeEnum.CannotGetIp)
    }

    const redis = this.redisService.getClient()
    const isLikeBefore = await redis.sismember(
      getRedisKey(RedisKeys.Like, id),
      ip,
    )
    return !!isLikeBefore
  }
}
