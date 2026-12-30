// Plate 正文（apps/web/components/plate-content.tsx）用真实的 @suzuri/editor 渲染：
// 合法信封完整保留 Suzuri 原生中性静态标记与 ReaderPane 级交互钩子（标题 id、预计算 Shiki 紧凑代码框、
// 懒加载 Mermaid、单图与画廊灯箱、实况图、原生提示框、推文/白名单嵌入、剧透、折叠与脚注），
// 坏信封、坏 JSON、未知节点一律退回传进来的 Markdown 兜底，不让详情页报错。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { i18nServer } from './lib/i18n-mock.mjs'

const web = new URL('../apps/web/', import.meta.url)
const require = createRequire(new URL('package.json', web))
const ts = require('typescript')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const dist = new URL('node_modules/@suzuri/editor/dist/', web)
const schema = await import(new URL('schema/index.js', dist))
const staticEntry = await import(new URL('static/index.js', dist))
const i18n = i18nServer(ts)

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

// 代码框用真实组件：验证预高亮同步输出（不依赖 Haklex icons）
const codeFrame = load('code-frame.tsx', {
  'next/cache': { cacheLife() {} },
  shiki: {
    bundledLanguages: { ts: true, typescript: true },
    codeToHtml: async (code, { lang }) => `<pre class="shiki" data-hl="${lang}"><code>${code}</code></pre>`,
  },
  './code-copy': { default: ({ code, className }) => createElement('button', { className, 'data-copy': code }) },
})

const plateEmbed = load('plate-embed.tsx', {
  '@suzuri/editor/schema': schema,
  './tweet': { TweetEmbed: ({ url }) => createElement('div', { 'data-tweet-embed': url }) },
})

