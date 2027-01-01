import { ObjectId } from 'mongodb'
import { describe, expect, it, vi } from 'vitest'

import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import {
  CollectionRefTypes,
  MURMUR_COLLECTION_NAME,
  NOTE_COLLECTION_NAME,
  PAGE_COLLECTION_NAME,
  POST_COLLECTION_NAME,
  RECENTLY_COLLECTION_NAME,
} from '~/constants/db.constant'
import { Activity } from '~/modules/activity/activity.constant'
import { ActivityController } from '~/modules/activity/activity.controller'
import { ActivityService } from '~/modules/activity/activity.service'
import { AggregateService } from '~/modules/aggregate/aggregate.service'
import { CommentState } from '~/modules/comment/comment.model'
import { NoteController } from '~/modules/note/note.controller'
import { NoteSchema, PartialNoteSchema } from '~/modules/note/note.schema'
import { NoteService } from '~/modules/note/note.service'

describe('Batch 1A: visibility & privacy boundaries (15, 30, 31, 32)', () => {
  describe('[15] Note password schema & service guards', () => {
    it('rejects empty or whitespace-only password strings instead of silently turning them into null', () => {
      expect(() =>
        NoteSchema.parse({ title: 'T', text: 'body', password: '' }),
      ).toThrow()
      expect(() =>
        NoteSchema.parse({ title: 'T', text: 'body', password: '   ' }),
      ).toThrow()
      expect(() => PartialNoteSchema.parse({ password: '' })).toThrow()
      expect(() => PartialNoteSchema.parse({ password: ' \t ' })).toThrow()
    })

    it('distinguishes omitted password (undefined), explicit disable (null), and non-empty password', () => {
      const omitted = PartialNoteSchema.parse({ title: 'Keep password' })
      expect(omitted.password).toBeUndefined()

      const disabled = PartialNoteSchema.parse({ password: null })
      expect(disabled.password).toBeNull()

      const set = NoteSchema.parse({
        title: 'Locked',
        text: 'secret',
        password: 'my-secret',
      })
      expect(set.password).toBe('my-secret')
    })

    it('NoteService rejects empty/whitespace password on create/update and keeps existing password when omitted', async () => {
      const findOneAndUpdate = vi.fn().mockImplementation((_q, update) => ({
        lean: vi.fn().mockResolvedValue({
          id: 'note-1',
          _id: 'note-1',
          title: 'Locked',
          text: 'body',
          ...update,
        }),
      }))
      const noteModel = {
        findById: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: 'note-1',
            id: 'note-1',
            title: 'Locked',
            text: 'body',
            password: 'old-secret',
            created: new Date('2026-01-01T00:00:00Z'),
          }),
        }),
        findOneAndUpdate,
        create: vi.fn(),
      }
      const service = new NoteService(
        noteModel as any,
        { saveImageDimensionsFromMarkdownText: vi.fn() } as any,
        {
          activateReferences: vi.fn(),
          updateReferencesForDocument: vi.fn(),
          removeReferencesForDocument: vi.fn(),
        } as any,
        { emit: vi.fn() } as any,
        { populateText: vi.fn() } as any,
        { createTracker: vi.fn() } as any,
        { createBackfillTaskForNotes: vi.fn() } as any,
        { model: { deleteMany: vi.fn() } } as any,
        { linkToPublished: vi.fn(), markAsPublished: vi.fn() } as any,
      )

      await expect(
        service.create({ title: 'T', text: 'b', password: '' } as any),
      ).rejects.toThrow(BizException)
      await expect(
        service.updateById('note-1', { password: '   ' }),
      ).rejects.toThrow(BizException)

      // Omitted password must NOT write password into findOneAndUpdate payload
      await service.updateById('note-1', { title: 'Renamed' })
      const omittedPayload = findOneAndUpdate.mock.calls[0][1]
      expect('password' in omittedPayload).toBe(false)

      // Explicit null disables encryption
      await service.updateById('note-1', { password: null })
      const clearedPayload = findOneAndUpdate.mock.calls[1][1]
      expect(clearedPayload.password).toBeNull()
    })
  })

  describe('[30] ActivityService.getRecentPublish filters unpublished posts', () => {
    it('passes isPublished: true to the posts collection query before sort/limit', async () => {
      const queries: Record<string, any> = {}
      const makeCursor = (rows: any[]) => ({
        project: vi.fn().mockReturnThis(),
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue(rows),
      })
      const db = {
        collection: vi.fn((name: string) => ({
          find: vi.fn((filter: any = {}) => {
            queries[name] = filter
            return makeCursor([])
          }),
        })),
      }
      const service = new ActivityService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { db } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await service.getRecentPublish()
      expect(queries[POST_COLLECTION_NAME]).toEqual({ isPublished: true })
      expect(queries[NOTE_COLLECTION_NAME]).toMatchObject({ isPublished: true })
      expect(queries[RECENTLY_COLLECTION_NAME]).toEqual({})
      expect(queries[MURMUR_COLLECTION_NAME]).toEqual({})
    })
  })

  describe('[31] ActivityService filters withdrawn posts and scheduled/locked notes from recent comments and likes, and backfills', () => {
    it('getRecentComment skips comments on withdrawn posts and scheduled/locked notes and backfills up to 3 visible comments', async () => {
      const withdrawnPostId = new ObjectId()
      const scheduledNoteId = new ObjectId()
      const lockedNoteId = new ObjectId()
      const visiblePostId = new ObjectId()
      const visibleNoteId = new ObjectId()
      const visiblePageId = new ObjectId()

      const allComments = [
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:06:00Z'),
          author: 'A',
          text: 'comment on withdrawn post',
          ref: withdrawnPostId,
          refType: CollectionRefTypes.Post,
        },
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:05:00Z'),
          author: 'B',
          text: 'comment on scheduled note',
          ref: scheduledNoteId,
          refType: CollectionRefTypes.Note,
        },
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:04:00Z'),
          author: 'C',
          text: 'comment on locked note',
          ref: lockedNoteId,
          refType: CollectionRefTypes.Note,
        },
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:03:00Z'),
          author: 'D',
          text: 'comment on visible post',
          ref: visiblePostId,
          refType: CollectionRefTypes.Post,
        },
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:02:00Z'),
          author: 'E',
          text: 'comment on visible note',
          ref: visibleNoteId,
          refType: CollectionRefTypes.Note,
        },
        {
          _id: new ObjectId(),
          created: new Date('2026-12-30T10:01:00Z'),
          author: 'F',
          text: 'comment on visible page',
          ref: visiblePageId,
          refType: CollectionRefTypes.Page,
        },
      ]

      const postRows = [
        {
          _id: withdrawnPostId,
          title: 'Withdrawn Secret Post',
          slug: 'withdrawn',
          isPublished: false,
        },
        {
          _id: visiblePostId,
          title: 'Public Post',
          slug: 'public-post',
          isPublished: true,
        },
      ]
      const noteRows = [
        {
          _id: scheduledNoteId,
          nid: 101,
          title: 'Future Scheduled Note',
          isPublished: true,
          password: null,
          publicAt: new Date(Date.now() + 86_400_000),
        },
        {
          _id: lockedNoteId,
          nid: 102,
          title: 'Password Locked Note',
          isPublished: true,
          password: 'secret',
          publicAt: null,
        },
        {
          _id: visibleNoteId,
          nid: 103,
          title: 'Public Note',
          isPublished: true,
          password: null,
          publicAt: null,
        },
      ]
      const pageRows = [
        { _id: visiblePageId, title: 'About Page', slug: 'about' },
      ]

      const matchesFilter = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true
        for (const [k, v] of Object.entries(filter)) {
          if (k === '_id' && (v as any)?.$in) {
            const ids = (v as any).$in.map((x: any) => x.toString())
            if (!ids.includes(doc._id.toString())) return false
          } else if (k === '$and') {
            if (!(v as any[]).every((sub) => matchesFilter(doc, sub)))
              return false
          } else if (k === '$or') {
            if (!(v as any[]).some((sub) => matchesFilter(doc, sub)))
              return false
          } else if (v && typeof v === 'object' && '$lte' in v) {
            if (!(doc[k] instanceof Date && doc[k] <= (v as any).$lte))
              return false
          } else if (v && typeof v === 'object' && '$exists' in v) {
            if ((doc[k] !== undefined) !== (v as any).$exists) return false
          } else if (doc[k] !== v) {
            return false
          }
        }
        return true
      }

      const collections: Record<string, any[]> = {
        [POST_COLLECTION_NAME]: postRows,
        [NOTE_COLLECTION_NAME]: noteRows,
        [PAGE_COLLECTION_NAME]: pageRows,
        [RECENTLY_COLLECTION_NAME]: [],
      }

      const db = {
        collection: vi.fn((name: string) => ({
          find: vi.fn((filter: any = {}) => ({
            toArray: vi
              .fn()
              .mockResolvedValue(
                (collections[name] ?? []).filter((d) =>
                  matchesFilter(d, filter),
                ),
              ),
          })),
        })),
      }

      const commentModel = {
        find: vi.fn(() => {
          let skipVal = 0
          let limitVal = allComments.length
          const chain: any = {
            populate: vi.fn().mockReturnThis(),
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn((n: number) => {
              skipVal = n
              return chain
            }),
            limit: vi.fn((n: number) => {
              limitVal = n
              return chain
            }),
            lean: vi.fn().mockReturnThis(),
            then: (resolve: any, reject: any) =>
              Promise.resolve(
                allComments.slice(skipVal, skipVal + limitVal).map((c) => ({
                  ...c,
                  ref:
                    typeof c.ref === 'object' && c.ref instanceof ObjectId
                      ? c.ref
                      : c.ref,
                })),
              ).then(resolve, reject),
          }
          return chain
        }),
      }

      const service = new ActivityService(
        {} as any,
        {} as any,
        {} as any,
        {
          model: commentModel,
          fillAndReplaceAvatarUrl: vi.fn().mockResolvedValue(undefined),
        } as any,
        { db } as any,
        {} as any,
        {} as any,
        {
          get: vi.fn().mockResolvedValue({ commentShouldAudit: false }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
      )

      const recent = await service.getRecentComment()
      expect(recent.map((r) => r.title)).toEqual([
        'Public Post',
        'Public Note',
        'About Page',
      ])
      expect(JSON.stringify(recent)).not.toContain('Withdrawn Secret Post')
      expect(JSON.stringify(recent)).not.toContain('Future Scheduled Note')
      expect(JSON.stringify(recent)).not.toContain('Password Locked Note')
    })

    it('getRecentActivities excludes likes on withdrawn posts and scheduled notes and backfills up to 5 visible likes', async () => {
      const withdrawnPostId = new ObjectId()
      const scheduledNoteId = new ObjectId()
      const pubPost1 = new ObjectId()
      const pubPost2 = new ObjectId()
      const pubNote1 = new ObjectId()
      const pubNote2 = new ObjectId()
      const pubPost3 = new ObjectId()

      const likeDocs = [
        {
          _id: new ObjectId(),
          id: 'l1',
          type: Activity.Like,
          created: new Date('2026-12-30T10:07:00Z'),
          payload: { type: 'post', id: withdrawnPostId.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l2',
          type: Activity.Like,
          created: new Date('2026-12-30T10:06:00Z'),
          payload: { type: 'note', id: scheduledNoteId.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l3',
          type: Activity.Like,
          created: new Date('2026-12-30T10:05:00Z'),
          payload: { type: 'post', id: pubPost1.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l4',
          type: Activity.Like,
          created: new Date('2026-12-30T10:04:00Z'),
          payload: { type: 'note', id: pubNote1.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l5',
          type: Activity.Like,
          created: new Date('2026-12-30T10:03:00Z'),
          payload: { type: 'post', id: pubPost2.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l6',
          type: Activity.Like,
          created: new Date('2026-12-30T10:02:00Z'),
          payload: { type: 'note', id: pubNote2.toHexString() },
        },
        {
          _id: new ObjectId(),
          id: 'l7',
          type: Activity.Like,
          created: new Date('2026-12-30T10:01:00Z'),
          payload: { type: 'post', id: pubPost3.toHexString() },
        },
      ]

      const posts = [
        { _id: withdrawnPostId, title: 'Withdrawn Post', slug: 'w', isPublished: false },
        { _id: pubPost1, title: 'Pub Post 1', slug: 'p1', isPublished: true },
        { _id: pubPost2, title: 'Pub Post 2', slug: 'p2', isPublished: true },
        { _id: pubPost3, title: 'Pub Post 3', slug: 'p3', isPublished: true },
      ]
      const notes = [
        {
          _id: scheduledNoteId,
          nid: 201,
          title: 'Future Note',
          isPublished: true,
          password: null,
          publicAt: new Date(Date.now() + 86_400_000),
        },
        {
          _id: pubNote1,
          nid: 202,
          title: 'Pub Note 1',
          isPublished: true,
          password: null,
          publicAt: null,
        },
        {
          _id: pubNote2,
          nid: 203,
          title: 'Pub Note 2',
          isPublished: true,
          password: null,
          publicAt: null,
        },
      ]

      const matchesFilter = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true
        for (const [k, v] of Object.entries(filter)) {
          if (k === '_id' && (v as any)?.$in) {
            const ids = (v as any).$in.map((x: any) => x.toString())
            if (!ids.includes(doc._id.toString())) return false
          } else if (k === '$and') {
            if (!(v as any[]).every((sub) => matchesFilter(doc, sub)))
              return false
          } else if (k === '$or') {
            if (!(v as any[]).some((sub) => matchesFilter(doc, sub)))
              return false
          } else if (v && typeof v === 'object' && '$lte' in v) {
            if (!(doc[k] instanceof Date && doc[k] <= (v as any).$lte))
              return false
          } else if (v && typeof v === 'object' && '$exists' in v) {
            if ((doc[k] !== undefined) !== (v as any).$exists) return false
          } else if (doc[k] !== v) {
            return false
          }
        }
        return true
      }

      const collections: Record<string, any[]> = {
        [POST_COLLECTION_NAME]: posts,
        [NOTE_COLLECTION_NAME]: notes,
        [RECENTLY_COLLECTION_NAME]: [],
        [MURMUR_COLLECTION_NAME]: [],
      }

      const db = {
        collection: vi.fn((name: string) => ({
          find: vi.fn((filter: any = {}) => ({
            project: vi.fn().mockReturnThis(),
            sort: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            toArray: vi
              .fn()
              .mockResolvedValue(
                (collections[name] ?? []).filter((d) =>
                  matchesFilter(d, filter),
                ),
              ),
          })),
        })),
      }

      const activityModel = {
        find: vi.fn(() => {
          let skipVal = 0
          let limitVal = likeDocs.length
          const chain: any = {
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn((n: number) => {
              skipVal = n
              return chain
            }),
            limit: vi.fn((n: number) => {
              limitVal = n
              return chain
            }),
            lean: vi.fn().mockReturnThis(),
            then: (resolve: any, reject: any) =>
              Promise.resolve(
                likeDocs.slice(skipVal, skipVal + limitVal),
              ).then(resolve, reject),
          }
          return chain
        }),
        paginate: vi.fn().mockImplementation(async (_q, { page = 1, limit = 5 }) => ({
          docs: likeDocs.slice((page - 1) * limit, page * limit).map((d) => ({
            ...d,
            toJSON: () => ({ ...d }),
          })),
          totalDocs: likeDocs.length,
          limit,
          page,
          totalPages: 2,
          hasNextPage: page * limit < likeDocs.length,
          hasPrevPage: page > 1,
        })),
      }

      const service = new ActivityService(
        {} as any,
        {} as any,
        activityModel as any,
        {
          model: {
            find: vi.fn(() => ({
              populate: vi.fn().mockReturnThis(),
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockReturnThis(),
              lean: vi.fn().mockResolvedValue([]),
            })),
          },
          fillAndReplaceAvatarUrl: vi.fn().mockResolvedValue(undefined),
        } as any,
        { db } as any,
        {} as any,
        {} as any,
        {
          get: vi.fn().mockResolvedValue({ commentShouldAudit: false }),
        } as any,
        {} as any,
        {} as any,
        { findReaderInIds: vi.fn().mockResolvedValue([]) } as any,
      )

      const controller = new ActivityController(
        service,
        {} as any,
        {} as any,
      )
      const res = await controller.getRecentActivities()
      expect(res.like.map((l: any) => l.title)).toEqual([
        'Pub Post 1',
        'Pub Note 1',
        'Pub Post 2',
        'Pub Note 2',
        'Pub Post 3',
      ])
      expect(JSON.stringify(res.like)).not.toContain('Withdrawn Post')
      expect(JSON.stringify(res.like)).not.toContain('Future Note')
    })
  })

  describe('[32] Scheduled notes hide all metadata before publicAt across detail & aggregate', () => {
    it('NoteController rejects unauthenticated access to future publicAt notes on /nid and /:year/:month/:day/:slug even with password', async () => {
      const futureNote = {
        id: 'note-future',
        _id: 'note-future',
        nid: 42,
        title: 'Secret Future Title',
        text: 'Secret body',
        meta: { cover: 'https://img.example/future-cover.png' },
        password: 'pw',
        publicAt: new Date(Date.now() + 86_400_000),
        isPublished: true,
        created: new Date('2026-12-30T00:00:00Z'),
      }

      const noteService = {
        model: {
          findOne: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnThis(),
            sort: vi.fn().mockReturnThis(),
            lean: vi.fn().mockResolvedValue(futureNote),
          }),
        },
        findOneByDateAndSlug: vi.fn().mockResolvedValue(futureNote),
        checkNoteIsSecret: (n: any) =>
          Boolean(n.publicAt && new Date(n.publicAt) > new Date()),
        checkPasswordToAccess: (n: any, pw?: string) =>
          !n.password || n.password === pw,
        redactLockedNotes: vi.fn(async (items: any[]) => items),
      }
      const controller = new NoteController(
        noteService as any,
        { getThisRecordIsLiked: vi.fn().mockResolvedValue(false) } as any,
        {
          translateArticle: vi.fn().mockResolvedValue({
            title: futureNote.title,
            text: futureNote.text,
            isTranslated: false,
          }),
        } as any,
        {} as any,
      )

      await expect(
        controller.getNoteByNid(
          { nid: 42 } as any,
          false,
          { password: 'pw' } as any,
          { ip: '127.0.0.1' } as any,
        ),
      ).rejects.toThrow(CannotFindException)

      await expect(
        controller.getNoteByDateAndSlug(
          { year: 2026, month: 12, day: 30, slug: 'future' } as any,
          false,
          { password: 'pw' } as any,
          { ip: '127.0.0.1' } as any,
        ),
      ).rejects.toThrow(CannotFindException)

      // Authenticated owner can still read the scheduled note
      const ownerRes = await controller.getNoteByNid(
        { nid: 42 } as any,
        true,
        { single: true } as any,
        { ip: '127.0.0.1' } as any,
      )
      expect((ownerRes as any).title).toBe('Secret Future Title')
    })

    it('AggregateService.topActivity and getLatest apply publicAt filter for unauthenticated callers', async () => {
      const noteFilters: any[] = []
      const makeChain = (res: any) => ({
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        populate: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue(res),
      })
      const noteModel = {
        find: vi.fn((filter: any) => {
          noteFilters.push(filter)
          return makeChain([])
        }),
      }
      const postModel = {
        find: vi.fn(() => makeChain([])),
      }
      const sayModel = {
        find: vi.fn(() => ({
          sort: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })),
      }
      const recentlyModel = {
        find: vi.fn(() => ({
          sort: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })),
      }

      const agg = new AggregateService(
        { model: postModel } as any,
        { model: noteModel } as any,
        {} as any,
        {} as any,
        { model: sayModel } as any,
        {} as any,
        {} as any,
        { model: recentlyModel } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      )

      await agg.topActivity(6, false)
      await agg.getLatest(5)

      expect(noteFilters).toHaveLength(2)
      for (const filter of noteFilters) {
        expect(filter.isPublished).toBe(true)
        expect(JSON.stringify(filter)).toContain('publicAt')
        expect(JSON.stringify(filter)).toContain('$lte')
      }
    })
  })

  describe('[F1] ActivityService.getLastYearPublication filters unpublished posts and unpublished/future scheduled notes', () => {
    it('excludes draft posts and future publicAt notes at query stage while masking reached password-locked notes', async () => {
      const now = Date.now()
      const recentCreated = new Date(now - 2 * 24 * 60 * 60 * 1000)
      const futurePublicAt = new Date(now + 7 * 24 * 60 * 60 * 1000)
      const pastPublicAt = new Date(now - 1 * 24 * 60 * 60 * 1000)

      const postRows = [
        {
          _id: new ObjectId(),
          title: 'Secret Draft Post',
          slug: 'secret-draft',
          isPublished: false,
          created: recentCreated,
        },
        {
          _id: new ObjectId(),
          title: 'Published Recent Post',
          slug: 'published-recent',
          isPublished: true,
          created: recentCreated,
        },
      ]
      const noteRows = [
        {
          _id: new ObjectId(),
          nid: 201,
          title: 'Unpublished Draft Note',
          isPublished: false,
          password: null,
          publicAt: null,
          created: recentCreated,
        },
        {
          _id: new ObjectId(),
          nid: 202,
          title: 'Future Scheduled Secret Note',
          isPublished: true,
          password: null,
          publicAt: futurePublicAt,
          created: recentCreated,
        },
        {
          _id: new ObjectId(),
          nid: 203,
          title: 'Reached Password Note Real Title',
          isPublished: true,
          password: 'secret-password',
          publicAt: pastPublicAt,
          created: recentCreated,
        },
        {
          _id: new ObjectId(),
          nid: 204,
          title: 'Public Reached Note',
          isPublished: true,
          password: null,
          publicAt: pastPublicAt,
          created: recentCreated,
        },
      ]

      let capturedPostFilter: any
      let capturedNoteFilter: any

      const matchesFilter = (doc: Record<string, any>, filter: Record<string, any>): boolean => {
        for (const [key, cond] of Object.entries(filter)) {
          if (key === '$and') {
            if (!(cond as any[]).every((sub) => matchesFilter(doc, sub))) return false
            continue
          }
          if (key === '$or') {
            if (!(cond as any[]).some((sub) => matchesFilter(doc, sub))) return false
            continue
          }
          const val = doc[key]
          if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
            if ('$gte' in cond && !(val >= cond.$gte)) return false
            if ('$lte' in cond && !(val != null && val <= cond.$lte)) return false
            if ('$exists' in cond && Boolean(val !== undefined) !== cond.$exists) return false
          } else if (val !== cond) {
            return false
          }
        }
        return true
      }

      const postModel = {
        find: vi.fn((filter: any) => {
          capturedPostFilter = filter
          const matched = postRows.filter((row) => matchesFilter(row, filter))
          return {
            select: vi.fn().mockReturnThis(),
            sort: vi.fn().mockResolvedValue(matched),
          }
        }),
      }

      const noteModel = {
        find: vi.fn((filter: any) => {
          capturedNoteFilter = filter
          const matched = noteRows
            .filter((row) => matchesFilter(row, filter))
            .map((row) => ({ ...row }))
          return {
            lean: vi.fn().mockResolvedValue(matched),
          }
        }),
      }

      const activityService = new ActivityService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { model: postModel } as any,
        { model: noteModel } as any,
        {} as any,
      )

      const result = await activityService.getLastYearPublication()

      expect(capturedPostFilter.isPublished).toBe(true)
      expect(capturedNoteFilter.isPublished).toBe(true)
      expect(JSON.stringify(capturedNoteFilter)).toContain('publicAt')

      expect(result.posts.map((p: any) => p.title)).toEqual(['Published Recent Post'])
      expect(result.notes.map((n: any) => ({ nid: n.nid, title: n.title }))).toEqual([
        { nid: 203, title: '未公开的日记' },
        { nid: 204, title: 'Public Reached Note' },
      ])
      // Ensure password / isPublished are stripped and future/unpublished note titles never leak
      for (const note of result.notes as any[]) {
        expect(note.password).toBeUndefined()
        expect(note.isPublished).toBeUndefined()
      }
      expect(JSON.stringify(result)).not.toContain('Secret Draft Post')
      expect(JSON.stringify(result)).not.toContain('Future Scheduled Secret Note')
      expect(JSON.stringify(result)).not.toContain('Unpublished Draft Note')
      expect(JSON.stringify(result)).not.toContain('Reached Password Note Real Title')
    })
  })
})
