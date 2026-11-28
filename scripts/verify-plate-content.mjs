// Plate 正文（apps/web/components/plate-content.tsx）用真实的 @suzuri/editor 渲染：
// 合法信封完整保留 Suzuri 原生静态标记（标题 id、紧凑代码框 + 复制按钮、图片、语义提示框、实况图和公式），
// 坏信封、坏 JSON、未知节点一律退回传进来的 Markdown 兜底，不让详情页报错。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const web = new URL('../apps/web/', import.meta.url)
const require = createRequire(new URL('package.json', web))
const ts = require('typescript')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const dist = new URL('node_modules/@suzuri/editor/dist/', web)
const schema = await import(new URL('schema/index.js', dist))
const staticEntry = await import(new URL('static/index.js', dist))

const load = (file, mocks) => {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(new URL(`components/${file}`, web), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (id) => (id.endsWith('.css') ? {} : id in mocks ? mocks[id] : require(id)),
  })
  return module.exports
}

const codeFrame = load('code-frame.tsx', {
  'next/cache': { cacheLife() {} },
  shiki: { bundledLanguages: {}, codeToHtml: async () => '' },
  '@haklex/rich-renderer-codeblock/icons': { LanguageIcon: () => null },
  './code-copy': { default: ({ code, className }) => createElement('button', { className, 'data-copy': code }) },
})

const plateEmbed = load('plate-embed.tsx', {
  '@suzuri/editor/schema': schema,
  './tweet': { TweetEmbed: ({ url }) => createElement('div', { 'data-tweet-embed': url }) },
})

const plate = load('plate-content.tsx', {
  '@suzuri/editor/schema': schema,
  '@suzuri/editor/static': staticEntry,
  './code-frame': codeFrame,
  './plate-embed': plateEmbed,
  './plate-interactions': { default: ({ children, variant }) => createElement('div', { className: 'article-plate', 'data-variant': variant }, children) },
  './render-fallback': { default: ({ children }) => children },
}).default

const fallback = createElement('p', { 'data-fallback': '' }, 'Markdown 兜底')
const render = async (content, variant) => renderToStaticMarkup(await plate({ content, variant, children: fallback }))

