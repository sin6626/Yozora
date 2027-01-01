import { randomUUID } from 'node:crypto'

import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common'
import { mongo } from 'mongoose'

import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { RedisKeys } from '~/constants/cache.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { DatabaseService } from '~/processors/database/database.service'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import { InjectModel } from '~/transformers/model.transformer'
import { getRedisKey } from '~/utils/redis.util'
import { scheduleManager } from '~/utils/schedule.util'

import { CommentState } from '../comment/comment.model'
import { CommentService } from '../comment/comment.service'
import { ConfigsService } from '../configs/configs.service'
import { isNoteVisibleToVisitors } from '../note/note-visibility.util'
import { RecentlyModel } from './recently.model'
import { RecentlyAttitudeEnum } from './recently.schema'

const { ObjectId } = mongo

// 库里存集合名（posts / notes / pages），返回给前台和后台的是 SDK 约定的 Post / Note / Page；两种写法读的时候都认
type RefKind = CollectionRefTypes.Post | CollectionRefTypes.Note | CollectionRefTypes.Page
const refKindOf = (value: unknown): RefKind | undefined =>
  (({ Post: CollectionRefTypes.Post, Note: CollectionRefTypes.Note, Page: CollectionRefTypes.Page }) as Record<string, RefKind>)[value as string] ??
  ([CollectionRefTypes.Post, CollectionRefTypes.Note, CollectionRefTypes.Page] as string[]).find((kind) => kind === value) as RefKind | undefined
const refTypeName: Record<RefKind, string> = {
  [CollectionRefTypes.Post]: 'Post',
  [CollectionRefTypes.Note]: 'Note',
  [CollectionRefTypes.Page]: 'Page',
}
const refIdOf = (ref: unknown) => {
  const id = (ref as { _id?: unknown } | null)?._id ?? ref
  return id ? String(id) : null
}

@Injectable()
export class RecentlyService {
  // 按 (recentlyId, ip) 串行化「Redis 状态迁移 → MongoDB 落库 → 失败回滚」完整临界区，杜绝乱序增量写造成计数漂移
  private readonly attitudeQueues = new Map<string, Promise<void>>()

  constructor(
    @InjectModel(RecentlyModel)
    private readonly recentlyModel: MongooseModel<RecentlyModel>,
    private readonly eventManager: EventManagerService,
    private readonly databaseService: DatabaseService,
    private readonly redisService: RedisService,
    @Inject(forwardRef(() => CommentService))
    private readonly commentService: CommentService,
    private readonly configsService: ConfigsService,
  ) {}

  public get model() {
    return this.recentlyModel
  }

  private get commentCountPipeline() {
    return [
      {
        $lookup: {
          from: 'comments',
          as: 'comment',
          foreignField: 'ref',
          localField: '_id',
        },
      },
      {
        $addFields: {
          comments: {
            $size: '$comment',
          },
        },
      },
      {
        $project: {
          comment: 0,
        },
      },
      {
        $sort: {
          created: -1,
        },
      },
    ] as const
  }

  async getAll(includeHidden = false) {
    const result = (await this.model.aggregate([
      ...this.commentCountPipeline,
    ])) as RecentlyModel[]

    return this.attachRefs(result, includeHidden)
  }

