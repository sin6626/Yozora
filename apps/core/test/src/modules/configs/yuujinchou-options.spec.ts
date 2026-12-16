import { Test } from '@nestjs/testing'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { getModelForClass } from '@typegoose/typegoose'
import { BizException } from '~/common/exceptions/biz.exception'
import { AuthGuard } from '~/common/guards/auth.guard'
import { extendedZodValidationPipeInstance } from '~/common/zod/validation.pipe'
import { RedisKeys } from '~/constants/cache.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { HTTP_CACHE_DISABLE } from '~/constants/meta.constant'
import { VALIDATION_PIPE_INJECTION } from '~/constants/system.constant'
import { AuthService } from '~/modules/auth/auth.service'
import { generateFormDSL } from '~/modules/configs/configs.dsl.util'
import { OptionModel } from '~/modules/configs/configs.model'
import { ConfigsService } from '~/modules/configs/configs.service'
import { maskSecret } from '~/modules/configs/github-source-config.util'
import { BaseOptionController } from '~/modules/option/controllers/base.option.controller'
import { YuujinchouOptionController } from '~/modules/option/controllers/yuujinchou.option.controller'
import {
  TestYuujinchouConnectionSchema,
  UpdateYuujinchouOptionsSchema,
} from '~/modules/option/option.schema'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { SubPubBridgeService } from '~/processors/redis/subpub.service'
import { getModelToken } from '~/transformers/model.transformer'
import { getRedisKey } from '~/utils/redis.util'
import { redisHelper } from 'test/helper/redis-mock.helper'
import type { MockCacheService } from 'test/helper/redis-mock.helper'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const REAL_PAT = 'github_pat_11AAYUUJINCHOUTOKEN7b2e'
const REAL_PAT_2 = 'ghp_abcdef1234567890fedc'
const REAL_SECRET = '9f112233445566778899aabbccdd00112233445566778899aabbccddeeff4321'

