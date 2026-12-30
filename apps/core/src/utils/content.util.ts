import {
  ContentFormat,
  isRichContentFormat,
} from '~/shared/types/content-format.type'

import { pickImagesFromMarkdown } from './pic.util'
import {
  canonicalizePlateContentForHash,
  extractPlateMediaUrls,
} from './plate-content.util'
import { md5 } from './tool.util'

interface ContentDoc {
  text: string
  title: string
  subtitle?: string | null
  contentFormat?: ContentFormat | string
  content?: string
  summary?: string | null
  tags?: string[]
}

export function isLexical(doc: Pick<ContentDoc, 'contentFormat'>): boolean {
  return doc.contentFormat === ContentFormat.Lexical
}

export function isPlate(doc: Pick<ContentDoc, 'contentFormat'>): boolean {
  return doc.contentFormat === ContentFormat.Plate
}

/** Lexical or Plate: `content` is the source of truth and `text` is its Markdown projection. */
export function isRichContent(doc: Pick<ContentDoc, 'contentFormat'>): boolean {
  return isRichContentFormat(doc.contentFormat)
}

export function extractCoverImageUrls(
  meta?: Record<string, any> | string | null,
): string[] {
  if (!meta) return []
  let parsed: unknown = meta
  if (typeof meta === 'string') {
    try {
      parsed = JSON.parse(meta)
    } catch {
      return []
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return []
  }
  const cover = (parsed as Record<string, unknown>).cover
  if (typeof cover === 'string' && cover.trim()) {
    return [cover.trim()]
  }
  return []
}

export function extractImagesFromContent(
  doc: Pick<ContentDoc, 'text' | 'contentFormat' | 'content'> & {
    meta?: Record<string, any> | string | null
  },
): string[] {
  const bodyUrls = (() => {
    if (isPlate(doc)) return extractPlateMediaUrls(doc.content)
    if (!isLexical(doc)) {
      return pickImagesFromMarkdown(doc.text)
    }

    if (!doc.content) return []

    try {
      const editorState = JSON.parse(doc.content)
      const images: string[] = []
      traverseLexicalNodes(editorState.root, (node) => {
        if ((node.type === 'image' || node.type === 'live-photo') && node.src) {
          images.push(node.src)
        } else if (node.type === 'gallery' && Array.isArray(node.images)) {
          for (const img of node.images) {
            if (img?.src) images.push(img.src)
          }
        } else if (node.type === 'link-card' && node.image) {
          images.push(node.image)
        }
      })
      return images
    } catch {
      return []
    }
  })()

  const coverUrls = extractCoverImageUrls(doc.meta)
  if (coverUrls.length === 0) return bodyUrls
  return Array.from(new Set([...bodyUrls, ...coverUrls]))
}

export function computeContentHash(
  doc: ContentDoc,
  sourceLang: string,
): string {
  const sourceOfTruth = isPlate(doc)
    ? canonicalizePlateContentForHash(doc.content)
    : doc.text

  return md5(
    JSON.stringify({
      title: doc.title,
      subtitle: doc.subtitle,
      content: sourceOfTruth,
      summary: doc.summary,
      tags: doc.tags,
      sourceLang,
    }),
  )
}

export function getTranslationPayload(
  doc: Pick<ContentDoc, 'title' | 'text' | 'contentFormat' | 'content'>,
): { format: string; title: string; text?: string; content?: string } {
  if (isPlate(doc)) {
    return { format: 'plate', title: doc.title, content: doc.content }
  }
  return { format: 'markdown', title: doc.title, text: doc.text }
}

export function applyContentPreference<
  T extends { text?: string; contentFormat?: string; content?: string },
>(doc: T, prefer?: string): T {
  // `prefer` names the rich format the client renders; it then needs no Markdown `text`.
  if (
    prefer &&
    doc.contentFormat === prefer &&
    isRichContent(doc) &&
    doc.content
  ) {
    const { text, ...rest } = doc
    return rest as T
  }
  return doc
}

function traverseLexicalNodes(node: any, visitor: (node: any) => void): void {
  if (!node) return
  visitor(node)
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      traverseLexicalNodes(child, visitor)
    }
  }
  for (const value of Object.values(node)) {
    const nestedValues = Array.isArray(value) ? value : [value]
    for (const nested of nestedValues) {
      if (nested && typeof nested === 'object' && 'root' in nested) {
        traverseLexicalNodes(nested.root, visitor)
      }
    }
  }
}
