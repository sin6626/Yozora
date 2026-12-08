import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SUZURI_EMBED_PROVIDERS,
  SUZURI_GALLERY_LAYOUTS,
  createEnvelope,
  getLinkCardHostname,
  getSchemaIdentity,
  isSafeCssColor,
  isSafeLinkCardAssetUrl,
  isSafeMediaAudioUrl,
  isSafeMediaImageUrl,
  isSafeMediaVideoUrl,
  isSafeNavigationUrl,
  parseEmbedUrl,
  validateDocument,
} from '../../apps/core/node_modules/@suzuri/editor/dist/schema/index.js'

// Inlined from Lexical TEXT_TYPE_TO_FORMAT so the migration bridge stays zero-dependency on `lexical`.
const TEXT_TYPE_TO_FORMAT = {
  bold: 1,
  italic: 2,
  strikethrough: 4,
  underline: 8,
  code: 16,
  subscript: 32,
  superscript: 64,
  highlight: 128,
  lowercase: 256,
  uppercase: 512,
  capitalize: 1024,
}

// Only these source fields are consumed or deliberately accounted for below.
// `nested-doc` is intentionally absent so it always blocks as `unsupported`.
const fields = {
  root: 'children', paragraph: 'children', heading: 'children tag', quote: 'children',
  text: 'text', 'code-highlight': 'text highlightType', linebreak: '',
  list: 'children listType start tag', listitem: 'children value checked',
  horizontalrule: '', link: 'children url target rel title', autolink: 'children url target rel title isUnlinked',
  code: 'children language', 'code-block': 'code language',
  table: 'children colWidths', tablerow: 'children height', tablecell: 'children headerState colSpan rowSpan backgroundColor width',
  image: 'src altText caption thumbhash width height align', 'live-photo': 'src videoSrc altText caption thumbhash width height align',
  'alert-quote': 'alertType content', banner: 'bannerType content',
  'katex-inline': 'equation', 'katex-block': 'equation',
  tab: 'panels tabs text defaultTab', tabs: 'panels tabs defaultTab',
  'link-card': 'url title description id source favicon image siteName',
  details: 'children summary open',
  footnote: 'identifier ref', 'footnote-section': 'definitions',
  'grid-container': 'cols gap cells',
  gallery: 'images items layout columns',
  mermaid: 'diagram code caption',
  excalidraw: 'snapshot data previewUrl caption height',
  video: 'src url poster caption width height',
  audio: 'src url title caption',
  embed: 'url source provider title aspectRatio',
  'code-snippet': 'files',
  spoiler: 'children',
  ruby: 'children reading ruby',
  tag: 'text label value tone url',
  mention: 'platform handle displayName value ref label url',
  comment: 'text content',
}
const metadata = new Set(['type', 'version', 'direction', 'format', 'indent', 'style', 'textStyle', 'textFormat', 'mode', 'detail', '$'])
const booleanMarks = ['bold', 'italic', 'strikethrough', 'underline', 'code', 'highlight']
const supportedMarks = [...booleanMarks, 'subscript', 'superscript']
const supportedMask = supportedMarks.reduce((mask, mark) => mask | TEXT_TYPE_TO_FORMAT[mark], 0)
const alignableTypes = new Set(['paragraph', 'heading', 'image', 'live-photo'])
const listTypes = { bullet: 'bulleted', number: 'numbered', check: 'task' }
const calloutVariants = {
  note: 'note', tip: 'tip', important: 'important', warning: 'warning', caution: 'caution',
  info: 'note', success: 'tip', error: 'caution',
}
const icons = { note: 'ℹ️', tip: '💡', important: '❗', warning: '⚠️', caution: '🛑', info: 'ℹ️', success: '✅', error: '🛑' }
const embedProviderAliases = { twitter: 'twitter', x: 'twitter', tweet: 'twitter' }
const SPOILER_MASK = '■■■'
const leaf = (text = '') => ({ text })
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isPositiveNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
const isValidVideoWidth = (v) =>
  (typeof v === 'number' && Number.isFinite(v) && v >= 120 && v <= 4000) ||
  (typeof v === 'string' && /^\d+(?:\.\d+)?(?:%|px)$/.test(v.trim()))
const isValidAspectRatio = (v) => typeof v === 'string' && /^\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?$/.test(v.trim())

function parseTableCellWidth(raw) {
  if (raw == null || raw === '') return { ok: true, value: undefined }
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? { ok: true, value: raw } : { ok: false }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) return { ok: false }
    const parsed = Number.parseFloat(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? { ok: true, value: parsed } : { ok: false }
  }
  return { ok: false }
}

function deriveTableColumnWidths(tableNode, path, warn) {
  if (Array.isArray(tableNode.colWidths) && tableNode.colWidths.length) {
    const hasCellWidth = Array.isArray(tableNode.children) && tableNode.children.some((row) =>
      Array.isArray(row?.children) && row.children.some((cell) => cell?.width != null && cell.width !== ''),
    )
    if (hasCellWidth) warn(path, 'table.colWidths takes precedence over tablecell.width')
    return tableNode.colWidths
  }
  if (!Array.isArray(tableNode.children)) return undefined
  const widthsByCol = []
  const activeRowSpans = []
  let maxCols = 0
  let anyWidth = false
  for (const row of tableNode.children) {
    if (row?.type !== 'tablerow' || !Array.isArray(row.children)) continue
    let col = 0
    for (const cell of row.children) {
      while ((activeRowSpans[col] ?? 0) > 0) col++
      const colSpan = Number.isInteger(cell?.colSpan) && cell.colSpan > 0 ? cell.colSpan : 1
      const rowSpan = Number.isInteger(cell?.rowSpan) && cell.rowSpan > 0 ? cell.rowSpan : 1
      const parsed = parseTableCellWidth(cell?.width)
      if (parsed.ok && parsed.value !== undefined) {
        anyWidth = true
        if (colSpan > 1) {
          warn(path, 'Merged tablecell.width cannot be split across columns; ignored')
        } else if (widthsByCol[col] === undefined) {
          widthsByCol[col] = parsed.value
        } else if (widthsByCol[col] !== parsed.value) {
          warn(path, `Conflicting tablecell.width on column ${col}; kept first value`)
        }
      }
      if (rowSpan > 1) {
        for (let k = 0; k < colSpan; k++) activeRowSpans[col + k] = Math.max(activeRowSpans[col + k] ?? 0, rowSpan)
      }
      col += colSpan
      if (col > maxCols) maxCols = col
    }
    for (let i = 0; i < activeRowSpans.length; i++) {
      if (activeRowSpans[i] > 0) activeRowSpans[i]--
    }
  }
  if (!anyWidth) return undefined
  let prefixLen = 0
  while (prefixLen < widthsByCol.length && widthsByCol[prefixLen] !== undefined) prefixLen++
  const hasSparseAfterGap = widthsByCol.slice(prefixLen).some((w) => w !== undefined)
  if (!prefixLen || hasSparseAfterGap) {
    warn(path, 'Sparse/merged tablecell.width cannot be mapped to contiguous columnWidths; using default column widths')
    return undefined
  }
  if (prefixLen < maxCols) {
    warn(path, 'Partial tablecell.width preserved as prefix columnWidths (remaining columns auto-sized)')
  }
  return widthsByCol.slice(0, prefixLen)
}

