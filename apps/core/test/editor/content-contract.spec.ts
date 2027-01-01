import 'reflect-metadata'

import { createEnvelope } from '@suzuri/editor/schema'
import { BadRequestException } from '@nestjs/common'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import type { TestingModule } from '@nestjs/testing'
import { Test } from '@nestjs/testing'
import { getModelForClass } from '@typegoose/typegoose'
import { Types } from 'mongoose'
import { ZodValidationPipe } from 'nestjs-zod'
import { describe, expect, it, vi } from 'vitest'

import {
  CATEGORY_SERVICE_TOKEN,
  DRAFT_SERVICE_TOKEN,
} from '~/constants/injection.constant'
import { registerJSONGlobal } from '~/global/json.global'
import { AuthService } from '~/modules/auth/auth.service'
import { jsonDiffStrategy } from '~/modules/draft/diff'
import type { DraftHistoryModel } from '~/modules/draft/draft.model'
import { DraftModel, DraftRefType } from '~/modules/draft/draft.model'
import { UpdateDraftSchema } from '~/modules/draft/draft.schema'
import { DraftService } from '~/modules/draft/draft.service'
import { DraftHistoryService } from '~/modules/draft/draft-history.service'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { MarkdownController } from '~/modules/markdown/markdown.controller'
import { MarkdownService } from '~/modules/markdown/markdown.service'
import { NoteModel } from '~/modules/note/note.model'
import { NoteService } from '~/modules/note/note.service'
import { PageModel } from '~/modules/page/page.model'
import { PageService } from '~/modules/page/page.service'
import { PostModel } from '~/modules/post/post.model'
import { PostService } from '~/modules/post/post.service'
import { ContentProjectionService } from '~/processors/helper/helper.content-projection.service'
import { ContentFormat } from '~/shared/types/content-format.type'
import { getModelToken } from '~/transformers/model.transformer'
import { extractImagesFromContent } from '~/utils/content.util'
import { projectPlateContent } from '~/utils/plate-content.util'

const projection = new ContentProjectionService()
const legacyMarkdown = '# Legacy Markdown\n\nBody paragraph.'
const plateEmpty = JSON.stringify(
  createEnvelope({
    children: [{ type: 'paragraph', children: [{ text: '' }] }],
  }),
)
const plateBasic = JSON.stringify(
  createEnvelope({
    children: [
      { type: 'heading', level: 2, children: [{ text: 'Hello Plate' }] },
      { type: 'paragraph', children: [{ text: 'Body paragraph.' }] },
    ],
  }),
)
const expectedText = projectPlateContent(plateBasic).text
const invalidPlateContents = [
  '{broken',
  JSON.stringify(
    createEnvelope({
      children: [{ type: 'paragraph', children: [{ text: 'x' }] }],
    }),
  ).replace('"paragraph"', '"unsupported-editor-node"'),
]
const legacyLexicalContent = JSON.stringify({
  root: {
    type: 'root',
    version: 1,
    children: [
      {
        type: 'paragraph',
        version: 1,
        children: [{ type: 'text', version: 1, text: 'Legacy Lexical' }],
      },
    ],
  },
})

