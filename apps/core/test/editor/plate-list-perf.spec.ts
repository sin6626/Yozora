import { createEnvelope, validateDocument } from '@suzuri/editor/schema'
import { describe, expect, it, vi } from 'vitest'

import { NoteController } from '~/modules/note/note.controller'
import { PageController } from '~/modules/page/page.controller'
import { PostController } from '~/modules/post/post.controller'
import { ContentFormat } from '~/shared/types/content-format.type'
import * as plateContentUtil from '~/utils/plate-content.util'
import { validateSuzuriEnvelope } from '~/utils/plate-validator.util'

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

describe('Core list Plate validation & sanitization performance regressions', () => {
  it('singleton validateSuzuriEnvelope matches @suzuri/editor validateDocument contract across valid/drifted/invalid inputs', () => {
    const valid = JSON.stringify(
      createEnvelope({
        children: [{ type: 'paragraph', children: [{ text: 'hello' }] }],
      } as any),
    )
    const drifted = (() => {
      const parsed = JSON.parse(valid)
      parsed.schema.fingerprint = 'fnv1a64:75d7419e75152a18'
      return JSON.stringify(parsed)
    })()
    const badNode = valid.replace('"paragraph"', '"banner"')
    const badId = valid.replace('"suzuri"', '"other"')
    const badVersion = valid.replace('"version":1', '"version":99')
    const bareDoc = JSON.stringify({
      children: [{ type: 'paragraph', children: [{ text: 'bare' }] }],
    })

    for (const input of [valid, drifted, badNode, badId, badVersion, bareDoc, '{corrupt']) {
      const ref = validateDocument(input, {
        requireEnvelope: true,
        fingerprintPolicy: 'restamp',
      })
      const fast = validateSuzuriEnvelope(input)
      expect(fast.ok).toBe(ref.ok)
      if (ref.ok && fast.ok) {
        expect(fast.fingerprintUpdated).toBe(ref.fingerprintUpdated)
        expect(fast.envelope.schema).toEqual(ref.envelope.schema)
      }
    }
  })

  it('avoids redundant Plate sanitization on translated posts and stripped addedFields across list controllers', async () => {
    const origContent = makePlateWithNote('Original body')
    const translatedContent = makePlateWithNote('Translated body')
    const untranslatedContent = makePlateWithNote('Untranslated body')

    const textSpy = vi.spyOn(plateContentUtil, 'sanitizePlatePublicText')
    const contentSpy = vi.spyOn(
      plateContentUtil,
      'stripAuthorNotesFromPlateContent',
    )
    try {
      const postController = new PostController(
        {
          model: {
            base: { Types: { ObjectId: (id: string) => id } },
            aggregate: vi.fn((stages: any[]) => stages),
            aggregatePaginate: vi.fn(async () => ({
              docs: [
                {
                  _id: 'p-tr',
                  title: '原文 1',
                  text: `Original body <authorNote content="${SECRET}" />`,
                  content: origContent,
                  contentFormat: ContentFormat.Plate,
                },
                {
                  _id: 'p-raw',
                  title: '原文 2',
                  text: `Untranslated body <authorNote content="${SECRET}" />`,
                  content: untranslatedContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            })),
          },
        } as any,
        { getThisRecordIsLiked: vi.fn(async () => false) } as any,
        {
          ...passthroughTranslation,
          translateArticleList: vi.fn(async () =>
            new Map([
              [
                'p-tr',
                {
                  isTranslated: true,
                  title: 'EN 1',
                  text: `Translated body <authorNote content="${SECRET}" />`,
                  summary: 'EN summary',
                  tags: [],
                  content: translatedContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            ]),
          ),
        } as any,
      )

      const res = await postController.getPaginate(
        { size: 10, page: 1, select: 'title text', truncate: 15 } as any,
        false,
        'en',
      )

      expect(res.docs[0].title).toBe('EN 1')
      expect(res.docs[0].text).toBe('Translated body')
      expect(res.docs[0].text).not.toContain(SECRET)
      expect(res.docs[0]).not.toHaveProperty('content')
      expect(res.docs[0]).not.toHaveProperty('contentFormat')
      expect(res.docs[1].text).toBe('Untranslated bo')
      expect(res.docs[1].text).not.toContain(SECRET)
      expect(res.docs[1]).not.toHaveProperty('content')

      // Only 2 text sanitizations (1 translated + 1 untranslated), not 3
      expect(textSpy).toHaveBeenCalledTimes(2)
      // content was only added internally by augmentSelectForGuestSanitization
      expect(contentSpy).not.toHaveBeenCalled()

      // NoteController and PageController also skip content rewriting when content is in addedFields
      const noteController = new NoteController(
        {
          model: {
            paginate: vi.fn(async () => ({
              docs: [
                {
                  _id: 'n1',
                  title: 'N1',
                  text: `Note body <authorNote content="${SECRET}" />`,
                  content: origContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            })),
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
      expect(noteRes.docs[0].text).toContain('Original body')
      expect(noteRes.docs[0].text).not.toContain(SECRET)
      expect(noteRes.docs[0]).not.toHaveProperty('content')
      expect(contentSpy).not.toHaveBeenCalled()

      const pageController = new PageController(
        {
          model: {
            paginate: vi.fn(async () => ({
              docs: [
                {
                  _id: 'pg1',
                  title: 'Pg1',
                  text: `Page body <authorNote content="${SECRET}" />`,
                  content: origContent,
                  contentFormat: ContentFormat.Plate,
                },
              ],
            })),
          },
        } as any,
        passthroughTranslation as any,
      )
      const pageRes = await pageController.getPagesSummary(
        { size: 10, page: 1, select: 'title text' } as any,
        false,
      )
      expect(pageRes.docs[0].text).toContain('Original body')
      expect(pageRes.docs[0].text).not.toContain(SECRET)
      expect(pageRes.docs[0]).not.toHaveProperty('content')
      expect(contentSpy).not.toHaveBeenCalled()
    } finally {
      textSpy.mockRestore()
      contentSpy.mockRestore()
    }
  })

  it('supports skipContent option and content-addressed memoization without stale cache on edits', () => {
    plateContentUtil.clearPlateSanitizationCacheForTest()

    const cleanEnv = createEnvelope({
      children: [{ type: 'paragraph', children: [{ text: 'Clean hello' }] }],
    } as any)
    cleanEnv.schema.fingerprint = 'fnv1a64:75d7419e75152a18'
    const driftedClean = JSON.stringify(cleanEnv)

    // skipContent: true sanitizes text (and fails closed on corrupt content) without rewriting content
    const skippedClean = plateContentUtil.sanitizePlateDocForGuest(
      {
        contentFormat: ContentFormat.Plate,
        content: driftedClean,
        text: 'Clean hello',
      },
      false,
      { skipContent: true },
    )
    expect(skippedClean.text).toBe('Clean hello')
    expect(skippedClean.content).toBe(driftedClean)

    const skippedCorrupt = plateContentUtil.sanitizePlateDocForGuest(
      {
        contentFormat: ContentFormat.Plate,
        content: '{"document":{"children":[{"type":"authorNote"',
        text: 'SHOULD_NOT_LEAK',
      },
      false,
      { skipContent: true },
    )
    expect(skippedCorrupt.text).toBe('')

    // Full sanitization after skipContent still restamps drifted fingerprint and hits warm cache on repeat
    const first = plateContentUtil.sanitizePlateDocForGuest(
      {
        contentFormat: ContentFormat.Plate,
        content: driftedClean,
        text: 'Clean hello',
      },
      false,
    )
    const second = plateContentUtil.sanitizePlateDocForGuest(
      {
        contentFormat: ContentFormat.Plate,
        content: driftedClean,
        text: 'Clean hello',
      },
      false,
    )
    expect(first.content).toBe(second.content)
    expect(JSON.parse(first.content!).schema.fingerprint).toBe(
      'fnv1a64:f7e81a1e29361e0f',
    )
    expect(first.text).toBe('Clean hello')

    // Mixed list: legacy 1773c30bd0e7acb8 (untinted linkCard + aiDialogue) coexists with f7e81a1e29361e0f (LinkCard v2)
    const legacyMixedEnv = createEnvelope({
      children: [
        {
          type: 'linkCard',
          url: 'https://example.test/old',
          title: 'Old Link',
          children: [{ text: '' }],
        },
        {
          type: 'aiDialogue',
          provider: 'openai',
          autoplay: true,
          messages: [{ id: 't1', role: 'user', content: 'Hi' }],
          children: [{ text: '' }],
        },
      ],
    }) as any
    legacyMixedEnv.schema.fingerprint = 'fnv1a64:1773c30bd0e7acb8'
    const v2MixedEnv = createEnvelope({
      children: [
        {
          type: 'linkCard',
          url: 'https://example.test/new',
          title: 'New Tinted Link',
          tint: 'celadon',
          surface: 'light',
          children: [{ text: '' }],
        },
      ],
    })
    const listLegacySkip = plateContentUtil.sanitizePlateDocForGuest(
      { contentFormat: 'plate', content: JSON.stringify(legacyMixedEnv), text: 'Old Link' },
      false,
      { skipContent: true },
    )
    expect(listLegacySkip.text).toBe('Old Link')
    const listLegacyFull = plateContentUtil.sanitizePlateDocForGuest(
      { contentFormat: 'plate', content: JSON.stringify(legacyMixedEnv), text: 'Old Link' },
      false,
    )
    expect(JSON.parse(listLegacyFull.content!).schema.fingerprint).toBe('fnv1a64:f7e81a1e29361e0f')
    const listV2Full = plateContentUtil.sanitizePlateDocForGuest(
      { contentFormat: 'plate', content: JSON.stringify(v2MixedEnv), text: 'New Tinted Link' },
      false,
    )
    expect(JSON.parse(listV2Full.content!).schema.fingerprint).toBe('fnv1a64:f7e81a1e29361e0f')
    expect(JSON.parse(listV2Full.content!).document.children[0]).toMatchObject({
      tint: 'celadon',
      surface: 'light',
    })

    // Editing content to add an authorNote immediately invalidates (content-addressed key)
    const edited = makePlateWithNote('Clean hello')
    const sanitizedEdited = plateContentUtil.sanitizePlateDocForGuest(
      {
        contentFormat: ContentFormat.Plate,
        content: edited,
        text: `Clean hello <authorNote content="${SECRET}" />`,
      },
      false,
    )
    expect(sanitizedEdited.content).not.toContain(SECRET)
    expect(sanitizedEdited.content).not.toContain('"authorNote"')
    expect(validateDocument(sanitizedEdited.content!, { requireEnvelope: true }).ok).toBe(true)
    expect(sanitizedEdited.text).toContain('Clean hello')
    expect(sanitizedEdited.text).not.toContain(SECRET)
  })
})