function defaultMediaRoots() {
  const roots = []
  if (process.env.MIX_SPACE_MEDIA_ROOT) roots.push(resolve(process.env.MIX_SPACE_MEDIA_ROOT))
  roots.push(fileURLToPath(new URL('../../.local/media', import.meta.url)))
  roots.push(fileURLToPath(new URL('../../../ShrioRenovation/apps/mix-space/apps/core/tmp', import.meta.url)))
  return roots
}

export function resolveExcalidrawRefFile(refString, mediaRoots = defaultMediaRoots()) {
  if (typeof refString !== 'string' || !refString.startsWith('ref:')) return null
  if (refString.includes('\0') || refString.includes('\\')) {
    throw new Error(`Unsafe Excalidraw ref path (illegal character): ${refString}`)
  }
  if (!refString.startsWith('ref:file/')) {
    throw new Error(`Unsafe Excalidraw ref path (must start with ref:file/): ${refString}`)
  }
  const rel = refString.slice('ref:file/'.length)
  if (!rel || isAbsolute(rel) || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) {
    throw new Error(`Unsafe Excalidraw ref path (absolute or empty): ${refString}`)
  }
  const segments = rel.split('/')
  if (segments.some((seg) => seg === '' || seg === '..' || seg === '.')) {
    throw new Error(`Unsafe Excalidraw ref path (traversal): ${refString}`)
  }

  for (const root of mediaRoots) {
    const baseDir = resolve(root, 'static', 'file')
    const candidate = resolve(baseDir, rel)
    if (!candidate.startsWith(baseDir + sep)) {
      throw new Error(`Unsafe Excalidraw ref path (escapes static/file): ${refString}`)
    }
    if (!existsSync(candidate)) continue
    const realRoot = realpathSync(root)
    const realFileDir = realpathSync(baseDir)
    if (realFileDir !== join(realRoot, 'static', 'file')) {
      throw new Error(`Unsafe Excalidraw ref path (directory symlink mismatch): ${refString}`)
    }
    const realCandidate = realpathSync(candidate)
    if (!realCandidate.startsWith(realFileDir + sep)) {
      throw new Error(`Unsafe Excalidraw ref path (symlink escape): ${refString}`)
    }
    return JSON.parse(readFileSync(realCandidate, 'utf8'))
  }
  return null
}

function parseTextStyle(raw) {
  if (!raw) return { ok: true, props: {} }
  if (typeof raw !== 'string') return { ok: false, reason: 'Invalid style value' }
  const props = {}
  for (const part of raw.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const colon = trimmed.indexOf(':')
    if (colon < 1) return { ok: false, reason: `Malformed style declaration: ${trimmed}` }
    const name = trimmed.slice(0, colon).trim().toLowerCase()
    const value = trimmed.slice(colon + 1).trim()
    if (name === 'color') {
      if (!value || value.toLowerCase() === 'inherit') continue
      if (!isSafeCssColor(value)) return { ok: false, reason: `Unsupported color value: ${value}` }
      props.color = value
    } else if (name === 'background-color') {
      if (!value || value.toLowerCase() === 'transparent' || value.toLowerCase() === 'inherit') continue
      if (!isSafeCssColor(value)) return { ok: false, reason: `Unsupported background-color value: ${value}` }
      props.backgroundColor = value
    } else {
      return { ok: false, reason: `Unsupported style property: ${name}` }
    }
  }
  return { ok: true, props }
}

function mapTextAlign(format) {
  if (format === 'center' || format === 'right' || format === 'justify') return format
  if (format === 'end') return 'right'
  return undefined
}

// Stray carriage returns (Windows paste) render as collapsed whitespace in Haklex but as line
// breaks in Suzuri's pre-wrap text: drop them at block edges and next to line breaks, else a space.
function tidy(children) {
  const text = (node) => typeof node?.text === 'string' ? node.text : null
  return children.map((node, i) => {
    let value = text(node)
    if (value === null || !value.includes('\r')) return node
    if (i === 0 || text(children[i - 1])?.endsWith('\n')) value = value.replace(/^\r+/, '')
    if (i === children.length - 1 || text(children[i + 1])?.startsWith('\n')) value = value.replace(/\r+$/, '')
    return { ...node, text: value.replace(/\r+(?=\n)|(?<=\n)\r+/g, '').replace(/\r+/g, ' ') }
  })
}
// The site collapses a final line break; the editor shows it as an extra empty line.
function dropFinalBreak(children) {
  const last = children.at(-1)
  if (typeof last?.text !== 'string' || !last.text.endsWith('\n')) return children
  const text = last.text.slice(0, -1)
  return text || children.length === 1 ? [...children.slice(0, -1), { ...last, text }] : children.slice(0, -1)
}
const element = (type, children, props) => ({ type, ...props, children: children.length ? ['paragraph', 'heading'].includes(type) ? dropFinalBreak(tidy(children)) : tidy(children) : [leaf()] })
const inlineTypes = new Set(['link', 'inlineEquation', 'footnoteReference', 'ruby', 'tag', 'mention', 'authorNote', 'date'])
const inline = (n) => Object.hasOwn(n, 'text') || inlineTypes.has(n.type)
const optional = (props) => Object.fromEntries(Object.entries(props).filter(([, value]) => value != null && value !== ''))
// Suzuri's language menu only names full ids; aliases would show raw in the editor but not on the site.
const languageIds = { ts: 'typescript', js: 'javascript', text: 'plaintext' }
const codeTextTypes = new Set(['text', 'code-highlight', 'tab'])
// An untouched blank line: no marks, inline elements or list marker that would carry meaning.
const isBlankProse = (block) => ['paragraph', 'heading'].includes(block.type) && !block.listType &&
  block.children.every((child) => Object.keys(child).length === 1 && typeof child.text === 'string' && !child.text.trim())
const isInlineTab = (node) => node?.type === 'tab' && node.text === '\t' && !node.panels && !node.tabs