async function services(format = ContentFormat.Plate) {
  const history: DraftHistoryModel[] = []
  const stored = {
    id: '507f1f77bcf86cd799439011',
    title: 'Existing',
    slug: 'existing',
    categoryId: '507f1f77bcf86cd799439012',
    text: format === ContentFormat.Plate ? 'stale' : legacyMarkdown,
    contentFormat: format,
    content: format === ContentFormat.Lexical ? legacyLexicalContent : plateEmpty,
    version: 1,
    history,
    related: [],
    save: vi.fn(),
    toObject() {
      return { ...this }
    },
    toJSON() {
      return { ...this }
    },
  }
  const model = {
    findById: vi.fn(() =>
      Object.assign(Promise.resolve(stored), {
        lean: () => Promise.resolve(stored),
      }),
    ),
    findOne: vi.fn(() =>
      Object.assign(Promise.resolve(null), {
        lean: () => Promise.resolve(null),
      }),
    ),
    countDocuments: vi.fn().mockResolvedValue(0),
    create: vi.fn((data) => Promise.resolve({ ...stored, ...data })),
    findOneAndUpdate: vi.fn((query, data) => {
      if (query?.version !== undefined && stored.version !== query.version) {
        return Object.assign(Promise.resolve(null), {
          lean: () => Promise.resolve(null),
        })
      }
      const next = Object.assign(stored, data?.$set ?? data)
      return Object.assign(Promise.resolve(next), {
        lean: () => Promise.resolve(next),
      })
    }),
  }
  const references = { updateReferencesForDocument: vi.fn() }
  const module = await Test.createTestingModule({
    providers: [
      PostService,
      NoteService,
      PageService,
      DraftService,
      DraftHistoryService,
      ContentProjectionService,
      ...[PostModel, NoteModel, PageModel, DraftModel].map((modelClass) => ({
        provide: getModelToken(modelClass.name),
        useValue: model,
      })),
      { provide: FileReferenceService, useValue: references },
      {
        provide: CATEGORY_SERVICE_TOKEN,
        useValue: {
          findCategoryById: vi
            .fn()
            .mockResolvedValue({ id: stored.categoryId, slug: 'category' }),
        },
      },
      { provide: DRAFT_SERVICE_TOKEN, useExisting: DraftService },
    ],
  })
    .useMocker(() => ({ emit: vi.fn(), createTracker: vi.fn() }))
    .compile()
  module.get(PostService).onApplicationBootstrap()
  return { module, model, stored, references }
}

