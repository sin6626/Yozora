import { toMarkdown } from '@suzuri/editor/schema'

/**
 * Markdown projection of a Plate (Suzuri envelope) body, for text diffs of drafts and translations.
 * Draft history stores only `content` for rich formats, so the text is derived here, the same way Core does on save.
 */
export function plateMarkdown(content?: string): string {
  if (!content) return ''
  try {
    const result = toMarkdown(content)
    return result.ok ? result.markdown.trim() : ''
  } catch {
    return ''
  }
}

/** The Markdown to diff for a document: derived from `content` for Plate, the stored `text` otherwise. */
export function diffTextOf(doc: {
  contentFormat?: string
  content?: string
  text?: string
}): string {
  return doc.contentFormat === 'plate' && doc.content
    ? plateMarkdown(doc.content)
    : (doc.text ?? '')
}

/**
 * Whether two versions can be compared as Lexical JSON (the Haklex rich diff).
 * Only when both sides are Lexical: a Plate envelope fed to the Lexical differ throws
 * (e.g. a migrated Plate post whose old draft is still Lexical); everything else diffs the Markdown.
 */
export function canLexicalDiff(
  a: { contentFormat?: string; content?: string },
  b: { contentFormat?: string; content?: string },
): boolean {
  return (
    a.contentFormat === 'lexical' &&
    b.contentFormat === 'lexical' &&
    !!a.content &&
    !!b.content
  )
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
 * Whether restoring `candidate` into `published` must be blocked so a migrated
 * Suzuri (`plate`) document cannot be regressed back to the legacy Lexical editor.
 */
export function isLegacyLexicalRecoveryBlocked(
  published?: { contentFormat?: string } | null,
  candidate?: { contentFormat?: string } | null,
): boolean {
  return (
    published?.contentFormat === 'plate' &&
    candidate?.contentFormat === 'lexical'
  )
}

/**
 * Whether scene-2 editing of a published document should open the draft recovery modal.
 * Skips stale legacy Lexical drafts when the published document is already Suzuri (`plate`).
 */
export function shouldPromptDraftRecovery(
  published: { contentFormat?: string },
  draft: { contentFormat?: string } | null | undefined,
): boolean {
  if (!draft) return false
  return !isLegacyLexicalRecoveryBlocked(published, draft)
}

/** A short warning when restoring `version` would change the published document's format. */
export function formatChangeNotice(
  published: { contentFormat?: string },
  version: { contentFormat?: string },
): string | null {
  const from = published.contentFormat || 'markdown'
  const to = version.contentFormat || 'markdown'
  if (from === to) return null
  const fromLabel = contentFormatLabel(from)
  const toLabel = contentFormatLabel(to)
  if (isLegacyLexicalRecoveryBlocked(published, version)) {
    return `这个版本是旧版 ${toLabel} 格式，已发布的是 ${fromLabel} 格式；对比按两边的 Markdown 文字进行，为避免切回旧编辑器，不支持恢复此版本。`
  }
  return `这个版本是 ${toLabel} 格式，已发布的是 ${fromLabel} 格式；对比按两边的 Markdown 文字进行，恢复后会按 ${toLabel} 格式保存。`
}
