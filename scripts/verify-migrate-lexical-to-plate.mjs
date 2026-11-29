import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createHeadlessEditor } from '@lexical/headless'
import { allHeadlessNodes } from '@haklex/rich-headless'
import { $toProjectedMarkdown } from '../apps/core/src/utils/lexical-projection.util.ts'
import { complexDocData } from '../apps/core/test/src/modules/ai/complex-doc-data.ts'
import { collectMedia, toMarkdown, validateDocument } from '../apps/core/node_modules/@suzuri/editor/dist/schema/index.js'
import { lexicalToPlate } from './lib/lexical-to-plate.mjs'
import { migrateDatabase } from './migrate-lexical-to-plate.mjs'

const text = (text, format = 0) => ({ type: 'text', text, format })
const para = (...children) => ({ type: 'paragraph', children })
const state = (...children) => ({ root: { type: 'root', children } })
const convert = (doc) => lexicalToPlate(JSON.stringify(doc))
function converted(doc) {
  const { envelope, report } = convert(doc)
  assert.equal(report.status, 'converted', JSON.stringify(report))
  assert.ok(validateDocument(JSON.stringify(envelope), { requireEnvelope: true }).ok)
  const result = toMarkdown(envelope)
  assert.ok(result.ok, JSON.stringify(result.diagnostics))
  return { nodes: envelope.document.children, envelope, markdown: result.markdown, report }
}

const marks = [[1, 'bold'], [2, 'italic'], [4, 'strikethrough'], [8, 'underline'], [16, 'code'], [128, 'highlight']]
for (const [bit, name] of marks) {
  const { nodes, markdown } = converted(state(para(text('word', bit))))
  assert.deepEqual(nodes[0].children, [{ text: 'word', [name]: true }])
  assert.match(markdown, /word/)
}
assert.deepEqual(converted(state(para(text('2', 32)))).nodes[0].children, [{ text: '2', script: 'sub' }])
assert.deepEqual(converted(state(para(text('2', 64)))).nodes[0].children, [{ text: '2', script: 'sup' }])
assert.equal(convert(state(para(text('conflict', 32 | 64)))).report.status, 'blocked')
{
  const { envelope, report } = convert(state(para(text('word', 256))))
  assert.equal(envelope, null)
  assert.match(report.unsupported[0].reason, /lowercase/)
  assert.equal(report.unsupported[0].path, '$.root.children[0].children[0]')
}
// Color & background-color inline styles (unblocks "About Me" / 关于我 colored text)
{
  const styled = converted(state({
    ...para(
      { ...text('星光'), style: 'color: #e0a6e8; background-color: rgba(155, 79, 150, 0.18);' },
      { ...text('透明'), style: 'color: rgb(35, 29, 51); background-color: transparent;' },
    ),
    textStyle: 'color: #e0a6e8;',
  }))
  assert.deepEqual(styled.nodes[0].children, [
    { text: '星光', color: '#e0a6e8', backgroundColor: 'rgba(155, 79, 150, 0.18)' },
    { text: '透明', color: 'rgb(35, 29, 51)' },
  ])
  assert.equal(convert(state(para({ ...text('big'), style: 'font-size: 24px;' }))).report.status, 'blocked')
  assert.equal(convert(state(para({ ...text('bad'), style: 'color: url(javascript:1);' }))).report.status, 'blocked')
}
assert.deepEqual(converted(state(para(text('both', 3)))).nodes[0].children, [{ text: 'both', bold: true, italic: true }])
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
for (const value of ['图注', '实况图注']) assert.ok(media.markdown.includes(value))

for (const [sourceVariant, expectedVariant] of [
  ['note', 'note'], ['tip', 'tip'], ['important', 'important'], ['warning', 'warning'], ['caution', 'caution'],
  ['info', 'note'], ['success', 'tip'], ['error', 'caution'],
]) {
  const { nodes, markdown } = converted(state({
    type: 'alert-quote',
    alertType: sourceVariant,
    content: state(
      para(text('first', 1)),
      list('bullet', [item(text('bullet item'))]),
      { type: 'code-block', language: 'ts', code: 'const ok = 1' },
    ),
  }))
  assert.equal(nodes[0].variant, expectedVariant)
  assert.ok(nodes[0].icon.trim())
  assert.deepEqual(nodes[0].children.map((c) => c.type), ['paragraph', 'paragraph', 'codeBlock'])
  assert.equal(nodes[0].children[1].listType, 'bulleted')
  assert.match(markdown, /first[\s\S]*bullet item[\s\S]*const ok = 1/)
}

