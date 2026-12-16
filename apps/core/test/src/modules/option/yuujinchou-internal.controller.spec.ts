import { GUARDS_METADATA } from '@nestjs/common/constants'
import { getModelForClass } from '@typegoose/typegoose'
import { YOZORA_INTERNAL } from '~/app.config'
import { apiRoutePrefix } from '~/common/decorators/api-controller.decorator'
import { YozoraInternalGuard } from '~/common/guards/yozora-internal.guard'
import { extendedZodValidationPipeInstance } from '~/common/zod/validation.pipe'
import { HTTP_CACHE_DISABLE } from '~/constants/meta.constant'
import {
  RESPONSE_PASSTHROUGH_METADATA,
  VALIDATION_PIPE_INJECTION,
} from '~/constants/system.constant'
import { OptionModel } from '~/modules/configs/configs.model'
import { ConfigsService } from '~/modules/configs/configs.service'
import { YuujinchouInternalController } from '~/modules/option/controllers/yuujinchou-internal.controller'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { SubPubBridgeService } from '~/processors/redis/subpub.service'
import { getModelToken } from '~/transformers/model.transformer'
import { createE2EApp } from 'test/helper/create-e2e-app'
import { redisHelper } from 'test/helper/redis-mock.helper'
import { authPassHeader } from 'test/mock/guard/auth.guard'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const STRONG_KEY = 'c'.repeat(64)
const REAL_PAT = 'github_pat_11AAYUUJINCHOUINTERNAL9a3f'
const REAL_SECRET = '7e112233445566778899aabbccdd00112233445566778899aabbccddeeff9988'

describe('YuujinchouInternalController (E2E)', async () => {
  const optionModel = getModelForClass(OptionModel)
  const { RedisService: mockRedisService } = await redisHelper

  const proxy = createE2EApp({
    controllers: [YuujinchouInternalController],
    providers: [
      ConfigsService,
      {
        provide: getModelToken(OptionModel.name),
        useValue: optionModel,
      },
      {
        provide: RedisService,
        useValue: mockRedisService,
      },
      { provide: EventManagerService, useValue: { emit: vi.fn() } },
      { provide: SubPubBridgeService, useValue: { publish: vi.fn() } },
      {
        provide: VALIDATION_PIPE_INJECTION,
        useValue: extendedZodValidationPipeInstance,
      },
    ],
  })

  const endpoint = `${apiRoutePrefix}/internal/yuujinchou-config`

  beforeAll(async () => {
    const configsService = proxy.app.get(ConfigsService)
    await configsService.waitForConfigReady()
    await configsService.patchYuujinchouOptions({
      repo: 'sin6626/shin-friends',
      ref: 'main',
      token: REAL_PAT,
      webhookSecret: REAL_SECRET,
    })
  })

  beforeEach(() => {
    YOZORA_INTERNAL.key = STRONG_KEY
  })

  afterAll(() => {
    YOZORA_INTERNAL.key = ''
  })

  it('attaches HTTP_CACHE_DISABLE, Bypass, and YozoraInternalGuard metadata on handler', () => {
    const handler = YuujinchouInternalController.prototype.getYuujinchouRuntimeConfig
    expect(Reflect.getMetadata(HTTP_CACHE_DISABLE, handler)).toBe(true)
    expect(Reflect.getMetadata(RESPONSE_PASSTHROUGH_METADATA, handler)).toBe(
      true,
    )
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler)
    expect(Array.isArray(guards)).toBe(true)
    expect(guards).toContain(YozoraInternalGuard)
  })

  it('returns decrypted runtime config with private no-store headers from loopback', async () => {
    const res = await proxy.app.inject({
      method: 'GET',
      url: endpoint,
      remoteAddress: '127.0.0.1',
      headers: { 'x-yozora-internal-key': STRONG_KEY },
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe(
      'private, no-store, no-cache, must-revalidate',
    )
    expect(res.headers['cdn-cache-control']).toBe('no-store')
    expect(res.headers.vary).toBe('x-yozora-internal-key')

    const body = res.json()
    expect(Object.keys(body).sort()).toEqual([
      'ref',
      'repo',
      'token',
      'updatedAt',
      'webhookSecret',
    ])
    expect(body).toMatchObject({
      repo: 'sin6626/shin-friends',
      ref: 'main',
      token: REAL_PAT,
      webhookSecret: REAL_SECRET,
    })
    expect(body.updatedAt).toBeTruthy()
  })

  it('rejects missing key, wrong key, admin session without internal key, proxy headers, and public IP with 403', async () => {
    const cases: Array<{ headers: Record<string, string>; remoteAddress?: string }> = [
      { headers: {} },
      { headers: { 'x-yozora-internal-key': 'd'.repeat(64) } },
      { headers: { ...authPassHeader } },
      {
        headers: {
          'x-yozora-internal-key': STRONG_KEY,
          'x-forwarded-for': '203.0.113.10',
        },
      },
      {
        headers: { 'x-yozora-internal-key': STRONG_KEY },
        remoteAddress: '203.0.113.5',
      },
    ]

    for (const c of cases) {
      const res = await proxy.app.inject({
        method: 'GET',
        url: endpoint,
        remoteAddress: c.remoteAddress ?? '127.0.0.1',
        headers: c.headers,
      })
      expect(res.statusCode).toBe(403)
      expect(res.body).not.toContain(REAL_PAT)
      expect(res.body).not.toContain(REAL_SECRET)
    }
  })
})
