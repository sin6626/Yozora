import {
  collectMedia,
  createEmptyDocument,
  createEnvelope,
  isSuzuriEnvelope,
  toMarkdown,
} from '@suzuri/editor/schema'
import type { SuzuriEnvelope } from '@suzuri/editor/schema'
import { BadRequestException } from '@nestjs/common'

import { ContentFormat } from '~/shared/types/content-format.type'
import {
  clearPlateSanitizationCacheForTest,
  estimateGuestEntryByteSize,
  getGuestCacheKey,
  getSuzuriValidator,
  type GuestContentCacheEntry,
  NOT_COMPUTED,
  readGuestSanitizationCache,
  UNCHANGED_CONTENT,
  validateSuzuriEnvelope,
  writeGuestSanitizationCache,
} from './plate-validator.util'

export { clearPlateSanitizationCacheForTest }

// Plate content is a @suzuri/editor envelope (`{ document, schema }`) stored as a
// JSON string. Suzuri's default schema `{ id: 'suzuri', version: 1 }` is used
// everywhere (Core, web, admin); only the fingerprint may drift across Suzuri
// upgrades, and `restamp` re-validates the tree and stamps the current one.

type PlateNode = Record<string, unknown>

const SPOILER_MASK = '■■■'
const EMPTY_PARAGRAPH: PlateNode = { type: 'paragraph', children: [{ text: '' }] }
const INVISIBLE_EMPTY_RE = /[\u200B\uFEFF]/g

let cachedEmptyPlateEnvelopeJson: string | null = null

export function createEmptyPlateEnvelopeJson(): string {
  if (!cachedEmptyPlateEnvelopeJson) {
    cachedEmptyPlateEnvelopeJson = JSON.stringify(
      createEnvelope(createEmptyDocument()),
    )
  }
  return cachedEmptyPlateEnvelopeJson
}

function normalizeProjectedMarkdown(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.replace(INVISIBLE_EMPTY_RE, '').trim().length > 0 ? trimmed : ''
}

function parseEnvelope(content: string): {
  envelope: SuzuriEnvelope
  restamped: boolean
} {
  const result = validateSuzuriEnvelope(content)
  if (!result.ok) {
    throw new BadRequestException(`Invalid Plate content: ${result.error}`)
  }
  return { envelope: result.envelope, restamped: result.fingerprintUpdated }
}

/** Whether `content` parses as an envelope, valid or not (lenient draft check). */
export function isPlateEnvelope(content: string | undefined): boolean {
  if (!content) return false
  try {
    return isSuzuriEnvelope(JSON.parse(content))
  } catch {
    return false
  }
}

// Links and other URL properties can live outside the media nodes collected by Suzuri.
export function hasBlobUrl(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) =>
    typeof child === 'string'
      ? /(?:url|src|href|poster|favicon|image|avatar)$/i.test(key) &&
        /^blob:/i.test(child.trimStart())
      : hasBlobUrl(child),
  )
}

function isTemporaryMediaUrl(value: unknown): boolean {
  return typeof value === 'string' && /^(blob|data):/i.test(value.trimStart())
}

function stripAuthorNotesFromChildren(children: unknown[]): PlateNode[] {
  const next: PlateNode[] = []
  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue
    const node = raw as PlateNode
    if (node.type === 'authorNote') continue
    const copy: PlateNode = { ...node }
    if (Array.isArray(node.children)) {
      const cleaned = stripAuthorNotesFromChildren(node.children)
      copy.children = cleaned.length > 0 ? cleaned : [{ text: '' }]
    }
    if (Array.isArray(node.caption)) {
      const cleanedCaption = stripAuthorNotesFromChildren(node.caption)
      copy.caption = cleanedCaption.length > 0 ? cleanedCaption : [{ text: '' }]
    }
    next.push(copy)
  }
  return next
}

function stripAuthorNotesFromDocument(
  document: Record<string, unknown>,
): Record<string, unknown> {
  const rawChildren = Array.isArray(document.children) ? document.children : []
  const cleaned = stripAuthorNotesFromChildren(rawChildren)
  return {
    ...document,
    children: cleaned.length > 0 ? cleaned : [EMPTY_PARAGRAPH],
  }
}

