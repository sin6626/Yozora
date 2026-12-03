import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createHeadlessEditor } from '@lexical/headless'
import { allHeadlessNodes } from '@haklex/rich-headless'
import { $toProjectedMarkdown } from '../apps/core/src/utils/lexical-projection.util.ts'
import { complexDocData } from '../apps/core/test/src/modules/ai/complex-doc-data.ts'
import {
  collectMedia,
  createEnvelope,
  getSchemaIdentity,
  toMarkdown,
  validateDocument,
} from '../apps/core/node_modules/@suzuri/editor/dist/schema/index.js'
import { lexicalToPlate, sanitizePlateForPublicText } from './lib/lexical-to-plate.mjs'
import { computeContentHash, computePlateContentHash, migrateDatabase } from './migrate-lexical-to-plate.mjs'

const text = (value, format = 0, extra = {}) => ({ type: 'text', text: value, format, ...extra })
const para = (...children) => ({ type: 'paragraph', children })
const state = (...children) => ({ root: { type: 'root', children } })
const convert = (doc, options) => lexicalToPlate(JSON.stringify(doc), options)

function converted(doc, options) {
  const { envelope, report } = convert(doc, options)
  assert.equal(report.status, 'converted', JSON.stringify(report))
  const validation = validateDocument(JSON.stringify(envelope), { requireEnvelope: true })
  assert.ok(validation.ok, validation.error)
  assert.equal(envelope.schema.fingerprint, getSchemaIdentity().fingerprint)
  const result = toMarkdown(sanitizePlateForPublicText(envelope))
  assert.ok(result.ok, JSON.stringify(result.diagnostics))
  return { nodes: envelope.document.children, envelope, markdown: result.markdown, report }
}

// 1. Text marks (boolean + subscript/superscript) and color/backgroundColor
const booleanMarks = [[1, 'bold'], [2, 'italic'], [4, 'strikethrough'], [8, 'underline'], [16, 'code'], [128, 'highlight']]
for (const [bit, name] of booleanMarks) {
  const { nodes, markdown } = converted(state(para(text('word', bit))))
  assert.deepEqual(nodes[0].children, [{ text: 'word', [name]: true }])
  assert.match(markdown, /word/)
}
assert.deepEqual(converted(state(para(text('sub', 32)))).nodes[0].children, [{ text: 'sub', script: 'sub' }])
assert.deepEqual(converted(state(para(text('sup', 64)))).nodes[0].children, [{ text: 'sup', script: 'sup' }])
assert.equal(convert(state(para(text('both', 96)))).report.status, 'blocked', 'conflicting sub+sup blocked')
assert.equal(convert(state(para(text('lower', 256)))).report.status, 'blocked', 'unsupported lowercase bit blocked')
assert.deepEqual(converted(state(para(text('both', 3)))).nodes[0].children, [{ text: 'both', bold: true, italic: true }])

const colored = converted(state(para(text('关于我', 0, { style: 'color: #4b85e8; background-color: rgb(255, 240, 200)' }))))
assert.deepEqual(colored.nodes[0].children, [{ text: '关于我', color: '#4b85e8', backgroundColor: 'rgb(255, 240, 200)' }])
assert.equal(convert(state(para(text('bad', 0, { style: 'color: expression(alert(1))' })))).report.status, 'blocked')
assert.equal(convert(state(para(text('bad', 0, { style: 'font-size: 99px' })))).report.status, 'blocked')

// 2. Lists, tables, media, callouts
const item = (...children) => ({ type: 'listitem', children })
const list = (listType, children, extra) => ({ type: 'list', listType, children, ...extra })
const nested = list('number', [item(text('one')), item(list('check', [
  { ...item(text('done')), checked: true }, { ...item(text('later')), checked: false },
])), item(text('two'))], { start: 4 })
const lists = converted(state(nested, list('bullet', [item(text('other'))])))
assert.deepEqual(lists.nodes.map((n) => [n.listType, n.indent, n.listStart, n.checked]), [
  ['numbered', 1, 4, undefined], ['task', 2, undefined, true], ['task', 2, undefined, false],
  ['numbered', 1, undefined, undefined], ['bulleted', 1, undefined, undefined],
])
assert.equal(lists.nodes[0].listId, lists.nodes[3].listId)
assert.match(lists.markdown, /4\. one\n +\* \[x\] done\n +\* \[ \] later\n5\. two/)
const restarted = converted(state(list('number', [item(text('first')), { ...item(text('later')), value: 9 }])))
assert.equal(restarted.nodes[1].listRestart, 9)
assert.match(converted(state(para(text('a'), { type: 'linebreak' }, text('b')))).markdown, /a\\\nb/)