function applySpoilerMark(nodes) {
  return nodes.map((node) => {
    if (Object.hasOwn(node, 'text')) return { ...node, spoiler: true }
    if (Array.isArray(node.children)) return { ...node, children: applySpoilerMark(node.children) }
    return node
  })
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

// Some legacy articles wrap whole sections in a paragraph. Lift each block in
// source order and wrap only the inline runs before and after it.
function wrapRuns(nodes, type = 'paragraph', props) {
  if (!nodes.length) return [element(type, [], props)]
  const blocks = []
  let run = []
  for (const node of nodes) {
    if (inline(node)) run.push(node)
    else {
      if (run.length) blocks.push(element(type, run, props))
      run = []
      blocks.push(node)
    }
  }
  if (run.length) blocks.push(element(type, run, props))
  return blocks
}

function isFullySpoilerLink(node) {
  if (node?.type !== 'link' || !Array.isArray(node.children)) return false
  let hasNonBlankLeaf = false
  const check = (item) => {
    if (!item || typeof item !== 'object') return true
    if (typeof item.text === 'string') {
      if (item.text.trim() !== '') {
        hasNonBlankLeaf = true
        return Boolean(item.spoiler)
      }
      return true
    }
    return Array.isArray(item.children) ? item.children.every(check) : false
  }
  return node.children.every(check) && hasNonBlankLeaf
}

function plainInlineText(nodes) {
  return nodes
    .map((node) => {
      if (typeof node?.text === 'string') return node.text
      if (Array.isArray(node?.children)) return plainInlineText(node.children)
      return ''
    })
    .join('')
    .trim()
}

function sanitizeInlineForPublicText(children) {
  const out = []
  let prevMasked = false
  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'authorNote') continue
    if (typeof raw.text === 'string') {
      if (raw.spoiler) {
        if (!prevMasked) {
          out.push({ text: SPOILER_MASK })
          prevMasked = true
        }
        continue
      }
      prevMasked = false
      const copy = { ...raw }
      delete copy.spoiler
      delete copy.color
      delete copy.backgroundColor
      out.push(copy)
      continue
    }
    if (isFullySpoilerLink(raw)) {
      if (!prevMasked) {
        out.push({ text: SPOILER_MASK })
        prevMasked = true
      }
      continue
    }
    prevMasked = false
    if (raw.type === 'ruby') {
      out.push(...sanitizeInlineForPublicText(Array.isArray(raw.children) ? raw.children : []))
      continue
    }
    if (raw.type === 'tag') {
      const value = typeof raw.value === 'string' ? raw.value.trim() : ''
      if (value) out.push({ text: `#${value}` })
      continue
    }
    if (raw.type === 'mention') {
      const label =
        (typeof raw.label === 'string' && raw.label.trim()) ||
        (typeof raw.ref === 'string' && raw.ref.trim()) ||
        ''
      if (label) out.push({ text: `@${label}` })
      continue
    }
    if (raw.type === 'date') {
      const value = typeof raw.date === 'string' ? raw.date.trim() : ''
      if (value) out.push({ text: value })
      continue
    }
    if (raw.type === 'inlineEquation') {
      const latex = typeof raw.latex === 'string' ? raw.latex.trim() : ''
      if (latex) out.push({ text: latex, code: true })
      continue
    }
    if (raw.type === 'footnoteReference') continue
    if (Array.isArray(raw.children)) {
      const cleaned = sanitizeInlineForPublicText(raw.children)
      out.push({ ...raw, children: cleaned.length ? cleaned : [leaf()] })
      continue
    }
    out.push({ ...raw })
  }
  return out
}

function sanitizeCodeBlockChildrenForPublicText(children) {
  const out = []
  let prevMasked = false
  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'authorNote') continue
    if (typeof raw.text === 'string') {
      if (raw.spoiler) {
        if (!prevMasked) {
          out.push({ text: SPOILER_MASK })
          prevMasked = true
        }
        continue
      }
      prevMasked = false
      const copy = { ...raw }
      delete copy.spoiler
      out.push(copy)
      continue
    }
    prevMasked = false
    const copy = structuredClone(raw)
    if (Array.isArray(raw.children)) {
      copy.children = sanitizeCodeBlockChildrenForPublicText(raw.children)
    }
    out.push(copy)
  }
  return out.length ? out : [leaf()]
}

function sanitizeCodeBlockForPublicText(node) {
  const copy = structuredClone(node)
  if (Array.isArray(node.children)) {
    const cleaned = sanitizeCodeBlockChildrenForPublicText(node.children)
    copy.children = cleaned.every((item) => typeof item.text === 'string')
      ? [{ text: cleaned.map((item) => item.text).join('') }]
      : cleaned
  }
  if (Array.isArray(node.caption)) {
    copy.caption = sanitizeInlineForPublicText(node.caption)
  }
  return copy
}

function sanitizeBlockForPublicText(node) {
  if (!node || typeof node !== 'object') return []
  if (node.type === 'authorNote' || node.type === 'toc' || node.type === 'excalidraw') return []
  if (node.type === 'codeBlock') {
    return [sanitizeCodeBlockForPublicText(node)]
  }
  if (node.type === 'image') {
    const clean = { type: 'image', url: node.url, children: [leaf()] }
    if (typeof node.alt === 'string' && node.alt) clean.alt = node.alt
    return [clean]
  }
  if (node.type === 'callout') {
    return sanitizeBlocksForPublicText(Array.isArray(node.children) ? node.children : [])
  }
  if (node.type === 'details') {
    const rawChildren = Array.isArray(node.children) ? node.children : []
    const out = []
    for (const child of rawChildren) {
      if (child?.type === 'summary') {
        const text = plainInlineText(sanitizeInlineForPublicText(Array.isArray(child.children) ? child.children : []))
        if (text) out.push({ type: 'paragraph', children: [{ text, bold: true }] })
      } else {
        out.push(...sanitizeBlockForPublicText(child))
      }
    }
    return out
  }
  if (node.type === 'columnGroup') {
    const out = []
    for (const col of Array.isArray(node.children) ? node.children : []) {
      if (col && typeof col === 'object' && Array.isArray(col.children)) {
        out.push(...sanitizeBlocksForPublicText(col.children))
      }
    }
    return out
  }
  if (node.type === 'gallery') {
    const items = Array.isArray(node.items) ? node.items : []
    return items
      .filter((item) => item && typeof item === 'object' && typeof item.url === 'string' && item.url)
      .map((item) => ({
        type: 'image',
        url: item.url,
        ...(typeof item.alt === 'string' && item.alt ? { alt: item.alt } : {}),
        children: [leaf()],
      }))
  }
  if (node.type === 'linkCard') {
    const url = typeof node.url === 'string' ? node.url.trim() : ''
    if (!url) return []
    const label = (typeof node.title === 'string' && node.title.trim()) || url
    const desc = typeof node.description === 'string' ? node.description.trim() : ''
    const link = { type: 'link', url, children: [{ text: label }] }
    return [{ type: 'paragraph', children: desc ? [link, { text: ` — ${desc}` }] : [link] }]
  }
  if (node.type === 'livePhoto') {
    const cover = typeof node.url === 'string' ? node.url.trim() : ''
    if (!cover) return []
    return [{ type: 'image', url: cover, ...(typeof node.alt === 'string' && node.alt ? { alt: node.alt } : {}), children: [leaf()] }]
  }
  if (node.type === 'video' || node.type === 'audio' || node.type === 'mediaEmbed') {
    const url = typeof node.url === 'string' ? node.url.trim() : ''
    if (!url) return []
    const caption = plainInlineText(Array.isArray(node.children) ? node.children : [])
    return [{ type: 'paragraph', children: [{ type: 'link', url, children: [{ text: caption || url }] }] }]
  }
  if (node.type === 'equation') {
    const latex = typeof node.latex === 'string' ? node.latex : ''
    return latex ? [{ type: 'codeBlock', language: 'latex', children: [{ text: latex }] }] : []
  }
  if (node.type === 'footnoteDefinition') {
    return sanitizeBlocksForPublicText(Array.isArray(node.children) ? node.children : [])
  }
  if (node.type === 'horizontalRule') {
    return [{ ...node }]
  }
  if (node.type === 'paragraph' || node.type === 'heading') {
    const cleaned = sanitizeInlineForPublicText(Array.isArray(node.children) ? node.children : [])
    const copy = { ...node, children: cleaned.length ? cleaned : [leaf()] }
    delete copy.textAlign
    return [copy]
  }
  if (node.type === 'blockquote') {
    const inner = sanitizeBlocksForPublicText(Array.isArray(node.children) ? node.children : [])
    return [{ type: 'blockquote', children: inner.length ? inner : [{ type: 'paragraph', children: [leaf()] }] }]
  }
  if (node.type === 'table' || node.type === 'tableRow' || node.type === 'tableCell') {
    const inner = (Array.isArray(node.children) ? node.children : []).flatMap(sanitizeBlockForPublicText)
    const copy = { ...node, children: inner.length ? inner : [leaf()] }
    if (node.type === 'tableCell') delete copy.backgroundColor
    return [copy]
  }
  if (Array.isArray(node.children)) {
    const inner = sanitizeBlocksForPublicText(node.children)
    return [{ ...node, children: inner.length ? inner : [leaf()] }]
  }
  return [{ ...node }]
}

