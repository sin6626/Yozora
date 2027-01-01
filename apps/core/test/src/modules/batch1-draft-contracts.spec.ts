import { registerJSONGlobal } from '~/global/json.global'
import { getModelForClass } from '@typegoose/typegoose'
registerJSONGlobal()
import { Test } from '@nestjs/testing'
import { Types } from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { BizException } from '~/common/exceptions/biz.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { DraftModel, DraftRefType } from '~/modules/draft/draft.model'
import { DraftHistoryService } from '~/modules/draft/draft-history.service'
import { DraftService } from '~/modules/draft/draft.service'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { NoteController } from '~/modules/note/note.controller'
import { NoteService } from '~/modules/note/note.service'
import { PageController } from '~/modules/page/page.controller'
import { PageService } from '~/modules/page/page.service'
import { ContentProjectionService } from '~/processors/helper/helper.content-projection.service'
import { ContentFormat } from '~/shared/types/content-format.type'
import { getModelToken } from '~/transformers/model.transformer'

describe('Batch 1C/1D Core Draft contracts (17, 20, 21, 25, 29)', () => {
  const createHarness = (initialDrafts: any[] = []) => {
    const store = initialDrafts.map((d) => ({ ...d }))
    const fileRefService = {
      updateReferencesForDocument: vi.fn().mockResolvedValue(undefined),
      removeReferencesForDocument: vi.fn().mockResolvedValue(undefined),
    }

    const wrapDoc = (d: any) => {
      const doc: any = d
      doc.save = vi.fn().mockImplementation(async () => doc)
      doc.toObject = () => ({ ...doc })
      return doc
    }

    const mockModel: any = {
      findOne: vi.fn().mockImplementation((query: any) => {
        const found = store.find(
          (d) =>
            (!query.refType || d.refType === query.refType) &&
            (!query.refId || d.refId?.toString() === query.refId.toString()),
        )
        const res = found ? wrapDoc(found) : null
        const chain: any = Promise.resolve(res)
        chain.lean = vi.fn().mockResolvedValue(found ? { ...found } : null)
        return chain
      }),
      findById: vi.fn().mockImplementation((id: string) => {
        const found = store.find((d) => d._id === id || d.id === id)
        const res = found ? wrapDoc(found) : null
        const chain: any = Promise.resolve(res)
        chain.lean = vi.fn().mockResolvedValue(found ? { ...found } : null)
        return chain
      }),
      create: vi.fn().mockImplementation(async (doc: any) => {
        if (doc.refId) {
          const dup = store.find(
            (d) =>
              d.refType === doc.refType &&
              d.refId?.toString() === doc.refId.toString(),
          )
          if (dup) {
            const err: any = new Error('E11000 duplicate key error')
            err.code = 11000
            throw err
          }
        }
        const id = new Types.ObjectId().toHexString()
        const created = wrapDoc({
          _id: id,
          id,
          ...doc,
          history: doc.history ?? [],
          created: new Date(),
          updated: new Date(),
        })
        store.push(created)
        return created
      }),
      findOneAndUpdate: vi.fn().mockImplementation(async (filter: any, update: any) => {
        const found = store.find(
          (d) =>
            (d._id === filter._id || d.id === filter._id) &&
            (filter.version === undefined || d.version === filter.version) &&
            (filter.publishedVersion === undefined ||
              d.publishedVersion === filter.publishedVersion),
        )
        if (!found) return null
        Object.assign(found, update.$set ?? update)
        return wrapDoc(found)
      }),
      updateOne: vi.fn().mockImplementation(async (filter: any, update: any) => {
        const found = store.find(
          (d) =>
            (d._id === filter._id || d.id === filter._id) &&
            (!filter.refType || d.refType === filter.refType) &&
            (filter.version === undefined || d.version === filter.version),
        )
        if (!found) return { matchedCount: 0, modifiedCount: 0 }
        Object.assign(found, update.$set ?? update)
        return { matchedCount: 1, modifiedCount: 1 }
      }),
      findByIdAndUpdate: vi.fn().mockImplementation(async (id: string, update: any) => {
        const found = store.find((d) => d._id === id || d.id === id)
        if (found) Object.assign(found, update.$set ?? update)
        return found ? wrapDoc(found) : null
      }),
    }

    return {
      store,
      mockModel,
      fileRefService,
      async build() {
        const mod = await Test.createTestingModule({
          providers: [
            ContentProjectionService,
            DraftHistoryService,
            DraftService,
            { provide: getModelToken(DraftModel.name), useValue: mockModel },
            { provide: FileReferenceService, useValue: fileRefService },
          ],
        }).compile()
        return mod.get(DraftService)
      },
    }
  }

  it('[21] increments draft version and updates file refs when only meta or images change', async () => {
    const refId = new Types.ObjectId()
    const harness = createHarness([
      {
        _id: 'd-meta',
        id: 'd-meta',
        refType: DraftRefType.Note,
        refId,
        title: 'Same Title',
        text: 'Same Body',
        contentFormat: ContentFormat.Markdown,
        meta: JSON.stringify({ cover: 'https://img.example/old.jpg' }),
        images: [],
        typeSpecificData: JSON.stringify({ isPublished: true }),
        version: 2,
        publishedVersion: 2,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    // Before edit, publishedVersion === version -> findByRef returns null
    expect(await service.findByRef(DraftRefType.Note, refId.toHexString())).toBeNull()

    // Update ONLY meta.cover
    const updated = await service.update('d-meta', {
      meta: { cover: 'https://img.example/new-cover.jpg' },
    })
    expect(updated.version).toBe(3)
    expect(harness.fileRefService.updateReferencesForDocument).toHaveBeenCalled()

    // Now findByRef must return the draft because version (3) !== publishedVersion (2)
    const reopened = await service.findByRef(DraftRefType.Note, refId.toHexString())
    expect(reopened).not.toBeNull()
    expect(reopened?.version).toBe(3)

    // Update ONLY images
    const updated2 = await service.update('d-meta', {
      images: [{ src: 'https://img.example/pic.jpg', alt: 'pic' }],
    })
    expect(updated2.version).toBe(4)
  })

  it('[17] saves meta & images in new history, deserializes typeSpecificData/meta in getHistoryVersion, and preserves current meta/images on legacy restore', async () => {
    const harness = createHarness([
      {
        _id: 'd-hist',
        id: 'd-hist',
        refType: DraftRefType.Note,
        title: 'v1 title',
        text: 'v1 body',
        contentFormat: ContentFormat.Markdown,
        meta: JSON.stringify({ cover: 'https://img.example/cover-v1.jpg', banner: 'hi' }),
        images: [{ src: 'https://img.example/img-v1.jpg' }],
        typeSpecificData: JSON.stringify({ isPublished: false, mood: '开心' }),
        version: 1,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    // Update to v2 with different settings & meta
    await service.update('d-hist', {
      title: 'v2 title',
      text: 'v2 body',
      meta: { cover: 'https://img.example/cover-v2.jpg' },
      images: [],
      typeSpecificData: { isPublished: true, mood: '平静' },
    })

    // Reading v1 history must return parsed object typeSpecificData, parsed meta, and images
    const v1: any = await service.getHistoryVersion('d-hist', 1)
    expect(v1.typeSpecificData).toEqual({ isPublished: false, mood: '开心' })
    expect(v1.meta).toEqual({ cover: 'https://img.example/cover-v1.jpg', banner: 'hi' })
    expect(v1.images).toEqual([{ src: 'https://img.example/img-v1.jpg' }])
    expect(v1.hasMeta).toBe(true)
    expect(v1.hasImages).toBe(true)

    // Restoring v1 must persist v1's meta, images, and parsed typeSpecificData
    const restoredV1: any = await service.restoreVersion('d-hist', 1)
    expect(restoredV1.typeSpecificData).toEqual({ isPublished: false, mood: '开心' })
    expect(
      typeof restoredV1.meta === 'string' ? JSON.parse(restoredV1.meta) : restoredV1.meta,
    ).toEqual({ cover: 'https://img.example/cover-v1.jpg', banner: 'hi' })
    expect(restoredV1.images).toEqual([{ src: 'https://img.example/img-v1.jpg' }])

    // Legacy history entry without meta/images must NOT wipe current meta/images on restore
    harness.store[0].history.push({
      version: 99,
      title: 'legacy title',
      text: 'legacy body',
      contentFormat: ContentFormat.Markdown,
      typeSpecificData: JSON.stringify({ isPublished: false }),
      savedAt: new Date(),
      isFullSnapshot: true,
    })
    const legacyRead: any = await service.getHistoryVersion('d-hist', 99)
    expect(legacyRead.hasMeta).toBe(false)
    expect(legacyRead.hasImages).toBe(false)
    expect(legacyRead.typeSpecificData).toEqual({ isPublished: false })

    const restoredLegacy: any = await service.restoreVersion('d-hist', 99)
    expect(
      typeof restoredLegacy.meta === 'string'
        ? JSON.parse(restoredLegacy.meta)
        : restoredLegacy.meta,
    ).toEqual({ cover: 'https://img.example/cover-v1.jpg', banner: 'hi' })
    expect(restoredLegacy.images).toEqual([{ src: 'https://img.example/img-v1.jpg' }])
  })

  it('[20] markAsPublished only marks when refType and expectedVersion match; preserves newer concurrent draft', async () => {
    const refId = new Types.ObjectId()
    const harness = createHarness([
      {
        _id: 'd-conc',
        id: 'd-conc',
        refType: DraftRefType.Post,
        refId,
        title: 'Tab B newer edit',
        text: 'Body B',
        contentFormat: ContentFormat.Markdown,
        version: 4,
        publishedVersion: 2,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    // Tab A publishes snapshot from v3 while Tab B already saved v4
    const conflict = await service.markAsPublished('d-conc', {
      refType: DraftRefType.Post,
      expectedVersion: 3,
    })
    expect(conflict).toEqual({ matched: false, currentVersion: 4 })
    expect(harness.store[0].publishedVersion).toBe(2)

    // Reopening via findByRef still finds the unpublished v4 draft
    const reopened = await service.findByRef(DraftRefType.Post, refId.toHexString())
    expect(reopened?.version).toBe(4)

    // Matching version succeeds
    const matched = await service.markAsPublished('d-conc', {
      refType: DraftRefType.Post,
      expectedVersion: 4,
    })
    expect(matched).toEqual({ matched: true, currentVersion: 4 })
    expect(harness.store[0].publishedVersion).toBe(4)
  })

  it('[25][B2] concurrent first-save for same (refType, refId) rejects E11000 conflict without overwriting winner, and blocks create over unpublished ref draft', async () => {
    const refId = new Types.ObjectId().toHexString()
    const harness = createHarness([])
    // Simulate race: findOne returns null on first call, then another writer inserts before create()
    let raceTriggered = false
    const origFindOne = harness.mockModel.findOne
    harness.mockModel.findOne = vi.fn().mockImplementation((query: any) => {
      if (!raceTriggered && query.refId) {
        raceTriggered = true
        // Insert winning draft right after findOne returned null
        const winnerId = new Types.ObjectId().toHexString()
        const winner = {
          _id: winnerId,
          id: winnerId,
          refType: query.refType,
          refId: query.refId,
          title: 'Winner',
          text: 'Winner text',
          contentFormat: ContentFormat.Markdown,
          version: 1,
          history: [],
          created: new Date(),
          updated: new Date(),
        }
        harness.store.push(winner)
        const chain: any = Promise.resolve(null)
        chain.lean = vi.fn().mockResolvedValue(null)
        return chain
      }
      return origFindOne(query)
    })

    const service = await harness.build()
    // 1) Losing E11000 race must throw 409/12009 and NEVER overwrite winner
    let raceError: any
    try {
      await service.create({
        refType: DraftRefType.Post,
        refId,
        title: 'Second concurrent tab',
        text: 'Second text',
      })
    } catch (err) {
      raceError = err
    }
    expect(raceError).toBeInstanceOf(BizException)
    expect(raceError.getStatus()).toBe(409)
    expect((raceError.getResponse() as any).code).toBe(ErrorCodeEnum.DraftVersionConflict)
    expect(harness.store).toHaveLength(1)
    expect(harness.store[0].title).toBe('Winner')
    expect(harness.store[0].version).toBe(1)

    // 2) Subsequent POST with same refId while existing draft is still unpublished must ALSO throw 409/12009
    let existingConflict: any
    try {
      await service.create({
        refType: DraftRefType.Post,
        refId,
        title: 'Overwrite attempt',
        text: 'Should be rejected',
      })
    } catch (err) {
      existingConflict = err
    }
    expect(existingConflict).toBeInstanceOf(BizException)
    expect(existingConflict.getStatus()).toBe(409)
    expect(harness.store[0].title).toBe('Winner')

    // 3) Once existing ref draft is published (publishedVersion === version), POST may reopen atomically
    harness.store[0].publishedVersion = harness.store[0].version
    const reopened = await service.create({
      refType: DraftRefType.Post,
      refId,
      title: 'Reopened after publish',
      text: 'New edit after publish',
    })
    expect(reopened.version).toBe(2)
    expect(reopened.title).toBe('Reopened after publish')
    expect(harness.store[0].publishedVersion).toBe(1)
  })

  it('[B2] concurrent updates on same v7 (even without expectedVersion) allow only one v8 and reject loser with 409/12009', async () => {
    const harness = createHarness([
      {
        _id: 'd-v7',
        id: 'd-v7',
        refType: DraftRefType.Post,
        title: 'Initial v7',
        text: 'Body v7',
        contentFormat: ContentFormat.Markdown,
        version: 7,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    // Make both concurrent updates read the exact same v7 snapshot before either commits
    let reads = 0
    let releaseSecondRead!: () => void
    const bothRead = new Promise<void>((resolve) => {
      releaseSecondRead = resolve
    })
    const origFindById = harness.mockModel.findById
    harness.mockModel.findById = vi.fn().mockImplementation(async (id: string) => {
      const doc = await origFindById(id)
      const snapshot = doc
        ? {
            ...doc,
            history: [...doc.history],
            toObject: () => ({ ...snapshot }),
          }
        : null
      reads += 1
      if (reads === 1) {
        await bothRead
      } else if (reads === 2) {
        releaseSecondRead()
      }
      return snapshot
    })

    const service = await harness.build()
    const [resA, resB] = await Promise.allSettled([
      service.update('d-v7', { title: 'Edit A', text: 'Body A' }),
      service.update('d-v7', { title: 'Edit B', text: 'Body B' }),
    ])

    const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled')
    const rejected = [resA, resB].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const err: any = (rejected[0] as PromiseRejectedResult).reason
    expect(err).toBeInstanceOf(BizException)
    expect(err.getStatus()).toBe(409)
    expect((err.getResponse() as any).code).toBe(ErrorCodeEnum.DraftVersionConflict)
    expect(harness.store[0].version).toBe(8)
    expect(harness.store[0].history.some((h: any) => h.version === 7)).toBe(true)
  })

  it('[B2] restoreVersion rejects stale expectedVersion and concurrent version bump with 409/12009', async () => {
    const harness = createHarness([
      {
        _id: 'd-restore-cas',
        id: 'd-restore-cas',
        refType: DraftRefType.Note,
        title: 'Current v3',
        text: 'Body v3',
        contentFormat: ContentFormat.Markdown,
        version: 3,
        history: [
          {
            version: 1,
            title: 'Old v1',
            text: 'Body v1',
            contentFormat: ContentFormat.Markdown,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    // Explicit stale expectedVersion -> 409
    let staleErr: any
    try {
      await service.restoreVersion('d-restore-cas', 1, 2)
    } catch (err) {
      staleErr = err
    }
    expect(staleErr).toBeInstanceOf(BizException)
    expect(staleErr.getStatus()).toBe(409)
    expect(harness.store[0].version).toBe(3)

    // Matching expectedVersion succeeds and increments to v4
    const restored = await service.restoreVersion('d-restore-cas', 1, 3)
    expect(restored.version).toBe(4)
    expect(restored.title).toBe('Old v1')
  })

  it('[F2] real Mongoose DraftModel with meta getter preserves cover without CastError when update omits meta, and supports explicit meta: null clear', async () => {
    const RealDraftModel = getModelForClass(DraftModel)
    const draftId = new Types.ObjectId()
    const storedRawDoc = new RealDraftModel({
      _id: draftId,
      refType: DraftRefType.Post,
      title: 'Cover Draft',
      text: 'Body v1',
      contentFormat: ContentFormat.Markdown,
      meta: JSON.stringify({ cover: 'https://img.example/cover.webp' }) as any,
      version: 2,
      history: [],
    })
    // Verify real Typegoose getter turns stored JSON string into an Object
    expect(storedRawDoc.meta).toEqual({ cover: 'https://img.example/cover.webp' })

    let lastSetPayload: Record<string, any> | null = null
    let rawStoredMeta: string | null = JSON.stringify({
      cover: 'https://img.example/cover.webp',
    })

    const realCastModel: any = {
      findById: vi.fn().mockImplementation(async () => {
        return new RealDraftModel({
          _id: draftId,
          refType: DraftRefType.Post,
          title: 'Cover Draft',
          text: 'Body v1',
          contentFormat: ContentFormat.Markdown,
          meta: rawStoredMeta as any,
          version: 2,
          history: [],
        })
      }),
      findOneAndUpdate: vi
        .fn()
        .mockImplementation(async (_filter: any, update: any) => {
          lastSetPayload = update.$set
          // Run Mongoose 9.2.3's real _castUpdate against RealDraftModel.schema (throws CastError if meta is an Object!)
          const q: any = RealDraftModel.findOneAndUpdate(_filter, update)
          const casted = q._castUpdate(update, false)
          if (Object.prototype.hasOwnProperty.call(casted.$set ?? {}, 'meta')) {
            rawStoredMeta = casted.$set.meta
          }
          return new RealDraftModel({
            _id: draftId,
            refType: DraftRefType.Post,
            title: casted.$set.title,
            text: casted.$set.text,
            contentFormat: casted.$set.contentFormat,
            meta: rawStoredMeta as any,
            version: casted.$set.version,
            history: casted.$set.history,
          })
        }),
    }

    const mod = await Test.createTestingModule({
      providers: [
        ContentProjectionService,
        DraftHistoryService,
        DraftService,
        { provide: getModelToken(DraftModel.name), useValue: realCastModel },
        {
          provide: FileReferenceService,
          useValue: {
            updateReferencesForDocument: vi.fn().mockResolvedValue(undefined),
            removeReferencesForDocument: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile()
    const service = mod.get(DraftService)

    // 1) Update omitting meta (just like write-draft.mjs): must NOT throw CastError and must preserve cover
    const updated = await service.update(draftId.toHexString(), {
      title: 'Cover Draft Edited',
      text: 'Body v2',
      expectedVersion: 2,
    })
    expect(updated.version).toBe(3)
    expect(lastSetPayload).not.toBeNull()
    expect(Object.prototype.hasOwnProperty.call(lastSetPayload!, 'meta')).toBe(false)
    expect(updated.meta).toEqual({ cover: 'https://img.example/cover.webp' })

    // 2) Update with explicit meta: null must clear stored meta cleanly
    const cleared = await service.update(draftId.toHexString(), {
      title: 'Cover Cleared',
      meta: null,
      expectedVersion: 2,
    })
    expect(lastSetPayload!.meta).toBeNull()
    expect(rawStoredMeta).toBeNull()
    expect(cleared.meta).toBeNull()

    // Negative proof: raw object written to meta column triggers Mongoose CastError
    expect(() =>
      (RealDraftModel.findOneAndUpdate({}, {}) as any)._castUpdate(
        { $set: { meta: { cover: 'https://img.example/cover.webp' } } },
        false,
      ),
    ).toThrow(/Cast to string failed/)
  })

  it('[29] DraftService.update rejects stale expectedVersion with HTTP 409 conflict and current version', async () => {
    const harness = createHarness([
      {
        _id: 'd-ver',
        id: 'd-ver',
        refType: DraftRefType.Post,
        title: 'Server v5',
        text: 'Latest body',
        contentFormat: ContentFormat.Markdown,
        version: 5,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    let thrown: any
    try {
      await service.update('d-ver', {
        title: 'Stale CLI v4',
        expectedVersion: 4,
      } as any)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(BizException)
    expect(thrown.getStatus()).toBe(409)
    expect(String(thrown.message)).toContain('5')
    expect(harness.store[0].title).toBe('Server v5')
  })

  it('[17][21][22] clearing meta to null persists real null (never string "null"), increments version, updates file refs, and omitted meta leaves stored meta untouched', async () => {
    const refId = new Types.ObjectId()
    const harness = createHarness([
      {
        _id: 'd-clear-meta',
        id: 'd-clear-meta',
        refType: DraftRefType.Note,
        refId,
        title: 'Cover Note',
        text: 'Body',
        contentFormat: ContentFormat.Markdown,
        meta: JSON.stringify({ cover: 'https://img.example/cover-to-clear.jpg' }),
        images: [],
        typeSpecificData: JSON.stringify({ isPublished: true }),
        version: 2,
        publishedVersion: 2,
        history: [],
        created: new Date(),
        updated: new Date(),
      },
    ])
    const service = await harness.build()

    // Partial update omitting meta must keep existing meta untouched
    await service.update('d-clear-meta', { title: 'Cover Note v3' })
    expect(harness.store[0].meta).toBe(
      JSON.stringify({ cover: 'https://img.example/cover-to-clear.jpg' }),
    )

    // Explicit meta: null must persist real null (NOT string "null"), increment version, and refresh file refs
    harness.fileRefService.updateReferencesForDocument.mockClear()
    const cleared = await service.update('d-clear-meta', { meta: null })
    expect(cleared.version).toBe(4)
    expect(harness.store[0].meta).toBeNull()
    expect(cleared.meta).toBeNull()
    expect(harness.fileRefService.updateReferencesForDocument).toHaveBeenCalledWith(
      expect.objectContaining({ meta: null }),
      'd-clear-meta',
      expect.anything(),
    )

    // Reopening via findByRef returns the draft with meta === null
    const reopened = await service.findByRef(DraftRefType.Note, refId.toHexString())
    expect(reopened).not.toBeNull()
    expect(reopened?.meta).toBeNull()

    // Creating a new draft with meta: null also stores real null (not "null")
    const created = await service.create({
      refType: DraftRefType.Post,
      title: 'Fresh No Meta',
      text: 'body',
      meta: null,
    })
    const createdRow = harness.store.find((d) => d.id === created.id)
    expect(createdRow?.meta).toBeNull()
  })

  it('[20] Note and Page create/modify propagate draftPublishConflict: true when markAsPublished reports version mismatch', async () => {
    const conflictDraftService = {
      linkToPublished: vi.fn().mockResolvedValue(undefined),
      markAsPublished: vi
        .fn()
        .mockResolvedValue({ matched: false, currentVersion: 7 }),
      deleteByRef: vi.fn().mockResolvedValue(undefined),
    }

    // --- NoteService + NoteController ---
    const noteId = new Types.ObjectId().toHexString()
    const storedNote: any = {
      _id: noteId,
      id: noteId,
      nid: 10,
      title: 'Note',
      text: 'Body',
      created: new Date('2026-12-30T00:00:00Z'),
      toObject() {
        return { _id: this._id, id: this.id, nid: this.nid, title: this.title, text: this.text }
      },
    }
    const noteModel: any = {
      create: vi.fn().mockResolvedValue(storedNote),
      findById: vi.fn().mockImplementation(() => {
        const res: any = Promise.resolve(storedNote)
        res.lean = vi.fn().mockResolvedValue({ ...storedNote })
        return res
      }),
      findOneAndUpdate: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ ...storedNote }),
      }),
      findOne: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ ...storedNote }),
      }),
    }
    const noteService = new NoteService(
      noteModel,
      { saveImageDimensionsFromMarkdownText: vi.fn() } as any,
      {
        activateReferences: vi.fn(),
        updateReferencesForDocument: vi.fn(),
        removeReferencesForDocument: vi.fn(),
      } as any,
      { emit: vi.fn() } as any,
      { populateText: vi.fn() } as any,
      { createTracker: vi.fn() } as any,
      { createBackfillTaskForNotes: vi.fn().mockResolvedValue(undefined) } as any,
      { model: { deleteMany: vi.fn() } } as any,
      conflictDraftService as any,
    )
    const noteController = new NoteController(
      noteService,
      {} as any,
      {} as any,
      {} as any,
    )

    const noteCreated: any = await noteController.create({
      title: 'Note',
      text: 'Body',
      draftId: 'draft-n1',
      draftVersion: 3,
    } as any)
    expect(noteCreated.draftPublishConflict).toBe(true)

    const noteModified: any = await noteController.modify(
      {
        title: 'Note Updated',
        text: 'Body 2',
        draftId: 'draft-n1',
        draftVersion: 3,
      } as any,
      { id: noteId } as any,
    )
    expect(noteModified.draftPublishConflict).toBe(true)

    // --- PageService + PageController ---
    const storedPage: any = {
      _id: 'page-1',
      id: 'page-1',
      title: 'About',
      slug: 'about',
      text: 'Page body',
      order: 1,
      toObject() {
        return { _id: this._id, id: this.id, title: this.title, slug: this.slug, text: this.text }
      },
    }
    const pageModel: any = {
      countDocuments: vi.fn().mockResolvedValue(1),
      create: vi.fn().mockResolvedValue(storedPage),
      findById: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ ...storedPage }),
      }),
      findOneAndUpdate: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ ...storedPage }),
      }),
    }
    const pageService = new PageService(
      pageModel,
      { saveImageDimensionsFromMarkdownText: vi.fn() } as any,
      {
        activateReferences: vi.fn(),
        updateReferencesForDocument: vi.fn(),
        removeReferencesForDocument: vi.fn(),
      } as any,
      { emit: vi.fn(), broadcast: vi.fn() } as any,
      { populateText: vi.fn() } as any,
      conflictDraftService as any,
    )
    const pageController = new PageController(
      pageService,
      {} as any,
      {} as any,
    )

    const pageCreated: any = await pageController.create({
      title: 'About',
      slug: 'about',
      text: 'Page body',
      draftId: 'draft-pg1',
      draftVersion: 2,
    } as any)
    expect(pageCreated.draftPublishConflict).toBe(true)

    const pageModified: any = await pageController.modify(
      {
        title: 'About Updated',
        slug: 'about',
        text: 'Page body 2',
        draftId: 'draft-pg1',
        draftVersion: 2,
      } as any,
      { id: 'page-1' } as any,
    )
    expect(pageModified.draftPublishConflict).toBe(true)
  })
})
