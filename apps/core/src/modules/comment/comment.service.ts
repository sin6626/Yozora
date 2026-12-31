import { forwardRef, Inject, Injectable } from '@nestjs/common'
import type { ReturnModelType } from '@typegoose/typegoose/lib/types'
import { Types } from 'mongoose'

import { RequestContext } from '~/common/contexts/request.context'
import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { NoContentCanBeModifiedException } from '~/common/exceptions/no-content-canbe-modified.exception'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { DatabaseService } from '~/processors/database/database.service'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import type { WriteBaseModel } from '~/shared/model/write-base.model'
import { InjectModel } from '~/transformers/model.transformer'
import { getAvatar } from '~/utils/tool.util'

import { OwnerService } from '../owner/owner.service'
import { ReaderModel } from '../reader/reader.model'
import { ReaderService } from '../reader/reader.service'
import { CommentModel, CommentState } from './comment.model'
import { YuujinchouCommentWhitelistService } from './yuujinchou-comment-whitelist.service'

const COMMENT_REPLY_THRESHOLD = 20
const COMMENT_REPLY_EDGE_SIZE = 3
const COMMENT_THREAD_BATCH_SIZE = 10
const COMMENT_DELETED_PLACEHOLDER = '该评论已删除'

@Injectable()
export class CommentService {
  constructor(
    @InjectModel(CommentModel)
    private readonly commentModel: MongooseModel<CommentModel>,

    private readonly databaseService: DatabaseService,
    private readonly ownerService: OwnerService,

    private readonly eventManager: EventManagerService,
    @Inject(forwardRef(() => ReaderService))
    private readonly readerService: ReaderService,
    private readonly yuujinchouWhitelistService: YuujinchouCommentWhitelistService,
  ) {}

  public get model() {
    return this.commentModel
  }

  private toObjectId(id: string | Types.ObjectId | { _id?: unknown }) {
    if (id instanceof Types.ObjectId) {
      return id
    }

    if (typeof id === 'object' && id && '_id' in id) {
      return this.toObjectId((id as { _id?: unknown })._id as any)
    }

    return new Types.ObjectId(String(id))
  }