const isTextLeaf = (node: PlateNode): boolean => typeof node.text === 'string'

const INLINE_ELEMENT_TYPES = new Set([
  'link',
  'ruby',
  'tag',
  'mention',
  'date',
  'inlineEquation',
  'footnoteReference',
  'authorNote',
])

const isInlineNode = (node: PlateNode): boolean =>
  isTextLeaf(node) ||
  (typeof node.type === 'string' && INLINE_ELEMENT_TYPES.has(node.type))

function plainInlineText(nodes: PlateNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node.text === 'string') return node.text
      if (Array.isArray(node.children)) {
        return plainInlineText(node.children as PlateNode[])
      }
      return ''
    })
    .join('')
    .trim()
}

function isFullySpoilerLink(node: PlateNode): boolean {
  if (node.type !== 'link' || !Array.isArray(node.children)) return false
  let hasNonBlankLeaf = false
  const check = (item: unknown): boolean => {
    if (!item || typeof item !== 'object') return true
    const child = item as PlateNode
    if (typeof child.text === 'string') {
      if (child.text.trim() !== '') {
        hasNonBlankLeaf = true
        return Boolean(child.spoiler)
      }
      return true
    }
    return Array.isArray(child.children) ? child.children.every(check) : false
  }
  return node.children.every(check) && hasNonBlankLeaf
}

function sanitizeInlineChildrenForText(children: unknown[]): PlateNode[] {
  const out: PlateNode[] = []
  let prevMaskedSpoiler = false

  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue
    const node = raw as PlateNode

    if (node.type === 'authorNote') continue

    if (isTextLeaf(node)) {
      if (node.spoiler) {
        if (!prevMaskedSpoiler) {
          out.push({ text: SPOILER_MASK })
          prevMaskedSpoiler = true
        }
        continue
      }
      prevMaskedSpoiler = false
      const {
        color: _color,
        backgroundColor: _bg,
        spoiler: _spoiler,
        ...rest
      } = node
      out.push(rest)
      continue
    }

    if (isFullySpoilerLink(node)) {
      if (!prevMaskedSpoiler) {
        out.push({ text: SPOILER_MASK })
        prevMaskedSpoiler = true
      }
      continue
    }

    prevMaskedSpoiler = false
    if (node.type === 'ruby') {
      out.push(
        ...sanitizeInlineChildrenForText(
          Array.isArray(node.children) ? node.children : [],
        ),
      )
      continue
    }
    if (node.type === 'tag') {
      const value = typeof node.value === 'string' ? node.value.trim() : ''
      if (value) out.push({ text: `#${value}` })
      continue
    }
    if (node.type === 'date') {
      const value = typeof node.value === 'string' ? node.value.trim() : ''
      if (value) out.push({ text: value })
      continue
    }
    if (Array.isArray(node.children)) {
      const cleaned = sanitizeInlineChildrenForText(node.children)
      out.push({ ...node, children: cleaned.length > 0 ? cleaned : [{ text: '' }] })
      continue
    }
    out.push({ ...node })
  }

  return out.length > 0 ? out : [{ text: '' }]
}

function sanitizeCodeBlockChildrenForText(children: unknown[]): PlateNode[] {
  const out: PlateNode[] = []
  let prevMaskedSpoiler = false

  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue
    const node = raw as PlateNode
    if (node.type === 'authorNote') continue
    if (isTextLeaf(node)) {
      if (node.spoiler) {
        if (!prevMaskedSpoiler) {
          out.push({ text: SPOILER_MASK })
          prevMaskedSpoiler = true
        }
        continue
      }
      prevMaskedSpoiler = false
      const { spoiler: _spoiler, ...rest } = node
      out.push({ ...rest })
      continue
    }
    prevMaskedSpoiler = false
    const copy: PlateNode = structuredClone(node)
    if (Array.isArray(node.children)) {
      copy.children = sanitizeCodeBlockChildrenForText(node.children)
    }
    out.push(copy)
  }

  return out.length > 0 ? out : [{ text: '' }]
}