const cell = (s, props) => ({ type: 'tablecell', children: [para(text(s))], ...props })
const row = (...children) => ({ type: 'tablerow', children })
const table = { type: 'table', colWidths: [100, 200, 300], children: [
  row(cell('across', { headerState: 1, colSpan: 2 }), cell('down', { rowSpan: 2 })),
  row(cell('left'), cell('right')),
] }
const grid = converted(state(table))
assert.deepEqual(grid.nodes[0].columnWidths, [100, 200, 300])
assert.equal(grid.nodes[0].children[0].children[0].colSpan, 2)
assert.equal(grid.nodes[0].children[0].children[0].header, true)
assert.equal(grid.nodes[0].children[0].children[1].rowSpan, 2)
for (const value of ['across', 'down', 'left', 'right']) assert.ok(grid.markdown.includes(value))

// tablecell.width -> table.columnWidths (full, partial prefix, precedence, sparse/merged fallback, invalid fail-closed)
const fullCellWidths = converted(state({
  type: 'table',
  children: [
    row(cell('A', { headerState: 3, width: 257 }), cell('B', { headerState: 1, width: 243.5 }), cell('C', { headerState: 1, width: '180px' })),
    row(cell('1', { headerState: 2 }), cell('2'), cell('3')),
  ],
}))
assert.deepEqual(fullCellWidths.nodes[0].columnWidths, [257, 243.5, 180])

const partialCellWidths = converted(state({
  type: 'table',
  children: [
    row(cell('A', { headerState: 3, width: 257 }), cell('B', { headerState: 1, width: 243.5 }), cell('C', { headerState: 1 })),
    row(cell('1', { headerState: 2 }), cell('2'), cell('3')),
  ],
}))
assert.deepEqual(partialCellWidths.nodes[0].columnWidths, [257, 243.5])
assert.ok(partialCellWidths.report.warnings.some((w) => w.includes('Partial tablecell.width')))

const colWidthsPrecedence = converted(state({
  type: 'table',
  colWidths: [110, 220],
  children: [row(cell('A', { width: 300 }), cell('B', { width: 400 }))],
}))
assert.deepEqual(colWidthsPrecedence.nodes[0].columnWidths, [110, 220])
assert.ok(colWidthsPrecedence.report.warnings.some((w) => w.includes('takes precedence')))

const sparseCellWidths = converted(state({
  type: 'table',
  children: [row(cell('A'), cell('B', { width: 220 }))],
}))
assert.equal(sparseCellWidths.nodes[0].columnWidths, undefined)
assert.ok(sparseCellWidths.report.warnings.some((w) => w.includes('Sparse/merged tablecell.width')))

const mergedCellWidth = converted(state({
  type: 'table',
  children: [
    row(cell('AB', { colSpan: 2, width: 320 })),
    row(cell('A'), cell('B')),
  ],
}))
assert.equal(mergedCellWidth.nodes[0].columnWidths, undefined)
assert.ok(mergedCellWidth.report.warnings.some((w) => w.includes('Merged tablecell.width')))

for (const badWidth of [0, -50, 'NaN', '50%', 'auto', '0px', true, {}]) {
  const blockedWidth = convert(state({ type: 'table', children: [row(cell('A', { width: badWidth }))] }))
  assert.equal(blockedWidth.report.status, 'blocked', `invalid tablecell.width ${JSON.stringify(badWidth)} must block`)
}

const cover = { type: 'image', src: 'https://example.test/photo.jpg', altText: '封面', width: 640, height: 480,
  thumbhash: 'AAAA', caption: { editorState: state(para(text('图注', 1))) } }
const movie = { ...cover, type: 'live-photo', videoSrc: 'https://example.test/motion.mp4', caption: '实况图注' }
const media = converted(state(cover, movie))
const attributes = { url: cover.src, alt: '封面', width: 640, naturalWidth: 640, naturalHeight: 480, thumbhash: 'AAAA' }
assert.deepEqual(media.nodes, [
  { type: 'image', ...attributes, children: [{ text: '图注', bold: true }] },
  { type: 'livePhoto', ...attributes, videoUrl: movie.videoSrc, children: [{ text: '实况图注' }] },
])
assert.ok(media.markdown.includes(`![封面](${cover.src})`), '带尺寸的图片投影为标准 Markdown')
assert.doesNotMatch(media.markdown, /<img\b/i)
for (const value of [cover.src, movie.videoSrc]) assert.ok(JSON.stringify(collectMedia(media.envelope)).includes(value))

for (const variant of ['note', 'tip', 'important', 'warning', 'caution']) {
  const { nodes, markdown } = converted(state({
    type: 'alert-quote', alertType: variant, content: state(para(text('first', 1)), para(text('second'))),
  }))
  assert.equal(nodes[0].variant, variant)
  assert.ok(nodes[0].icon.trim())
  assert.equal(nodes[0].children.length, 2)
  assert.match(markdown, /first[\s\S]*second/)
}