const panels = { type: 'tab', tabs: [
  { id: 'linux', label: 'Linux', content: state(para(text('发行版')), { type: 'code-block', language: 'bash', code: 'uname -a' }) },
  { id: 'macos', label: 'macOS', content: state(para(text('苹果'))) },
] }
const mixed = converted(state(para(text('前'), { type: 'linebreak' }, { type: 'katex-inline', equation: 'x+y' },
  { type: 'katex-block', equation: 'E=mc^2' }, panels, text('后'), { type: 'footnote', identifier: 'fn1' }),
  { type: 'link-card', url: 'https://example.test', title: '原文', description: '补充', image: 'https://example.test/og.png', favicon: 'https://example.test/fav.ico' },
  { type: 'details', summary: '展开细节', open: false, children: [para(text('隐藏内容')), { type: 'code-block', language: 'js', code: '1+1' }] },
  { type: 'code', language: 'js', children: [text('a'), { type: 'linebreak' }, { type: 'tab', text: '\t' }, text('b')] },
  para({ type: 'autolink', url: 'https://example.test', children: [text('自动')] }),
  { type: 'footnote-section', definitions: { fn1: '这是脚注正文' } }))
assert.deepEqual(mixed.nodes.map((n) => n.type), ['paragraph', 'equation', 'tabs', 'paragraph', 'linkCard', 'details', 'codeBlock', 'paragraph', 'footnoteDefinition'])
assert.equal(mixed.nodes[0].children[1].text, '\n')
assert.equal(mixed.nodes[0].children[2].latex, 'x+y')
assert.equal(mixed.nodes[1].latex, 'E=mc^2')
assert.deepEqual(mixed.nodes[2].children.map((t) => [t.type, t.id, t.label]), [['tabItem', 'linux', 'Linux'], ['tabItem', 'macos', 'macOS']])
assert.equal(mixed.nodes[2].children[0].children[1].type, 'codeBlock')
assert.deepEqual(mixed.nodes[3].children[1], { type: 'footnoteReference', ref: 'fn1', children: [{ text: '' }] })
assert.deepEqual(mixed.nodes[4], {
  type: 'linkCard', url: 'https://example.test', title: '原文', description: '补充',
  image: 'https://example.test/og.png', favicon: 'https://example.test/fav.ico', children: [{ text: '' }],
})
assert.deepEqual(mixed.nodes[5].children.map((c) => c.type), ['summary', 'paragraph', 'codeBlock'])
assert.equal(mixed.nodes[5].children[0].children[0].text, '展开细节')
assert.equal(mixed.nodes[6].children[0].text, 'a\n\tb')
assert.equal(mixed.nodes[8].ref, 'fn1')
assert.equal(mixed.nodes[8].children[0].children[0].text, '这是脚注正文')
assert.equal(mixed.report.warnings.length, 0, `Phase B nodes convert losslessly without downgrade warnings: ${mixed.report.warnings}`)
assert.ok(JSON.stringify(collectMedia(mixed.envelope)).includes('https://example.test/og.png'))
assert.match(mixed.markdown, /Linux[\s\S]*发行版[\s\S]*macOS[\s\S]*苹果/)
assert.match(mixed.markdown, /\[原文\]\(https:\/\/example.test\)[\s\S]*补充/)

// Full Core fixture (including mermaid!) now converts losslessly with zero filtering.
const adapted = converted(complexDocData)
assert.equal(adapted.report.before.banner, 1)
assert.equal(adapted.report.before.mermaid, 1)
assert.equal(adapted.report.after.callout, 3)
assert.equal(adapted.report.after.details, 1)
assert.ok(adapted.report.after.codeBlock >= 1, 'mermaid converts to Plate 54 codeBlock (language: mermaid)')
assert.ok(adapted.nodes.some((n) => n.type === 'codeBlock' && n.language === 'mermaid'))
const common = { root: { ...complexDocData.root, children: complexDocData.root.children.slice(0, 1) } }
const editor = createHeadlessEditor({ nodes: allHeadlessNodes, onError(e) { throw e } })
editor.setEditorState(editor.parseEditorState(JSON.stringify(common)))
assert.equal(converted(common).markdown.trim(), editor.read(() => $toProjectedMarkdown(() => '')).trim())
for (const phrase of ['Building a Modern Editor', 'createHeadlessEditor', 'Architecture diagram', 'Three-layer architecture',
  'Performance Tips', 'graph TD', 'Advanced configuration', 'Hidden advanced config details.', 'Version', 'Changes', 'Node separation', 'Official Documentation']) {
  assert.ok(adapted.markdown.includes(phrase), phrase)
}
// Rich callout with table now succeeds instead of failing
assert.equal(converted(state({ type: 'alert-quote', alertType: 'tip', content: state(table) })).nodes[0].children[0].type, 'table')

