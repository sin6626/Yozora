import { forwardRef, Inject, Injectable } from '@nestjs/common'
import type { DocumentType } from '@typegoose/typegoose'
import dayjs from 'dayjs'
import { omit } from 'es-toolkit/compat'
import type { PaginateOptions, QueryFilter } from 'mongoose'

import {
  BizException,
  BusinessException,
} from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { NoContentCanBeModifiedException } from '~/common/exceptions/no-content-canbe-modified.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { EventBusEvents } from '~/constants/event-bus.constant'
import { FileReferenceType } from '~/modules/file/file-reference.model'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { ImageService } from '~/processors/helper/helper.image.service'
import { ContentProjectionService } from '~/processors/helper/helper.content-projection.service'
import { InjectModel } from '~/transformers/model.transformer'
import { isRichContent } from '~/utils/content.util'
import { dbTransforms } from '~/utils/db-transform.util'
import { scheduleManager } from '~/utils/schedule.util'
import { getLessThanNow } from '~/utils/time.util'
import {
  buildNotePublicPath,
  buildNoteSeoPath,
  isValidUtcDateParts,
  normalizeNoteSlug,
} from '~/utils/url-slug.util'
import { isDefined, isMongoId } from '~/utils/validator.util'

import { AiSlugBackfillService } from '../ai/ai-writer/ai-slug-backfill.service'
import { CommentService } from '../comment/comment.service'
import { DraftRefType } from '../draft/draft.model'
import { DraftService } from '../draft/draft.service'
import { SlugTrackerService } from '../slug-tracker/slug-tracker.service'
import { NoteModel } from './note.model'

const reachedPublicAt = (now: Date) => ({ $or: [{ publicAt: null }, { publicAt: { $exists: false } }, { publicAt: { $lte: now } }] })

// 访客能读的手记：已发布、没有密码、没有定时公开或公开时间已到（publicAt）。正文类的地方用它：最新一篇、搜索、RSS、最近动态、AI 摘要。
export function publicNoteCondition(now = new Date()) {
  return {
    isPublished: true,
    $and: [
      { $or: [{ password: '' }, { password: undefined }, { password: null }] },
      reachedPublicAt(now),
    ],
  }
}

// 访客列表里能出现的手记（2026-11-15 站长定）：已发布、到了公开时间；带密码的也列出来，但只给标题等几项（redactLockedNotes），
// 正文要输密码才能读。手记列表、话题列表、时间线、前后手记用它。定时公开的到点前仍然整篇不露。
export function listedNoteCondition(now = new Date()) {
  return { isPublished: true, $and: [reachedPublicAt(now)] }
}

// 带密码的手记在访客列表里只留这些：标题、日期、心情天气、话题、回忆项、阅读点赞数。正文、摘要、图片、附加字段、位置、密码一律不给，
// 访客用 select 多要也一样（按白名单留，不按黑名单删）。
const lockedNoteFields = ['_id', 'id', 'nid', 'title', 'created', 'modified', 'mood', 'weather', 'topic', 'topicId', 'bookmark', 'count', 'isPublished', 'isTranslated', 'translationMeta'] as const

@Injectable()
export class NoteService {
  constructor(
    @InjectModel(NoteModel)
    private readonly noteModel: MongooseModel<NoteModel>,
    private readonly imageService: ImageService,
    private readonly fileReferenceService: FileReferenceService,
    private readonly eventManager: EventManagerService,
    private readonly contentProjectionService: ContentProjectionService,
    private readonly slugTrackerService: SlugTrackerService,
    private readonly aiSlugBackfillService: AiSlugBackfillService,
    @Inject(forwardRef(() => CommentService))
    private readonly commentService: CommentService,

    @Inject(forwardRef(() => DraftService))
    private readonly draftService: DraftService,
  ) {}

  public get model() {
    return this.noteModel
  }

  // 每次读取都按当前时间算（原来是写死在服务启动那一刻、还按不存在的旧字段 secret 过滤，定时公开的手记会提前出现）
  public get publicNoteQueryCondition() {
    return publicNoteCondition()
  }