  async getOne(id: string, includeHidden = false) {
    const result = (await this.model.aggregate([
      ...this.commentCountPipeline,
      {
        $match: {
          _id: new ObjectId(id),
        },
      },
    ])) as RecentlyModel[]

    return (await this.attachRefs(result, includeHidden))[0] || null
  }
  // 思考引用的站内文章、手记、页面：只取标题和拼链接要用的字段，永远不带正文、摘要、密码、位置。
  // 访客只看得到公开的（文章已发布；手记已发布、没有密码、不是还没到时间的定时公开；页面都算），其余引用清空，
  // 连引用的类型也不留；站长（includeHidden）能看到未公开内容的标题，方便编辑。
  async attachRefs<T extends { ref?: unknown; refType?: unknown }>(docs: T[], includeHidden = false) {
    const wanted: Record<RefKind, Set<string>> = {
      [CollectionRefTypes.Post]: new Set(),
      [CollectionRefTypes.Note]: new Set(),
      [CollectionRefTypes.Page]: new Set(),
    }
    for (const doc of docs) {
      const id = refIdOf(doc.ref)
      const kind = refKindOf(doc.refType)
      if (id && kind) wanted[kind].add(id)
    }
    const now = new Date()
    const found = new Map<string, Record<string, unknown>>()
    const fields = {
      [CollectionRefTypes.Post]: 'title slug categoryId created isPublished',
      [CollectionRefTypes.Note]: 'title nid created isPublished publicAt +password',
      [CollectionRefTypes.Page]: 'title slug created',
    }
    await Promise.all(
      (Object.keys(wanted) as RefKind[]).map(async (kind) => {
        if (!wanted[kind].size) return
        const list = (await this.databaseService
          .getModelByRefType(kind)
          .find({ _id: { $in: [...wanted[kind]] } })
          .select(fields[kind])
          .lean()) as Record<string, any>[]
        for (const doc of list) {
          const visible =
            kind === CollectionRefTypes.Post
              ? doc.isPublished !== false
              : kind === CollectionRefTypes.Note
                ? isNoteVisibleToVisitors(doc, now)
                : true
          if (!visible && !includeHidden) continue
          found.set(`${kind}:${doc._id}`, {
            _id: doc._id,
            title: doc.title,
            ...(doc.slug ? { slug: doc.slug } : {}),
            ...(doc.nid ? { nid: doc.nid } : {}),
            ...(doc.categoryId ? { categoryId: doc.categoryId } : {}),
            created: doc.created,
          })
        }
      }),
    )
    for (const doc of docs) {
      if (!doc.refType && !doc.ref) continue
      const kind = refKindOf(doc.refType)
      const ref = kind && found.get(`${kind}:${refIdOf(doc.ref)}`)
      doc.ref = ref || null
      doc.refType = ref && kind ? refTypeName[kind] : null
    }
    return docs
  }

  // 后台填的引用 id：只认站内的文章、手记、页面
  private async resolveRef(input: { ref?: unknown; refId?: unknown }) {
    const id = refIdOf(input.ref ?? input.refId)
    if (!id) return null
    const exist = await this.databaseService.findGlobalById(id)
    const kind = refKindOf(exist?.type)
    if (!kind) {
      throw new BizException(ErrorCodeEnum.RefModelNotFound)
    }
    // 模型里 ref 的类型写的是填充后的样子，存的是 ObjectId
    return { ref: new ObjectId(id) as unknown as RecentlyModel['ref'], refType: kind }
  }

  // 推给访客的消息和返回给站长的结果用同一份文档，但引用按各自的规则填
  private async withRefs(id: unknown) {
    const doc = await this.model.findById(id).lean()
    if (!doc) return null
    const [forVisitors] = await this.attachRefs([{ ...doc }])
    const [forOwner] = await this.attachRefs([doc], true)
    return { forVisitors, forOwner }
  }

  async getOffset({
    before,
    size,
    after,
    includeHidden = false,
  }: {
    before?: string
    size?: number
    after?: string
    includeHidden?: boolean
  }) {
    size = size ?? 10

    const configs = await this.configsService.get('commentOptions')
    const { commentShouldAudit } = configs

    const result = await this.recentlyModel.aggregate([
      {
        $match: (() => {
          if (after) return { _id: { $gt: new ObjectId(after) } }
          if (before) return { _id: { $lt: new ObjectId(before) } }
          return {}
        })(),
      },
      // 先按游标排序并限量（含 size + 1 哨兵），仅对当前页最终条目做评论关联，避免全表 $lookup。
      {
        $sort: {
          _id: -1,
        },
      },
      { $limit: size },
      {
        $lookup: {
          from: 'comments',
          as: 'comment',
          foreignField: 'ref',
          localField: '_id',
          pipeline: [
            {
              $match: commentShouldAudit
                ? {
                    state: CommentState.Read,
                  }
                : {
                    $or: [
                      {
                        state: CommentState.Read,
                      },
                      {
                        state: CommentState.Unread,
                      },
                    ],
                  },
            },
          ],
        },
      },

      {
        $addFields: {
          comments: {
            $size: '$comment',
          },
        },
      },
      {
        $project: {
          comment: 0,
        },
      },
    ])
    return this.attachRefs(result, includeHidden)
  }
  async getLatestOne() {
    const latest = await this.model.findOne().sort({ created: -1 }).lean()

    if (!latest) {
      return null
    }

    const commentCount = await this.commentService.model.countDocuments({
      refType: CollectionRefTypes.Recently,
      ref: latest._id,
    })
    const [withRef] = await this.attachRefs([latest])

    return {
      ...withRef,
      comments: commentCount,
    }
  }

  async create(model: RecentlyModel) {
    const ref = await this.resolveRef(model as { ref?: unknown; refId?: unknown })

    const res = await this.model.create({
      content: model.content,
      type: (model as any).type,
      metadata: (model as any).metadata,
      ...(ref ?? {}),
    })

    const docs = await this.withRefs(res._id)
    scheduleManager.schedule(async () => {
      await this.eventManager.emit(BusinessEvents.RECENTLY_CREATE, docs?.forVisitors, {
        scope: EventScope.TO_SYSTEM_VISITOR,
      })
    })
    return docs?.forOwner
  }