// 3. Suzuri@921d360 alignments: comment -> authorNote, tab/code-snippet -> h4+blocks, nested-doc -> unsupported
const rich921d360 = converted(state(
  para(
    text('公开正文 '),
    { type: 'comment', content: 'PRIVATE_AUTHOR_NOTE_919381B' },
    text(' '),
    { type: 'spoiler', children: [text('HIDDEN_SPOILER_TEXT')] },
    text(' '),
    { type: 'spoiler', children: [{ type: 'link', url: 'https://secret.example/x', children: [text('HIDDEN_LINK')] }] },
    text(' '),
    { type: 'ruby', reading: 'くおん', children: [text('久遠')] },
    text(' '),
    { type: 'tag', value: 'NextJS' },
    text(' '),
    { type: 'mention', platform: 'github', handle: 'sin6626' },
    { type: 'footnote', identifier: 'fn1' },
  ),
  { type: 'tab', tabs: [
    { label: 'Linux', content: state(para(text('发行版'))) },
    { label: 'macOS', content: state(para(text('苹果'))) },
  ] },
  { type: 'code-snippet', files: [
    { filename: 'app.ts', language: 'ts', code: 'export const ok = true' },
    { filename: 'style.css', language: 'css', code: '.a { color: red }' },
  ] },
  { type: 'details', summary: '展开查看', open: true, children: [para(text('折叠详情'))] },
  { type: 'gallery', layout: 'grid', columns: 2, images: [{ src: 'https://example.test/g1.jpg', alt: 'G1', width: 400, height: 300 }] },
  { type: 'link-card', url: 'https://example.test/doc', title: '文档', description: '说明' },
  { type: 'grid-container', cols: 2, cells: [state(para(text('左列'))), state(para(text('右列')))] },
  { type: 'mermaid', diagram: 'graph TD; A-->B;' },
  { type: 'footnote-section', definitions: { fn1: '脚注说明' } },
))