  // 访客列表用：把带密码的那几篇换成只有 lockedNoteFields 的条目并标上 locked: true。哪些有密码在库里查，不把密码读进文档
  // （password 默认不读，读出来的文档上看不出有没有密码）。
  public async redactLockedNotes<T extends object>(items: T[]): Promise<T[]> {
    const idOf = (item: T) => String((item as { _id?: unknown })._id ?? (item as { id?: unknown }).id ?? '')
    const ids = items.map(idOf).filter(isMongoId)
    if (!ids.length) return items
    const lockedIds = new Set(
      (await this.noteModel.find({ _id: { $in: ids }, password: { $nin: [null, ''] } }, '_id').lean()).map((doc) => String(doc._id)),
    )
    if (!lockedIds.size) return items
    return items.map((item) => {
      const id = idOf(item)
      if (!lockedIds.has(id)) return item
      const source = typeof (item as { toObject?: unknown }).toObject === 'function' ? (item as unknown as { toObject: () => Record<string, unknown> }).toObject() : (item as Record<string, unknown>)
      const entry: Record<string, unknown> = { id, locked: true }
      for (const key of lockedNoteFields) if (source[key] !== undefined) entry[key] = source[key]
      return entry as T
    })
  }

  // 后台列表用：批量附加脱敏后的 hasPassword 布尔标记（绝不下发明文 password），供前台链接拼接避开加锁手记 slug。
  public async attachHasPasswordFlag<T extends object>(items: T[]): Promise<T[]> {
    const idOf = (item: T) =>
      String((item as { _id?: unknown })._id ?? (item as { id?: unknown }).id ?? '')
    const ids = items.map(idOf).filter(isMongoId)
    if (!ids.length) return items
    const lockedIds = new Set(
      (
        await this.noteModel
          .find({ _id: { $in: ids }, password: { $nin: [null, ''] } }, '_id')
          .lean()
      ).map((doc) => String(doc._id)),
    )
    return items.map((item) => {
      const id = idOf(item)
      const source =
        typeof (item as { toObject?: unknown }).toObject === 'function'
          ? (item as unknown as { toObject: () => Record<string, unknown> }).toObject()
          : { ...(item as Record<string, unknown>) }
      delete source.password
      source.hasPassword = lockedIds.has(id)
      return source as T
    })
  }

  // 时间线里的手记（aggregate 的 getTimeline 用）：列表规则同 listedNoteCondition，只取标题、日期和拼链接的字段，带密码的标 locked
  public async getTimelineNotes(condition: QueryFilter<NoteModel> = {}, sortBy: 1 | -1 = 1) {
    const notes = await this.noteModel
      .find({ ...listedNoteCondition(), ...condition }, '_id nid slug title weather mood created modified bookmark')
      .sort({ created: sortBy })
      .lean()
    return this.redactLockedNotes(notes)
  }

  public checkNoteIsSecret(note: NoteModel) {
    if (!note.publicAt) {
      return false
    }
    return dayjs(note.publicAt).isAfter(new Date())
  }

  private normalizeSlug(slug?: string | null) {
    return normalizeNoteSlug(slug)
  }

  private resolveSlugInput(slug: unknown): {
    action: 'omit' | 'clear' | 'set'
    value?: string
  } {
    if (slug === undefined) {
      return { action: 'omit' }
    }
    if (slug === null) {
      return { action: 'clear' }
    }
    if (typeof slug !== 'string') {
      throw new BizException(ErrorCodeEnum.InvalidSlug)
    }
    const trimmed = slug.trim()
    if (!trimmed) {
      return { action: 'clear' }
    }
    const normalized = this.normalizeSlug(trimmed)
    if (!normalized) {
      throw new BizException(
        ErrorCodeEnum.InvalidSlug,
        'slug 需包含有效的英文字母或数字',
      )
    }
    return { action: 'set', value: normalized }
  }

