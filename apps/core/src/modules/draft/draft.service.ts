import { Injectable } from '@nestjs/common'
import { Types } from 'mongoose'

import { BizException } from '~/common/exceptions/biz.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { FileReferenceType } from '~/modules/file/file-reference.model'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { ContentProjectionService } from '~/processors/helper/helper.content-projection.service'
import { ContentFormat } from '~/shared/types/content-format.type'
import { InjectModel } from '~/transformers/model.transformer'
import { extractCoverImageUrls } from '~/utils/content.util'
import { dbTransforms } from '~/utils/db-transform.util'

import { DraftHistoryModel, DraftModel, DraftRefType } from './draft.model'
import type { CreateDraftDto, UpdateDraftDto } from './draft.schema'
import { DraftHistoryService } from './draft-history.service'

@Injectable()
export class DraftService {
  constructor(
    @InjectModel(DraftModel)
    private readonly draftModel: MongooseModel<DraftModel>,
    private readonly fileReferenceService: FileReferenceService,
    private readonly draftHistoryService: DraftHistoryService,
    private readonly contentProjectionService: ContentProjectionService,
  ) {}

  get model() {
    return this.draftModel
  }

  private serializeMetaForStorage(meta: unknown): string | null {
    if (meta === undefined || meta === null) return null
    if (typeof meta === 'string') {
      const trimmed = meta.trim()
      if (!trimmed || trimmed === 'null') return null
      return meta
    }
    return dbTransforms.json(meta) as unknown as string
  }

  private parseMetaValue(meta: unknown): Record<string, any> | null | undefined {
    if (meta === undefined) return undefined
    if (meta === null) return null
    if (typeof meta === 'string') {
      try {
        return JSON.parse(meta)
      } catch {
        return null
      }
    }
    return meta as Record<string, any>
  }