const nodeTypes = rich921d360.nodes.map((n) => n.type)
assert.equal(nodeTypes.includes('tabs'), false, 'tab/code-snippet 不得再生成已删除的 tabs 节点')
assert.equal(JSON.stringify(rich921d360.envelope).includes('"type":"comment"'), false, 'comment 必须映射为 authorNote')
assert.ok(JSON.stringify(rich921d360.envelope).includes('"type":"authorNote"'), 'comment 已映射为 authorNote')
assert.ok(rich921d360.nodes.some((n) => n.type === 'heading' && n.level === 4 && n.children[0].text === 'Linux'))
assert.ok(rich921d360.nodes.some((n) => n.type === 'heading' && n.level === 4 && n.children[0].text === 'app.ts'))
assert.ok(nodeTypes.includes('details') && nodeTypes.includes('gallery') && nodeTypes.includes('linkCard') && nodeTypes.includes('columnGroup'))
assert.ok(rich921d360.nodes.some((n) => n.type === 'codeBlock' && n.language === 'mermaid'))
// FM-1 public text sanitization check
assert.equal(rich921d360.markdown.includes('PRIVATE_AUTHOR_NOTE_919381B'), false, '公开 text 不得泄露 authorNote')
assert.equal(rich921d360.markdown.includes('HIDDEN_SPOILER_TEXT'), false, '公开 text 不得泄露 spoiler 明文')
assert.equal(rich921d360.markdown.includes('secret.example'), false, '公开 text 不得泄露全剧透链接 URL')
assert.ok(rich921d360.markdown.includes('■■■'), '公开 text 应遮罩 spoiler')
assert.match(rich921d360.markdown, /#### Linux[\s\S]*发行版[\s\S]*#### app\.ts[\s\S]*export const ok = true/)

// 3b. FM-1 spoiler regression for inline code:true leaves AND codeBlock spoiler leaves
{
  const spoilerCodeEnv = createEnvelope({
    children: [
      {
        type: 'paragraph',
        children: [
          { text: 'inline ' },
          { text: 'INLINE_CODE_SPOILER_SECRET', code: true, spoiler: true },
          { text: ' ' },
          { type: 'link', url: 'https://hidden-code.example/x', children: [{ text: 'LINK_CODE_SECRET', code: true, spoiler: true }] },
        ],
      },
      {
        type: 'codeBlock',
        language: 'ts',
        children: [
          { text: 'const apiKey = "' },
          { text: 'CODEBLOCK_SPOILER_SECRET', spoiler: true },
          { text: '"' },
        ],
      },
    ],
  })
  const proj = toMarkdown(sanitizePlateForPublicText(spoilerCodeEnv))
  assert.ok(proj.ok)
  for (const leak of ['INLINE_CODE_SPOILER_SECRET', 'CODEBLOCK_SPOILER_SECRET', 'LINK_CODE_SECRET', 'hidden-code.example']) {
    assert.equal(proj.markdown.includes(leak), false, `sanitizePlateForPublicText 不得泄露 ${leak}`)
  }
  assert.ok(proj.markdown.includes('■■■'))
}

// 4. Excalidraw ref:file/... resolution via mediaRoots (strict static/file/ resolve + realpathSync containment)
{
  const tmpMedia = await mkdtemp(join(process.cwd(), '.verify-excalidraw-'))
  const outsideFile = join(process.cwd(), '.verify-excalidraw-outside.json')
  try {
    await mkdir(join(tmpMedia, 'static', 'file'), { recursive: true })
    await mkdir(join(tmpMedia, 'static', 'assets'), { recursive: true })
    await writeFile(
      join(tmpMedia, 'static', 'file', 'board.excalidraw'),
      JSON.stringify({ elements: [{ id: 'rect-1', type: 'rectangle' }], appState: { viewBackgroundColor: '#ffffff' }, files: {} }),
    )
    const siblingAsset = join(tmpMedia, 'static', 'assets', 'secret.excalidraw')
    await writeFile(siblingAsset, JSON.stringify({ elements: [{ id: 'sibling-secret' }], appState: {} }))
    await writeFile(outsideFile, JSON.stringify({ elements: [{ id: 'escape' }], appState: {} }))
    await symlink(outsideFile, join(tmpMedia, 'static', 'file', 'escape-link.excalidraw'))
    await symlink(siblingAsset, join(tmpMedia, 'static', 'file', 'sibling-link.excalidraw'))

    const ex = converted(
      state({ type: 'excalidraw', snapshot: 'ref:file/board.excalidraw' }),
      { mediaRoots: [tmpMedia] },
    )
    assert.equal(ex.nodes[0].type, 'excalidraw')
    assert.equal(ex.nodes[0].data.elements[0].id, 'rect-1')
    assert.equal(ex.nodes[0].data.state.viewBackgroundColor, '#ffffff')

    // Missing ref, sibling dir (ref:assets/...), traversal (ref:file/../assets/...), backslash, absolute, null byte, and symlink escapes MUST block
    for (const badRef of [
      'ref:file/missing.excalidraw',
      'ref:assets/secret.excalidraw',
      'ref:file/../assets/secret.excalidraw',
      'ref:file/../../package.json',
      'ref:file\\board.excalidraw',
      'ref:../../etc/passwd',
      'ref:/etc/passwd',
      'ref:file/board\0.excalidraw',
      'ref:file/escape-link.excalidraw',
      'ref:file/sibling-link.excalidraw',
    ]) {
      assert.equal(
        convert(state({ type: 'excalidraw', snapshot: badRef }), { mediaRoots: [tmpMedia] }).report.status,
        'blocked',
        `必须拦截非法 Excalidraw 引用：${badRef}`,
      )
    }
    // Directory-level symlink escape: static/file itself symlinks outside root -> MUST block
    const symlinkRoot = await mkdtemp(join(process.cwd(), '.verify-excalidraw-symroot-'))
    const outsideDir = await mkdtemp(join(process.cwd(), '.verify-excalidraw-outsubdir-'))
    try {
      await mkdir(join(symlinkRoot, 'static'), { recursive: true })
      await writeFile(
        join(outsideDir, 'board.excalidraw'),
        JSON.stringify({ elements: [{ id: 'dir-escape' }], appState: {} }),
      )
      await symlink(outsideDir, join(symlinkRoot, 'static', 'file'))
      assert.equal(
        convert(state({ type: 'excalidraw', snapshot: 'ref:file/board.excalidraw' }), { mediaRoots: [symlinkRoot] }).report.status,
        'blocked',
        'static/file 目录本身为指向 root 外部的符号链接时必须拦截',
      )
      // Sibling directory symlink inside the same realRoot: static/file -> static/assets -> MUST block
      await unlink(join(symlinkRoot, 'static', 'file'))
      await mkdir(join(symlinkRoot, 'static', 'assets'), { recursive: true })
      await writeFile(
        join(symlinkRoot, 'static', 'assets', 'board.excalidraw'),
        JSON.stringify({ elements: [{ id: 'sibling-dir-escape' }], appState: {} }),
      )
      await symlink(join(symlinkRoot, 'static', 'assets'), join(symlinkRoot, 'static', 'file'))
      assert.equal(
        convert(state({ type: 'excalidraw', snapshot: 'ref:file/board.excalidraw' }), { mediaRoots: [symlinkRoot] }).report.status,
        'blocked',
        'static/file 指向同 root 下兄弟目录 static/assets 的符号链接时必须拦截',
      )
    } finally {
      await unlink(join(symlinkRoot, 'static', 'file')).catch(() => {})
      await unlink(join(symlinkRoot, 'static', 'assets', 'board.excalidraw')).catch(() => {})
      await rmdir(join(symlinkRoot, 'static', 'assets')).catch(() => {})
      await rmdir(join(symlinkRoot, 'static')).catch(() => {})
      await rmdir(symlinkRoot).catch(() => {})
      await unlink(join(outsideDir, 'board.excalidraw')).catch(() => {})
      await rmdir(outsideDir).catch(() => {})
    }
  } finally {
    await unlink(outsideFile).catch(() => {})
    await unlink(join(tmpMedia, 'static', 'file', 'sibling-link.excalidraw')).catch(() => {})
    await unlink(join(tmpMedia, 'static', 'file', 'escape-link.excalidraw')).catch(() => {})
    await unlink(join(tmpMedia, 'static', 'file', 'board.excalidraw')).catch(() => {})
    await unlink(join(tmpMedia, 'static', 'assets', 'secret.excalidraw')).catch(() => {})
    await rmdir(join(tmpMedia, 'static', 'assets')).catch(() => {})
    await rmdir(join(tmpMedia, 'static', 'file')).catch(() => {})
    await rmdir(join(tmpMedia, 'static')).catch(() => {})
    await rmdir(tmpMedia).catch(() => {})
  }
}

// 5. Explicit blocker: nested-doc and unknown nodes MUST block (never silent drop)
const blockedDoc = convert(state(
  { type: 'nested-doc', content: state(para(text('nested'))) },
  { type: 'alert-quote', alertType: 'tip', content: state({ type: 'unknown' }) },
))
assert.equal(blockedDoc.envelope, null)
assert.deepEqual(blockedDoc.report.unsupported.map(({ type, path }) => [type, path]), [
  ['nested-doc', '$.root.children[0]'],
  ['unknown', '$.root.children[1].content.root.children[0]'],
])
assert.deepEqual({ ...blockedDoc.report.after }, {})

// 6. Core fixture & projection parity
const adapted = converted(state(...complexDocData.root.children))
assert.equal(adapted.report.before.banner, 1)
assert.equal(adapted.report.after.callout, 3)
const common = { root: { ...complexDocData.root, children: complexDocData.root.children.slice(0, 1) } }
const editor = createHeadlessEditor({ nodes: allHeadlessNodes, onError(e) { throw e } })
editor.setEditorState(editor.parseEditorState(JSON.stringify(common)))
assert.equal(converted(common).markdown.trim(), editor.read(() => $toProjectedMarkdown(() => '')).trim())

for (const doc of [
  state(para({ type: 'link', url: 'javascript:alert(1)', children: [text('bad')] })),
  state({ type: 'tab', tabs: [] }),
]) {
  const result = convert(doc)
  assert.equal(result.envelope, null)
  assert.ok(result.report.error)
}
assert.equal(lexicalToPlate('{').report.status, 'blocked')

// 7. Alignments, mdListMarker, default rel, stray CR
const aligned = (format) => ({ ...para(text('对齐')), format })
const defaults = converted(state(
  aligned('left'), aligned('start'), aligned('center'), aligned('right'), aligned('end'), aligned('justify'),
  { type: 'heading', tag: 'h2', format: 'center', children: [text('标题')] },
  { type: 'quote', format: 'start', children: [text('引用')] },
  list('bullet', [{ ...item(text('项')), format: 'start' }], { format: 'start' }),
))
assert.equal(defaults.nodes[2].textAlign, 'center')
assert.equal(defaults.nodes[3].textAlign, 'right')
assert.equal(defaults.nodes[4].textAlign, 'right')
assert.equal(defaults.nodes[5].textAlign, 'justify')
assert.equal(defaults.nodes[6].textAlign, 'center')
assert.equal(convert(state({ ...aligned('start'), direction: 'rtl' })).report.status, 'blocked')
console.log('PASS default alignment dropped, supported textAlign preserved, rtl still blocks')

const marked = converted(state(list('bullet', [item(text('星'))], { $: { mdListMarker: '*', blockId: 'x' } })))
assert.equal(marked.nodes[0].listType, 'bulleted')
assert.ok(marked.report.warnings.some((w) => /mdListMarker/.test(w)))
assert.equal(convert(state(list('bullet', [item(text('星'))], { $: { mdListMarker: '*', other: 1 } }))).report.status, 'blocked')

const linkWith = (props) => state(para({ type: 'link', url: 'https://example.test', children: [text('链')], ...props }))
for (const rel of ['noreferrer', 'noopener noreferrer']) {
  const { nodes, report } = converted(linkWith({ rel, target: null }))
  assert.deepEqual(nodes[0].children[0], { type: 'link', url: 'https://example.test', children: [{ text: '链' }] })
  assert.ok(report.warnings.some((w) => w.includes(`rel=${rel}`)))
}
for (const props of [{ rel: 'nofollow' }, { title: '提示' }, { rel: 'noopener', target: '_self' }])
  assert.equal(convert(linkWith(props)).report.status, 'blocked', JSON.stringify(props))
console.log('PASS editor-default link rel, markdown list marker')

const crs = converted(state(
  list('bullet', [item(text('\rZustand 还有')), item(text('一样\r的数据')), item(text('Vue', 1), text('\r'), text('React'))]),
  { type: 'heading', tag: 'h2', children: [text('标题\r')] }, para(text('\r\r'))))
assert.deepEqual(crs.nodes.map((n) => n.children.map((c) => c.text)), [['Zustand 还有'], ['一样 的数据'], ['Vue', ' ', 'React'], ['标题'], ['']])
assert.ok(!crs.markdown.includes('\r') && !crs.markdown.includes('&#xD;'))
assert.equal(converted(state({ type: 'code', children: [text('a\r'), { type: 'linebreak' }, text('b')] })).nodes[0].children[0].text, 'a\nb')
console.log('PASS stray carriage returns')

// 7b. Code source text: formatted leaves flatten with a warning, a pasted language label becomes the language,
// anything that is not text still blocks.
const code = (...children) => ({ type: 'code', children })
const br = { type: 'linebreak' }
const styledCode = converted(state({
  ...code(text('const a', 1, { style: 'color: red; font-size: 20px' }), br, { type: 'tab', text: '\t', detail: 2 }, { type: 'code-highlight', text: 'b()', highlightType: 'function' }),
  language: 'ts',
}))
assert.deepEqual(styledCode.nodes, [{ type: 'codeBlock', language: 'typescript', children: [{ text: 'const a\n\tb()' }] }])
assert.ok(styledCode.report.warnings.some((w) => /flattened to plain text/.test(w)))

assert.equal(converted(state({ type: 'code-block', code: 'a\n\nb\n' })).nodes[0].children[0].text, 'a\n\nb')

const pasted = (label, ...lines) => code(text(label), code(...lines))
const labelled = converted(state(pasted('powershell', text('netstat -ano'), br, text('# 输出')), pasted('text', text('公网'))))
assert.deepEqual(labelled.nodes, [
  { type: 'codeBlock', language: 'powershell', children: [{ text: 'netstat -ano\n# 输出' }] },
  { type: 'codeBlock', language: 'plaintext', children: [{ text: '公网' }] },
])
assert.ok(labelled.report.warnings.some((w) => /label "powershell"/.test(w)))
for (const inner of [
  [text('两个 词'), code(text('x'))], // not a language label
  [text('ts'), code(text('x')), text('y')],
  [{ type: 'image', src: 'https://example.test/a.png' }],
  [{ type: 'link', url: 'https://example.test', children: [text('x')] }],
]) assert.equal(convert(state(code(...inner))).report.status, 'blocked', JSON.stringify(inner))

const listed = converted(state(list('number', [
  item(text('一')), item(text('二：'), pasted('bash', text('ls')), text('（说明）', 2)), item(pasted('bash', text('pwd'))), item(text('四')),
], { start: 1 })))
assert.deepEqual(listed.nodes.map((n) => [n.type, n.listType, n.indent, n.children[0].text]), [
  ['paragraph', 'numbered', 1, '一'], ['paragraph', 'numbered', 1, '二：'], ['codeBlock', undefined, undefined, 'ls'],
  ['paragraph', undefined, 1, '（说明）'], ['paragraph', 'numbered', 1, ''], ['codeBlock', undefined, undefined, 'pwd'],
  ['paragraph', 'numbered', 1, '四'],
])
assert.equal(new Set(listed.nodes.filter((n) => n.listType).map((n) => n.listId)).size, 1, 'one list id keeps the numbering going')
assert.match(listed.markdown, /2\. 二：[\s\S]*3\. [\s\S]*4\. 四/)
assert.equal(convert(state(list('bullet', [item(text('a'), { type: 'horizontalrule' })]))).report.status, 'blocked')
console.log('PASS code blocks: formatted, labelled, inside lists; non-text content still blocks')

// 7c. Empty blocks before the first real content are trimmed, later ones and meaningful ones stay.
const h1 = (...children) => ({ type: 'heading', tag: 'h1', children })
const trimmed = converted(state(para(text('\r')), h1(text(' ')), para(text('正文')), para(), para(text('尾'))))
assert.deepEqual(trimmed.nodes.map((n) => n.children[0].text), ['正文', '', '尾'])
assert.equal(trimmed.report.warnings.filter((w) => /Leading empty/.test(w)).length, 2)
assert.equal(converted(state(para())).nodes.length, 1, 'an empty document keeps one paragraph')
assert.equal(converted(state(para({ type: 'katex-inline', equation: 'x' }), para(text('正文')))).nodes.length, 2)
assert.equal(converted(state(list('bullet', [item()]), para(text('正文')))).nodes.length, 2)
assert.equal(converted(state({ type: 'quote', children: [para(), para(text('引'))] })).nodes[0].children.length, 2, 'nested blanks stay')
assert.deepEqual(converted(state(para(text('a'), br, text('b'), br))).nodes[0].children.map((c) => c.text).join(''), 'a\nb', 'a final line break shows only in the editor')
assert.deepEqual(converted(state(para(text('a'), br, br))).nodes[0].children.map((c) => c.text).join(''), 'a\n', 'a visible blank line stays')
console.log('PASS leading empty blocks and final line breaks trimmed')
console.log('PASS Lexical → Plate 921d360 mappings (authorNote, tab/code-snippet h4, nested-doc block, color, excalidraw ref, FM-1 text)')

// 8. CLI guards & offline migration + AI translation hash/sourceBlockSnapshots sync
const cli = 'scripts/migrate-lexical-to-plate.mjs'
for (const [args, rejection] of [
  [[], /--mongo 和 --db/],
  [['--mongo', 'unused', '--db', 'other', '--allow-db', 'mismatch'], /--allow-db/],
  [['--mongo', 'unused', '--db', 'other', '--allow-db', 'other'], /--report/],
  [['--mongo', 'unused', '--db', 'sinpersonalspace-verify', '--report', '.', '--write', '--dry-run'], /不能同时/],
]) {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, rejection)
}