  private getDateRange(year: number, month: number, day: number) {
    const start = new Date(Date.UTC(year, month - 1, day))
    const end = new Date(Date.UTC(year, month - 1, day + 1))

    return { start, end }
  }

  public buildSeoPath(note: Pick<NoteModel, 'created' | 'slug'>) {
    return buildNoteSeoPath(note)
  }

  public buildPublicPath(note: Pick<NoteModel, 'created' | 'slug' | 'nid'>) {
    return buildNotePublicPath(note)
  }

  private async ensureSlugAvailable(slug?: string, excludeId?: string) {
    if (!slug) {
      return
    }

    const existing = await this.noteModel.findOne({ slug }).lean()
    if (!existing) {
      return
    }

    const existingId = existing.id ?? existing._id?.toString?.()
    if (excludeId && existingId === excludeId) {
      return
    }

    throw new BusinessException(ErrorCodeEnum.SlugNotAvailable)
  }

  private async trackSeoPathChanges(
    oldDocument: NoteModel,
    nextState: Pick<NoteModel, 'created' | 'slug'>,
    targetId: string,
  ) {
    const oldPath = this.buildSeoPath(oldDocument)
    const nextPath = this.buildSeoPath(nextState)

    if (!oldPath || oldPath === nextPath) {
      return
    }

    return this.slugTrackerService.createTracker(
      oldPath,
      ArticleTypeEnum.Note,
      targetId,
    )
  }

  async findOneByDateAndSlug(
    year: number,
    month: number,
    day: number,
    slug: string,
    options?: { includeLocation?: boolean },
  ) {
    if (!isValidUtcDateParts(year, month, day)) {
      return null
    }

    const normalizedSlug = this.normalizeSlug(slug)
    if (!normalizedSlug) {
      throw new BizException(ErrorCodeEnum.InvalidSlug)
    }

    const { start, end } = this.getDateRange(year, month, day)
    const protectedSelect = `+password ${
      options?.includeLocation ? '+location +coordinates' : ''
    }`

    const direct = await this.noteModel
      .findOne({
        slug: normalizedSlug,
        created: {
          $gte: start,
          $lt: end,
        },
      })
      .select(protectedSelect)
      .lean({ getters: true, autopopulate: true })

    if (direct) {
      return direct
    }

    const tracked = await this.slugTrackerService.findTrackerBySlug(
      `/notes/${year}/${month}/${day}/${normalizedSlug}`,
      ArticleTypeEnum.Note,
    )

    if (!tracked) {
      return null
    }

    const trackedDocument = await this.noteModel
      .findById(tracked.targetId)
      .select(protectedSelect)
      .lean({ getters: true, autopopulate: true })

    if (!trackedDocument) {
      return null
    }

    return trackedDocument
  }

  // 给访客的聚合数据用（GET /aggregate 的 latestNoteId），只看访客能读的手记
  async getLatestNoteId() {
    const note = await this.noteModel
      .findOne(publicNoteCondition())
      .sort({
        created: -1,
      })
      .lean()
    if (!note) {
      throw new CannotFindException()
    }
    return {
      nid: note.nid,
      id: note.id,
    }
  }
  async getLatestOne(
    condition: QueryFilter<DocumentType<NoteModel>> = {},
    projection: any = undefined,
  ) {
    const latest: NoteModel | null = await this.noteModel
      .findOne(condition, projection)
      .sort({
        created: -1,
      })
      .lean({
        getters: true,
        autopopulate: true,
      })

    if (!latest) {
      return null
    }

    // 是否存在上一条记录 (旧记录)
    // 统一：next 为较老的记录  prev 为较新的记录
    const next = await this.noteModel
      .findOne({
        ...condition,
        created: {
          $lt: latest.created,
        },
      })
      .sort({
        created: -1,
      })
      .select('nid _id')
      .lean()

    return {
      latest,
      next,
    }
  }

  checkPasswordToAccess<T extends NoteModel>(
    doc: T,
    password?: string,
  ): boolean {
    if (!doc.password) {
      return true
    }
    if (!password) {
      return false
    }
    return Object.is(password, doc.password)
  }

