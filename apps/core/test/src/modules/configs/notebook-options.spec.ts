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
import { maskSecret } from '~/modules/configs/notebook-config.util'
import { BaseOptionController } from '~/modules/option/controllers/base.option.controller'
import { NotebookOptionController } from '~/modules/option/controllers/notebook.option.controller'
import {
  TestNotebookConnectionSchema,
  UpdateNotebookOptionsSchema,
} from '~/modules/option/option.schema'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { SubPubBridgeService } from '~/processors/redis/subpub.service'
import { getModelToken } from '~/transformers/model.transformer'
import { getRedisKey } from '~/utils/redis.util'
import { redisHelper } from 'test/helper/redis-mock.helper'
import type { MockCacheService } from 'test/helper/redis-mock.helper'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const REAL_PAT = 'github_pat_11AAEXAMPLETOKENVALUE9a3f'
const REAL_PAT_2 = 'ghp_1234567890abcdef1234'
const REAL_SECRET = '3a9f00112233445566778899aabbccdd00112233445566778899aabbccddc812'

describe('NotebookOptions (ConfigsService & Option Controllers)', () => {
  let service: ConfigsService
  let baseController: BaseOptionController
  let notebookController: NotebookOptionController
  let redisService: MockCacheService

  const optionModel = getModelForClass(OptionModel)
  const mockEmitFn = vi.fn()
  const originalFetch = globalThis.fetch

  beforeAll(async () => {
    const { CacheService: redisService$ } = await redisHelper
    redisService = redisService$

    const moduleRef = await Test.createTestingModule({
      controllers: [NotebookOptionController, BaseOptionController],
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
    notebookController = moduleRef.get(NotebookOptionController)
    await service.waitForConfigReady()
  })

  beforeEach(async () => {
    mockEmitFn.mockClear()
    // Reset notebookOptions to clean empty state between tests
    await service.patchNotebookOptions({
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

  describe('maskSecret & schema preprocessing', () => {
    it('masks short secrets completely and preserves known token prefixes for long secrets', () => {
      expect(maskSecret('')).toBe('')
      expect(maskSecret(undefined)).toBe('')
      expect(maskSecret('a')).toBe('••••••••')
      expect(maskSecret('short_11chr')).toBe('••••••••')
      expect(maskSecret(REAL_PAT)).toBe('github_pat_••••9a3f')
      expect(maskSecret(REAL_PAT_2)).toBe('ghp_••••1234')
      expect(maskSecret(REAL_SECRET)).toBe('3a9f••••c812')
    })

    it('accepts both camelCase and snake_case keys in option DTO schemas', () => {
      const updateParsed = UpdateNotebookOptionsSchema.parse({
        repo: 'sin6626/KuonShin',
        clear_token: true,
        webhook_secret: REAL_SECRET,
        clear_webhook_secret: false,
      })
      expect(updateParsed).toEqual({
        repo: 'sin6626/KuonShin',
        clearToken: true,
        webhookSecret: REAL_SECRET,
        clearWebhookSecret: false,
      })

      const testParsed = TestNotebookConnectionSchema.parse({
        repo: 'sin6626/KuonShin',
        clear_token: true,
      })
      expect(testParsed).toEqual({
        repo: 'sin6626/KuonShin',
        clearToken: true,
      })
    })

    it('hides notebookOptions from generic FormDSL, attaches AuthGuard, and disables HTTP cache on controller handlers', () => {
      const dsl = generateFormDSL()
      const sectionKeys = dsl.groups.flatMap((g) => g.sections.map((s) => s.key))
      expect(sectionKeys).not.toContain('notebookOptions')

      const guards = Reflect.getMetadata(GUARDS_METADATA, NotebookOptionController)
      expect(Array.isArray(guards)).toBe(true)
      expect(guards).toContain(AuthGuard)

      for (const method of [
        NotebookOptionController.prototype.getNotebookOptions,
        NotebookOptionController.prototype.updateNotebookOptions,
        NotebookOptionController.prototype.testConnection,
      ]) {
        expect(Reflect.getMetadata(HTTP_CACHE_DISABLE, method)).toBe(true)
      }
    })
  })

  describe('three-state updates, encryption persistence & leak prevention', () => {
    it('starts empty and transitions through partial -> configured -> keep -> replace -> clear', async () => {
      const empty = await notebookController.getNotebookOptions()
      expect(empty).toMatchObject({
        repo: '',
        ref: '',
        tokenConfigured: false,
        tokenMasked: '',
        webhookSecretConfigured: false,
        webhookSecretMasked: '',
        status: 'empty',
      })

      // partial (only repo)
      const partial = await notebookController.updateNotebookOptions({
        repo: ' sin6626/KuonShin ',
      })
      expect(partial).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: '',
        tokenConfigured: false,
        tokenMasked: '',
        status: 'partial',
      })
      expect(partial.updatedAt).toBeTruthy()

      // configured (add PAT + webhookSecret): must return masked plaintext, never masked ciphertext
      const configured = await notebookController.updateNotebookOptions({
        ref: 'main',
        token: ` ${REAL_PAT} `,
        webhookSecret: ` ${REAL_SECRET} `,
      })
      expect(configured).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        tokenConfigured: true,
        tokenMasked: 'github_pat_••••9a3f',
        webhookSecretConfigured: true,
        webhookSecretMasked: '3a9f••••c812',
        status: 'configured',
      })
      expect(JSON.stringify(configured)).not.toContain(REAL_PAT)
      expect(JSON.stringify(configured)).not.toContain(REAL_SECRET)
      expect(JSON.stringify(configured)).not.toContain('$${mx}$$')

      // OPTION_UPDATE carries only { id, key: 'notebookOptions' }
      const optionEvents = mockEmitFn.mock.calls.filter(
        ([event]) => event === 'OPTION_UPDATE',
      )
      expect(optionEvents).toHaveLength(2)
      const [, payload, scopeOpt] = optionEvents[1]
      expect(Object.keys(payload).sort()).toEqual(['id', 'key'])
      expect(payload.key).toBe('notebookOptions')
      expect(payload.id).toMatch(/^[a-f\d]{24}$/)
      expect(scopeOpt).toEqual({ scope: 4 })

      // keep existing secrets when omitted or empty string
      const kept = await notebookController.updateNotebookOptions({
        ref: 'release/v2',
        token: '',
        webhookSecret: '   ',
      })
      expect(kept).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: 'release/v2',
        tokenConfigured: true,
        tokenMasked: 'github_pat_••••9a3f',
        webhookSecretConfigured: true,
        webhookSecretMasked: '3a9f••••c812',
        status: 'configured',
      })

      // replace PAT
      const replaced = await notebookController.updateNotebookOptions({
        token: REAL_PAT_2,
      })
      expect(replaced.tokenMasked).toBe('ghp_••••1234')
      expect((await service.get('notebookOptions')).token).toBe(REAL_PAT_2)

      // explicit clear PAT
      const cleared = await notebookController.updateNotebookOptions({
        clearToken: true,
      })
      expect(cleared).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: 'release/v2',
        tokenConfigured: false,
        tokenMasked: '',
        webhookSecretConfigured: true,
        webhookSecretMasked: '3a9f••••c812',
        status: 'partial',
      })
      const rawRowAfterClear = await optionModel
        .findOne({ name: 'notebookOptions' })
        .lean()
      expect(rawRowAfterClear?.value.token).toBe('')
      expect(rawRowAfterClear?.value.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)
    })

    it('keeps notebookOptions secrets encrypted in MongoDB and Redis even after saving another section (seo)', async () => {
      await notebookController.updateNotebookOptions({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: REAL_PAT,
        webhookSecret: REAL_SECRET,
      })

      // Save an unrelated config section (seo) — shared patch()/setConfig() must not write plaintext back
      await service.patchAndValid('seo', { title: 'SEO After Notebook' })

      const rawMongo = await optionModel
        .findOne({ name: 'notebookOptions' })
        .lean()
      expect(rawMongo?.value.token).toMatch(/^\$\$\{mx\}\$\$/)
      expect(rawMongo?.value.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)
      expect(JSON.stringify(rawMongo)).not.toContain(REAL_PAT)
      expect(JSON.stringify(rawMongo)).not.toContain(REAL_SECRET)

      const rawRedisStr = await redisService
        .getClient()
        .get(getRedisKey(RedisKeys.ConfigCache))
      expect(rawRedisStr).toBeTruthy()
      expect(rawRedisStr!).not.toContain(REAL_PAT)
      expect(rawRedisStr!).not.toContain(REAL_SECRET)
      const parsedRedis = JSON.parse(rawRedisStr!)
      expect(parsedRedis.notebookOptions.token).toMatch(/^\$\$\{mx\}\$\$/)
      expect(parsedRedis.notebookOptions.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)
      expect(parsedRedis.seo.title).toBe('SEO After Notebook')

      // Partial update of notebookOptions non-secret field also keeps secrets encrypted in DB & Redis
      const updated = await notebookController.updateNotebookOptions({
        ref: 'dev',
      })
      expect(updated.tokenMasked).toBe('github_pat_••••9a3f')
      expect(updated.webhookSecretMasked).toBe('3a9f••••c812')

      const rawMongo2 = await optionModel
        .findOne({ name: 'notebookOptions' })
        .lean()
      expect(rawMongo2?.value.token).toMatch(/^\$\$\{mx\}\$\$/)
      expect(rawMongo2?.value.webhookSecret).toMatch(/^\$\$\{mx\}\$\$/)
      const rawRedis2 = await redisService
        .getClient()
        .get(getRedisKey(RedisKeys.ConfigCache))
      expect(rawRedis2!).not.toContain(REAL_PAT)
      expect(rawRedis2!).not.toContain(REAL_SECRET)
    })

    it('sanitizes notebookOptions on generic GET /options & GET /options/:key and rejects PATCH /options/notebookOptions with 400', async () => {
      await notebookController.updateNotebookOptions({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: REAL_PAT,
        webhookSecret: REAL_SECRET,
      })

      const allOptions = await baseController.getOption()
      expect(allOptions.notebookOptions).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: '',
        webhookSecret: '',
      })
      expect(JSON.stringify(allOptions)).not.toContain(REAL_PAT)
      expect(JSON.stringify(allOptions)).not.toContain(REAL_SECRET)

      const single = await baseController.getOptionKey('notebookOptions')
      expect(single.data).toMatchObject({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: '',
        webhookSecret: '',
      })
      expect(JSON.stringify(single)).not.toContain(REAL_PAT)
      expect(JSON.stringify(single)).not.toContain(REAL_SECRET)

      await expect(
        baseController.patch('notebookOptions', { repo: 'evil/repo' }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof BizException &&
          err.getStatus() === 400 &&
          (err.getResponse() as any)?.code === ErrorCodeEnum.InvalidParameter &&
          String((err.getResponse() as any)?.message).includes('/options/notebook')
        )
      })

      await expect(
        service.patchAndValid('notebookOptions', { repo: 'evil/repo' }),
      ).rejects.toThrow(BizException)
    })

    it('rejects invalid formats and mutually exclusive clear flags with 422', async () => {
      const invalidCases: Array<[string, Record<string, unknown>]> = [
        ['token + clearToken', { token: REAL_PAT, clearToken: true }],
        [
          'webhookSecret + clearWebhookSecret',
          { webhookSecret: REAL_SECRET, clearWebhookSecret: true },
        ],
        ['repo without slash', { repo: 'invalid-repo' }],
        ['repo with traversal', { repo: '../KuonShin' }],
        ['repo with dot segment', { repo: 'sin6626/..' }],
        ['repo with three segments', { repo: 'a/b/c' }],
        ['ref starting with slash', { ref: '/main' }],
        ['ref ending with slash', { ref: 'main/' }],
        ['ref with double dot', { ref: 'a..b' }],
        ['ref with double slash', { ref: 'a//b' }],
        ['token with whitespace', { token: 'ghp_abc def' }],
        ['token with newline', { token: 'ghp_abc\ndef' }],
        ['webhookSecret too short', { webhookSecret: 'short-secret-15' }],
        ['webhookSecret with whitespace', { webhookSecret: 'a'.repeat(10) + ' ' + 'b'.repeat(10) }],
      ]

      for (const [label, body] of invalidCases) {
        await expect(
          notebookController.updateNotebookOptions(body as any),
          `case: ${label}`,
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof BizException && err.getStatus() === 422,
        )
      }
    })
  })

  describe('POST /options/notebook/test', () => {
    it('validates missing/invalid repo, ref, and missing_token with honest env fallback hint', async () => {
      const noRepo = await notebookController.testConnection({})
      expect(noRepo).toMatchObject({ ok: false, code: 'missing_repo' })

      const badRepo = await notebookController.testConnection({
        repo: '../etc/passwd',
      })
      expect(badRepo).toMatchObject({ ok: false, code: 'invalid_repo' })

      const badRef = await notebookController.testConnection({
        repo: 'sin6626/KuonShin',
        ref: 'main/..',
      })
      expect(badRef).toMatchObject({ ok: false, code: 'invalid_ref' })

      const noToken = await notebookController.testConnection({
        repo: 'sin6626/KuonShin',
      })
      expect(noToken).toMatchObject({ ok: false, code: 'missing_token' })
      if (!noToken.ok) {
        expect(noToken.message).toContain('web.env')
      }

      const badToken = await notebookController.testConnection({
        repo: 'sin6626/KuonShin',
        token: 'ghp_bad token',
      })
      expect(badToken).toMatchObject({ ok: false, code: 'auth_failed' })
      expect(JSON.stringify(badToken)).not.toContain('ghp_bad token')
    })

    it('tests unsaved draft or saved decrypted PAT without persisting or emitting OPTION_UPDATE', async () => {
      await notebookController.updateNotebookOptions({
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: REAL_PAT,
      })
      mockEmitFn.mockClear()

      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(
          'https://api.github.com/repos/sin6626/KuonShin/contents/notebook/index.json?ref=preview',
        )
        expect(init?.redirect).toBe('manual')
        expect(init?.cache).toBe('no-store')
        const headers = init?.headers as Record<string, string>
        expect(headers.Authorization).toBe(`Bearer ${REAL_PAT}`)
        return new Response(
          JSON.stringify({
            version: 1,
            generatedAt: '2026-12-05T10:00:00+08:00',
            profile: { name: '久遠真' },
            entries: [{ id: 'a' }, { id: 'b' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch

      // Uses saved decrypted PAT + unsaved ref override
      const result = await notebookController.testConnection({ ref: 'preview' })
      expect(result).toMatchObject({
        ok: true,
        repo: 'sin6626/KuonShin',
        ref: 'preview',
        entryCount: 2,
        authorName: '久遠真',
        generatedAt: '2026-12-05T10:00:00+08:00',
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      // Must NOT persist draft ref or emit OPTION_UPDATE
      expect((await service.get('notebookOptions')).ref).toBe('main')
      expect(mockEmitFn).not.toHaveBeenCalled()

      // clearToken: true must not fall back to saved PAT
      const clearedTest = await notebookController.testConnection({
        clearToken: true,
      })
      expect(clearedTest).toMatchObject({ ok: false, code: 'missing_token' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('maps 401/403/404/301/302/502/timeout/network/invalid_json/invalid_schema/>2MiB cleanly without leaking token', async () => {
      const runWithFetch = async (impl: typeof fetch) => {
        globalThis.fetch = impl
        const res = await notebookController.testConnection({
          repo: 'sin6626/KuonShin',
          ref: 'main',
          token: REAL_PAT,
        })
        expect(JSON.stringify(res)).not.toContain(REAL_PAT)
        return res
      }

      expect(
        await runWithFetch(async () => new Response('unauthorized', { status: 401 })),
      ).toMatchObject({ ok: false, code: 'auth_failed' })

      expect(
        await runWithFetch(async () => new Response('forbidden', { status: 403 })),
      ).toMatchObject({ ok: false, code: 'permission_denied' })

      expect(
        await runWithFetch(async () => new Response('not found', { status: 404 })),
      ).toMatchObject({ ok: false, code: 'not_found' })

      for (const status of [301, 302, 307]) {
        expect(
          await runWithFetch(
            async () =>
              new Response('', {
                status,
                headers: { location: 'https://evil.example/steal' },
              }),
          ),
        ).toMatchObject({ ok: false, code: 'redirect_blocked' })
      }

      expect(
        await runWithFetch(async () => {
          throw new DOMException('timed out', 'TimeoutError')
        }),
      ).toMatchObject({ ok: false, code: 'timeout' })

      expect(
        await runWithFetch(async () => {
          throw new TypeError(`fetch failed with ${REAL_PAT}`)
        }),
      ).toMatchObject({ ok: false, code: 'network_error' })

      expect(
        await runWithFetch(async () => new Response('bad gateway', { status: 502 })),
      ).toMatchObject({ ok: false, code: 'network_error' })

      expect(
        await runWithFetch(async () => new Response('{not-json', { status: 200 })),
      ).toMatchObject({ ok: false, code: 'invalid_json' })

      expect(
        await runWithFetch(
          async () =>
            new Response(
              JSON.stringify({ version: 2, generatedAt: '2026-12-05T00:00:00Z', entries: [] }),
              { status: 200 },
            ),
        ),
      ).toMatchObject({ ok: false, code: 'invalid_schema' })

      // > 2 MiB body rejected by streaming byte limit
      const oversized = 'x'.repeat(2 * 1024 * 1024 + 16)
      expect(
        await runWithFetch(async () => new Response(oversized, { status: 200 })),
      ).toMatchObject({ ok: false, code: 'invalid_schema' })

      // Valid index without profile omits authorName cleanly
      const noProfile = await runWithFetch(
        async () =>
          new Response(
            JSON.stringify({
              version: 1,
              generatedAt: '2026-12-05T10:00:00Z',
              entries: [],
            }),
            { status: 200 },
          ),
      )
      expect(noProfile).toMatchObject({
        ok: true,
        entryCount: 0,
        generatedAt: '2026-12-05T10:00:00Z',
      })
      if (noProfile.ok) {
        expect('authorName' in noProfile).toBe(false)
      }
    })
  })
})
