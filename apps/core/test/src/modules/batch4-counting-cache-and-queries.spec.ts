import { Types } from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { AppController } from '~/app.controller'
import { BizException } from '~/common/exceptions/biz.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { HTTP_CACHE_DISABLE } from '~/constants/meta.constant'
import { ActivityService } from '~/modules/activity/activity.service'
import { CommentService } from '~/modules/comment/comment.service'
import { RecentlyController } from '~/modules/recently/recently.controller'
import { RecentlyAttitudeEnum } from '~/modules/recently/recently.schema'
import { RecentlyService } from '~/modules/recently/recently.service'
import { CountingService } from '~/processors/helper/helper.counting.service'

describe('Batch 4 Core regressions (#54, #55, #56, #62, #64)', () => {
  describe('[54][55] Atomic like deduplication, DB rollback compensation, and true error propagation', () => {
    it('increments post like count only once under concurrent calls from the same IP and rolls back SADD if DB fails', async () => {
      const likedSets = new Map<string, Set<string>>()
      const redis = {
        sadd: vi.fn(async (key: string, member: string) => {
          const set = likedSets.get(key) ?? new Set<string>()
          likedSets.set(key, set)
          if (set.has(member)) return 0
          set.add(member)
          return 1
        }),
        srem: vi.fn(async (key: string, member: string) => {
          const set = likedSets.get(key)
          if (!set?.has(member)) return 0
          set.delete(member)
          return 1
        }),
      }

      let failDb = false
      let dbIncrements = 0
      const fakeDoc = {
        id: '660000000000000000000001',
        title: 'Test Post',
        updateOne: vi.fn(async () => {
          if (failDb) throw new Error('mongo write timeout')
          dbIncrements += 1
        }),
      }

      const counting = new CountingService(
        { getClient: () => redis } as any,
        {
          getModelByRefType: () => ({
            findById: vi.fn(async () => fakeDoc),
          }),
        } as any,
      )

      // 1. Two concurrent calls from same IP: atomic SADD ensures only one increments DB
      const [first, second] = await Promise.all([
        counting.updateLikeCountWithIp(ArticleTypeEnum.Post, fakeDoc.id, '1.2.3.4'),
        counting.updateLikeCountWithIp(ArticleTypeEnum.Post, fakeDoc.id, '1.2.3.4'),
      ])
      expect([first, second].sort()).toEqual([false, true])
      expect(dbIncrements).toBe(1)

      // 2. DB failure rolls back Redis SREM so the visitor can retry later
      failDb = true
      await expect(
        counting.updateLikeCountWithIp(ArticleTypeEnum.Post, fakeDoc.id, '5.6.7.8'),
      ).rejects.toThrow('mongo write timeout')
      expect(redis.srem).toHaveBeenCalledTimes(1)

      failDb = false
      const retried = await counting.updateLikeCountWithIp(
        ArticleTypeEnum.Post,
        fakeDoc.id,
        '5.6.7.8',
      )
      expect(retried).toBe(true)
      expect(dbIncrements).toBe(2)
    })

    it('propagates infrastructure errors in ActivityService.likeAndEmit instead of swallowing them as 12003', async () => {
      const redisDownError = new Error('Redis connection refused')
      const countingMock = {
        updateLikeCountWithIp: vi.fn(),
      }
      const service = new ActivityService(
        countingMock as any,
        { emit: vi.fn() } as any,
        { create: vi.fn() } as any,
        {} as any,
        { findGlobalById: vi.fn() } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { findReaderInIds: vi.fn() } as any,
      )

      // Infrastructure failure must NOT become AlreadySupported (12003)
      countingMock.updateLikeCountWithIp.mockRejectedValueOnce(redisDownError)
      await expect(
        service.likeAndEmit('post', '660000000000000000000001', '1.2.3.4'),
      ).rejects.toBe(redisDownError)

      // Explicit duplicate returns 12003 AlreadySupported
      countingMock.updateLikeCountWithIp.mockResolvedValueOnce(false)
      await expect(
        service.likeAndEmit('post', '660000000000000000000001', '1.2.3.4'),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof BizException &&
          (err.getResponse() as { code?: number })?.code ===
            ErrorCodeEnum.AlreadySupported,
      )
    })

    it('deduplicates /like_this atomically and rolls back SADD on DB error', async () => {
      const likedSet = new Set<string>()
      const redis = {
        sadd: vi.fn(async (_key: string, ip: string) => {
          if (likedSet.has(ip)) return 0
          likedSet.add(ip)
          return 1
        }),
        srem: vi.fn(async (_key: string, ip: string) => {
          return likedSet.delete(ip) ? 1 : 0
        }),
      }

      let shouldFailDb = false
      let siteLikes = 0
      const optionModel = {
        updateOne: vi.fn(async () => {
          if (shouldFailDb) throw new Error('db unavailable')
          siteLikes += 1
        }),
      }

      const controller = new AppController(
        { getClient: () => redis } as any,
        optionModel as any,
      )

      const results = await Promise.allSettled([
        controller.likeThis({ ip: '10.0.0.1' } as any),
        controller.likeThis({ ip: '10.0.0.1' } as any),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      )
      expect(rejected?.reason).toBeInstanceOf(BizException)
      expect((rejected?.reason as BizException).getStatus()).toBe(400)
      expect(
        ((rejected?.reason as BizException).getResponse() as { code?: number; message?: string }),
      ).toMatchObject({
        code: ErrorCodeEnum.AlreadySupported,
        message: '你已经支持过啦！: 一天一次就够啦',
      })
      expect(siteLikes).toBe(1)

      // Empty IP must throw CannotGetIp without touching Redis or DB
      await expect(
        controller.likeThis({ ip: '' } as any),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof BizException &&
          (err.getResponse() as { code?: number })?.code ===
            ErrorCodeEnum.CannotGetIp,
      )
      expect(siteLikes).toBe(1)

      // DB error rolls back Redis and allows retry
      shouldFailDb = true
      await expect(
        controller.likeThis({ ip: '10.0.0.2' } as any),
      ).rejects.toThrow('db unavailable')
      expect(redis.srem).toHaveBeenCalledTimes(1)

      shouldFailDb = false
      await controller.likeThis({ ip: '10.0.0.2' } as any)
      expect(siteLikes).toBe(2)
    })
  })

  describe('[56] RecentlyService.updateAttitude atomic transitions, CAS rollback, HTTP cache disable & DB rollback', () => {
    it('disables HttpCacheInterceptor on GET /recently/attitude/:id', () => {
      expect(
        Reflect.getMetadata(
          HTTP_CACHE_DISABLE,
          RecentlyController.prototype.attitude,
        ),
      ).toBe(true)
    })

    function createAtomicAttitudeRedis() {
      const hashes = new Map<string, Map<string, string>>()
      const getHash = (key: string) => {
        let map = hashes.get(key)
        if (!map) {
          map = new Map<string, string>()
          hashes.set(key, map)
        }
        return map
      }
      return {
        hashes,
        hget: vi.fn(async (key: string, field: string) => getHash(key).get(field) ?? null),
        hset: vi.fn(async (key: string, field: string, value: string) => {
          getHash(key).set(field, value)
          return 1
        }),
        hdel: vi.fn(async (key: string, field: string) => (getHash(key).delete(field) ? 1 : 0)),
        // Mirrors both RecentlyService.ATTITUDE_TRANSITION_LUA and ATTITUDE_ROLLBACK_LUA atomically
        eval: vi.fn(
          async (
            script: string,
            _numKeys: number,
            hashKey: string,
            fieldKey: string,
            arg2: string,
            arg3: string,
            arg4?: string,
          ) => {
            const map = getHash(hashKey)
            if (script.includes('expectedMode')) {
              const expectedMode = arg2
              const expectedVal = arg3
              const prevJson = arg4 ?? ''
              const cur = map.get(fieldKey)
              if (expectedMode === 'deleted') {
                if (!cur) {
                  if (prevJson !== '') {
                    map.set(fieldKey, prevJson)
                  }
                  return 1
                }
                return 0
              }
              if (cur === expectedVal) {
                if (prevJson !== '') {
                  map.set(fieldKey, prevJson)
                } else {
                  map.delete(fieldKey)
                }
                return 1
              }
              return 0
            }
            const prev = map.get(fieldKey)
            const nextAtt = Number(arg2)
            const nextJson = arg3
            if (prev) {
              const match = prev.match(/"attitude"\s*:\s*(\d+)/)
              const prevAtt = match ? Number(match[1]) : null
              if (prevAtt !== null && prevAtt === nextAtt) {
                map.delete(fieldKey)
                return ['cancel', String(prevAtt), prev]
              }
              map.set(fieldKey, nextJson)
              return ['switch', prevAtt !== null ? String(prevAtt) : '', prev]
            }
            map.set(fieldKey, nextJson)
            return ['add', '', '']
          },
        ),
      }
    }

    it('prevents concurrent double-cancel negative counts, supports up->down switch, and rolls back Redis on DB failure', async () => {
      const redis = createAtomicAttitudeRedis()
      const state = { up: 1, down: 0 }
      let failUpdate = false

      const recentlyModel = {
        exists: vi.fn(async () => ({ _id: '660000000000000000000010' })),
        findByIdAndUpdate: vi.fn((_id: string, update: { $inc: Record<string, number> }) => ({
          select: () => ({
            lean: async () => {
              if (failUpdate) throw new Error('mongo failed')
              state.up += update.$inc.up ?? 0
              state.down += update.$inc.down ?? 0
              return { up: state.up, down: state.down }
            },
          }),
        })),
        updateOne: vi.fn(async () => ({ acknowledged: true })),
      }

      const service = new RecentlyService(
        recentlyModel as any,
        {} as any,
        {} as any,
        {
          getClient: () => redis,
          cleanCatch: vi.fn(async () => undefined),
        } as any,
        {} as any,
        {} as any,
      )

      // Seed an existing upvote for IP 1.1.1.1
      const id = '660000000000000000000010'
      await service.updateAttitude({
        id,
        attitude: RecentlyAttitudeEnum.Up,
        ip: '1.1.1.1',
      })
      // Reset state to reflect that 1 upvote cleanly
      state.up = 1
      state.down = 0

      // Two concurrent cancel clicks on the same upvote:
      // First cancels (1 -> 0), second re-adds (0 -> 1); NEVER decrements twice to -1!
      const [r1, r2] = await Promise.all([
        service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '1.1.1.1' }),
        service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '1.1.1.1' }),
      ])
      expect(r1).toEqual({ code: -1, up: 0, down: 0, attitude: null })
      expect(r2).toEqual({ code: 1, up: 1, down: 0, attitude: 'up' })
      expect(state.up).toBe(1)

      // Switch from up -> down
      const switched = await service.updateAttitude({
        id,
        attitude: RecentlyAttitudeEnum.Down,
        ip: '1.1.1.1',
      })
      expect(switched).toEqual({ code: 1, up: 0, down: 1, attitude: 'down' })

      // DB failure during cancel rolls back Redis to the previous 'down' vote
      failUpdate = true
      await expect(
        service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Down, ip: '1.1.1.1' }),
      ).rejects.toThrow('mongo failed')
      const storedAfterRollback = await redis.hget(
        [...redis.hashes.keys()][0],
        `${id}:1.1.1.1`,
      )
      expect(storedAfterRollback).toContain(`"attitude":${RecentlyAttitudeEnum.Down}`)
    })

    it('uses CAS rollback so a failed R1 never overwrites a concurrent R2 vote, clamps negative counts via $max, and isolates cleanCatch errors', async () => {
      const redis = createAtomicAttitudeRedis()
      const id = '660000000000000000000011'
      let callIndex = 0
      let releaseR1Failure!: () => void
      const r1Blocked = new Promise<void>((resolve) => {
        releaseR1Failure = resolve
      })

      const updateOneCalls: Array<Record<string, unknown>> = []
      const recentlyModel = {
        exists: vi.fn(async () => ({ _id: id })),
        findByIdAndUpdate: vi.fn((_id: string, update: { $inc: Record<string, number> }) => ({
          select: () => ({
            lean: async () => {
              callIndex += 1
              if (callIndex === 1) {
                // R1 stalls until R2 commits, then fails
                await r1Blocked
                throw new Error('r1 mongo timeout')
              }
              if (callIndex === 2) {
                // R2 succeeds with a Down vote
                return { up: 0, down: 1 }
              }
              // Call 3: simulate legacy negative counter (-2 + 1 = -1 < 0) to verify atomic $max clamp
              return { up: -2 + (update.$inc.up ?? 0), down: 0 }
            },
          }),
        })),
        updateOne: vi.fn(async (_filter: unknown, update: Record<string, unknown>) => {
          updateOneCalls.push(update)
          return { acknowledged: true }
        }),
      }

      const cleanCatchMock = vi.fn(async () => {
        throw new Error('redis scan failed')
      })

      const service1 = new RecentlyService(
        recentlyModel as any,
        {} as any,
        {} as any,
        {
          getClient: () => redis,
          cleanCatch: cleanCatchMock,
        } as any,
        {} as any,
        {} as any,
      )
      // Simulate cross-process contention without distributed lock to exercise ATTITUDE_ROLLBACK_LUA CAS fallback
      const service2 = new RecentlyService(
        recentlyModel as any,
        {} as any,
        {} as any,
        {
          getClient: () => redis,
          cleanCatch: cleanCatchMock,
        } as any,
        {} as any,
        {} as any,
      )

      // 1. Start R1 (Up) on instance 1 — enters Lua, writes R1 opId to Redis, then stalls in DB
      const r1Promise = service1.updateAttitude({
        id,
        attitude: RecentlyAttitudeEnum.Up,
        ip: '2.2.2.2',
      })
      // Yield so R1 passes exists() and Lua transition
      await new Promise((r) => setTimeout(r, 10))

      // 2. Concurrent R2 (Down) on instance 2 switches Redis to R2 opId and succeeds in DB, even though cleanCatch throws!
      const r2Result = await service2.updateAttitude({
        id,
        attitude: RecentlyAttitudeEnum.Down,
        ip: '2.2.2.2',
      })
      expect(r2Result).toEqual({ code: 1, up: 0, down: 1, attitude: 'down' })
      expect(cleanCatchMock).toHaveBeenCalledTimes(1)

      // 3. Now R1 fails DB write and attempts CAS rollback -> MUST NOT overwrite R2's Down vote in Redis!
      releaseR1Failure()
      await expect(r1Promise).rejects.toThrow('r1 mongo timeout')

      const hashKey = [...redis.hashes.keys()][0]
      const surviving = await redis.hget(hashKey, `${id}:2.2.2.2`)
      expect(surviving).toContain(`"attitude":${RecentlyAttitudeEnum.Down}`)

      // 4. Negative count clamp uses atomic { $max: { up: 0, down: 0 } }, NEVER $set
      const clampedResult = await service1.updateAttitude({
        id,
        attitude: RecentlyAttitudeEnum.Up,
        ip: '3.3.3.3',
      })
      expect(clampedResult).toEqual({ code: 1, up: 0, down: 0, attitude: 'up' })
      expect(updateOneCalls).toEqual([{ $max: { up: 0, down: 0 } }])
    })

    it('[F3] serializes same-voter add->cancel and add->switch with delayed Mongo writes so Redis and Mongo counts never drift', async () => {
      const createLockableRedis = () => {
        const base = createAtomicAttitudeRedis()
        const locks = new Map<string, string>()
        const origEval = base.eval
        return {
          ...base,
          locks,
          set: vi.fn(async (key: string, val: string, _px: string, _ttl: number, nx: string) => {
            if (nx === 'NX' && locks.has(key)) return null
            locks.set(key, val)
            return 'OK'
          }),
          eval: vi.fn(async (script: string, numKeys: number, key: string, ...args: string[]) => {
            if (script.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
              if (locks.get(key) === args[0]) {
                locks.delete(key)
                return 1
              }
              return 0
            }
            return origEval(script, numKeys, key, ...args)
          }),
        }
      }

      // Case 1: Rapid add Up (delayed first Mongo write) -> cancel Up must end at Redis empty & Mongo up=0, down=0
      {
        const redis = createLockableRedis()
        const state = { up: 0, down: 0 }
        let mongoWriteIndex = 0
        const id = '660000000000000000000021'
        const recentlyModel = {
          exists: vi.fn(async () => ({ _id: id })),
          findByIdAndUpdate: vi.fn((_id: string, update: { $inc: Record<string, number> }) => ({
            select: () => ({
              lean: async () => {
                mongoWriteIndex += 1
                if (mongoWriteIndex === 1) {
                  await new Promise((r) => setTimeout(r, 40))
                }
                state.up += update.$inc.up ?? 0
                state.down += update.$inc.down ?? 0
                return { up: state.up, down: state.down }
              },
            }),
          })),
          updateOne: vi.fn(async (_filter: unknown, update: { $max?: { up?: number; down?: number } }) => {
            if (update.$max?.up !== undefined) state.up = Math.max(state.up, update.$max.up)
            if (update.$max?.down !== undefined) state.down = Math.max(state.down, update.$max.down)
            return { acknowledged: true }
          }),
        }
        const service = new RecentlyService(
          recentlyModel as any,
          {} as any,
          {} as any,
          { getClient: () => redis, cleanCatch: vi.fn(async () => undefined) } as any,
          {} as any,
          {} as any,
        )

        const [rAdd, rCancel] = await Promise.all([
          service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '9.9.9.1' }),
          service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '9.9.9.1' }),
        ])
        expect(rAdd).toEqual({ code: 1, up: 1, down: 0, attitude: 'up' })
        expect(rCancel).toEqual({ code: -1, up: 0, down: 0, attitude: null })
        expect(state).toEqual({ up: 0, down: 0 })
        const hashKey = [...redis.hashes.keys()][0]
        expect(await redis.hget(hashKey, `${id}:9.9.9.1`)).toBeNull()
        expect(redis.locks.size).toBe(0)
      }

      // Case 2: Rapid add Up (delayed first Mongo write) -> switch Down must end at Redis Down & Mongo up=0, down=1
      {
        const redis = createLockableRedis()
        const state = { up: 0, down: 0 }
        let mongoWriteIndex = 0
        const id = '660000000000000000000022'
        const recentlyModel = {
          exists: vi.fn(async () => ({ _id: id })),
          findByIdAndUpdate: vi.fn((_id: string, update: { $inc: Record<string, number> }) => ({
            select: () => ({
              lean: async () => {
                mongoWriteIndex += 1
                if (mongoWriteIndex === 1) {
                  await new Promise((r) => setTimeout(r, 40))
                }
                state.up += update.$inc.up ?? 0
                state.down += update.$inc.down ?? 0
                return { up: state.up, down: state.down }
              },
            }),
          })),
          updateOne: vi.fn(async (_filter: unknown, update: { $max?: { up?: number; down?: number } }) => {
            if (update.$max?.up !== undefined) state.up = Math.max(state.up, update.$max.up)
            if (update.$max?.down !== undefined) state.down = Math.max(state.down, update.$max.down)
            return { acknowledged: true }
          }),
        }
        const service = new RecentlyService(
          recentlyModel as any,
          {} as any,
          {} as any,
          { getClient: () => redis, cleanCatch: vi.fn(async () => undefined) } as any,
          {} as any,
          {} as any,
        )

        const [rAdd, rSwitch] = await Promise.all([
          service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '9.9.9.2' }),
          service.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Down, ip: '9.9.9.2' }),
        ])
        expect(rAdd).toEqual({ code: 1, up: 1, down: 0, attitude: 'up' })
        expect(rSwitch).toEqual({ code: 1, up: 0, down: 1, attitude: 'down' })
        expect(state).toEqual({ up: 0, down: 1 })
        const hashKey = [...redis.hashes.keys()][0]
        expect(await redis.hget(hashKey, `${id}:9.9.9.2`)).toContain(`"attitude":${RecentlyAttitudeEnum.Down}`)
      }

      // Case 3: Cross-instance distributed lock serializes add Up -> cancel Up across two RecentlyService instances
      {
        const redis = createLockableRedis()
        const state = { up: 0, down: 0 }
        let mongoWriteIndex = 0
        const id = '660000000000000000000023'
        const makeModel = () => ({
          exists: vi.fn(async () => ({ _id: id })),
          findByIdAndUpdate: vi.fn((_id: string, update: { $inc: Record<string, number> }) => ({
            select: () => ({
              lean: async () => {
                mongoWriteIndex += 1
                if (mongoWriteIndex === 1) {
                  await new Promise((r) => setTimeout(r, 40))
                }
                state.up += update.$inc.up ?? 0
                state.down += update.$inc.down ?? 0
                return { up: state.up, down: state.down }
              },
            }),
          })),
          updateOne: vi.fn(async (_filter: unknown, update: { $max?: { up?: number; down?: number } }) => {
            if (update.$max?.up !== undefined) state.up = Math.max(state.up, update.$max.up)
            if (update.$max?.down !== undefined) state.down = Math.max(state.down, update.$max.down)
            return { acknowledged: true }
          }),
        })
        const s1 = new RecentlyService(
          makeModel() as any,
          {} as any,
          {} as any,
          { getClient: () => redis, cleanCatch: vi.fn(async () => undefined) } as any,
          {} as any,
          {} as any,
        )
        const s2 = new RecentlyService(
          makeModel() as any,
          {} as any,
          {} as any,
          { getClient: () => redis, cleanCatch: vi.fn(async () => undefined) } as any,
          {} as any,
          {} as any,
        )

        const [r1, r2] = await Promise.all([
          s1.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '9.9.9.3' }),
          s2.updateAttitude({ id, attitude: RecentlyAttitudeEnum.Up, ip: '9.9.9.3' }),
        ])
        expect(r1.up + r2.up).toBe(1)
        expect(state).toEqual({ up: 0, down: 0 })
        const hashKey = [...redis.hashes.keys()][0]
        expect(await redis.hget(hashKey, `${id}:9.9.9.3`)).toBeNull()
        expect(redis.locks.size).toBe(0)
      }
    })
  })

  describe('[62] CommentService.getThreadReplies pushes cursor & limit down to DB queries', () => {
    it('paginates middle replies with DB-level bounds and limit <= size+1 without reading full thread', async () => {
      const rootId = new Types.ObjectId('665000000000000000000000')
      // 35 replies total: head 3 (#1..#3), middle 29 (#4..#32), tail 3 (#33..#35)
      const allReplies = Array.from({ length: 35 }, (_, idx) => {
        const num = idx + 1
        const oid = new Types.ObjectId(
          (0x665000000000000000000000n + BigInt(num)).toString(16).padStart(24, '0'),
        )
        return {
          _id: oid,
          id: oid.toHexString(),
          rootCommentId: rootId,
          parentCommentId: rootId,
          created: new Date(Date.UTC(2026, 4, 1) + num * 1000),
          author: `User ${num}`,
          text: `Reply ${num}`,
        }
      })

      const observedLimits: number[] = []

      const matchFilter = (doc: (typeof allReplies)[number], filter: any): boolean => {
        if (!filter || typeof filter !== 'object') return true
        if (Array.isArray(filter.$and)) {
          return filter.$and.every((sub: any) => matchFilter(doc, sub))
        }
        if (Array.isArray(filter.$or)) {
          return filter.$or.some((sub: any) => matchFilter(doc, sub))
        }
        if (filter._id) {
          if (Array.isArray(filter._id.$in)) {
            return filter._id.$in.some((cand: unknown) => String(doc._id) === String(cand))
          }
          if (filter._id.$gt) return String(doc._id) > String(filter._id.$gt)
          if (filter._id.$lt) return String(doc._id) < String(filter._id.$lt)
          return String(doc._id) === String(filter._id)
        }
        if (filter.created) {
          const t = doc.created.valueOf()
          if (filter.created.$gt) return t > new Date(filter.created.$gt).valueOf()
          if (filter.created.$lt) return t < new Date(filter.created.$lt).valueOf()
          return t === new Date(filter.created).valueOf()
        }
        return true
      }

      const commentModel = {
        countDocuments: vi.fn(async (filter: any) =>
          allReplies.filter((doc) => matchFilter(doc, filter)).length,
        ),
        findOne: vi.fn((filter: any) => ({
          select: () => ({
            lean: async () =>
              allReplies.find((doc) => matchFilter(doc, filter)) ?? null,
          }),
        })),
        find: vi.fn((filter: any) => {
          let sortSpec: Record<string, number> = { created: 1, _id: 1 }
          let skipNum = 0
          let limitNum = Number.POSITIVE_INFINITY
          const chain: any = {
            sort: (s: Record<string, number>) => {
              sortSpec = s
              return chain
            },
            skip: (n: number) => {
              skipNum = n
              return chain
            },
            limit: (n: number) => {
              limitNum = n
              observedLimits.push(n)
              return chain
            },
            select: () => chain,
            lean: async () => {
              const filtered = allReplies.filter((doc) => matchFilter(doc, filter))
              const dir = sortSpec.created ?? 1
              filtered.sort((a, b) => {
                const dt = a.created.valueOf() - b.created.valueOf()
                if (dt !== 0) return dt * dir
                return String(a._id).localeCompare(String(b._id)) * dir
              })
              return filtered.slice(skipNum, skipNum + limitNum)
            },
          }
          return chain
        }),
      }

      const service = new CommentService(
        commentModel as any,
        {} as any,
        { getOwner: vi.fn(async () => ({ email: 'owner@test' })) } as any,
        {} as any,
        { findPublicReaderInIds: vi.fn(async () => []) } as any,
        {} as any,
      )

      const collectedTexts: string[] = []
      let cursor: string | undefined
      let done = false
      let pages = 0
      while (!done && pages < 10) {
        pages += 1
        const batch = await service.getThreadReplies(rootId.toHexString(), {
          cursor,
          size: 10,
          isAuthenticated: false,
          commentShouldAudit: false,
        })
        collectedTexts.push(...batch.replies.map((r) => r.text))
        cursor = batch.nextCursor
        done = batch.done
      }

      expect(pages).toBe(3)
      // Every DB query must be bounded (1 for head/tail anchors, <= 11 for page+sentinel) — NEVER full 35-reply scan
      expect(observedLimits.every((lim) => lim <= 11)).toBe(true)
      // Exactly middle 29 replies (#4..#32), no duplicates, no head/tail overlap
      expect(collectedTexts).toHaveLength(29)
      expect(collectedTexts[0]).toBe('Reply 4')
      expect(collectedTexts.at(-1)).toBe('Reply 32')

      // Invalid/deleted cursor must NOT fall back to headEnd (must terminate immediately)
      const missingCursorBatch = await service.getThreadReplies(rootId.toHexString(), {
        cursor: '66500000000000000000ffff',
        size: 10,
        isAuthenticated: false,
        commentShouldAudit: false,
      })
      expect(missingCursorBatch).toEqual({ replies: [], remaining: 0, done: true })

      const nonHexCursorBatch = await service.getThreadReplies(rootId.toHexString(), {
        cursor: 'not-a-valid-cursor',
        size: 10,
        isAuthenticated: false,
        commentShouldAudit: false,
      })
      expect(nonHexCursorBatch).toEqual({ replies: [], remaining: 0, done: true })
    })

    it('pushes initial page reply windowing down to DB in getCommentsByRefId (head/tail limit(3) for long threads)', async () => {
      const refId = '666000000000000000000001'
      const shortRootId = new Types.ObjectId('666000000000000000000010')
      const longRootId = new Types.ObjectId('666000000000000000000020')

      const shortReplies = Array.from({ length: 5 }, (_, idx) => {
        const oid = new Types.ObjectId(
          (0x666000000000000000001000n + BigInt(idx + 1)).toString(16).padStart(24, '0'),
        )
        return {
          _id: oid,
          id: oid.toHexString(),
          rootCommentId: shortRootId,
          parentCommentId: shortRootId,
          created: new Date(Date.UTC(2026, 4, 2) + (idx + 1) * 1000),
          author: `Short ${idx + 1}`,
          text: `Short reply ${idx + 1}`,
        }
      })

      const longReplies = Array.from({ length: 35 }, (_, idx) => {
        const oid = new Types.ObjectId(
          (0x666000000000000000002000n + BigInt(idx + 1)).toString(16).padStart(24, '0'),
        )
        return {
          _id: oid,
          id: oid.toHexString(),
          rootCommentId: longRootId,
          parentCommentId: longRootId,
          created: new Date(Date.UTC(2026, 4, 3) + (idx + 1) * 1000),
          author: `Long ${idx + 1}`,
          text: `Long reply ${idx + 1}`,
        }
      })

      const allReplies = [...shortReplies, ...longReplies]
      const longQueryLimits: number[] = []

      const extractRootIds = (filter: any): string[] => {
        const clauses = Array.isArray(filter?.$and) ? filter.$and : [filter]
        for (const clause of clauses) {
          if (clause?.rootCommentId?.$in) {
            return clause.rootCommentId.$in.map((v: unknown) => String(v))
          }
        }
        return []
      }

      const commentModel = {
        paginate: vi.fn(async () => ({
          docs: [
            { _id: shortRootId, id: shortRootId.toHexString(), author: 'A', text: 'short root', created: new Date() },
            { _id: longRootId, id: longRootId.toHexString(), author: 'B', text: 'long root', created: new Date() },
          ],
          totalDocs: 2,
          limit: 10,
          page: 1,
          totalPages: 1,
          hasPrevPage: false,
          hasNextPage: false,
        })),
        aggregate: vi.fn(async () => [
          { _id: shortRootId, total: 5 },
          { _id: longRootId, total: 35 },
        ]),
        find: vi.fn((filter: any) => {
          const targetRoots = new Set(extractRootIds(filter))
          let sortDir = 1
          let limitNum = Number.POSITIVE_INFINITY
          const chain: any = {
            sort: (s: Record<string, number>) => {
              sortDir = s.created ?? 1
              return chain
            },
            limit: (n: number) => {
              limitNum = n
              return chain
            },
            lean: async () => {
              if (targetRoots.has(longRootId.toHexString())) {
                longQueryLimits.push(limitNum)
              }
              const matched = allReplies.filter((r) =>
                targetRoots.has(r.rootCommentId.toHexString()),
              )
              matched.sort((a, b) => (a.created.valueOf() - b.created.valueOf()) * sortDir)
              return matched.slice(0, limitNum)
            },
          }
          return chain
        }),
      }

      const service = new CommentService(
        commentModel as any,
        {} as any,
        { getOwner: vi.fn(async () => ({ email: 'owner@test' })) } as any,
        {} as any,
        { findPublicReaderInIds: vi.fn(async () => []) } as any,
        {} as any,
      )

      const pageRes = await service.getCommentsByRefId(refId, {
        page: 1,
        size: 10,
        isAuthenticated: false,
        commentShouldAudit: false,
      })

      expect(commentModel.aggregate).toHaveBeenCalledTimes(1)
      // Long thread MUST only execute two bounded limit(3) queries (head + tail), NEVER full 35-reply scan
      expect(longQueryLimits).toEqual([3, 3])

      const shortDoc = pageRes.docs.find((d: any) => d.id === shortRootId.toHexString())
      const longDoc = pageRes.docs.find((d: any) => d.id === longRootId.toHexString())
      expect(shortDoc?.replies).toHaveLength(5)
      expect(shortDoc?.replyWindow).toMatchObject({ total: 5, returned: 5, hasHidden: false, hiddenCount: 0 })

      expect(longDoc?.replies.map((r: any) => r.text)).toEqual([
        'Long reply 1',
        'Long reply 2',
        'Long reply 3',
        'Long reply 33',
        'Long reply 34',
        'Long reply 35',
      ])
      expect(longDoc?.replyWindow).toEqual({
        total: 35,
        returned: 6,
        threshold: 20,
        hasHidden: true,
        hiddenCount: 29,
        nextCursor: longReplies[2].id,
      })
    })
  })

  describe('[64] RecentlyService.getOffset places $sort and $limit before $lookup', () => {
    it('sorts and limits by size+1 sentinel before looking up comments', async () => {
      let capturedPipeline: Array<Record<string, unknown>> = []
      const recentlyModel = {
        aggregate: vi.fn(async (pipeline: Array<Record<string, unknown>>) => {
          capturedPipeline = pipeline
          return []
        }),
      }

      const service = new RecentlyService(
        recentlyModel as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { get: vi.fn(async () => ({ commentShouldAudit: false })) } as any,
      )

      await service.getOffset({ size: 21, before: '660000000000000000000099' })

      const stageNames = capturedPipeline.map((stage) => Object.keys(stage)[0])
      const matchIdx = stageNames.indexOf('$match')
      const sortIdx = stageNames.indexOf('$sort')
      const limitIdx = stageNames.indexOf('$limit')
      const lookupIdx = stageNames.indexOf('$lookup')

      expect(matchIdx).toBe(0)
      expect(sortIdx).toBeGreaterThan(matchIdx)
      expect(limitIdx).toBeGreaterThan(sortIdx)
      expect(lookupIdx).toBeGreaterThan(limitIdx)
      expect(capturedPipeline[limitIdx]).toEqual({ $limit: 21 })
    })
  })
})
