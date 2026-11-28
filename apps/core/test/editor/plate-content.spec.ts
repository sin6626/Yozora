import {
  createEnvelope,
  extractHeadings,
  SUZURI_SAMPLE_DOCUMENT,
} from '@suzuri/editor/schema'
import { BadRequestException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'

import { zPrefer } from '~/common/zod'
import { PostSchema } from '~/modules/post/post.schema'
import { LexicalService } from '~/processors/helper/helper.lexical.service'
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
  projectPlateContent,
} from '~/utils/plate-content.util'

const service = new LexicalService()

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

    it('rejects temporary media on publish and retains it in editable drafts', () => {
      for (const [url, temporary] of [
        [image, 'data:image/png;base64,AA=='],
        [cover, 'blob:https://blog.example/cover'],
        [clip, 'data:video/mp4;base64,AA=='],
      ]) {
        const doc = { contentFormat: ContentFormat.Plate, content: mediaDoc.replace(url, temporary) }
        expect(() => service.populateText(doc)).toThrow(BadRequestException)
        expect(service.populateDraftText(doc)).toBe(true)
      }
      expect(() => service.populateText({ contentFormat: ContentFormat.Plate,
        content: withLink('blob:https://blog.example/link') })).toThrow(BadRequestException)
      expect(projectPlateContent(mediaDoc.replace(clip, '/objects/file/clip.mp4')).text).toContain('/objects/file/')
    })

    it('projects the full sample, including the live photo', () => {
      const doc = {
        contentFormat: ContentFormat.Plate,
        content: JSON.stringify(createEnvelope(SUZURI_SAMPLE_DOCUMENT)),
        text: '',
      }
      service.populateText(doc)
      expect(doc.text).toContain('[Live Photo](')
      expect(doc.text).toContain('```')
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

    it('leaves Markdown and Lexical behaviour unchanged', () => {
      const markdown = { contentFormat: ContentFormat.Markdown, text: '# hi' }
      expect(service.populateText(markdown)).toBe(false)
      const lexical = {
        contentFormat: ContentFormat.Lexical,
        text: '',
        content: JSON.stringify({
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
        }),
      }
      expect(service.populateText(lexical)).toBe(true)
      expect(lexical.text).toBe('lexical')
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
  })

  describe('Phase B nodes (styles, rich callouts, details, tabs, linkCard, footnotes)', () => {
    const cardImage = 'https://img.example/card-thumb.webp'
    const calloutImage = 'https://img.example/in-callout.webp'
    const detailsImage = 'https://img.example/in-details.webp'
    const tabImage = 'https://img.example/in-tab.webp'
    const phaseBDoc = envelopeOf([
      {
        type: 'heading',
        level: 2,
        textAlign: 'center',
        children: [{ text: 'Phase B 总览' }],
      },
      {
        type: 'paragraph',
        textAlign: 'right',
        children: [
          { text: '彩色', color: '#e0a6e8' },
          { text: '背景', backgroundColor: 'rgba(155, 79, 150, 0.18)' },
          { text: '2', script: 'sub' },
          { text: '2', script: 'sup' },
          { text: '⌘K', kbd: true },
          { type: 'footnoteReference', ref: '1', children: [{ text: '' }] },
        ],
      },
      {
        type: 'callout',
        variant: 'tip',
        icon: '💡',
        children: [
          paragraph({ text: '提示第一段' }),
          {
            type: 'paragraph',
            listType: 'bulleted',
            listId: 'callout-list',
            indent: 1,
            children: [{ text: '提示列表项' }],
          },
          { type: 'codeBlock', language: 'ts', children: [{ text: 'const ok = true' }] },
          { type: 'image', url: calloutImage, alt: 'callout-img', children: [{ text: '' }] },
        ],
      },
      {
        type: 'details',
        children: [
          { type: 'summary', children: [{ text: '展开更多' }] },
          { type: 'heading', level: 3, children: [{ text: '折叠内标题' }] },
          { type: 'image', url: detailsImage, alt: 'details-img', children: [{ text: '' }] },
        ],
      },
      {
        type: 'tabs',
        defaultTab: 'ts',
        children: [
          {
            type: 'tabItem',
            id: 'ts',
            label: 'TypeScript',
            children: [
              { type: 'codeBlock', language: 'ts', children: [{ text: 'export const x = 1' }] },
            ],
          },
          {
            type: 'tabItem',
            id: 'img',
            label: 'Preview',
            children: [
              { type: 'image', url: tabImage, alt: 'tab-img', children: [{ text: '' }] },
            ],
          },
        ],
      },
      {
        type: 'linkCard',
        url: 'https://platejs.org',
        title: 'Plate Editor',
        description: 'Rich text framework',
        image: cardImage,
        favicon: 'https://platejs.org/favicon.ico',
        siteName: 'platejs.org',
        children: [{ text: '' }],
      },
      {
        type: 'footnoteDefinition',
        ref: '1',
        children: [paragraph({ text: '脚注说明内容' })],
      },
    ])

    it('validates, restamps, projects to Markdown, and extracts headings across Phase B nodes', () => {
      const projected = projectPlateContent(drifted(phaseBDoc))
      expect(JSON.parse(projected.content).schema).toEqual(
        JSON.parse(phaseBDoc).schema,
      )
      expect(projected.text).toContain('## Phase B 总览')
      expect(projected.text).toContain('Plate Editor')
      expect(projected.text).toContain('脚注说明内容')
      expect(extractHeadings(phaseBDoc).map((h) => h.text)).toEqual([
        'Phase B 总览',
        '折叠内标题',
      ])
    })

    it('collects LinkCard thumbnails and images nested inside callout, details, and tabs', () => {
      expect(
        extractImagesFromContent({
          contentFormat: ContentFormat.Plate,
          content: phaseBDoc,
          text: '',
        }),
      ).toEqual([calloutImage, detailsImage, tabImage, cardImage])
    })

    it('rejects temporary data:/blob: URLs on LinkCard thumbnails and nested Phase B media', () => {
      for (const [orig, temp] of [
        [cardImage, 'data:image/png;base64,AA=='],
        [calloutImage, 'blob:https://blog.example/callout'],
        [detailsImage, 'data:image/png;base64,AA=='],
        [tabImage, 'blob:https://blog.example/tab'],
      ]) {
        expect(() =>
          projectPlateContent(phaseBDoc.replace(orig, temp)),
        ).toThrow(BadRequestException)
      }
    })
  })

  describe('Phase C nodes (columns, gallery, mermaid, excalidraw, video, audio, embed, toc, date, inline extensions)', () => {
    const galleryOne = 'https://img.example/gallery-1.webp'
    const galleryTwo = 'https://img.example/gallery-2.webp'
    const videoUrl = 'https://media.example/demo.mp4'
    const videoPoster = 'https://img.example/video-poster.webp'
    const audioUrl = 'https://media.example/track.mp3'
    const whiteboardPreview = 'https://img.example/whiteboard-preview.png'
    const columnImage = 'https://img.example/in-column.webp'

    const phaseCDoc = envelopeOf([
      { type: 'toc', children: [{ text: '' }] },
      { type: 'heading', level: 2, children: [{ text: 'Phase C 能力' }] },
      {
        type: 'paragraph',
        children: [
          { text: '隐藏剧透', spoiler: true },
          { text: ' · ' },
          { type: 'ruby', ruby: 'かんじ', children: [{ text: '漢字' }] },
          { text: ' · ' },
          { type: 'tag', label: 'Suzuri', tone: 'neutral', children: [{ text: '' }] },
          { text: ' · ' },
          {
            type: 'mention',
            value: 'sin6626',
            platform: 'github',
            url: 'https://github.com/sin6626',
            children: [{ text: '' }],
          },
          { text: ' · ' },
          { type: 'date', value: '2026-11-29', children: [{ text: '' }] },
          { type: 'comment', content: '仅编辑态可见的作者批注', children: [{ text: '' }] },
        ],
      },
      {
        type: 'columnGroup',
        layout: [50, 50],
        children: [
          {
            type: 'column',
            width: '50%',
            children: [
              { type: 'heading', level: 3, children: [{ text: '左栏标题' }] },
              paragraph({ text: '左栏内容' }),
            ],
          },
          {
            type: 'column',
            width: '50%',
            children: [
              { type: 'image', url: columnImage, alt: 'col-img', children: [{ text: '' }] },
            ],
          },
        ],
      },
      {
        type: 'gallery',
        layout: 'grid',
        columns: 2,
        items: [
          { url: galleryOne, alt: '第一张', caption: '图一', width: 800, height: 600 },
          { url: galleryTwo, alt: '第二张' },
        ],
        children: [{ text: '' }],
      },
      {
        type: 'mermaid',
        code: 'graph TD\n  A[Start] --> B[End]',
        caption: '流程图',
        children: [{ text: '' }],
      },
      {
        type: 'excalidraw',
        data: {
          elements: [{ type: 'rectangle', x: 0, y: 0, width: 120, height: 60 }],
          appState: {},
          files: {},
        },
        previewUrl: whiteboardPreview,
        caption: '白板草图',
        children: [{ text: '' }],
      },
      {
        type: 'video',
        url: videoUrl,
        poster: videoPoster,
        caption: '演示视频',
        width: 640,
        children: [{ text: '' }],
      },
      {
        type: 'audio',
        url: audioUrl,
        title: '背景音轨',
        caption: '音频说明',
        children: [{ text: '' }],
      },
      {
        type: 'embed',
        url: 'https://x.com/example/status/1234567890123456789',
        provider: 'tweet',
        title: '推文引用',
        children: [{ text: '' }],
      },
    ])

    it('validates, restamps, projects to Markdown, and extracts headings including inside columns', () => {
      const projected = projectPlateContent(drifted(phaseCDoc))
      expect(JSON.parse(projected.content).schema).toEqual(
        JSON.parse(phaseCDoc).schema,
      )
      expect(projected.text).toContain('## Phase C 能力')
      expect(projected.text).toContain('左栏内容')
      expect(projected.text).toContain('graph TD')
      expect(projected.text).toContain('演示视频')
      expect(projected.text).toContain('背景音轨')
      expect(extractHeadings(phaseCDoc).map((h) => h.text)).toEqual([
        'Phase C 能力',
        '左栏标题',
      ])
    })

    it('collects media across columns, gallery, excalidraw preview, video + poster, and audio', () => {
      expect(
        extractImagesFromContent({
          contentFormat: ContentFormat.Plate,
          content: phaseCDoc,
          text: '',
        }),
      ).toEqual([
        columnImage,
        galleryOne,
        galleryTwo,
        whiteboardPreview,
        videoUrl,
        videoPoster,
        audioUrl,
      ])
    })

    it('rejects temporary data:/blob: URLs on Phase C media nodes', () => {
      for (const [orig, temp] of [
        [columnImage, 'blob:https://blog.example/column'],
        [galleryOne, 'data:image/png;base64,AA=='],
        [whiteboardPreview, 'data:image/png;base64,AA=='],
        [videoUrl, 'blob:https://blog.example/demo.mp4'],
        [videoPoster, 'data:image/png;base64,AA=='],
        [audioUrl, 'data:audio/mpeg;base64,AA=='],
      ]) {
        expect(() =>
          projectPlateContent(phaseCDoc.replace(orig, temp)),
        ).toThrow(BadRequestException)
      }
    })
  })
})