  private assertValidPasswordInput(password: unknown) {
    if (typeof password === 'string' && password.trim().length === 0) {
      throw new BizException(
        ErrorCodeEnum.InvalidParameter,
        '密码不能为空或纯空白；如需关闭密码保护，请明确传入 null',
      )
    }
  }

  public async create(
    document: NoteModel & { draftId?: string; draftVersion?: number },
  ) {
    this.assertValidPasswordInput(document.password)
    this.contentProjectionService.populateText(document)

    const { draftId, draftVersion } = document
    const slugResolution = this.resolveSlugInput(document.slug)
    const normalizedSlug =
      slugResolution.action === 'set' ? slugResolution.value : undefined

    await this.ensureSlugAvailable(normalizedSlug)

    if (slugResolution.action === 'set' && normalizedSlug) {
      document.slug = normalizedSlug
    } else {
      delete (document as Partial<NoteModel>).slug
    }

    document.created = getLessThanNow(document.created)
    if (document.meta) {
      document.meta = dbTransforms.json(document.meta) as any
    }

    const note = await this.noteModel.create(document)

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      await this.draftService.linkToPublished(
        draftId,
        note.id,
        DraftRefType.Note,
      )
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Note,
        refId: note.id,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(async () => {
      // Track file references
      await this.fileReferenceService.activateReferences(
        note,
        note.id,
        FileReferenceType.Note,
      )

      await Promise.all([
        this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
          scope: EventScope.TO_SYSTEM,
        }),
        this.eventManager.emit(
          BusinessEvents.NOTE_CREATE,
          { id: note.id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
        !normalizedSlug &&
          this.aiSlugBackfillService
            .createBackfillTaskForNotes([note.id])
            .catch(() => undefined),
        !isRichContent(note) &&
          this.imageService.saveImageDimensionsFromMarkdownText(
            note.text,
            note.images,
            (images) => {
              note.images = images
              return note.save()
            },
          ),
      ])
    })

    if (draftPublishConflict) {
      const plain =
        typeof (note as any).toObject === 'function'
          ? (note as any).toObject()
          : { ...(note as any) }
      return { ...plain, draftPublishConflict: true }
    }
    return note
  }