describe('content write contract', () => {
  it('keeps partial draft updates free of format defaults', () => {
    expect(UpdateDraftSchema.parse({ content: plateBasic })).toEqual({
      content: plateBasic,
    })
  })

  it('does not project content on title-only updates (including legacy Lexical docs)', () => {
    for (const current of [
      {
        contentFormat: ContentFormat.Plate,
        content: plateBasic,
        text: 'existing',
      },
      {
        contentFormat: ContentFormat.Lexical,
        content: legacyLexicalContent,
        text: 'existing',
      },
    ]) {
      const update: Partial<PostModel> = { title: 'Renamed' }
      expect(projection.populateText(update, current)).toBe(false)
      expect(update).toEqual({ title: 'Renamed' })
    }
  })

  it('requires content when switching to Plate and text when switching to markdown', () => {
    expect(() =>
      projection.populateText(
        { contentFormat: ContentFormat.Plate },
        {
          contentFormat: ContentFormat.Markdown,
          text: legacyMarkdown,
        },
      ),
    ).toThrow(BadRequestException)
    expect(() =>
      projection.populateText(
        { contentFormat: ContentFormat.Markdown },
        {
          contentFormat: ContentFormat.Plate,
          content: plateBasic,
          text: expectedText,
        },
      ),
    ).toThrow(BadRequestException)
  })

  it('recomputes text-only Plate updates from the stored envelope', () => {
    const update = { text: 'untrusted text' }
    projection.populateText(update, {
      contentFormat: ContentFormat.Plate,
      content: plateBasic,
    })
    expect(update).toEqual({ text: expectedText })
  })

  for (const { name, create } of [
    {
      name: 'PostService',
      create: (module: TestingModule, data: Partial<PostModel>) =>
        module.get(PostService).create(Object.assign(new PostModel(), data)),
    },
    {
      name: 'NoteService',
      create: (module: TestingModule, data: Partial<PostModel>) =>
        module.get(NoteService).create(Object.assign(new NoteModel(), data)),
    },
    {
      name: 'PageService',
      create: (module: TestingModule, data: Partial<PostModel>) =>
        module.get(PageService).create(Object.assign(new PageModel(), data)),
    },
  ]) {
    it(`${name} derives text on Plate create`, async () => {
      const { module, model, stored } = await services()
      await create(module, {
        title: 'Created',
        slug: 'created',
        categoryId: new Types.ObjectId(stored.categoryId),
        contentFormat: ContentFormat.Plate,
        content: plateBasic,
        text: 'client text',
      })
      expect(model.create.mock.calls[0][0].text).toBe(expectedText)
      await module.close()
    })

    it(`${name} rejects Lexical create with 400 before persistence`, async () => {
      const { module, model } = await services()
      await expect(
        create(module, {
          contentFormat: ContentFormat.Lexical,
          content: legacyLexicalContent,
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(model.create).not.toHaveBeenCalled()
      await module.close()
    })

    it(`${name} rejects invalid Plate create before persistence`, async () => {
      const { module, model } = await services()
      await expect(
        create(module, {
          contentFormat: ContentFormat.Plate,
          content: invalidPlateContents[1],
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(model.create).not.toHaveBeenCalled()
      await module.close()
    })
  }

  for (const Service of [PostService, NoteService, PageService]) {
    it(`${Service.name} derives text for Plate content-only updates`, async () => {
      const { module, stored } = await services()
      await module.get(Service).updateById(stored.id, { content: plateBasic })
      expect(stored.text).toBe(expectedText)
      await module.close()
    })

    it(`${Service.name} preserves old Markdown on partial updates`, async () => {
      const { module, stored } = await services(ContentFormat.Markdown)
      await module.get(Service).updateById(stored.id, { title: 'Renamed' })
      expect(stored.text).toBe(legacyMarkdown)
      expect(stored.contentFormat).toBe(ContentFormat.Markdown)
      await module.close()
    })

    it(`${Service.name} rejects Lexical content updates before writes`, async () => {
      const { module, model, stored } = await services(ContentFormat.Lexical)
      const oldContent = stored.content
      await expect(
        module
          .get(Service)
          .updateById(stored.id, { content: legacyLexicalContent }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(stored.save).not.toHaveBeenCalled()
      expect(model.findOneAndUpdate).not.toHaveBeenCalled()
      expect(stored.content).toBe(oldContent)
      await module.close()
    })

    for (const invalid of invalidPlateContents) {
      it(`${Service.name} rejects invalid Plate content before writes`, async () => {
        const { module, model, stored } = await services()
        const oldContent = stored.content
        await expect(
          module.get(Service).updateById(stored.id, { content: invalid }),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(stored.save).not.toHaveBeenCalled()
        expect(model.findOneAndUpdate).not.toHaveBeenCalled()
        expect(stored.content).toBe(oldContent)
        await module.close()
      })
    }
  }

  it('draft create and update derive text for Plate', async () => {
    const { module, stored, references } = await services()
    const draftService = module.get(DraftService)
    const created = await draftService.create({
      refType: DraftRefType.Post,
      meta: null,
      contentFormat: ContentFormat.Plate,
      content: plateBasic,
      text: 'client text',
    })
    expect(created.text).toBe(expectedText)
    const updated = await draftService.update(stored.id, { content: plateBasic })
    expect(updated.text).toBe(expectedText)
    expect(references.updateReferencesForDocument).toHaveBeenCalledTimes(2)
    await module.close()
  })

  it('draft rejects Lexical create and update with 400 without mutating history', async () => {
    const { module, model, stored } = await services(ContentFormat.Lexical)
    const service = module.get(DraftService)
    await expect(
      service.create({
        refType: DraftRefType.Post,
        meta: null,
        contentFormat: ContentFormat.Lexical,
        content: legacyLexicalContent,
      }),
    ).rejects.toBeInstanceOf(BadRequestException)
    await expect(
      service.update(stored.id, { content: legacyLexicalContent }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(model.create).not.toHaveBeenCalled()
    expect(stored.save).not.toHaveBeenCalled()
    expect(stored.history).toEqual([])
    expect(stored.version).toBe(1)
    await module.close()
  })

  it('tracks images inside legacy nested Lexical editor states (read-only)', () => {
    const nestedImage = 'https://img.example/nested-legacy.png'
    const nestedLexical = JSON.stringify({
      root: {
        type: 'root',
        children: [
          {
            type: 'alert-quote',
            content: {
              root: {
                type: 'root',
                children: [{ type: 'image', src: nestedImage }],
              },
            },
          },
        ],
      },
    })
    expect(
      extractImagesFromContent({
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: nestedLexical,
      }),
    ).toContain(nestedImage)
  })

  it('restores Plate history and rejects restoring legacy Lexical history without mutation', async () => {
    const { module, stored, references } = await services()
    stored.version = 3
    stored.history.push(
      {
        version: 2,
        title: 'Plate snapshot',
        content: plateBasic,
        contentFormat: ContentFormat.Plate,
        isFullSnapshot: true,
        savedAt: new Date(),
      },
      {
        version: 1,
        title: 'Legacy Lexical snapshot',
        content: legacyLexicalContent,
        contentFormat: ContentFormat.Lexical,
        isFullSnapshot: true,
        savedAt: new Date(),
      },
    )

    const beforeHistory = [...stored.history]
    await expect(
      module.get(DraftService).restoreVersion(stored.id, 1),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(stored.save).not.toHaveBeenCalled()
    expect(stored.history).toEqual(beforeHistory)
    expect(stored.version).toBe(3)
    expect(references.updateReferencesForDocument).not.toHaveBeenCalled()

    const restored = await module.get(DraftService).restoreVersion(stored.id, 2)
    expect(restored.text).toBe(expectedText)
    expect(references.updateReferencesForDocument).toHaveBeenCalledOnce()
    await module.close()
  })
})

describe('persisted draft history', () => {
  registerJSONGlobal()
  const model = getModelForClass(DraftModel)
  const base: DraftHistoryModel = {
    version: 1,
    title: 'Base',
    contentFormat: ContentFormat.Plate,
    content: plateEmpty,
    isFullSnapshot: true,
    savedAt: new Date('2026-01-01'),
  }

  async function restoreService(entry: DraftHistoryModel) {
    const stored = model.hydrate({
      _id: new Types.ObjectId(),
      refType: DraftRefType.Post,
      title: 'Current Markdown',
      contentFormat: ContentFormat.Markdown,
      text: legacyMarkdown,
      content: plateEmpty,
      version: 3,
      history: [entry, base],
    })
    const save = vi.spyOn(stored, 'save').mockResolvedValue(stored)
    const references = { updateReferencesForDocument: vi.fn() }
    const module = await Test.createTestingModule({
      providers: [
        DraftService,
        DraftHistoryService,
        ContentProjectionService,
        {
          provide: getModelToken(DraftModel.name),
          useValue: { findById: vi.fn().mockResolvedValue(stored) },
        },
        { provide: FileReferenceService, useValue: references },
      ],
    }).compile()
    return { module, stored, save, references }
  }

  for (const kind of ['snapshot', 'diff', 'reference'] as const) {
    it(`restores Plate ${kind} fields from Mongoose history subdocuments`, async () => {
      const restoredContent = kind === 'reference' ? plateEmpty : plateBasic
      const entry: DraftHistoryModel = {
        ...base,
        version: 2,
        title: 'Restored Plate',
        typeSpecificData: JSON.stringify({ mood: 'restored' }),
        isFullSnapshot: kind === 'snapshot',
        content:
          kind === 'snapshot'
            ? plateBasic
            : kind === 'diff'
              ? jsonDiffStrategy.createPatch(plateEmpty, plateBasic)
              : undefined,
        refVersion: kind === 'reference' ? 1 : undefined,
        baseVersion: kind === 'snapshot' ? undefined : 1,
      }
      const { module, stored, save, references } = await restoreService(entry)
      try {
        const restored = await module
          .get(DraftService)
          .restoreVersion(stored.id, 2)
        expect(restored).toMatchObject({
          title: entry.title,
          contentFormat: ContentFormat.Plate,
          content: restoredContent,
          text: projectPlateContent(restoredContent).text,
          typeSpecificData: { mood: 'restored' },
          version: 4,
        })
        expect(stored.typeSpecificData).toBe(entry.typeSpecificData)
        expect(restored.history[0]).toMatchObject({
          version: 3,
          title: 'Current Markdown',
          contentFormat: ContentFormat.Markdown,
        })
        expect(save).toHaveBeenCalledOnce()
        expect(references.updateReferencesForDocument).toHaveBeenCalledOnce()
      } finally {
        await module.close()
      }
    })
  }

  for (const kind of ['snapshot', 'diff'] as const) {
    it(`rejects non-envelope Plate ${kind} content before mutating a Mongoose draft`, async () => {
      const invalid = JSON.stringify({ notAnEnvelope: true })
      const { module, stored, save, references } = await restoreService({
        ...base,
        version: 2,
        isFullSnapshot: kind === 'snapshot',
        content:
          kind === 'snapshot'
            ? invalid
            : jsonDiffStrategy.createPatch(plateEmpty, invalid),
        baseVersion: kind === 'diff' ? 1 : undefined,
      })
      const before = stored.toObject()
      try {
        await expect(
          module.get(DraftService).restoreVersion(stored.id, 2),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(stored.toObject()).toEqual(before)
        expect(save).not.toHaveBeenCalled()
        expect(references.updateReferencesForDocument).not.toHaveBeenCalled()
      } finally {
        await module.close()
      }
    })
  }
})

describe('preview HTTP contract', () => {
  it('requires authentication, accepts Plate/Markdown, rejects Lexical, and never invokes persistence', async () => {
    const auth = {
      getSessionUser: vi.fn().mockResolvedValue(null),
      getApiKeyFromRequest: vi.fn().mockReturnValue(null),
    }
    const markdownService = {
      insertPostsToDb: vi.fn(),
      insertNotesToDb: vi.fn(),
    }
    const module = await Test.createTestingModule({
      controllers: [MarkdownController],
      providers: [
        ContentProjectionService,
        { provide: MarkdownService, useValue: markdownService },
        { provide: AuthService, useValue: auth },
      ],
    }).compile()
    const app = module.createNestApplication(new FastifyAdapter())
    app.useGlobalPipes(new ZodValidationPipe())
    await app.init()
    const http = app.getHttpAdapter().getInstance()
    await http.ready()
    const payload = {
      contentFormat: ContentFormat.Plate,
      content: plateBasic,
      text: 'client text',
    }
    try {
      const unauthorized = await http.inject({
        method: 'POST',
        url: '/markdown/preview',
        payload,
      })
      expect(unauthorized.statusCode).toBe(401)
      auth.getSessionUser.mockResolvedValue({ user: { role: 'owner' } })
      const preview = await http.inject({
        method: 'POST',
        url: '/markdown/preview',
        payload,
      })
      expect(preview.statusCode).toBe(201)
      expect(preview.json()).toEqual({ text: expectedText })

      const markdown = await http.inject({
        method: 'POST',
        url: '/markdown/preview',
        payload: {
          contentFormat: ContentFormat.Markdown,
          text: legacyMarkdown,
        },
      })
      expect(markdown.json()).toEqual({ text: legacyMarkdown })

      for (const invalid of [
        { content: plateBasic },
        { contentFormat: 'unknown', content: plateBasic },
        { contentFormat: ContentFormat.Markdown },
        { contentFormat: ContentFormat.Plate },
        { contentFormat: ContentFormat.Lexical, content: legacyLexicalContent },
        ...invalidPlateContents.map((content) => ({
          contentFormat: ContentFormat.Plate,
          content,
        })),
      ]) {
        const result = await http.inject({
          method: 'POST',
          url: '/markdown/preview',
          payload: invalid,
        })
        expect(result.statusCode).toBe(400)
        expect(result.body).not.toContain('{broken')
      }
      expect(markdownService.insertPostsToDb).not.toHaveBeenCalled()
      expect(markdownService.insertNotesToDb).not.toHaveBeenCalled()
    } finally {
      await app.close()
    }
  })
})
