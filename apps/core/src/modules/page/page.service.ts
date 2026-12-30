import { forwardRef, Inject, Injectable } from '@nestjs/common'
import { omit } from 'es-toolkit/compat'
import slugify from 'slugify'

import { BizException } from '~/common/exceptions/biz.exception'
import { NoContentCanBeModifiedException } from '~/common/exceptions/no-content-canbe-modified.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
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
import { isReservedPageSlug } from '~/utils/url-slug.util'
import { isDefined } from '~/utils/validator.util'

import { DraftRefType } from '../draft/draft.model'
import { DraftService } from '../draft/draft.service'
import { SlugTrackerService } from '../slug-tracker/slug-tracker.service'
import { PageModel } from './page.model'

@Injectable()
export class PageService {
  constructor(
    @InjectModel(PageModel)
    private readonly pageModel: MongooseModel<PageModel>,
    private readonly imageService: ImageService,
    private readonly fileReferenceService: FileReferenceService,
    private readonly eventManager: EventManagerService,
    private readonly contentProjectionService: ContentProjectionService,
    @Inject(forwardRef(() => DraftService))
    private readonly draftService: DraftService,
    private readonly slugTrackerService?: SlugTrackerService,
  ) {}

  private assertPageSlugAllowed(slug: string) {
    const normalized = slugify(slug)
    if (!normalized) {
      throw new BizException(
        ErrorCodeEnum.InvalidSlug,
        '页面路径无效，请使用包含英文字母、数字或连字符的 slug',
      )
    }
    if (isReservedPageSlug(normalized) || isReservedPageSlug(slug)) {
      throw new BizException(
        ErrorCodeEnum.SlugNotAvailable,
        `页面路径「${slug}」为系统保留字，请更换其他 slug`,
      )
    }
    return normalized
  }

  public get model() {
    return this.pageModel
  }

  public async create(
    doc: PageModel & { draftId?: string; draftVersion?: number },
  ) {
    this.contentProjectionService.populateText(doc)

    const { draftId, draftVersion } = doc
    const normalizedSlug = this.assertPageSlugAllowed(doc.slug)
    const count = await this.model.countDocuments({})
    if (count >= 10) {
      throw new BizException(ErrorCodeEnum.MaxCountLimit)
    }
    // `0` or `undefined` or `null`
    if (!doc.order) {
      doc.order = count + 1
    }
    const res = await this.model.create({
      ...doc,
      slug: normalizedSlug,
      created: new Date(),
      meta: doc.meta
        ? (dbTransforms.json(doc.meta) as unknown as PageModel['meta'])
        : undefined,
    })

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      await this.draftService.linkToPublished(
        draftId,
        res.id,
        DraftRefType.Page,
      )
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Page,
        refId: res.id,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(async () => {
      // Track file references
      await this.fileReferenceService.activateReferences(
        res,
        res.id,
        FileReferenceType.Page,
      )

      if (!isRichContent(res)) {
        this.imageService.saveImageDimensionsFromMarkdownText(
          res.text,
          res.images,
          async (images) => {
            res.images = images
            await res.save()
            this.eventManager.broadcast(BusinessEvents.PAGE_UPDATE, res, {
              scope: EventScope.TO_SYSTEM,
            })
          },
        )
      }
    })

    this.eventManager.emit(
      BusinessEvents.PAGE_CREATE,
      { id: res.id },
      {
        scope: EventScope.TO_SYSTEM_VISITOR,
      },
    )

    if (draftPublishConflict) {
      const plain =
        typeof (res as any).toObject === 'function'
          ? (res as any).toObject()
          : { ...(res as any) }
      return { ...plain, draftPublishConflict: true }
    }
    return res
  }