// Phase C nodes: 100% lossless conversion for all remaining Haklex rich-text showcase nodes
{
  const showcase = state(
    { type: 'heading', tag: 'h1', children: [text('富文本组件对照：完整展示')] },
    para(
      { type: 'spoiler', children: [text('隐藏剧透'), text('加粗', 1)] },
      text(' · '),
      { type: 'ruby', reading: 'かんじ', children: [text('漢字')] },
      text(' · '),
      { type: 'tag', text: 'Suzuri', mode: 'token', detail: 2, format: 0 },
      text(' · '),
      { type: 'tag', label: 'PhaseC', tone: 'blue' },
      text(' · '),
      { type: 'mention', platform: 'github', handle: 'sin6626', displayName: 'Sin' },
      text(' · '),
      { type: 'comment', text: '仅作者可见的批注', mode: 'token', detail: 0, format: 0 },
    ),
    {
      type: 'grid-container',
      cols: 2,
      gap: '16px',
      cells: [
        state({ type: 'heading', tag: 'h3', children: [text('左栏')] }, para(text('网格第一格'))),
        state(para(text('网格第二格')), { type: 'code-block', language: 'ts', code: 'const col = 2' }),
      ],
    },
    {
      type: 'gallery',
      layout: 'masonry',
      columns: 3,
      images: [
        { src: 'https://example.test/g1.webp', alt: '图1', caption: '第一张', width: 800, height: 600, thumbhash: 'AAAA' },
        { src: 'https://example.test/g2.webp', alt: '图2' },
      ],
    },
    { type: 'mermaid', diagram: 'sequenceDiagram\n  A->>B: Hello', caption: '时序图' },
    {
      type: 'excalidraw',
      snapshot: JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [{ type: 'rectangle', x: 10, y: 20, width: 140, height: 64 }],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
      previewUrl: 'https://example.test/board.png',
      caption: '架构白板',
    },
    {
      type: 'video',
      src: 'https://example.test/demo.mp4',
      poster: 'https://example.test/poster.jpg',
      caption: '演示视频',
      width: 640,
      height: 360,
    },
    {
      type: 'audio',
      src: 'https://example.test/theme.mp3',
      title: '夜空主题曲',
      caption: '循环播放',
    },
    {
      type: 'embed',
      url: 'https://x.com/example/status/1899999999999999999',
      source: 'twitter',
      title: '推文演示',
    },
    {
      type: 'embed',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      source: null,
      title: 'YouTube Demo',
      aspectRatio: '16 / 9',
    },
    {
      type: 'code-snippet',
      files: [
        { filename: 'index.ts', language: 'ts', code: 'export const ready = true' },
        { filename: 'styles.css', language: 'css', code: '.root { color: inherit; }' },
      ],
    },
  )

  const res = converted(showcase)
  assert.equal(res.report.unsupported.length, 0, 'showcase must have zero blocking errors')
  assert.deepEqual(res.nodes.map((n) => n.type), [
    'heading', 'paragraph', 'columnGroup', 'gallery', 'codeBlock', 'excalidraw',
    'video', 'audio', 'mediaEmbed', 'mediaEmbed', 'tabs',
  ])

  const inlineChildren = res.nodes[1].children
  assert.deepEqual(inlineChildren[0], { text: '隐藏剧透', spoiler: true })
  assert.deepEqual(inlineChildren[1], { text: '加粗', bold: true, spoiler: true })
  assert.deepEqual(inlineChildren[3], { type: 'ruby', ruby: 'かんじ', children: [{ text: '漢字' }] })
  assert.deepEqual(inlineChildren[5], { type: 'tag', value: 'Suzuri', children: [{ text: '' }] })
  assert.deepEqual(inlineChildren[7], { type: 'tag', value: 'PhaseC', children: [{ text: '' }] })
  assert.deepEqual(inlineChildren[9], {
    type: 'mention',
    ref: 'github:sin6626',
    label: 'Sin',
    children: [{ text: '' }],
  })
  assert.deepEqual(inlineChildren[11], { type: 'comment', content: '仅作者可见的批注', children: [{ text: '' }] })

  assert.equal(res.nodes[2].children.length, 2)
  assert.deepEqual(res.nodes[2].children.map((c) => [c.type, c.width]), [['column', '50%'], ['column', '50%']])
  assert.equal(res.nodes[2].children[0].children[0].type, 'heading')
  assert.equal(res.nodes[2].children[1].children[1].type, 'codeBlock')

  assert.equal(res.nodes[3].layout, 'masonry')
  assert.equal(res.nodes[3].columns, 3)
  assert.deepEqual(res.nodes[3].items, [
    { url: 'https://example.test/g1.webp', alt: '图1', caption: '第一张', width: 800, height: 600, thumbhash: 'AAAA' },
    { url: 'https://example.test/g2.webp', alt: '图2' },
  ])

  assert.equal(res.nodes[4].language, 'mermaid')
  assert.equal(res.nodes[4].children[0].text, 'sequenceDiagram\n  A->>B: Hello')

  assert.equal(res.nodes[5].data.elements.length, 1)
  assert.deepEqual(res.nodes[5].data.state, { viewBackgroundColor: '#ffffff' })
  assert.deepEqual(res.nodes[5].data.files, {})

  assert.deepEqual(res.nodes[6], {
    type: 'video',
    url: 'https://example.test/demo.mp4',
    provider: 'file',
    width: 640,
    children: [{ text: '演示视频' }],
  })
  assert.deepEqual(res.nodes[7], {
    type: 'audio',
    url: 'https://example.test/theme.mp3',
    children: [{ text: '夜空主题曲 — 循环播放' }],
  })
  assert.deepEqual(res.nodes[8], {
    type: 'mediaEmbed',
    url: 'https://x.com/example/status/1899999999999999999',
    provider: 'twitter',
    children: [{ text: '推文演示' }],
  })
  assert.deepEqual(res.nodes[9], {
    type: 'mediaEmbed',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    provider: 'youtube',
    children: [{ text: 'YouTube Demo' }],
  })

  assert.deepEqual(res.nodes[10].children.map((t) => [t.type, t.label, t.children[0].language]), [
    ['tabItem', 'index.ts', 'ts'],
    ['tabItem', 'styles.css', 'css'],
  ])
  assert.equal(res.nodes[10].children[0].children[0].children[0].text, 'export const ready = true')

  const collected = JSON.stringify(collectMedia(res.envelope))
  for (const mediaUrl of [
    'https://example.test/g1.webp',
    'https://example.test/g2.webp',
    'https://example.test/demo.mp4',
    'https://example.test/theme.mp3',
    'https://x.com/example/status/1899999999999999999',
  ]) {
    assert.ok(collected.includes(mediaUrl), `collectMedia must include ${mediaUrl}`)
  }

  // Unresolved Excalidraw ref: snapshot must fail closed rather than silently losing the drawing.
  assert.equal(convert(state({ type: 'excalidraw', snapshot: 'ref:file/board.excalidraw' })).report.status, 'blocked')
  // Multi-row grid-container (3 cells in 2-col grid) splits cleanly into columnGroup rows.
  const multiRow = converted(state({
    type: 'grid-container',
    cols: 2,
    cells: [state(para(text('c1'))), state(para(text('c2'))), state(para(text('c3')))],
  }))
  assert.deepEqual(multiRow.nodes.map((n) => n.type), ['columnGroup', 'columnGroup'])
  assert.equal(multiRow.nodes[1].children.length, 2)
}

