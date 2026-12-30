import { Schema, model, models } from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { BizException } from '~/common/exceptions/biz.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { BusinessEvents } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { EventBusEvents } from '~/constants/event-bus.constant'
import { AggregateService } from '~/modules/aggregate/aggregate.service'
import { AiSlugBackfillService } from '~/modules/ai/ai-writer/ai-slug-backfill.service'
import { CategoryService } from '~/modules/category/category.service'
import { CommentLifecycleService } from '~/modules/comment/comment.lifecycle.service'
import { CommentService } from '~/modules/comment/comment.service'
import { MarkdownService } from '~/modules/markdown/markdown.service'
import { NoteSchema, NoteSlugDateParamsSchema } from '~/modules/note/note.schema'
import { NoteService, publicNoteCondition } from '~/modules/note/note.service'
import { PageService } from '~/modules/page/page.service'
import { PostController } from '~/modules/post/post.controller'
import { PostService } from '~/modules/post/post.service'
import { SlugTrackerService } from '~/modules/slug-tracker/slug-tracker.service'
import { TopicBaseController } from '~/modules/topic/topic.controller'
import { UrlBuilderService } from '~/processors/helper/helper.url-builder.service'
import {
  buildNotePublicPath,
  isReservedPageSlug,
  isValidUtcDateParts,
  normalizeNoteSlug,
} from '~/utils/url-slug.util'