  private parseTypeSpecificData(raw: unknown): Record<string, any> | undefined {
    if (raw === undefined || raw === null) return undefined
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw)
      } catch {
        return undefined
      }
    }
    return raw as Record<string, any>
  }

  async create(dto: CreateDraftDto): Promise<DraftModel> {
    const refObjectId = dto.refId
      ? Types.ObjectId.createFromHexString(dto.refId)
      : undefined
    if (refObjectId) {
      const existing = await this.draftModel.findOne({
        refType: dto.refType,
        refId: refObjectId,
      })
      if (existing) {
        return this.update(existing.id, dto)
      }
    }

    this.contentProjectionService.populateDraftText(dto)
    let draft: any
    try {
      draft = await this.draftModel.create({
        ...dto,
        refId: refObjectId,
        typeSpecificData: dto.typeSpecificData
          ? JSON.stringify(dto.typeSpecificData)
          : undefined,
        meta:
          dto.meta === undefined
            ? undefined
            : (this.serializeMetaForStorage(
                dto.meta,
              ) as unknown as DraftModel['meta']),
        version: 1,
        history: [],
      })
    } catch (error: any) {
      // 并发首次创建同一 (refType, refId) 命中部分唯一索引时，回读已有草稿并执行更新
      if (refObjectId && error?.code === 11000) {
        const existing = await this.draftModel.findOne({
          refType: dto.refType,
          refId: refObjectId,
        })
        if (existing) {
          return this.update(existing.id, dto)
        }
      }
      throw error
    }

    if (
      draft.text ||
      draft.content ||
      extractCoverImageUrls(draft.meta).length > 0
    ) {
      await this.fileReferenceService.updateReferencesForDocument(
        draft,
        draft.id,
        FileReferenceType.Draft,
      )
    }

    return this.transformDraft(draft.toObject())
  }

  async update(id: string, dto: UpdateDraftDto): Promise<DraftModel> {
    const draft = await this.draftModel.findById(id)
    if (!draft) {
      throw new BizException(ErrorCodeEnum.DraftNotFound)
    }
    if (
      dto.expectedVersion !== undefined &&
      draft.version !== dto.expectedVersion
    ) {
      throw new BizException(
        ErrorCodeEnum.DraftVersionConflict,
        `预期 v${dto.expectedVersion}，当前 v${draft.version}`,
      )
    }
    this.contentProjectionService.populateDraftText(dto, draft)

    const currentMetaRaw = this.serializeMetaForStorage(draft.meta)
    const currentImages = Array.isArray(draft.images) ? draft.images : []

    const hasContentChange = this.draftHistoryService.hasContentChange(
      {
        title: draft.title,
        text: draft.text,
        content: draft.content,
        contentFormat: draft.contentFormat,
        typeSpecificData: draft.typeSpecificData,
        meta: currentMetaRaw,
        images: currentImages,
      },
      dto,
    )

    let nextHistory = draft.history
    let historyTrimmed = false
    if (
      hasContentChange &&
      (draft.title || draft.text || draft.content || currentMetaRaw)
    ) {
      const { history } = this.draftHistoryService.pushHistoryEntry(
        {
          version: draft.version,
          title: draft.title,
          text: draft.text,
          contentFormat: draft.contentFormat,
          content: draft.content,
          typeSpecificData: draft.typeSpecificData,
          meta: currentMetaRaw,
          images: currentImages,
          savedAt: draft.updated || draft.created || new Date(),
        },
        draft.history,
      )
      historyTrimmed = history.length <= draft.history.length
      nextHistory = history
    }

    const nextTitle = dto.title !== undefined ? dto.title : draft.title
    const nextText = dto.text !== undefined ? dto.text : draft.text
    const nextContent = dto.content !== undefined ? dto.content : draft.content
    const nextFormat =
      dto.contentFormat !== undefined ? dto.contentFormat : draft.contentFormat
    const nextImages = dto.images !== undefined ? dto.images : draft.images
    const nextMeta =
      dto.meta !== undefined
        ? (this.serializeMetaForStorage(dto.meta) as any)
        : draft.meta
    const nextTypeSpecificData =
      dto.typeSpecificData !== undefined
        ? JSON.stringify(dto.typeSpecificData)
        : draft.typeSpecificData
    const nextVersion = hasContentChange ? draft.version + 1 : draft.version

    let savedDraft: any
    if (
      dto.expectedVersion !== undefined &&
      typeof this.draftModel.findOneAndUpdate === 'function'
    ) {
      const casUpdated = await this.draftModel.findOneAndUpdate(
        { _id: id, version: dto.expectedVersion },
        {
          $set: {
            title: nextTitle,
            text: nextText,
            content: nextContent,
            contentFormat: nextFormat,
            images: nextImages,
            meta: nextMeta,
            typeSpecificData: nextTypeSpecificData,
            history: nextHistory,
            version: nextVersion,
            updated: new Date(),
          },
        },
        { new: true },
      )
      if (!casUpdated) {
        const latest = await this.draftModel.findById(id)
        if (!latest) {
          throw new BizException(ErrorCodeEnum.DraftNotFound)
        }
        throw new BizException(
          ErrorCodeEnum.DraftVersionConflict,
          `预期 v${dto.expectedVersion}，当前 v${latest.version}`,
        )
      }
      savedDraft = casUpdated
    } else {
      draft.history = nextHistory
      draft.title = nextTitle
      draft.text = nextText
      draft.content = nextContent
      draft.contentFormat = nextFormat
      draft.images = nextImages
      draft.meta = nextMeta
      draft.typeSpecificData = nextTypeSpecificData
      draft.version = nextVersion
      await draft.save()
      savedDraft = draft
    }

    if (
      dto.text !== undefined ||
      dto.content !== undefined ||
      dto.contentFormat !== undefined ||
      dto.meta !== undefined ||
      historyTrimmed
    ) {
      await this.fileReferenceService.updateReferencesForDocument(
        savedDraft,
        savedDraft.id,
        FileReferenceType.Draft,
      )
    }

    return this.transformDraft(savedDraft.toObject())
  }

  async findById(id: string): Promise<DraftModel | null> {
    const draft = await this.draftModel.findById(id).lean({ getters: true })
    if (!draft) return null

    return this.transformDraft(draft)
  }

  async findByRef(
    refType: DraftRefType,
    refId: string,
  ): Promise<DraftModel | null> {
    const draft = await this.draftModel
      .findOne({
        refType,
        refId: Types.ObjectId.createFromHexString(refId),
      })
      .lean({ getters: true })

    if (!draft) return null

    if (
      draft.publishedVersion !== undefined &&
      draft.publishedVersion === draft.version
    ) {
      return null
    }

    return this.transformDraft(draft)
  }

  async findNewDrafts(refType: DraftRefType): Promise<DraftModel[]> {
    const drafts = await this.draftModel
      .find({
        refType,
        refId: { $exists: false },
      })
      .sort({ updated: -1 })
      .lean({ getters: true })

    return drafts.map((d) => this.transformDraft(d))
  }

  async delete(id: string): Promise<void> {
    const result = await this.draftModel.deleteOne({ _id: id })
    if (result.deletedCount === 0) {
      throw new BizException(ErrorCodeEnum.DraftNotFound)
    }

    await this.fileReferenceService.removeReferencesForDocument(
      id,
      FileReferenceType.Draft,
    )
  }

  async deleteByRef(refType: DraftRefType, refId: string): Promise<void> {
    const refObjectId = Types.ObjectId.createFromHexString(refId)
    const drafts = await this.draftModel
      .find({ refType, refId: refObjectId })
      .select('_id')
      .lean()
    if (drafts.length === 0) return

    await this.draftModel.deleteMany({ refType, refId: refObjectId })
    await Promise.all(
      drafts.map((draft) =>
        this.fileReferenceService.removeReferencesForDocument(
          draft._id.toString(),
          FileReferenceType.Draft,
        ),
      ),
    )
  }

  async getHistory(id: string): Promise<
    Array<{
      version: number
      title: string
      savedAt: Date
      isFullSnapshot: boolean
    }>
  > {
    const draft = await this.draftModel.findById(id).lean()
    if (!draft) {
      throw new BizException(ErrorCodeEnum.DraftNotFound)
    }

    return this.draftHistoryService.getHistorySummary(draft.history)
  }

  async getHistoryVersion(
    id: string,
    version: number,
  ): Promise<
    Omit<DraftHistoryModel, 'typeSpecificData' | 'meta'> & {
      typeSpecificData?: Record<string, any>
      meta?: Record<string, any> | null
      hasMeta: boolean
      hasImages: boolean
    }
  > {
    const draft = await this.draftModel.findById(id).lean()
    if (!draft) {
      throw new BizException(ErrorCodeEnum.DraftNotFound)
    }

    const historyEntry = draft.history.find((h) => h.version === version)
    if (!historyEntry) {
      throw new BizException(ErrorCodeEnum.DraftHistoryNotFound)
    }

    const resolved = this.draftHistoryService.resolveHistoryEntry(
      historyEntry,
      draft.history,
    )
    const hasMeta = resolved.meta !== undefined
    const hasImages = resolved.images !== undefined

    return {
      ...resolved,
      typeSpecificData: this.parseTypeSpecificData(resolved.typeSpecificData),
      meta: hasMeta ? this.parseMetaValue(resolved.meta) : undefined,
      images: hasImages ? resolved.images : undefined,
      hasMeta,
      hasImages,
    }
  }

  async restoreVersion(id: string, version: number): Promise<DraftModel> {
    const draft = await this.draftModel.findById(id)
    if (!draft) {
      throw new BizException(ErrorCodeEnum.DraftNotFound)
    }

    const storedHistory = draft.toObject().history
    const historyEntry = storedHistory.find((h) => h.version === version)
    if (!historyEntry) {
      throw new BizException(ErrorCodeEnum.DraftHistoryNotFound)
    }

    const resolved = {
      ...this.draftHistoryService.resolveHistoryEntry(
        historyEntry,
        storedHistory,
      ),
    }
    this.contentProjectionService.populateDraftText(resolved)

    const currentMetaRaw = this.serializeMetaForStorage(draft.meta)
    const currentImages = Array.isArray(draft.images) ? draft.images : []

    const { history } = this.draftHistoryService.pushHistoryEntry(
      {
        version: draft.version,
        title: draft.title,
        text: draft.text,
        contentFormat: draft.contentFormat,
        content: draft.content,
        typeSpecificData: draft.typeSpecificData,
        meta: currentMetaRaw,
        images: currentImages,
        savedAt: draft.updated || new Date(),
      },
      storedHistory,
    )
    draft.history = history

    draft.title = resolved.title
    draft.text = resolved.text ?? ''
    draft.content = resolved.content
    draft.contentFormat = resolved.contentFormat ?? ContentFormat.Markdown
    draft.typeSpecificData = resolved.typeSpecificData
    // 仅当历史快照显式记录了 meta / images 时才覆盖，老快照缺字段时保留当前值，绝不静默清空
    if (resolved.meta !== undefined) {
      draft.meta = resolved.meta as any
    }
    if (resolved.images !== undefined) {
      draft.images = resolved.images
    }
    draft.version = draft.version + 1

    await draft.save()
    await this.fileReferenceService.updateReferencesForDocument(
      draft,
      draft.id,
      FileReferenceType.Draft,
    )
    return this.transformDraft(draft.toObject())
  }

  async linkToPublished(
    draftId: string,
    publishedId: string,
    refType?: DraftRefType,
  ): Promise<void> {
    const filter: Record<string, any> = { _id: draftId }
    if (refType) filter.refType = refType
    if (typeof this.draftModel.updateOne === 'function') {
      await this.draftModel.updateOne(filter, {
        $set: { refId: Types.ObjectId.createFromHexString(publishedId) },
      })
      return
    }
    await this.draftModel.findByIdAndUpdate(draftId, {
      refId: Types.ObjectId.createFromHexString(publishedId),
    })
  }

  async markAsPublished(
    draftId: string,
    options?: {
      refType?: DraftRefType
      refId?: string
      expectedVersion?: number
    },
  ): Promise<{ matched: boolean; currentVersion?: number }> {
    if (
      options?.expectedVersion !== undefined &&
      typeof this.draftModel.updateOne === 'function'
    ) {
      const filter: Record<string, any> = {
        _id: draftId,
        version: options.expectedVersion,
      }
      if (options.refType) filter.refType = options.refType
      const updateFields: Record<string, any> = {
        publishedVersion: options.expectedVersion,
      }
      if (options.refId) {
        updateFields.refId = Types.ObjectId.createFromHexString(options.refId)
      }
      const res = await this.draftModel.updateOne(filter, {
        $set: updateFields,
      })
      if (res.matchedCount > 0) {
        return { matched: true, currentVersion: options.expectedVersion }
      }
      const current = await this.draftModel.findById(draftId)
      return { matched: false, currentVersion: current?.version }
    }

    const draft = await this.draftModel.findById(draftId)
    if (!draft) return { matched: false }
    if (options?.refType && draft.refType !== options.refType) {
      return { matched: false, currentVersion: draft.version }
    }
    if (
      options?.expectedVersion !== undefined &&
      draft.version !== options.expectedVersion
    ) {
      return { matched: false, currentVersion: draft.version }
    }

    draft.publishedVersion = draft.version
    if (options?.refId) {
      draft.refId = Types.ObjectId.createFromHexString(options.refId)
    }
    await draft.save()
    return { matched: true, currentVersion: draft.version }
  }

  private transformDraft(draft: DraftModel): DraftModel {
    if (draft.typeSpecificData && typeof draft.typeSpecificData === 'string') {
      try {
        ;(draft as any).typeSpecificData = JSON.parse(draft.typeSpecificData)
      } catch {
        // keep as is
      }
    }
    if (typeof (draft as any).meta === 'string') {
      ;(draft as any).meta = this.parseMetaValue((draft as any).meta)
    }
    return draft
  }
}
