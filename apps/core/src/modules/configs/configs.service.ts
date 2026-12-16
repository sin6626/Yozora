import cluster from 'node:cluster'
import { Injectable, Logger } from '@nestjs/common'
import type { ReturnModelType } from '@typegoose/typegoose'
import { BizException } from '~/common/exceptions/biz.exception'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { RedisKeys } from '~/constants/cache.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { EventBusEvents } from '~/constants/event-bus.constant'
import type { AIProviderConfig } from '~/modules/ai/ai.types'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { SubPubBridgeService } from '~/processors/redis/subpub.service'
import { InjectModel } from '~/transformers/model.transformer'
import { getRedisKey } from '~/utils/redis.util'
import { camelcaseKeys, sleep } from '~/utils/tool.util'
import { cloneDeep, merge, mergeWith } from 'es-toolkit/compat'
import type { z, ZodError } from 'zod'
import { generateDefaultConfig } from './configs.default'
import {
  decryptObject,
  encryptObject,
  removeEmptyEncryptedFields,
  sanitizeConfigForResponse,
} from './configs.encrypt.util'
import { configDtoMapping, IConfig } from './configs.interface'
import { OptionModel } from './configs.model'
import type { OAuthConfig } from './configs.schema'
import {
  isValidGitHubRef,
  isValidGitHubRepo,
  isValidGitHubToken,
  isValidGitHubWebhookSecret,
  toPublicGitHubSourceOptions,
  type GitHubSourceOptionsPublicView,
  type UpdateGitHubSourceOptionsInput,
} from './github-source-config.util'
import type {
  NotebookOptionsPublicView,
  UpdateNotebookOptionsInput,
} from './notebook-config.util'
import type {
  UpdateYuujinchouOptionsInput,
  YuujinchouOptionsPublicView,
} from './yuujinchou-config.util'

const configsKeySet = new Set(Object.keys(configDtoMapping))

/*
 * NOTE:
 * 1. 读配置在 Redis 中，getConfig 为收口，获取配置都从 Redis 拿，初始化之后入到 Redis，
 * 2. 对于加密的字段，在 Redis 的缓存中应该也是加密的。
 * 3. 何时解密，在 Node 中消费时，即 getConfig 时统一解密。
 */
@Injectable()
export class ConfigsService {
  private logger: Logger
  constructor(
    @InjectModel(OptionModel)
    private readonly optionModel: ReturnModelType<typeof OptionModel>,

    private readonly redisService: RedisService,
    private readonly subpub: SubPubBridgeService,

    private readonly eventManager: EventManagerService,
  ) {
    this.configInit().then(() => {
      this.logger.log('Config 已经加载完毕！')
    })

    this.logger = new Logger(ConfigsService.name)
  }
  private configInitd = false

  private async setConfig(config: IConfig) {
    const redis = this.redisService.getClient()
    const encrypted = encryptObject(cloneDeep(config))
    await redis.set(getRedisKey(RedisKeys.ConfigCache), JSON.stringify(encrypted))
  }

  public async waitForConfigReady() {
    if (this.configInitd) {
      return await this.getConfig()
    }

    let retryCount = 0
    while (true) {
      if (this.configInitd) {
        return await this.getConfig()
      }
      retryCount++
      if (retryCount % 10 === 0) {
        throw `重试 ${retryCount} 次获取配置失败，即将进行下一轮尝试`
      }
      await sleep(1500)
    }
  }

  public get defaultConfig() {
    return generateDefaultConfig()
  }

  protected async configInit() {
    const configs = await this.optionModel.find().lean()
    const mergedConfig = generateDefaultConfig()
    configs.forEach((field) => {
      const name = field.name as keyof IConfig

      if (!configsKeySet.has(name)) {
        return
      }
      // skip url patch in dev mode
      if (isDev && name === 'url') {
        return
      }
      const value = field.value
      mergedConfig[name] = { ...mergedConfig[name], ...value }
    })

    await this.setConfig(mergedConfig)
    this.configInitd = true
  }

  public async get<T extends keyof IConfig>(
    key: T,
  ): Promise<Readonly<IConfig[T]>> {
    const config = await this.waitForConfigReady()
    return config[key]
  }