  public async updateById(
    id: string,
    doc: Partial<PageModel> & { draftId?: string; draftVersion?: number },
  ) {
    const oldDoc = await this.model.findById(id).lean()
    if (!oldDoc) {
      throw new NoContentCanBeModifiedException()
    }
    this.contentProjectionService.populateText(doc, oldDoc)

    const { draftId, draftVersion } = doc

    if (['text', 'title', 'subtitle'].some((key) => isDefined(doc[key]))) {
      doc.modified = new Date()
    }
    if (doc.slug !== undefined) {
      doc.slug = this.assertPageSlugAllowed(doc.slug)
    }

    const newDoc = await this.model
      .findOneAndUpdate(
        { _id: id },
        {
          ...omit(doc, PageModel.protectedKeys),
          ...(doc.meta !== undefined
            ? { meta: doc.meta === null ? null : dbTransforms.json(doc.meta) }
            : {}),
        },
        { new: true },
      )
      .lean({ getters: true })

    if (!newDoc) {
      throw new NoContentCanBeModifiedException()
    }

    if (
      oldDoc.slug &&
      newDoc.slug &&
      oldDoc.slug !== newDoc.slug &&
      this.slugTrackerService
    ) {
      await this.slugTrackerService.createTracker(
        oldDoc.slug,
        ArticleTypeEnum.Page,
        id,
      )
    }

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Page,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(async () => {
      // Update file references
      await this.fileReferenceService.updateReferencesForDocument(
        newDoc,
        newDoc.id,
        FileReferenceType.Page,
      )

      await Promise.all([
        !isRichContent(newDoc) &&
          this.imageService.saveImageDimensionsFromMarkdownText(
            newDoc.text,
            newDoc.images,
            (images) => {
              return this.model
                .updateOne({ _id: id }, { $set: { images } })
                .exec()
            },
          ),
        this.eventManager.emit(
          BusinessEvents.PAGE_UPDATE,
          { id: newDoc.id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
      ])
    })

    return draftPublishConflict
      ? { ...newDoc, draftPublishConflict: true }
      : newDoc
  }

  async findBySlug(slug: string) {
    const direct = await this.model.findOne({ slug }).lean({ getters: true })
    if (direct) {
      return direct
    }
    if (!this.slugTrackerService) {
      return null
    }
    const tracked = await this.slugTrackerService.findTrackerBySlug(
      slug,
      ArticleTypeEnum.Page,
    )
    if (!tracked) {
      return null
    }
    return this.model.findById(tracked.targetId).lean({ getters: true })
  }

  async reorder(seq: Array<{ id: string; order: number }>) {
    const orders = seq.map(($) => $.order)
    const uniq = new Set(orders)
    if (uniq.size !== orders.length) {
      throw new BizException(ErrorCodeEnum.InvalidOrderValue)
    }

    const ids = seq.map(($) => $.id)
    if (ids.length > 0 && typeof this.model.find === 'function') {
      const conflicting = await this.model
        .find({
          _id: { $nin: ids },
          order: { $in: orders },
        })
        .select('_id order')
        .lean()
      if (conflicting.length > 0) {
        throw new BizException(
          ErrorCodeEnum.InvalidOrderValue,
          'order 值与未包含在本次重排中的其他页面冲突',
        )
      }
    }

    await Promise.all(
      seq.map(({ id, order }) =>
        this.model.updateOne({ _id: id }, { $set: { order } }),
      ),
    )

    const eventTasks: Promise<unknown>[] = [
      this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
        scope: EventScope.TO_SYSTEM,
      }),
    ]
    if (ids.length > 0) {
      eventTasks.push(
        this.eventManager.emit(
          BusinessEvents.PAGE_UPDATE,
          { reordered: true, ids },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
      )
    }
    await Promise.all(eventTasks)
  }

  async deleteById(id: string) {
    await Promise.all([
      this.model.deleteOne({
        _id: id,
      }),
      this.draftService.deleteByRef(DraftRefType.Page, id),
      this.fileReferenceService.removeReferencesForDocument(
        id,
        FileReferenceType.Page,
      ),
      this.slugTrackerService?.deleteAllTracker(id),
    ])
    this.eventManager.emit(
      BusinessEvents.PAGE_DELETE,
      { id },
      {
        scope: EventScope.TO_SYSTEM_VISITOR,
      },
    )
  }
}