function sanitizeCodeBlockForText(node: PlateNode): PlateNode {
  const copy: PlateNode = structuredClone(node)
  if (Array.isArray(node.children)) {
    copy.children = sanitizeCodeBlockChildrenForText(node.children)
  }
  if (Array.isArray(node.caption)) {
    copy.caption = sanitizeInlineChildrenForText(node.caption)
  }
  return copy
}

function sanitizeBlocksForText(blocks: unknown[]): PlateNode[] {
  const out: PlateNode[] = []
  let inlineBuffer: PlateNode[] = []

  const flushInline = () => {
    if (!inlineBuffer.length) return
    out.push({
      type: 'paragraph',
      children: sanitizeInlineChildrenForText(inlineBuffer),
    })
    inlineBuffer = []
  }

  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const node = raw as PlateNode

    if (isInlineNode(node)) {
      inlineBuffer.push(node)
      continue
    }
    flushInline()

    if (node.type === 'toc') continue
    if (node.type === 'codeBlock') {
      out.push(sanitizeCodeBlockForText(node))
      continue
    }
    if (node.type === 'callout' || node.type === 'column') {
      if (Array.isArray(node.children)) {
        out.push(...sanitizeBlocksForText(node.children))
      }
      continue
    }
    if (node.type === 'columnGroup') {
      if (Array.isArray(node.children)) {
        for (const col of node.children) {
          if (col && typeof col === 'object' && Array.isArray((col as PlateNode).children)) {
            out.push(...sanitizeBlocksForText((col as PlateNode).children as unknown[]))
          }
        }
      }
      continue
    }
    if (node.type === 'details') {
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (!child || typeof child !== 'object') continue
          const el = child as PlateNode
          if (el.type === 'summary' || el.type === 'detailsSummary') {
            out.push({
              type: 'paragraph',
              children: sanitizeInlineChildrenForText(
                Array.isArray(el.children) ? el.children : [],
              ),
            })
          } else {
            out.push(...sanitizeBlocksForText([el]))
          }
        }
      }
      continue
    }
    if (
      node.type === 'video' ||
      node.type === 'audio' ||
      node.type === 'mediaEmbed'
    ) {
      const captionNodes = Array.isArray(node.caption)
        ? sanitizeInlineChildrenForText(node.caption)
        : []
      const label =
        plainInlineText(captionNodes) ||
        (node.type === 'video'
          ? 'Video'
          : node.type === 'audio'
            ? 'Audio'
            : 'Embed')
      const url = typeof node.url === 'string' ? node.url.trim() : ''
      if (/^https?:\/\//i.test(url)) {
        out.push({
          type: 'paragraph',
          children: [{ type: 'link', url, children: [{ text: label }] }],
        })
      } else if (label) {
        out.push({ type: 'paragraph', children: [{ text: label }] })
      }
      continue
    }

    const copy: PlateNode = { ...node }
    if (Array.isArray(node.caption)) {
      copy.caption = sanitizeInlineChildrenForText(node.caption)
    }
    if (Array.isArray(node.children)) {
      const hasNestedBlocks = node.children.some(
        (child) =>
          child && typeof child === 'object' && !isInlineNode(child as PlateNode),
      )
      if (hasNestedBlocks) {
        const cleanedBlocks = sanitizeBlocksForText(node.children)
        copy.children = cleanedBlocks.length > 0 ? cleanedBlocks : [EMPTY_PARAGRAPH]
      } else {
        copy.children = sanitizeInlineChildrenForText(node.children)
      }
    }
    out.push(copy)
  }

  flushInline()
  return out
}

function sanitizeEnvelopeForPublicText(envelope: SuzuriEnvelope): SuzuriEnvelope {
  const rawChildren = Array.isArray(envelope.document.children)
    ? envelope.document.children
    : []
  const cleaned = sanitizeBlocksForText(rawChildren)
  return {
    ...envelope,
    document: {
      ...envelope.document,
      children: (cleaned.length > 0 ? cleaned : [EMPTY_PARAGRAPH]) as unknown as SuzuriEnvelope['document']['children'],
    },
  }
}