const sharedParticipants = (() => {
  const mod = { exports: {} }
  const code = ts.transpileModule(
    readFileSync(new URL('../shared/ai-dialogue-participants.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require, URL })
  return mod.exports
})()

const liveParticipants = sharedParticipants.buildSiteAiDialogueParticipants({
  ownerName: '站长',
  ownerAvatar: 'https://img.example/owner.webp',
  speakers: [
    {
      id: 'yozora-helper',
      name: '夜空助手',
      avatar: 'https://img.example/helper.webp',
      provider: 'anthropic',
      model: 'Claude Opus',
    },
  ],
})

const observedInteractionKeys = []

const plate = load('plate-content.tsx', {
  '@suzuri/editor/schema': schema,
  '@suzuri/editor/static': staticEntry,
  '../lib/ai-dialogue': {
    getAiDialogueParticipants: async () => liveParticipants,
    serializeAiDialogueParticipants: sharedParticipants.serializeAiDialogueParticipants,
  },
  '../lib/i18n/server': i18n,
  './code-frame': codeFrame,
  './plate-embed': plateEmbed,
  './plate-interactions': {
    default: ({ children, variant, aiDialogueKey }) => {
      observedInteractionKeys.push(aiDialogueKey)
      return createElement('div', { className: 'article-plate', 'data-variant': variant, 'data-ai-key': aiDialogueKey }, children)
    },
    PlateGallery: ({ layout, items }) =>
      createElement(
        'div',
        { className: 'plate-gallery', 'data-gallery-layout': layout },
        items.map((item, i) => createElement('button', { key: i, type: 'button', className: 'plate-zoom' }, createElement('img', { src: item.url, alt: item.alt ?? '' }))),
      ),
  },
  './plate-live-photo': {
    default: (props) => createElement('div', { 'data-suzuri-live-photo': '', 'data-live': props.videoUrl, 'data-cover': props.url }),
  },
  './plate-mermaid': {
    default: ({ code }) => createElement('div', { 'data-plate-mermaid': 'pending' }, code),
  },
  './render-fallback': { default: ({ children }) => children },
}).default

const fallback = createElement('p', { 'data-fallback': '' }, 'Markdown 兜底')
const render = async (content, variant) => renderToStaticMarkup(await plate({ content, variant, children: fallback }))

const envelope = schema.createEnvelope({
  children: [
    { type: 'heading', level: 2, children: [{ text: '安装' }] },
    { type: 'heading', level: 2, children: [{ text: '安装' }] },
    {
      type: 'paragraph',
      textAlign: 'center',
      children: [
        { text: '运行 ' },
        { text: 'pnpm dev', code: true },
        { text: ' · ' },
        { text: '星光', color: '#e0a6e8', backgroundColor: 'rgba(155, 79, 150, 0.18)' },
        { text: ' · ' },
        { text: '剧透片段', spoiler: true },
        { type: 'authorNote', content: 'PRIVATE_AUTHOR_NOTE', children: [{ text: '' }] },
        { type: 'footnoteReference', ref: '1', children: [{ text: '' }] },
      ],
    },
    { type: 'codeBlock', language: 'TS', children: [{ text: 'const a = 1' }] },
    { type: 'codeBlock', language: 'mermaid', children: [{ text: 'flowchart LR\n  A --> B' }] },
    { type: 'image', url: 'https://img.example/a.webp', alt: '星空', width: '60%', children: [{ text: '图注' }] },
    {
      type: 'gallery',
      layout: 'carousel',
      columns: 3,
      items: [
        { url: 'https://img.example/g1.webp', alt: '图一', caption: '说明一' },
        { url: 'https://img.example/g2.webp', alt: '图二' },
      ],
      children: [{ text: '' }],
    },
    { type: 'livePhoto', url: 'https://img.example/c.jpg', videoUrl: 'https://img.example/c.mp4', children: [{ text: '' }] },
    ...['note', 'tip', 'warning', 'important', 'caution', undefined].map((variant) => ({
      type: 'callout',
      variant,
      icon: '⚠️',
      children: [{ type: 'paragraph', children: [{ text: '正文' }] }],
    })),
    {
      type: 'details',
      children: [
        { type: 'summary', children: [{ text: '展开细节' }] },
        { type: 'paragraph', children: [{ text: '折叠内容' }] },
      ],
    },
    { type: 'mediaEmbed', url: 'https://x.com/platejs/status/1800000000000000000', children: [{ text: '' }] },
    { type: 'mediaEmbed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', children: [{ text: '' }] },
    {
      type: 'paragraph',
      children: [
        { text: '阅读' },
        { type: 'link', url: 'https://example.test', children: [{ text: '文档' }] },
        { text: '，公式' },
        { type: 'inlineEquation', latex: 'x+y', children: [{ text: '' }] },
        { text: '。' },
      ],
    },
    { type: 'equation', latex: 'e^{i\\pi}+1=0', children: [{ text: '' }] },
    {
      type: 'aiDialogue',
      provider: 'anthropic',
      model: 'Claude Opus',
      speakerId: 'yozora-helper',
      assistantName: '旧快照名',
      assistantAvatar: 'https://img.example/old-helper.webp',
      autoplay: true,
      messages: [
        { id: 'turn-1', role: 'user', content: '行内代码 `bindAiDialogue` 怎么用？' },
        {
          id: 'turn-2',
          role: 'assistant',
          thinkingDuration: '1.8s',
          thinking: '先确认容器节点，再调用绑定函数。',
          content: '调用 `bindAiDialogue(el)`，公式 $a^2+b^2=c^2$。\n\n```ts\nconst c = bindAiDialogue(el)\n```',
        },
        {
          id: 'turn-3',
          role: 'assistant',
          speakerId: 'deleted-preset',
          provider: 'google',
          name: '已删预设快照',
          avatar: 'https://img.example/retired.webp',
          content: '预设已删时回退到文档快照。',
        },
      ],
      children: [{ text: '' }],
    },
    {
      type: 'linkCard',
      url: 'https://example.test/default',
      title: 'Default LinkCard',
      description: 'Legacy untinted bookmark',
      children: [{ text: '' }],
    },
    {
      type: 'linkCard',
      url: 'https://example.test/celadon',
      title: 'Celadon Paper Card',
      tint: 'celadon',
      surface: 'light',
      children: [{ text: '' }],
    },
    {
      type: 'linkCard',
      url: 'https://example.test/cover-auto',
      title: 'Cover Auto Card',
      image: 'https://img.example/cover.png',
      tint: 'auto',
      tintColor: '#2B5F9E',
      children: [{ text: '' }],
    },
    {
      type: 'linkCard',
      url: 'https://example.test/custom-dark',
      title: 'Custom Dark Card',
      tint: 'custom',
      tintColor: '#B85D3B',
      surface: 'dark',
      children: [{ text: '' }],
    },
    { type: 'footnoteDefinition', ref: '1', children: [{ type: 'paragraph', children: [{ text: '脚注说明' }] }] },
  ],
})

const html = await render(JSON.stringify(envelope))
assert.ok(html.includes('class="article-plate" data-variant="article"'), '外层与 Markdown .article-body 解耦')
assert.ok(typeof observedInteractionKeys[0] === 'string' && observedInteractionKeys[0].length > 0, 'PlateContent 应传给 PlateInteractions 紧凑的 aiDialogueKey')
assert.ok(html.includes('data-suzuri-ai-dialogue'), 'aiDialogue 静态容器已渲染')
assert.ok(html.includes('夜空助手') && html.includes('https://img.example/helper.webp'), '实时 speakerId 预设覆盖文档快照')
assert.equal(html.includes('旧快照名'), false, '被实时预设覆盖的旧快照名不应出现')
assert.ok(html.includes('已删预设快照') && html.includes('https://img.example/retired.webp'), '已删预设自动回退到文档快照')
assert.ok(html.includes('Thought for 1.8s') && html.includes('data-ai-copy-source'), 'Thinking 折叠与复制源码属性完整输出')
assert.ok(html.includes('suzuri-ai-code'), 'aiDialogue 内代码块已渲染')
const interactionsSrc = readFileSync(new URL('components/plate-interactions.tsx', web), 'utf8')
assert.ok(
  interactionsSrc.includes('@suzuri/editor/ai-dialogue') &&
    interactionsSrc.includes('bindAiDialogue(') &&
    interactionsSrc.includes('controller.skip()') &&
    interactionsSrc.includes('controller.dispose()'),
  'plate-interactions.tsx 必须挂载 bindAiDialogue、重绑定 skip() 且卸载 dispose()',
)
assert.equal(html.includes('article-body'), false, '不再复用 .article-body 避免表格被压扁')
assert.ok(html.includes('suzuri-root'), 'Suzuri 正文根元素在 .article-plate 里')
assert.ok(html.includes('id="安装"') && html.includes('id="安装-2"'), '标题带目录用的 id，重名加序号')
assert.ok(html.includes('class="plate-code-frame"') && html.includes('data-hl="ts"') && html.includes('data-copy="const a = 1"'), '代码块预先 Shiki 高亮并同步输出')
assert.ok(html.includes('data-language="mermaid"') && html.includes('data-plate-mermaid="pending"'), 'Mermaid 代码块交给懒加载组件')
assert.ok(html.includes('class="plate-zoom plate-image-btn"') && html.includes('src="https://img.example/a.webp"') && html.includes('width:60%'), '单图可灯箱放大并保留宽度')
assert.ok(html.includes('data-gallery-layout="carousel"') && html.includes('src="https://img.example/g1.webp"'), '画廊渲染并接入灯箱')
assert.ok(html.includes('data-live="https://img.example/c.mp4"'), '实况图交给客户端播放器')
assert.ok(html.includes('data-variant="warning"') && !html.includes('plate-callout'), '提示框保持 Suzuri 原生中性渲染')
assert.ok(html.includes('data-spoiler="true"'), '剧透节点输出 data-spoiler')
assert.equal(html.includes('PRIVATE_AUTHOR_NOTE'), false, '静态渲染不泄露 authorNote')
assert.ok(html.includes('data-tweet-embed="https://x.com/platejs/status/1800000000000000000"'), '推文嵌入走 TweetEmbed')
assert.ok(html.includes('<iframe') && html.includes('youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'YouTube 嵌入走白名单 sandbox iframe')
assert.ok(html.includes('https://example.test') && html.includes('x+y') && html.includes('class="katex'), '行内链接与 KaTeX 公式已渲染')
assert.ok(html.includes('suzuri--fn-1') && html.includes('展开细节'), '脚注与折叠块已渲染')
assert.ok(
  html.includes('Default LinkCard') &&
    html.includes('data-tint="default"') &&
    html.includes('data-tint="celadon"') &&
    html.includes('data-surface="light"') &&
    html.includes('data-tint="auto"') &&
    html.includes('data-tint="custom"') &&
    html.includes('data-surface="dark"') &&
    html.includes('--suzuri-lc-h:') &&
    html.includes('--suzuri-lc-c:'),
  'LinkCard v2 默认/预设染纸/From cover/Custom 与明暗锁定均通过原生 LinkCardVisual 完整渲染',
)
assert.ok(!html.includes('\uFEFF'), '静态 HTML 的行内节点旁不应有 U+FEFF')
assert.equal(html.includes('data-fallback'), false)

const note = await render(JSON.stringify(envelope), 'note')
assert.ok(note.includes('class="article-plate" data-variant="note"') && note.includes('font-serif'), '手记保留 data-variant="note" 与衬线体')

const drifted = structuredClone(envelope)
drifted.schema.fingerprint = 'fnv1a64:1773c30bd0e7acb8'
assert.ok((await render(JSON.stringify(drifted))).includes('id="安装"'), 'Suzuri 升级后旧指纹 1773c30bd0e7acb8 正文照常渲染')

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

console.log('PASS Plate body renders with neutral Suzuri markup, pre-highlighted Shiki, Mermaid, Gallery, LivePhoto, Tweet/Embed, Spoiler, Details & KaTeX; invalid envelopes fall back to Markdown')
