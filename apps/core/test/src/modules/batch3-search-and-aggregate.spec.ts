import { Types } from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { CollectionRefTypes } from '~/constants/db.constant'
import { ActivityController } from '~/modules/activity/activity.controller'
import { ActivityService } from '~/modules/activity/activity.service'
import { AggregateService } from '~/modules/aggregate/aggregate.service'
import { CategoryController } from '~/modules/category/category.controller'
import { NoteController } from '~/modules/note/note.controller'
import {
  listedNoteCondition,
  publicNoteCondition,
} from '~/modules/note/note.service'
import { SearchService } from '~/modules/search/search.service'

describe('Batch 3 Core regressions (#35, #36, #37, #39, #41, #65, #69)', () => {
  describe('[36] Local search ranks globally before slicing with deterministic tie-breakers', () => {
    it('returns identical prefix regardless of page size and supports >50 results pagination', async () => {
      const docs = Array.from({ length: 55 }, (_, i) => {
        const index = i + 1
        const isBest = index === 52
        const isTieA = index === 53
        const isTieB = index === 54
        const idHex = (0x660000000000000000000000n + BigInt(index))
          .toString(16)
          .padStart(24, '0')
        return {
          _id: new Types.ObjectId(idHex),
          id: idHex,
          title: isBest
            ? 'Yozora Search Guide'
            : isTieA || isTieB
              ? 'Yozora Tie Title'
              : `Ordinary Note ${index}`,
          text: isBest
            ? 'Yozora search details'
            : isTieA || isTieB
              ? 'same body'
              : 'mentions yozora once in body',
          slug: `post-${index}`,
          created:
            isTieA || isTieB
              ? new Date('2026-06-01T00:00:00.000Z')
              : new Date(Date.UTC(2026, 0, 1) + index * 60_000),
          modified: new Date(Date.UTC(2026, 0, 1) + index * 60_000),
          category: { id: 'cat1', name: 'Tech', slug: 'tech' },
        }
      })

      let capturedFilter: Record<string, unknown> | undefined
      let capturedSelect = ''
      const postModel = {
        find: vi.fn((filter: Record<string, unknown>) => {
          capturedFilter = filter
          return {
            select: vi.fn((select: string) => {
              capturedSelect = select
              return Promise.resolve(docs)
            }),
          }
        }),
      }

      const service = new SearchService(
        { model: {}, publicNoteQueryCondition: publicNoteCondition() } as any,
        { model: postModel } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      const top5 = await service.searchPost(
        { keyword: 'Yozora', page: 1, size: 5 } as any,
        false,
      )
      const top10 = await service.searchPost(
        { keyword: 'Yozora', page: 1, size: 10 } as any,
        false,
      )
      const page6 = await service.searchPost(
        { keyword: 'Yozora', page: 6, size: 10 } as any,
        false,
      )

      expect(capturedFilter?.isPublished).toBe(true)
      expect(capturedSelect).toContain('text')
      // High-relevance doc #52 (originally beyond page 1) must be #1 for both sizes
      expect(top5.docs[0].slug).toBe('post-52')
      expect(top10.docs[0].slug).toBe('post-52')
      // Deterministic tie-breaker: same weight + same created => higher _id first (#54 before #53)
      expect(top5.docs[1].slug).toBe('post-54')
      expect(top5.docs[2].slug).toBe('post-53')
      // Prefix consistency between quick search (size=5) and full list (size=10)
      expect(top5.docs.map((d) => d.slug)).toEqual(
        top10.docs.slice(0, 5).map((d) => d.slug),
      )
      // Page 6 reaches items 51..55 cleanly
      expect(page6.totalDocs).toBe(55)
      expect(page6.totalPages).toBe(6)
      expect(page6.docs).toHaveLength(5)
      expect(page6.hasPrevPage).toBe(true)
      expect(page6.hasNextPage).toBe(false)
      // Body text is stripped from response
      expect('text' in top5.docs[0]).toBe(false)
    })

    it('includes slug in note search projection and applies publicNoteQueryCondition for guests', async () => {
      let capturedFilter: Record<string, unknown> | undefined
      let capturedSelect = ''
      const noteDocs = [
        {
          _id: new Types.ObjectId('660000000000000000000001'),
          nid: 1,
          slug: 'first-note',
          title: 'Daily log',
          text: 'alpha keyword in body',
          created: new Date('2026-05-01T00:00:00.000Z'),
        },
        {
          _id: new Types.ObjectId('660000000000000000000002'),
          nid: 2,
          slug: 'alpha-title',
          title: 'Alpha Keyword Title',
          text: 'body',
          created: new Date('2026-04-01T00:00:00.000Z'),
        },
      ]

      const noteModel = {
        find: vi.fn((filter: Record<string, unknown>) => {
          capturedFilter = filter
          return {
            select: vi.fn((select: string) => {
              capturedSelect = select
              return Promise.resolve(noteDocs)
            }),
          }
        }),
      }
      const service = new SearchService(
        {
          model: noteModel,
          publicNoteQueryCondition: publicNoteCondition(),
        } as any,
        { model: {} } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      const result = await service.searchNote(
        { keyword: 'Alpha', page: 1, size: 1 } as any,
        false,
      )

      expect(capturedSelect).toContain('slug')
      expect(capturedFilter?.isPublished).toBe(true)
      expect(result.docs).toHaveLength(1)
      expect(result.docs[0].slug).toBe('alpha-title')
      expect(result.hasNextPage).toBe(true)
      expect(result.hasPrevPage).toBe(false)
    })
  })

  describe('[37] Algolia 0-based page pagination flags', () => {
    const runAlgolia = async (page: number, nbPages: number, nbHits: number) => {
      const searchSingleIndex = vi.fn().mockResolvedValue({
        hits: [],
        nbHits,
        nbPages,
        page: page - 1,
        hitsPerPage: 10,
      })
      const service = new SearchService(
        { publicNoteQueryCondition: publicNoteCondition() } as any,
        {} as any,
        {} as any,
        {
          waitForConfigReady: vi.fn().mockResolvedValue({
            algoliaSearchOptions: {
              enable: true,
              appId: 'app',
              apiKey: 'key',
              indexName: 'idx',
            },
          }),
        } as any,
        { getModelByRefType: vi.fn() } as any,
      )
      vi.spyOn(service, 'getAlgoliaSearchClient').mockResolvedValue({
        client: { searchSingleIndex } as any,
        indexName: 'idx',
      })
      return (await service.searchAlgolia({
        keyword: 'test',
        page,
        size: 10,
      } as any)) as any
    }

    it('computes hasPrevPage and hasNextPage accurately across empty, single, middle, and last pages', async () => {
      const empty = await runAlgolia(1, 0, 0)
      expect(empty.pagination.hasPrevPage).toBe(false)
      expect(empty.pagination.hasNextPage).toBe(false)

      const single = await runAlgolia(1, 1, 4)
      expect(single.pagination.hasPrevPage).toBe(false)
      expect(single.pagination.hasNextPage).toBe(false)

      const twoPageFirst = await runAlgolia(1, 2, 15)
      expect(twoPageFirst.pagination.hasPrevPage).toBe(false)
      expect(twoPageFirst.pagination.hasNextPage).toBe(true)

      const twoPageSecond = await runAlgolia(2, 2, 15)
      expect(twoPageSecond.pagination.hasPrevPage).toBe(true)
      expect(twoPageSecond.pagination.hasNextPage).toBe(false)

      const threePageMiddle = await runAlgolia(2, 3, 25)
      expect(threePageMiddle.pagination.hasPrevPage).toBe(true)
      expect(threePageMiddle.pagination.hasNextPage).toBe(true)
    })
  })

  describe('[35] CategoryController tag endpoint handles special characters (#, /, %, spaces, Chinese) without hijacking /categories/tag', () => {
    it('routes exact tag names through GET /categories/tags/by-name?name= without double-decoding or breaking slug="tag"', async () => {
      const findArticleWithTag = vi.fn(async (name: string) => [
        {
          id: 'p1',
          title: `Article for ${name}`,
          slug: 'post-1',
          created: new Date('2026-05-01T00:00:00.000Z'),
        },
      ])
      const findBySlugOrTracked = vi.fn(async (slug: string) =>
        slug === 'tag'
          ? {
              _id: new Types.ObjectId('661111111111111111111199'),
              name: '标签分类',
              slug: 'tag',
            }
          : null,
      )
      const findCategoryPost = vi.fn(async () => [])
      const controller = new CategoryController(
        {
          findArticleWithTag,
          findBySlugOrTracked,
          findCategoryPost,
        } as any,
        {} as any,
        { translateList: vi.fn(({ items }) => items) } as any,
      )

      // Verify Nest route metadata uses nested /tags/by-name (cannot collide with /:query)
      const routePath = Reflect.getMetadata(
        'path',
        CategoryController.prototype.getTagByName,
      )
      expect(routePath).toBe('/tags/by-name')

      for (const specialTag of [
        'C#',
        'CI/CD',
        '100% pass',
        '100%20',
        '前端 笔记',
      ]) {
        const res = await controller.getTagByName(
          { name: specialTag } as any,
          false,
        )
        expect(res.tag).toBe(specialTag)
        expect(res.data).toHaveLength(1)
        expect(findArticleWithTag).toHaveBeenLastCalledWith(specialTag, {
          isPublished: true,
        })
      }

      // Single-segment GET /categories/tag (without ?name=) still resolves category slug === 'tag'
      const catRes = await controller.getCategoryById(
        { query: 'tag' } as any,
        {} as any,
        false,
      )
      expect(findBySlugOrTracked).toHaveBeenCalledWith('tag')
      expect((catRes as any).data.slug).toBe('tag')

      // Legacy path route does NOT double-decode Fastify's already-decoded param (e.g. literal '100%20')
      await controller.getCategoryById(
        { query: '100%20' } as any,
        { tag: true } as any,
        false,
      )
      expect(findArticleWithTag).toHaveBeenLastCalledWith('100%20', {
        isPublished: true,
      })
    })
  })

  describe('[39] NoteController excludeLocked uses publicNoteCondition before DB pagination', () => {
    it('excludes locked notes at query level when excludeLocked=true for guests', async () => {
      const capturedFilters: Record<string, unknown>[] = []
      const noteModel = {
        paginate: vi.fn(async (filter: Record<string, unknown>) => {
          capturedFilters.push(filter)
          return { docs: [], totalDocs: 0, page: 1, totalPages: 1, limit: 10 }
        }),
      }
      const controller = new NoteController(
        { model: noteModel } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await controller.getNotes(
        false,
        { page: 1, size: 10, excludeLocked: true } as any,
      )
      await controller.getNotes(false, { page: 1, size: 10 } as any)

      // First call (excludeLocked=true): must include publicNoteCondition's password exclusion
      expect(capturedFilters[0]).toMatchObject({
        isPublished: true,
        $and: expect.arrayContaining([
          {
            $or: expect.arrayContaining([{ password: null }, { password: '' }]),
          },
        ]),
      })
      // Second call (default): uses listedNoteCondition (no password exclusion)
      const defaultFilterKeys = JSON.stringify(capturedFilters[1])
      expect(defaultFilterKeys).not.toContain('"password":null')
      expect(capturedFilters[1]).toMatchObject({
        isPublished: listedNoteCondition().isPublished,
      })
    })
  })

  describe('[41] ActivityController emits explicit refId/id for likes, posts, and notes', () => {
    it('preserves target refId on like items and id on post/note publish items', async () => {
      const postId = new Types.ObjectId('661111111111111111111111')
      const noteId = new Types.ObjectId('662222222222222222222222')
      const controller = new ActivityController(
        {
          getRecentPublicLikeActivities: vi.fn().mockResolvedValue({
            data: [
              {
                id: 'like-evt-1',
                created: '2026-06-02T00:00:00.000Z',
                payload: { id: postId.toHexString(), type: 'post' },
                ref: { _id: postId, title: 'Same Title', slug: 'post-a' },
              },
              {
                id: 'like-evt-2',
                created: '2026-06-02T01:00:00.000Z',
                payload: { id: noteId.toHexString(), type: 'note' },
                ref: {
                  _id: noteId,
                  nid: 42,
                  slug: 'note-a',
                  title: 'Same Title',
                  created: '2026-05-10T00:00:00.000Z',
                },
              },
            ],
          }),
          getRecentComment: vi.fn().mockResolvedValue([]),
          getRecentPublish: vi.fn().mockResolvedValue({
            recent: [],
            murmur: [],
            post: [
              {
                _id: postId,
                title: 'Same Title',
                slug: 'post-a',
                created: '2026-06-01T00:00:00.000Z',
              },
            ],
            note: [
              {
                _id: noteId,
                nid: 42,
                slug: 'note-a',
                title: 'Same Title',
                created: '2026-05-10T00:00:00.000Z',
              },
            ],
          }),
        } as any,
        {} as any,
        { translateList: vi.fn(({ items }) => items) } as any,
      )

      const res = await controller.getRecentActivities()
      expect(res.like[0].refId).toBe(postId.toHexString())
      expect(res.like[1].refId).toBe(noteId.toHexString())
      expect(res.like[1].slug).toBe('note-a')
      expect(res.like[1].noteCreated).toBe('2026-05-10T00:00:00.000Z')
      expect(res.post[0].id).toBe(postId.toHexString())
      expect(res.note[0].id).toBe(noteId.toHexString())
    })

    it('emits noteCreated on recent note comments from ActivityService.getRecentComment', async () => {
      const noteId = new Types.ObjectId('663333333333333333333333')
      const postId = new Types.ObjectId('664444444444444444444444')
      const noteCreatedAt = new Date('2026-05-01T00:00:00.000Z')
      const commentCreatedAt = new Date('2026-06-15T12:00:00.000Z')

      const commentDocs = [
        {
          created: commentCreatedAt,
          author: 'Reader A',
          text: 'Nice note',
          avatar: '',
          ref: noteId,
          refType: CollectionRefTypes.Note,
        },
        {
          created: commentCreatedAt,
          author: 'Reader B',
          text: 'Nice post',
          avatar: '',
          ref: postId,
          refType: CollectionRefTypes.Post,
        },
      ]

      const fakeDb = {
        collection: vi.fn((name: string) => ({
          find: vi.fn(() => ({
            toArray: vi.fn(async () => {
              if (name === 'notes') {
                return [
                  {
                    _id: noteId,
                    nid: 88,
                    slug: 'cross-day-note',
                    title: '跨日手记',
                    created: noteCreatedAt,
                  },
                ]
              }
              if (name === 'posts') {
                return [
                  {
                    _id: postId,
                    slug: 'some-post',
                    title: '普通文章',
                    created: noteCreatedAt,
                  },
                ]
              }
              return []
            }),
          })),
        })),
      }

      const commentModel = {
        find: vi.fn(() => ({
          sort: vi.fn(() => ({
            skip: vi.fn(() => ({
              limit: vi.fn(() => ({
                lean: vi.fn(async () => commentDocs),
              })),
            })),
          })),
        })),
      }

      const service = new ActivityService(
        {} as any,
        {} as any,
        {} as any,
        {
          model: commentModel,
          fillAndReplaceAvatarUrl: vi.fn(async () => undefined),
        } as any,
        { db: fakeDb } as any,
        {} as any,
        {} as any,
        {
          get: vi.fn(async () => ({ commentShouldAudit: false })),
        } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      const recentComments = await service.getRecentComment(5)
      const noteComment = recentComments.find(
        (c) => c.type === CollectionRefTypes.Note,
      )
      const postComment = recentComments.find(
        (c) => c.type === CollectionRefTypes.Post,
      )

      expect(noteComment).toBeDefined()
      expect(noteComment?.created).toEqual(commentCreatedAt)
      expect((noteComment as any)?.noteCreated).toEqual(noteCreatedAt)
      expect((postComment as any)?.noteCreated).toBeUndefined()
    })
  })

  describe('[65][69] AggregateService public site_info counts & topActivity created sort', () => {
    it('counts only published posts and publicly listed notes in getSiteInfo', async () => {
      const postCountSpy = vi.fn().mockResolvedValue(12)
      const noteCountSpy = vi.fn().mockResolvedValue(8)
      const postFindOneSpy = vi.fn().mockReturnValue({
        lean: vi
          .fn()
          .mockResolvedValue({ created: new Date('2025-01-01T00:00:00.000Z') }),
      })
      const noteFindOneSpy = vi.fn().mockReturnValue({
        lean: vi
          .fn()
          .mockResolvedValue({ created: new Date('2025-02-01T00:00:00.000Z') }),
      })
      const aggregateSpy = vi
        .fn()
        .mockResolvedValue([{ totalCharacters: 1000 }])

      const service = new AggregateService(
        {
          model: {
            countDocuments: postCountSpy,
            findOne: postFindOneSpy,
            aggregate: aggregateSpy,
          },
        } as any,
        {
          model: {
            countDocuments: noteCountSpy,
            findOne: noteFindOneSpy,
            aggregate: aggregateSpy,
          },
        } as any,
        {} as any,
        { model: { aggregate: aggregateSpy } } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )

      const info = await service.getSiteInfo()
      expect(info.postCount).toBe(12)
      expect(info.noteCount).toBe(8)
      expect(postCountSpy).toHaveBeenCalledWith({ isPublished: true })
      expect(postFindOneSpy).toHaveBeenCalledWith(
        { isPublished: true },
        'created',
        { sort: { created: 1 } },
      )
      const noteFilter = noteCountSpy.mock.calls[0][0]
      expect(noteFilter.isPublished).toBe(true)
      expect(JSON.stringify(noteFilter)).toContain('publicAt')
    })

    it('sorts says and recentlies by { created: -1, _id: -1 } in topActivity', async () => {
      const saySort = vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue([]),
      })
      const recentlySort = vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue([]),
      })
      const makeTopChain = () => ({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              lean: vi.fn().mockResolvedValue([]),
              populate: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([]),
              }),
            }),
          }),
        }),
      })

      const service = new AggregateService(
        { model: { find: vi.fn(makeTopChain) } } as any,
        { model: { find: vi.fn(makeTopChain) } } as any,
        {} as any,
        {} as any,
        { model: { find: vi.fn(() => ({ sort: saySort })) } } as any,
        {} as any,
        {} as any,
        { model: { find: vi.fn(() => ({ sort: recentlySort })) } } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await service.topActivity(6, false)
      expect(saySort).toHaveBeenCalledWith({ created: -1, _id: -1 })
      expect(recentlySort).toHaveBeenCalledWith({ created: -1, _id: -1 })
    })
  })
})