const LEGACY_PLATE_TEXT_TAG_RE =
  /<(?:authorNote|spoiler|callout|columnGroup|column|details|summary|ruby|tag|date|toc|video|audio|mediaEmbed)\b|<span\s+style=/i

const PLATE_TEXT_SECRET_HINT_RE = /"(?:authorNote|spoiler)"|\\u/i

const FENCED_CODE_BLOCK_RE =
  /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm

function isGenuineLexicalPayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false
  }
  const record = parsed as Record<string, unknown>
  if ('document' in record || 'schema' in record) return false
  const root = record.root
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false
  const rootRecord = root as Record<string, unknown>
  return rootRecord.type === 'root' && Array.isArray(rootRecord.children)
}

function stripLegacyTagsOutsideCode(segment: string): string {
  return segment
    .replace(/<authorNote\b[^>]*>[\s\S]*?<\/authorNote>/gi, '')
    .replace(/<authorNote\b[^>]*\/?>/gi, '')
    .replace(/<authorNote\b[^>]*$/gi, '')
    .replace(/<spoiler\b[^>]*>[\s\S]*?<\/spoiler>/gi, SPOILER_MASK)
    .replace(/<spoiler\b[^>]*>[\s\S]*$/gi, SPOILER_MASK)
}

/**
 * Strips legacy pre-T02 `<authorNote>` and masks `<spoiler>` tags in stored `doc.text`.
 * Only matched-length fenced code blocks are exempted (inline backticks are NOT exempted
 * so ``<spoiler>`answer`</spoiler>`` and `` `<spoiler>answer</spoiler>` `` cannot bypass masking).
 */
