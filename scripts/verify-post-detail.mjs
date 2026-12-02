import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { i18nServer } from './lib/i18n-mock.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const i18n = i18nServer(ts)
const { renderToStaticMarkup } = require('react-dom/server')
const source = readFileSync(new URL('../apps/web/components/post-detail.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
let failure
let siteCopyright = { text: '本文采用 CC BY-NC-SA 4.0 许可' }
let aiState = { summary: null, languages: [], locale: 'zh', translation: null }
let request
const post = { id: 'post-id', count: { read: 3, like: 1 }, title: '测试', created: '2026-10-22T00:00:00Z', category: { name: '学习', slug: 'study&think' }, text: '## 标题\n\n- 条目\n\n```js\nconst x = 1\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n[链接](https://example.com)\n\n[危险](javascript:alert(1))\n\n<script>alert(1)</script>', related: [{ id: 'rel-a', title: '关联的那篇', href: '/posts/technology/a' }], copyright: true }
// 正文组件 article-body 用真实代码，富文本渲染器换成替身：只标记收到的 content 并原样输出兜底 children。
const { createElement } = require('react')
const bodyCode = ts.transpileModule(readFileSync(new URL('../apps/web/components/article-body.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const articleBody = { exports: {} }
// 代码框 code-frame 也用真实代码，依赖和正文一样换成替身。
const codeFrame = { exports: {} }
const bodyRequire = (id) => id.endsWith('.css') ? {} : id === './code-frame' ? codeFrame.exports : id === 'next/cache' ? { cacheLife() {} } : id === 'shiki' ? { bundledLanguages: {}, codeToHtml: async () => '' } : id === '../lib/config' ? { getApiUrl: () => 'http://api.test' } : id === './code-copy' ? { default: ({ code }) => createElement('button', { 'data-copy': code }) } : id === './rich-content' ? { default: ({ content, apiUrl, children }) => createElement('div', { 'data-rich': content, 'data-api': apiUrl }, children) } : id === './plate-content' ? { default: ({ content, variant, children }) => createElement('div', { 'data-plate': content, 'data-variant': variant }, children) } : require(id)
const codeFrameCode = ts.transpileModule(readFileSync(new URL('../apps/web/components/code-frame.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
vm.runInNewContext(codeFrameCode, { module: codeFrame, exports: codeFrame.exports, require: bodyRequire })
vm.runInNewContext(bodyCode, { module: articleBody, exports: articleBody.exports, require: bodyRequire })
const module = { exports: {} }
vm.runInNewContext(code, {
  module, exports: module.exports,
  require: (id) => id.endsWith('.css') ? {} : id === '../lib/i18n/server' ? i18n : id === './load-error' ? { default: function LoadError() {} } : id === './locale-provider' ? { default: (props) => require('react').createElement('a', props) } : id === './article-aside' ? { default: () => null } : id === './article-toc' ? { default: () => null } : id === './back-link' ? { default: () => null } : id === './island-reading' ? { default: () => null } : id === '../lib/date' ? { formatDate: (v) => String(v) } : id === './notifications' ? { ArticleNotifications: () => null, ReadingCount: () => null, ReadCount: ({ count }) => `阅读 ${count}` } : id === './article-body' ? articleBody.exports : id === './comments' ? { default: () => null } : id === './article-ai' ? { loadArticleAi: async () => aiState, ArticleLanguages: () => null, ArticleAiNotes: () => null } : id === './article-stats' ? { default: ({ read }) => `阅读 ${read}` } : id === './post-copyright' ? { default: ({ license, link, author }) => `${license.text} ${link} ${author}` } : id === './post-outdated' ? { default: () => null } : id === '../lib/config' ? { getApiUrl: () => 'http://api.test' } : id === '../lib/blog-data' ? { getSiteContent: async () => ({ copyright: siteCopyright }), getSiteSettings: async () => ({ ownerName: 'Sin', siteUrl: 'https://example.test' }), getPost: async (...args) => { request = args; if (failure === 'missing') return null; if (failure) throw failure; return post } } : require(id),
})
const render = (category = 'study%26think', slug = 'test') => module.exports.default({ params: Promise.resolve({ category, slug }) })
const html = renderToStaticMarkup(await render())
assert.deepEqual(Array.from(request), ['study%26think', 'test', 'zh'])
assert.ok(html.includes('<h2 id="标题">标题</h2>') && html.includes('<li>条目</li>'), 'Markdown 标题带目录锚点 id')
// 目录锚点：重名标题加序号，去掉标点，空标题退回 section。
const slug = articleBody.exports.createSlugger()
assert.deepEqual(['Hello World!', 'Hello World', '什么是 zod？', '？？'].map(slug), ['hello-world', 'hello-world-1', '什么是-zod', 'section'])
assert.ok(html.includes('<table>') && html.includes('<pre>'))
assert.ok(html.includes('阅读 3'), '详情页显示阅读数')
assert.ok(html.includes('本文采用 CC BY-NC-SA 4.0 许可'), '开了版权注明的文章显示后台写的版权说明')
post.copyright = false
assert.equal(renderToStaticMarkup(await render()).includes('CC BY-NC-SA'), false, '关掉版权注明就不显示')
post.copyright = true
siteCopyright = null
assert.equal(renderToStaticMarkup(await render()).includes('CC BY-NC-SA'), false, '后台没写版权说明就不显示')
siteCopyright = { text: '本文采用 CC BY-NC-SA 4.0 许可' }
assert.ok(html.includes('aria-label="关联阅读"') && html.includes('href="/posts/technology/a"') && html.includes('关联的那篇'), '后台设的关联阅读出现在文末')
assert.ok(html.includes('href="https://example.com"'))
assert.equal(html.includes('<script'), false)
assert.equal(html.includes('href="javascript:'), false)
// 英文页面：有翻译时标题和正文换成译文；没有翻译时显示中文原文，标题与正文标 lang="zh-CN"
aiState = { summary: null, languages: ['en'], locale: 'en', translation: { title: 'Translated', text: '## Heading EN', contentFormat: 'markdown' } }
const translated = renderToStaticMarkup(await render())
assert.ok(translated.includes('>Translated</h1>') && translated.includes('<h2 id="heading-en">Heading EN</h2>'), '有翻译时标题和正文换成译文')
aiState = { summary: null, languages: [], locale: 'en', translation: null, original: 'zh-CN' }
const original = renderToStaticMarkup(await render())
assert.ok(original.includes('lang="zh-CN">测试</h1>') && original.includes('<div lang="zh-CN"><div class="article-body">'), '没有翻译时显示中文原文并标明语言')
aiState = { summary: null, languages: [], locale: 'zh', translation: null }
post.contentFormat = 'lexical'
post.content = '{"root":{"type":"root","version":1,"children":[],"format":"","indent":0,"direction":null}}'
const richHtml = renderToStaticMarkup(await render())
assert.ok(richHtml.includes('data-rich=') && richHtml.includes('data-api="http://api.test"'))
assert.ok(richHtml.includes('<h2 id="标题">标题</h2>'), 'Markdown 作为富文本的兜底 children 传入')
assert.equal(richHtml.includes('简化阅读版'), false)
post.contentFormat = 'plate'
post.content = '{"document":{"children":[]},"schema":{"kind":"named","id":"suzuri","version":1,"fingerprint":"x"}}'
const plateHtml = renderToStaticMarkup(await render())
assert.ok(plateHtml.includes('data-plate=') && !plateHtml.includes('data-rich='), 'Plate 正文交给 Suzuri 渲染，不走 Haklex')
assert.ok(plateHtml.includes('<h2 id="标题">标题</h2>'), 'Markdown 作为 Plate 的兜底 children 传入')
delete post.content
assert.equal(renderToStaticMarkup(await render()).includes('data-plate='), false, 'plate 但没有 content 时只用 Markdown')
post.contentFormat = 'lexical'
assert.equal(renderToStaticMarkup(await render()).includes('data-rich='), false, 'lexical 但没有 content 时只用 Markdown')
delete post.text
assert.ok(renderToStaticMarkup(await render()).includes('暂时没有可展示的正文'))
failure = 'missing'
await assert.rejects(render(), (error) => error.digest === 'NEXT_HTTP_ERROR_FALLBACK;404')
failure = new Error('network')
const errorView = await render()
assert.equal(errorView.type.name, 'LoadError')
assert.equal(errorView.props.href, '/posts/study%26think/test')
await assert.rejects(render('%zz'), (error) => error.digest === 'NEXT_HTTP_ERROR_FALLBACK;404')

// AC-5：当 Shiki 支持目标语言时，Markdown 正文在 ArticleBody 顶层按 Remark AST 预高亮并把 HTML 同步传入 CodeFrame（不走子级 async HighlightedCode）
let shikiHighlightCalls = 0
const receivedCodeFrames = []
const shikiCodeFrame = { exports: {} }
const shikiArticleBody = { exports: {} }
const shikiRequire = (id) =>
  id.endsWith('.css') ? {} :
  id === './code-frame' ? {
    ...shikiCodeFrame.exports,
    default: (props) => {
      receivedCodeFrames.push({ code: props.code, lang: props.lang, hasHtml: props.html !== undefined })
      return shikiCodeFrame.exports.default(props)
    },
  } :
  id === 'next/cache' ? { cacheLife() {} } :
  id === 'shiki' ? {
    bundledLanguages: { js: true, ts: true },
    codeToHtml: async (code, { lang }) => {
      if (lang !== 'js' && lang !== 'ts' && lang !== 'text') {
        throw new Error(`Unsupported Shiki language: ${lang}`)
      }
      shikiHighlightCalls++
      return `<pre class="shiki" data-prehighlighted="${lang}"><code>${code}</code></pre>`
    },
  } :
  id === '../lib/config' ? { getApiUrl: () => 'http://api.test' } :
  id === './code-copy' ? { default: ({ code }) => createElement('button', { 'data-copy': code }) } :
  id === './rich-content' ? { default: ({ children }) => children } :
  id === './plate-content' ? { default: ({ children }) => children } :
  require(id)
vm.runInNewContext(codeFrameCode, { module: shikiCodeFrame, exports: shikiCodeFrame.exports, require: shikiRequire })
vm.runInNewContext(bodyCode, { module: shikiArticleBody, exports: shikiArticleBody.exports, require: shikiRequire })

// 1) 普通围栏 + 列表项围栏 + 混合引用前缀围栏 + 缩进代码块
const complexMd = [
  '前文',
  '',
  '```js',
  'const answer = 42',
  '```',
  '',
  '- 列表条目',
  '',
  '  ```ts',
  '  const inList: number = 1',
  '  ```',
  '',
  '> ```js',
  '>const tightQuote = 2',
  '>   const spacedQuote = 3',
  '>```',
  '',
  '    const indentedPlain = 4',
].join('\n')
const preEl = shikiArticleBody.exports.default({ text: complexMd, emptyText: '' })
// PrehighlightedMarkdown 是顶层 async 组件，await 一次后返回完全同步的 Markdown 树，renderToStaticMarkup 可直接渲染
const resolvedTree = await preEl.type(preEl.props)
const preHtml = renderToStaticMarkup(resolvedTree)
assert.equal(shikiHighlightCalls, 3, '普通/列表项/混合引用前缀 3 个受支持语言代码块各预高亮一次')
assert.ok(preHtml.includes('data-prehighlighted="js"') && preHtml.includes('data-copy="const answer = 42"') && preHtml.includes('data-lang="js"'), 'CodeFrame 同步输出预高亮 Shiki HTML、复制按钮和本地语言标签')
assert.ok(preHtml.includes('const inList: number = 1') && preHtml.includes('data-prehighlighted="ts"'), '列表项内围栏代码块应同步命中预高亮')
assert.ok(preHtml.includes('const tightQuote = 2') && preHtml.includes('  const spacedQuote = 3'), '混合引用前缀围栏代码块应同步命中预高亮')
assert.ok(preHtml.includes('const indentedPlain = 4'), '无语言缩进代码块保持纯文本同步渲染')
assert.deepEqual(
  receivedCodeFrames.filter((item) => item.lang === 'js' || item.lang === 'ts').map((item) => item.hasHtml),
  [true, true, true],
  '所有受支持语言的代码块都必须收到同步预高亮 html（不得为 undefined）',
)

// 2) 未闭合围栏同样必须命中 Remark AST 预高亮（绝不为 undefined）
receivedCodeFrames.length = 0
const unclosedMd = '```js\nconst unclosed = true\nconsole.log(unclosed)'
const unclosedEl = shikiArticleBody.exports.default({ text: unclosedMd, emptyText: '' })
const unclosedHtml = renderToStaticMarkup(await unclosedEl.type(unclosedEl.props))
assert.equal(shikiHighlightCalls, 4, '未闭合围栏代码块在顶层预高亮一次')
assert.ok(unclosedHtml.includes('data-prehighlighted="js"') && unclosedHtml.includes('const unclosed = true'), '未闭合围栏应同步输出预高亮 HTML')
assert.deepEqual(receivedCodeFrames, [{ code: 'const unclosed = true\nconsole.log(unclosed)', lang: 'js', hasHtml: true }], '未闭合围栏收到的预高亮 html 不得为 undefined')

// 3) Object.prototype 键名（constructor / __proto__ / toString）既不能触发 Shiki 崩溃，也不能把原型值当成语言标签
assert.equal(shikiCodeFrame.exports.canHighlight('constructor'), false, 'constructor 不是 Shiki 内置语言')
assert.equal(shikiCodeFrame.exports.canHighlight('__proto__'), false, '__proto__ 不是 Shiki 内置语言')
assert.equal(shikiCodeFrame.exports.formatCodeLanguage('constructor'), 'constructor', 'constructor 不得命中 Object.prototype.constructor')
assert.equal(shikiCodeFrame.exports.formatCodeLanguage('__proto__'), '__proto__', '__proto__ 不得命中 Object.prototype.__proto__')
assert.equal(shikiCodeFrame.exports.formatCodeLanguage('toString'), 'toString', 'toString 不得命中 Object.prototype.toString')
const protoMd = [
  '```constructor',
  'const a = 1',
  '```',
  '',
  '```__proto__',
  'const b = 2',
  '```',
].join('\n')
const callsBeforeProto = shikiHighlightCalls
const protoEl = shikiArticleBody.exports.default({ text: protoMd, emptyText: '' })
const protoHtml = renderToStaticMarkup(protoEl)
assert.equal(shikiHighlightCalls, callsBeforeProto, 'constructor / __proto__ 代码块不得调用 Shiki')
assert.ok(protoHtml.includes('const a = 1') && protoHtml.includes('const b = 2'), '原型键名代码块应以纯文本同步渲染')
assert.ok(protoHtml.includes('<span class="code-lang-label">constructor</span>'), 'constructor 标签原样显示')
assert.ok(protoHtml.includes('<span class="code-lang-label">__proto__</span>'), '__proto__ 标签原样显示')
assert.equal(protoHtml.includes('[native code]') || protoHtml.includes('[object Object]'), false, '不得泄露 Object.prototype 属性值')
const fallbackHighlightHtml = await shikiCodeFrame.exports.highlight('plain', 'constructor')
assert.ok(fallbackHighlightHtml.includes('data-prehighlighted="text"'), '直接调用 highlight 传入原型键名时回退到 text')

console.log('PASS detail routes, AI translation follows the site language with Chinese fallback, Markdown/GFM, HTML/script safety, Lexical rich renderer with Markdown fallback, 404 and retry')
