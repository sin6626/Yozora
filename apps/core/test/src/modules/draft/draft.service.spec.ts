import { createEnvelope } from '@suzuri/editor/schema'
import { Test } from '@nestjs/testing'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest'

import { BizException } from '~/common/exceptions/biz.exception'
import { DraftModel, DraftRefType } from '~/modules/draft/draft.model'
import { DraftService } from '~/modules/draft/draft.service'
import { jsonDiffStrategy } from '~/modules/draft/diff'
import { DraftHistoryService } from '~/modules/draft/draft-history.service'
import { FileReferenceType } from '~/modules/file/file-reference.model'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { LexicalService } from '~/processors/helper/helper.lexical.service'
import { ContentFormat } from '~/shared/types/content-format.type'
import { getModelToken } from '~/transformers/model.transformer'

describe('DraftService with FileReference integration', () => {
  let draftService: DraftService
  let mockFileReferenceService: {
    updateReferencesForDocument: Mock
    removeReferencesForDocument: Mock
  }
  let mockDrafts: any[]

  const createMockDraftModel = () => {
    mockDrafts = []

    return {
      findOne: vi.fn().mockImplementation((query: any) => {
        if (query.refType && query.refId) {
          return Promise.resolve(
            mockDrafts.find(
              (d) =>
                d.refType === query.refType &&
                d.refId?.toString() === query.refId.toString(),
            ) || null,
          )
        }
        return Promise.resolve(null)
      }),

      findById: vi.fn().mockImplementation((id: string) => {
        const draft = mockDrafts.find((d) => d._id === id || d.id === id)
        if (draft) {
          draft.save = vi.fn().mockImplementation(async () => draft)
          draft.toObject = () => ({ ...draft })
          draft.lean = draft.toObject
          return draft
        }
        return null
      }),

      create: vi.fn().mockImplementation((doc: any) => {
        const id = `draft_${Date.now()}_${Math.random()}`
        const newDraft = {
          _id: id,
          id,
          ...doc,
          history: [],
          created: new Date(),
          updated: new Date(),
          toJSON() {
            return this
          },
          toObject() {
            return this
          },
        }
        mockDrafts.push(newDraft)
        return Promise.resolve({
          ...newDraft,
          toObject: () => newDraft,
        })
      }),

      deleteOne: vi.fn().mockImplementation((query: any) => {
        const index = mockDrafts.findIndex((d) => d._id === query._id)
        if (index !== -1) {
          mockDrafts.splice(index, 1)
          return Promise.resolve({ deletedCount: 1 })
        }
        return Promise.resolve({ deletedCount: 0 })
      }),

      find: vi.fn().mockImplementation(() => ({
        sort: vi.fn().mockReturnThis(),
        lean: vi.fn().mockImplementation(() => ({
          getters: true,
        })),
      })),

      findByIdAndUpdate: vi
        .fn()
        .mockImplementation((id: string, update: any) => {
          const draft = mockDrafts.find((d) => d._id === id || d.id === id)
          if (draft && update) {
            Object.assign(draft, update)
          }
          return Promise.resolve(draft)
        }),
    }
  }

  beforeEach(async () => {
    mockFileReferenceService = {
      updateReferencesForDocument: vi.fn().mockResolvedValue(undefined),
      removeReferencesForDocument: vi.fn().mockResolvedValue(undefined),
    }

    const mockDraftModel = createMockDraftModel()

    const module = await Test.createTestingModule({
      providers: [
        LexicalService,
        DraftHistoryService,
        DraftService,
        {
          provide: getModelToken(DraftModel.name),
          useValue: mockDraftModel,
        },
        {
          provide: FileReferenceService,
          useValue: mockFileReferenceService,
        },
      ],
    }).compile()

    draftService = module.get<DraftService>(DraftService)
  })

  afterEach(() => {
    mockDrafts = []
    vi.clearAllMocks()
  })

  describe('create', () => {
    it('should track file references when creating draft with text', async () => {
      const imageUrl = 'http://example.com/objects/image/test.jpg'
      const draftData = {
        refType: DraftRefType.Post,
        title: 'Test Draft',
        text: `Content with ![image](${imageUrl})`,
        meta: {},
      }

      const result = await draftService.create(draftData)

      expect(result).toBeDefined()
      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ text: draftData.text }),
        expect.any(String),
        FileReferenceType.Draft,
      )
    })

    it('should not track file references when creating draft without text', async () => {
      const draftData = {
        refType: DraftRefType.Post,
        title: 'Empty Draft',
        text: '',
        meta: {},
      }

      await draftService.create(draftData)

      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).not.toHaveBeenCalled()
    })
  })

  describe('update', () => {
    it('should update file references when text changes', async () => {
      const initialDraft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: 'Initial text',
        version: 1,
        history: [],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(initialDraft)

      const newImageUrl = 'http://example.com/objects/image/new.jpg'
      const updateData = {
        text: `Updated with ![new](${newImageUrl})`,
      }

      await draftService.update('draft123', updateData)

      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ text: updateData.text }),
        'draft123',
        FileReferenceType.Draft,
      )
    })

    it('should not update file references when only title changes', async () => {
      const initialDraft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: 'Some text',
        version: 1,
        history: [],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(initialDraft)

      await draftService.update('draft123', { title: 'New Title' })

      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).not.toHaveBeenCalled()
    })
  })

  describe('delete', () => {
    it('should remove file references when deleting draft', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'To Delete',
        text: 'Content with ![image](http://example.com/objects/image/test.jpg)',
        version: 1,
        history: [],
      }
      mockDrafts.push(draft)

      await draftService.delete('draft123')

      expect(
        mockFileReferenceService.removeReferencesForDocument,
      ).toHaveBeenCalledWith('draft123', FileReferenceType.Draft)
    })

    it('should throw BizException when draft does not exist', async () => {
      await expect(draftService.delete('nonexistent')).rejects.toThrow(
        BizException,
      )
    })
  })

  describe('Draft lifecycle with file references', () => {
    it('should properly manage references through draft lifecycle', async () => {
      const imageUrl1 = 'http://example.com/objects/image/image1.jpg'
      const imageUrl2 = 'http://example.com/objects/image/image2.jpg'

      const draft = await draftService.create({
        refType: DraftRefType.Post,
        title: 'Lifecycle Test',
        text: `First image ![img1](${imageUrl1})`,
        meta: {},
      })

      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).toHaveBeenCalledTimes(1)

      const draftId = (draft as any).id || (draft as any)._id
      await draftService.update(draftId, {
        text: `Changed to ![img2](${imageUrl2})`,
      })

      expect(
        mockFileReferenceService.updateReferencesForDocument,
      ).toHaveBeenCalledTimes(2)

      await draftService.delete(draftId)

      expect(
        mockFileReferenceService.removeReferencesForDocument,
      ).toHaveBeenCalledWith(expect.any(String), FileReferenceType.Draft)
    })
  })

  describe('History with diff/snapshot hybrid strategy', () => {
    it('should store first version as full snapshot', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: 'Initial text content',
        version: 1,
        history: [],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      await draftService.update('draft123', { text: 'Updated text content' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history).toHaveLength(1)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].text).toBe('Initial text content')
    })

    it('should store diff for intermediate versions when text is similar', async () => {
      // Use longer, more similar text to ensure diff is smaller than threshold
      const baseText = 'This is a long document with lots of content. '.repeat(
        20,
      )
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: `${baseText} Version 2 ending.`,
        version: 2,
        history: [
          {
            version: 1,
            title: 'Initial',
            text: `${baseText} Version 1 ending.`,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      // Small change to ensure diff is small
      await draftService.update('draft123', {
        text: `${baseText} Version 3 ending.`,
      })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history).toHaveLength(2)
      // Version 2 should be stored as diff (small change, not at interval boundary)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(false)
    })

    it('should store full snapshot at interval boundary', async () => {
      // Version 6 (6 % 5 === 1) should trigger full snapshot
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: 'Version 6 text',
        version: 6,
        history: [
          {
            version: 5,
            title: 'v5',
            text: 'Version 5 text',
            savedAt: new Date(),
            isFullSnapshot: false,
          },
          {
            version: 1,
            title: 'v1',
            text: 'Version 1 text',
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      await draftService.update('draft123', { text: 'Version 7 text' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history).toHaveLength(3)
      // Version 6 (6 % 5 === 1) should be stored as full snapshot
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].text).toBe('Version 6 text')
    })

    it('should fall back to full snapshot when diff is too large', async () => {
      const originalText = 'A'
      const completelyDifferentText = 'B'.repeat(100)

      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Initial',
        text: originalText,
        version: 2,
        history: [
          {
            version: 1,
            title: 'v1',
            text: 'Original',
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      await draftService.update('draft123', { text: completelyDifferentText })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      // When diff is larger than threshold, should store full snapshot
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
    })

    it('should store refVersion when diff is empty', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v2',
        text: 'Same text',
        version: 2,
        history: [
          {
            version: 1,
            title: 'Title v1',
            text: 'Same text',
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      await draftService.update('draft123', { title: 'Title v3' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history).toHaveLength(2)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(false)
      expect(updatedDraft.history[0].refVersion).toBe(1)
      expect(updatedDraft.history[0].text).toBeUndefined()
      expect(updatedDraft.history[0].baseVersion).toBe(1)
    })

    it('should restore text from refVersion entries', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v3',
        text: 'Same text',
        version: 3,
        history: [
          {
            version: 2,
            title: 'Title v2',
            savedAt: new Date(),
            isFullSnapshot: false,
            refVersion: 1,
          },
          {
            version: 1,
            title: 'Title v1',
            text: 'Same text',
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      const restored = await draftService.restoreVersion('draft123', 2)

      expect(restored.text).toBe('Same text')
      expect(restored.title).toBe('Title v2')
    })

    it('should materialize refVersion entry when trimming history', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v150',
        text: 'Same text',
        version: 151,
        history: [],
        updated: new Date(),
        created: new Date(),
      }

      const now = Date.now()
      for (let i = 150; i >= 1; i -= 1) {
        const isFullSnapshot = i === 1
        draft.history.push({
          version: i,
          title: `Title v${i}`,
          text: isFullSnapshot ? 'Same text' : undefined,
          savedAt: new Date(now - i * 1000),
          isFullSnapshot,
          ...(isFullSnapshot ? {} : { refVersion: 1 }),
        })
      }

      mockDrafts.push(draft)

      // Trigger trim by pushing one more history entry
      await draftService.update('draft123', { title: 'Title v152' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history.length).toBeLessThanOrEqual(100)
      expect(updatedDraft.history.some((h: any) => h.version === 1)).toBe(false)
      expect(mockFileReferenceService.updateReferencesForDocument).toHaveBeenCalled()
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].refVersion).toBeUndefined()
      expect(updatedDraft.history[0].text).toBe('Same text')
    })

    it('should keep a full snapshot when only diffs overflow', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v101',
        text: 'Base text',
        version: 101,
        history: [],
        updated: new Date(),
        created: new Date(),
      }

      const now = Date.now()
      for (let i = 100; i >= 1; i -= 1) {
        const isFullSnapshot = i === 1
        draft.history.push({
          version: i,
          title: `Title v${i}`,
          text: isFullSnapshot ? 'Base text' : '@@ -1,0 +1,1 @@\n+diff\n',
          savedAt: new Date(now - i * 1000),
          isFullSnapshot,
          ...(isFullSnapshot ? {} : { baseVersion: 1 }),
        })
      }

      mockDrafts.push(draft)

      // Trigger trim by pushing one more history entry
      await draftService.update('draft123', { title: 'Title v102' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history.length).toBeLessThanOrEqual(100)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
    })

    it('should defer trimming until a full snapshot reaches top', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v105',
        text: 'Base text',
        version: 105,
        history: [],
        updated: new Date(),
        created: new Date(),
      }

      const now = Date.now()
      for (let i = 102; i >= 2; i -= 1) {
        const isFullSnapshot = i === 2
        draft.history.push({
          version: i,
          title: `Title v${i}`,
          text: isFullSnapshot ? 'Base text' : '@@ -1,0 +1,1 @@\n+diff\n',
          savedAt: new Date(now - i * 1000),
          isFullSnapshot,
          ...(isFullSnapshot ? {} : { baseVersion: 2 }),
        })
      }

      mockDrafts.push(draft)

      // Version 105 is not a full snapshot, trimming should be deferred.
      await draftService.update('draft123', { title: 'Title v106' })
      let updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history.length).toBe(102)

      // Version 106 is a full snapshot, trimming should happen now.
      await draftService.update('draft123', { title: 'Title v107' })
      updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      expect(updatedDraft.history.length).toBeLessThanOrEqual(100)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
    })

    it('should resolve chained refVersion after trimming history', async () => {
      const draft = {
        _id: 'draft123',
        id: 'draft123',
        refType: DraftRefType.Post,
        title: 'Title v150',
        text: 'Same text',
        version: 151,
        history: [],
        updated: new Date(),
        created: new Date(),
      }

      const now = Date.now()
      for (let i = 150; i >= 1; i -= 1) {
        const isFullSnapshot = i === 1
        const entry: any = {
          version: i,
          title: `Title v${i}`,
          savedAt: new Date(now - i * 1000),
          isFullSnapshot,
        }
        if (isFullSnapshot) {
          entry.text = 'Same text'
        } else if (i === 2) {
          entry.refVersion = 1
        } else {
          entry.refVersion = 2
        }
        draft.history.push(entry)
      }

      mockDrafts.push(draft)

      // Trigger trim by pushing one more history entry
      await draftService.update('draft123', { title: 'Title v152' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'draft123')
      const materialized = updatedDraft.history.find(
        (h: any) => h.version === 150,
      )

      expect(materialized.version).toBe(150)
      expect(materialized.isFullSnapshot).toBe(true)
      expect(materialized.refVersion).toBeUndefined()
      expect(materialized.text).toBe('Same text')
    })
  })

  describe('Lexical contentFormat history', () => {
    const makeState = (texts: string[]) => ({
      root: {
        type: 'root',
        version: 1,
        children: texts.map((text, index) => ({
          type: 'paragraph',
          version: 1,
          $: { blockId: `block-${index}` },
          children: [{ type: 'text', version: 1, text }],
        })),
      },
    })
    const makeLexical = (text: string) => JSON.stringify(makeState([text]))

    it('autosaves while a freshly inserted link still has its https:// placeholder', async () => {
      const state = makeState(['see '])
      state.root.children[0].children.push({
        type: 'link',
        version: 1,
        url: 'https://',
        children: [{ type: 'text', version: 1, text: 'docs' }],
      } as any)
      const content = JSON.stringify(state)
      mockDrafts.push({
        _id: 'linkdraft1',
        id: 'linkdraft1',
        refType: DraftRefType.Post,
        title: 'Link',
        text: 'see',
        contentFormat: ContentFormat.Lexical,
        content: makeLexical('see'),
        version: 1,
        history: [],
        updated: new Date(),
        created: new Date(),
      })

      await draftService.update('linkdraft1', { content })

      const saved = mockDrafts.find((d) => d.id === 'linkdraft1')
      expect(JSON.parse(saved.content).root.children[0].children[1].url).toBe('https://')
      expect(saved.text).toBe('see')
    })

    it('should store first Lexical version as full snapshot with content', async () => {
      const content1 = makeLexical('Hello')
      const draft = {
        _id: 'lexdraft1',
        id: 'lexdraft1',
        refType: DraftRefType.Post,
        title: 'Lexical v1',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: content1,
        version: 1,
        history: [],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      const content2 = makeLexical('Hello World')
      await draftService.update('lexdraft1', { content: content2 })

      const updatedDraft = mockDrafts.find((d) => d.id === 'lexdraft1')
      expect(updatedDraft.history).toHaveLength(1)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].content).toBe(content1)
      expect(updatedDraft.history[0].contentFormat).toBe(ContentFormat.Lexical)
    })

    it('should store incremental diff for Lexical intermediate versions', async () => {
      const baseObj = makeState(
        Array.from({ length: 20 }, (_, i) => `Paragraph ${i}`),
      )
      const base = JSON.stringify(baseObj)

      const updatedObj = structuredClone(baseObj)
      updatedObj.root.children[0].children[0].text = 'Modified Paragraph 0'
      const updated = JSON.stringify(updatedObj)

      const draft = {
        _id: 'lexdraft2',
        id: 'lexdraft2',
        refType: DraftRefType.Post,
        title: 'Lexical v2',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: updated,
        version: 2,
        history: [
          {
            version: 1,
            title: 'Lexical v1',
            content: base,
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      const nextObj = structuredClone(updatedObj)
      nextObj.root.children[1].children[0].text = 'Modified Paragraph 1'
      await draftService.update('lexdraft2', {
        content: JSON.stringify(nextObj),
      })

      const updatedDraft = mockDrafts.find((d) => d.id === 'lexdraft2')
      expect(updatedDraft.history).toHaveLength(2)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(false)
    })

    it('should restore Lexical version from history', async () => {
      const content1 = makeLexical('Version 1')
      const content2 = makeLexical('Version 2')
      const content3 = makeLexical('Version 3')

      const draft = {
        _id: 'lexdraft3',
        id: 'lexdraft3',
        refType: DraftRefType.Post,
        title: 'Lexical v3',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: content3,
        version: 3,
        history: [
          {
            version: 2,
            title: 'Lexical v2',
            content: content2,
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
          {
            version: 1,
            title: 'Lexical v1',
            content: content1,
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      const restored = await draftService.restoreVersion('lexdraft3', 1)
      expect(restored.content).toBe(content1)
      expect(restored.title).toBe('Lexical v1')
    })

    it('should store full Lexical snapshot at interval boundary', async () => {
      const content6 = makeLexical('Version 6')
      const draft = {
        _id: 'lexdraft4',
        id: 'lexdraft4',
        refType: DraftRefType.Post,
        title: 'Lexical v6',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: content6,
        version: 6,
        history: [
          {
            version: 5,
            title: 'v5',
            content: makeLexical('Version 5'),
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(),
            isFullSnapshot: false,
          },
          {
            version: 1,
            title: 'v1',
            content: makeLexical('Version 1'),
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(),
            isFullSnapshot: true,
          },
        ],
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      await draftService.update('lexdraft4', {
        content: makeLexical('Version 7'),
      })

      const updatedDraft = mockDrafts.find((d) => d.id === 'lexdraft4')
      expect(updatedDraft.history).toHaveLength(3)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].content).toBe(content6)
    })

    it('should trim Lexical history and materialize entries', async () => {
      const content1 = makeLexical('Same content')
      const draft = {
        _id: 'lexdraft5',
        id: 'lexdraft5',
        refType: DraftRefType.Post,
        title: 'Lexical v150',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: content1,
        version: 151,
        history: [] as any[],
        updated: new Date(),
        created: new Date(),
      }

      const now = Date.now()
      for (let i = 150; i >= 1; i -= 1) {
        const isFullSnapshot = i === 1
        draft.history.push({
          version: i,
          title: `Lexical v${i}`,
          content: isFullSnapshot ? content1 : undefined,
          contentFormat: ContentFormat.Lexical,
          savedAt: new Date(now - i * 1000),
          isFullSnapshot,
          ...(isFullSnapshot ? {} : { refVersion: 1 }),
        })
      }

      mockDrafts.push(draft)

      await draftService.update('lexdraft5', { title: 'Lexical v152' })

      const updatedDraft = mockDrafts.find((d) => d.id === 'lexdraft5')
      expect(updatedDraft.history.length).toBeLessThanOrEqual(100)
      expect(updatedDraft.history.some((h: any) => h.version === 1)).toBe(false)
      expect(updatedDraft.history[0].isFullSnapshot).toBe(true)
      expect(updatedDraft.history[0].refVersion).toBeUndefined()
      expect(updatedDraft.history[0].content).toBe(content1)
    })
  })

  describe('Plate contentFormat history', () => {
    const makePlate = (text: string, url?: string) =>
      JSON.stringify(
        createEnvelope({
          children: [
            {
              type: 'paragraph',
              children: url
                ? [
                    { text },
                    { type: 'link', url, children: [{ text: 'docs' }] },
                    { text: '' },
                  ]
                : [{ text }],
            },
          ],
        } as any),
      )
    const plateDraft = (id: string, content: string, extra = {}) => ({
      _id: id,
      id,
      refType: DraftRefType.Post,
      title: 'Plate',
      text: 'see',
      contentFormat: ContentFormat.Plate,
      content,
      version: 1,
      history: [],
      updated: new Date(),
      created: new Date(),
      ...extra,
    })

    it('creates a Plate draft with its Markdown projection', async () => {
      const content = makePlate('hello')
      const draft = await draftService.create({
        refType: DraftRefType.Post,
        title: 'New',
        contentFormat: ContentFormat.Plate,
        content,
      })
      expect(draft.text).toBe('hello')
      expect(draft.content).toBe(content)
    })

    it('autosaves while a freshly inserted link still has its https:// placeholder', async () => {
      mockDrafts.push(plateDraft('platedraft1', makePlate('see')))

      const content = makePlate('see ', 'https://')
      await draftService.update('platedraft1', { content })

      const saved = mockDrafts.find((d) => d.id === 'platedraft1')
      expect(saved.content).toBe(content)
      expect(saved.text).toBe('see')
    })

    it('rejects draft content that is not a Plate envelope', async () => {
      mockDrafts.push(plateDraft('platedraft2', makePlate('see')))
      await expect(
        draftService.update('platedraft2', { content: '{"root":{}}' }),
      ).rejects.toThrow()
    })

    it('stores the previous Plate content as a full snapshot and re-projects text', async () => {
      const first = makePlate('Version 1')
      mockDrafts.push(plateDraft('platedraft3', first, { text: 'Version 1' }))

      await draftService.update('platedraft3', {
        content: makePlate('Version 2'),
      })

      const saved = mockDrafts.find((d) => d.id === 'platedraft3')
      expect(saved.text).toBe('Version 2')
      expect(saved.history).toHaveLength(1)
      expect(saved.history[0].isFullSnapshot).toBe(true)
      expect(saved.history[0].content).toBe(first)
      expect(saved.history[0].contentFormat).toBe(ContentFormat.Plate)
    })

    it('refuses to restore a historical reference missing its Plate body', async () => {
      const id = 'missing-body'
      mockDrafts.push(plateDraft(id, makePlate('C'), { version: 3, history: [
        { version: 2, contentFormat: ContentFormat.Plate, isFullSnapshot: false, refVersion: 1 },
        { version: 1, contentFormat: ContentFormat.Plate, isFullSnapshot: true },
      ] }))
      await expect(draftService.restoreVersion(id, 2)).rejects.toThrow(/restore/i)
      expect(mockDrafts[0].version).toBe(3)
    })

    it('reads and restores B after switching from Markdown A to Plate B then C', async () => {
      const id = 'mixed-history'
      const b = makePlate('B')
      mockDrafts.push({ ...plateDraft(id, ''), text: 'A', content: undefined, contentFormat: ContentFormat.Markdown })
      await draftService.update(id, { contentFormat: ContentFormat.Plate, content: b })
      await draftService.update(id, { content: makePlate('C') })
      expect((await draftService.getHistoryVersion(id, 2)).content).toBe(b)
      expect((await draftService.restoreVersion(id, 2)).text).toBe('B')
      const restoredA = await draftService.restoreVersion(id, 1)
      expect(restoredA).toMatchObject({ text: 'A', contentFormat: ContentFormat.Markdown })
      expect(restoredA.content).toBeUndefined()
    })

    it('restores a Plate version from history', async () => {
      const v1 = makePlate('Version 1')
      mockDrafts.push(
        plateDraft('platedraft4', makePlate('Version 2'), {
          version: 2,
          history: [
            {
              version: 1,
              title: 'Plate v1',
              content: v1,
              contentFormat: ContentFormat.Plate,
              savedAt: new Date(),
              isFullSnapshot: true,
            },
          ],
        }),
      )

      const restored = await draftService.restoreVersion('platedraft4', 1)
      expect(restored.content).toBe(v1)
      expect(restored.title).toBe('Plate v1')
    })
  })

  describe('Plate drafts with legacy Lexical history', () => {
    const makeLexicalJson = (
      paragraphs: string[],
      images: string[] = [],
    ) =>
      JSON.stringify({
        root: {
          type: 'root',
          version: 1,
          children: [
            ...paragraphs.map((text, index) => ({
              type: 'paragraph',
              version: 1,
              $: { blockId: `p-${index}` },
              children: [{ type: 'text', version: 1, text }],
            })),
            ...images.map((src, index) => ({
              type: 'image',
              version: 1,
              $: { blockId: `img-${index}` },
              src,
            })),
          ],
        },
      })

    const makePlate = (text: string) =>
      JSON.stringify(
        createEnvelope({
          children: [{ type: 'paragraph', children: [{ text }] }],
        } as any),
      )

    const buildLegacyHistory = (options: {
      startVersion: number
      count: number
      fullImage?: string
      deltaImage?: string
      brokenTailVersions?: number[]
      missingBaseVersion?: number
    }) => {
      const baseParagraphs = Array.from(
        { length: 20 },
        (_, i) => `Legacy paragraph ${i} with enough text for compact JSON diffs.`,
      )
      const brokenSet = new Set(options.brokenTailVersions ?? [])
      const now = Date.now()
      const entries: any[] = []
      const oldestVersion = options.startVersion - options.count + 1
      let currentBaseVersion = oldestVersion
      let currentBaseContent = makeLexicalJson(baseParagraphs)

      for (let v = oldestVersion; v <= options.startVersion; v += 1) {
        if (brokenSet.has(v)) {
          const brokenBase = makeLexicalJson(baseParagraphs)
          const brokenNext = makeLexicalJson([
            `Broken delta v${v}`,
            ...baseParagraphs.slice(1),
          ])
          entries.push({
            version: v,
            title: `Legacy v${v}`,
            contentFormat: ContentFormat.Lexical,
            content: jsonDiffStrategy.createPatch(brokenBase, brokenNext),
            savedAt: new Date(now - (options.startVersion - v) * 1000),
            isFullSnapshot: false,
            baseVersion: options.missingBaseVersion ?? oldestVersion - 1,
          })
          continue
        }

        const isPlateTop = v === options.startVersion
        if (isPlateTop) {
          entries.push({
            version: v,
            title: `Plate v${v}`,
            contentFormat: ContentFormat.Plate,
            content: makePlate(`Plate snapshot v${v}`),
            savedAt: new Date(now - (options.startVersion - v) * 1000),
            isFullSnapshot: true,
          })
          continue
        }

        const isFull =
          v % 5 === 1 || !entries.some((e) => e.isFullSnapshot)
        if (isFull) {
          const imgs =
            options.fullImage && v === options.startVersion - 5
              ? [options.fullImage]
              : []
          currentBaseVersion = v
          currentBaseContent = makeLexicalJson(
            [`Full snapshot v${v}`, ...baseParagraphs.slice(1)],
            imgs,
          )
          entries.push({
            version: v,
            title: `Legacy v${v}`,
            contentFormat: ContentFormat.Lexical,
            content: currentBaseContent,
            savedAt: new Date(now - (options.startVersion - v) * 1000),
            isFullSnapshot: true,
          })
        } else if (v % 5 === 4) {
          entries.push({
            version: v,
            title: `Legacy ref v${v}`,
            contentFormat: ContentFormat.Lexical,
            savedAt: new Date(now - (options.startVersion - v) * 1000),
            isFullSnapshot: false,
            refVersion: currentBaseVersion,
            baseVersion: currentBaseVersion,
          })
        } else {
          const imgs =
            options.deltaImage && v === options.startVersion - 3
              ? [options.deltaImage]
              : []
          const nextContent = makeLexicalJson(
            [`Delta snapshot v${v}`, ...baseParagraphs.slice(1)],
            imgs,
          )
          entries.push({
            version: v,
            title: `Legacy v${v}`,
            contentFormat: ContentFormat.Lexical,
            content: jsonDiffStrategy.createPatch(
              currentBaseContent,
              nextContent,
            ),
            savedAt: new Date(now - (options.startVersion - v) * 1000),
            isFullSnapshot: false,
            baseVersion: currentBaseVersion,
          })
        }
      }

      return entries.reverse()
    }

    it('trims, reads deltas, and keeps legacy history image references on a Plate draft', async () => {
      const fullImg = 'https://img.example/legacy-full-only.png'
      const deltaImg = 'https://img.example/legacy-delta-only.png'
      const history = buildLegacyHistory({
        startVersion: 101,
        count: 100,
        fullImage: fullImg,
        deltaImage: deltaImg,
      })
      const draft = {
        _id: 'plate-with-legacy',
        id: 'plate-with-legacy',
        refType: DraftRefType.Post,
        title: 'Plate with legacy history',
        text: 'Current Plate v102',
        contentFormat: ContentFormat.Plate,
        content: makePlate('Current Plate v102'),
        version: 102,
        history,
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      // Push updates until version 106 (106 % 5 === 1) triggers a full-snapshot trim
      for (let next = 103; next <= 107; next += 1) {
        await draftService.update('plate-with-legacy', {
          content: makePlate(`Current Plate v${next}`),
        })
      }

      const saved = mockDrafts.find((d) => d.id === 'plate-with-legacy')
      expect(saved.version).toBe(107)
      expect(saved.history.length).toBe(100)
      expect(saved.history[0].isFullSnapshot).toBe(true)

      // Read a legacy Lexical JSON delta entry (v98) and refVersion entry (v99)
      const resolvedDelta = await draftService.getHistoryVersion(
        'plate-with-legacy',
        98,
      )
      expect(resolvedDelta.contentFormat).toBe(ContentFormat.Lexical)
      expect(resolvedDelta.content).toContain('Delta snapshot v98')
      expect(resolvedDelta.content).toContain(deltaImg)

      const resolvedRef = await draftService.getHistoryVersion(
        'plate-with-legacy',
        99,
      )
      expect(resolvedRef.contentFormat).toBe(ContentFormat.Lexical)
      expect(resolvedRef.content).toContain('Full snapshot v96')
      expect(resolvedRef.content).toContain(fullImg)

      // FileReferenceService.documentMedia must retain images that exist only in legacy Lexical history
      const capturedUrls: string[] = []
      const fakeModel = {
        updateMany: vi.fn().mockImplementation(async (filter: any) => {
          if (Array.isArray(filter?.fileUrl?.$in)) {
            capturedUrls.push(...filter.fileUrl.$in)
          }
        }),
      }
      const realFileRef = new FileReferenceService(fakeModel as any, {} as any)
      await realFileRef.activateReferences(
        saved,
        saved.id,
        FileReferenceType.Draft,
      )
      expect(capturedUrls).toContain(fullImg)
      expect(capturedUrls).toContain(deltaImg)
    })

    it('upgrades a Lexical draft to Plate without 400 when tail history entries reference a pruned baseVersion (Hot 100 scenario)', async () => {
      const history = buildLegacyHistory({
        startVersion: 136,
        count: 100,
        brokenTailVersions: [37, 38, 39, 40],
        missingBaseVersion: 36,
      })
      const currentLexical = makeLexicalJson(['Hot 100 binary tree notes'])
      const draft = {
        _id: 'hot100-draft',
        id: 'hot100-draft',
        refType: DraftRefType.Post,
        title: 'Hot 100: 二叉树',
        text: 'Hot 100 binary tree notes',
        contentFormat: ContentFormat.Lexical,
        content: currentLexical,
        version: 137,
        history,
        updated: new Date(),
        created: new Date(),
      }
      mockDrafts.push(draft)

      const migratedPlate = makePlate('Hot 100 binary tree notes (Plate)')
      await draftService.update('hot100-draft', {
        contentFormat: ContentFormat.Plate,
        content: migratedPlate,
      })

      const saved = mockDrafts.find((d) => d.id === 'hot100-draft')
      expect(saved.contentFormat).toBe(ContentFormat.Plate)
      expect(saved.version).toBe(138)
      expect(saved.history).toHaveLength(100)
      expect(saved.history[0]).toMatchObject({
        version: 137,
        contentFormat: ContentFormat.Lexical,
        isFullSnapshot: true,
        content: currentLexical,
      })
      expect(saved.history[1]).toMatchObject({
        version: 136,
        contentFormat: ContentFormat.Plate,
        isFullSnapshot: true,
      })
      // Unrestorable tail entries kept intact rather than aborting trim with 400
      const brokenV40 = saved.history.find((h: any) => h.version === 40)
      expect(brokenV40).toMatchObject({
        version: 40,
        isFullSnapshot: false,
        baseVersion: 36,
      })
      // Restorable legacy history entries remain readable
      const resolvedV42 = await draftService.getHistoryVersion(
        'hot100-draft',
        42,
      )
      expect(resolvedV42.content).toContain('Delta snapshot v42')
    })

    it('keeps an unrestorable entry as-is during trim while still materializing restorable entries whose base is trimmed away', async () => {
      const baseParagraphs = Array.from(
        { length: 20 },
        (_, i) => `Trim window paragraph ${i} with enough text for diffing.`,
      )
      const baseV1 = makeLexicalJson(['Base v1', ...baseParagraphs.slice(1)])
      const deltaV2 = makeLexicalJson(['Delta v2', ...baseParagraphs.slice(1)])
      const now = Date.now()
      const history: any[] = []

      for (let v = 100; v >= 4; v -= 1) {
        history.push({
          version: v,
          title: `v${v}`,
          contentFormat: ContentFormat.Plate,
          content: makePlate(`Plate v${v}`),
          savedAt: new Date(now - (100 - v) * 1000),
          isFullSnapshot: true,
        })
      }
      // v3 references a non-existent baseVersion 999 (unrestorable)
      history.push({
        version: 3,
        title: 'broken v3',
        contentFormat: ContentFormat.Lexical,
        content: jsonDiffStrategy.createPatch(baseV1, deltaV2),
        savedAt: new Date(now - 97_000),
        isFullSnapshot: false,
        baseVersion: 999,
      })
      // v2 references v1, which will be trimmed out of the 100-entry window and must be materialized
      history.push({
        version: 2,
        title: 'valid delta v2',
        contentFormat: ContentFormat.Lexical,
        content: jsonDiffStrategy.createPatch(baseV1, deltaV2),
        savedAt: new Date(now - 98_000),
        isFullSnapshot: false,
        baseVersion: 1,
      })
      history.push({
        version: 1,
        title: 'base v1',
        contentFormat: ContentFormat.Lexical,
        content: baseV1,
        savedAt: new Date(now - 99_000),
        isFullSnapshot: true,
      })

      mockDrafts.push({
        _id: 'mixed-broken-trim',
        id: 'mixed-broken-trim',
        refType: DraftRefType.Post,
        title: 'Mixed broken trim',
        text: 'v101',
        contentFormat: ContentFormat.Plate,
        content: makePlate('Plate v101'),
        version: 101,
        history,
        updated: new Date(),
        created: new Date(),
      })

      await draftService.update('mixed-broken-trim', {
        content: makePlate('Plate v102'),
      })

      const saved = mockDrafts.find((d) => d.id === 'mixed-broken-trim')
      expect(saved.version).toBe(102)
      expect(saved.history).toHaveLength(100)
      expect(saved.history.find((h: any) => h.version === 1)).toBeUndefined()
      expect(saved.history.find((h: any) => h.version === 3)).toMatchObject({
        version: 3,
        isFullSnapshot: false,
        baseVersion: 999,
      })
      const materializedV2 = saved.history.find((h: any) => h.version === 2)
      expect(materializedV2.isFullSnapshot).toBe(true)
      expect(materializedV2.baseVersion).toBeUndefined()
      expect(materializedV2.content).toContain('Delta v2')
    })
  })
})