describe('YuujinchouOptions (ConfigsService & Option Controllers)', () => {
  let service: ConfigsService
  let baseController: BaseOptionController
  let yuujinchouController: YuujinchouOptionController
  let redisService: MockCacheService

  const optionModel = getModelForClass(OptionModel)
  const mockEmitFn = vi.fn()
  const originalFetch = globalThis.fetch

  beforeAll(async () => {
    const { CacheService: redisService$ } = await redisHelper
    redisService = redisService$

    const moduleRef = await Test.createTestingModule({
      controllers: [YuujinchouOptionController, BaseOptionController],
      providers: [
        ConfigsService,
        {
          provide: getModelToken(OptionModel.name),
          useValue: optionModel,
        },
        {
          provide: RedisService,
          useValue: redisService$,
        },
        { provide: EventManagerService, useValue: { emit: mockEmitFn } },
        { provide: SubPubBridgeService, useValue: { publish: vi.fn() } },
        { provide: AuthService, useValue: {} },
        {
          provide: VALIDATION_PIPE_INJECTION,
          useValue: extendedZodValidationPipeInstance,
        },
      ],
    }).compile()

    service = moduleRef.get(ConfigsService)
    baseController = moduleRef.get(BaseOptionController)
    yuujinchouController = moduleRef.get(YuujinchouOptionController)
    await service.waitForConfigReady()
  })

  beforeEach(async () => {
    mockEmitFn.mockClear()
    await service.patchYuujinchouOptions({
      repo: '',
      ref: '',
      clearToken: true,
      clearWebhookSecret: true,
    })
    mockEmitFn.mockClear()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('maskSecret, DTO schemas, FormDSL hiding & guards', () => {
    it('accepts camelCase and snake_case keys and reuses maskSecret cleanly', () => {
      expect(maskSecret(REAL_PAT)).toBe('github_pat_••••7b2e')
      expect(
        UpdateYuujinchouOptionsSchema.parse({
          repo: 'sin6626/shin-friends',
          clear_token: true,
          webhook_secret: REAL_SECRET,
          clear_webhook_secret: false,
        }),
      ).toEqual({
        repo: 'sin6626/shin-friends',
        clearToken: true,
        webhookSecret: REAL_SECRET,
        clearWebhookSecret: false,
      })
      expect(
        TestYuujinchouConnectionSchema.parse({
          repo: 'sin6626/shin-friends',
          clear_token: true,
        }),
      ).toEqual({
        repo: 'sin6626/shin-friends',
        clearToken: true,
      })
    })

    it('hides yuujinchouOptions from FormDSL, attaches AuthGuard, and disables HTTP cache', () => {
      const dsl = generateFormDSL()
      const sectionKeys = dsl.groups.flatMap((g) => g.sections.map((s) => s.key))
      expect(sectionKeys).not.toContain('yuujinchouOptions')

      const guards = Reflect.getMetadata(GUARDS_METADATA, YuujinchouOptionController)
      expect(Array.isArray(guards)).toBe(true)
      expect(guards).toContain(AuthGuard)

      for (const method of [
        YuujinchouOptionController.prototype.getYuujinchouOptions,
        YuujinchouOptionController.prototype.updateYuujinchouOptions,
        YuujinchouOptionController.prototype.testConnection,
      ]) {
        expect(Reflect.getMetadata(HTTP_CACHE_DISABLE, method)).toBe(true)
      }
    })
  })

  describe('three-state updates, encryption persistence & sanitization', () => {
    it('supports empty -> partial -> configured -> keep -> replace -> clear and emits OPTION_UPDATE', async () => {
      const empty = await yuujinchouController.getYuujinchouOptions()
      expect(empty).toMatchObject({
        repo: '',
        ref: '',
        tokenConfigured: false,
        tokenMasked: '',
        webhookSecretConfigured: false,
        webhookSecretMasked: '',
        status: 'empty',
      })

      const partial = await yuujinchouController.updateYuujinchouOptions({
        repo: ' sin6626/shin-friends ',
      })
      expect(partial).toMatchObject({
        repo: 'sin6626/shin-friends',
        ref: '',
        tokenConfigured: false,
        status: 'partial',
      })

      const configured = await yuujinchouController.updateYuujinchouOptions({
        ref: 'main',
        token: ` ${REAL_PAT} `,
        webhookSecret: ` ${REAL_SECRET} `,
      })
      expect(configured).toMatchObject({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        tokenConfigured: true,
        tokenMasked: 'github_pat_••••7b2e',
        webhookSecretConfigured: true,
        webhookSecretMasked: '9f11••••4321',
        status: 'configured',
      })
      expect(JSON.stringify(configured)).not.toContain(REAL_PAT)
      expect(JSON.stringify(configured)).not.toContain(REAL_SECRET)
      expect(JSON.stringify(configured)).not.toContain('$${mx}$$')

      const optionEvents = mockEmitFn.mock.calls.filter(
        ([event]) => event === 'OPTION_UPDATE',
      )
      expect(optionEvents).toHaveLength(2)
      const [, payload, scopeOpt] = optionEvents[1]
      expect(Object.keys(payload).sort()).toEqual(['id', 'key'])
      expect(payload.key).toBe('yuujinchouOptions')
      expect(scopeOpt).toEqual({ scope: 4 })

      // Keep secrets when empty/omitted
      const kept = await yuujinchouController.updateYuujinchouOptions({
        ref: 'release/v1',
        token: '',
        webhookSecret: '   ',
      })
      expect(kept.tokenMasked).toBe('github_pat_••••7b2e')
      expect(kept.webhookSecretMasked).toBe('9f11••••4321')

      // Replace token
      const replaced = await yuujinchouController.updateYuujinchouOptions({
        token: REAL_PAT_2,
      })
      expect(replaced.tokenMasked).toBe('ghp_••••fedc')
      expect((await service.get('yuujinchouOptions')).token).toBe(REAL_PAT_2)

      // Clear token explicitly
      const cleared = await yuujinchouController.updateYuujinchouOptions({
        clearToken: true,
      })
      expect(cleared).toMatchObject({
        tokenConfigured: false,
        tokenMasked: '',
        webhookSecretConfigured: true,
        status: 'partial',
      })
      const rawMongo = await optionModel
        .findOne({ name: 'yuujinchouOptions' })
        .lean()
      expect(rawMongo?.value.token).toBe('')
      expect(rawMongo?.value.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)
    })

    it('keeps yuujinchouOptions secrets encrypted in MongoDB and Redis after saving unrelated section', async () => {
      await yuujinchouController.updateYuujinchouOptions({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: REAL_PAT,
        webhookSecret: REAL_SECRET,
      })

      await service.patchAndValid('seo', { title: 'SEO After Yuujinchou' })

      const rawMongo = await optionModel
        .findOne({ name: 'yuujinchouOptions' })
        .lean()
      expect(rawMongo?.value.token).toMatch(/^\$\$\{mx\}\$\$/)
      expect(rawMongo?.value.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)

      const rawRedis = await redisService
        .getClient()
        .get(getRedisKey(RedisKeys.ConfigCache))
      expect(rawRedis).toBeTruthy()
      expect(rawRedis!).not.toContain(REAL_PAT)
      expect(rawRedis!).not.toContain(REAL_SECRET)
    })

    it('sanitizes secrets to empty strings on GET /options & GET /options/yuujinchouOptions and rejects generic PATCH with 400', async () => {
      await yuujinchouController.updateYuujinchouOptions({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: REAL_PAT,
        webhookSecret: REAL_SECRET,
      })

      const allOptions = await baseController.getOption()
      expect(allOptions.yuujinchouOptions).toMatchObject({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: '',
        webhookSecret: '',
      })
      expect(JSON.stringify(allOptions)).not.toContain(REAL_PAT)
      expect(JSON.stringify(allOptions)).not.toContain(REAL_SECRET)

      const single = await baseController.getOptionKey('yuujinchouOptions')
      expect(single.data).toMatchObject({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: '',
        webhookSecret: '',
      })
      expect(JSON.stringify(single)).not.toContain(REAL_PAT)
      expect(JSON.stringify(single)).not.toContain(REAL_SECRET)

      await expect(
        baseController.patch('yuujinchouOptions', { repo: 'evil/repo' }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof BizException &&
          err.getStatus() === 400 &&
          (err.getResponse() as any)?.code === ErrorCodeEnum.InvalidParameter &&
          String((err.getResponse() as any)?.message).includes('/options/yuujinchou')
        )
      })

      await expect(
        service.patchAndValid('yuujinchouOptions', { repo: 'evil/repo' }),
      ).rejects.toThrow(BizException)
    })

    it('rejects invalid formats and mutually exclusive clear flags with 422', async () => {
      const invalidCases: Array<[string, Record<string, unknown>]> = [
        ['token + clearToken', { token: REAL_PAT, clearToken: true }],
        [
          'webhookSecret + clearWebhookSecret',
          { webhookSecret: REAL_SECRET, clearWebhookSecret: true },
        ],
        ['repo invalid', { repo: '../shin-friends' }],
        ['ref invalid', { ref: 'a..b' }],
        ['token whitespace', { token: 'ghp_abc def' }],
        ['webhookSecret too short', { webhookSecret: 'short-15-chars!' }],
      ]

      for (const [label, body] of invalidCases) {
        await expect(
          yuujinchouController.updateYuujinchouOptions(body as any),
          `case: ${label}`,
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof BizException && err.getStatus() === 422,
        )
      }
    })
  })

  describe('POST /options/yuujinchou/test', () => {
    it('fetches friends/index.json, counts characters without persisting or emitting, and enforces limits/errors', async () => {
      await yuujinchouController.updateYuujinchouOptions({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: REAL_PAT,
      })
      mockEmitFn.mockClear()

      const fetchMock = vi.fn(
        async (url: string | URL | Request, init?: RequestInit) => {
          expect(String(url)).toBe(
            'https://api.github.com/repos/sin6626/shin-friends/contents/friends/index.json?ref=preview',
          )
          expect(init?.redirect).toBe('manual')
          expect(init?.cache).toBe('no-store')
          expect((init?.headers as Record<string, string>).Authorization).toBe(
            `Bearer ${REAL_PAT}`,
          )
          return new Response(
            JSON.stringify({
              version: 1,
              generatedAt: '2026-12-16T18:00:00+08:00',
              characters: [
                { slug: 'kuon-shin', visibility: 'public' },
                { slug: 'secret-friend', visibility: 'locked' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        },
      )
      globalThis.fetch = fetchMock as unknown as typeof fetch

      const okRes = await yuujinchouController.testConnection({ ref: 'preview' })
      expect(okRes).toMatchObject({
        ok: true,
        repo: 'sin6626/shin-friends',
        ref: 'preview',
        characterCount: 2,
        publicCount: 1,
        lockedCount: 1,
        generatedAt: '2026-12-16T18:00:00+08:00',
      })
      expect((await service.get('yuujinchouOptions')).ref).toBe('main')
      expect(mockEmitFn).not.toHaveBeenCalled()

      // Error mappings: 401/403/404/302/timeout/oversized/bad version
      const runWithFetch = async (impl: typeof fetch) => {
        globalThis.fetch = impl
        const res = await yuujinchouController.testConnection({
          repo: 'sin6626/shin-friends',
          ref: 'main',
          token: REAL_PAT,
        })
        expect(JSON.stringify(res)).not.toContain(REAL_PAT)
        return res
      }

      expect(
        await runWithFetch(async () => new Response('', { status: 401 })),
      ).toMatchObject({ ok: false, code: 'auth_failed' })
      expect(
        await runWithFetch(async () => new Response('', { status: 403 })),
      ).toMatchObject({ ok: false, code: 'permission_denied' })
      expect(
        await runWithFetch(async () => new Response('', { status: 404 })),
      ).toMatchObject({ ok: false, code: 'not_found' })
      expect(
        await runWithFetch(
          async () =>
            new Response('', {
              status: 302,
              headers: { location: 'https://evil.invalid' },
            }),
        ),
      ).toMatchObject({ ok: false, code: 'redirect_blocked' })
      expect(
        await runWithFetch(async () => {
          throw new DOMException('timed out', 'TimeoutError')
        }),
      ).toMatchObject({ ok: false, code: 'timeout' })
      expect(
        await runWithFetch(
          async () => new Response('x'.repeat(2 * 1024 * 1024 + 8), { status: 200 }),
        ),
      ).toMatchObject({ ok: false, code: 'invalid_schema' })
      expect(
        await runWithFetch(
          async () =>
            new Response(
              JSON.stringify({ version: 2, generatedAt: '2026-12-16T00:00:00Z', characters: [] }),
              { status: 200 },
            ),
        ),
      ).toMatchObject({ ok: false, code: 'invalid_schema' })
    })
  })
})