describe('Batch 2: URL canonicalization, slug validation, history redirects & page ordering', () => {
  describe('[#04, #68, #03] Note date validation, slug normalization & explicit clear', () => {
    it('rejects invalid calendar dates like 2026-02-31 while accepting valid leap-year dates', () => {
      expect(isValidUtcDateParts(2026, 2, 31)).toBe(false)
      expect(isValidUtcDateParts(2025, 2, 29)).toBe(false)
      expect(isValidUtcDateParts(2026, 4, 31)).toBe(false)
      expect(isValidUtcDateParts(2024, 2, 29)).toBe(true)
      expect(isValidUtcDateParts(2026, 5, 3)).toBe(true)

      expect(
        NoteSlugDateParamsSchema.safeParse({
          year: '2026',
          month: '2',
          day: '31',
          slug: 'hello',
        }).success,
      ).toBe(false)
      expect(
        NoteSlugDateParamsSchema.safeParse({
          year: '2024',
          month: '2',
          day: '29',
          slug: 'leap-day',
        }).success,
      ).toBe(true)
    })

    it('NoteSchema distinguishes omitted slug (undefined) from explicit blank/null clear (null)', () => {
      const omitted = NoteSchema.parse({ title: 'T', text: 'B' })
      expect(omitted.slug).toBeUndefined()

      const clearedEmpty = NoteSchema.parse({ title: 'T', text: 'B', slug: '' })
      expect(clearedEmpty.slug).toBeNull()

      const clearedSpaces = NoteSchema.parse({
        title: 'T',
        text: 'B',
        slug: '   ',
      })
      expect(clearedSpaces.slug).toBeNull()

      const clearedNull = NoteSchema.parse({
        title: 'T',
        text: 'B',
        slug: null,
      })
      expect(clearedNull.slug).toBeNull()
    })

    it('rejects pure-Chinese or symbol-only slug on create instead of persisting unresolvable slug', async () => {
      const createSpy = vi.fn()
      const noteModel = {
        findOne: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
        create: createSpy,
      }
      const service = new NoteService(
        noteModel as any,
        {} as any,
        {} as any,
        { emit: vi.fn() } as any,
        { populateText: vi.fn() } as any,
        { createTracker: vi.fn(), findTrackerBySlug: vi.fn() } as any,
        { createBackfillTaskForNotes: vi.fn() } as any,
        {} as any,
        {} as any,
      )

      await expect(
        service.create({ title: '中文手记', text: 'body', slug: '我的日记' } as any),
      ).rejects.toThrow(BizException)
      expect(createSpy).not.toHaveBeenCalled()

      await expect(
        service.create({ title: '符号手记', text: 'body', slug: '!!!' } as any),
      ).rejects.toThrow(BizException)
      expect(createSpy).not.toHaveBeenCalled()
    })

    it('explicitly unsets slug in MongoDB when cleared and tracks old SEO path', async () => {
      const created = new Date('2026-05-01T10:00:00.000Z')
      const oldDoc = {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        nid: 14,
        title: '旧日记',
        text: 'body',
        slug: 'old-note',
        created,
      }
      let capturedUpdate: any
      let capturedOpts: any
      const noteModel = {
        findById: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(oldDoc) }),
        findOne: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
        findOneAndUpdate: vi.fn().mockImplementation((_filter, update, opts) => {
          capturedUpdate = update
          capturedOpts = opts
          return {
            lean: vi.fn().mockResolvedValue({
              ...oldDoc,
              slug: undefined,
            }),
          }
        }),
      }
      const slugTrackerService = {
        createTracker: vi.fn().mockResolvedValue(null),
        findTrackerBySlug: vi.fn(),
      }
      const service = new NoteService(
        noteModel as any,
        { saveImageDimensionsFromMarkdownText: vi.fn() } as any,
        { updateReferencesForDocument: vi.fn() } as any,
        { emit: vi.fn() } as any,
        { populateText: vi.fn() } as any,
        slugTrackerService as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await service.updateById(oldDoc.id, { slug: null as any })

      expect(capturedUpdate.$unset).toEqual({ slug: 1 })
      expect(capturedUpdate.$set.slug).toBeUndefined()
      expect(capturedOpts.timestamps).toBe(false)
      expect(slugTrackerService.createTracker).toHaveBeenCalledWith(
        '/notes/2026/5/1/old-note',
        ArticleTypeEnum.Note,
        oldDoc.id,
      )
    })
  })

  describe('[#02, #71] Note date change tracking, historical resolution & mutable created', () => {
    it('passes overwriteImmutable when updating note created date and resolves old date path via slugTracker', async () => {
      const oldCreated = new Date('2026-05-01T12:00:00.000Z')
      const newCreated = new Date('2026-05-05T12:00:00.000Z')
      const docId = '507f1f77bcf86cd799439012'
      const oldDoc = {
        _id: docId,
        id: docId,
        nid: 21,
        title: '改日期手记',
        text: 'body',
        slug: 'moved-day',
        created: oldCreated,
        isPublished: true,
      }
      const updatedDoc = { ...oldDoc, created: newCreated }
      let capturedOpts: any
      const noteModel = {
        findById: vi.fn().mockImplementation(() => ({
          lean: vi.fn().mockResolvedValue(oldDoc),
          select: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue(updatedDoc),
          }),
        })),
        findOne: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue(null),
          }),
        }),
        findOneAndUpdate: vi.fn().mockImplementation((_f, _u, opts) => {
          capturedOpts = opts
          return { lean: vi.fn().mockResolvedValue(updatedDoc) }
        }),
      }
      const trackedEntries = new Map<string, { targetId: string }>()
      const slugTrackerService = {
        createTracker: vi.fn().mockImplementation((slug, type, targetId) => {
          trackedEntries.set(`${type}:${slug}`, { targetId })
          return Promise.resolve({ slug, type, targetId })
        }),
        findTrackerBySlug: vi.fn().mockImplementation((slug, type) => {
          return Promise.resolve(trackedEntries.get(`${type}:${slug}`) ?? null)
        }),
      }
      const service = new NoteService(
        noteModel as any,
        { saveImageDimensionsFromMarkdownText: vi.fn() } as any,
        { updateReferencesForDocument: vi.fn() } as any,
        { emit: vi.fn() } as any,
        { populateText: vi.fn() } as any,
        slugTrackerService as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await service.updateById(docId, { created: newCreated })

      expect(capturedOpts.overwriteImmutable).toBe(true)
      expect(trackedEntries.get('note:/notes/2026/5/1/moved-day')).toEqual({
        targetId: docId,
      })

      // 使用旧日期路径查询时，即使当前 created 已变到 5/5，仍能命中并返回当前文档供 Web 308 跳转
      const found = await service.findOneByDateAndSlug(2026, 5, 1, 'moved-day')
      expect(found?.id).toBe(docId)
      expect(found?.created).toEqual(newCreated)

      // 非法日期直接返回 null
      expect(await service.findOneByDateAndSlug(2026, 2, 31, 'moved-day')).toBeNull()
    })

    it('PostService.updateById mutates immutable Mongoose created timestamp via overwriteImmutable', async () => {
      const schema = new Schema(
        {
          title: String,
          slug: String,
          text: String,
          categoryId: String,
          related: [String],
          meta: Schema.Types.Mixed,
          modified: Date,
        },
        { timestamps: { createdAt: 'created', updatedAt: false } },
      )
      const TestPost =
        models.Batch2ImmutablePost || model('Batch2ImmutablePost', schema)
      const initialCreated = new Date('2025-01-10T00:00:00.000Z')
      const nextCreated = new Date('2024-08-20T00:00:00.000Z')
      const doc = new TestPost({
        title: 'Old',
        slug: 'old-post',
        text: 'body',
        categoryId: 'cat-1',
        created: initialCreated,
      })
      doc.isNew = false
      ;(doc as any).save = vi.fn().mockResolvedValue(doc)

      const postService = new PostService(
        { findById: vi.fn().mockResolvedValue(doc) } as any,
        {} as any,
        {} as any,
        {} as any,
        { emit: vi.fn() } as any,
        { createTracker: vi.fn() } as any,
        { populateText: vi.fn() } as any,
        {} as any,
      )
      ;(postService as any).categoryService = {
        findCategoryById: vi
          .fn()
          .mockResolvedValue({ id: 'cat-1', slug: 'tech' }),
      }

      const result = await postService.updateById(doc.id, {
        created: nextCreated,
      })

      expect(doc.created.toISOString()).toBe(nextCreated.toISOString())
      expect(result.created.toISOString()).toBe(nextCreated.toISOString())
    })
  })

  describe('[#06] SlugTrackerService deterministic upsert & latest-owner lookup', () => {
    it('upserts by (slug, type) and sorts lookup by updatedAt desc, _id desc', async () => {
      const leanUpsert = vi.fn().mockResolvedValue({ targetId: 'post-B' })
      const findOneAndUpdate = vi.fn().mockReturnValue({ lean: leanUpsert })
      const leanFind = vi.fn().mockResolvedValue({ targetId: 'post-B' })
      const sortFind = vi.fn().mockReturnValue({ lean: leanFind })
      const findOne = vi.fn().mockReturnValue({ sort: sortFind })

      const tracker = new SlugTrackerService({
        findOneAndUpdate,
        findOne,
        deleteMany: vi.fn(),
      } as any)

      await tracker.createTracker('/tech/reused', ArticleTypeEnum.Post, 'post-B')
      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { slug: '/tech/reused', type: ArticleTypeEnum.Post },
        expect.objectContaining({
          $set: expect.objectContaining({
            targetId: 'post-B',
            updatedAt: expect.any(Date),
          }),
        }),
        { upsert: true, new: true },
      )

      const hit = await tracker.findTrackerBySlug('/tech/reused', ArticleTypeEnum.Post)
      expect(sortFind).toHaveBeenCalledWith({ updatedAt: -1, _id: -1 })
      expect(hit?.targetId).toBe('post-B')
    })
  })

  describe('[#07, #70, #44, #45] Reserved page slugs, page/category/topic history & reorder', () => {
    it('rejects system routes and language codes while allowing normal page slugs', () => {
      for (const reserved of [
        'notes',
        'posts',
        'preview',
        'api',
        '_next',
        'zh',
        'en',
        'ja',
        'ko',
        'yuujinchou',
        'thinking',
        'feed.xml',
        'sitemap.xml',
      ]) {
        expect(isReservedPageSlug(reserved), reserved).toBe(true)
      }
      for (const allowed of ['me', 'about', 'now', 'uses', 'colophon', 'apiary']) {
        expect(isReservedPageSlug(allowed), allowed).toBe(false)
      }
    })

    it('PageService rejects reserved slug, tracks renamed page slug, and resolves old slug', async () => {
      const tracked = new Map<string, string>()
      const pageDoc = {
        _id: 'page-1',
        id: 'page-1',
        title: '关于我',
        slug: 'about-me',
        text: 'hello',
      }
      const pageModel = {
        countDocuments: vi.fn().mockResolvedValue(1),
        create: vi.fn(),
        findById: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({ ...pageDoc, slug: 'about-sin' }),
        }),
        findOne: vi.fn().mockImplementation((q) => ({
          lean: vi
            .fn()
            .mockResolvedValue(
              q.slug === 'about-sin' ? { ...pageDoc, slug: 'about-sin' } : null,
            ),
        })),
        findOneAndUpdate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({ ...pageDoc, slug: 'about-sin' }),
        }),
      }
      const slugTracker = {
        createTracker: vi.fn().mockImplementation((slug, type, targetId) => {
          tracked.set(`${type}:${slug}`, targetId)
          return Promise.resolve()
        }),
        findTrackerBySlug: vi.fn().mockImplementation((slug, type) => {
          const targetId = tracked.get(`${type}:${slug}`)
          return Promise.resolve(targetId ? { targetId } : null)
        }),
        deleteAllTracker: vi.fn(),
      }
      const eventManager = { emit: vi.fn().mockResolvedValue(undefined) }
      const service = new PageService(
        pageModel as any,
        {} as any,
        { updateReferencesForDocument: vi.fn() } as any,
        eventManager as any,
        { populateText: vi.fn() } as any,
        {} as any,
        slugTracker as any,
      )

      await expect(
        service.create({ title: '坏页面', slug: 'notes', text: 'x' } as any),
      ).rejects.toMatchObject({ status: 400 })
      await expect(
        service.create({ title: '保留字加表情', slug: 'notes ❤️', text: 'x' } as any),
      ).rejects.toThrow(BizException)
      await expect(
        service.create({ title: '预览冲突', slug: 'preview', text: 'x' } as any),
      ).rejects.toThrow(BizException)
      await expect(
        service.create({ title: '语言冲突', slug: 'zh', text: 'x' } as any),
      ).rejects.toThrow(BizException)
      // 阻断项 6：纯中文标准化为空时必须抛 InvalidSlug（422），而不是误报保留字（SlugNotAvailable/400）
      await expect(
        service.create({ title: '中文路径', slug: '中文', text: 'x' } as any),
      ).rejects.toMatchObject({ status: 422 })

      // 修改 slug 时记录旧 slug 映射
      pageModel.findById.mockReturnValueOnce({
        lean: vi.fn().mockResolvedValue(pageDoc),
      })
      await service.updateById('page-1', { slug: 'about-sin' })
      expect(tracked.get('page:about-me')).toBe('page-1')

      // 按旧 slug 查回新页面
      const resolved = await service.findBySlug('about-me')
      expect(resolved?.slug).toBe('about-sin')
    })

    it('PageService.reorder rejects collisions with omitted pages and invalidates aggregate + PAGE_UPDATE cache', async () => {
      const updateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 })
      const emit = vi.fn().mockResolvedValue(undefined)
      const find = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([{ _id: 'page-51', order: 1 }]),
        }),
      })
      const service = new PageService(
        { find, updateOne } as any,
        {} as any,
        {} as any,
        { emit } as any,
        {} as any,
        {} as any,
      )

      await expect(
        service.reorder([
          { id: 'page-1', order: 2 },
          { id: 'page-2', order: 1 },
        ]),
      ).rejects.toThrow(BizException)
      expect(updateOne).not.toHaveBeenCalled()

      // 无冲突时更新并触发缓存失效（携带 24-hex ids 供 Web Webhook 校验）
      find.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([]),
        }),
      })
      const id1 = '507f1f77bcf86cd799439021'
      const id2 = '507f1f77bcf86cd799439022'
      await service.reorder([
        { id: id1, order: 2 },
        { id: id2, order: 1 },
      ])
      expect(updateOne).toHaveBeenCalledTimes(2)
      expect(emit).toHaveBeenCalledWith(
        EventBusEvents.CleanAggregateCache,
        null,
        expect.anything(),
      )
      expect(emit).toHaveBeenCalledWith(
        BusinessEvents.PAGE_UPDATE,
        { reordered: true, ids: [id1, id2] },
        expect.anything(),
      )

      // 空 seq 不应发送无效的 PAGE_UPDATE 批量载荷
      emit.mockClear()
      await service.reorder([])
      expect(emit).not.toHaveBeenCalledWith(
        BusinessEvents.PAGE_UPDATE,
        expect.anything(),
        expect.anything(),
      )
    })

    it('CategoryService tracks category own slug changes and resolves historical category slugs', async () => {
      const tracked = new Map<string, string>()
      const catModel = {
        countDocuments: vi.fn().mockResolvedValue(1),
        findById: vi.fn().mockImplementation(() => ({
          select: vi.fn().mockResolvedValue({ id: 'cat-1', slug: 'old-cat' }),
          lean: vi.fn().mockResolvedValue({ id: 'cat-1', slug: 'new-cat' }),
        })),
        findOne: vi.fn().mockReturnValue({
          sort: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue(null),
          }),
        }),
        findOneAndUpdate: vi
          .fn()
          .mockResolvedValue({ id: 'cat-1', slug: 'new-cat' }),
      }
      const slugTracker = {
        createTracker: vi.fn().mockImplementation((slug, type, targetId) => {
          tracked.set(`${type}:${slug}`, targetId)
          return Promise.resolve()
        }),
        findTrackerBySlug: vi.fn().mockImplementation((slug, type) => {
          const targetId = tracked.get(`${type}:${slug}`)
          return Promise.resolve(targetId ? { targetId } : null)
        }),
        deleteAllTracker: vi.fn(),
      }
      const service = new CategoryService(
        catModel as any,
        { emit: vi.fn() } as any,
        slugTracker as any,
        {} as any,
      )
      ;(service as any).postService = {
        model: { find: vi.fn().mockResolvedValue([]) },
      }

      await service.update('cat-1', { slug: 'new-cat' })
      expect(tracked.get('category:old-cat')).toBe('cat-1')

      const resolved = await service.findBySlugOrTracked('old-cat')
      expect(resolved?.slug).toBe('new-cat')
    })

    it('TopicBaseController tracks topic slug changes and resolves historical topic slugs', async () => {
      const tracked = new Map<string, string>()
      const topicModel = {
        findById: vi.fn().mockImplementation(() => ({
          select: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue({ _id: 'topic-1', slug: 'old-topic' }),
          }),
          lean: vi.fn().mockResolvedValue({ _id: 'topic-1', slug: 'new-topic' }),
        })),
        findOne: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
        findOneAndUpdate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({ _id: 'topic-1', slug: 'new-topic' }),
        }),
      }
      const slugTracker = {
        createTracker: vi.fn().mockImplementation((slug, type, targetId) => {
          tracked.set(`${type}:${slug}`, targetId)
          return Promise.resolve()
        }),
        findTrackerBySlug: vi.fn().mockImplementation((slug, type) => {
          const targetId = tracked.get(`${type}:${slug}`)
          return Promise.resolve(targetId ? { targetId } : null)
        }),
        deleteAllTracker: vi.fn(),
      }
      const controller = new TopicBaseController(
        topicModel as any,
        { broadcast: vi.fn() } as any,
        slugTracker as any,
      )

      await controller.update({ slug: 'new-topic' }, { id: 'topic-1' } as any)
      expect(tracked.get('topic:old-topic')).toBe('topic-1')

      const resolved = await controller.getTopicByTopic({ slug: 'old-topic' })
      expect(resolved.slug).toBe('new-topic')
    })
  })

  describe('[#10, #01, #33, #12] Post get-url, sitemap parity, UrlBuilder, comment anchor & AI backfill', () => {
    it('PostController GET /get-url/:slug returns /posts/<category>/<slug>', async () => {
      const postModel = {
        findOne: vi.fn().mockReturnValue({
          populate: vi.fn().mockResolvedValue({
            slug: 'v1.json',
            category: { slug: '技术笔记' },
          }),
        }),
      }
      const controller = new PostController(
        { model: postModel } as any,
        {} as any,
        {} as any,
        {} as any,
      )
      const res = await controller.getBySlug('v1.json', false)
      expect(res.path).toBe(`/posts/${encodeURIComponent('技术笔记')}/v1.json`)
    })

    it('UrlBuilderService and buildNotePublicPath use canonical date+slug for public notes and nid for locked notes', () => {
      const builder = new UrlBuilderService({} as any)
      expect(
        builder.build({
          title: '公开手记',
          nid: 14,
          slug: 'night-sky',
          created: new Date('2026-05-02T00:15:00.000Z'),
        } as any),
      ).toBe('/notes/2026/5/2/night-sky')

      expect(
        builder.build({
          title: '加锁手记',
          nid: 15,
          slug: 'secret-slug',
          password: '123',
          created: new Date('2026-05-02T00:15:00.000Z'),
        } as any),
      ).toBe('/notes/15')

      expect(
        buildNotePublicPath({
          nid: 16,
          slug: undefined,
          created: new Date('2026-05-02T00:15:00.000Z'),
        }),
      ).toBe('/notes/16')
    })

    it('AggregateService.getSiteMapContent queries notes with publicNoteCondition (excluding locked notes)', async () => {
      let capturedNoteFilter: any
      const aggregate = new AggregateService(
        {
          model: {
            find: vi.fn().mockReturnValue({
              populate: vi.fn().mockResolvedValue([]),
            }),
          },
        } as any,
        {
          model: {
            find: vi.fn().mockImplementation((filter) => {
              capturedNoteFilter = filter
              return { lean: vi.fn().mockResolvedValue([]) }
            }),
          },
          buildPublicPath: (n: any) => buildNotePublicPath(n),
        } as any,
        {} as any,
        {
          model: {
            find: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
          },
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {
          waitForConfigReady: vi
            .fn()
            .mockResolvedValue({ url: { webUrl: 'https://sin6626.me' } }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await aggregate.getSiteMapContent()
      const expected = publicNoteCondition()
      expect(capturedNoteFilter.isPublished).toBe(true)
      expect(capturedNoteFilter.$and[0]).toEqual(expected.$and[0])
    })

    it('CommentLifecycleService selects +password for Note refs so locked note mails never leak slug', async () => {
      const sentSources: any[] = []
      const selectSpy = vi.fn().mockResolvedValue({
        id: '507f1f77bcf86cd799439031',
        nid: 14,
        slug: 'secret-note-slug',
        password: 'pw',
        title: '私密手记',
        created: new Date('2026-05-02T01:00:00.000Z'),
        text: 'body',
      })
      const lifecycle = new CommentLifecycleService(
        {
          findOne: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue({ author: 'Reader', mail: 'r@e.com' }),
          }),
        } as any,
        {
          getModelByRefType: vi.fn().mockReturnValue({
            findById: vi.fn().mockReturnValue({ select: selectSpy }),
          }),
        } as any,
        {
          get: vi.fn().mockResolvedValue({ enable: true }),
          waitForConfigReady: vi.fn().mockResolvedValue({
            url: { webUrl: 'https://sin6626.me' },
            seo: { title: 'Yozora' },
            mailOptions: { from: 'noreply@sin6626.me' },
          }),
        } as any,
        {
          getOwnerInfo: vi
            .fn()
            .mockResolvedValue({ name: 'Sin', mail: 'sin@example.com' }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )
      ;(lifecycle as any).sendCommentNotificationMail = vi
        .fn()
        .mockImplementation(({ source }) => {
          sentSources.push(source)
          return Promise.resolve()
        })

      await lifecycle.sendEmail(
        {
          id: 'cmt123',
          refType: CollectionRefTypes.Note,
          ref: '507f1f77bcf86cd799439031',
          author: 'Guest',
          mail: 'g@example.com',
          text: 'hello',
          created: new Date('2026-05-02T02:00:00.000Z'),
        } as any,
        0 as any,
      )

      expect(selectSpy).toHaveBeenCalledWith('+password')
      expect(sentSources).toHaveLength(1)
      expect(sentSources[0].link).toBe('https://sin6626.me/notes/14#comment-cmt123')

      // 公开手记（无密码）则仍走规范日期+slug 路径 + #comment-<id>
      selectSpy.mockResolvedValueOnce({
        id: '507f1f77bcf86cd799439032',
        nid: 15,
        slug: 'starlight',
        title: '星光',
        created: new Date('2026-05-02T01:00:00.000Z'),
        text: 'body',
      })
      await lifecycle.sendEmail(
        {
          id: 'cmt124',
          refType: CollectionRefTypes.Note,
          ref: '507f1f77bcf86cd799439032',
          author: 'Guest',
          mail: 'g@example.com',
          text: 'hello',
          created: new Date('2026-05-02T02:00:00.000Z'),
        } as any,
        0 as any,
      )
      expect(sentSources[1].link).toBe(
        'https://sin6626.me/notes/2026/5/2/starlight#comment-cmt124',
      )
    })

    it('MarkdownService.extractAllArticle selects +password for notes, and CommentService populates created + sanitized hasPassword', async () => {
      const noteSelectSpy = vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { _id: 'n1', nid: 1, slug: 'secret', password: 'pw', created: new Date('2026-05-01T00:00:00Z') },
        ]),
      })
      const mdService = new MarkdownService(
        {} as any,
        {} as any,
        { find: vi.fn().mockReturnValue({ populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }) }) } as any,
        { find: vi.fn().mockReturnValue({ select: noteSelectSpy }) } as any,
        { find: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }) } as any,
        {} as any,
      )
      const exported = await mdService.extractAllArticle()
      expect(noteSelectSpy).toHaveBeenCalledWith('+password')
      expect(exported.notes[0].password).toBe('pw')

      // CommentService.getComments 必须包含 created 并对 Note 挂脱敏 hasPassword（绝不返回明文 password）
      const lockedNoteId = '507f1f77bcf86cd799439041'
      const publicNoteId = '507f1f77bcf86cd799439042'
      let capturedSelect = ''
      const commentModel = {
        paginate: vi.fn().mockResolvedValue({
          docs: [
            {
              id: 'c1',
              refType: CollectionRefTypes.Note,
              ref: {
                _id: lockedNoteId,
                nid: 21,
                slug: 'locked-slug',
                title: '加锁日记',
                created: '2026-01-10T00:00:00.000Z',
              },
            },
            {
              id: 'c2',
              refType: CollectionRefTypes.Note,
              ref: {
                _id: publicNoteId,
                nid: 22,
                slug: 'open-slug',
                title: '公开日记',
                created: '2026-02-10T00:00:00.000Z',
              },
            },
          ],
        }),
        populate: vi.fn().mockImplementation(async (_docs, opts) => {
          capturedSelect = opts.select
        }),
      }
      const commentService = new CommentService(
        commentModel as any,
        {
          getModelByRefType: vi.fn().mockReturnValue({
            find: vi.fn().mockReturnValue({
              lean: vi.fn().mockResolvedValue([{ _id: lockedNoteId }]),
            }),
          }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )
      ;(commentService as any).fillAndReplaceAvatarUrl = vi.fn().mockResolvedValue(undefined)
      const listRes = await commentService.getComments({ page: 1, size: 10, state: 0 })
      expect(capturedSelect).toContain('created')
      expect((listRes.docs[0].ref as any).hasPassword).toBe(true)
      expect((listRes.docs[0].ref as any).password).toBeUndefined()
      expect((listRes.docs[1].ref as any).hasPassword).toBe(false)

      // NoteService.attachHasPasswordFlag 为后台手记列表提供脱敏 hasPassword
      const noteService = new NoteService(
        {
          find: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue([{ _id: lockedNoteId }]),
          }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )
      const flagged = await noteService.attachHasPasswordFlag([
        { _id: lockedNoteId, nid: 21, slug: 'locked-slug', password: 'leak' },
        { _id: publicNoteId, nid: 22, slug: 'open-slug' },
      ])
      expect((flagged[0] as any).hasPassword).toBe(true)
      expect((flagged[0] as any).password).toBeUndefined()
      expect((flagged[1] as any).hasPassword).toBe(false)
    })

    it('AiSlugBackfillService emits aggregate cache clear and NOTE_UPDATE with 24-hex ids array', async () => {
      let registeredHandler: any
      const emit = vi.fn().mockResolvedValue(undefined)
      const noteId = '507f1f77bcf86cd799439099'
      const noteModel = {
        find: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            sort: vi.fn().mockReturnValue({
              lean: vi
                .fn()
                .mockResolvedValue([{ _id: noteId, nid: 9, title: '夜空笔记' }]),
            }),
          }),
        }),
        findOne: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
        updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
      }

      const service = new AiSlugBackfillService(
        noteModel as any,
        {
          generateSlugByTitleViaOpenAI: vi
            .fn()
            .mockResolvedValue({ slug: 'Night Sky Note' }),
        } as any,
        {
          registerHandler: (h: any) => {
            registeredHandler = h
          },
        } as any,
        {} as any,
        { emit } as any,
      )
      service.onModuleInit()

      await registeredHandler.execute(
        {},
        {
          appendLog: vi.fn().mockResolvedValue(undefined),
          updateProgress: vi.fn().mockResolvedValue(undefined),
          isAborted: () => false,
        },
      )

      expect(normalizeNoteSlug('Night Sky Note')).toBe('night-sky-note')
      expect(emit).toHaveBeenCalledWith(
        EventBusEvents.CleanAggregateCache,
        null,
        expect.anything(),
      )
      expect(emit).toHaveBeenCalledWith(
        BusinessEvents.NOTE_UPDATE,
        { backfilled: 1, ids: [noteId] },
        expect.anything(),
      )
    })
  })
})