export function stripLegacyPlateTagsFromText(text: string): string {
  if (!/<(?:authorNote|spoiler)\b/i.test(text)) return text
  let out = ''
  let lastIndex = 0
  for (const match of text.matchAll(FENCED_CODE_BLOCK_RE)) {
    const start = match.index ?? 0
    out += stripLegacyTagsOutsideCode(text.slice(lastIndex, start))
    out += match[0]
    lastIndex = start + match[0].length
  }
  out += stripLegacyTagsOutsideCode(text.slice(lastIndex))
  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

function projectSanitizedMarkdown(envelope: SuzuriEnvelope): string {
  const sanitized = sanitizeEnvelopeForPublicText(envelope)
  const projected = toMarkdown(sanitized)
  return projected.ok ? normalizeProjectedMarkdown(projected.markdown) : ''
}

function inspectGuestPlateContent(
  content: string,
  contentFormat: string | undefined,
  options: { needSafeContent: boolean; needReproject: boolean },
): GuestContentCacheEntry {
  const cacheKey = getGuestCacheKey(contentFormat, content)
  const cached = readGuestSanitizationCache(cacheKey)

  if (cached?.kind === 'lexical') {
    return cached
  }
  if (cached?.kind === 'checked') {
    const hasSafe =
      !options.needSafeContent || cached.safeContent !== NOT_COMPUTED
    const hasReproj =
      !options.needReproject ||
      !cached.rawValid ||
      cached.reprojectedText !== NOT_COMPUTED
    if (hasSafe && hasReproj) {
      return cached
    }
  }

  const store = (entry: GuestContentCacheEntry): GuestContentCacheEntry =>
    writeGuestSanitizationCache(cacheKey, entry)

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return store({
      kind: 'checked',
      rawValid: false,
      safeContent: undefined,
      reprojectedText: '',
      byteSize: 128,
    })
  }

  if (contentFormat === undefined && isGenuineLexicalPayload(parsed)) {
    return store({ kind: 'lexical', byteSize: 64 })
  }

  if (!isSuzuriEnvelope(parsed)) {
    return store({
      kind: 'checked',
      rawValid: false,
      safeContent: undefined,
      reprojectedText: '',
      byteSize: 128,
    })
  }

  const hasNoteHint =
    content.includes('authorNote') || content.includes('\\u')
  let safeContent =
    cached?.kind === 'checked' ? cached.safeContent : NOT_COMPUTED
  let reprojectedText =
    cached?.kind === 'checked' ? cached.reprojectedText : NOT_COMPUTED
  let rawValid: boolean

  if (!hasNoteHint) {
    let envelope: SuzuriEnvelope
    let fingerprintUpdated: boolean
    if (cached?.kind === 'checked' && cached.rawValid) {
      const { identity } = getSuzuriValidator()
      fingerprintUpdated = parsed.schema.fingerprint !== identity.fingerprint
      envelope = { document: parsed.document, schema: identity }
      rawValid = true
    } else {
      const checked = validateSuzuriEnvelope(parsed)
      if (!checked.ok) {
        return store({
          kind: 'checked',
          rawValid: false,
          safeContent: undefined,
          reprojectedText: '',
          byteSize: 128,
        })
      }
      envelope = checked.envelope
      fingerprintUpdated = checked.fingerprintUpdated
      rawValid = true
    }
    if (!fingerprintUpdated && safeContent === NOT_COMPUTED) {
      safeContent = UNCHANGED_CONTENT
    } else if (options.needSafeContent && safeContent === NOT_COMPUTED) {
      safeContent = JSON.stringify(envelope)
    }
    if (options.needReproject && reprojectedText === NOT_COMPUTED) {
      reprojectedText = projectSanitizedMarkdown(envelope)
    }
  } else {
    const rawChecked = validateSuzuriEnvelope(parsed)
    rawValid = rawChecked.ok
    if (options.needReproject && reprojectedText === NOT_COMPUTED) {
      reprojectedText = rawChecked.ok
        ? projectSanitizedMarkdown(rawChecked.envelope)
        : ''
    }
    if (options.needSafeContent && safeContent === NOT_COMPUTED) {
      const candidate = {
        ...parsed,
        document: stripAuthorNotesFromDocument(
          parsed.document as unknown as Record<string, unknown>,
        ),
      }
      const strippedChecked = validateSuzuriEnvelope(candidate)
      safeContent = strippedChecked.ok
        ? JSON.stringify(strippedChecked.envelope)
        : undefined
    }
  }

  return store({
    kind: 'checked',
    rawValid,
    safeContent,
    reprojectedText,
    byteSize: estimateGuestEntryByteSize(safeContent, reprojectedText),
  })
}

/**
 * Sanitizes stored `doc.text` for guest reads so pre-T02 Plate documents cannot leak
 * `<authorNote>` or unmasked `<spoiler>` spans (including tagless legacy codeblock spoilers).
 * Re-projects from valid Plate `content` when available, falling back to fenced-code-aware
 * tag stripping when `content` is absent or invalid.
 */
export function sanitizePlatePublicText(
  text: string | undefined,
  content?: string,
  contentFormat?: string,
): string | undefined {
  if (typeof text !== 'string' || !text) return text
  if (contentFormat !== undefined && contentFormat !== ContentFormat.Plate) {
    return text
  }
  const hasContent = typeof content === 'string' && content.trim().length > 0
  if (contentFormat === ContentFormat.Plate && !hasContent) {
    // Fail closed when a Plate doc has missing/empty content so untrusted legacy text cannot leak.
    return ''
  }
  const needsReproject =
    LEGACY_PLATE_TEXT_TAG_RE.test(text) ||
    (hasContent && PLATE_TEXT_SECRET_HINT_RE.test(content))

  if (hasContent && (contentFormat === ContentFormat.Plate || needsReproject)) {
    const inspected = inspectGuestPlateContent(content, contentFormat, {
      needSafeContent: false,
      needReproject: needsReproject,
    })
    if (inspected.kind === 'lexical') return text
    if (!inspected.rawValid) return ''
    if (!needsReproject) return text
    return inspected.reprojectedText === NOT_COMPUTED
      ? ''
      : inspected.reprojectedText
  }
  return stripLegacyPlateTagsFromText(text)
}