// Unsupported custom nodes (like nested-doc or unknown) remain strictly blocked with path inventory
for (const type of ['nested-doc', 'unknown-custom']) {
  assert.equal(convert(state({ type })).report.status, 'blocked', `Unsupported ${type} must remain blocked`)
}
const bad = convert(state({ type: 'nested-doc', children: [{ type: 'unknown-child' }] }, {
  type: 'alert-quote', alertType: 'tip', content: state({ type: 'unknown' }),
}))
assert.equal(bad.envelope, null)
assert.deepEqual(bad.report.unsupported.map(({ type, path }) => [type, path]), [
  ['nested-doc', '$.root.children[0]'], ['unknown-child', '$.root.children[0].children[0]'],
  ['unknown', '$.root.children[1].content.root.children[0]'],
])
assert.deepEqual({ ...bad.report.after }, {})
assert.equal(bad.report.before.root, 2)
for (const doc of [state(para({ type: 'link', url: 'javascript:alert(1)', children: [text('bad')] })),
  state({ type: 'link-card', url: 'javascript:alert(1)', title: 'bad' }), state({ type: 'tab', tabs: [] })]) {
  const result = convert(doc)
  assert.equal(result.envelope, null)
  assert.ok(result.report.error)
}
assert.equal(lexicalToPlate('{').report.status, 'blocked')

