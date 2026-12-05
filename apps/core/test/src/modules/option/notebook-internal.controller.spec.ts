import { ForbiddenException, type ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { getModelForClass } from '@typegoose/typegoose'
import { YOZORA_INTERNAL } from '~/app.config'
import { apiRoutePrefix } from '~/common/decorators/api-controller.decorator'
import {
  isPrivateOrLoopbackAddress,
  YozoraInternalGuard,
} from '~/common/guards/yozora-internal.guard'
import { extendedZodValidationPipeInstance } from '~/common/zod/validation.pipe'
import { HTTP_CACHE_DISABLE } from '~/constants/meta.constant'
import {
  RESPONSE_PASSTHROUGH_METADATA,
  VALIDATION_PIPE_INJECTION,
} from '~/constants/system.constant'
import { OptionModel } from '~/modules/configs/configs.model'
import { ConfigsService } from '~/modules/configs/configs.service'
import { NotebookInternalController } from '~/modules/option/controllers/notebook-internal.controller'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { SubPubBridgeService } from '~/processors/redis/subpub.service'
import { getModelToken } from '~/transformers/model.transformer'
import { createE2EApp } from 'test/helper/create-e2e-app'
import { redisHelper } from 'test/helper/redis-mock.helper'
import { authPassHeader } from 'test/mock/guard/auth.guard'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const STRONG_KEY = 'a'.repeat(64)
const REAL_PAT = 'github_pat_11AAINTERNALTESTTOKEN9a3f'
const REAL_SECRET = '3a9f00112233445566778899aabbccdd00112233445566778899aabbccddc812'

function makeGuardContext(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext
}

describe('YozoraInternalGuard unit checks', () => {
  const guard = new YozoraInternalGuard()

  beforeEach(() => {
    YOZORA_INTERNAL.key = STRONG_KEY
  })

  afterAll(() => {
    YOZORA_INTERNAL.key = ''
  })

  it('classifies loopback, RFC1918, ULA, and IPv4-mapped IPv6 addresses strictly', () => {
    for (const allowed of [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.18.0.3',
      '172.31.255.254',
      '192.168.1.25',
      '::1',
      '0:0:0:0:0:0:0:1',
      'fc00::1',
      'fd12:3456:789a::1',
      '::ffff:127.0.0.1',
      '::ffff:172.18.0.3',
      '::ffff:10.0.0.2',
      '::ffff:192.168.0.9',
      '::FFFF:127.0.0.1',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:7f00:1',
    ]) {
      expect(isPrivateOrLoopbackAddress(allowed), `allow ${allowed}`).toBe(true)
    }

    for (const denied of [
      undefined,
      '',
      'not-an-ip',
      '0.0.0.0',
      '8.8.8.8',
      '1.1.1.1',
      '169.254.1.1',
      '172.15.255.255',
      '172.32.0.1',
      '100.64.0.1',
      '203.0.113.5',
      '::',
      'fe80::1',
      'fe80::1%en0',
      '2001:db8::1',
      '::ffff:8.8.8.8',
      '::ffff:172.32.0.1',
      '::ffff:203.0.113.5',
      '0:0:0:0:0:ffff:0808:0808',
    ]) {
      expect(isPrivateOrLoopbackAddress(denied), `deny ${String(denied)}`).toBe(
        false,
      )
    }
  })

  it('reads raw socket.remoteAddress instead of trustProxy-influenced req.ip', () => {
    // Even if Fastify trustProxy resolved req.ip to 127.0.0.1, public raw socket must be rejected
    const forgedProxyCtx = makeGuardContext({
      ip: '127.0.0.1',
      headers: { 'x-yozora-internal-key': STRONG_KEY },
      raw: { socket: { remoteAddress: '203.0.113.9' } },
    })
    expect(() => guard.canActivate(forgedProxyCtx)).toThrow(ForbiddenException)

    // Missing raw socket must fail closed
    const noSocketCtx = makeGuardContext({
      ip: '127.0.0.1',
      headers: { 'x-yozora-internal-key': STRONG_KEY },
      raw: {},
    })
    expect(() => guard.canActivate(noSocketCtx)).toThrow(ForbiddenException)
  })

  it('rejects authenticated owner cookie/session without valid internal key, multi-value headers, and forwarded headers', () => {
    // Owner session alone must never bypass YozoraInternalGuard
    const ownerOnlyCtx = makeGuardContext({
      isAuthenticated: true,
      user: { id: 'owner-1', role: 'owner' },
      headers: { cookie: 'better-auth.session_token=owner-cookie' },
      raw: { socket: { remoteAddress: '127.0.0.1' } },
    })
    expect(() => guard.canActivate(ownerOnlyCtx)).toThrow(ForbiddenException)

    // Duplicate header (array) must be rejected
    const dupHeaderCtx = makeGuardContext({
      headers: { 'x-yozora-internal-key': [STRONG_KEY, STRONG_KEY] },
      raw: { socket: { remoteAddress: '127.0.0.1' } },
    })
    expect(() => guard.canActivate(dupHeaderCtx)).toThrow(ForbiddenException)

    // RFC 7239 Forwarded header (including mixed case) must be rejected
    const forwardedCtx = makeGuardContext({
      headers: {
        'x-yozora-internal-key': STRONG_KEY,
        Forwarded: 'for=203.0.113.7',
      },
      raw: { socket: { remoteAddress: '127.0.0.1' } },
    })
    expect(() => guard.canActivate(forwardedCtx)).toThrow(ForbiddenException)

    // Key shorter than 32 chars must be rejected even if headers match
    YOZORA_INTERNAL.key = 'short-key-under-32-chars'
    const shortKeyCtx = makeGuardContext({
      headers: { 'x-yozora-internal-key': 'short-key-under-32-chars' },
      raw: { socket: { remoteAddress: '127.0.0.1' } },
    })
    expect(() => guard.canActivate(shortKeyCtx)).toThrow(ForbiddenException)
  })
})

describe('NotebookInternalController (E2E)', async () => {
  const optionModel = getModelForClass(OptionModel)
  const { RedisService: mockRedisService } = await redisHelper

  const proxy = createE2EApp({
    controllers: [NotebookInternalController],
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

  const endpoint = `${apiRoutePrefix}/internal/notebook-config`

  beforeAll(async () => {
    const configsService = proxy.app.get(ConfigsService)
    await configsService.waitForConfigReady()
    await configsService.patchNotebookOptions({
      repo: 'sin6626/KuonShin',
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
    const handler = NotebookInternalController.prototype.getNotebookRuntimeConfig
    expect(Reflect.getMetadata(HTTP_CACHE_DISABLE, handler)).toBe(true)
    expect(Reflect.getMetadata(RESPONSE_PASSTHROUGH_METADATA, handler)).toBe(
      true,
    )
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler)
    expect(Array.isArray(guards)).toBe(true)
    expect(guards).toContain(YozoraInternalGuard)
  })

  it.each([
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:172.18.0.3',
    '10.0.0.5',
    '192.168.1.9',
    'fd00::1',
  ])(
    'returns decrypted camelCase runtime config with no-store headers from internal address %s',
    async (remoteAddress) => {
      const res = await proxy.app.inject({
        method: 'GET',
        url: endpoint,
        remoteAddress,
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
        repo: 'sin6626/KuonShin',
        ref: 'main',
        token: REAL_PAT,
        webhookSecret: REAL_SECRET,
      })
      expect(body.updatedAt).toBeTruthy()
    },
  )

  it('rejects missing key, wrong key, short key (<32), unset YOZORA_INTERNAL_KEY, and admin auth without internal key with 403', async () => {
    const assertForbidden = async (
      headers: Record<string, string>,
      remoteAddress = '127.0.0.1',
    ) => {
      const res = await proxy.app.inject({
        method: 'GET',
        url: endpoint,
        remoteAddress,
        headers,
      })
      expect(res.statusCode).toBe(403)
      expect(res.body).not.toContain(REAL_PAT)
      expect(res.body).not.toContain(REAL_SECRET)
    }

    await assertForbidden({})
    await assertForbidden({ 'x-yozora-internal-key': 'b'.repeat(64) })
    await assertForbidden({ 'x-yozora-internal-key': 'short' })
    await assertForbidden({ ...authPassHeader })

    YOZORA_INTERNAL.key = 'short-15-secret'
    await assertForbidden({ 'x-yozora-internal-key': 'short-15-secret' })

    YOZORA_INTERNAL.key = ''
    await assertForbidden({ 'x-yozora-internal-key': '' })
    await assertForbidden({ 'x-yozora-internal-key': STRONG_KEY })
  })

  it.each([
    'x-forwarded-for',
    'x-real-ip',
    'cf-connecting-ip',
    'cf-connecting-ipv6',
    'true-client-ip',
    'forwarded',
  ])('rejects requests carrying proxy header %s with 403', async (header) => {
    const value =
      header === 'forwarded' ? 'for=203.0.113.10' : '203.0.113.10'
    const res = await proxy.app.inject({
      method: 'GET',
      url: endpoint,
      remoteAddress: '127.0.0.1',
      headers: {
        'x-yozora-internal-key': STRONG_KEY,
        [header]: value,
      },
    })
    expect(res.statusCode).toBe(403)
    expect(res.body).not.toContain(REAL_PAT)
    expect(res.body).not.toContain(REAL_SECRET)
  })

  it.each(['203.0.113.5', '8.8.8.8', '::ffff:8.8.8.8', '2001:db8::1'])(
    'rejects public socket address %s with 403',
    async (remoteAddress) => {
      const res = await proxy.app.inject({
        method: 'GET',
        url: endpoint,
        remoteAddress,
        headers: { 'x-yozora-internal-key': STRONG_KEY },
      })
      expect(res.statusCode).toBe(403)
      expect(res.body).not.toContain(REAL_PAT)
      expect(res.body).not.toContain(REAL_SECRET)
    },
  )
})
