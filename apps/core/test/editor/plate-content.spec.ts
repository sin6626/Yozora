import {
  createEnvelope,
  getSchemaIdentity,
  SUZURI_SAMPLE_DOCUMENT,
  validateDocument,
} from '@suzuri/editor/schema'
import { BadRequestException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'

import { zPrefer } from '~/common/zod'
import { PostSchema } from '~/modules/post/post.schema'
import { ContentProjectionService } from '~/processors/helper/helper.content-projection.service'
import { WriteBaseSchemaWithRefine } from '~/shared/schema/write-base.schema'
import { ContentFormat } from '~/shared/types/content-format.type'
import {
  applyContentPreference,
  computeContentHash,
  extractImagesFromContent,
  isRichContent,
} from '~/utils/content.util'
import {
  canonicalizePlateContentForHash,
  hasBlobUrl,
  projectPlateContent,
  sanitizePlateDocForGuest,
  sanitizePlatePublicText,
  stripAuthorNotesFromPlateContent,
  stripLegacyPlateTagsFromText,
} from '~/utils/plate-content.util'

const service = new ContentProjectionService()

const envelopeOf = (children: unknown[]) =>
  JSON.stringify(createEnvelope({ children } as any))
const paragraph = (...children: unknown[]) => ({ type: 'paragraph', children })
const withLink = (url: string) =>
  envelopeOf([
    paragraph(
      { text: 'see ' },
      { type: 'link', url, children: [{ text: 'docs' }] },
      { text: '' },
    ),
  ])
const drifted = (content: string) => {
  const envelope = JSON.parse(content)
  envelope.schema.fingerprint = 'fnv1a64:0000000000000000'
  return JSON.stringify(envelope)
}

const cover = 'https://img.example/cover.jpg'
const clip = 'https://blog.example/objects/file/clip.mp4'
const image = 'https://img.example/photo.webp'
const mediaDoc = envelopeOf([
  { type: 'image', url: image, alt: 'photo', children: [{ text: '' }] },
  {
    type: 'livePhoto',
    url: cover,
    videoUrl: clip,
    alt: 'live',
    children: [{ text: '' }],
  },
  paragraph({ text: 'tail' }),
])

describe('Plate content (Core side of @suzuri/editor)', () => {
  describe('schemas', () => {
    it('accepts plate as a content format and requires content for it', () => {
      expect(
        PostSchema.shape.contentFormat.parse(ContentFormat.Plate),
      ).toBe('plate')
      const missing = WriteBaseSchemaWithRefine.safeParse({
        title: 't',
        text: '',
        contentFormat: ContentFormat.Plate,
      })
      expect(missing.success).toBe(false)
      expect(missing.error?.issues[0].message).toBe(
        'content is required when contentFormat is plate',
      )
      expect(zPrefer.parse('plate')).toBe('plate')
    })
  })

  describe('populateText', () => {
    it('protects published Lexical bodies while letting drafts change format', () => {
      const existing = { contentFormat: ContentFormat.Lexical, content: '{"root":{}}' }
      for (const update of [
        { contentFormat: ContentFormat.Markdown, text: 'draft' },
        { contentFormat: ContentFormat.Plate, content: mediaDoc },
      ]) {
        expect(() => service.populateText(update, existing)).toThrow(/must be migrated/)
        expect(() => service.populateDraftText(update, existing)).not.toThrow()
      }
    })

    it('validates a Plate envelope and derives Markdown text', () => {
      const content = envelopeOf([
        { type: 'heading', level: 2, children: [{ text: '标题' }] },
        paragraph({ text: '运行 ' }, { text: 'pnpm dev', code: true }),
      ])
      const doc = { contentFormat: ContentFormat.Plate, content, text: '' }
      expect(service.populateText(doc)).toBe(true)
      expect(doc.text).toBe('## 标题\n\n运行 `pnpm dev`')
      expect(doc.content).toBe(content)
    })

    it('stores standard Markdown for sized images in the text used by feeds and search', () => {
      const content = envelopeOf([{ type: 'image', url: image, alt: 'photo', width: '60%',
        naturalWidth: 640, naturalHeight: 480, children: [{ text: '' }] }])
      const doc = { contentFormat: ContentFormat.Plate, content, text: '' }
      service.populateText(doc)
      expect(doc.text).toBe(`![photo](${image})`)
      expect(doc.content).toBe(content)
    })

    it('collapses fully-spoilered links to ■■■ in projected text without leaking hidden URLs', () => {
      const content = envelopeOf([
        paragraph(
          { text: '前 ' },
          {
            type: 'link',
            url: 'https://secret-only.example/hidden',
            children: [{ text: '秘密链接', spoiler: true }],
          },
          { text: ' 中 ' },
          { text: '紧邻剧透', spoiler: true },
          {
            type: 'link',
            url: 'https://secret-adjacent.example/hidden',
            children: [{ text: '相邻秘密链接', spoiler: true }],
          },
          { text: ' 后 ' },
          {
            type: 'link',
            url: 'https://public-partial.example/ok',
            children: [{ text: '公开 ' }, { text: '局部剧透', spoiler: true }],
          },
        ),
      ])
      const { text } = projectPlateContent(content)
      expect(text).toContain('■■■')
      expect(text).not.toContain('secret-only.example')
      expect(text).not.toContain('secret-adjacent.example')
      expect(text).not.toContain('秘密链接')
      expect(text).not.toContain('相邻秘密链接')
      expect(text).not.toContain('局部剧透')
      expect(text).not.toContain('■■■■■■')
      expect(text).toContain('[公开 ■■■](https://public-partial.example/ok)')
    })

    it('rejects temporary media on publish across all media nodes and retains it in editable drafts', () => {
      const gallery = envelopeOf([
        {
          type: 'gallery',
          layout: 'grid',
          columns: 2,
          items: [{ url: image, alt: 'g' }],
          children: [{ text: '' }],
        },
      ])
      const linkCard = envelopeOf([
        {
          type: 'linkCard',
          url: 'https://example.com',
          title: 'Ex',
          image,
          children: [{ text: '' }],
        },
      ])
      const video = envelopeOf([
        { type: 'video', url: clip, children: [{ text: '' }] },
      ])
      const audio = envelopeOf([
        {
          type: 'audio',
          url: 'https://blog.example/objects/file/a.mp3',
          children: [{ text: '' }],
        },
      ])

      for (const badContent of [
        mediaDoc.replace(image, 'data:image/png;base64,AA=='),
        mediaDoc.replace(cover, 'blob:https://blog.example/cover'),
        mediaDoc.replace(clip, 'data:video/mp4;base64,AA=='),
        mediaDoc.replace(clip, 'blob:https://blog.example/clip'),
        gallery.replace(image, 'data:image/png;base64,AA=='),
        gallery.replace(image, 'blob:https://blog.example/g1'),
        linkCard.replace(image, 'data:image/png;base64,AA=='),
        linkCard.replace(image, 'blob:https://blog.example/lc'),
        video.replace(clip, 'blob:https://blog.example/v'),
        video.replace(clip, 'data:video/mp4;base64,AA=='),
        audio.replace('https://blog.example/objects/file/a.mp3', 'blob:https://blog.example/a'),
        audio.replace('https://blog.example/objects/file/a.mp3', 'data:audio/mpeg;base64,AA=='),
      ]) {
        const doc = { contentFormat: ContentFormat.Plate, content: badContent }
        expect(() => service.populateText(doc)).toThrow(BadRequestException)
        expect(service.populateDraftText(doc)).toBe(true)
      }
      expect(() =>
        service.populateText({
          contentFormat: ContentFormat.Plate,
          content: withLink('blob:https://blog.example/link'),
        }),
      ).toThrow(BadRequestException)
      expect(
        projectPlateContent(mediaDoc.replace(clip, '/objects/file/clip.mp4'))
          .text,
      ).toContain('/objects/file/')
    })

    it('projects the full sample cleanly without leaking authorNote, spoiler, or raw MDX tags', () => {
      const original = JSON.stringify(createEnvelope(SUZURI_SAMPLE_DOCUMENT))
      const doc = {
        contentFormat: ContentFormat.Plate,
        content: original,
        text: '',
      }
      service.populateText(doc)
      expect(doc.content).toBe(original)
      expect(doc.text).toContain('[Live Photo](')
      expect(doc.text).toContain('```')
      expect(doc.text).toContain('■■■')
      expect(doc.text).toContain('#design-system')
      expect(doc.text).toContain('2026-11-29')
      expect(doc.text).not.toContain('Verify dark-mode contrast before publishing')
      expect(doc.text).not.toContain('pure-CSS spoiler note')
      for (const tag of [
        '<authorNote',
        '<spoiler',
        '<callout',
        '<columnGroup',
        '<column',
        '<details',
        '<summary',
        '<span style=',
        '<ruby',
        '<tag',
        '<date',
        '<toc',
        '<video',
        '<audio',
        '<mediaEmbed',
      ]) {
        expect(doc.text).not.toContain(tag)
      }
    })

    it('preserves literal tags inside code blocks while stripping authorNote and masking spoilers in prose, inline code, and code blocks', () => {
      const content = envelopeOf([
        paragraph(
          { text: 'Intro ' },
          { type: 'authorNote', content: 'PRIVATE_TODO_XYZ', children: [{ text: '' }] },
          { text: 'answer: ' },
          { text: 'Darth ', spoiler: true },
          { text: 'Vader', spoiler: true },
          { text: ' token: ' },
          { text: 'SECRET_INLINE_CODE', spoiler: true, code: true },
          { text: ' end' },
        ),
        {
          type: 'codeBlock',
          language: 'html',
          children: [
            { text: '<authorNote content="literal" /> <spoiler>ok</spoiler>' },
          ],
        },
        {
          type: 'codeBlock',
          language: 'ts',
          children: [{ text: 'SECRET_CODEBLOCK_SPOILER', spoiler: true }],
        },
      ])
      const projected = projectPlateContent(content)
      expect(projected.text).toContain('Intro answer: ■■■ token: ■■■ end')
      expect(projected.text).not.toContain('PRIVATE_TODO_XYZ')
      expect(projected.text).not.toContain('Darth')
      expect(projected.text).not.toContain('Vader')
      expect(projected.text).not.toContain('SECRET_INLINE_CODE')
      expect(projected.text).not.toContain('SECRET_CODEBLOCK_SPOILER')
      expect(projected.text).toContain('```ts\n■■■\n```')
      expect(projected.text).toContain(
        '<authorNote content="literal" /> <spoiler>ok</spoiler>',
      )
      expect(projected.content).toContain('PRIVATE_TODO_XYZ')
    })

    it('restamps legacy fingerprints (0.1.0, pre-aiDialogue, pre-LinkCard-v2) to current fingerprint', () => {
      const current = envelopeOf([paragraph({ text: 'upgraded' })])
      for (const oldFingerprint of [
        'fnv1a64:d20854bfc9b6f1ca',
        'fnv1a64:75d7419e75152a18',
        'fnv1a64:1773c30bd0e7acb8',
      ]) {
        const legacy = JSON.parse(current)
        legacy.schema.fingerprint = oldFingerprint
        const projected = projectPlateContent(JSON.stringify(legacy))
        expect(JSON.parse(projected.content).schema.fingerprint).toBe(
          getSchemaIdentity().fingerprint,
        )
        expect(JSON.parse(projected.content).schema.fingerprint).toBe(
          'fnv1a64:f7e81a1e29361e0f',
        )
        expect(projected.text).toBe('upgraded')
      }
    })

    it('coexists and losslessly restamps 1773c30bd0e7acb8 (untinted linkCard + aiDialogue) alongside f7e81a1e29361e0f (LinkCard v2)', () => {
      const legacyDoc = JSON.parse(
        envelopeOf([
          {
            type: 'linkCard',
            url: 'https://example.com/legacy',
            title: 'Legacy Untinted Card',
            description: 'Stored before LinkCard v2',
            image: 'https://img.example/legacy.png',
            children: [{ text: '' }],
          },
          {
            type: 'aiDialogue',
            provider: 'anthropic',
            model: 'Claude Opus',
            autoplay: true,
            messages: [
              { id: 'm1', role: 'user', content: 'Hello legacy' },
              { id: 'm2', role: 'assistant', content: 'Still valid' },
            ],
            children: [{ text: '' }],
          },
        ]),
      )
      legacyDoc.schema.fingerprint = 'fnv1a64:1773c30bd0e7acb8'

      const v2DocJson = envelopeOf([
        {
          type: 'linkCard',
          url: 'https://example.com/v2',
          title: 'LinkCard v2 Dyed Paper',
          description: 'Cover-extracted tint + locked surface',
          image: 'https://img.example/v2.png',
          tint: 'auto',
          tintColor: '#2B5F9E',
          surface: 'dark',
          children: [{ text: '' }],
        },
      ])

      // Write path (projectPlateContent + populateText) upgrades legacy fingerprint losslessly
      const legacyProjected = projectPlateContent(JSON.stringify(legacyDoc))
      const parsedLegacy = JSON.parse(legacyProjected.content)
      expect(parsedLegacy.schema.fingerprint).toBe('fnv1a64:f7e81a1e29361e0f')
      expect(parsedLegacy.document.children[0]).toMatchObject({
        type: 'linkCard',
        url: 'https://example.com/legacy',
        title: 'Legacy Untinted Card',
      })
      expect(parsedLegacy.document.children[1]).toMatchObject({
        type: 'aiDialogue',
        provider: 'anthropic',
      })

      // New v2 document preserves tint / tintColor / surface untouched
      const v2Projected = projectPlateContent(v2DocJson)
      const parsedV2 = JSON.parse(v2Projected.content)
      expect(parsedV2.schema.fingerprint).toBe('fnv1a64:f7e81a1e29361e0f')
      expect(parsedV2.document.children[0]).toMatchObject({
        type: 'linkCard',
        tint: 'auto',
        tintColor: '#2B5F9E',
        surface: 'dark',
      })

      // Guest read path sanitizes & restamps legacy and passes v2 intact
      const guestLegacy = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: JSON.stringify(legacyDoc),
          text: legacyProjected.text,
        },
        false,
      )
      expect(JSON.parse(guestLegacy.content!).schema.fingerprint).toBe(
        'fnv1a64:f7e81a1e29361e0f',
      )
      expect(guestLegacy.text).toContain('Legacy Untinted Card')

      const guestV2 = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: v2DocJson,
          text: v2Projected.text,
        },
        false,
      )
      expect(JSON.parse(guestV2.content!).document.children[0]).toMatchObject({
        tint: 'auto',
        tintColor: '#2B5F9E',
        surface: 'dark',
      })
    })

    it('rejects unknown nodes, unsafe links, bare documents and broken JSON with 400', () => {
      const banner = envelopeOf([paragraph({ text: 'x' })]).replace(
        '"paragraph"',
        '"banner"',
      )
      const bare = JSON.stringify({ children: [paragraph({ text: 'x' })] })
      for (const content of [
        banner,
        withLink('javascript:alert(1)'),
        bare,
        '{not json',
      ]) {
        const doc = { contentFormat: ContentFormat.Plate, content, text: '' }
        expect(() => service.populateText(doc)).toThrow(BadRequestException)
        expect(() => service.populateText(doc)).toThrow(/Invalid Plate content/)
      }
    })

    it('restamps an envelope whose fingerprint drifted after a Suzuri upgrade', () => {
      const current = envelopeOf([paragraph({ text: 'hello' })])
      const doc = {
        contentFormat: ContentFormat.Plate,
        content: drifted(current),
        text: '',
      }
      service.populateText(doc)
      expect(JSON.parse(doc.content).schema).toEqual(
        JSON.parse(current).schema,
      )
      expect(doc.text).toBe('hello')
    })

    it('rejects a schema id or version it does not know, even when restamping', () => {
      const envelope = JSON.parse(envelopeOf([paragraph({ text: 'x' })]))
      for (const schema of [
        { ...envelope.schema, id: 'yozora' },
        { ...envelope.schema, version: 99 },
      ]) {
        const doc = {
          contentFormat: ContentFormat.Plate,
          content: JSON.stringify({ ...envelope, schema }),
          text: '',
        }
        expect(() => service.populateText(doc)).toThrow(/Invalid Plate content/)
      }
    })

    it('keeps the stored content when an update only touches other fields', () => {
      const existing = {
        contentFormat: ContentFormat.Plate,
        content: envelopeOf([paragraph({ text: 'kept' })]),
        text: 'kept',
      }
      const patch: { title: string; text?: string } = { title: 'new' }
      expect(service.populateText(patch as any, existing)).toBe(false)
      expect(patch.text).toBeUndefined()
    })

    it('requires content when switching a Markdown document to Plate', () => {
      const existing = { contentFormat: ContentFormat.Markdown, text: 'md' }
      expect(() =>
        service.populateText({ contentFormat: ContentFormat.Plate }, existing),
      ).toThrow('content is required when contentFormat is plate')
    })

    it('leaves Markdown unchanged, rejects Lexical writes with 400, allows title-only legacy updates, and allows Lexical drafts to migrate to Plate', () => {
      const markdown = { contentFormat: ContentFormat.Markdown, text: '# hi' }
      expect(service.populateText(markdown)).toBe(false)

      const lexicalContent = JSON.stringify({
        root: {
          type: 'root',
          version: 1,
          children: [
            {
              type: 'paragraph',
              version: 1,
              children: [{ type: 'text', version: 1, text: 'lexical' }],
            },
          ],
        },
      })
      const lexical = {
        contentFormat: ContentFormat.Lexical,
        text: '',
        content: lexicalContent,
      }
      expect(() => service.populateText(lexical)).toThrow(BadRequestException)
      expect(() => service.populateDraftText(lexical)).toThrow(
        BadRequestException,
      )

      const titleOnly = { title: 'Renamed' }
      expect(service.populateText(titleOnly as any, lexical)).toBe(false)

      const upgradeDraft = {
        contentFormat: ContentFormat.Plate,
        content: mediaDoc,
        text: '',
      }
      expect(service.populateDraftText(upgradeDraft, lexical)).toBe(true)
      expect(upgradeDraft.contentFormat).toBe(ContentFormat.Plate)
    })
  })

  describe('populateDraftText', () => {
    it('keeps a well-formed draft envelope with a placeholder link and its last good text', () => {
      const existing = {
        contentFormat: ContentFormat.Plate,
        content: envelopeOf([paragraph({ text: 'see' })]),
        text: 'see',
      }
      const doc = { content: withLink('https://') }
      expect(service.populateDraftText(doc as any, existing)).toBe(true)
      expect(doc.content).toBe(withLink('https://'))
      expect((doc as any).text).toBe('see')
    })

    it('still rejects draft content that is not an envelope at all', () => {
      const doc = { contentFormat: ContentFormat.Plate, content: '{"a":1}' }
      expect(() => service.populateDraftText(doc as any)).toThrow(
        BadRequestException,
      )
    })

    it('normalizes empty content for a new plate draft to a valid empty envelope with empty text', () => {
      for (const emptyContent of ['', undefined, null as any]) {
        const doc: {
          title: string
          contentFormat: ContentFormat
          content?: string
          text?: string
        } = {
          title: '随便写写',
          contentFormat: ContentFormat.Plate,
          content: emptyContent,
          text: '',
        }
        expect(service.populateDraftText(doc)).toBe(true)
        expect(typeof doc.content).toBe('string')
        expect(
          validateDocument(doc.content, { requireEnvelope: true }).ok,
        ).toBe(true)
        expect(doc.text).toBe('')
      }
    })

    it('normalizes empty content when switching an existing markdown draft to plate (even if stale content exists)', () => {
      for (const existing of [
        { contentFormat: ContentFormat.Markdown, text: 'md' },
        {
          contentFormat: ContentFormat.Markdown,
          text: 'md',
          content: 'stale-non-plate-residue',
        },
      ]) {
        for (const emptyContent of ['', undefined, null as any]) {
          const doc: {
            contentFormat: ContentFormat
            content?: string
            text?: string
          } = {
            contentFormat: ContentFormat.Plate,
            content: emptyContent,
          }
          expect(service.populateDraftText(doc, existing)).toBe(true)
          expect(
            validateDocument(doc.content, { requireEnvelope: true }).ok,
          ).toBe(true)
          expect(doc.text).toBe('')
        }
      }
    })

    it('preserves existing content when updating only title on an existing plate draft', () => {
      const storedContent = envelopeOf([paragraph({ text: 'kept body' })])
      const existing = {
        contentFormat: ContentFormat.Plate,
        content: storedContent,
        text: 'kept body',
      }
      const patch: { title: string; content?: string; text?: string } = {
        title: 'Renamed draft',
      }
      expect(service.populateDraftText(patch as any, existing)).toBe(false)
      expect(patch.content).toBeUndefined()
      expect(patch.text).toBeUndefined()
    })

    it('still rejects explicit empty string or null content on an existing plate draft so clients cannot wipe body', () => {
      const existing = {
        contentFormat: ContentFormat.Plate,
        content: envelopeOf([paragraph({ text: 'must keep' })]),
        text: 'must keep',
      }
      for (const badContent of ['', null as any]) {
        const doc = {
          contentFormat: ContentFormat.Plate,
          content: badContent,
        }
        expect(() => service.populateDraftText(doc as any, existing)).toThrow(
          'content is required when contentFormat is plate',
        )
      }
    })

    it('projects an empty plate envelope to empty string without zero-width space residue', () => {
      const emptyEnvelope = envelopeOf([paragraph({ text: '' })])
      const projected = projectPlateContent(emptyEnvelope)
      expect(projected.text).toBe('')
    })

    it('still rejects empty plate content on publish/update via populateText', () => {
      for (const emptyContent of ['', undefined]) {
        expect(() =>
          service.populateText({
            contentFormat: ContentFormat.Plate,
            content: emptyContent,
            text: '',
          }),
        ).toThrow('content is required when contentFormat is plate')
      }
    })
  })

  describe('media references', () => {
    it('collects images plus the live photo cover and clip', () => {
      expect(
        extractImagesFromContent({
          contentFormat: ContentFormat.Plate,
          content: mediaDoc,
          text: '![ignored](https://img.example/markdown-only.png)',
        }),
      ).toEqual([image, cover, clip])
    })

    it('returns nothing for empty or malformed content', () => {
      for (const content of [undefined, '', '{oops']) {
        expect(
          extractImagesFromContent({
            contentFormat: ContentFormat.Plate,
            content,
            text: '',
          }),
        ).toEqual([])
      }
    })
  })

  describe('content helpers', () => {
    it('treats Plate as rich content', () => {
      expect(isRichContent({ contentFormat: ContentFormat.Plate })).toBe(true)
      expect(isRichContent({ contentFormat: ContentFormat.Lexical })).toBe(true)
      expect(isRichContent({ contentFormat: ContentFormat.Markdown })).toBe(
        false,
      )
    })

    it('hashes the document, not the fingerprint', () => {
      const content = envelopeOf([paragraph({ text: 'same' })])
      const base = {
        title: 't',
        text: 'ignored',
        contentFormat: ContentFormat.Plate,
      }
      expect(
        computeContentHash({ ...base, content }, 'zh'),
      ).toBe(computeContentHash({ ...base, content: drifted(content) }, 'zh'))
      expect(computeContentHash({ ...base, content }, 'zh')).not.toBe(
        computeContentHash(
          { ...base, content: envelopeOf([paragraph({ text: 'other' })]) },
          'zh',
        ),
      )
      expect(canonicalizePlateContentForHash('{oops')).toBe('{oops')
    })

    it('drops the Markdown text only when the client prefers the stored rich format', () => {
      const doc = {
        contentFormat: ContentFormat.Plate,
        content: '{}',
        text: 'md',
      }
      expect(applyContentPreference(doc, 'plate')).not.toHaveProperty('text')
      expect(applyContentPreference(doc, 'lexical')).toHaveProperty('text')
      const lexical = { ...doc, contentFormat: ContentFormat.Lexical }
      expect(applyContentPreference(lexical, 'lexical')).not.toHaveProperty(
        'text',
      )
    })

    it('projectPlateContent returns the stored string untouched when nothing drifted', () => {
      const content = envelopeOf([paragraph({ text: 'x' })])
      expect(projectPlateContent(content).content).toBe(content)
    })

    it('strips authorNote from guest Plate content across nested blocks without mutating source', () => {
      const content = envelopeOf([
        paragraph(
          { text: 'Public ' },
          { type: 'authorNote', content: 'TOP_SECRET', children: [{ text: '' }] },
        ),
        paragraph({
          type: 'authorNote',
          content: 'ONLY_NOTE_IN_PARA',
          children: [{ text: '' }],
        }),
        {
          type: 'callout',
          variant: 'tip',
          icon: '💡',
          children: [
            paragraph(
              { text: 'Inside callout' },
              { type: 'authorNote', content: 'NESTED_SECRET', children: [{ text: '' }] },
            ),
          ],
        },
      ])

      const stripped = stripAuthorNotesFromPlateContent(content, ContentFormat.Plate)!
      expect(stripped).not.toContain('TOP_SECRET')
      expect(stripped).not.toContain('ONLY_NOTE_IN_PARA')
      expect(stripped).not.toContain('NESTED_SECRET')
      expect(stripped).not.toContain('"authorNote"')
      expect(stripped).toContain('Public ')
      expect(stripped).toContain('Inside callout')
      expect(validateDocument(stripped, { requireEnvelope: true }).ok).toBe(true)

      // Unicode-escaped authorNote and missing contentFormat (?select=content) still stripped
      const escaped = content.replaceAll('"authorNote"', '"\\u0061uthorNote"')
      const guestSelectOnly = sanitizePlateDocForGuest({ content: escaped }, false)
      expect(guestSelectOnly.content).not.toContain('TOP_SECRET')

      // Authenticated read preserves authorNote
      const authDoc = { contentFormat: ContentFormat.Plate, content }
      expect(sanitizePlateDocForGuest(authDoc, true).content).toContain('TOP_SECRET')

      // Mongoose-like doc with toObject() is not mutated and serializes cleanly
      const mongooseLike = {
        id: 'p1',
        contentFormat: ContentFormat.Plate,
        content,
        $__: { internal: true },
        toObject() {
          return { id: this.id, contentFormat: this.contentFormat, content: this.content }
        },
      }
      const sanitized = sanitizePlateDocForGuest(mongooseLike, false)
      expect(sanitized.content).not.toContain('TOP_SECRET')
      expect(sanitized).not.toHaveProperty('$__')
      expect(mongooseLike.content).toContain('TOP_SECRET')
    })

    it('fails closed on corrupt/unparseable Plate JSON for guests, preserves genuine Lexical, and sanitizes legacy pre-T02 doc.text', () => {
      const corrupt = '{"document":{"children":[{"type":"authorNote","content":"CORRUPT_SECRET"'
      const missingSchema = JSON.stringify({
        document: {
          children: [
            paragraph({
              type: 'authorNote',
              content: 'NO_SCHEMA_SECRET',
              children: [{ text: '' }],
            }),
          ],
        },
      })
      const invalidSuzuri = envelopeOf([paragraph({ text: 'ok' })]).replace(
        '"paragraph"',
        '"banner"',
      )
      const genuineLexical = JSON.stringify({
        root: { type: 'root', children: [] },
      })
      const decoyLexical = JSON.stringify({
        root: { type: 'root', children: [] },
        document: { children: [] },
      })

      expect(stripAuthorNotesFromPlateContent(corrupt, ContentFormat.Plate)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(corrupt, undefined)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(missingSchema, undefined)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(invalidSuzuri, ContentFormat.Plate)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(invalidSuzuri, undefined)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent('{"notAnEnvelope":true}', ContentFormat.Plate)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(decoyLexical, undefined)).toBeUndefined()
      expect(stripAuthorNotesFromPlateContent(genuineLexical, undefined)).toBe(genuineLexical)

      const guestCorrupt = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: corrupt,
          text: '```ts\nTAGLESS_CORRUPT_SECRET\n```',
        },
        false,
      )
      expect(guestCorrupt.content).toBeUndefined()
      expect(guestCorrupt.text).toBe('')
      const authCorrupt = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: corrupt,
          text: '```ts\nTAGLESS_CORRUPT_SECRET\n```',
        },
        true,
      )
      expect(authCorrupt.content).toBe(corrupt)
      expect(authCorrupt.text).toContain('TAGLESS_CORRUPT_SECRET')

      // Old fingerprint without authorNote still returns restamped current fingerprint
      const oldNoNote = JSON.parse(envelopeOf([paragraph({ text: 'clean' })]))
      oldNoNote.schema.fingerprint = 'fnv1a64:1773c30bd0e7acb8'
      const restampedGuest = stripAuthorNotesFromPlateContent(
        JSON.stringify(oldNoNote),
        ContentFormat.Plate,
      )
      expect(JSON.parse(restampedGuest!).schema.fingerprint).toBe(
        'fnv1a64:f7e81a1e29361e0f',
      )

      // Tagless legacy codeblock spoiler in doc.text is masked by re-projecting from content
      const codeSpoilerContent = envelopeOf([
        {
          type: 'codeBlock',
          language: 'ts',
          children: [{ text: 'TAGLESS_CODE_SPOILER', spoiler: true }],
        },
      ])
      const taglessLegacyText = '```ts\nTAGLESS_CODE_SPOILER\n```'
      const reprojected = sanitizePlatePublicText(
        taglessLegacyText,
        codeSpoilerContent,
        ContentFormat.Plate,
      )
      expect(reprojected).not.toContain('TAGLESS_CODE_SPOILER')
      expect(reprojected).toContain('```ts\n■■■\n```')

      // Missing/empty/whitespace content on Plate fails closed for guests (never leaks legacy text)
      const emptyPlateGuest = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: '   ',
          text: '```ts\nTAGLESS_EMPTY_SECRET\n```',
        },
        false,
      )
      expect(emptyPlateGuest.content).toBeUndefined()
      expect(emptyPlateGuest.text).toBe('')
      expect(
        sanitizePlatePublicText('```ts\nTAGLESS_EMPTY_SECRET\n```', undefined, ContentFormat.Plate),
      ).toBe('')
      expect(
        sanitizePlateDocForGuest(
          { contentFormat: ContentFormat.Plate, content: '', text: 'admin-kept' },
          true,
        ).text,
      ).toBe('admin-kept')

      // Fallback tag stripper (unknown format): inline backticks do NOT exempt spoilers, matched fenced blocks DO
      const legacyText =
        'Before <authorNote content="LEGACY_NOTE" /> mid <spoiler>`INLINE_ANS`</spoiler> `<spoiler>BACKTICK_BYPASS</spoiler>`\n```html\n<authorNote content="keep-code" />\n```'
      const cleanedNoContent = stripLegacyPlateTagsFromText(legacyText)
      expect(cleanedNoContent).not.toContain('LEGACY_NOTE')
      expect(cleanedNoContent).not.toContain('INLINE_ANS')
      expect(cleanedNoContent).not.toContain('BACKTICK_BYPASS')
      expect(cleanedNoContent).toContain('■■■')
      expect(cleanedNoContent).toContain('<authorNote content="keep-code" />')
      expect(sanitizePlatePublicText(legacyText, undefined, undefined)).toBe(
        cleanedNoContent,
      )
    })

    it('guards aiDialogue avatar URLs, collects media refs, projects clean text, and survives guest sanitization', () => {
      const userAvatar = 'https://img.example/avatars/owner.webp'
      const assistantAvatar = 'https://img.example/avatars/assistant.webp'
      const turnAvatar = 'https://img.example/avatars/turn-claude.webp'
      const nestedAvatar = 'https://img.example/avatars/nested.webp'

      // 1) hasBlobUrl must catch avatar / userAvatar / assistantAvatar keys (previously missed by regex)
      for (const key of ['avatar', 'userAvatar', 'assistantAvatar']) {
        expect(hasBlobUrl({ [key]: 'blob:https://admin.example/tmp-avatar' })).toBe(true)
        expect(hasBlobUrl({ [key]: 'https://img.example/ok.webp' })).toBe(false)
      }

      const dialogueNode = {
        type: 'aiDialogue',
        provider: 'anthropic',
        model: 'Claude Opus',
        speakerId: 'site-helper',
        userLabel: '站长',
        userAvatar,
        assistantName: '小助手',
        assistantAvatar,
        autoplay: true,
        messages: [
          { id: 'turn-1', role: 'user', content: '解释一下 `FNV-1a` 哈希。' },
          {
            id: 'turn-2',
            role: 'assistant',
            provider: 'anthropic',
            name: '小助手',
            avatar: turnAvatar,
            thinking: '先说明非加密哈希定位，再给复杂度。',
            thinkingDuration: '2s',
            content: 'FNV-1a 是**轻量非加密哈希**，适合指纹校验。',
          },
        ],
        children: [{ text: '' }],
      }

      // 2) Publish rejects blob: (via hasBlobUrl) and data: (via collectMedia) on all 3 avatar fields, while drafts keep them
      const blobUserDoc = envelopeOf([{ ...dialogueNode, userAvatar: 'blob:https://admin.example/u' }])
      const blobAssistantDoc = envelopeOf([{ ...dialogueNode, assistantAvatar: 'blob:https://admin.example/a' }])
      const blobTurnDoc = envelopeOf([
        {
          ...dialogueNode,
          messages: [
            dialogueNode.messages[0],
            { ...dialogueNode.messages[1], avatar: 'blob:https://admin.example/t' },
          ],
        },
      ])
      for (const badBlob of [blobUserDoc, blobAssistantDoc, blobTurnDoc]) {
        expect(() => projectPlateContent(badBlob)).toThrow(/blob URLs cannot be published/)
        expect(service.populateDraftText({ contentFormat: ContentFormat.Plate, content: badBlob })).toBe(true)
      }

      const dataPng = 'data:image/png;base64,iVBORw0KGgo='
      for (const badData of [
        envelopeOf([{ ...dialogueNode, userAvatar: dataPng }]),
        envelopeOf([{ ...dialogueNode, assistantAvatar: dataPng }]),
        envelopeOf([
          {
            ...dialogueNode,
            messages: [dialogueNode.messages[0], { ...dialogueNode.messages[1], avatar: dataPng }],
          },
        ]),
      ]) {
        expect(() => projectPlateContent(badData)).toThrow(/media needs a persistent URL/)
        expect(service.populateDraftText({ contentFormat: ContentFormat.Plate, content: badData })).toBe(true)
      }

      // 3) Valid aiDialogue + sibling authorNote & spoiler: clean Markdown text projection, media extraction (incl. nested), guest sanitization
      const fullContent = envelopeOf([
        paragraph(
          { text: '导语 ' },
          { type: 'authorNote', content: 'AI_DLG_PRIVATE_NOTE', children: [{ text: '' }] },
          { text: '隐藏彩蛋', spoiler: true },
        ),
        dialogueNode,
        {
          type: 'callout',
          variant: 'note',
          icon: '💡',
          children: [
            {
              ...dialogueNode,
              userAvatar: userAvatar, // duplicate URL should be deduplicated
              assistantAvatar: nestedAvatar,
              messages: [{ id: 'turn-1', role: 'user', content: '嵌套提问' }],
            },
          ],
        },
      ])

      const projected = projectPlateContent(fullContent)
      expect(projected.text).toContain('站长')
      expect(projected.text).toContain('小助手')
      expect(projected.text).toContain('Thought for 2s')
      expect(projected.text).toContain('先说明非加密哈希定位')
      expect(projected.text).toContain('轻量非加密哈希')
      expect(projected.text).toContain('■■■')
      expect(projected.text).not.toContain('AI_DLG_PRIVATE_NOTE')
      expect(projected.text).not.toContain('隐藏彩蛋')

      expect(
        extractImagesFromContent({
          contentFormat: ContentFormat.Plate,
          content: fullContent,
          text: projected.text,
        }),
      ).toEqual([userAvatar, assistantAvatar, turnAvatar, nestedAvatar])

      const guestDoc = sanitizePlateDocForGuest(
        {
          contentFormat: ContentFormat.Plate,
          content: fullContent,
          text: projected.text,
        },
        false,
      )
      expect(guestDoc.content).not.toContain('AI_DLG_PRIVATE_NOTE')
      expect(guestDoc.content).toContain('"aiDialogue"')
      expect(guestDoc.content).toContain('"speakerId":"site-helper"')
      expect(guestDoc.content).toContain(turnAvatar)
      expect(validateDocument(guestDoc.content!, { requireEnvelope: true }).ok).toBe(true)
      expect(guestDoc.text).toContain('轻量非加密哈希')
      expect(guestDoc.text).not.toContain('AI_DLG_PRIVATE_NOTE')
      expect(guestDoc.text).not.toContain('隐藏彩蛋')
    })
  })
})