// Real content: left/start alignment is the LTR default and carries no information;
// center/right/end/justify map losslessly to Suzuri textAlign on paragraph/heading.
const aligned = (format) => ({ ...para(text('左')), format })
const defaults = converted(state(aligned('left'), aligned('start'), { type: 'heading', tag: 'h2', format: 'start', children: [text('标题')] },
  { type: 'quote', format: 'start', children: [text('引用')] }, list('bullet', [{ ...item(text('项')), format: 'start' }], { format: 'start' })))
assert.deepEqual(defaults.nodes.map((n) => n.type), ['paragraph', 'paragraph', 'heading', 'blockquote', 'paragraph'])
assert.ok(defaults.nodes.every((n) => !Object.hasOwn(n, 'format') && !Object.hasOwn(n, 'textAlign')))
assert.ok(defaults.report.warnings.some((w) => /alignment/.test(w)))
for (const [format, expected] of [['center', 'center'], ['right', 'right'], ['end', 'right'], ['justify', 'justify']]) {
  const res = converted(state(aligned(format), { type: 'heading', tag: 'h2', format, children: [text('中')] }))
  assert.equal(res.nodes[0].textAlign, expected, format)
  assert.equal(res.nodes[1].textAlign, expected, format)
}
assert.equal(convert(state({ type: 'quote', format: 'center', children: [text('中')] })).report.status, 'blocked')
assert.equal(convert(state({ ...aligned('start'), direction: 'rtl' })).report.status, 'blocked')
console.log('PASS default alignment dropped, center/right/justify preserved, rtl and unsupported block align blocked')

// Markdown import stores the source bullet character as node state; Suzuri lists have one marker.
const marked = converted(state(list('bullet', [item(text('星'))], { $: { mdListMarker: '*', blockId: 'x' } })))
assert.equal(marked.nodes[0].listType, 'bulleted')
assert.ok(marked.report.warnings.some((w) => /mdListMarker/.test(w)))
assert.equal(convert(state(list('bullet', [item(text('星'))], { $: { mdListMarker: '*', other: 1 } }))).report.status, 'blocked')

// Lexical $toggleLink writes rel=noreferrer by default (three real notes); the link itself survives.
const linkWith = (props) => state(para({ type: 'link', url: 'https://example.test', children: [text('链')], ...props }))
for (const rel of ['noreferrer', 'noopener noreferrer']) {
  const { nodes, report } = converted(linkWith({ rel, target: null }))
  assert.deepEqual(nodes[0].children[0], { type: 'link', url: 'https://example.test', children: [{ text: '链' }] })
  assert.ok(report.warnings.some((w) => w.includes(`rel=${rel}`)))
}
for (const props of [{ rel: 'nofollow' }, { title: '提示' }, { rel: 'noopener', target: '_self' }])
  assert.equal(convert(linkWith(props)).report.status, 'blocked', JSON.stringify(props))
console.log('PASS editor-default link rel, markdown list marker')

// Real posts pasted from Windows keep stray carriage returns. Haklex shows them as collapsed
// whitespace; Chrome breaks the line on a CR in Suzuri's pre-wrap text, leaving empty bullets.
const crs = converted(state(
  list('bullet', [item(text('\rZustand 还有')), item(text('一样\r的数据')), item(text('Vue', 1), text('\r'), text('React'))]),
  { type: 'heading', tag: 'h2', children: [text('标题\r')] }, para(text('\r\r'))))
