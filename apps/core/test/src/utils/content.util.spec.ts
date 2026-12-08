import { createEnvelope } from '@suzuri/editor/schema'

import { ContentFormat } from '~/shared/types/content-format.type'
import {
  computeContentHash,
  extractImagesFromContent,
  getTranslationPayload,
  isLexical,
} from '~/utils/content.util'

describe('content.util', () => {
  describe('isLexical', () => {
    it('markdown → false', () => {
      expect(isLexical({ contentFormat: ContentFormat.Markdown })).toBe(false)
    })
    it('lexical → true', () => {
      expect(isLexical({ contentFormat: ContentFormat.Lexical })).toBe(true)
    })
    it('undefined → false', () => {
      expect(isLexical({})).toBe(false)
    })
  })

  describe('extractImagesFromContent', () => {
    it('markdown: extract images from text', () => {
      const doc = {
        title: 'test',
        text: '![img](https://example.com/a.png)\n\nsome text\n\n![img2](https://example.com/b.jpg)',
        contentFormat: ContentFormat.Markdown,
      }
      const images = extractImagesFromContent(doc)
      expect(images).toEqual([
        'https://example.com/a.png',
        'https://example.com/b.jpg',
      ])
    })

    it('lexical (read-only legacy): extract images from content JSON', () => {
      const doc = {
        title: 'test',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: JSON.stringify({
          root: {
            children: [
              {
                type: 'paragraph',
                children: [{ type: 'text', text: 'hello' }],
              },
              {
                type: 'image',
                src: 'https://example.com/a.png',
              },
              {
                type: 'paragraph',
                children: [
                  {
                    type: 'image',
                    src: 'https://example.com/b.jpg',
                  },
                ],
              },
            ],
          },
        }),
      }
      const images = extractImagesFromContent(doc)
      expect(images).toEqual([
        'https://example.com/a.png',
        'https://example.com/b.jpg',
      ])
    })

    it('lexical: returns empty on invalid JSON', () => {
      const doc = {
        title: 'test',
        text: '',
        contentFormat: ContentFormat.Lexical,
        content: 'not json',
      }
      expect(extractImagesFromContent(doc)).toEqual([])
    })
  })

  describe('getTranslationPayload', () => {
    it('markdown → returns text', () => {
      const result = getTranslationPayload({
        title: 'Title',
        text: 'Hello',
        contentFormat: ContentFormat.Markdown,
      })
      expect(result).toEqual({
        format: 'markdown',
        title: 'Title',
        text: 'Hello',
      })
    })

    it('plate → returns content', () => {
      const plate = JSON.stringify(
        createEnvelope({
          children: [{ type: 'paragraph', children: [{ text: 'Hello' }] }],
        }),
      )
      const result = getTranslationPayload({
        title: 'Title',
        text: 'Hello',
        contentFormat: ContentFormat.Plate,
        content: plate,
      })
      expect(result).toEqual({
        format: 'plate',
        title: 'Title',
        content: plate,
      })
    })
  })

  describe('computeContentHash', () => {
    it('markdown: hash based on text', () => {
      const doc = {
        title: 'T',
        text: 'hello',
        contentFormat: ContentFormat.Markdown,
      }
      const hash = computeContentHash(doc, 'en')
      expect(typeof hash).toBe('string')
      expect(hash.length).toBe(32)
    })

    it('markdown: same input → stable hash', () => {
      const doc = { title: 'T', text: 'body', summary: 's', tags: ['a'] }
      expect(computeContentHash(doc, 'en')).toBe(computeContentHash(doc, 'en'))
    })

    it('markdown: different text → different hash', () => {
      const a = computeContentHash({ title: 'T', text: 'v1' }, 'en')
      const b = computeContentHash({ title: 'T', text: 'v2' }, 'en')
      expect(a).not.toBe(b)
    })

    it('different sourceLang → different hash', () => {
      const doc = { title: 'T', text: 'body' }
      expect(computeContentHash(doc, 'en')).not.toBe(
        computeContentHash(doc, 'zh'),
      )
    })
  })
})
