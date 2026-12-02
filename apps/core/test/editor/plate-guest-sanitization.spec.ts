import { createEnvelope, validateDocument } from '@suzuri/editor/schema'
import { describe, expect, it, vi } from 'vitest'

import { BusinessEvents } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { AggregateService } from '~/modules/aggregate/aggregate.service'
import { AiSummaryService } from '~/modules/ai/ai-summary/ai-summary.service'
import { AiTranslationController } from '~/modules/ai/ai-translation/ai-translation.controller'
import { CategoryController } from '~/modules/category/category.controller'
import { MarkdownService } from '~/modules/markdown/markdown.service'
import { NoteController } from '~/modules/note/note.controller'
import { PageController } from '~/modules/page/page.controller'
import { PostController } from '~/modules/post/post.controller'
import { SearchService } from '~/modules/search/search.service'
import { VisitorEventDispatchService } from '~/processors/gateway/web/visitor-event-dispatch.service'
import { ContentFormat } from '~/shared/types/content-format.type'

const SECRET = 'PRIVATE_AUTHOR_NOTE_DO_NOT_LEAK'

function makePlateWithNote(visibleText = 'Visible prose') {
  return JSON.stringify(
    createEnvelope({
      children: [
        {
          type: 'paragraph',
          children: [
            { text: `${visibleText} ` },
            { type: 'authorNote', content: SECRET, children: [{ text: '' }] },
          ],
        },
      ],
    } as any),
  )
}

function expectStrippedPlate(content: string | undefined, visibleText = 'Visible prose') {
  expect(typeof content).toBe('string')
  expect(content).not.toContain(SECRET)
  expect(content).not.toContain('"authorNote"')
  expect(content).toContain(visibleText)
  expect(validateDocument(content!, { requireEnvelope: true }).ok).toBe(true)
}

function makeAggregate(posts: any[], notes: any[]) {
  const noop = {} as any
  return new AggregateService(
    { model: { find: () => ({ limit: () => ({ sort: () => ({ populate: async () => posts }) }) }) } } as any,
    { model: { find: () => ({ limit: () => ({ sort: async () => notes }) }) } } as any,
    noop, noop, noop, noop, noop, noop, noop,
    { build: (doc: any) => `/${doc.id}` } as any,
    { waitForConfigReady: vi.fn(async () => ({ url: { webUrl: 'https://sin6626.me' } })) } as any,
    noop, noop, noop, noop, noop,
  )
}

const passthroughTranslation = {
  translateArticle: vi.fn(async ({ originalData }: any) => ({
    ...originalData,
    isTranslated: false,
    translationMeta: null,
    availableTranslations: [],
  })),
  translateArticleList: vi.fn(async () => new Map()),
  translateList: vi.fn(async ({ items }: any) => items),
}