  // Config 在此收口
  public async getConfig(errorRetryCount = 3): Promise<Readonly<IConfig>> {
    const configCache = await this.redisService
      .getClient()
      .get(getRedisKey(RedisKeys.ConfigCache))

    if (configCache) {
      try {
        const configValue = JSON.parse(configCache) as IConfig
        return decryptObject(configValue)
      } catch (error) {
        await this.configInit()
        if (errorRetryCount > 0) {
          return await this.getConfig(--errorRetryCount)
        }
        this.logger.error('获取配置失败')
        throw error
      }
    } else {
      await this.configInit()

      return await this.getConfig()
    }
  }

  /**
   * Get config for the admin API response.
   * SinPersonalSpace: 其他历史设置沿用后台回显密钥约定；notebookOptions 与
   * yuujinchouOptions 强制通过 sanitizeConfigForResponse 置空密钥，严禁从通用接口回传明文。
   */
  public async getConfigForResponse(): Promise<Readonly<IConfig>> {
    const config = await this.getConfig()
    return {
      ...config,
      notebookOptions: sanitizeConfigForResponse(
        config.notebookOptions,
        'notebookOptions',
      ),
      yuujinchouOptions: sanitizeConfigForResponse(
        config.yuujinchouOptions,
        'yuujinchouOptions',
      ),
    }
  }

  /**
   * Get a specific config section for the admin API response（notebookOptions / yuujinchouOptions 强制脱敏置空）。
   */
  public async getForResponse<T extends keyof IConfig>(
    key: T,
  ): Promise<Readonly<IConfig[T]>> {
    const config = await this.waitForConfigReady()
    if (key === 'notebookOptions' || key === 'yuujinchouOptions') {
      return sanitizeConfigForResponse(
        config[key] as Record<string, unknown>,
        key,
      ) as unknown as Readonly<IConfig[T]>
    }
    return config[key]
  }

  public async getNotebookOptionsPublic(): Promise<NotebookOptionsPublicView> {
    const current = await this.get('notebookOptions')
    return toPublicGitHubSourceOptions(current)
  }

  public async patchNotebookOptions(
    rawInput: UpdateNotebookOptionsInput,
  ): Promise<NotebookOptionsPublicView> {
    return this.patchGitHubSourceOptions('notebookOptions', rawInput)
  }

  public async getYuujinchouOptionsPublic(): Promise<YuujinchouOptionsPublicView> {
    const current = await this.get('yuujinchouOptions')
    return toPublicGitHubSourceOptions(current)
  }

  public async patchYuujinchouOptions(
    rawInput: UpdateYuujinchouOptionsInput,
  ): Promise<YuujinchouOptionsPublicView> {
    return this.patchGitHubSourceOptions('yuujinchouOptions', rawInput)
  }

  private async patchGitHubSourceOptions(
    key: 'notebookOptions' | 'yuujinchouOptions',
    rawInput: UpdateGitHubSourceOptionsInput,
  ): Promise<GitHubSourceOptionsPublicView> {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new BizException(ErrorCodeEnum.InvalidBody)
    }
    const input = camelcaseKeys(
      rawInput as Record<string, unknown>,
    ) as UpdateGitHubSourceOptionsInput
    const current = await this.get(key)

    let nextRepo = current.repo ?? ''
    if (input.repo !== undefined) {
      const trimmed = input.repo.trim()
      if (trimmed && !isValidGitHubRepo(trimmed)) {
        throw new BizException(
          ErrorCodeEnum.ConfigValidationFailed,
          'repo: 仓库格式无效，应为 owner/repo',
        )
      }
      nextRepo = trimmed
    }

    let nextRef = current.ref ?? ''
    if (input.ref !== undefined) {
      const trimmed = input.ref.trim()
      if (trimmed && !isValidGitHubRef(trimmed)) {
        throw new BizException(
          ErrorCodeEnum.ConfigValidationFailed,
          'ref: 分支名格式无效',
        )
      }
      nextRef = trimmed
    }