const envelope = schema.createEnvelope({
  children: [
    { type: 'heading', level: 2, children: [{ text: '安装' }] },
    { type: 'heading', level: 2, children: [{ text: '安装' }] },
    { type: 'paragraph', textAlign: 'center', children: [
      { text: '运行 ' }, { text: 'pnpm dev', code: true }, { text: ' · ' },
      { text: '星光', color: '#e0a6e8', backgroundColor: 'rgba(155, 79, 150, 0.18)' },
      { text: ' · H' }, { text: '2', script: 'sub' }, { text: 'O · x' }, { text: '2', script: 'sup' },
      { text: ' · ' }, { text: '⌘K', kbd: true },
      { type: 'footnoteReference', ref: '1', children: [{ text: '' }] },
    ] },
    { type: 'codeBlock', language: 'TS', children: [{ text: 'const a = 1' }] },
    { type: 'image', url: 'https://img.example/a.webp', alt: '星空', width: '60%', children: [{ text: '图注' }] },
    { type: 'livePhoto', url: 'https://img.example/c.jpg', videoUrl: 'https://img.example/c.mp4', children: [{ text: '' }] },
    ...['note', 'tip', 'warning', 'important', 'caution', undefined].map((variant) => ({
      type: 'callout', variant, icon: '⚠️', children: [{ type: 'paragraph', children: [{ text: '正文' }] }],
    })),
    { type: 'details', children: [
      { type: 'summary', children: [{ text: '展开细节' }] },
      { type: 'paragraph', children: [{ text: '折叠内容' }] },
    ] },
    { type: 'tabs', children: [
      { type: 'tabItem', id: 'a', label: 'Tab A', children: [{ type: 'codeBlock', language: 'ts', children: [{ text: 'const t = 1' }] }] },
      { type: 'tabItem', id: 'b', label: 'Tab B', children: [{ type: 'paragraph', children: [{ text: '第二页' }] }] },
    ] },
    { type: 'linkCard', url: 'https://platejs.org', title: 'Plate', description: 'Editor framework', siteName: 'platejs.org', children: [{ text: '' }] },
    { type: 'paragraph', children: [
      { text: '阅读' }, { type: 'link', url: 'https://example.test', children: [{ text: '文档' }] },
      { text: '，公式' }, { type: 'inlineEquation', latex: 'x+y', children: [{ text: '' }] }, { text: '。' },
    ] },
    { type: 'equation', latex: 'e^{i\\pi}+1=0', children: [{ text: '' }] },
    { type: 'footnoteDefinition', ref: '1', children: [{ type: 'paragraph', children: [{ text: '脚注详情' }] }] },
    // Phase C nodes
    { type: 'toc', children: [{ text: '' }] },
    { type: 'paragraph', children: [
      { text: '剧透片段', spoiler: true }, { text: ' · ' },
      { type: 'ruby', ruby: 'にほんご', children: [{ text: '日本語' }] }, { text: ' · ' },
      { type: 'tag', label: 'Suzuri', tone: 'neutral', children: [{ text: '' }] }, { text: ' · ' },
      { type: 'mention', value: 'sin6626', platform: 'github', url: 'https://github.com/sin6626', children: [{ text: '' }] }, { text: ' · ' },
      { type: 'date', value: '2026-11-29', children: [{ text: '' }] },
      { type: 'comment', content: '作者隐藏批注', children: [{ text: '' }] },
    ] },
    { type: 'columnGroup', layout: [50, 50], children: [
      { type: 'column', children: [{ type: 'paragraph', children: [{ text: '左栏' }] }] },
      { type: 'column', children: [{ type: 'paragraph', children: [{ text: '右栏' }] }] },
    ] },
    { type: 'gallery', layout: 'grid', columns: 2, items: [
      { url: 'https://img.example/g1.webp', alt: '画廊一' },
      { url: 'https://img.example/g2.webp', alt: '画廊二' },
    ], children: [{ text: '' }] },
    { type: 'mermaid', code: 'graph TD\n  A --> B', caption: '流程', children: [{ text: '' }] },
    { type: 'excalidraw', data: { elements: [{ type: 'rectangle', x: 0, y: 0, width: 120, height: 60 }] }, caption: '草图', children: [{ text: '' }] },
    { type: 'video', url: 'https://media.example/demo.mp4', poster: 'https://img.example/poster.webp', caption: '视频', children: [{ text: '' }] },
    { type: 'audio', url: 'https://media.example/bgm.mp3', title: '背景音乐', children: [{ text: '' }] },
    { type: 'embed', url: 'https://x.com/example/status/1899999999999999999', provider: 'tweet', title: '推文', children: [{ text: '' }] },
    { type: 'embed', url: 'https://x.com/explore', provider: 'tweet', title: '无法解析ID的推文链接', children: [{ text: '' }] },
    { type: 'embed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', provider: 'youtube', title: 'YouTube 视频', children: [{ text: '' }] },
  ],
})

