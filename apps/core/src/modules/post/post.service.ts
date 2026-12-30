import { Injectable, OnApplicationBootstrap } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { omit } from 'es-toolkit/compat'
import type { AggregatePaginateModel, Document } from 'mongoose'
import { Types } from 'mongoose'
import slugify from 'slugify'

import {
  BizException,
  BusinessException,
} from '~/common/exceptions/biz.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { EventBusEvents } from '~/constants/event-bus.constant'
import {
  CATEGORY_SERVICE_TOKEN,
  DRAFT_SERVICE_TOKEN,
} from '~/constants/injection.constant'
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
import { isDefined } from '~/utils/validator.util'

import type { CategoryService } from '../category/category.service'
import { CommentModel } from '../comment/comment.model'
import { DraftRefType } from '../draft/draft.model'
import type { DraftService } from '../draft/draft.service'
import { SlugTrackerService } from '../slug-tracker/slug-tracker.service'
import { PostModel, relatedPostsPopulate } from './post.model'

@Injectable()
export class PostService implements OnApplicationBootstrap {
  private categoryService: CategoryService
  private draftService: DraftService

  constructor(
    @InjectModel(PostModel)
    private readonly postModel: MongooseModel<PostModel> &
      AggregatePaginateModel<PostModel & Document>,
    @InjectModel(CommentModel)
    private readonly commentModel: MongooseModel<CommentModel>,
    private readonly imageService: ImageService,
    private readonly fileReferenceService: FileReferenceService,
    private readonly eventManager: EventManagerService,
    private readonly slugTrackerService: SlugTrackerService,
    private readonly contentProjectionService: ContentProjectionService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onApplicationBootstrap() {
    this.categoryService = this.moduleRef.get(CATEGORY_SERVICE_TOKEN, {
      strict: false,
    })
    this.draftService = this.moduleRef.get(DRAFT_SERVICE_TOKEN, {
      strict: false,
    })
  }

  get model() {
    return this.postModel
  }

  async create(post: PostModel & { draftId?: string; draftVersion?: number }) {
    this.contentProjectionService.populateText(post)

    const { categoryId, draftId, draftVersion } = post

    const category = await this.categoryService.findCategoryById(
      categoryId as any as string,
    )
    if (!category) {
      throw new BizException(ErrorCodeEnum.CategoryNotFound)
    }

    const slug = post.slug ? slugify(post.slug) : slugify(post.title)
    if (!(await this.isAvailableSlug(slug))) {
      throw new BusinessException(ErrorCodeEnum.SlugNotAvailable)
    }

    const relatedIds = await this.checkRelated(post)
    post.related = relatedIds as any

    const newPost = await this.postModel.create({
      ...post,
      slug,
      categoryId: category.id,
      created: getLessThanNow(post.created),
      modified: null,
      meta: post.meta
        ? (dbTransforms.json(post.meta) as unknown as PostModel['meta'])
        : undefined,
    })

    const doc = newPost.toJSON()
    const cloned = { ...doc }

    // 双向关联
    await this.relatedEachOther(doc, relatedIds)

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      await this.draftService.linkToPublished(draftId, doc.id, DraftRefType.Post)
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Post,
        refId: doc.id,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(async () => {
      const doc = cloned

      // Track file references
      await this.fileReferenceService.activateReferences(
        doc,
        doc.id,
        FileReferenceType.Post,
      )

      await Promise.all([
        !isRichContent(doc) &&
          this.imageService.saveImageDimensionsFromMarkdownText(
            doc.text,
            doc.images,
            (images) => {
              newPost.images = images
              return newPost.save()
            },
          ),
        this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
          scope: EventScope.TO_SYSTEM,
        }),
        this.eventManager.emit(
          BusinessEvents.POST_CREATE,
          { id: doc.id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
      ])
    })

    return draftPublishConflict ? { ...doc, draftPublishConflict: true } : doc
  }

  private async trackSlugChanges(
    oldDocument: PostModel,
    newDocument: Partial<PostModel>,
  ) {
    const createTracker = this.slugTrackerService.createTracker.bind(
      this.slugTrackerService,
    )

    const oldDocumentRefCategory = await this.categoryService.findCategoryById(
      oldDocument.categoryId.toString(),
    )
    if (!oldDocumentRefCategory) {
      throw new BizException(ErrorCodeEnum.CategoryNotFound)
    }
    const oldSlugMeta = {
      slug: oldDocument.slug,
      categorySlug: oldDocumentRefCategory.slug,
    }

    if (newDocument.slug && oldSlugMeta.slug !== newDocument.slug) {
      return trackSlugChanges()
    }
    if (
      newDocument.categoryId &&
      oldDocument.categoryId !== newDocument.categoryId
    ) {
      return trackSlugChanges()
    }

    function trackSlugChanges() {
      return createTracker(
        `/${oldSlugMeta.categorySlug}/${oldSlugMeta.slug}`,
        ArticleTypeEnum.Post,
        oldDocument.id,
      )
    }
  }

  async getPostBySlug(
    categorySlug: string,
    slug: string,
    isAuthenticated?: boolean,
  ) {
    const relatedPopulate = relatedPostsPopulate(isAuthenticated)
    const findTrackedPost = async () => {
      const tracked = await this.slugTrackerService.findTrackerBySlug(
        `/${categorySlug}/${slug}`,
        ArticleTypeEnum.Post,
      )

      if (tracked) {
        return this.postModel
          .findById(tracked.targetId)
          .populate('category')
          .populate(relatedPopulate)
      }
    }

    const categoryDocument = await this.getCategoryBySlug(categorySlug)
    if (!categoryDocument) {
      const trackedPost = await findTrackedPost()
      if (!trackedPost) {
        throw new BizException(ErrorCodeEnum.CategoryNotFound)
      }

      if (!isAuthenticated && !trackedPost.isPublished) {
        throw new BizException(ErrorCodeEnum.PostNotFound)
      }

      return trackedPost
    }

    const queryConditions: any = {
      slug,
      categoryId: categoryDocument._id,
    }

    if (!isAuthenticated) {
      queryConditions.isPublished = true
    }

    const postDocument = await this.model
      .findOne(queryConditions)
      .populate('category')
      .populate(relatedPopulate)

    if (postDocument) return postDocument

    const trackedPost = await findTrackedPost()

    if (trackedPost && !isAuthenticated && !trackedPost.isPublished) {
      throw new BizException(ErrorCodeEnum.PostNotFound)
    }

    return trackedPost
  }

  async updateById(
    id: string,
    data: Partial<PostModel> & { draftId?: string; draftVersion?: number },
  ) {
    const oldDocument = await this.postModel.findById(id)
    if (!oldDocument) {
      throw new BizException(ErrorCodeEnum.PostNotFound)
    }
    this.contentProjectionService.populateText(data, oldDocument)

    const { draftId, draftVersion } = data

    // 看看 category 改了没
    const { categoryId } = data
    if (categoryId && categoryId !== oldDocument.categoryId) {
      const category = await this.categoryService.findCategoryById(
        categoryId as any as string,
      )
      if (!category) {
        throw new BizException(ErrorCodeEnum.CategoryNotFound)
      }
    }
    // 只有修改了 text title slug 的值才触发更新 modified 的时间
    if ([data.text, data.title, data.slug].some((i) => isDefined(i))) {
      const now = new Date()

      data.modified = now
    }

    if (data.slug && data.slug !== oldDocument.slug) {
      data.slug = slugify(data.slug)
      const isAvailableSlug = await this.isAvailableSlug(data.slug)

      if (!isAvailableSlug) {
        throw new BusinessException(ErrorCodeEnum.SlugNotAvailable)
      }
    }

    await this.trackSlugChanges(oldDocument, data)

    // 仅在请求显式传入 relatedId 时更新关联；局部更新（如改分类/上下架）缺省 relatedId 保持原关联不动
    const hasRelatedIdInput =
      Object.prototype.hasOwnProperty.call(data, 'relatedId') &&
      data.relatedId !== undefined

    if (hasRelatedIdInput) {
      const prevRelatedIds = this.extractRelatedIds(oldDocument.related)
      const requested = await this.checkRelated({
        ...data,
        id: oldDocument.id?.toString?.() ?? id,
      })
      const nextRelatedIds = requested.filter(
        (rid) => rid !== String(oldDocument.id ?? id),
      )
      const nextSet = new Set(nextRelatedIds)
      const removedIds = prevRelatedIds.filter((rid) => !nextSet.has(rid))

      data.related = nextRelatedIds as any
      oldDocument.related = nextRelatedIds as any

      if (removedIds.length > 0) {
        await this.removeRelatedFromTargets(String(oldDocument.id ?? id), removedIds)
      }
      if (nextRelatedIds.length > 0) {
        await this.relatedEachOther(oldDocument, nextRelatedIds)
      }
    }

    Object.assign(
      oldDocument,
      omit(data, PostModel.protectedKeys),
      data.meta !== undefined
        ? {
            meta: data.meta === null ? null : dbTransforms.json(data.meta),
          }
        : {},
    )
    if (data.created) {
      const nextCreated = getLessThanNow(data.created)
      if (typeof (oldDocument as any).set === 'function') {
        ;(oldDocument as any).set('created', nextCreated, {
          overwriteImmutable: true,
        })
      } else {
        oldDocument.created = nextCreated
      }
    }

    await oldDocument.save()

    // 处理草稿：仅在草稿类型与预期版本匹配时原子标记为已发布
    let draftPublishConflict = false
    if (draftId) {
      const marked = await this.draftService.markAsPublished(draftId, {
        refType: DraftRefType.Post,
        expectedVersion: draftVersion,
      })
      if (marked && marked.matched === false) {
        draftPublishConflict = true
      }
    }

    scheduleManager.schedule(() => this.afterUpdatePost(id))

    const obj = oldDocument.toObject()
    return draftPublishConflict ? { ...obj, draftPublishConflict: true } : obj
  }

  private async afterUpdatePost(id: string) {
    const doc = await this.postModel
      .findById(id)
      .populate('related', 'title slug category categoryId id _id')
      .lean({ getters: true, autopopulate: true })

    // Update file references
    if (doc) {
      await this.fileReferenceService.updateReferencesForDocument(
        doc,
        doc.id,
        FileReferenceType.Post,
      )
    }

    await Promise.all([
      this.eventManager.emit(EventBusEvents.CleanAggregateCache, null, {
        scope: EventScope.TO_SYSTEM,
      }),
      doc?.text &&
        !isRichContent(doc) &&
        this.imageService.saveImageDimensionsFromMarkdownText(
          doc.text,
          doc.images,
          (images) => {
            return this.postModel.updateOne({ _id: id }, { $set: { images } })
          },
        ),
      doc &&
        this.eventManager.emit(
          BusinessEvents.POST_UPDATE,
          { id: doc.id },
          {
            scope: EventScope.TO_SYSTEM_VISITOR,
          },
        ),
    ])
  }

  async deletePost(id: string) {
    const deletedPost = await this.postModel.findById(id).lean()
    await Promise.all([
      this.model.deleteOne({ _id: id }),
      this.commentModel.deleteMany({
        ref: id,
        refType: CollectionRefTypes.Post,
      }),
      this.draftService.deleteByRef(DraftRefType.Post, id),
      this.removeRelatedEachOther(deletedPost),
      this.slugTrackerService.deleteAllTracker(id),
      this.fileReferenceService.removeReferencesForDocument(
        id,
        FileReferenceType.Post,
      ),
    ])
    await this.eventManager.emit(
      BusinessEvents.POST_DELETE,
      { id },
      {
        scope: EventScope.TO_SYSTEM_VISITOR,
        nextTick: true,
      },
    )
  }

  async getCategoryBySlug(slug: string) {
    return this.categoryService.model.findOne({ slug })
  }

  async isAvailableSlug(slug: string) {
    return (
      slug.length > 0 && (await this.postModel.countDocuments({ slug })) === 0
    )
  }

  private extractRelatedIds(related: unknown): string[] {
    if (!Array.isArray(related)) return []
    const ids: string[] = []
    for (const item of related) {
      if (!item) continue
      const id =
        typeof item === 'string'
          ? item
          : typeof (item as any).toHexString === 'function'
            ? (item as any).toHexString()
            : ((item as any).id?.toString?.() ??
              (item as any)._id?.toString?.() ??
              String(item))
      if (id) ids.push(id)
    }
    return ids
  }

  async checkRelated<
    T extends Partial<Pick<PostModel, 'id' | 'related' | 'relatedId'>>,
  >(data: T): Promise<string[]> {
    if (!data.relatedId || data.relatedId.length === 0) {
      return []
    }

    const requestedIds = Array.from(
      new Set(data.relatedId.map((rid) => String(rid))),
    )
    if (data.id && requestedIds.includes(String(data.id))) {
      throw new BizException(ErrorCodeEnum.PostSelfRelation)
    }

    const relatedPosts = await this.postModel.find({
      _id: { $in: requestedIds },
    })
    const byId = new Map<string, PostModel>()
    for (const post of relatedPosts) {
      const pid = String(post.id ?? (post as any)._id)
      byId.set(pid, post)
    }
    if (byId.size !== requestedIds.length) {
      throw new BizException(ErrorCodeEnum.PostRelatedNotExists)
    }

    // 严格按提交顺序返回 ID
    return requestedIds.map((rid) => String(byId.get(rid)!.id ?? rid))
  }

  async relatedEachOther(post: PostModel, relatedIds: string[]) {
    if (relatedIds.length === 0) return
    const relatedPosts = await this.postModel.find({
      _id: { $in: relatedIds },
    })

    const postId = String(post.id ?? (post as any)._id)
    await Promise.all(
      relatedPosts.map((i) => {
        const set = new Set(this.extractRelatedIds(i.related))
        set.add(postId)
        ;(i.related as string[]) = Array.from(set)

        return i.save()
      }),
    )
  }

  private async removeRelatedFromTargets(postId: string, targetIds: string[]) {
    if (targetIds.length === 0) return
    const relatedPosts = await this.postModel.find({
      _id: { $in: targetIds },
    })
    await Promise.all(
      relatedPosts.map((i) => {
        i.related = ((i.related as any[]) || []).filter((ref) => {
          if (!ref) return false
          const refId =
            typeof ref === 'string'
              ? ref
              : typeof ref.toHexString === 'function'
                ? ref.toHexString()
                : (ref.id?.toString?.() ?? ref._id?.toString?.() ?? String(ref))
          return refId !== postId
        }) as any
        return i.save()
      }),
    )
  }

  async removeRelatedEachOther(post: PostModel | null) {
    if (!post) return
    const postRelatedIds = this.extractRelatedIds(post.related)
    if (postRelatedIds.length === 0) {
      return
    }
    const postId = String(post.id ?? (post as any)._id)
    await this.removeRelatedFromTargets(postId, postRelatedIds)
  }
}