    const rawToken = typeof input.token === 'string' ? input.token.trim() : ''
    if (rawToken && input.clearToken === true) {
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        'token 与 clearToken 不能同时设置',
      )
    }
    if (rawToken && !isValidGitHubToken(rawToken)) {
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        'token: GitHub PAT 格式无效（长度需 1-512 且不含空白或控制字符）',
      )
    }
    const nextToken =
      input.clearToken === true ? '' : rawToken || (current.token ?? '')

    const rawWebhookSecret =
      typeof input.webhookSecret === 'string' ? input.webhookSecret.trim() : ''
    if (rawWebhookSecret && input.clearWebhookSecret === true) {
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        'webhookSecret 与 clearWebhookSecret 不能同时设置',
      )
    }
    if (rawWebhookSecret && !isValidGitHubWebhookSecret(rawWebhookSecret)) {
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        'webhookSecret: 密钥长度需 16-256 且不含空白或控制字符',
      )
    }
    const nextWebhookSecret =
      input.clearWebhookSecret === true
        ? ''
        : rawWebhookSecret || (current.webhookSecret ?? '')

    await this.patch(key, {
      repo: nextRepo,
      ref: nextRef,
      token: nextToken,
      webhookSecret: nextWebhookSecret,
      updatedAt: new Date().toISOString(),
    })

    // patch() 返回密文态，保存后重读解密值再生成脱敏视图，避免对 $${mx}$$ 密文打码
    const saved = await this.get(key)
    return toPublicGitHubSourceOptions(saved)
  }

  private async patch<T extends keyof IConfig>(
    key: T,
    data: Partial<IConfig[T]>,
  ): Promise<IConfig[T]> {
    const config = await this.getConfig()
    const mergedSection = mergeWith(
      cloneDeep(config[key]),
      data,
      (old, newer) => {
        // 数组不合并
        if (Array.isArray(old)) {
          return newer
        }
        // 对象合并
        if (
          old !== null &&
          newer !== null &&
          typeof old === 'object' &&
          typeof newer === 'object'
        ) {
          return { ...old, ...newer }
        }
      },
    )
    encryptObject(mergedSection as object, key)
    const updatedConfigRow = await this.optionModel
      .findOneAndUpdate(
        { name: key as string },
        {
          value: mergedSection,
        },
        { upsert: true, new: true },
      )
      .lean()
    const newData = updatedConfigRow.value
    const mergedFullConfig = Object.assign({}, config, { [key]: newData })

    await this.setConfig(mergedFullConfig)
    this.eventManager.emit(
      EventBusEvents.ConfigChanged,
      { ...newData },
      {
        scope: EventScope.TO_SYSTEM,
      },
    )
    this.eventManager.emit(
      BusinessEvents.OPTION_UPDATE,
      { id: String(updatedConfigRow._id), key },
      { scope: EventScope.TO_SYSTEM },
    )

    return newData
  }

  async patchAndValid<T extends keyof IConfig>(
    key: T,
    value: Partial<IConfig[T]>,
  ) {
    if (key === 'notebookOptions') {
      throw new BizException(
        ErrorCodeEnum.InvalidParameter,
        '请使用 PATCH /options/notebook 更新小本子配置',
      )
    }
    if (key === 'yuujinchouOptions') {
      throw new BizException(
        ErrorCodeEnum.InvalidParameter,
        '请使用 PATCH /options/yuujinchou 更新友人帐配置',
      )
    }
    value = camelcaseKeys(value) as any
    value = removeEmptyEncryptedFields(value as object, key) as Partial<
      IConfig[T]
    >

    if (key === 'ai') {
      value = await this.hydrateAiProviderApiKeys(value as any)
    }

    const dto = configDtoMapping[key]
    if (!dto) {
      throw new BizException(ErrorCodeEnum.ConfigNotFound)
    }
    // 如果是评论设置，并且尝试启用 AI 审核，就检查 AI 配置
    if (key === 'commentOptions' && (value as any).aiReview === true) {
      const aiConfig = await this.get('ai')
      const hasEnabledProvider = aiConfig.providers?.some((p) => p.enabled)
      if (!hasEnabledProvider) {
        throw new BizException(ErrorCodeEnum.AIProviderNotEnabled)
      }
    }
    const instanceValue = this.validWithDto(dto, value) as Partial<IConfig[T]>

    if (key === 'mailOptions') {
      const nextConfig = await this.buildNextConfigForValidation(
        key,
        instanceValue,
      )
      this.validateMailProvider(nextConfig)
    }

    encryptObject(instanceValue, key)

    switch (key) {
      case 'url': {
        const newValue = await this.patch(key, instanceValue as any)
        this.subpub.publish(EventBusEvents.AppUrlChanged, newValue)
        return newValue
      }
      case 'mailOptions': {
        const option = await this.patch(
          key as 'mailOptions',
          instanceValue as any,
        )
        if (option.enable) {
          if (cluster.isPrimary) {
            this.eventManager.emit(EventBusEvents.EmailInit, null, {
              scope: EventScope.TO_SYSTEM,
            })
          } else {
            this.subpub.publish(EventBusEvents.EmailInit, '')
          }
        }

        return option
      }
      case 'algoliaSearchOptions': {
        const option = await this.patch(
          key as 'algoliaSearchOptions',
          instanceValue as any,
        )
        if (option.enable) {
          this.eventManager.emit(EventBusEvents.PushSearch, null, {
            scope: EventScope.TO_SYSTEM,
          })
        }
        return option
      }

      case 'oauth': {
        const value = instanceValue as unknown as OAuthConfig
        const current = await this.get('oauth')

        const currentProvidersMap = (current.providers || []).reduce(
          (acc, item) => {
            acc[item.type] = item
            return acc
          },
          {} as Record<string, any>,
        )

        const currentProviders = current.providers || []
        ;(value.providers || []).forEach((p) => {
          if (!currentProvidersMap[p.type]) {
            currentProviders.push(p)
          } else {
            Object.assign(currentProvidersMap[p.type], p)
          }
        })

        let nextAuthSecrets = value.secrets
        if (value.secrets) {
          nextAuthSecrets = merge(current.secrets, nextAuthSecrets)
        }

        let nextAuthPublic = value.public
        if (value.public) {
          nextAuthPublic = merge(current.public, nextAuthPublic)
        }
        const option = await this.patch(key as 'oauth', {
          providers: currentProviders,
          secrets: nextAuthSecrets,
          public: nextAuthPublic,
        })

        this.subpub.publish(EventBusEvents.OauthChanged, option)
        return option
      }

      default: {
        return this.patch(key, instanceValue as any)
      }
    }
  }

  private async buildNextConfigForValidation<T extends keyof IConfig>(
    key: T,
    data: Partial<IConfig[T]>,
  ): Promise<IConfig> {
    const current = await this.getConfig()
    const mergedSection = mergeWith(
      cloneDeep(current[key]),
      data,
      (old, newer) => {
        if (Array.isArray(old)) {
          return newer
        }
        if (typeof old === 'object' && typeof newer === 'object') {
          return { ...old, ...newer }
        }
      },
    )
    return Object.assign({}, current, { [key]: mergedSection })
  }

  private validateMailProvider(config: IConfig) {
    const { mailOptions } = config
    const errors: string[] = []

    if (mailOptions.provider === 'resend') {
      // Resend 验证: from 和 apiKey 必填
      if (!mailOptions.from) {
        errors.push('mailOptions.from: 发件邮箱地址不能为空')
      }
      if (!mailOptions.resend?.apiKey) {
        errors.push('mailOptions.resend.apiKey: Resend API Key 不能为空')
      }
    } else if (
      mailOptions.provider === 'smtp' && // SMTP 验证: 至少需要 user 或 from
      !mailOptions.smtp?.user &&
      !mailOptions.from
    ) {
      errors.push(
        'mailOptions.smtp.user 或 mailOptions.from: 至少需要填写一个发件人',
      )
    }

    if (errors.length > 0) {
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        errors.join('; '),
      )
    }
  }

  private validWithDto(schema: z.ZodTypeAny, value: unknown): any {
    const result = schema.safeParse(value)
    if (!result.success) {
      const zodError = result.error as ZodError
      const errorMessages = zodError.issues.map((err) => {
        const path = err.path.join('.')
        return path ? `${path}: ${err.message}` : err.message
      })
      throw new BizException(
        ErrorCodeEnum.ConfigValidationFailed,
        errorMessages.join('; '),
      )
    }
    return result.data
  }

  public async getAiProviderById(
    providerId?: string,
  ): Promise<AIProviderConfig | null> {
    if (!providerId) {
      return null
    }

    const row = await this.optionModel.findOne({ name: 'ai' }).lean()
    const providers = row?.value?.providers as AIProviderConfig[] | undefined
    const storedProvider = providers?.find((p) => p.id === providerId)

    if (storedProvider) {
      return storedProvider
    }

    const cached = await this.get('ai')
    const cachedProvider = cached.providers?.find((p) => p.id === providerId)

    return cachedProvider || null
  }

  private async hydrateAiProviderApiKeys(value: any) {
    if (!value || !Array.isArray(value.providers)) {
      return value
    }

    const current = await this.get('ai')
    if (!current?.providers?.length) {
      return value
    }

    const providerMap = new Map(current.providers.map((p) => [p.id, p]))
    const providers = value.providers.map((provider: any) => {
      if (provider?.apiKey) {
        return provider
      }
      const existing = providerMap.get(provider?.id)
      if (existing?.apiKey) {
        return { ...provider, apiKey: existing.apiKey }
      }
      return provider
    })

    return { ...value, providers }
  }
}