/**
 * Removes all `authorNote` nodes from a serialized Plate envelope without mutating
 * the caller's object or database record. Re-validates/restamps to keep a valid envelope.
 * Strictly fails CLOSED (`undefined`) for guests unless the payload is either a validated
 * Plate envelope or (when `contentFormat` is omitted) a genuine Lexical root document.
 */
export function stripAuthorNotesFromPlateContent(
  content: string | undefined,
  contentFormat?: string,
): string | undefined {
  if (contentFormat !== undefined && contentFormat !== ContentFormat.Plate) {
    return content
  }
  if (!content || !content.trim()) {
    return contentFormat === ContentFormat.Plate ? undefined : content
  }
  const inspected = inspectGuestPlateContent(content, contentFormat, {
    needSafeContent: true,
    needReproject: false,
  })
  if (inspected.kind === 'lexical') return content
  if (inspected.safeContent === UNCHANGED_CONTENT) return content
  return inspected.safeContent === NOT_COMPUTED
    ? undefined
    : inspected.safeContent
}

export type GuestAddedSelectField = 'content' | 'contentFormat'

/**
 * For unauthenticated `?select=` queries requesting `text` or `content`, temporarily includes
 * `content` and `contentFormat` so guest sanitization can re-project legacy Plate `text` and
 * detect Plate vs Lexical payloads accurately; callers strip `addedFields` back before responding.
 */
export function augmentSelectForGuestSanitization(
  select: string | undefined,
  isAuthenticated: boolean,
  options?: { forceText?: boolean },
): { select: string | undefined; addedFields: GuestAddedSelectField[] } {
  if (isAuthenticated || typeof select !== 'string' || !select.trim()) {
    return { select, addedFields: [] }
  }
  const tokens = select.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return { select, addedFields: [] }

  const isExclusion = tokens.every((token) => token.startsWith('-'))
  const addedFields: GuestAddedSelectField[] = []

  if (isExclusion) {
    const excluded = new Set(tokens.map((token) => token.slice(1)))
    if (
      !options?.forceText &&
      excluded.has('text') &&
      excluded.has('content')
    ) {
      return { select, addedFields: [] }
    }
    const nextTokens = tokens.filter((token) => {
      const name = token.slice(1)
      if (options?.forceText && name === 'text') {
        return false
      }
      if (name === 'content' || name === 'contentFormat') {
        addedFields.push(name)
        return false
      }
      return true
    })
    return {
      select: nextTokens.length ? nextTokens.join(' ') : undefined,
      addedFields,
    }
  }

  const included = new Set(tokens.map((token) => token.replace(/^\+/, '')))
  if (!options?.forceText && !included.has('text') && !included.has('content')) {
    return { select, addedFields: [] }
  }
  const nextTokens = [...tokens]
  if (options?.forceText && !included.has('text')) {
    nextTokens.push('text')
  }
  for (const field of ['content', 'contentFormat'] as const) {
    if (!included.has(field)) {
      nextTokens.push(field)
      addedFields.push(field)
    }
  }
  return { select: nextTokens.join(' '), addedFields }
}

export function stripAddedGuestSelectFields<T>(
  doc: T,
  addedFields: GuestAddedSelectField[],
): T {
  if (!addedFields.length || !doc || typeof doc !== 'object') return doc
  const plain =
    typeof (doc as unknown as { toObject?: () => Record<string, unknown> })
      .toObject === 'function'
      ? (doc as unknown as { toObject: () => Record<string, unknown> }).toObject()
      : (doc as unknown as Record<string, unknown>)
  const copy: Record<string, unknown> = { ...plain }
  for (const field of addedFields) {
    delete copy[field]
  }
  return copy as T
}

/**
 * Strips private `authorNote` nodes from Plate `content` and sanitizes legacy `text`
 * for unauthenticated guests. Authenticated (Admin/draft) reads receive the document untouched.
 * When `options.skipContent` is true (e.g. `content` was only fetched for `text` sanitization
 * and will immediately be stripped by `stripAddedGuestSelectFields`), skips `content` rewriting
 * while still validating `content` to sanitize `text` safely.
 */