function sanitizeBlocksForPublicText(blocks) {
  return blocks.flatMap(sanitizeBlockForPublicText)
}

/**
 * Mirrors Core FM-1 public text projection (`apps/core/src/utils/plate-content.util.ts`):
 * strips `authorNote`, masks `spoiler` leaves and fully-spoilered links to `■■■`, and flattens
 * custom MDX blocks to clean Markdown-safe nodes before calling `toMarkdown()`.
 */
export function sanitizePlateForPublicText(envelope) {
  const children = sanitizeBlocksForPublicText(Array.isArray(envelope?.document?.children) ? envelope.document.children : [])
  return createEnvelope({ children: children.length ? children : [{ type: 'paragraph', children: [leaf()] }] })
}

export function lexicalToPlate(lexicalJsonString, options = {}) {
  const report = { status: 'blocked', before: Object.create(null), after: Object.create(null), unsupported: [], warnings: [] }
  const blocked = { envelope: null, report }
  const reject = (node, path, reason) => report.unsupported.push({ type: node?.type ?? '(missing)', path, reason })
  const warn = (path, message) => report.warnings.push(`${path}: ${message}`)
  const mediaRoots = options.mediaRoots ?? defaultMediaRoots()

  // Inventory first, even inside blocked subtrees. A drawing's internal scene
  // is opaque; only children and nested Lexical editor states are documents.
  function inspect(node, path, inCode = false) {
    const type = node?.type
    report.before[type ?? '(missing)'] = (report.before[type ?? '(missing)'] ?? 0) + 1
    if (!Object.hasOwn(fields, type)) reject(node, path, 'Unsupported Lexical node')
    else {
      const allowed = fields[type].split(' ')
      for (const [key, value] of Object.entries(node)) {
        if (!metadata.has(key) && !allowed.includes(key) && value != null && value !== '' && value !== false)
          reject(node, path, `Unsupported field: ${key}`)
      }
      // Code is plain text: presentation on its leaves has nothing to map to and never blocks.
      if (inCode && codeTextTypes.has(type)) {
        if (node.format || node.style) warn(path, 'Inline formatting inside code flattened to plain text')
        return
      }
      if (node.direction === 'rtl') reject(node, path, 'Unsupported writing direction: rtl')
      const align = typeof node.format === 'string' && node.format
      if (align) {
        if (['left', 'start'].includes(align)) warn(path, `Default ${align} alignment dropped`)
        else if (['center', 'right', 'end', 'justify'].includes(align)) {
          if (!alignableTypes.has(type)) reject(node, path, `Unsupported alignment ${align} on ${type}`)
        } else {
          reject(node, path, `Unsupported alignment: ${align}`)
        }
      }
      if (node.style) {
        if (type === 'text' || type === 'code-highlight' || isInlineTab(node)) {
          const parsed = parseTextStyle(node.style)
          if (!parsed.ok) reject(node, path, parsed.reason)
        } else {
          reject(node, path, 'Unsupported style on non-text node')
        }
      }
      if (node.textStyle) {
        if (type === 'paragraph' || type === 'heading') {
          const parsed = parseTextStyle(node.textStyle)
          if (!parsed.ok) reject(node, path, parsed.reason)
          else warn(path, 'Cursor textStyle on block container dropped')
        } else {
          reject(node, path, 'Unsupported textStyle')
        }
      }
      if (node.indent && !['listitem', 'paragraph', 'heading'].includes(type)) reject(node, path, 'Unsupported indent')
      if (node.version != null && node.version !== 1) reject(node, path, 'Unknown node version')
      // TagNode and CommentNode extend Lexical TextNode and serialize token/segmented mode & detail.
      const textTokenNode = type === 'tag' || type === 'comment'
      if ((node.mode && node.mode !== 'normal' && !textTokenNode) || (node.detail && type !== 'tab' && !textTokenNode))
        reject(node, path, 'Unsupported text behavior')
      if (node.$) {
        if (Object.keys(node.$).some((key) => key !== 'blockId' && !(key === 'mdListMarker' && type === 'list')))
          reject(node, path, 'Unknown Lexical node state')
        if (node.$.blockId) warn(path, 'Lexical blockId has no Suzuri property')
        if (node.$.mdListMarker) warn(path, `Markdown list marker ${node.$.mdListMarker} (mdListMarker) dropped`)
      }
      if (type === 'tablecell' && node.width != null && node.width !== '' && !parseTableCellWidth(node.width).ok) {
        reject(node, path, `Invalid tablecell width: ${JSON.stringify(node.width)}`)
      }
      if (['text', 'tab', 'code-highlight'].includes(type) && node.format != null) {
        const mask = node.format
        if (!Number.isSafeInteger(mask) || mask < 0 || mask > 255 || (mask & ~supportedMask)) {
          const names = Object.keys(TEXT_TYPE_TO_FORMAT).filter((mark) => !supportedMarks.includes(mark) && (mask & TEXT_TYPE_TO_FORMAT[mark]))
          reject(node, path, `Unsupported text format ${mask} (${names.join(', ')})`)
        } else if ((mask & TEXT_TYPE_TO_FORMAT.subscript) && (mask & TEXT_TYPE_TO_FORMAT.superscript)) {
          reject(node, path, 'Conflicting subscript and superscript marks')
        }
      }
    }
    if (Array.isArray(node?.children)) node.children.forEach((child, i) => inspect(child, `${path}.children[${i}]`, inCode || type === 'code'))
    function nested(value, at) {
      if (!value || typeof value !== 'object') return
      if (Object.hasOwn(value, 'root')) inspect(value.root, `${at}.root`)
      else if (Array.isArray(value)) value.forEach((item, i) => nested(item, `${at}[${i}]`))
      else for (const [key, child] of Object.entries(value)) nested(child, `${at}.${key}`)
    }
    for (const key of ['content', 'caption', 'tabs', 'panels', 'cells', 'definitions']) nested(node?.[key], `${path}.${key}`)
  }

  function convert(node, path, depth = 0) {
    const children = () => {
      requireValue(Array.isArray(node.children), `${path}: missing children`)
      return node.children.flatMap((child, i) => convert(child, `${path}.children[${i}]`, depth))
    }
    function document(state, at) {
      if (state?.editorState) return document(state.editorState, `${at}.editorState`)
      requireValue(state?.root?.type === 'root', `${at}: expected nested editor state`)
      return convert(state.root, `${at}.root`)
    }
    function caption(state, at) {
      if (typeof state === 'string') return [leaf(state)]
      const blocks = document(state, at)
      requireValue(blocks.every((block) => block.type === 'paragraph' && Object.keys(block).length === 2), `${at}: only plain paragraph containers fit inline content`)
      if (blocks.length > 1) warn(at, 'Paragraph boundaries represented by blank lines')
      return blocks.flatMap((p, i) => i ? [leaf('\n\n'), ...p.children] : p.children)
    }
    // Pasting a chat-style code card leaves its language label as text in front of a nested code node.
    function codeSource(code, at) {
      requireValue(Array.isArray(code.children), `${at}: missing children`)
      const [label, inner] = code.children
      if (code.children.length === 2 && label.type === 'text' && inner.type === 'code' && !code.language && /^[\w+#.-]+$/.test(label.text)) {
        warn(at, `Pasted code label "${label.text}" became the code block language`)
        return { ...codeSource(inner, `${at}.children[1]`), language: inner.language || label.text }
      }
      return {
        language: code.language,
        text: code.children.map((child, i) => {
          if (child.type === 'linebreak') return '\n'
          requireValue(codeTextTypes.has(child.type) && typeof child.text === 'string', `${at}.children[${i}]: code contains ${child.type}, not plain text`)
          return child.text
        }).join(''),
      }
    }
    switch (node.type) {
      case 'root': {
        const blocks = wrapRuns(children())
        while (path === '$.root' && blocks.length > 1 && isBlankProse(blocks[0])) {
          warn(path, `Leading empty ${blocks.shift().type} trimmed`)
        }
        return blocks
      }
      case 'paragraph':
      case 'heading': {
        const textAlign = typeof node.format === 'string' ? mapTextAlign(node.format) : undefined
        const props = optional({ indent: node.indent || undefined, textAlign })
        if (node.type === 'heading') {
          requireValue(/^h[1-6]$/.test(node.tag), `${path}: invalid heading level`)
          props.level = Number(node.tag[1])
        }
        return wrapRuns(children(), node.type, props)
      }
      case 'linebreak': return leaf('\n')
      case 'text':
      case 'code-highlight': {
        requireValue(typeof node.text === 'string', `${path}: missing text`)
        const styleProps = parseTextStyle(node.style).props
        const script = (node.format & TEXT_TYPE_TO_FORMAT.subscript)
          ? 'sub'
          : (node.format & TEXT_TYPE_TO_FORMAT.superscript)
            ? 'sup'
            : undefined
        return {
          text: node.text,
          ...Object.fromEntries(booleanMarks.filter((key) => node.format & TEXT_TYPE_TO_FORMAT[key]).map((key) => [key, true])),
          ...(script ? { script } : {}),
          ...styleProps,
        }
      }
      case 'quote': return element('blockquote', wrapRuns(children()))
      case 'list': {
        requireValue(Object.hasOwn(listTypes, node.listType) && Array.isArray(node.children) && node.children.length, `${path}: invalid list`)
        const listType = listTypes[node.listType]
        const blocks = []
        let first = true
        let ordinal = node.start ?? 1
        node.children.forEach((item, i) => {
          const at = `${path}.children[${i}]`
          requireValue(item.type === 'listitem' && Array.isArray(item.children), `${at}: expected listitem`)
          let run = []
          let nested = false
          let marked = false
          const flush = () => {
            // Suzuri keeps list items as flat paragraphs: text after a code block continues the item, unnumbered.
            if (marked) {
              blocks.push(element('paragraph', run, { indent: depth + 1 }))
              run = []
              return
            }
            const props = { listType, listId: path, indent: depth + 1 }
            if (listType === 'numbered') {
              if (first && node.start != null && item.value != null && node.start !== item.value)
                throw new Error(`${at}: conflicting list start and first item value`)
              if (first && ordinal !== 1) props.listStart = ordinal
              if (item.value != null && item.value !== ordinal) props.listRestart = item.value
              ordinal = (item.value ?? ordinal) + 1
            }
            if (listType === 'task') props.checked = item.checked ?? false
            blocks.push(element('paragraph', run, props))
            first = false
            marked = true
            run = []
          }
          item.children.forEach((child, j) => {
            const childPath = `${at}.children[${j}]`
            if (child.type === 'list') {
              if (run.length) flush()
              nested = true
              blocks.push(...convert(child, childPath, depth + 1))
            } else {
              requireValue(!nested, `${childPath}: text after a nested list cannot share its parent item`)
              for (const value of [convert(child, childPath)].flat()) {
                if (inline(value)) {
                  run.push(value)
                  continue
                }
                requireValue(value.type === 'codeBlock', `${childPath}: list item contains block content`)
                warn(childPath, 'Code block inside a list item moved below its text')
                if (run.length || !marked) flush()
                blocks.push(value)
              }
            }
          })
          if (run.length || !item.children.length) flush()
        })
        return blocks
      }
      case 'horizontalrule': return element('horizontalRule', [])
      case 'link':
      case 'autolink':
        if (node.isUnlinked) return children()
        // noopener is implied by modern browsers; noreferrer is the default of Lexical $toggleLink, not author intent.
        requireValue(!node.title && (!node.rel || ['noopener', 'noreferrer', 'noopener noreferrer'].includes(node.rel) && (!node.target || node.target === '_blank')), `${path}: link title or rel cannot be preserved`)
        if (node.rel) warn(path, `Link rel=${node.rel} has no Suzuri property`)
        return element('link', children(), optional({ url: node.url, target: node.target }))
      case 'code':
      case 'code-block': {
        const source = node.type === 'code' ? codeSource(node, path) : { text: node.code, language: node.language }
        requireValue(typeof source.text === 'string', `${path}: missing code`)
        // A final newline is an empty last line in the editor and invisible on the site.
        const text = source.text.replace(/\n+$/, '')
        if (text !== source.text) warn(path, 'Trailing newline at the end of the code block trimmed')
        return element('codeBlock', [leaf(text)], optional({ language: languageIds[source.language] ?? source.language }))
      }
      case 'table': return element('table', children(), optional({ columnWidths: deriveTableColumnWidths(node, path, warn) }))
      case 'tablerow': return element('tableRow', children(), optional({ height: node.height }))
      case 'tablecell':
        requireValue([undefined, 0, 1, 2, 3].includes(node.headerState), `${path}: invalid headerState`)
        requireValue(parseTableCellWidth(node.width).ok, `${path}: invalid tablecell width`)
        if (node.headerState > 1) warn(path, 'Column/combined header mapped to header=true')
        return element('tableCell', wrapRuns(children()), optional({ header: node.headerState ? true : undefined, colSpan: node.colSpan, rowSpan: node.rowSpan, backgroundColor: node.backgroundColor }))
      case 'image':
      case 'live-photo': {
        const live = node.type === 'live-photo'
        requireValue(typeof node.src === 'string' && node.src && (!live || (typeof node.videoSrc === 'string' && node.videoSrc)), `${path}: missing media URL`)
        const textAlign = typeof node.format === 'string' ? mapTextAlign(node.format) : undefined
        return element(live ? 'livePhoto' : 'image', caption(node.caption ?? '', `${path}.caption`), optional({
          url: node.src, videoUrl: live ? node.videoSrc : undefined, alt: node.altText, thumbhash: node.thumbhash,
          width: node.width || undefined, naturalWidth: typeof node.width === 'number' && node.width || undefined,
          naturalHeight: node.height || undefined, align: node.align, textAlign,
        }))
      }
      case 'banner':
      case 'alert-quote': {
        const rawVariant = node.alertType ?? node.bannerType ?? 'note'
        requireValue(Object.hasOwn(calloutVariants, rawVariant) && node.content != null, `${path}: invalid callout`)
        const blocks = typeof node.content === 'string'
          ? [element('paragraph', [leaf(node.content)])]
          : document(node.content, `${path}.content`)
        return element('callout', blocks, { variant: calloutVariants[rawVariant], icon: icons[rawVariant] })
      }
      case 'katex-block':
      case 'katex-inline':
        requireValue(typeof node.equation === 'string', `${path}: missing equation`)
        return element(node.type === 'katex-inline' ? 'inlineEquation' : 'equation', [], { latex: node.equation })
      case 'tab':
      case 'tabs': {
        const key = node.panels ? 'panels' : 'tabs'
        if (isInlineTab(node)) return convert({ ...node, type: 'text' }, path)
        requireValue(Array.isArray(node[key]) && node[key].length && node.text == null && !(node.panels && node.tabs), `${path}: unrecognized tab representation`)
        warn(path, 'Tab panels expanded to h4 heading sections (tabs removed in Suzuri@921d360)')
        return node[key].flatMap((panel, i) => {
          const at = `${path}.${key}[${i}]`
          requireValue(typeof panel.label === 'string' && panel.label.trim(), `${at}: missing panel label`)
          requireValue(Object.keys(panel).every((k) => ['id', 'label', 'content'].includes(k)), `${at}: unrecognized panel fields`)
          return [element('heading', [leaf(panel.label.trim())], { level: 4 }), ...document(panel.content, `${at}.content`)]
        })
      }
      case 'link-card': {
        requireValue(typeof node.url === 'string' && (node.description == null || typeof node.description === 'string'), `${path}: invalid link-card`)
        requireValue(node.image == null || node.image === '' || isSafeLinkCardAssetUrl(node.image), `${path}: invalid link-card image URL`)
        requireValue(node.favicon == null || node.favicon === '' || isSafeLinkCardAssetUrl(node.favicon), `${path}: invalid link-card favicon URL`)
        const title = typeof node.title === 'string' && node.title.trim() ? node.title.trim() : getLinkCardHostname(node.url)
        const siteName = typeof node.siteName === 'string' && node.siteName.trim()
          ? node.siteName.trim()
          : (typeof node.source === 'string' && node.source.trim() && !['custom', 'generic', 'self', 'unknown'].includes(node.source.trim().toLowerCase()) ? node.source.trim() : undefined)
        return element('linkCard', [], optional({
          url: node.url,
          title,
          description: node.description,
          image: node.image,
          favicon: node.favicon,
          siteName,
        }))
      }
      case 'details': {
        requireValue(node.summary == null || typeof node.summary === 'string', `${path}: invalid details summary`)
        if (node.open === true) warn(path, 'Details open=true state not preserved in Suzuri (defaults to collapsed)')
        const summary = element('summary', [leaf(node.summary ?? '')])
        const body = wrapRuns(children())
        return element('details', [summary, ...body])
      }
      case 'footnote': {
        const ref = node.identifier ?? node.ref
        requireValue(typeof ref === 'string' && ref.trim(), `${path}: missing footnote identifier`)
        return element('footnoteReference', [], { ref: ref.trim() })
      }
      case 'footnote-section': {
        requireValue(node.definitions && typeof node.definitions === 'object' && !Array.isArray(node.definitions), `${path}: invalid footnote-section definitions`)
        return Object.entries(node.definitions).map(([ref, def]) => {
          requireValue(ref.trim(), `${path}: empty footnote ref`)
          let blocks
          if (typeof def === 'string') {
            const parts = def.split(/\n{2,}/).filter((p, i, arr) => arr.length === 1 || p.length > 0)
            blocks = parts.map((part) => element('paragraph', [leaf(part)]))
          } else if (def && typeof def === 'object') {
            blocks = document(def, `${path}.definitions.${ref}`)
          } else {
            throw new Error(`${path}.definitions.${ref}: invalid footnote definition`)
          }
          return element('footnoteDefinition', blocks, { ref: ref.trim() })
        })
      }
      case 'grid-container': {
        requireValue(Array.isArray(node.cells) && node.cells.length > 0, `${path}: grid-container requires cells`)
        if (node.gap != null && String(node.gap) !== '16px' && node.gap !== 16) {
          warn(path, `Grid gap ${node.gap} has no Suzuri property`)
        }
        const cellBlocks = node.cells.map((cell, i) => document(cell, `${path}.cells[${i}]`))
        if (cellBlocks.length === 1) {
          warn(path, 'Single-cell grid-container unwrapped')
          return cellBlocks[0]
        }
        const rawCols = node.cols != null ? Number(node.cols) : cellBlocks.length
        requireValue(Number.isInteger(rawCols) && rawCols >= 1, `${path}: invalid grid-container cols`)
        if (rawCols === 1) return cellBlocks.flat()
        const colsPerRow = Math.min(4, Math.max(2, rawCols))
        const groups = []
        for (let i = 0; i < cellBlocks.length; i += colsPerRow) {
          const rawSlice = cellBlocks.slice(i, i + colsPerRow)
          if (rawSlice.length === 1) rawSlice.push([element('paragraph', [])])
          const width = `${Math.round((100 / rawSlice.length) * 100) / 100}%`
          const slice = rawSlice.map((blocks) => element('column', blocks, { width }))
          groups.push(element('columnGroup', slice))
        }
        return groups.length === 1 ? groups[0] : groups
      }
      case 'gallery': {
        const rawItems = node.items ?? node.images
        requireValue(Array.isArray(rawItems), `${path}: gallery requires images/items array`)
        const layout = node.layout ?? 'grid'
        requireValue(SUZURI_GALLERY_LAYOUTS.includes(layout), `${path}: unsupported gallery layout ${layout}`)
        const columns = node.columns != null ? Number(node.columns) : undefined
        requireValue(columns === undefined || [2, 3, 4].includes(columns), `${path}: gallery columns must be 2, 3, or 4`)
        const allowedItemKeys = new Set(['src', 'url', 'alt', 'altText', 'caption', 'width', 'height', 'thumbhash'])
        const items = rawItems.map((item, i) => {
          const at = `${path}.items[${i}]`
          requireValue(isPlainObject(item), `${at}: invalid gallery item`)
          for (const [k, v] of Object.entries(item)) {
            if (!allowedItemKeys.has(k) && v != null && v !== '') throw new Error(`${at}: unsupported gallery item field ${k}`)
          }
          const url = item.url ?? item.src
          requireValue(isSafeMediaImageUrl(url), `${at}: invalid gallery image URL`)
          const alt = item.alt ?? item.altText
          requireValue(alt == null || typeof alt === 'string', `${at}: invalid gallery alt`)
          requireValue(item.caption == null || typeof item.caption === 'string', `${at}: invalid gallery caption`)
          requireValue(item.thumbhash == null || typeof item.thumbhash === 'string', `${at}: invalid gallery thumbhash`)
          return {
            url,
            ...optional({
              alt,
              caption: item.caption,
              width: isPositiveNumber(item.width) ? item.width : undefined,
              height: isPositiveNumber(item.height) ? item.height : undefined,
              thumbhash: item.thumbhash,
            }),
          }
        })
        return element('gallery', [], { layout, ...(columns !== undefined ? { columns } : {}), items })
      }
      case 'mermaid': {
        const code = node.diagram ?? node.code
        requireValue(typeof code === 'string', `${path}: missing mermaid diagram`)
        requireValue(node.caption == null || typeof node.caption === 'string', `${path}: invalid mermaid caption`)
        if (node.caption) warn(path, 'Mermaid caption has no Plate 54 codeBlock property')
        return element('codeBlock', [leaf(code)], { language: 'mermaid' })
      }
      case 'excalidraw': {
        let raw = node.data
        if (raw == null) {
          if (typeof node.snapshot === 'string') {
            const trimmed = node.snapshot.trim()
            if (!trimmed) raw = { elements: [], state: {} }
            else if (trimmed.startsWith('ref:')) {
              raw = options.resolveExcalidrawRef
                ? options.resolveExcalidrawRef(trimmed)
                : resolveExcalidrawRefFile(trimmed, mediaRoots)
              requireValue(raw != null, `${path}: unresolved Excalidraw ref ${trimmed}`)
            } else {
              raw = JSON.parse(trimmed)
            }
          } else if (isPlainObject(node.snapshot)) {
            raw = node.snapshot
          } else {
            throw new Error(`${path}: missing excalidraw data or snapshot`)
          }
        }
        requireValue(isPlainObject(raw), `${path}: excalidraw data must be an object`)
        const allowedDataKeys = new Set(['elements', 'state', 'appState', 'files', 'libraryItems', 'type', 'version', 'source'])
        for (const key of Object.keys(raw)) {
          requireValue(allowedDataKeys.has(key), `${path}: unsupported excalidraw data key ${key}`)
        }
        const elements = raw.elements ?? []
        const state = raw.state ?? raw.appState ?? {}
        requireValue(Array.isArray(elements) && isPlainObject(state), `${path}: invalid excalidraw scene data`)
        requireValue(raw.files === undefined || isPlainObject(raw.files), `${path}: invalid excalidraw files`)
        const data = {
          elements,
          state,
          ...(raw.files !== undefined ? { files: raw.files } : {}),
        }
        requireValue(node.previewUrl == null || node.previewUrl === '' || isSafeMediaImageUrl(node.previewUrl), `${path}: invalid excalidraw previewUrl`)
        requireValue(node.caption == null || typeof node.caption === 'string', `${path}: invalid excalidraw caption`)
        requireValue(node.height == null || (typeof node.height === 'number' && Number.isFinite(node.height) && node.height >= 120 && node.height <= 1200), `${path}: invalid excalidraw height`)
        if (node.previewUrl) warn(path, 'Excalidraw previewUrl has no Plate 54 property')
        if (node.caption) warn(path, 'Excalidraw caption has no Plate 54 property')
        if (node.height != null) warn(path, 'Excalidraw height has no Plate 54 property')
        return element('excalidraw', [], { data })
      }
      case 'video': {
        const url = node.url ?? node.src
        requireValue(isSafeMediaVideoUrl(url), `${path}: invalid video URL`)
        requireValue(node.poster == null || node.poster === '' || isSafeMediaImageUrl(node.poster), `${path}: invalid video poster URL`)
        requireValue(node.caption == null || typeof node.caption === 'string', `${path}: invalid video caption`)
        let width
        if (node.width != null && node.width !== '') {
          if (isValidVideoWidth(node.width)) width = node.width
          else warn(path, `Video width ${node.width} out of Suzuri range and dropped`)
        }
        if (node.poster) warn(path, 'Video poster has no Plate 54 property')
        if (node.height != null && node.height !== 0) {
          warn(path, 'Video height has no Suzuri property')
        }
        const parsed = parseEmbedUrl(url)
        const provider = parsed?.embedUrl ? parsed.provider : 'file'
        return element('video', node.caption ? [leaf(node.caption)] : [], { url, provider, ...optional({ width }) })
      }
      case 'audio': {
        const url = node.url ?? node.src
        requireValue(isSafeMediaAudioUrl(url), `${path}: invalid audio URL`)
        requireValue(node.title == null || typeof node.title === 'string', `${path}: invalid audio title`)
        requireValue(node.caption == null || typeof node.caption === 'string', `${path}: invalid audio caption`)
        const captionText = [node.title, node.caption]
          .filter((part) => typeof part === 'string' && part.trim())
          .map((part) => part.trim())
          .join(' — ')
        return element('audio', captionText ? [leaf(captionText)] : [], { url })
      }
      case 'embed': {
        requireValue(typeof node.url === 'string' && node.url.trim(), `${path}: missing embed URL`)
        const parsed = parseEmbedUrl(node.url)
        requireValue(parsed != null, `${path}: unsafe embed URL`)
        const rawSource = String(node.provider ?? node.source ?? '').trim().toLowerCase()
        const normalizedSource = embedProviderAliases[rawSource] ?? rawSource
        const provider = parsed.provider === 'tweet'
          ? 'twitter'
          : parsed.provider !== 'generic'
            ? parsed.provider
            : (normalizedSource === 'twitter' || SUZURI_EMBED_PROVIDERS.includes(normalizedSource) ? normalizedSource : 'generic')
        requireValue(node.title == null || typeof node.title === 'string', `${path}: invalid embed title`)
        requireValue(node.aspectRatio == null || node.aspectRatio === '' || isValidAspectRatio(node.aspectRatio), `${path}: invalid embed aspectRatio`)
        if (node.aspectRatio) warn(path, 'Embed aspectRatio has no Plate 54 mediaEmbed property')
        return element('mediaEmbed', node.title ? [leaf(node.title)] : [], {
          url: node.url,
          provider,
        })
      }
      case 'code-snippet': {
        requireValue(Array.isArray(node.files) && node.files.length > 0, `${path}: code-snippet requires non-empty files array`)
        const allowedFileKeys = new Set(['id', 'filename', 'name', 'label', 'language', 'lang', 'code'])
        warn(path, 'Code snippet files expanded to h4 heading + codeBlock sections')
        return node.files.flatMap((file, i) => {
          const at = `${path}.files[${i}]`
          requireValue(isPlainObject(file), `${at}: invalid code-snippet file`)
          for (const [k, v] of Object.entries(file)) {
            if (!allowedFileKeys.has(k) && v != null && v !== '') throw new Error(`${at}: unsupported code-snippet file field ${k}`)
          }
          const rawLabel = file.filename ?? file.name ?? file.label ?? `File ${i + 1}`
          requireValue(typeof rawLabel === 'string' && rawLabel.trim(), `${at}: missing code-snippet filename`)
          const code = file.code ?? ''
          requireValue(typeof code === 'string', `${at}: invalid code-snippet code`)
          const lang = file.language ?? file.lang
          requireValue(lang == null || typeof lang === 'string', `${at}: invalid code-snippet language`)
          return [
            element('heading', [leaf(rawLabel.trim())], { level: 4 }),
            element('codeBlock', [leaf(code)], optional({ language: lang?.trim() || undefined })),
          ]
        })
      }
      case 'spoiler': {
        const inner = children()
        requireValue(inner.every(inline), `${path}: spoiler contains block content`)
        return inner.length ? applySpoilerMark(inner) : [{ text: '', spoiler: true }]
      }
      case 'ruby': {
        const reading = node.ruby ?? node.reading
        requireValue(typeof reading === 'string' && reading.trim(), `${path}: missing ruby reading`)
        const inner = children()
        requireValue(inner.length > 0 && inner.every((c) => Object.hasOwn(c, 'text')), `${path}: ruby only supports inline text children`)
        return element('ruby', inner, { ruby: reading.trim() })
      }
      case 'tag': {
        const rawValue = node.value ?? node.label ?? node.text
        requireValue(typeof rawValue === 'string' && rawValue.trim(), `${path}: missing tag value`)
        requireValue(node.url == null || node.url === '' || isSafeNavigationUrl(node.url), `${path}: invalid tag URL`)
        if (node.tone && node.tone !== 'neutral') warn(path, `Tag tone ${node.tone} normalized to Plate 54 neutral tag`)
        return element('tag', [], { value: rawValue.trim(), ...optional({ url: node.url }) })
      }
      case 'mention': {
        const platform = typeof node.platform === 'string' && node.platform.trim() ? node.platform.trim() : undefined
        const handle = typeof node.handle === 'string' && node.handle.trim() ? node.handle.trim() : undefined
        const display = typeof node.displayName === 'string' && node.displayName.trim() ? node.displayName.trim() : undefined
        const rawRef = typeof node.ref === 'string' && node.ref.trim() ? node.ref.trim() : undefined
        const rawLabel = typeof node.label === 'string' && node.label.trim() ? node.label.trim() : undefined
        const rawValue = typeof node.value === 'string' && node.value.trim() ? node.value.trim() : undefined
        const ref = rawRef || (platform && handle ? `${platform}:${handle}` : (handle || rawValue || display))
        requireValue(Boolean(ref), `${path}: missing mention ref or handle`)
        const label = rawLabel || display || (platform && handle ? handle : undefined)
        if (node.url != null && node.url !== '') {
          requireValue(isSafeNavigationUrl(node.url), `${path}: invalid mention URL`)
          warn(path, 'Mention url has no Plate 54 property')
        }
        return element('mention', [], { ref, ...optional({ label: label && label !== ref ? label : undefined }) })
      }
      case 'comment': {
        const content = node.content ?? node.text
        requireValue(typeof content === 'string', `${path}: missing comment content`)
        return element('authorNote', [], { content })
      }
      default: throw new Error(`${path}: misplaced ${node.type}`)
    }
  }

  try {
    const state = JSON.parse(lexicalJsonString)
    requireValue(state?.root?.type === 'root', 'Expected Lexical root')
    inspect(state.root, '$.root')
    if (report.unsupported.length) return blocked
    const envelope = createEnvelope(convert(state.root, '$.root'))
    const result = validateDocument(JSON.stringify(envelope), { requireEnvelope: true })
    requireValue(result.ok, result.error)
    const identity = getSchemaIdentity()
    requireValue(
      result.envelope.schema.fingerprint === identity.fingerprint,
      `Schema fingerprint mismatch: ${result.envelope.schema.fingerprint} !== ${identity.fingerprint}`,
    )
    function count(node) {
      const type = node.type ?? 'text'
      report.after[type] = (report.after[type] ?? 0) + 1
      node.children?.forEach(count)
    }
    envelope.document.children.forEach(count)
    report.status = 'converted'
    return { envelope, report }
  } catch (error) {
    report.error = error.message
    return blocked
  }
}