describe('Core guest Plate authorNote sanitization across all public paths', () => {
  it('PostController strips authorNote on guest list/id/slug reads and preserves for authenticated reads', async () => {
    const content = makePlateWithNote('Post body')
    const mongooseDoc = {
      id: 'post1',
      title: 'Post',
      text: 'Post body',
      isPublished: true,
      contentFormat: ContentFormat.Plate,
      content,
      toObject() {
        return {
          id: this.id,
          title: this.title,
          text: this.text,
          isPublished: this.isPublished,
          contentFormat: this.contentFormat,
          content: this.content,
        }
      },
    }
    const postService = {
      model: {
        base: { Types: { ObjectId: (id: string) => id } },
        aggregate: vi.fn(() => []),
        aggregatePaginate: vi.fn(async () => ({
          docs: [{ _id: 'post1', title: 'Post', text: 'Post body', content }],
        })),
        findById: vi.fn(() => ({
          populate: () => ({ populate: async () => mongooseDoc }),
        })),
      },
      getPostBySlug: vi.fn(async () => mongooseDoc),
    }
    const countingService = { getThisRecordIsLiked: vi.fn(async () => false) }
    const controller = new PostController(
      postService as any,
      countingService as any,
      passthroughTranslation as any,
    )

    // List (?select=content without contentFormat)
    const guestList = await controller.getPaginate({ size: 10, page: 1 } as any, false)
    expectStrippedPlate(guestList.docs[0].content, 'Post body')
    const authList = await controller.getPaginate({ size: 10, page: 1 } as any, true)
    expect(authList.docs[0].content).toContain(SECRET)

    // getById (Mongoose document)
    const guestById = await controller.getById({ id: 'post1' } as any, false)
    expectStrippedPlate(guestById.content, 'Post body')
    const authById = await controller.getById({ id: 'post1' } as any, true)
    expect(authById.content).toContain(SECRET)

    // getByCateAndSlug
    const guestSlug = await controller.getByCateAndSlug(
      { category: 'tech', slug: 'demo' } as any,
      {} as any,
      { ip: '127.0.0.1' } as any,
      false,
    )
    expectStrippedPlate(guestSlug.content, 'Post body')
    const authSlug = await controller.getByCateAndSlug(
      { category: 'tech', slug: 'demo' } as any,
      {} as any,
      { ip: '127.0.0.1' } as any,
      true,
    )
    expect(authSlug.content).toContain(SECRET)
  })

  it('NoteController strips authorNote on guest list/id/nid/latest/topic reads and preserves for authenticated reads', async () => {
    const content = makePlateWithNote('Note body')
    const baseNote = {
      _id: 'note1',
      id: 'note1',
      nid: 1,
      title: 'Note',
      text: 'Note body',
      isPublished: true,
      created: new Date(),
      contentFormat: ContentFormat.Plate,
      content,
    }
    const chainNull = () => ({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    })
    const noteService = {
      publicNoteQueryCondition: { isPublished: true },
      model: {
        paginate: vi.fn(async () => ({ docs: [{ ...baseNote }] })),
        findOne: vi.fn((cond: any) => {
          if (cond._id === 'note1' || cond.nid === 1) {
            return { select: () => ({ lean: async () => ({ ...baseNote }) }) }
          }
          return chainNull()
        }),
      },
      redactLockedNotes: vi.fn(async (docs: any[]) => docs),
      checkNoteIsSecret: vi.fn(() => false),
      checkPasswordToAccess: vi.fn(() => true),
      getLatestOne: vi.fn(async () => ({ latest: { ...baseNote }, next: null })),
      getNotePaginationByTopicId: vi.fn(async () => ({
        docs: [{ _id: 'note1', title: 'Note', text: 'Note body', content }],
      })),
    }
    const controller = new NoteController(
      noteService as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      passthroughTranslation as any,
      { batchGetSummariesByRefIds: vi.fn(async () => new Map()) } as any,
    )

    const guestList = await controller.getNotes(false, { size: 10, page: 1 } as any)
    expectStrippedPlate(guestList.docs[0].content, 'Note body')
    const authList = await controller.getNotes(true, { size: 10, page: 1 } as any)
    expect(authList.docs[0].content).toContain(SECRET)

    const guestOne = await controller.getOneNote({ id: 'note1' } as any, false)
    expectStrippedPlate(guestOne.content, 'Note body')
    const authOne = await controller.getOneNote({ id: 'note1' } as any, true)
    expect(authOne.content).toContain(SECRET)

    const guestLatest = await controller.getLatestOne(false)
    expectStrippedPlate(guestLatest?.data.content, 'Note body')
    const authLatest = await controller.getLatestOne(true)
    expect(authLatest?.data.content).toContain(SECRET)

    const guestNid = await controller.getNoteByNid(
      { nid: 1 } as any,
      false,
      { single: true } as any,
      { ip: '127.0.0.1' } as any,
    )
    expectStrippedPlate((guestNid as any).content, 'Note body')
    const authNid = await controller.getNoteByNid(
      { nid: 1 } as any,
      true,
      { single: true } as any,
      { ip: '127.0.0.1' } as any,
    )
    expect((authNid as any).content).toContain(SECRET)

    const guestTopic = await controller.getNotesByTopic(
      { id: 'topic1' } as any,
      { size: 10, page: 1, select: '_id title content' } as any,
      false,
    )
    expectStrippedPlate((guestTopic.docs[0] as any).content, 'Note body')
  })

  it('PageController strips authorNote on guest list and slug reads and preserves for authenticated reads', async () => {
    const content = makePlateWithNote('Page body')
    const pageDoc = {
      _id: 'page1',
      id: 'page1',
      slug: 'about',
      title: 'About',
      text: 'Page body',
      contentFormat: ContentFormat.Plate,
      content,
    }
    const pageService = {
      model: {
        paginate: vi.fn(async () => ({ docs: [{ ...pageDoc }] })),
        findOne: vi.fn(() => ({ lean: async () => ({ ...pageDoc }) })),
      },
    }
    const controller = new PageController(
      pageService as any,
      passthroughTranslation as any,
    )

    const guestList = await controller.getPagesSummary({ size: 10, page: 1 } as any, false)
    expectStrippedPlate(guestList.docs[0].content, 'Page body')
    const authList = await controller.getPagesSummary({ size: 10, page: 1 } as any, true)
    expect(authList.docs[0].content).toContain(SECRET)

    const guestSlug = await controller.getPageBySlug('about', {} as any, false)
    expectStrippedPlate(guestSlug.content, 'Page body')
    const authSlug = await controller.getPageBySlug('about', {} as any, true)
    expect(authSlug.content).toContain(SECRET)
  })

  it('AiTranslationController strips authorNote on guest article & SSE reads and preserves for authenticated reads', async () => {
    const content = makePlateWithNote('Translated body')
    const translationDoc = {
      id: 'tr1',
      contentFormat: ContentFormat.Plate,
      content,
      text: 'Translated body',
    }
    const service = {
      getTranslationForArticle: vi.fn(async () => ({ ...translationDoc })),
      getTranslationById: vi.fn(async () => ({ ...translationDoc })),
      streamTranslationForArticle: vi.fn(async () => ({
        events: (async function* () {
          yield { type: 'done', data: { resultId: 'tr1' } }
        })(),
      })),
    }
    const controller = new AiTranslationController(service as any, {} as any)

    const guest = await controller.getArticleTranslation(
      { id: 'art1' } as any,
      { lang: 'en' } as any,
      false,
    )
    expectStrippedPlate(guest?.content, 'Translated body')

    const auth = await controller.getArticleTranslation(
      { id: 'art1' } as any,
      { lang: 'en' } as any,
      true,
    )
    expect(auth?.content).toContain(SECRET)

    const chunks: string[] = []
    const makeReply = () => ({
      raw: {
        setHeader: vi.fn(),
        flushHeaders: vi.fn(),
        writeHead: vi.fn(),
        write: vi.fn((chunk: string) => chunks.push(chunk)),
        end: vi.fn(),
        on: vi.fn(),
      },
    })
    await controller.streamArticleTranslation(
      { id: 'art1' } as any,
      { lang: 'en' } as any,
      false,
      makeReply() as any,
    )
    const guestSse = chunks.join('')
    expect(guestSse).toContain('Translated body')
    expect(guestSse).not.toContain(SECRET)
  })

  it('AggregateService.getRSSFeedContent strips authorNote from both posts and notes', async () => {
    const postContent = makePlateWithNote('RSS post')
    const noteContent = makePlateWithNote('RSS note')
    const now = new Date()
    const aggregate = makeAggregate(
      [{ id: 'p1', title: 'P', text: 'RSS post', created: now, modified: now, contentFormat: ContentFormat.Plate, content: postContent }],
      [{ id: 'n1', title: 'N', text: 'RSS note', created: now, modified: now, contentFormat: ContentFormat.Plate, content: noteContent }],
    )

    const items = await aggregate.getRSSFeedContent()
    expect(items).toHaveLength(2)
    for (const item of items) {
      expectStrippedPlate(item.content, item.id === 'p1' ? 'RSS post' : 'RSS note')
    }
  })

  it('VisitorEventDispatchService strips authorNote on create, update, and translation WS broadcasts', async () => {
    const postContent = makePlateWithNote('WS post')
    const noteContent = makePlateWithNote('WS note')
    const pageContent = makePlateWithNote('WS page')
    const trContent = makePlateWithNote('WS translation')

    const broadcasts: Array<{ event: string; data: any }> = []
    const enricher = {
      enrichPayload: vi.fn(async (event: string) => {
        if (event === BusinessEvents.POST_CREATE || event === BusinessEvents.POST_UPDATE) {
          return { id: 'p1', title: 'P', text: 'WS post', isPublished: true, contentFormat: ContentFormat.Plate, content: postContent }
        }
        if (event === BusinessEvents.NOTE_CREATE) {
          return { id: 'n1', title: 'N', text: 'WS note', contentFormat: ContentFormat.Plate, content: noteContent }
        }
        return { id: 'pg1', title: 'Pg', text: 'WS page', contentFormat: ContentFormat.Plate, content: pageContent }
      }),
      isVisibleToVisitors: vi.fn(async () => true),
    }
    const webGateway = {
      broadcast: vi.fn((event: string, data: any) => broadcasts.push({ event, data })),
      getSocketsOfRoom: vi.fn(async () => [{ id: 'sock1' }]),
    }
    const dispatch = new VisitorEventDispatchService(
      enricher as any,
      webGateway as any,
      {} as any,
      passthroughTranslation as any,
      { getSocketMetadata: vi.fn(async () => ({ lang: 'zh' })) } as any,
    )

    await dispatch.onPostCreate({ id: 'p1' })
    await dispatch.onPostUpdate({ id: 'p1' })
    await dispatch.onNoteCreate({ id: 'n1' })
    await dispatch.onPageCreate({ id: 'pg1' })
    await dispatch.onTranslationUpdate({
      refId: 'p1',
      refType: 'Post',
      contentFormat: ContentFormat.Plate,
      content: trContent,
    })

    expect(broadcasts).toHaveLength(5)
    for (const { data } of broadcasts) {
      expectStrippedPlate(data.content, 'WS ')
    }
  })

  it('CategoryController strips authorNote on guest category post queries (joint & nested) and preserves for authenticated reads', async () => {
    const content = makePlateWithNote('Category post')
    const legacyText = `Category post <authorNote content="${SECRET}" /> <spoiler>SPOILER_ANS</spoiler>`
    const postDoc = {
      _id: 'p1',
      title: 'CatPost',
      contentFormat: ContentFormat.Plate,
      content,
      text: legacyText,
    }
    const categoryService = {
      findCategoryById: vi.fn(async (id: string) => ({ _id: id, name: 'Tech', slug: 'tech' })),
      findArticleWithTag: vi.fn(async () => [{ ...postDoc }]),
      findCategoryPost: vi.fn(async () => [{ ...postDoc }]),
      model: {
        findById: vi.fn(() => ({ sort: () => ({ lean: async () => ({ _id: { toHexString: () => 'cat1' }, name: 'Tech' }) }) })),
        findOne: vi.fn(() => ({ sort: () => ({ lean: async () => ({ _id: { toHexString: () => 'cat1' }, name: 'Tech' }) }) })),
      },
    }
    const postService = {
      model: {
        find: vi.fn(() => ({
          sort: () => ({ lean: async () => [{ ...postDoc }] }),
        })),
      },
    }
    const controller = new CategoryController(
      categoryService as any,
      postService as any,
      passthroughTranslation as any,
    )

    // joint: true
    const guestJoint = (await controller.getCategories(
      { ids: ['cat1'], joint: true } as any,
      false,
    )) as any
    expectStrippedPlate(guestJoint.entries.cat1[0].content, 'Category post')
    expect(guestJoint.entries.cat1[0].text).not.toContain(SECRET)
    expect(guestJoint.entries.cat1[0].text).not.toContain('SPOILER_ANS')

    // joint: false
    const guestNested = (await controller.getCategories(
      { ids: ['cat1'], joint: false } as any,
      false,
    )) as any
    expectStrippedPlate(guestNested.entries.cat1.children[0].content, 'Category post')

    // authenticated preserves authorNote
    const authJoint = (await controller.getCategories(
      { ids: ['cat1'], joint: true } as any,
      true,
    )) as any
    expect(authJoint.entries.cat1[0].content).toContain(SECRET)
  })

  it('fails closed on corrupt Plate JSON and strips pre-T02 legacy doc.text in RSS & PostController', async () => {
    const corrupt = `{"document":{"children":[{"type":"authorNote","content":"${SECRET}"`
    const legacyText = `Intro <authorNote content="${SECRET}" /> secret <spoiler>LEGACY_SPOILER</spoiler>`
    const validContent = makePlateWithNote('Intro')
    const now = new Date()

    // Corrupt JSON via PostController.getById: guest fails closed, Admin recovers raw string
    const corruptDoc = {
      id: 'bad1',
      title: 'Corrupt',
      text: legacyText,
      isPublished: true,
      contentFormat: ContentFormat.Plate,
      content: corrupt,
      toObject() {
        return {
          id: this.id,
          title: this.title,
          text: this.text,
          isPublished: this.isPublished,
          contentFormat: this.contentFormat,
          content: this.content,
        }
      },
    }
    const postController = new PostController(
      {
        model: {
          base: { Types: { ObjectId: (id: string) => id } },
          aggregate: vi.fn(() => []),
          aggregatePaginate: vi.fn(async () => ({
            docs: [{ _id: 'p1', title: 'P', text: legacyText, contentFormat: ContentFormat.Plate }],
          })),
          findById: vi.fn(() => ({
            populate: () => ({ populate: async () => corruptDoc }),
          })),
        },
      } as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      passthroughTranslation as any,
    )

    const guestBad = await postController.getById({ id: 'bad1' } as any, false)
    expect(guestBad.content).toBeUndefined()
    expect(guestBad.text).toBe('')
    expect(guestBad.text).not.toContain(SECRET)
    expect(guestBad.text).not.toContain('LEGACY_SPOILER')

    const authBad = await postController.getById({ id: 'bad1' } as any, true)
    expect(authBad.content).toBe(corrupt)

    // Pre-T02 legacy text with ?truncate=5 stays truncated AND translated text is not overwritten by source content
    const truncatedAndTranslatedController = new PostController(
      {
        model: {
          base: { Types: { ObjectId: (id: string) => id } },
          aggregate: vi.fn(() => []),
          aggregatePaginate: vi.fn(async () => ({
            docs: [{ _id: 'p1', title: 'P', text: legacyText, content: validContent, contentFormat: ContentFormat.Plate }],
          })),
        },
      } as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      {
        ...passthroughTranslation,
        translateArticleList: vi.fn(async () =>
          new Map([['p1', { isTranslated: true, title: 'EN Title', text: 'English body', summary: 'EN', tags: [] }]]),
        ),
      } as any,
    )
    const guestTruncated = await truncatedAndTranslatedController.getPaginate({ size: 10, page: 1, truncate: 5 } as any, false)
    expect(guestTruncated.docs[0].text).toBe('Intro')
    expect(guestTruncated.docs[0].content).not.toContain(SECRET)
    const guestTranslated = await truncatedAndTranslatedController.getPaginate({ size: 10, page: 1 } as any, false, 'en')
    expect(guestTranslated.docs[0].text).toBe('English body')
    expect(guestTranslated.docs[0].content).not.toContain(SECRET)

    // Pre-T02 legacy text on AggregateService.getRSSFeedContent
    const aggregate = makeAggregate(
      [{ id: 'p1', title: 'P', text: legacyText, created: now, modified: now, contentFormat: ContentFormat.Plate, content: validContent }],
      [{ id: 'n1', title: 'N', text: legacyText, created: now, modified: now, contentFormat: ContentFormat.Plate, content: undefined }],
    )

    const rss = await aggregate.getRSSFeedContent()
    expect(rss).toHaveLength(2)
    for (const item of rss) {
      expect(item.text).not.toContain(SECRET)
      expect(item.text).not.toContain('LEGACY_SPOILER')
      expect(item.text).not.toContain('<authorNote')
      expect(item.text).not.toContain('<spoiler')
    }
  })

  it('augments guest ?select=text queries internally and strips unrequested content/contentFormat back out', async () => {
    const codeSpoilerContent = JSON.stringify(
      createEnvelope({
        children: [
          {
            type: 'paragraph',
            children: [
              { text: 'Lead ' },
              { type: 'authorNote', content: SECRET, children: [{ text: '' }] },
              { text: 'INLINE_CODE_SPOILER', spoiler: true, code: true },
            ],
          },
          {
            type: 'codeBlock',
            language: 'ts',
            children: [{ text: 'TAGLESS_CB_SPOILER', spoiler: true }],
          },
        ],
      } as any),
    )
    const legacyText = 'Lead <spoiler>`INLINE_CODE_SPOILER`</spoiler>\n\n```ts\nTAGLESS_CB_SPOILER\n```'

    let capturedProject: Record<string, number> | undefined
    const postController = new PostController(
      {
        model: {
          base: { Types: { ObjectId: (id: string) => id } },
          aggregate: vi.fn((stages: any[]) => {
            const proj = stages.find((s) => s.$project && s.$project.text === 1)
            capturedProject = proj?.$project
            return stages
          }),
          aggregatePaginate: vi.fn(async () => ({
            docs: [
              {
                _id: 'p1',
                title: 'P',
                text: legacyText,
                content: codeSpoilerContent,
                contentFormat: ContentFormat.Plate,
              },
            ],
          })),
        },
      } as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      passthroughTranslation as any,
    )

    const postRes = await postController.getPaginate(
      { size: 10, page: 1, select: 'title text' } as any,
      false,
    )
    expect(capturedProject).toEqual({
      title: 1,
      text: 1,
      content: 1,
      contentFormat: 1,
    })
    expect(postRes.docs[0].text).not.toContain('INLINE_CODE_SPOILER')
    expect(postRes.docs[0].text).not.toContain('TAGLESS_CB_SPOILER')
    expect(postRes.docs[0].text).not.toContain(SECRET)
    expect(postRes.docs[0]).not.toHaveProperty('content')
    expect(postRes.docs[0]).not.toHaveProperty('contentFormat')

    let capturedNoteSelect: string | undefined
    const noteController = new NoteController(
      {
        model: {
          paginate: vi.fn(async (_q: any, opts: any) => {
            capturedNoteSelect = opts.select
            return {
              docs: [
                {
                  _id: 'n1',
                  title: 'N',
                  text: legacyText,
                  content: codeSpoilerContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            }
          }),
        },
        redactLockedNotes: vi.fn(async (docs: any[]) => docs),
      } as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      passthroughTranslation as any,
      { batchGetSummariesByRefIds: vi.fn(async () => new Map()) } as any,
    )
    const noteRes = await noteController.getNotes(false, {
      size: 10,
      page: 1,
      select: 'title text',
    } as any)
    expect(capturedNoteSelect).toBe('title text content contentFormat')
    expect(noteRes.docs[0].text).not.toContain('TAGLESS_CB_SPOILER')
    expect(noteRes.docs[0]).not.toHaveProperty('content')
    expect(noteRes.docs[0]).not.toHaveProperty('contentFormat')

    let capturedPageSelect: string | undefined
    const pageController = new PageController(
      {
        model: {
          paginate: vi.fn(async (_q: any, opts: any) => {
            capturedPageSelect = opts.select
            return {
              docs: [
                {
                  _id: 'pg1',
                  title: 'Pg',
                  text: legacyText,
                  content: codeSpoilerContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            }
          }),
        },
      } as any,
      passthroughTranslation as any,
    )
    const pageRes = await pageController.getPagesSummary(
      { size: 10, page: 1, select: 'title text' } as any,
      false,
    )
    expect(capturedPageSelect).toBe('title text content contentFormat')
    expect(pageRes.docs[0].text).not.toContain('TAGLESS_CB_SPOILER')
    expect(pageRes.docs[0]).not.toHaveProperty('content')
    expect(pageRes.docs[0]).not.toHaveProperty('contentFormat')
  })

  it('sanitizes Plate docs in MarkdownService.renderArticle, SearchService Algolia hits/index, and AiSummaryService', async () => {
    const content = JSON.stringify(
      createEnvelope({
        children: [
          {
            type: 'paragraph',
            children: [
              { text: 'Public summary ' },
              { type: 'authorNote', content: SECRET, children: [{ text: '' }] },
            ],
          },
          {
            type: 'codeBlock',
            language: 'ts',
            children: [{ text: 'SECRET_BLOCK_SPOILER', spoiler: true }],
          },
        ],
      } as any),
    )
    const legacyText = `Public summary <authorNote content="${SECRET}" />\n\n\`\`\`ts\nSECRET_BLOCK_SPOILER\n\`\`\``

    // MarkdownService.renderArticle (defaults to guest sanitization)
    const mdService = new MarkdownService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        findGlobalById: vi.fn(async () => ({
          type: CollectionRefTypes.Post,
          document: {
            id: 'p1',
            title: 'Rendered',
            text: legacyText,
            content,
            contentFormat: ContentFormat.Plate,
          },
        })),
      } as any,
    )
    const renderedGuest = await mdService.renderArticle('p1')
    expect(renderedGuest.html).not.toContain(SECRET)
    expect(renderedGuest.html).not.toContain('SECRET_BLOCK_SPOILER')
    expect(renderedGuest.document.content).not.toContain(SECRET)

    // SearchService Algolia hits (missing content, deleted doc dropped, format-switched doc scrubbed)
    const algoliaClient = {
      searchSingleIndex: vi.fn(async () => ({
        hits: [
          {
            objectID: 'n1',
            id: '1',
            type: 'note',
            title: 'Hit',
            text: `Hit <authorNote content="${SECRET}" /> SECRET_BLOCK_SPOILER`,
            _highlightResult: {
              text: { value: `Hit <authorNote content="${SECRET}" /> SECRET_BLOCK_SPOILER`, matchLevel: 'full', matchedWords: ['SECRET_BLOCK_SPOILER'] },
              content: { value: SECRET },
            },
            _snippetResult: {
              text: { value: `Snippet SECRET_BLOCK_SPOILER`, matchLevel: 'full', matchedWords: ['SECRET_BLOCK_SPOILER'] },
              content: { value: SECRET },
            },
          },
          {
            objectID: 'deleted1',
            id: '2',
            type: 'note',
            title: 'Deleted',
            text: `Deleted ${SECRET}`,
            _highlightResult: { text: { value: SECRET, matchedWords: [SECRET] } },
          },
          {
            objectID: 'md1',
            id: '3',
            type: 'note',
            title: 'Switched',
            text: `Old Plate ${SECRET} SECRET_BLOCK_SPOILER`,
            _highlightResult: { text: { value: `Old ${SECRET}`, matchedWords: [SECRET] } },
            _snippetResult: { text: { value: `Old ${SECRET}`, matchedWords: [SECRET] } },
          },
          {
            objectID: 'hidden1',
            id: '4',
            type: 'note',
            title: 'Unpublished',
            text: `Hidden ${SECRET}`,
            _highlightResult: { text: { value: SECRET, matchedWords: [SECRET] } },
          },
        ],
        nbHits: 4,
        nbPages: 1,
        page: 0,
        hitsPerPage: 10,
      })),
    }
    const dbModel = {
      findOne: vi.fn((cond: any) => ({
        select: () => ({
          lean: async () => {
            if (cond._id === 'deleted1' || (cond._id === 'hidden1' && cond.isPublished === true)) return null
            if (cond._id === 'md1') {
              return { _id: 'md1', title: 'Switched', text: 'Switched to markdown', contentFormat: ContentFormat.Markdown }
            }
            return { _id: 'n1', title: 'Hit', text: legacyText, content, contentFormat: ContentFormat.Plate }
          },
        }),
      })),
    }
    const searchService = new SearchService(
      {
        model: {
          find: () => ({
            lean: async () => [
              { _id: 'n1', nid: 1, title: 'N', text: legacyText, content, contentFormat: ContentFormat.Plate },
            ],
          }),
        },
      } as any,
      {
        model: {
          find: () => ({
            select: () => ({
              populate: () => ({
                lean: async () => [
                  { _id: 'p1', title: 'P', text: legacyText, content, contentFormat: ContentFormat.Plate },
                ],
              }),
            }),
          }),
        },
      } as any,
      {
        model: {
          find: () => ({
            lean: async () => [
              { _id: 'pg1', title: 'Pg', text: legacyText, content, contentFormat: ContentFormat.Plate },
            ],
          }),
        },
      } as any,
      {
        waitForConfigReady: vi.fn(async () => ({
          algoliaSearchOptions: { enable: true, maxTruncateSize: 9000 },
        })),
      } as any,
      { getModelByRefType: () => dbModel } as any,
    )
    vi.spyOn(searchService, 'getAlgoliaSearchClient').mockResolvedValue({
      client: algoliaClient as any,
      indexName: 'test',
    })

    const rawAlgolia: any = await searchService.searchAlgolia({
      keyword: 'Hit',
      page: 1,
      size: 10,
      rawAlgolia: true,
    } as any)
    expect(rawAlgolia.hits).toHaveLength(2) // deleted1 dropped
    const [hit, switchedHit] = rawAlgolia.hits
    expect(hit).not.toHaveProperty('content')
    expect(hit.text).not.toContain(SECRET)
    expect(hit.text).not.toContain('SECRET_BLOCK_SPOILER')
    expect(hit._highlightResult).not.toHaveProperty('content')
    expect(hit._highlightResult.text.value).not.toContain(SECRET)
    expect(hit._highlightResult.text.value).not.toContain('SECRET_BLOCK_SPOILER')
    expect(hit._highlightResult.text.matchedWords).toEqual([])
    expect(hit._snippetResult).not.toHaveProperty('content')
    expect(hit._snippetResult.text.value).not.toContain('SECRET_BLOCK_SPOILER')
    expect(hit._snippetResult.text.matchedWords).toEqual([])
    expect(switchedHit.text).toBe('Switched to markdown')
    expect(switchedHit._highlightResult.text.value).toBe('Switched to markdown')
    expect(switchedHit._highlightResult.text.matchedWords).toEqual([])
    expect(switchedHit._snippetResult.text.value).toBe('Switched to markdown')
    expect(switchedHit._snippetResult.text.matchedWords).toEqual([])

    const indexed = await searchService.buildAlgoliaIndexData()
    expect(indexed).toHaveLength(3)
    for (const entry of indexed) {
      expect(entry).not.toHaveProperty('content')
      expect(entry.text).not.toContain(SECRET)
      expect(entry.text).not.toContain('SECRET_BLOCK_SPOILER')
    }

    // AiSummaryService.resolveArticleForSummary & NoteController stale summary hash check
    const summaryService = new AiSummaryService(
      {} as any,
      {
        findGlobalById: vi.fn(async () => ({
          type: CollectionRefTypes.Post,
          document: {
            id: 'p1',
            title: 'SummaryTarget',
            text: legacyText,
            content,
            contentFormat: ContentFormat.Plate,
          },
        })),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    )
    const resolved = await (summaryService as any).resolveArticleForSummary('p1')
    expect(resolved.document.text).not.toContain(SECRET)
    expect(resolved.document.text).not.toContain('SECRET_BLOCK_SPOILER')
    expect(resolved.document.text).toContain('Public summary')

    const validHash = summaryService.computeContentHash(resolved.document.text)
    let capturedNegSelect: string | undefined
    const noteWithSummary = new NoteController(
      {
        model: {
          paginate: vi.fn(async (_q: any, opts: any) => {
            capturedNegSelect = opts.select
            // Simulate caller-projected docs missing text/content/contentFormat
            return {
              docs: [
                { _id: 'stale', id: 'stale', title: 'Stale' },
                { _id: 'fresh', id: 'fresh', title: 'Fresh' },
              ],
            }
          }),
          find: vi.fn(() => ({
            select: () => ({
              lean: async () => [
                { _id: 'stale', id: 'stale', text: legacyText, content, contentFormat: ContentFormat.Plate },
                { _id: 'fresh', id: 'fresh', text: legacyText, content, contentFormat: ContentFormat.Plate },
              ],
            }),
          })),
        },
        redactLockedNotes: vi.fn(async (docs: any[]) => docs),
      } as any,
      { getThisRecordIsLiked: vi.fn(async () => false) } as any,
      passthroughTranslation as any,
      {
        computeContentHash: (t: string) => summaryService.computeContentHash(t),
        batchGetSummaryEntriesByRefIds: vi.fn(async () =>
          new Map([
            ['stale', { summary: `Leaked ${SECRET}`, hash: 'outdated-pre-t02-hash' }],
            ['fresh', { summary: 'Fresh verified summary', hash: validHash }],
          ]),
        ),
      } as any,
    )
    const withSummaries = await noteWithSummary.getNotes(false, {
      size: 10,
      page: 1,
      select: '-text -content -contentFormat -images',
      withSummary: true,
    } as any)
    expect(capturedNegSelect).toBe('-images')
    expect((withSummaries.docs[0] as any).summary).not.toContain(SECRET)
    expect((withSummaries.docs[0] as any).summary).not.toContain('SECRET_BLOCK_SPOILER')
    expect((withSummaries.docs[1] as any).summary).toBe('Fresh verified summary')
    expect(withSummaries.docs[0]).not.toHaveProperty('contentFormat')
  })
})