const { ObjectId, BSON } = createRequire(new URL('../apps/core/package.json', import.meta.url))('mongodb')
const parentId = new ObjectId()
const freshTranslationId = new ObjectId()
const staleTranslationId = new ObjectId()
const parentLexical = state(para(text('父正文 '), { type: 'comment', content: 'PRIVATE_NOTE' }, { type: 'spoiler', children: [text('SECRET_SP')] }))
const parentPost = {
  _id: parentId,
  title: '父文章',
  summary: '摘要',
  tags: ['tech'],
  meta: { lang: 'zh' },
  contentFormat: 'lexical',
  content: JSON.stringify(parentLexical),
  text: '旧父投影',
}
const preMigrationParentHash = computeContentHash(parentPost, 'zh')
const freshAiTranslation = {
  _id: freshTranslationId,
  refId: String(parentId),
  lang: 'en',
  sourceLang: 'zh',
  title: 'Parent Post',
  hash: preMigrationParentHash,
  sourceBlockSnapshots: [{ id: 'b1', fingerprint: 'fp1', type: 'paragraph', index: 0 }],
  contentFormat: 'lexical',
  content: JSON.stringify(state(para(text('Translated body')))),
  text: 'Old EN text',
}
const staleAiTranslation = {
  _id: staleTranslationId,
  refId: String(parentId),
  lang: 'ja',
  sourceLang: 'zh',
  title: 'Stale Parent Post',
  hash: 'already-stale-hash-before-migration',
  sourceBlockSnapshots: [{ id: 'b-old', fingerprint: 'fp-old', type: 'paragraph', index: 0 }],
  contentFormat: 'lexical',
  content: JSON.stringify(state(para(text('Stale JA body')))),
  text: 'Old JA text',
}
const source = { contentFormat: 'lexical', content: JSON.stringify(state(para(text('正文')))), text: '旧投影' }
const draft = { _id: new ObjectId(), title: '草稿', ...source, history: [
  { ...source, version: 4, isFullSnapshot: true },
  { version: 3, isFullSnapshot: false, refVersion: 2, baseVersion: 2, contentFormat: 'lexical' },
  { ...source, version: 2, isFullSnapshot: true },
] }