  private buildMixedIdCandidates(
    ids: Array<string | Types.ObjectId | undefined | null>,
  ) {
    const candidates: Array<string | Types.ObjectId> = []

    for (const id of ids) {
      if (!id) continue

      if (id instanceof Types.ObjectId) {
        candidates.push(id, id.toHexString())
        continue
      }

      const raw = String(id)
      candidates.push(raw)
      if (Types.ObjectId.isValid(raw)) {
        candidates.push(new Types.ObjectId(raw))
      }
    }

    const seen = new Set<string>()
    return candidates.filter((candidate) => {
      const key =
        candidate instanceof Types.ObjectId
          ? `oid:${candidate.toHexString()}`
          : `str:${candidate}`
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
  }

  private createPublicQueryFilters({
    isAuthenticated,
    commentShouldAudit,
    hasAnchor,
  }: {
    isAuthenticated: boolean
    commentShouldAudit: boolean
    hasAnchor?: boolean
  }) {
    const filters: Record<string, any>[] = [
      {
        $or: commentShouldAudit
          ? [{ state: CommentState.Read }]
          : [{ state: CommentState.Read }, { state: CommentState.Unread }],
      },
    ]

    if (!isAuthenticated) {
      filters.push({
        $or: [{ isWhispers: false }, { isWhispers: { $exists: false } }],
      })
    }

    if (hasAnchor) {
      filters.push({ anchor: { $exists: true } })
    }

    return filters
  }

  private buildReplyWindow(replies: CommentModel[]) {
    if (replies.length <= COMMENT_REPLY_THRESHOLD) {
      return {
        replies,
        replyWindow: {
          total: replies.length,
          returned: replies.length,
          threshold: COMMENT_REPLY_THRESHOLD,
          hasHidden: false,
          hiddenCount: 0,
        },
      }
    }

    const head = replies.slice(0, COMMENT_REPLY_EDGE_SIZE)
    const tail = replies.slice(-COMMENT_REPLY_EDGE_SIZE)
    const selected = [...head]

    const seen = new Set(head.map((reply) => reply.id))
    for (const reply of tail) {
      if (!seen.has(reply.id)) {
        selected.push(reply)
      }
    }

    return {
      replies: selected,
      replyWindow: {
        total: replies.length,
        returned: selected.length,
        threshold: COMMENT_REPLY_THRESHOLD,
        hasHidden: true,
        hiddenCount: replies.length - selected.length,
        nextCursor: head.at(-1)?.id,
      },
    }
  }

  private collectNestedReaderIds(
    comments: Array<CommentModel & { replies?: CommentModel[] }>,
  ) {
    const readerIds = new Set<string>()

    for (const comment of comments) {
      if (comment.readerId) {
        readerIds.add(comment.readerId)
      }

      for (const reply of comment.replies || []) {
        if (reply.readerId) {
          readerIds.add(reply.readerId)
        }
      }
    }

    return [...readerIds]
  }

  private getModelByRefType(
    type: CollectionRefTypes,
  ): ReturnModelType<typeof WriteBaseModel> {
    return this.databaseService.getModelByRefType(type) as any
  }

  async assignReaderToComment(): Promise<
    (ReaderModel & { id: string }) | null
  > {
    const readerId = RequestContext.currentRequest()?.readerId

    let reader: ReaderModel | null = null
    if (readerId) {
      reader = await this.readerService
        .findReaderInIds([readerId])
        .then((readers) => readers[0] ?? null)
    }

    if (!reader) {
      return null
    }

    return { ...reader, id: readerId! }
  }

  private stripReaderIdentitySnapshot(doc: Partial<CommentModel>) {
    delete doc.author
    delete doc.mail
    delete doc.avatar
    delete doc.url
  }

  private assignAuthProviderToComment(doc: Partial<CommentModel>) {
    const authProvider = RequestContext.currentRequest()?.authProvider
    if (authProvider) {
      doc.authProvider = authProvider
    }
  }

  async createComment(
    id: string,
    doc: Partial<CommentModel>,
    type?: CollectionRefTypes,
  ) {
    const reader = await this.assignReaderToComment()
    if (reader) {
      this.stripReaderIdentitySnapshot(doc)
      this.assignAuthProviderToComment(doc)
    }

    let ref: (WriteBaseModel & { _id: any }) | null = null
    let refType = type
    const isYuujinchou = type === CollectionRefTypes.Yuujinchou
    if (isYuujinchou) {
      const allowed = await this.yuujinchouWhitelistService.isAllowed(id)
      if (!allowed) {
        throw new BizException(ErrorCodeEnum.CommentForbidden)
      }
    } else if (type) {
      const model = this.getModelByRefType(type)

      ref = await model.findById(id).lean()
    } else {
      const result = await this.databaseService.findGlobalById(id)
      if (result) {
        const { type, document } = result
        ref = document as any
        refType = type
      }
    }
    if (!isYuujinchou && !ref) {
      throw new BizException(ErrorCodeEnum.CommentPostNotExists)
    }
    if (doc.anchor) {
      throw new BizException(
        ErrorCodeEnum.InvalidParameter,
        'Anchor comments are no longer supported.',
      )
    }
    delete (doc as Partial<CommentModel>).anchor

    const comment = (await this.commentModel.create({
      ...doc,
      state: RequestContext.currentIsAuthenticated()
        ? CommentState.Read
        : CommentState.Unread,
      ref: new Types.ObjectId(id),
      parentCommentId: null,
      replyCount: 0,
      isDeleted: false,
      readerId: reader ? reader.id : undefined,
      refType,
    })) as CommentModel & { _id: Types.ObjectId }

    await this.commentModel.updateOne(
      { _id: comment._id },
      {
        $set: {
          rootCommentId: null,
        },
      },
    )

    Object.assign(comment, {
      rootCommentId: null,
      parentCommentId: null,
      replyCount: 0,
      isDeleted: false,
    })

    if (!isYuujinchou && ref) {
      await this.databaseService.getModelByRefType(refType!).updateOne(
        { _id: ref._id },
        {
          $inc: {
            commentsIndex: 1,
          },
        },
      )
    }

    return comment
  }

  async validAuthorName(author: string): Promise<void> {
    const isExist = await this.ownerService.isOwnerName(author)
    if (isExist) {
      throw new BizException(
        ErrorCodeEnum.InvalidParameter,
        '用户名与主人重名啦，但是你好像并不是我的主人唉',
      )
    }
  }

  async replyComment(id: string, doc: Partial<CommentModel>) {
    const parent = await this.commentModel.findById(id)
    if (!parent) {
      throw new CannotFindException()
    }

    if (parent.refType === CollectionRefTypes.Yuujinchou) {
      const parentRefId = this.toObjectId(parent.ref as any).toHexString()
      const allowed = await this.yuujinchouWhitelistService.isAllowed(parentRefId)
      if (!allowed) {
        throw new BizException(ErrorCodeEnum.CommentForbidden)
      }
    }

    const reader = await this.assignReaderToComment()
    if (reader) {
      this.stripReaderIdentitySnapshot(doc)
      this.assignAuthProviderToComment(doc)
    }
    const rootCommentId = parent.rootCommentId || parent._id

    const comment = (await this.commentModel.create({
      ...doc,
      state:
        doc.state ??
        (RequestContext.currentIsAuthenticated()
          ? CommentState.Read
          : CommentState.Unread),
      ref: this.toObjectId(parent.ref as any),
      refType: parent.refType,
      parentCommentId: parent._id,
      rootCommentId,
      isWhispers: parent.isWhispers,
      readerId: reader ? reader.id : undefined,
      replyCount: 0,
      isDeleted: false,
    })) as CommentModel & { _id: Types.ObjectId; created?: Date }

    await this.commentModel.updateOne(
      { _id: rootCommentId },
      {
        $inc: { replyCount: 1 },
        $set: { latestReplyAt: comment.created ?? new Date() },
      },
    )

    Object.assign(comment, {
      parentCommentId: parent._id,
      rootCommentId,
      replyCount: 0,
      isDeleted: false,
    })

    return comment
  }

  async softDeleteComment(id: string) {
    const comment = await this.commentModel.findById(id).lean()
    if (!comment) {
      throw new NoContentCanBeModifiedException()
    }

    if (comment.isDeleted) {
      return
    }

    await this.commentModel.updateOne(
      { _id: id },
      {
        $set: {
          isDeleted: true,
          deletedAt: new Date(),
          text: COMMENT_DELETED_PLACEHOLDER,
          editedAt: new Date(),
        },
      },
    )
  }

  async deleteComments(id: string) {
    return this.softDeleteComment(id)
  }

  async allowComment(id: string, type?: CollectionRefTypes) {
    if (type === CollectionRefTypes.Yuujinchou) {
      return this.yuujinchouWhitelistService.isAllowed(id)
    }
    if (type) {
      const model = this.getModelByRefType(type)
      const doc = await model.findById(id)
      if (!doc) {
        throw new CannotFindException()
      }
      return doc.allowComment ?? true
    } else {
      const result = await this.databaseService.findGlobalById(id)
      if (!result) {
        throw new CannotFindException()
      }
      return 'allowComment' in result ? result.allowComment : true
    }
  }

  async getComments({ page, size, state } = { page: 1, size: 10, state: 0 }) {
    const queryList = await this.commentModel.paginate(
      { state },
      {
        select: '+ip +agent',
        page,
        limit: size,
        populate: [{ path: 'parentCommentId' }],
        sort: { created: -1 },
        autopopulate: false,
      },
    )

    const nonYuujinchouDocs = queryList.docs.filter(
      (doc) => doc.refType !== CollectionRefTypes.Yuujinchou,
    )
    if (
      nonYuujinchouDocs.length > 0 &&
      typeof this.commentModel.populate === 'function'
    ) {
      await this.commentModel.populate(nonYuujinchouDocs, {
        path: 'ref',
        select: 'title _id slug nid categoryId content created',
      })

      const noteRefIds = nonYuujinchouDocs
        .filter(
          (doc) =>
            doc.refType === CollectionRefTypes.Note &&
            doc.ref &&
            typeof doc.ref === 'object',
        )
        .map((doc) =>
          String((doc.ref as any)._id ?? (doc.ref as any).id ?? ''),
        )
        .filter(Boolean)

      if (noteRefIds.length > 0) {
        const noteModel = this.databaseService.getModelByRefType(
          CollectionRefTypes.Note,
        ) as any
        if (noteModel && typeof noteModel.find === 'function') {
          const lockedRows = await noteModel
            .find(
              { _id: { $in: noteRefIds }, password: { $nin: [null, ''] } },
              '_id',
            )
            .lean()
          const lockedIds = new Set(
            lockedRows.map((row: any) => String(row._id)),
          )
          queryList.docs = queryList.docs.map((doc) => {
            if (
              doc.refType !== CollectionRefTypes.Note ||
              !doc.ref ||
              typeof doc.ref !== 'object'
            ) {
              return doc
            }
            const plainDoc =
              typeof (doc as any).toObject === 'function'
                ? (doc as any).toObject()
                : { ...(doc as any) }
            const plainRef =
              typeof (plainDoc.ref as any)?.toObject === 'function'
                ? (plainDoc.ref as any).toObject()
                : { ...(plainDoc.ref as Record<string, unknown>) }
            const refId = String(plainRef._id ?? plainRef.id ?? '')
            delete plainRef.password
            plainRef.hasPassword = lockedIds.has(refId)
            plainDoc.ref = plainRef
            return plainDoc
          })
        }
      }
    }

    await this.fillAndReplaceAvatarUrl(queryList.docs)

    return queryList
  }

  async getCommentsByRefId(
    refId: string,
    {
      page,
      size,
      isAuthenticated,
      commentShouldAudit,
      hasAnchor = false,
    }: {
      page: number
      size: number
      isAuthenticated: boolean
      commentShouldAudit: boolean
      hasAnchor?: boolean
    },
  ) {
    const filters = this.createPublicQueryFilters({
      isAuthenticated,
      commentShouldAudit,
      hasAnchor,
    })

    const comments = await this.commentModel.paginate(
      {
        $and: [
          { ref: refId },
          {
            $or: [
              { parentCommentId: null },
              { parentCommentId: { $exists: false } },
            ],
          },
          ...filters,
        ],
      },
      {
        limit: size,
        page,
        sort: { pin: -1, created: -1 },
        lean: true,
        autopopulate: false,
      },
    )

    const rootIds = comments.docs.map((comment: any) =>
      (comment.rootCommentId || comment._id).toString(),
    )

    // 首屏回复窗口下推到 DB 层：先按 rootCommentId 聚合统计可见回复总数，
    // 短楼（<= 20）批量查全，长楼（> 20）仅按正逆序各 limit(3) 取首尾窗口，绝不重读整楼回复。
    const replyCountByRootId = new Map<string, number>()
    if (rootIds.length) {
      const countRows = (await this.commentModel.aggregate([
        {
          $match: {
            $and: [
              {
                rootCommentId: {
                  $in: this.buildMixedIdCandidates(rootIds),
                },
              },
              { parentCommentId: { $ne: null } },
              ...filters,
            ],
          },
        },
        {
          $group: {
            _id: '$rootCommentId',
            total: { $sum: 1 },
          },
        },
      ])) as Array<{ _id: unknown; total: number }>

      for (const row of countRows) {
        const key = String(row._id)
        replyCountByRootId.set(
          key,
          (replyCountByRootId.get(key) ?? 0) + row.total,
        )
      }
    }

    const shortRootIds: string[] = []
    const longRootIds: string[] = []
    for (const rootId of rootIds) {
      const total = replyCountByRootId.get(rootId) ?? 0
      if (total === 0) continue
      if (total <= COMMENT_REPLY_THRESHOLD) {
        shortRootIds.push(rootId)
      } else {
        longRootIds.push(rootId)
      }
    }

    const shortRepliesByRootId = new Map<string, CommentModel[]>()
    if (shortRootIds.length) {
      const shortReplies = (await this.commentModel
        .find({
          $and: [
            {
              rootCommentId: {
                $in: this.buildMixedIdCandidates(shortRootIds),
              },
            },
            { parentCommentId: { $ne: null } },
            ...filters,
          ],
        })
        .sort({ created: 1, _id: 1 })
        .lean()) as CommentModel[]

      for (const reply of shortReplies) {
        const key = String(reply.rootCommentId)
        const current = shortRepliesByRootId.get(key) || []
        current.push(reply)
        shortRepliesByRootId.set(key, current)
      }
    }

    const longWindowByRootId = new Map<
      string,
      ReturnType<CommentService['buildReplyWindow']>
    >()
    if (longRootIds.length) {
      await Promise.all(
        longRootIds.map(async (rootId) => {
          const total = replyCountByRootId.get(rootId) ?? 0
          const threadFilter = {
            $and: [
              {
                rootCommentId: {
                  $in: this.buildMixedIdCandidates([rootId]),
                },
              },
              { parentCommentId: { $ne: null } },
              ...filters,
            ],
          }
          const [head, tailDesc] = (await Promise.all([
            this.commentModel
              .find(threadFilter)
              .sort({ created: 1, _id: 1 })
              .limit(COMMENT_REPLY_EDGE_SIZE)
              .lean(),
            this.commentModel
              .find(threadFilter)
              .sort({ created: -1, _id: -1 })
              .limit(COMMENT_REPLY_EDGE_SIZE)
              .lean(),
          ])) as [CommentModel[], CommentModel[]]
          const tail = [...tailDesc].reverse()
          const selected = [...head]
          const idOf = (r: CommentModel & { _id?: { toString?: () => string } }) =>
            r.id ?? r._id?.toString?.() ?? ''
          const seen = new Set(head.map(idOf))
          for (const reply of tail) {
            const rid = idOf(reply)
            if (!seen.has(rid)) {
              selected.push(reply)
              seen.add(rid)
            }
          }
          const lastHead = head.at(-1) as
            | (CommentModel & { _id?: { toString?: () => string } })
            | undefined
          longWindowByRootId.set(rootId, {
            replies: selected,
            replyWindow: {
              total,
              returned: selected.length,
              threshold: COMMENT_REPLY_THRESHOLD,
              hasHidden: total > selected.length,
              hiddenCount: Math.max(0, total - selected.length),
              nextCursor: lastHead ? idOf(lastHead) : undefined,
            },
          })
        }),
      )
    }

    const docs = comments.docs.map((comment: any) => {
      const rootId = String(comment.rootCommentId || comment._id)
      const windowResult =
        longWindowByRootId.get(rootId) ??
        this.buildReplyWindow(shortRepliesByRootId.get(rootId) || [])

      return {
        ...comment,
        rootCommentId: comment.rootCommentId ?? null,
        parentCommentId: comment.parentCommentId ?? null,
        replies: windowResult.replies,
        replyWindow: windowResult.replyWindow,
      }
    })

    await this.fillAndReplaceAvatarUrl([
      ...docs,
      ...docs.flatMap((comment) => comment.replies || []),
    ] as CommentModel[])

    return {
      ...comments,
      docs,
    }
  }

  async getThreadReplies(
    rootCommentId: string,
    {
      cursor,
      size = COMMENT_THREAD_BATCH_SIZE,
      isAuthenticated,
      commentShouldAudit,
    }: {
      cursor?: string
      size?: number
      isAuthenticated: boolean
      commentShouldAudit: boolean
    },
  ) {
    const safeSize = Math.max(1, Math.min(50, Math.trunc(size || COMMENT_THREAD_BATCH_SIZE)))
    const baseFilter = {
      $and: [
        {
          rootCommentId: {
            $in: this.buildMixedIdCandidates([rootCommentId]),
          },
        },
        { parentCommentId: { $ne: null } },
        ...this.createPublicQueryFilters({
          isAuthenticated,
          commentShouldAudit,
        }),
      ],
    }

    const total = await this.commentModel.countDocuments(baseFilter)
    if (total <= COMMENT_REPLY_THRESHOLD) {
      const replies = (await this.commentModel
        .find(baseFilter)
        .sort({ created: 1, _id: 1 })
        .limit(COMMENT_REPLY_THRESHOLD)
        .lean()) as CommentModel[]
      await this.fillAndReplaceAvatarUrl(replies)
      return {
        replies,
        remaining: 0,
        done: true,
      }
    }

    // 将游标、边界与条数上限全部下推到数据库查询，不再每页全量拉整楼回复再内存 slice。
    const [headEndArr, tailStartArr] = await Promise.all([
      this.commentModel
        .find(baseFilter)
        .sort({ created: 1, _id: 1 })
        .skip(COMMENT_REPLY_EDGE_SIZE - 1)
        .limit(1)
        .select('_id created')
        .lean(),
      this.commentModel
        .find(baseFilter)
        .sort({ created: -1, _id: -1 })
        .skip(COMMENT_REPLY_EDGE_SIZE - 1)
        .limit(1)
        .select('_id created')
        .lean(),
    ])

    const headEnd = headEndArr[0] as { _id: unknown; created: Date } | undefined
    const tailStart = tailStartArr[0] as { _id: unknown; created: Date } | undefined
    if (!headEnd || !tailStart) {
      return { replies: [], remaining: 0, done: true }
    }

    const comparePoint = (
      a: { created: Date; _id: unknown },
      b: { created: Date; _id: unknown },
    ) => {
      const ta = new Date(a.created).valueOf()
      const tb = new Date(b.created).valueOf()
      if (ta !== tb) return ta - tb
      const idA = String(a._id)
      const idB = String(b._id)
      return idA < idB ? -1 : idA > idB ? 1 : 0
    }

    let startPoint = headEnd
    if (cursor) {
      // 同 rootCommentId 下按混合 ID 候选查找游标锚点（不绑 baseFilter，兼容游标回复已被删/待审场景）；
      // 若游标非法或库中彻底不存在，直接返回 done=true，严禁回退到 headEnd 导致客户端死循环。
      const cursorCandidates = this.buildMixedIdCandidates([cursor])
      const cursorDoc = cursorCandidates.length
        ? ((await this.commentModel
            .findOne({
              rootCommentId: {
                $in: this.buildMixedIdCandidates([rootCommentId]),
              },
              parentCommentId: { $ne: null },
              _id: { $in: cursorCandidates },
            })
            .select('_id created')
            .lean()) as { _id: unknown; created: Date } | null)
        : null
      if (!cursorDoc) {
        return { replies: [], remaining: 0, done: true }
      }
      if (comparePoint(cursorDoc, headEnd) > 0) {
        startPoint = cursorDoc
      }
    }

    if (comparePoint(startPoint, tailStart) >= 0) {
      return { replies: [], remaining: 0, done: true }
    }

    const rangeFilter: Record<string, any> = {
      $and: [
        baseFilter,
        {
          $or: [
            { created: { $gt: startPoint.created } },
            { created: startPoint.created, _id: { $gt: startPoint._id } },
          ],
        },
        {
          $or: [
            { created: { $lt: tailStart.created } },
            { created: tailStart.created, _id: { $lt: tailStart._id } },
          ],
        },
      ],
    }

    const fetched = (await this.commentModel
      .find(rangeFilter)
      .sort({ created: 1, _id: 1 })
      .limit(safeSize + 1)
      .lean()) as CommentModel[]

    const hasMore = fetched.length > safeSize
    const nextReplies = hasMore ? fetched.slice(0, safeSize) : fetched
    const remaining = hasMore
      ? Math.max(0, (await this.commentModel.countDocuments(rangeFilter)) - nextReplies.length)
      : 0

    await this.fillAndReplaceAvatarUrl(nextReplies)

    const last = nextReplies.at(-1) as (CommentModel & { _id?: { toString?: () => string } }) | undefined
    return {
      replies: nextReplies,
      nextCursor: last?.id ?? last?._id?.toString?.(),
      remaining,
      done: !hasMore,
    }
  }

  collectThreadReaderIds(
    comments: Array<CommentModel & { replies?: CommentModel[] }>,
  ) {
    return this.collectNestedReaderIds(comments)
  }

  cleanDirtyData<T>(docs: T[]) {
    return docs
  }

  async fillAndReplaceAvatarUrl(comments: CommentModel[]) {
    const owner = await this.ownerService.getOwner()
    const readerIds = new Set<string>()

    comments.forEach(function collect(comment) {
      if (typeof comment == 'string') {
        return
      }
      if (comment.readerId) {
        readerIds.add(comment.readerId)
      }

      const replies = (comment as CommentModel & { replies?: CommentModel[] })
        .replies
      if (replies?.length) {
        replies.forEach((child) => {
          collect(child as CommentModel)
        })
      }
    })

    const readers = readerIds.size
      ? await this.readerService.findReaderInIds([...readerIds])
      : []
    const readerMap = new Map<string, ReaderModel>()
    readers.forEach((reader) => {
      const id = (reader as any).id || (reader as any)._id?.toString?.()
      if (id) {
        readerMap.set(id, reader)
      }
    })

    comments.forEach(function process(comment) {
      if (typeof comment == 'string') {
        return
      }
      const reader = comment.readerId ? readerMap.get(comment.readerId) : null
      if (reader) {
        const isOwner = reader.role === 'owner'
        comment.author =
          isOwner && owner.name ? owner.name : reader.name || comment.author
        comment.avatar =
          (isOwner ? owner.avatar : undefined) ||
          reader.image ||
          getAvatar(reader.email)
      }
      if (comment.author === owner.name) {
        comment.avatar = owner.avatar || comment.avatar
      }

      if (!comment.avatar) {
        comment.avatar = getAvatar(comment.mail)
      }

      const replies = (comment as CommentModel & { replies?: CommentModel[] })
        .replies
      if (replies?.length) {
        replies.forEach((child) => {
          process(child as CommentModel)
        })
      }

      return comment
    })

    return comments
  }

  async editComment(id: string, text: string) {
    const comment = await this.commentModel.findById(id).lean()
    if (!comment) {
      throw new CannotFindException()
    }
    if (comment.isDeleted) {
      throw new NoContentCanBeModifiedException()
    }
    await this.commentModel.updateOne(
      { _id: id },
      { text, editedAt: new Date() },
    )
    await this.eventManager.broadcast(
      BusinessEvents.COMMENT_UPDATE,
      { id, text },
      {
        scope:
          comment.isWhispers || comment.refType === CollectionRefTypes.Yuujinchou
            ? EventScope.TO_SYSTEM_ADMIN
            : EventScope.ALL,
      },
    )
  }
}