const html = await render(JSON.stringify(envelope))
assert.ok(!html.includes('article-body'), 'Plate 正文独立于 Markdown 样式')
assert.ok(html.includes('id="安装"') && html.includes('id="安装-2"'), '标题带唯一目录锚点')
assert.ok(html.includes('class="plate-code-frame"') && html.includes('TypeScript') && html.includes('class="plate-code-copy"'), '代码块使用紧凑顶栏与复制按钮')
assert.ok(html.includes('data-external-link="true"') && html.includes('noopener') && html.includes('noreferrer'), '外链带安全属性与外链标记')
assert.ok(html.includes('data-suzuri-live-photo') && html.includes('width:60%'))
assert.ok(html.includes('<kbd') && html.includes('<sub') && html.includes('<sup'), 'Phase B 行内标记（kbd/sub/sup）渲染')
assert.ok(html.includes('#e0a6e8') && html.includes('text-align:center'), 'Phase B 颜色与居中对齐渲染')
assert.ok(html.includes('suzuri-details') && html.includes('展开细节'), 'Phase B Details 渲染')
assert.ok(html.includes('suzuri-tab-radio') && html.includes('Tab A') && html.includes('Tab B'), 'Phase B 纯 CSS Tabs 渲染')
assert.ok(html.includes('suzuri-link-card') && html.includes('https://platejs.org'), 'Phase B LinkCard 渲染')
assert.ok(html.includes('href="#fn-1"') && html.includes('id="fn-1"') && html.includes('href="#fnref-1"'), 'Phase B 双向脚注渲染')
assert.ok(html.includes('suzuri-toc'), 'Phase C TOC 渲染')
assert.ok(html.includes('suzuri-spoiler') && html.includes('剧透片段'), 'Phase C Spoiler 渲染')
assert.ok(html.includes('<ruby') && html.includes('<rt') && html.includes('にほんご'), 'Phase C Ruby 渲染')
assert.ok(html.includes('suzuri-tag') && html.includes('Suzuri'), 'Phase C Tag 渲染')
assert.ok(html.includes('data-mention-platform="github"') && html.includes('@sin6626'), 'Phase C Mention 渲染')
assert.ok(html.includes('<time') && html.includes('2026-11-29'), 'Phase C Date 渲染')
assert.ok(html.includes('suzuri-comment-hidden') && !html.includes('作者隐藏批注'), 'Phase C Comment 在阅读态隐藏且不泄出正文')
assert.ok(html.includes('suzuri-columns') && html.includes('左栏') && html.includes('右栏'), 'Phase C Columns 渲染')
assert.ok(html.includes('suzuri-gallery') && html.includes('画廊一'), 'Phase C Gallery 渲染')
assert.ok(html.includes('suzuri-mermaid') && html.includes('graph TD'), 'Phase C Mermaid 渲染')
assert.ok(html.includes('suzuri-excalidraw') && html.includes('<svg'), 'Phase C Excalidraw 静态预览渲染')
assert.ok(html.includes('suzuri-video') && html.includes('<video'), 'Phase C Video 渲染')
assert.ok(html.includes('suzuri-audio') && html.includes('<audio'), 'Phase C Audio 渲染')
assert.ok(html.includes('data-tweet-embed="https://x.com/example/status/1899999999999999999"'), 'Phase C 合法推文 Embed 走 Yozora TweetEmbed')
assert.ok(html.includes('href="https://x.com/explore"') && html.includes('Post on X'), 'Phase C 无法解析 ID 的推文退回 Suzuri 原生中性卡片')
assert.ok(html.includes('youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'Phase C YouTube Embed 保留 Suzuri 原生沙盒 iframe')
assert.ok(!html.includes('\uFEFF'))
assert.ok(html.includes('class="katex'), '公式用 KaTeX 渲染')
assert.equal(html.includes('data-fallback'), false)

// Keep @suzuri/editor's native restrained neutral palette untouched (no Yozora brand skinning).
const sharedThemeCss = readFileSync(new URL('../shared/suzuri-theme.css', import.meta.url), 'utf8')
assert.equal(/--suzuri-[a-z-]+\s*:/.test(sharedThemeCss), false, 'shared/suzuri-theme.css must not override --suzuri-* color/theme tokens')
assert.equal(/#9b4f96|#e0a6e8|var\(--(?:primary|link|ring)\b/.test(sharedThemeCss), false, 'shared/suzuri-theme.css must not inject Yozora purple brand colors')

const note = await render(JSON.stringify(envelope), 'note')
assert.ok(note.includes('font-serif') && note.includes('data-variant="note"'), '手记使用衬线字体')

const drifted = structuredClone(envelope)
drifted.schema.fingerprint = 'fnv1a64:0000000000000000'
assert.ok((await render(JSON.stringify(drifted))).includes('id="安装"'), 'Suzuri 升级后指纹漂移的正文照常渲染')

const unknown = { ...envelope, document: { children: [{ type: 'banner', children: [{ text: 'x' }] }] } }
for (const [label, content] of [
  ['坏 JSON', '{oops'],
  ['裸文档', JSON.stringify(envelope.document)],
  ['未知节点', JSON.stringify(unknown)],
  ['不安全链接', JSON.stringify({ ...envelope, document: { children: [{ type: 'paragraph', children: [{ type: 'link', url: 'javascript:alert(1)', children: [{ text: 'x' }] }] }] } })],
  ['别的 schema', JSON.stringify({ ...envelope, schema: { ...envelope.schema, id: 'other' } })],
]) {
  assert.equal(await render(content), '<p data-fallback="">Markdown 兜底</p>', `${label}退回 Markdown`)
}

console.log('PASS Plate body renders with Suzuri markup, compact Shiki code frame, heading IDs, external links, serif notes and KaTeX; invalid envelopes fall back to Markdown')