async function checkDatabase(write, conflict = false) {
  const dir = await mkdtemp(join(process.cwd(), '.verify-lexical-'))
  const collectionsSeen = []
  const logged = []
  const updates = []
  const db = { databaseName: 'sinpersonalspace-verify', collection(name) {
    return {
      find(filter, opts) {
        collectionsSeen.push(name)
        assert.equal(opts.promoteValues, false, 'find 必须禁用 promoteValues 保留 BSON Double/Int32')
        assert.equal(opts.promoteLongs, false, 'find 必须禁用 promoteLongs 保留 BSON Long')
        if (name === 'posts') {
          return [
            parentPost,
            { _id: new ObjectId(), ...source, content: JSON.stringify(state({ type: 'nested-doc' })) },
          ]
        }
        if (name === 'ai_translations') {
          assert.ok(filter.$or && filter.$or[1].refId.$in.includes(String(parentId)), 'ai_translations 应按已迁移父文档 refId 联动查询')
          return [freshAiTranslation, staleAiTranslation]
        }
        if (name === 'drafts') {
          assert.deepEqual(filter.$or[1].history.$elemMatch, { contentFormat: 'lexical', isFullSnapshot: true })
          return [draft]
        }
        return []
      },
      async updateOne(filter, update) {
        updates.push({ name, filter, update })
        if (conflict && updates.length === 1) return { matchedCount: 0, modifiedCount: 0 }
        return { matchedCount: 1, modifiedCount: 1 }
      },
    }
  } }
  try {
    const run = migrateDatabase(db, { report: dir, write }, (line) => logged.push(JSON.parse(line)))
    if (conflict) await assert.rejects(run, /备份后发生变动/)
    else await run
    assert.deepEqual(collectionsSeen, ['posts', 'notes', 'pages', 'ai_translations', 'drafts'])
    const files = await readdir(dir)
    assert.equal(files.some((f) => f.startsWith('backup-')), write)
    if (write && !conflict) {
      assert.equal(updates.length, 4, 'post + fresh translation + stale translation + draft 共 4 次写入')
      const [postUp, freshTransUp, staleTransUp, draftUp] = updates
      // Parent post: FM-1 sanitized text
      assert.equal(postUp.update.$set.contentFormat, 'plate')
      assert.equal(postUp.update.$set.text.includes('PRIVATE_NOTE'), false, '迁移写入的 text 不得泄露 authorNote')
      assert.equal(postUp.update.$set.text.includes('SECRET_SP'), false, '迁移写入的 text 不得泄露 spoiler 明文')
      assert.ok(postUp.update.$set.text.includes('■■■'))
      // Fresh AI translation: hash updated to migrated Plate parent hash, sourceBlockSnapshots unset
      const expectedHash = computePlateContentHash(
        { ...parentPost, contentFormat: 'plate', content: postUp.update.$set.content, text: postUp.update.$set.text },
        'zh',
      )
      assert.equal(freshTransUp.update.$set.contentFormat, 'plate')
      assert.equal(freshTransUp.update.$set.hash, expectedHash, '原本 fresh 的 AI 译文 hash 必须同步更新为迁移后 Plate 父文档的新 hash')
      assert.deepEqual(freshTransUp.update.$unset, { sourceBlockSnapshots: '' }, 'fresh 译文迁移后清除旧 Lexical sourceBlockSnapshots')
      // Already-stale AI translation: hash & sourceBlockSnapshots MUST NOT be stamped fresh!
      assert.equal(staleTransUp.update.$set.contentFormat, 'plate')
      assert.equal(Object.hasOwn(staleTransUp.update.$set, 'hash'), false, '原本已 stale 的 AI 译文绝不能被误标为 fresh hash')
      assert.equal(staleTransUp.update.$unset, undefined, '原本已 stale 的 AI 译文保留原 sourceBlockSnapshots')
      // Backup preserves applied:true, original hash & sourceBlockSnapshots in strict EJSON
      const backupFile = files.find((f) => f.startsWith('backup-'))
      const backup = BSON.EJSON.parse(await readFile(join(dir, backupFile), 'utf8'), { relaxed: false })
      assert.ok(backup.documents.every((d) => d.applied === true), '成功写入的条目必须标记 applied: true')
      const transBackup = backup.documents.find((d) => d._id.equals(freshTranslationId))
      assert.equal(transBackup.original.hash, preMigrationParentHash)
      assert.equal(
        BSON.EJSON.stringify(transBackup.original.sourceBlockSnapshots, { relaxed: false }),
        BSON.EJSON.stringify(freshAiTranslation.sourceBlockSnapshots, { relaxed: false }),
      )
      // Draft protected baseline preserved
      assert.equal(draftUp.update.$set['history.0.contentFormat'], 'plate')
      assert.equal(Object.hasOwn(draftUp.update.$set, 'history.2.content'), false, 'keep referenced baseline')
    }
  } finally {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  }
}

await checkDatabase(false)
await checkDatabase(true)
await checkDatabase(true, true)
console.log('PASS dry-run reports, BSON backup, FM-1 text sanitization, AI translation hash/snapshot sync and CAS guards (offline)')