  async delete(id: string) {
    const [{ deletedCount }] = await Promise.all([
      this.model.deleteOne({
        _id: id,
      }),
      // delete comment ref
      this.commentService.model.deleteMany({
        ref: id,
        refType: CollectionRefTypes.Recently,
      }),
    ])
    const isDeleted = deletedCount === 1
    scheduleManager.schedule(async () => {
      if (isDeleted) {
        await this.eventManager.emit(
          BusinessEvents.RECENTLY_DELETE,
          { id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        )
      }
    })

    return isDeleted
  }

  // 后台编辑是整条替换：没带引用就清掉引用，换成纯文字就清掉卡片信息
  async update(id: string, model: Partial<RecentlyModel>) {
    const ref = await this.resolveRef(model as { ref?: unknown; refId?: unknown })
    const metadata = (model as any).metadata
    const res = await this.model.findByIdAndUpdate(
      id,
      {
        $set: {
          content: model.content,
          type: model.type,
          modified: new Date(),
          ...(metadata ? { metadata } : {}),
          ...(ref ?? {}),
        },
        $unset: {
          ...(metadata ? {} : { metadata: 1 }),
          ...(ref ? {} : { ref: 1, refType: 1 }),
        },
      },
      { new: true },
    )

    if (!res) {
      return null
    }

    const docs = await this.withRefs(res._id)
    scheduleManager.schedule(async () => {
      await this.eventManager.emit(BusinessEvents.RECENTLY_UPDATE, docs?.forVisitors, {
        scope: EventScope.TO_SYSTEM_VISITOR,
      })
    })

    return docs?.forOwner
  }

  // 原子状态迁移 Lua：在 Redis 单线程内完成读旧态 + 比较 + 写新态/删键，杜绝并发取消/切换导致双减或错票。
  private static readonly ATTITUDE_TRANSITION_LUA = `
local prev = redis.call('HGET', KEYS[1], ARGV[1])
local nextAtt = tonumber(ARGV[2])
local nextJson = ARGV[3]
if prev then
  local prevAtt = tonumber(string.match(prev, '"attitude"%s*:%s*(%d+)'))
  if prevAtt ~= nil and prevAtt == nextAtt then
    redis.call('HDEL', KEYS[1], ARGV[1])
    return {'cancel', tostring(prevAtt), prev}
  end
  redis.call('HSET', KEYS[1], ARGV[1], nextJson)
  return {'switch', prevAtt ~= nil and tostring(prevAtt) or '', prev}
end
redis.call('HSET', KEYS[1], ARGV[1], nextJson)
return {'add', '', ''}
`

  // 条件 CAS 回滚 Lua：仅当 Redis 当前值仍等于本次正向操作写入的精确状态时才回滚，绝不覆盖并发新请求已落库的投票。
  private static readonly ATTITUDE_ROLLBACK_LUA = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
local expectedMode = ARGV[2]
local expectedVal = ARGV[3]
local prevJson = ARGV[4]
if expectedMode == 'deleted' then
  if not cur then
    if prevJson ~= '' then
      redis.call('HSET', KEYS[1], ARGV[1], prevJson)
    end
    return 1
  end
  return 0
end
if cur == expectedVal then
  if prevJson ~= '' then
    redis.call('HSET', KEYS[1], ARGV[1], prevJson)
  else
    redis.call('HDEL', KEYS[1], ARGV[1])
  end
  return 1
end
return 0
`

  // 分布式短锁安全释放 Lua：仅当锁值等于当前 opToken 时才删除，防止误删他人续期后的锁。
  private static readonly ATTITUDE_LOCK_RELEASE_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

  private async runSerializedAttitude<T>(
    fieldKey: string,
    redis: any,
    hashKey: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.attitudeQueues.get(fieldKey) ?? Promise.resolve()
    let releaseQueue!: () => void
    const current = new Promise<void>((resolve) => {
      releaseQueue = resolve
    })
    const tail = previous.then(() => current)
    this.attitudeQueues.set(fieldKey, tail)

    await previous

    let lockKey: string | null = null
    let lockToken: string | null = null
    try {
      if (typeof redis?.set === 'function') {
        lockKey = `${hashKey}:lock:${fieldKey}`
        lockToken = randomUUID()
        const maxWaitMs = 3000
        const deadline = Date.now() + maxWaitMs
        let acquired = false
        while (Date.now() <= deadline) {
          const ok = await redis.set(lockKey, lockToken, 'PX', 5000, 'NX')
          if (ok === 'OK' || ok === true) {
            acquired = true
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        if (!acquired) {
          lockKey = null
          lockToken = null
          throw new HttpException(
            '操作过于频繁，请稍后再试',
            HttpStatus.TOO_MANY_REQUESTS,
          )
        }
      }
      return await fn()
    } finally {
      if (lockKey && lockToken) {
        try {
          await redis.eval(
            RecentlyService.ATTITUDE_LOCK_RELEASE_LUA,
            1,
            lockKey,
            lockToken,
          )
        } catch {
          // lock has short TTL as fallback
        }
      }
      releaseQueue()
      if (this.attitudeQueues.get(fieldKey) === tail) {
        this.attitudeQueues.delete(fieldKey)
      }
    }
  }

  // The blog reads the thinking list from Core on every request, so clear Core's HTTP cache before replying;
  // otherwise the page refresh right after a vote shows the counts cached before it.
  // cleanCatch 失败时不得覆盖或阻断已落库的权威投票结果。
  async updateAttitude(input: {
    id: string
    attitude: RecentlyAttitudeEnum
    ip: string
  }) {
    const result = await this.saveAttitude(input)
    await this.redisService.cleanCatch().catch(() => {})
    return result
  }

  private async saveAttitude({
    id,
    attitude,
    ip,
  }: {
    id: string
    attitude: RecentlyAttitudeEnum
    ip: string
  }) {
    if (!ip) {
      throw new BizException(ErrorCodeEnum.CannotGetIp)
    }
    const exists = await this.model.exists({ _id: id })

    if (!exists) {
      throw new CannotFindException()
    }

    const attitudePath: Record<RecentlyAttitudeEnum, 'up' | 'down'> = {
      [RecentlyAttitudeEnum.Up]: 'up',
      [RecentlyAttitudeEnum.Down]: 'down',
    }

    const redis = this.redisService.getClient()
    const hashKey = getRedisKey(RedisKeys.RecentlyAttitude)
    const fieldKey = `${id}:${ip}`

    return this.runSerializedAttitude(fieldKey, redis, hashKey, async () => {
      const opId = randomUUID()
      const nextJson = JSON.stringify({
        attitude,
        date: new Date().toISOString(),
        opId,
      })

      const [action, prevAttRaw, prevJson] = (await redis.eval(
        RecentlyService.ATTITUDE_TRANSITION_LUA,
        1,
        hashKey,
        fieldKey,
        String(attitude),
        nextJson,
      )) as ['add' | 'cancel' | 'switch', string, string]

      const inc: Record<string, number> = {}
      if (action === 'cancel') {
        inc[attitudePath[attitude]] = -1
      } else if (action === 'switch') {
        const prevAtt = Number(prevAttRaw) as RecentlyAttitudeEnum
        if (prevAtt in attitudePath && prevAtt !== attitude) {
          inc[attitudePath[prevAtt]] = -1
        }
        inc[attitudePath[attitude]] = 1
      } else {
        inc[attitudePath[attitude]] = 1
      }

      const rollbackRedis = async () => {
        try {
          await redis.eval(
            RecentlyService.ATTITUDE_ROLLBACK_LUA,
            1,
            hashKey,
            fieldKey,
            action === 'cancel' ? 'deleted' : 'set',
            action === 'cancel' ? '' : nextJson,
            prevJson ?? '',
          )
        } catch {
          // best-effort CAS compensation
        }
      }

      let updated: { up?: number; down?: number } | null
      try {
        updated = await this.model
          .findByIdAndUpdate(id, { $inc: inc }, { new: true })
          .select('up down')
          .lean()
      } catch (error) {
        await rollbackRedis()
        throw error
      }

      if (!updated) {
        await rollbackRedis()
        throw new CannotFindException()
      }

      const up = Math.max(0, updated.up ?? 0)
      const down = Math.max(0, updated.down ?? 0)
      // 原子非负夹紧（$max 仅在字段 < 0 时提升至 0，绝不用旧快照 $set 覆盖并发增量）
      if ((updated.up ?? 0) < 0 || (updated.down ?? 0) < 0) {
        await this.model
          .updateOne({ _id: id }, { $max: { up: 0, down: 0 } })
          .catch(() => {})
      }

      return {
        code: action === 'cancel' ? -1 : 1,
        up,
        down,
        attitude:
          action === 'cancel'
            ? null
            : attitude === RecentlyAttitudeEnum.Up
              ? ('up' as const)
              : ('down' as const),
      }
    })
  }
}