  public async updateById(
    id: string,
    data: Partial<NoteModel> & { draftId?: string; draftVersion?: number },
  ) {
    this.assertValidPasswordInput(data.password)
    const oldDoc = await this.noteModel.findById(id).lean()

    if (!oldDoc) {
      throw new NoContentCanBeModifiedException()
    }
    this.contentProjectionService.populateText(data, oldDoc)

    const { draftId, draftVersion } = data
    const hasSlugInput = Object.prototype.hasOwnProperty.call(data, 'slug')
    const slugResolution = hasSlugInput
      ? this.resolveSlugInput(data.slug)
      : { action: 'omit' as const }
    const normalizedSlug =
      slugResolution.action === 'set' ? slugResolution.value : undefined
    const shouldClearSlug = slugResolution.action === 'clear'

    if (
      slugResolution.action === 'set' &&
      normalizedSlug &&
      normalizedSlug !== oldDoc.slug
    ) {
      await this.ensureSlugAvailable(normalizedSlug, id)
    }

    const hasFieldChanged = (
      [
        'title',
        'text',
        'mood',
        'weather',
        'meta',
        'topicId',
        'slug',
      ] as (keyof NoteModel)[]
    ).some((key) => {
      if (key === 'slug') {
        if (slugResolution.action === 'omit') return false
        return normalizedSlug !== oldDoc.slug
      }
      return isDefined(data[key]) && data[key] !== oldDoc[key]
    })

    const hasContentChanged = ['title', 'text'].some((key) =>
      isDefined(data[key as keyof NoteModel]),
    )

    const nextCreated = data.created ? getLessThanNow(data.created) : undefined

    const setData: Record<string, unknown> = Object.assign(
      {},
      omit(data, NoteModel.protectedKeys.concat('slug' as any)),
      nextCreated
        ? {
            created: nextCreated,
          }
        : {},
      hasFieldChanged
        ? {
            updated: new Date(),
          }
        : {},
      hasContentChanged
        ? {
            modified: new Date(),
          }
        : {},
      data.meta !== undefined
        ? {
            meta: data.meta === null ? null : dbTransforms.json(data.meta),
          }
        : {},
      slugResolution.action === 'set' && normalizedSlug
        ? {
            slug: normalizedSlug,
          }
        : {},
    )
    if (data.password === undefined) {
      delete setData.password
    }

    const updateQuery: Record<string, unknown> = shouldClearSlug
      ? { $set: setData, $unset: { slug: 1 } }
      : setData

    const updated = await this.noteModel
      .findOneAndUpdate(
        {
          _id: id,
        },
        updateQuery,
        {
          new: true,
          timestamps: false,
          ...(nextCreated ? { overwriteImmutable: true } : {}),
        },
      )
      .lean({
        getters: true,
        autopopulate: true,
      })

    if (!updated) {
      throw new NoContentCanBeModifiedException()
    }

    await this.trackSeoPathChanges(
      oldDoc as NoteModel,
      {
        created: updated.created ?? oldDoc.created,
        slug:
          slugResolution.action === 'omit'
            ? oldDoc.slug
            : (updated.slug ?? normalizedSlug),
      } as Pick<NoteModel, 'created' | 'slug'>,
      id,
    )

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Note,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(async () => {
      // Update file references
      await this.fileReferenceService.updateReferencesForDocument(
        updated,
        updated.id,
        FileReferenceType.Note,
      )

      await Promise.all([
        this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
          scope: EventScope.TO_SYSTEM,
        }),
        !isRichContent(updated) &&
          this.imageService.saveImageDimensionsFromMarkdownText(
            updated.text,
            updated.images,
            (images) => {
              return this.model
                .updateOne(
                  {
                    _id: id,
                  },
                  {
                    $set: {
                      images,
                    },
                  },
                )
                .exec()
            },
          ),
      ])
    })

    this.eventManager.emit(
      BusinessEvents.NOTE_UPDATE,
      { id: updated.id },
      { scope: EventScope.TO_SYSTEM_VISITOR },
    )

    return draftPublishConflict
      ? { ...updated, draftPublishConflict: true }
      : updated
  }

  async deleteById(id: string) {
    const doc = await this.noteModel.findById(id)
    if (!doc) {
      return
    }

    await Promise.all([
      this.noteModel.deleteOne({
        _id: id,
      }),
      this.commentService.model.deleteMany({
        ref: id,
        refType: CollectionRefTypes.Note,
      }),
      this.draftService.deleteByRef(DraftRefType.Note, id),
      this.fileReferenceService.removeReferencesForDocument(
        id,
        FileReferenceType.Note,
      ),
      this.slugTrackerService.deleteAllTracker(id),
    ])
    scheduleManager.schedule(async () => {
      await Promise.all([
        this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
          scope: EventScope.TO_SYSTEM,
        }),
        this.eventManager.emit(
          BusinessEvents.NOTE_DELETE,
          { id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
      ])
    })
  }

  async getIdByNid(nid: number) {
    const document = await this.model
      .findOne({
        nid,
      })
      .lean()
    if (!document) {
      return null
    }
    return document._id
  }

  async findOneByIdOrNid(unique: any) {
    if (!isMongoId(unique)) {
      const id = await this.getIdByNid(unique)
      return this.model.findOne({ _id: id })
    }

    return this.model.findById(unique)
  }

  async getNotePaginationByTopicId(
    topicId: string,
    pagination: PaginateOptions = {},
    condition?: QueryFilter<NoteModel>,
  ) {
    const { page = 1, limit = 10, ...rest } = pagination

    return await this.model.paginate(
      {
        topicId,
        ...condition,
      },
      {
        page,
        limit,
        ...rest,
      },
    )
  }
}