export function sanitizePlateDocForGuest<
  T extends
    | { contentFormat?: string; content?: string; text?: string }
    | null
    | undefined,
>(doc: T, isAuthenticated?: boolean, options?: { skipContent?: boolean }): T {
  if (isAuthenticated || !doc || typeof doc !== 'object') return doc
  if (
    doc.contentFormat !== undefined &&
    doc.contentFormat !== ContentFormat.Plate
  ) {
    return doc
  }
  const skipContent = Boolean(options?.skipContent)
  const hasContent = typeof doc.content === 'string' && doc.content.trim().length > 0
  const hasText = typeof doc.text === 'string' && doc.text.length > 0

  // Single-pass inspection when both content and text are present on a Plate doc.
  if (!skipContent && hasContent && hasText) {
    const needsReproject =
      LEGACY_PLATE_TEXT_TAG_RE.test(doc.text!) ||
      PLATE_TEXT_SECRET_HINT_RE.test(doc.content!)
    inspectGuestPlateContent(doc.content!, doc.contentFormat, {
      needSafeContent: true,
      needReproject: needsReproject,
    })
  }

  const nextContent =
    !skipContent && typeof doc.content === 'string'
      ? stripAuthorNotesFromPlateContent(doc.content, doc.contentFormat)
      : doc.content
  const nextText =
    typeof doc.text === 'string'
      ? sanitizePlatePublicText(doc.text, doc.content, doc.contentFormat)
      : doc.text
  if (nextContent === doc.content && nextText === doc.text) return doc
  const plain =
    typeof (doc as { toObject?: () => Record<string, unknown> }).toObject ===
    'function'
      ? (doc as { toObject: () => Record<string, unknown> }).toObject()
      : doc
  const copy: Record<string, unknown> = { ...plain }
  if (nextContent !== doc.content) {
    if (nextContent === undefined) delete copy.content
    else copy.content = nextContent
  }
  if (nextText !== doc.text) {
    copy.text = nextText
  }
  return copy as T
}

/**
 * Validates a Plate envelope and projects it to sanitized public Markdown.
 * Returns the content to store (restamped when the fingerprint drifted) and the derived text
 * with private `authorNote` removed and `spoiler` spans masked.
 */
export function projectPlateContent(content: string): {
  content: string
  text: string
} {
  const { envelope, restamped } = parseEnvelope(content)
  if (hasBlobUrl(envelope.document)) {
    throw new BadRequestException('Invalid Plate content: blob URLs cannot be published')
  }
  for (const ref of collectMedia(envelope)) {
    for (const url of [ref.url, ref.extra?.videoUrl, ref.extra?.linkUrl]) {
      if (isTemporaryMediaUrl(url)) {
        throw new BadRequestException('Invalid Plate content: media needs a persistent URL')
      }
    }
  }
  const sanitized = sanitizeEnvelopeForPublicText(envelope)
  const markdown = toMarkdown(sanitized)
  if (!markdown.ok) {
    throw new BadRequestException(
      'Invalid Plate content: Markdown projection failed',
    )
  }
  return {
    content: restamped ? JSON.stringify(envelope) : content,
    text: normalizeProjectedMarkdown(markdown.markdown),
  }
}

/** All persistent media URLs (image, video, audio, Live Photo cover/clip, gallery, linkCard, aiDialogue) referenced by the envelope. */
export function extractPlateMediaUrls(content: string | undefined): string[] {
  if (!content) return []
  try {
    const urls: string[] = []
    for (const ref of collectMedia(JSON.parse(content))) {
      if (ref.url) urls.push(ref.url)
      const video = ref.extra?.videoUrl
      if (typeof video === 'string' && video) urls.push(video)
    }
    return urls
  } catch {
    return []
  }
}

/** Stable hash input: the document only, so a restamped fingerprint is not a content change. */
export function canonicalizePlateContentForHash(
  content?: string,
): string | undefined {
  if (!content) return content
  try {
    const parsed = JSON.parse(content)
    if (!isSuzuriEnvelope(parsed)) return content
    return JSON.stringify(parsed.document, (_, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    })
  } catch {
    return content
  }
}