assert.deepEqual(crs.nodes.map((n) => n.children.map((c) => c.text)), [['Zustand 还有'], ['一样 的数据'], ['Vue', ' ', 'React'], ['标题'], ['']])
assert.ok(!crs.markdown.includes('\r') && !crs.markdown.includes('&#xD;'))
assert.equal(converted(state({ type: 'code', children: [text('a\r'), { type: 'linebreak' }, text('b')] })).nodes[0].children[0].text, 'a\nb')
console.log('PASS stray carriage returns')
console.log('PASS Lexical → Plate mappings, Core projection, path inventory and loss blocking')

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
const source = { contentFormat: 'lexical', content: JSON.stringify(state(para(text('正文')))), text: '旧投影' }
const draft = { _id: new ObjectId(), title: '草稿', ...source, history: [
  { ...source, version: 4, isFullSnapshot: true },
  { version: 3, isFullSnapshot: false, refVersion: 2, baseVersion: 2, contentFormat: 'lexical' },
  { ...source, version: 2, isFullSnapshot: true },
] }
// Exercise planning, file persistence and compare-before-write with an in-memory
// collection double. No Mongo client or listener is created.
async function checkDatabase(write, conflict = false) {
  const dir = await mkdtemp(join(process.cwd(), '.verify-lexical-'))
  const collections = []
  const logged = []
  let writes = 0
  const db = { databaseName: 'sinpersonalspace-verify', collection(name) {
    return {
      find(filter) {
        collections.push(name)
        if (name === 'drafts') {
          assert.deepEqual(filter.$or[1].history.$elemMatch, { contentFormat: 'lexical', isFullSnapshot: true })
          return [draft, { ...draft, _id: new ObjectId(), contentFormat: 'markdown', history: [draft.history[0]] }]
        }
        assert.deepEqual(filter, { contentFormat: 'lexical' })
        if (name === 'posts') return [{ _id: new ObjectId(), ...source, content: JSON.stringify(state({ type: 'nested-doc' })) }]
        return []
      },
      async updateOne(filter, update) {
        writes++
        assert.equal(name, 'drafts')
        const backupFile = (await readdir(dir)).find((file) => file.startsWith('backup-'))
        const backup = BSON.EJSON.parse(await readFile(join(dir, backupFile), 'utf8'))
        assert.ok(backup.documents[0]._id.equals(draft._id))
        assert.deepEqual(backup.documents[0].original.history, draft.history)
        assert.deepEqual(filter.history.$eq, writes === 1 ? draft.history : [draft.history[0]])
        const set = update.$set
        assert.equal(set['history.0.contentFormat'], 'plate')
        assert.equal(Object.hasOwn(set, 'history.2.content'), false, 'keep referenced baseline')
        assert.equal(Object.hasOwn(set, 'history.1.content'), false, 'keep delta')
        if (writes === 1) {
          assert.equal(set.contentFormat, 'plate')
          assert.equal(set.text.trim(), '正文')
        } else assert.equal(Object.hasOwn(set, 'content'), false)
        return { matchedCount: conflict ? 0 : 1 }
      },
    }
  } }
  try {
    const run = migrateDatabase(db, { report: dir, write }, (line) => logged.push(JSON.parse(line)))
    if (conflict) await assert.rejects(run, /备份后发生变动/)
    else await run
    assert.deepEqual(collections, ['posts', 'notes', 'pages', 'ai_translations', 'drafts'])
    assert.equal(writes, write ? conflict ? 1 : 2 : 0)
    const files = await readdir(dir)
    assert.equal(files.some((f) => f.startsWith('backup-')), write)
    const persisted = JSON.parse(await readFile(join(dir, files.find((f) => /^report-.*\.json$/.test(f))), 'utf8'))
    assert.deepEqual(persisted.documents, logged)
    assert.equal(logged[0].write, 'skipped')
    assert.equal(logged[1].diff.firstChangedLine, 1)
    assert.equal(logged[1].write, write ? conflict ? 'conflict' : 'written' : 'dry-run')
    assert.equal(logged[3].write, 'skipped')
    const md = await readFile(join(dir, files.find((f) => f.endsWith('.md'))), 'utf8')
    for (const token of ['nested-doc', 'history.2', '差量', '旧投影']) assert.ok(md.includes(token))
  } finally {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  }
}
await checkDatabase(false)
await checkDatabase(true)
await checkDatabase(true, true)
console.log('PASS dry-run reports, BSON backup before writes, snapshot dependencies and concurrent edits (offline)')
