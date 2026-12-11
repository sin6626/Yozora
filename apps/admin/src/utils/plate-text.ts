import { toMarkdown } from '@suzuri/editor/schema'

/**
 * Markdown projection of a Plate (Suzuri envelope) body, for text diffs of drafts and translations.
 * Draft history stores only `content` for rich formats, so the text is derived here, the same way Core does on save.
 */
export function plateMarkdown(content?: string): string {
  if (!content) return ''
  try {
    const result = toMarkdown(content)
    if (!result.ok) return ''
    const trimmed = result.markdown.trim()
    return trimmed.replace(/[\u200B\uFEFF]/g, '').trim().length > 0 ? trimmed : ''
  } catch {
    return ''
  }
}

/** Zero-dependency plain text extraction for legacy Lexical history entries that omit `text`. */
export function lexicalPlainText(content?: string): string {
  if (!content) return ''
  try {
    const state = JSON.parse(content)
    const parts: string[] = []
    const walk = (node: any) => {
      if (!node || typeof node !== 'object') return
      if (typeof node.text === 'string') parts.push(node.text)
      else if (node.type === 'linebreak') parts.push('\n')
      else if (typeof node.code === 'string') parts.push(node.code)
      if (Array.isArray(node.children)) {
        for (const child of node.children) walk(child)
        if (['paragraph', 'heading', 'listitem', 'quote'].includes(node.type)) {
          parts.push('\n')
        }
      }
      if (node.content && typeof node.content === 'object' && 'root' in node.content) {
        walk(node.content.root)
      }
    }
    walk(state?.root)
    return parts.join('').replace(/\n{3,}/g, '\n\n').trim()
  } catch {
    return ''
  }
}

/** The text to diff for a document: derived from `content` for Plate or legacy Lexical without `text`, stored `text` otherwise. */
export function diffTextOf(doc: {
  contentFormat?: string
  content?: string
  text?: string
}): string {
  if (doc.contentFormat === 'plate' && doc.content) {
    return plateMarkdown(doc.content)
  }
  if (doc.contentFormat === 'lexical' && !doc.text && doc.content) {
    return lexicalPlainText(doc.content)
  }
  return doc.text ?? ''
}

/** User-facing editor format name (keeps internal `'plate'` storage enum out of UI copy). */
export function contentFormatLabel(format?: string): string {
  const normalized = format || 'markdown'
  switch (normalized) {
    case 'plate':
      return 'Suzuri'
    case 'lexical':
      return 'Lexical'
    case 'markdown':
      return 'Markdown'
    default:
      return normalized
  }
}

/**
 * Legacy Lexical candidates are strictly read-only and can never be recovered
 * regardless of the published document format.
 */
export function isLegacyLexicalRecoveryBlocked(
  _published?: { contentFormat?: string } | null,
  candidate?: { contentFormat?: string } | null,
): boolean {
  return candidate?.contentFormat === 'lexical'
}

/**
 * Whether scene-2 editing of a published document should open the draft recovery modal.
 * Skips stale legacy Lexical drafts since they can no longer be edited or recovered.
 */
export function shouldPromptDraftRecovery(
  published: { contentFormat?: string },
  draft: { contentFormat?: string } | null | undefined,
): boolean {
  if (!draft) return false
  return !isLegacyLexicalRecoveryBlocked(published, draft)
}

/** A short warning when restoring `version` is blocked or would change the published document's format. */
export function formatChangeNotice(
  published: { contentFormat?: string },
  version: { contentFormat?: string },
): string | null {
  const from = published.contentFormat || 'markdown'
  const to = version.contentFormat || 'markdown'
  const fromLabel = contentFormatLabel(from)
  const toLabel = contentFormatLabel(to)
  if (isLegacyLexicalRecoveryBlocked(published, version)) {
    if (from === to) {
      return `这个版本是旧版 ${toLabel} 格式；后台已不支持恢复此版本。`
    }
    return `这个版本是旧版 ${toLabel} 格式，已发布的是 ${fromLabel} 格式；对比按两边的文字进行，后台已不支持恢复此版本。`
  }
  if (from === to) return null
  return `这个版本是 ${toLabel} 格式，已发布的是 ${fromLabel} 格式；对比按两边的 Markdown 文字进行，恢复后会按 ${toLabel} 格式保存。`
}
