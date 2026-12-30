// 后台的 Plate（Suzuri）小工具：
// - hasRichContent 认 Plate 信封：只有空段落不算有内容（不会为空文章自动存草稿），有字或图片、表格等元素才算；
// - lexicalOverwriteError：已发布的旧版 Lexical 文章只能按 Lexical 保存，改存成 Plate 或 Markdown 一律拦下；
// - diffTextOf：草稿历史只存 content，Plate 的版本对比用派生出来的 Markdown。
// 用法：node scripts/verify-admin-plate.mjs（已并入 pnpm verify）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { verifyAdminPlateDraftRecovery } from './lib/verify-admin-plate-recovery.mjs'

const admin = new URL('../apps/admin/', import.meta.url)
const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const schema = await import(new URL('node_modules/@suzuri/editor/dist/schema/index.js', admin))
const load = (path, mocks = {}) => {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(new URL(`src/${path}`, admin), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => mocks[id] ?? require(id), AbortController, AbortSignal, DOMException, setTimeout, clearTimeout })
  return module.exports
}

const { isRichFormat, lexicalOverwriteError, publishFormatError } = load('shared/types/base.ts')
const { hasRichContent, richContentForComparison } = load('utils/rich-content.ts', {
  '@suzuri/editor/schema': schema,
  '~/shared/types/base': { isRichFormat },
})
const {
  diffTextOf,
  lexicalPlainText,
  plateMarkdown,
  contentFormatLabel,
  isLegacyLexicalRecoveryBlocked,
  shouldPromptDraftRecovery,
  formatChangeNotice,
} = load('utils/plate-text.ts', { '@suzuri/editor/schema': schema })

const { prepareInitialValue } = load('components/editor/plate/initial-value.ts', { '@suzuri/editor/schema': schema })
const envelope = (children) => JSON.stringify(schema.createEnvelope({ children }))
const empty = envelope([{ type: 'paragraph', children: [{ text: '' }] }, { type: 'paragraph', children: [{ text: '  ' }] }])
const words = envelope([{ type: 'paragraph', children: [{ text: '你好' }] }])
const image = envelope([{ type: 'image', url: 'https://img.example/a.png', children: [{ text: '' }] }])

assert.equal(hasRichContent(empty), false, '只有空段落的 Plate 信封不算有内容')
assert.equal(hasRichContent(JSON.parse(empty)), false, '对象形式同样认')
assert.equal(hasRichContent(words), true)
assert.equal(hasRichContent(image), true, '只有一张图片也算有内容')
assert.equal(hasRichContent(JSON.stringify({ root: { type: 'root', children: [] } })), false, 'Lexical 的判断不变')
const reordered = JSON.stringify({ schema: JSON.parse(words).schema, document: JSON.parse(words).document })
assert.equal(richContentForComparison(reordered), richContentForComparison(words), '键的顺序不同不算改动（不会多存一份草稿）')

assert.equal(isRichFormat('plate') && isRichFormat('lexical') && !isRichFormat('markdown'), true)
assert.match(lexicalOverwriteError('lexical', 'plate'), /Lexical/, '旧版 Lexical 不能存成 Plate')
assert.match(lexicalOverwriteError('lexical', 'markdown'), /Lexical/, '也不能存成 Markdown')
for (const [from, to] of [['lexical', 'lexical'], ['markdown', 'plate'], ['plate', 'plate'], [undefined, 'plate']]) {
  assert.equal(lexicalOverwriteError(from, to), null, `${from} → ${to} 可以保存`)
}

// 更新已有内容时现读库里的格式：从草稿箱 ?draftId= 打开关联草稿、恢复历史版本时页面里没有（或是过期的）已发布格式
const reads = []
const reader = (format) => async (id) => { reads.push(id); return format }
assert.match(await publishFormatError('post-1', 'plate', reader('lexical')), /Lexical/, '库里是 Lexical，草稿是 Plate：拦下')
assert.deepEqual(reads, ['post-1'], '按要更新的 id 去读')
assert.equal(await publishFormatError('post-1', 'plate', reader(undefined)), null, '没写格式的旧文章按 Markdown，可以改存')
assert.equal(await publishFormatError(undefined, 'plate', async () => { throw new Error('新建不该去读') }), null, '新建不用查')
assert.match(await publishFormatError('post-1', 'lexical', async () => { throw new Error('网络断了') }), /读不到/, '读不到格式时不放行')
for (const page of ['manage-posts', 'manage-notes', 'manage-pages']) {
  const source = readFileSync(new URL(`src/views/${page}/write.tsx`, admin), 'utf8')
  const submit = source.slice(source.indexOf('const handleSubmit'))
  assert.ok(/await publishFormatError\(\s*isString\(actualRefId\.value\)/.test(submit), `${page} 提交前按 actualRefId 现读格式`)
  assert.ok(submit.indexOf('publishFormatError') < submit.indexOf('.update(actualRefId.value'), `${page} 先查格式再更新`)
  assert.equal(/publishedFormat/.test(source), false, `${page} 不再用只在 loadPublished 里记下的格式`)
}

assert.equal(plateMarkdown(envelope([{ type: 'heading', level: 2, children: [{ text: '标题' }] }])), '## 标题')
assert.equal(plateMarkdown('{oops'), '', '坏内容得到空文本，不报错')
assert.equal(diffTextOf({ contentFormat: 'plate', content: words, text: '旧的' }), '你好', 'Plate 用派生的 Markdown 对比')
assert.equal(diffTextOf({ contentFormat: 'lexical', content: '{}', text: 'lexical text' }), 'lexical text')
const legacyLexicalContent = JSON.stringify({
  root: {
    type: 'root',
    children: [
      { type: 'heading', children: [{ type: 'text', text: '旧标题' }] },
      { type: 'paragraph', children: [{ type: 'text', text: '第一段' }, { type: 'linebreak' }, { type: 'text', text: '第二行' }] },
      { type: 'code-block', code: 'const x = 1' },
    ],
  },
})
assert.equal(
  lexicalPlainText(legacyLexicalContent),
  '旧标题\n第一段\n第二行\nconst x = 1',
  'lexicalPlainText 零依赖提取旧 Lexical 纯文本',
)
assert.equal(
  diffTextOf({ contentFormat: 'lexical', content: legacyLexicalContent }),
  '旧标题\n第一段\n第二行\nconst x = 1',
  '缺 text 的旧 Lexical 历史条目走 diffTextOf 时应提取纯文本',
)
assert.equal(diffTextOf({ contentFormat: 'markdown', text: 'md' }), 'md')

// 自动保存 → 重新打开 → 修链接 → 发布：Core 允许草稿带编辑中的占位链接（https://）保存，严格的编辑器初始化会抛错
const draft = schema.createEnvelope({ children: [
  { type: 'heading', level: 2, children: [{ text: '标题' }] },
  { type: 'paragraph', children: [{ text: '看 ' }, { type: 'link', url: 'https://', children: [{ text: '这里', bold: true }] }, { text: ' 和 ' }, { type: 'link', url: 'https://ok.example', children: [{ text: '那里' }] }] },
  { type: 'image', url: 'https://img.example/a.png', children: [{ text: '' }] },
] })
draft.document.children[1].children[1].url = 'https://' // createEnvelope 不校验，模拟 Core 草稿里存的样子
assert.equal(schema.validateDocument(draft).ok, false, '前提：占位链接过不了严格校验')
const reopened = prepareInitialValue(JSON.stringify(draft))
assert.equal(reopened.status, 'repaired', '能重新打开')
assert.deepEqual([...reopened.links], ['https://'], '只降级不合法的那个链接')
assert.ok(schema.validateDocument(reopened.value, { requireEnvelope: true }).ok, '打开的副本是合法信封')
const paragraph = reopened.value.document.children[1].children
assert.deepEqual([...paragraph.map((n) => n.type ?? n.text)], ['看 ', '这里', ' 和 ', 'link'], '占位链接的文字（连同加粗）留下，好链接不动')
assert.equal(paragraph[1].bold, true)
assert.equal(reopened.value.document.children[0].type, 'heading')
assert.equal(reopened.value.document.children[2].url, 'https://img.example/a.png', '其余内容原样')
assert.equal(draft.document.children[1].children[1].url, 'https://', '原稿对象没被改动')
// 用真实的 Suzuri 编辑器渲染一遍：原稿会让它初始化抛错，打开的副本不会
const adminRequire = createRequire(new URL('package.json', admin))
const { createElement } = adminRequire('react')
const { renderToString } = adminRequire('react-dom/server')
const { SuzuriEditor } = await import(new URL('node_modules/@suzuri/editor/dist/react/index.js', admin))
assert.throws(() => renderToString(createElement(SuzuriEditor, { initialValue: draft })), /url/, '前提：原稿直接交给编辑器会抛错')
assert.ok(renderToString(createElement(SuzuriEditor, { initialValue: reopened.value })).includes('这里'), '副本能在编辑器里打开')
const fixed = structuredClone(reopened.value)
fixed.document.children[1].children.splice(1, 1, { type: 'link', url: 'https://fixed.example', children: [{ text: '这里' }] })
assert.ok(schema.validateDocument(fixed, { requireEnvelope: true }).ok && schema.toMarkdown(fixed).markdown.includes('[这里](https://fixed.example)'), '修好链接后可以发布')
const valid = JSON.parse(words)
assert.equal(prepareInitialValue(valid).value, valid, '合法内容原样交给编辑器')
assert.equal(prepareInitialValue(undefined).status, 'ok')
const unknownNode = prepareInitialValue(envelope([{ type: 'banner', children: [{ text: '横幅文字' }] }]))
assert.equal(unknownNode.status, 'invalid', '修不好的不交给编辑器')
assert.ok(unknownNode.text.includes('横幅文字') && unknownNode.error, '只读显示原文和原因')
assert.equal(prepareInitialValue('{oops').status, 'invalid')

// 写作页和译文编辑共用持久上传（usePlateUploads）：只把 Core 返回的 http(s) 地址写进正文
const vue = adminRequire('vue')
const uploaded = []
const fakeFiles = { filesApi: { upload: async (file, type) => { uploaded.push(type); return { url: file.name === 'local' ? 'data:image/png;base64,AA' : file.name === 'blob.mp4' ? 'blob:https://admin.test/1' : `https://img.example/${file.name}` } } } }
const fakeMedia = { prepareCover: async (file) => ({ file, width: 3, height: 4 }), prepareClip: async (file) => file }
const fakeHelper = {
  helperApi: {
    linkMeta: async (url) => ({
      title: `Meta for ${url}`,
      description: 'desc',
      themeColor: '#336699',
    }),
  },
}
const loadUploads = () => load('components/editor/plate/uploads.ts', { vue, '~/api/files': fakeFiles, '~/api/helper': fakeHelper, '../live-photo-media': fakeMedia, '@suzuri/editor/schema': schema })
const { usePlateUploads } = loadUploads()
const uploads = usePlateUploads()
const job = uploads.uploadImage({ name: 'a.png' })
assert.equal(uploads.pending.value, 1, '上传中计数')
assert.equal((await job).url, 'https://img.example/a.png')
assert.equal(uploads.pending.value, 0)
await assert.rejects(uploads.uploadImage({ name: 'local' }), /地址无效/, 'data: 地址不写进正文')
assert.equal((await uploads.uploadLivePhoto({ file: { name: 'c.jpg' }, kind: 'cover' })).naturalWidth, 3)
assert.equal((await uploads.uploadLivePhoto({ file: { name: 'c.mp4' }, kind: 'video' })).url, 'https://img.example/c.mp4')
assert.equal((await uploads.uploadVideo({ name: 'clip.mp4', size: 19 * 1024 * 1024 })).url, 'https://img.example/clip.mp4')
assert.equal((await uploads.uploadVideo({ name: 'exact-80m.mp4', size: 80 * 1024 * 1024 })).url, 'https://img.example/exact-80m.mp4')
await assert.rejects(
  uploads.uploadVideo({ name: 'oversized.mp4', size: 80 * 1024 * 1024 + 1 }),
  /80MB/,
  '超过 80MB 的视频在前端直接拒绝，不发起上传请求',
)
assert.equal(uploads.pending.value, 0, '前端早退的超大视频不增加 pending 计数')
assert.equal((await uploads.uploadAudio({ name: 'voice.mp3' })).url, 'https://img.example/voice.mp3')
await assert.rejects(uploads.uploadVideo({ name: 'blob.mp4', size: 1024 }), /地址无效/, 'blob: 视频地址不写进正文')
assert.deepEqual(await uploads.resolveLinkCard('https://example.com'), {
  title: 'Meta for https://example.com',
  description: 'desc',
  themeColor: '#336699',
})

// filesApi.upload 支持 video 类型并放宽视频上传超时（300s），同时透传外部取消信号
{
  const postCalls = []
  const fakeRequest = {
    post: async (url, options) => {
      postCalls.push({ url, options })
      if (options.signal?.aborted) throw options.signal.reason
      return { url: 'https://cdn.example/media/video/demo.mp4', name: 'demo.mp4' }
    },
    get: async () => [],
    put: async () => ({}),
    patch: async () => undefined,
    delete: async () => undefined,
  }
  const filesSource = readFileSync(new URL('src/api/files.ts', admin), 'utf8').replaceAll(
    'import.meta.env.DEV',
    'false',
  )
  const filesCode = ts.transpileModule(filesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const filesMod = { exports: {} }
  vm.runInNewContext(filesCode, {
    module: filesMod,
    exports: filesMod.exports,
    require: (id) => (id === '~/utils/request' ? { request: fakeRequest } : require(id)),
    FormData,
    Headers,
    AbortController,
    AbortSignal,
    DOMException,
    setTimeout,
    clearTimeout,
  })
  const { filesApi: realFilesApi, VIDEO_UPLOAD_TIMEOUT_MS } = filesMod.exports
  assert.equal(VIDEO_UPLOAD_TIMEOUT_MS, 300_000, '视频上传超时常量为 5 分钟')
  const dummyBlob = new Blob(['video'], { type: 'video/mp4' })
  await realFilesApi.upload(dummyBlob, 'video')
  assert.equal(postCalls[0].url, '/files/upload')
  assert.deepEqual({ ...postCalls[0].options.params }, { type: 'video' })
  assert.equal(postCalls[0].options.timeout, 300_000, 'video 上传显式放宽 timeout 到 300_000ms')

  await realFilesApi.upload(dummyBlob, 'image')
  assert.deepEqual({ ...postCalls[1].options.params }, { type: 'image' })
  assert.equal(postCalls[1].options.timeout, undefined, '非 video 上传沿用默认超时')

  const extAbort = new AbortController()
  extAbort.abort(new DOMException('cancelled', 'AbortError'))
  await assert.rejects(
    realFilesApi.upload(dummyBlob, 'video', extAbort.signal),
    /cancelled/,
    'video 上传在带 300s 超时保护时仍立即响应外部 AbortSignal',
  )
}

// helperApi.linkMeta 正确透传并规范化 themeColor，丢弃非法色值
{
  let apiResp = null
  const { helperApi: realHelperApi } = load('api/helper.ts', {
    '@suzuri/editor/schema': schema,
    '~/utils/request': { $api: async () => apiResp },
  })
  apiResp = {
    title: 'Cover Card',
    image: 'https://img.example/cover.png',
    themeColor: '#369',
  }
  assert.deepEqual({ ...(await realHelperApi.linkMeta('https://example.com/a')) }, {
    title: 'Cover Card',
    image: 'https://img.example/cover.png',
    themeColor: '#336699',
  })
  apiResp = {
    title: 'Unsafe Color',
    themeColor: 'red; background:url(javascript:alert(1))',
  }
  assert.deepEqual({ ...(await realHelperApi.linkMeta('https://example.com/b')) }, {
    title: 'Unsafe Color',
  })
}
assert.deepEqual(uploaded, ['image', 'image', 'image', 'file', 'video', 'video', 'file', 'video'], '封面传图床、视频走 video、实况短片/音频传附件')
// 上传没完成时不许发布（那张图还没插进正文）；换文档、卸载时取消，取消的结果不插进正文
{
  let release
  const slowFiles = { filesApi: { upload: (file, type, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    release = () => resolve({ url: `https://img.example/${file.name}` })
    signal?.addEventListener('abort', () => reject(signal.reason))
  }) } }
  const { usePlateUploads: useSlow, pendingUploadsError } = load('components/editor/plate/uploads.ts', { vue, '~/api/files': slowFiles, '~/api/helper': fakeHelper, '../live-photo-media': fakeMedia, '@suzuri/editor/schema': schema })
  const slow = useSlow()
  assert.equal(pendingUploadsError(), null)
  const first = slow.uploadImage({ name: 'slow.png' })
  assert.match(pendingUploadsError(), /1 个.*传完再发布/, '上传中发布要被拦下')
  release()
  await first
  assert.equal(pendingUploadsError(), null, '传完放行')
  const cancelled = slow.uploadImage({ name: 'gone.png' })
  slow.cancel()
  await assert.rejects(cancelled, /abort/i, '换文档后取消上传，不把图插进新文档')
  assert.equal(pendingUploadsError(), null)
  const late = slow.uploadImage({ name: 'late.png' })
  const lateRelease = release
  slow.cancel()
  lateRelease()
  await assert.rejects(late, /abort/i, '取消后才回来的结果也丢掉')
  const live = slow.uploadLivePhoto({ file: { name: 'c.jpg' }, kind: 'cover' })
  slow.cancel()
  await assert.rejects(live, /abort/i, '实况图同样跟着取消')
}
for (const [file, call] of [['views/manage-posts/write.tsx', ['.update(actualRefId.value', '.create(payload']], ['views/manage-notes/write.tsx', ['.update(actualRefId.value', '.create(']], ['views/manage-pages/write.tsx', ['.update(actualRefId.value', '.create(']], ['views/ai/components/translation-detail-panel.tsx', ['aiApi.updateTranslation(']]]) {
  const source = readFileSync(new URL(`src/${file}`, admin), 'utf8')
  const guard = source.indexOf('pendingUploadsError()')
  assert.ok(guard > 0, `${file} 发布前检查上传`)
  for (const c of call) assert.ok(source.indexOf(c, guard) > guard, `${file} 先检查上传再提交（${c}）`)
}
assert.match(readFileSync(new URL('src/components/editor/write-editor/PlateWriteEditor.tsx', admin), 'utf8'), /cancelUploads\(\)\s*\n\s*documentKey\.value\+\+/, '写作页换文档时取消上传')

// 草稿箱的版本列表：第一项是草稿本身（Core 的 history 不含正在编辑的这一版），历史里最新的一版也能恢复；
// 跨格式的历史每一边按自己的格式投影后对比
{
  const { buildVersionList, diffSides } = load('views/drafts/components/draft-versions.ts', { '~/utils/plate-text': { diffTextOf, plateMarkdown } })
  const v2Draft = { version: 2, title: '第二版', updated: '2026-11-27T02:00:00Z' }
  const list = buildVersionList(v2Draft, [{ version: 1, title: '第一版', savedAt: '2026-11-27T01:00:00Z', isFullSnapshot: true }])
  assert.equal(JSON.stringify(list.map((v) => [v.version, v.isCurrent])), '[[2,true],[1,false]]', 'v2 是当前，v1 是可以恢复的历史')
  const three = buildVersionList({ ...v2Draft, version: 3 }, [
    { version: 1, title: 'a', savedAt: '1', isFullSnapshot: true },
    { version: 2, title: 'b', savedAt: '2', isFullSnapshot: false },
  ])
  assert.equal(three.map((v) => v.version).join(), '3,2,1', '新的在前')
  assert.equal(three.filter((v) => v.isCurrent).length, 1)
  assert.equal(three[1].isCurrent, false, '最新的历史版本（v2）有恢复按钮')
  assert.equal(buildVersionList(v2Draft, []).map((v) => v.version).join(), '2', '没有历史时也列出当前版本')
  assert.equal(buildVersionList(v2Draft, [{ version: 2, title: 'dup', savedAt: '', isFullSnapshot: true }]).length, 1, '历史里万一有当前版本号不重复列')

  const markdownV1 = { contentFormat: 'markdown', text: '## Markdown A' }
  const plateV2 = { contentFormat: 'plate', content: envelope([{ type: 'heading', level: 2, children: [{ text: 'Plate B' }] }]), text: '' }
  const mixed = diffSides(markdownV1, plateV2)
  assert.equal(mixed.kind, 'text')
  assert.equal(mixed.oldText, '## Markdown A', 'Markdown 版本用自己的 text')
  assert.equal(mixed.newText, '## Plate B', 'Plate 版本从 content 投影，不拿当前格式套旧版本')
  const reverse = diffSides(plateV2, { contentFormat: 'markdown', text: 'md now' })
  assert.equal(reverse.oldText, '## Plate B', '旧版本是 Plate、当前是 Markdown 时旧版本照样投影')
  assert.equal(
    diffSides(
      { contentFormat: 'lexical', content: legacyLexicalContent },
      { contentFormat: 'lexical', content: '{"root":{"type":"root","children":[{"type":"paragraph","children":[{"type":"text","text":"新旧对照"}]}]}}' },
    ).kind,
    'text',
    '所有草稿版本对比（含旧版 Lexical）统一按文本对比',
  )
  assert.equal(
    diffSides(
      { contentFormat: 'lexical', content: legacyLexicalContent },
      plateV2,
    ).oldText,
    '旧标题\n第一段\n第二行\nconst x = 1',
    '缺 text 的旧版 Lexical 历史在草稿箱对比时提取纯文本',
  )
  const base = readFileSync(new URL('src/views/drafts/components/draft-detail-base.tsx', admin), 'utf8')
  assert.ok(base.includes('buildVersionList(') && !/isCurrent: index === 0/.test(base), '草稿箱用草稿本身作当前版本')
  assert.ok(readFileSync(new URL('src/views/drafts/components/draft-detail.tsx', admin), 'utf8').includes('diffSides('), '对比按各自格式')
}

// 每个用到 PlateEditor 的地方都要把这两个处理器传进去（不传就是 Suzuri 的 data:/blob: 默认值）
const { readdirSync } = await import('node:fs')
const sources = readdirSync(new URL('src/', admin), { recursive: true }).filter((f) => /\.tsx$/.test(f))
const usages = sources.flatMap((file) => {
  const source = readFileSync(new URL(`src/${file}`, admin), 'utf8')
  return [...source.matchAll(/<PlateEditor\b[\s\S]*?\/>/g)].map((m) => [file, m[0]])
})
assert.ok(usages.length >= 2, `找到写作页和译文编辑两处 PlateEditor（现在 ${usages.length} 处）`)
for (const [file, tag] of usages) {
  assert.ok(
    /onUploadImage=\{[^}]*uploadImage\}/.test(tag) &&
      /onUploadLivePhoto=\{[^}]*uploadLivePhoto\}/.test(tag) &&
      /onDownloadLivePhoto=\{[^}]*downloadLivePhoto\}/.test(tag) &&
      /onUploadVideo=\{[^}]*uploadVideo\}/.test(tag) &&
      /onUploadAudio=\{[^}]*uploadAudio\}/.test(tag) &&
      /onResolveLinkCard=\{[^}]*resolveLinkCard\}/.test(tag),
    `${file} 的 PlateEditor 要传全套持久上传、下载与 LinkCard 解析处理器`,
  )
}

// 后台 PostCSS 16px 换算插件：只转换 @suzuri/editor/dist/style.css 里的 rem，不污染普通样式表
{
  const postcssConfig = adminRequire('./postcss.config.js')
  const unitPlugin = postcssConfig.plugins.find((p) => p?.postcssPlugin === 'suzuri-playground-units')
  assert.ok(unitPlugin, 'postcss.config.js 必须注册 suzuri-playground-units 插件')
  const suzuriDecl = {
    value: '0.5rem 1rem -0.25rem',
    source: { input: { file: '/repo/node_modules/@suzuri/editor/dist/style.css' } },
  }
  unitPlugin.Declaration(suzuriDecl)
  assert.equal(suzuriDecl.value, '8px 16px -4px', 'Suzuri 样式表 rem 按 16px 换算')
  const otherDecl = {
    value: '1rem',
    source: { input: { file: '/repo/apps/admin/src/index.css' } },
  }
  unitPlugin.Declaration(otherDecl)
  assert.equal(otherDecl.value, '1rem', '非 Suzuri 样式表保持 rem 不变')
}

// PlateEditor 使用 React.lazy 懒加载 ExcalidrawModal，避免把 Excalidraw 打进后台主包
{
  const plateEditorSrc = readFileSync(new URL('src/components/editor/plate/PlateEditor.tsx', admin), 'utf8')
  assert.match(plateEditorSrc, /lazy\(\(\) => import\('\.\/ExcalidrawModal'\)\)/, 'PlateEditor 必须懒加载 ExcalidrawModal')
  assert.match(plateEditorSrc, /renderExcalidrawEditor/, 'PlateEditor 必须透传 renderExcalidrawEditor')
}

// pnpm draft 默认输出 Plate 信封（严格匹配当前 fingerprint 且脱敏公开 text）
{
  const { extractHtmlLinkMeta, markdownToPlate, plateToPublicMarkdown } = await import('./lib/markdown-to-plate.mjs')
  const env = markdownToPlate(
    [
      '## 标题',
      '',
      '正文 ++下划线++ ==高亮== ||秘密剧透||。',
      '',
      '![封面](./cover.png)',
      '',
      'https://example.com/article',
      '',
      '::: tip',
      '提示内容',
      ':::',
      '',
      '::: details 展开看详情',
      '折叠内容',
      ':::',
    ].join('\n'),
    {
      images: new Map([['./cover.png', { src: 'https://img.example/cover.png', width: 800, height: 600, thumbhash: 'THASH' }]]),
      links: new Map([['https://example.com/article', { title: 'Example Article', description: 'Summary' }]]),
    },
  )
  assert.equal(env.schema.fingerprint, schema.getSchemaIdentity().fingerprint, 'markdownToPlate 输出当前 schema fingerprint')
  assert.equal(schema.validateDocument(env, { requireEnvelope: true }).ok, true, 'markdownToPlate 通过严格校验')
  const types = env.document.children.map((n) => n.type)
  assert.ok(types.includes('image') && types.includes('linkCard') && types.includes('callout') && types.includes('details'), `应包含 image/linkCard/callout/details：${types.join(',')}`)
  const img = env.document.children.find((n) => n.type === 'image')
  assert.equal(img.naturalWidth, 800)
  assert.equal(img.thumbhash, 'THASH')
  const card = env.document.children.find((n) => n.type === 'linkCard')
  assert.equal(card.title, 'Example Article')
  const publicText = plateToPublicMarkdown(env)
  assert.equal(publicText.includes('秘密剧透'), false, 'Plate 公开投影不得泄露 spoiler 明文')
  assert.ok(publicText.includes('■■■'), 'Plate 公开投影应遮罩 spoiler')

  // 回归 1：裸 URL 未抓取到 title（或返回空对象）时，linkCard 使用 hostname 回退标题且通过严格校验
  const bareNoMeta = markdownToPlate('https://offline.example.test/path/to/doc', { links: new Map() })
  assert.equal(schema.validateDocument(bareNoMeta, { requireEnvelope: true }).ok, true, '无远端标题的裸 URL 不得导致草稿校验失败')
  const fallbackCard = bareNoMeta.document.children.find((n) => n.type === 'linkCard')
  assert.ok(fallbackCard, '无标题裸 URL 仍生成合法 linkCard')
  assert.equal(fallbackCard.title, 'offline.example.test', '回退标题应为 hostname')

  // 回归 2：spoiler 包裹链接（外层 ||[...]||、内层 [||...||] 与 <spoiler>[...]</spoiler>）转成合法节点且公开 text 无明文/原始标签泄露
  const spoilerLinksEnv = markdownToPlate(
    '前 ||[外层秘密链接](https://secret-outer.example/a)|| 中 [||内层秘密链接||](https://secret-inner.example/b) 与 <spoiler>[标签秘密链接](https://secret-tag.example/c)</spoiler> 后',
  )
  assert.equal(schema.validateDocument(spoilerLinksEnv, { requireEnvelope: true }).ok, true, 'spoiler 包裹链接必须通过严格校验')
  const paraChildren = spoilerLinksEnv.document.children[0].children
  const linkNodes = paraChildren.filter((n) => n.type === 'link')
  assert.equal(linkNodes.length, 3, '三种 spoiler 链接写法均应保留为合法 Plate link 节点')
  for (const linkNode of linkNodes) {
    assert.ok(linkNode.children.every((leaf) => leaf.spoiler === true), 'spoiler 包裹链接内部文字节点必须带 spoiler: true')
  }
  const spoilerLinksPublicText = plateToPublicMarkdown(spoilerLinksEnv)
  for (const forbidden of ['外层秘密链接', '内层秘密链接', '标签秘密链接', 'secret-outer.example', 'secret-inner.example', 'secret-tag.example', '<spoiler', '</spoiler>', '||']) {
    assert.equal(spoilerLinksPublicText.includes(forbidden), false, `spoiler 链接公开投影不得泄露 ${forbidden}：${spoilerLinksPublicText}`)
  }
  assert.ok(spoilerLinksPublicText.includes('■■■'), 'spoiler 链接公开投影应包含遮罩')

  // 回归 3：4 反引号与波浪线围栏里的 ::: note 示例不得被当成真实容器解析
  const fencedContainerMd = [
    '````markdown',
    '```js',
    'const inner = 1',
    '```',
    '::: note',
    '这是 4 反引号代码块里的容器示例',
    ':::',
    '````',
    '',
    '~~~markdown',
    '```',
    '::: tip',
    '这是波浪线围栏里的容器示例',
    ':::',
    '~~~',
  ].join('\n')
  const fencedEnv = markdownToPlate(fencedContainerMd)
  assert.equal(schema.validateDocument(fencedEnv, { requireEnvelope: true }).ok, true, '含容器示例的 4 反引号与波浪线代码块必须通过严格校验')
  const codeBlocks = fencedEnv.document.children.filter((n) => n.type === 'codeBlock')
  assert.equal(codeBlocks.length, 2, '应解析出 2 个完整 codeBlock，不得被内部 ::: note 切碎')
  assert.equal(fencedEnv.document.children.some((n) => n.type === 'callout'), false, '围栏代码块内部的 ::: note / ::: tip 不得变成 callout 节点')
  assert.ok(codeBlocks[0].children.map((c) => c.text).join('').includes('::: note'), '4 反引号代码块应原样保留 ::: note 示例')
  assert.ok(codeBlocks[1].children.map((c) => c.text).join('').includes('::: tip'), '波浪线代码块应原样保留 ::: tip 示例')

  // 回归 4：列表项内缩进围栏代码块里的 ::: note 不得拆断列表/代码，列表内围栏（含紧跟列表标记的 - ```js）必须保留为真实 codeBlock，且外部 ::: note 转为 callout
  const listFenceAndContainerMd = [
    '- 列表条目',
    '',
    '  ```markdown',
    '  ::: note',
    '  列表内围栏代码块里的容器示例',
    '  :::',
    '  ```',
    '',
    '- ```js',
    '  const directListCode = 1',
    '  ```',
    '',
    '1. ```ts',
    '   const orderedListCode: number = 2',
    '   ```',
    '',
    '::: note',
    '列表外面的真实提示框',
    ':::',
  ].join('\n')
  const listFenceEnv = markdownToPlate(listFenceAndContainerMd)
  assert.equal(schema.validateDocument(listFenceEnv, { requireEnvelope: true }).ok, true, '列表内围栏加外部容器必须通过严格校验')
  const callouts = listFenceEnv.document.children.filter((n) => n.type === 'callout')
  assert.equal(callouts.length, 1, '只应把列表外面的真实 ::: note 解析成 1 个 callout')
  assert.ok(JSON.stringify(callouts[0]).includes('列表外面的真实提示框'), '外部 callout 内容完整')
  const listCodeBlocks = listFenceEnv.document.children.filter((n) => n.type === 'codeBlock')
  assert.equal(listCodeBlocks.length, 3, '列表项内的 3 个围栏代码块都必须保留为真实的 codeBlock 节点')
  assert.equal(listCodeBlocks[0].language, 'markdown')
  assert.ok(listCodeBlocks[0].children[0].text.includes('列表内围栏代码块里的容器示例'), '列表内围栏代码原样保留')
  assert.equal(listCodeBlocks[1].language, 'js')
  assert.equal(listCodeBlocks[1].children[0].text, 'const directListCode = 1')
  assert.equal(listCodeBlocks[2].language, 'ts')
  assert.equal(listCodeBlocks[2].children[0].text, 'const orderedListCode: number = 2')

  // 回归 4b：列表项围栏代码块后紧跟同项文字（无空行），不得把内部占位符写进正文也不得丢失代码块或后续文字
  const tightListFollowUpMd = [
    '- ```ts',
    '  const x = 1',
    '  ```',
    '  follow-up **note**',
    '',
    '> - ```js',
    '>   const quoted = 2',
    '>   ```',
    '>   quoted follow-up',
  ].join('\n')
  const tightFollowUpEnv = markdownToPlate(tightListFollowUpMd)
  assert.equal(schema.validateDocument(tightFollowUpEnv, { requireEnvelope: true }).ok, true, '无空行续行的列表围栏必须通过严格校验')
  const tightJson = JSON.stringify(tightFollowUpEnv)
  assert.equal(tightJson.includes('SUZURILISTCODEBLOCK'), false, '输出中绝不得残留任何内部占位符 token')
  const topTightCode = tightFollowUpEnv.document.children.find((n) => n.type === 'codeBlock')
  assert.ok(topTightCode && topTightCode.language === 'ts' && topTightCode.children[0].text === 'const x = 1', '紧跟续行的列表围栏应还原为真实 codeBlock')
  assert.ok(tightJson.includes('follow-up ') && tightJson.includes('"bold":true') && tightJson.includes('note'), '围栏后面的续行富文本应完整保留')
  const quotedBlock = tightFollowUpEnv.document.children.find((n) => n.type === 'blockquote')
  assert.ok(quotedBlock && quotedBlock.children.some((n) => n.type === 'codeBlock' && n.language === 'js'), '引用内紧跟续行的列表围栏也应还原为真实 codeBlock')
  assert.ok(JSON.stringify(quotedBlock).includes('quoted follow-up'), '引用内续行文字应完整保留')

  // 回归 4c：有序列表某项仅含围栏代码块时，后续有序列表项必须保留原序号（3. 仍是 3.），Markdown 投影与 renderSuzuriHtml 均一致
  const orderedWithCodeItemMd = [
    '1. first',
    '2. ```ts',
    '   const x = 1',
    '   ```',
    '3. third',
    '4. fourth',
  ].join('\n')
  const orderedEnv = markdownToPlate(orderedWithCodeItemMd)
  assert.equal(schema.validateDocument(orderedEnv, { requireEnvelope: true }).ok, true, '含纯代码块项的有序列表必须通过严格校验')
  const orderedMd = plateToPublicMarkdown(orderedEnv)
  assert.ok(orderedMd.includes('1. first') && orderedMd.includes('3. third') && orderedMd.includes('4. fourth'), `有序列表后续序号不得被重置为 2.：\n${orderedMd}`)
  const { renderSuzuriHtml } = await import(new URL('node_modules/@suzuri/editor/dist/static/index.js', admin))
  const orderedHtml = await renderSuzuriHtml(orderedEnv)
  const olStarts = [...orderedHtml.matchAll(/<ol[^>]*start="(\d+)"/g)].map((m) => m[1])
  assert.deepEqual(olStarts, ['1', '3', '4'], `renderSuzuriHtml 的有序列表 start 必须保持 1/3/4：${JSON.stringify(olStarts)}`)

  // 回归 5：write-draft 的 extractHtmlLinkMeta 支持 \s*=\s*、引号内 '>' 且严格按 OG 优先级取值（与标签顺序无关）
  const htmlMeta = extractHtmlLinkMeta(
    [
      '<html><head>',
      '<meta name="description" content="Plain Desc" />',
      '<meta property = "og:title" content = "Spaced > Title" />',
      '<meta property="og:description" content="OG > Desc" />',
      '<meta name="twitter:image" content="/tw.png" />',
      '<meta property = "og:image" content = "/og.png?a=1&amp;b=2" />',
      '</head></html>',
    ].join('\n'),
    'https://example.test/p/1',
  )
  assert.deepEqual(htmlMeta, {
    title: 'Spaced > Title',
    description: 'OG > Desc',
    image: 'https://example.test/og.png?a=1&b=2',
  })
}

// 拆除 Haklex 后，所有旧版 Lexical 候选一律只读不可恢复，且统一走文本对比；
// 面向用户文案统一使用 Suzuri（不暴露内部枚举名 plate）。

// 任务 A：用户可见文案统一使用 Suzuri，不暴露内部术语 Plate / plate
assert.equal(contentFormatLabel('plate'), 'Suzuri')
assert.equal(contentFormatLabel('lexical'), 'Lexical')
assert.equal(contentFormatLabel('markdown'), 'Markdown')
assert.equal(contentFormatLabel(undefined), 'Markdown')
assert.equal(contentFormatLabel(''), 'Markdown')
assert.equal(formatChangeNotice({ contentFormat: '' }, { contentFormat: 'markdown' }), null)
assert.match(formatChangeNotice({ contentFormat: '' }, { contentFormat: 'plate' }), /Suzuri 格式.*Markdown 格式/)
const blockedNotice = formatChangeNotice({ contentFormat: 'plate' }, { contentFormat: 'lexical' })
assert.ok(blockedNotice, '格式不同要提示')
assert.match(blockedNotice, /Lexical 格式/, '提示应显示 Lexical')
assert.match(blockedNotice, /Suzuri 格式/, '提示应显示 Suzuri 而非内部枚举 plate')
assert.match(blockedNotice, /不支持恢复/, '遇到旧版 Lexical 历史版本时应明确提示不支持恢复')
assert.equal(/plate/i.test(blockedNotice), false, `面向用户提示不得暴露 Plate/plate：${blockedNotice}`)
const sameLegacyNotice = formatChangeNotice({ contentFormat: 'lexical' }, { contentFormat: 'lexical' })
assert.ok(sameLegacyNotice && /不支持恢复/.test(sameLegacyNotice) && !/plate/i.test(sameLegacyNotice), '旧版 Lexical 对旧版 Lexical 也应提示不支持恢复')
const mdToSuzuriNotice = formatChangeNotice({ contentFormat: 'markdown' }, { contentFormat: 'plate' })
assert.ok(mdToSuzuriNotice)
assert.match(mdToSuzuriNotice, /Suzuri 格式.*Markdown 格式.*Suzuri 格式保存/)
assert.equal(/plate/i.test(mdToSuzuriNotice), false, `Markdown → Suzuri 提示不得暴露 Plate/plate：${mdToSuzuriNotice}`)
assert.equal(formatChangeNotice({ contentFormat: 'plate' }, { contentFormat: 'plate' }), null)
{
  const writeEditorSrc = readFileSync(new URL('src/components/editor/write-editor/index.tsx', admin), 'utf8')
  const alertStart = writeEditorSrc.indexOf('data-testid="lexical-legacy-notice"')
  assert.ok(alertStart > 0, 'write-editor/index.tsx 必须包含旧版 Lexical 只读警告条')
  const alertEnd = writeEditorSrc.indexOf('</NAlert>', alertStart)
  const alertBlock = writeEditorSrc.slice(alertStart, alertEnd)
  assert.ok(alertBlock.includes('新编辑器（Suzuri）') && alertBlock.includes('只读展示'), '旧版 Lexical 警告条应面向用户展示 Suzuri 且说明只读')
  assert.equal(/plate/i.test(alertBlock), false, '旧版 Lexical 警告条不得暴露 Plate')
  assert.ok(writeEditorSrc.includes('data-testid="lexical-readonly-text"'), '旧版 Lexical 应渲染纯文本只读区')
  // 全局静态守卫：apps/admin/src 下面向用户的中文文案不得暴露内部术语 "Plate"
  const adminTsFiles = readdirSync(new URL('src/', admin), { recursive: true }).filter(
    (f) => /\.(ts|tsx|vue)$/.test(f) && !f.endsWith('.d.ts'),
  )
  for (const file of adminTsFiles) {
    const lines = readFileSync(new URL(`src/${file}`, admin), 'utf8').split('\n')
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (/^(\/\/|\*|\/\*)/.test(trimmed)) return
      const codeOnly = trimmed.replace(/\/\/.*$/, '')
      // 中文字符串或 JSX 文本中不得同时出现中文与 Plate
      if (/[\u4e00-\u9fff]/.test(codeOnly) && /\bPlate\b/.test(codeOnly)) {
        assert.fail(`${file}:${idx + 1} 面向用户文案仍含 "Plate"：${trimmed}`)
      }
    })
  }
}

// 任务 B：草稿恢复跨格式防回归保护（拆入 scripts/lib/verify-admin-plate-recovery.mjs，保持单文件 <= 1000 行）
{
  const plateTextExports = {
    diffTextOf,
    lexicalPlainText,
    plateMarkdown,
    contentFormatLabel,
    isLegacyLexicalRecoveryBlocked,
    shouldPromptDraftRecovery,
    formatChangeNotice,
  }
  await verifyAdminPlateDraftRecovery({
    admin,
    load,
    plateTextExports,
    require,
    ts,
    vue,
    words,
  })

  // 任务 C：空正文在 Markdown ↔ Suzuri（Plate）之间可自由双向切换（含零宽空格/纯空白残留与已生成 draftId），非空正文保持隐藏切换按钮，三处撰写页统一拦截空正文发布
  {
    const richHelpers = load('utils/rich-content.ts', {
      '@suzuri/editor/schema': schema,
      '~/shared/types/base': { isRichFormat },
    })
    assert.equal(typeof richHelpers.hasMarkdownContent, 'function', 'rich-content 必须导出 hasMarkdownContent')
    assert.equal(typeof richHelpers.applyEmptyFormatChange, 'function', 'rich-content 必须导出 applyEmptyFormatChange')
    assert.equal(typeof richHelpers.emptyPlatePublishError, 'function', 'rich-content 必须导出 emptyPlatePublishError')

    // 1) 验证 MarkdownWriteEditor 在空正文（含零宽空格 \u200B 与纯换行）下传给 WriteEditorBase 的 hasContent 为 false，非空正文为 true
    const stubComp = (name) => vue.defineComponent({ name, inheritAttrs: false, setup(_, { slots, attrs }) { return () => vue.h(name, attrs, slots.default?.()) } })
    const loadTsx = (path, mocks) => {
      const src = readFileSync(new URL(`src/${path}`, admin), 'utf8')
      const code = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
          jsxFactory: '__h',
          jsxFragmentFactory: '__Frag',
        },
      }).outputText
      const mod = { exports: {} }
      vm.runInNewContext(code, {
        module: mod,
        exports: mod.exports,
        require: (id) => mocks[id] ?? require(id),
        __h: vue.h,
        __Frag: vue.Fragment,
        IntersectionObserver: class { observe() {} disconnect() {} },
        console,
      })
      return mod.exports
    }
    const { WriteEditorBase } = loadTsx('components/editor/write-editor/WriteEditorBase.tsx', {
      vue: { ...vue, onMounted: () => {}, onUnmounted: () => {} },
      'lucide-vue-next': { FileCode2: stubComp('FileCode2'), Pencil: stubComp('Pencil') },
      'naive-ui': { NElement: stubComp('NElement'), NTooltip: stubComp('NTooltip') },
      '~/shared/types/base': { isRichFormat },
      '~/components/input/ghost-input': { GhostInput: stubComp('GhostInput') },
      '../universal/use-editor-setting': {
        useEditorConfig: () => ({ general: { setting: { fontSize: 14, fontFamily: '', renderMode: 'wysiwyg' } }, destory: () => {} }),
      },
      './index.css': {},
    })
    const { MarkdownWriteEditor } = loadTsx('components/editor/write-editor/MarkdownWriteEditor.tsx', {
      vue,
      '../codemirror/codemirror': { CodemirrorEditor: stubComp('CodemirrorEditor') },
      '../codemirror/editor-store': { useEditorStore: () => ({ setValue: () => {}, focus: () => {} }) },
      '../codemirror/ImageDropZone': { ImageDropZone: stubComp('ImageDropZone') },
      '../universal/props': { editorBaseProps: { text: { type: String, required: true }, onChange: { type: Function, required: true }, renderMode: { type: String }, unSaveConfirm: { type: Boolean, default: true }, saveConfirmFn: { type: Function } } },
      '../universal/use-editor-setting': {
        useEditorConfig: () => ({ general: { setting: { renderMode: 'wysiwyg' } } }),
      },
      '~/utils/rich-content': richHelpers,
      './WriteEditorBase': { WriteEditorBase },
    })

    const renderBaseForMarkdown = (text, onContentFormatChange) => {
      const renderMd = MarkdownWriteEditor.setup(
        { loading: false, title: '随便写写', onTitleChange: () => {}, text, onChange: () => {}, contentFormat: 'markdown', onContentFormatChange },
        { expose: () => {}, slots: {}, attrs: {}, emit: () => {} },
      )
      const mdVNode = renderMd()
      assert.equal(mdVNode.type, WriteEditorBase)
      const renderBase = WriteEditorBase.setup(mdVNode.props, { slots: { default: () => null }, attrs: {}, emit: () => {}, expose: () => {} })
      return { baseProps: mdVNode.props, tree: renderBase() }
    }
    const collectButtons = (node, out = []) => {
      if (!node) return out
      if (Array.isArray(node)) { node.forEach((n) => collectButtons(n, out)); return out }
      if (typeof node === 'object') {
        if (node.type === 'button') out.push(node)
        if (Array.isArray(node.children)) node.children.forEach((c) => collectButtons(c, out))
        else if (node.children && typeof node.children === 'object') {
          for (const v of Object.values(node.children)) {
            if (typeof v === 'function') collectButtons(v(), out)
          }
        }
      }
      return out
    }

    for (const blankText of ['', '   ', '\n\n', '\u200B', ' \u200B\n ']) {
      const switched = []
      const { baseProps, tree } = renderBaseForMarkdown(blankText, (fmt) => switched.push(fmt))
      assert.equal(baseProps.hasContent, false, `Markdown 空正文 (${JSON.stringify(blankText)}) 必须判为无内容`)
      const buttons = collectButtons(tree)
      const toRichBtn = buttons.find((b) => String(b.props?.['aria-label']) === '切换到 Suzuri 编辑器')
      const toSourceBtn = buttons.find((b) => /源代码模式|所见即所得模式/.test(String(b.props?.['aria-label'])))
      assert.ok(toRichBtn, `空正文 (${JSON.stringify(blankText)}) 在 Markdown 下必须显示「切换到 Suzuri 编辑器」按钮`)
      assert.equal(toSourceBtn, undefined, '空正文下不应只剩源代码模式按钮而遮盖切回按钮')
      toRichBtn.props.onClick()
      assert.deepEqual(switched, ['plate'], '点击切回按钮必须切回 plate')
    }

    // 非空 Markdown 正文：保持隐藏格式切换按钮（防止无损丢失），显示源代码/所见即所得切换
    {
      const { baseProps, tree } = renderBaseForMarkdown('实际内容', () => {})
      assert.equal(baseProps.hasContent, true, '非空 Markdown 正文必须判为有内容')
      const buttons = collectButtons(tree)
      assert.equal(buttons.find((b) => /切换到.*编辑器/.test(String(b.props?.['aria-label']))), undefined, '非空正文不得显示直接切换格式按钮')
      assert.ok(buttons.find((b) => /源代码模式/.test(String(b.props?.['aria-label']))), '非空 Markdown 正文应显示切换源代码模式按钮')
    }

    // 2) 空正文双向切换 helper：清理零宽空格与空信封残留，并同步 preferredContentFormat
    {
      const doc = { contentFormat: 'plate', content: richHelpers.createEmptyPlateContent(), text: '\u200B' }
      const savedPrefs = []
      richHelpers.applyEmptyFormatChange(doc, 'markdown', (fmt) => savedPrefs.push(fmt))
      assert.equal(doc.contentFormat, 'markdown')
      assert.equal(doc.text, '', '从空 Plate 切到 Markdown 必须清理零宽空格残留')
      assert.equal(doc.content, '', '切到 Markdown 必须清理空 Plate 信封')
      assert.deepEqual(savedPrefs, ['markdown'])

      // 模拟已生成 draftId 的空 Markdown 草稿带入零宽空格，切回 Plate
      doc.text = ' \u200B\n '
      richHelpers.applyEmptyFormatChange(doc, 'plate', (fmt) => savedPrefs.push(fmt))
      assert.equal(doc.contentFormat, 'plate')
      assert.equal(doc.text, '')
      assert.equal(doc.content, '')
      assert.deepEqual(savedPrefs, ['markdown', 'plate'])

      // 非空 Plate 正文（纯文本与纯图片非文本块）调用 applyEmptyFormatChange 必须被守卫拦截，不得改字段也不得改偏好
      for (const nonEmptyContent of [words, image]) {
        const plateDoc = { contentFormat: 'plate', content: nonEmptyContent, text: 'keep' }
        const blockedPrefs = []
        const changed = richHelpers.applyEmptyFormatChange(plateDoc, 'markdown', (fmt) => blockedPrefs.push(fmt))
        assert.equal(changed, false, '非空 Plate 正文切格式必须被守卫拦截并返回 false')
        assert.equal(plateDoc.contentFormat, 'plate', '被拦截时不得修改 contentFormat')
        assert.equal(plateDoc.content, nonEmptyContent, '被拦截时不得清空或改写 content')
        assert.equal(plateDoc.text, 'keep', '被拦截时不得清空 text')
        assert.deepEqual(blockedPrefs, [], '被拦截时不得调用 setPreferred')
      }

      // 非空 Markdown 正文调用 applyEmptyFormatChange 必须被守卫拦截，不得改字段也不得改偏好
      {
        const mdDoc = { contentFormat: 'markdown', content: '', text: '# 真实正文' }
        const blockedPrefs = []
        const changed = richHelpers.applyEmptyFormatChange(mdDoc, 'plate', (fmt) => blockedPrefs.push(fmt))
        assert.equal(changed, false, '非空 Markdown 正文切格式必须被守卫拦截并返回 false')
        assert.equal(mdDoc.contentFormat, 'markdown', '被拦截时不得修改 contentFormat')
        assert.equal(mdDoc.content, '', '被拦截时不得改写 content')
        assert.equal(mdDoc.text, '# 真实正文', '被拦截时不得清空 text')
        assert.deepEqual(blockedPrefs, [], '被拦截时不得调用 setPreferred')
      }
    }

    // 3) 三处撰写页都必须接入空正文发布拦截与空格式切换清理，PlateEditor 不回传纯零宽空格
    for (const page of ['manage-posts', 'manage-notes', 'manage-pages']) {
      const source = readFileSync(new URL(`src/views/${page}/write.tsx`, admin), 'utf8')
      assert.ok(source.includes('emptyPlatePublishError('), `${page} 必须拦截空 Plate 正文发布`)
      assert.ok(source.includes('applyEmptyFormatChange('), `${page} 切换格式必须走 applyEmptyFormatChange 清理空残留`)
    }
    const plateEditorSrc = readFileSync(new URL('src/components/editor/plate/PlateEditor.tsx', admin), 'utf8')
    assert.ok(plateEditorSrc.includes('hasMarkdownContent('), 'PlateEditor 回传 textChange 时必须过滤纯零宽空格')
    assert.ok(plateEditorSrc.includes('resolveSuzuriPlaceholders('), 'PlateEditor 必须通过 resolveSuzuriPlaceholders 统一注入中文占位文案')
    assert.ok(plateEditorSrc.includes('props.placeholders'), 'PlateEditor 必须透传并监听 placeholders')

    const sharedParticipantsMod = (() => {
      const mod = { exports: {} }
      const code = ts.transpileModule(
        readFileSync(new URL('../shared/ai-dialogue-participants.ts', import.meta.url), 'utf8'),
        { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
      ).outputText
      vm.runInNewContext(code, { module: mod, exports: mod.exports, require, URL })
      return mod.exports
    })()

    // 共享 aiDialogueParticipants 校验：默认兜底「站长」、严格校验 id 正则与头像安全、拒绝临时/危险 URL
    assert.deepEqual(
      JSON.parse(JSON.stringify(sharedParticipantsMod.DEFAULT_AI_DIALOGUE_PARTICIPANTS)),
      { user: { label: '站长' } },
    )
    assert.equal(
      sharedParticipantsMod.buildSiteAiDialogueParticipants(),
      sharedParticipantsMod.DEFAULT_AI_DIALOGUE_PARTICIPANTS,
      '无自定义参数时必须返回稳定单例引用',
    )
    const builtParticipants = sharedParticipantsMod.buildSiteAiDialogueParticipants({
      ownerName: '  Yozora 站长  ',
      ownerAvatar: 'https://img.example/owner.webp',
      speakers: [
        { id: 'helper_01', name: '夜空助手', avatar: '/avatars/helper.webp', provider: 'anthropic', model: 'Claude Opus' },
        { id: 'bad id with space', name: '非法 ID' },
        { id: 'helper_01', name: '重复 ID 应忽略' },
        { id: 'unsafe-avatar', name: '安全名字', avatar: 'javascript:alert(1)', provider: 'openai' },
      ],
    })
    assert.equal(builtParticipants.user.label, 'Yozora 站长')
    assert.equal(builtParticipants.user.avatar, 'https://img.example/owner.webp')
    assert.equal(builtParticipants.speakers.length, 2)
    assert.equal(builtParticipants.speakers[0].id, 'helper_01')
    assert.equal(builtParticipants.speakers[1].id, 'unsafe-avatar')
    assert.equal(builtParticipants.speakers[1].avatar, undefined, 'javascript: 头像必须被剥离')
    assert.equal(
      sharedParticipantsMod.parseThemeAiDialogueSpeakers({
        aiDialogue: { speakers: [{ id: 's1', name: '角色一', avatar: 'blob:https://x/1' }] },
      })[0].avatar,
      undefined,
      'blob: 头像不得进入持久化站点角色预设',
    )

    const renderedSuzuriElements = []
    let mountedPlateHook = null
    const {
      DEFAULT_SUZURI_PLACEHOLDERS,
      PlateEditor,
      resolveSuzuriPlaceholders,
    } = loadTsx('components/editor/plate/PlateEditor.tsx', {
      '@suzuri/editor/react': { SuzuriEditor },
      '@suzuri/editor/schema': schema,
      react: adminRequire('react'),
      'react-dom/client': {
        createRoot: () => ({
          render(el) {
            renderedSuzuriElements.push(el)
          },
          unmount() {},
        }),
      },
      vue: {
        ...vue,
        onMounted: (fn) => {
          mountedPlateHook = fn
        },
        onBeforeUnmount: () => {},
      },
      './initial-value': { prepareInitialValue },
      '../../../../../../shared/ai-dialogue-participants': sharedParticipantsMod,
      '~/utils/rich-content': richHelpers,
      '@fontsource-variable/noto-serif-sc': {},
      './plate-editor.css': {},
    })
    const defaultPh = resolveSuzuriPlaceholders()
    assert.equal(defaultPh.paragraph, '输入 / 打开命令菜单…')
    assert.equal(defaultPh.caption, '添加图片说明…')
    assert.equal(typeof defaultPh.heading, 'function')
    for (let level = 1; level <= 6; level++) {
      assert.equal(defaultPh.heading(level), `标题 ${level}`)
    }
    const fromSinglePh = resolveSuzuriPlaceholders('自定义输入提示…')
    assert.equal(fromSinglePh.paragraph, '自定义输入提示…', '显式 placeholder 应作用于空段落')
    assert.equal(fromSinglePh.caption, DEFAULT_SUZURI_PLACEHOLDERS.caption)
    const customPh = resolveSuzuriPlaceholders('旧提示', { paragraph: '段提示', heading: '章节标题', caption: '写图注' })
    assert.deepEqual({ ...customPh }, { paragraph: '段提示', heading: '章节标题', caption: '写图注' })
    const imageWithCaptionHtml = renderToString(
      createElement(SuzuriEditor, {
        initialValue: schema.createEnvelope({
          children: [{ type: 'image', url: 'https://img.example/a.png', children: [{ text: '' }] }],
        }),
        placeholder: defaultPh.paragraph,
        placeholders: defaultPh,
      }),
    )
    assert.ok(imageWithCaptionHtml.includes('添加图片说明…'), 'SuzuriEditor 渲染图注时应使用中文 placeholder')
    assert.equal(imageWithCaptionHtml.includes('Write a caption...'), false, 'SuzuriEditor 不应残留英文默认图注占位')

    // 4) PlateWriteEditor -> PlateEditor -> SuzuriEditor 透传链路：不得硬编码 placeholder 覆盖自定义 placeholders.paragraph，并稳定透传 aiDialogueParticipants
    const siteParticipantsRef = vue.shallowRef(builtParticipants)
    const { PlateWriteEditor } = loadTsx('components/editor/write-editor/PlateWriteEditor.tsx', {
      vue,
      '~/hooks/use-save-confirm': { useSaveConfirm: () => {} },
      '~/utils/rich-content': richHelpers,
      '../plate/PlateEditor': { PlateEditor },
      '../plate/use-ai-dialogue-participants': {
        useAiDialogueParticipants: () => siteParticipantsRef,
      },
      '../plate/uploads': {
        usePlateUploads: () => ({
          pending: vue.ref(0),
          uploadImage: async () => ({ url: '' }),
          uploadLivePhoto: async () => ({ url: '' }),
          downloadLivePhoto: () => {},
          uploadVideo: async () => ({ url: '' }),
          uploadAudio: async () => ({ url: '' }),
          resolveLinkCard: async () => null,
          saveExcalidraw: async () => {},
          cancel: () => {},
        }),
      },
      './WriteEditorBase': { WriteEditorBase: stubComp('WriteEditorBase') },
    })
    const renderPlateWriteToSuzuri = (extraProps = {}) => {
      renderedSuzuriElements.length = 0
      mountedPlateHook = null
      const renderWrite = PlateWriteEditor.setup(
        {
          loading: false,
          title: '',
          onTitleChange: () => {},
          contentFormat: 'plate',
          variant: 'note',
          ...extraProps,
        },
        { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
      )
      const baseVNode = renderWrite()
      const rawChildren = typeof baseVNode.children?.default === 'function' ? baseVNode.children.default() : baseVNode.children
      const plateVNode = Array.isArray(rawChildren) ? rawChildren[0] : rawChildren
      assert.equal(plateVNode?.type, PlateEditor, 'PlateWriteEditor 必须把 PlateEditor 放进 WriteEditorBase 默认插槽')
      const mergedPlateProps = {
        documentKey: 'default',
        variant: 'article',
        surface: 'transparent',
        stickyToolbar: false,
        toolbarVariant: 'card',
        ...plateVNode.props,
      }
      PlateEditor.setup(mergedPlateProps, { slots: {}, attrs: {}, emit: () => {}, expose: () => {} })
      assert.equal(typeof mountedPlateHook, 'function', 'PlateEditor 应注册 onMounted 挂载 React 根节点')
      mountedPlateHook()
      const suzuriEl = renderedSuzuriElements.at(-1)
      assert.ok(suzuriEl, 'PlateEditor 应向 SuzuriEditor 渲染 React 元素')
      return { plateVNode, suzuriEl, html: renderToString(suzuriEl) }
    }

    const defaultEmpty = renderPlateWriteToSuzuri()
    assert.equal(defaultEmpty.plateVNode.props.placeholder, undefined, 'PlateWriteEditor 不得硬编码 placeholder 覆盖 placeholders.paragraph')
    assert.equal(defaultEmpty.suzuriEl.props.placeholder, '输入 / 打开命令菜单…', '未传 placeholders 时空文档应回退到默认中文占位')
    assert.equal(defaultEmpty.suzuriEl.props.placeholders.paragraph, '输入 / 打开命令菜单…')
    assert.ok(defaultEmpty.html.includes('输入 / 打开命令菜单…'), '空文档默认渲染应显示中文占位')
    assert.equal(defaultEmpty.html.includes('Type something...'), false)

    const customEmpty = renderPlateWriteToSuzuri({ placeholders: { paragraph: '记下此刻的想法…' } })
    assert.equal(customEmpty.plateVNode.props.placeholder, undefined, '传入自定义 placeholders 时不得夹带硬编码 placeholder')
    assert.equal(customEmpty.suzuriEl.props.placeholder, '记下此刻的想法…', '自定义 placeholders.paragraph 必须在新建空文档下生效')
    assert.equal(customEmpty.suzuriEl.props.placeholders.paragraph, '记下此刻的想法…')
    assert.ok(customEmpty.html.includes('记下此刻的想法…'), '空文档真实渲染 HTML 必须展示自定义 placeholders.paragraph')
    assert.equal(customEmpty.html.includes('输入 / 打开命令菜单…'), false, '自定义 placeholders.paragraph 不得被硬编码默认文案覆盖')
    assert.equal(
      customEmpty.suzuriEl.props.aiDialogueParticipants,
      builtParticipants,
      'PlateWriteEditor 必须把稳定引用的 aiDialogueParticipants 透传给 SuzuriEditor',
    )

    // 5) aiDialogue 节点：hasRichContent 判为非空、prepareInitialValue 原样放行、SuzuriEditor 携带 aiDialogueParticipants 正常渲染实时角色名与站长名
    const aiDialogueDoc = schema.createEnvelope({
      children: [
        {
          type: 'aiDialogue',
          provider: 'anthropic',
          speakerId: 'helper_01',
          assistantName: '旧快照名',
          autoplay: true,
          messages: [
            { id: 'turn-1', role: 'user', content: '你好，检查编辑态渲染。' },
            { id: 'turn-2', role: 'assistant', content: '收到，实时角色预设已生效。' },
          ],
          children: [{ text: '' }],
        },
      ],
    })
    assert.equal(hasRichContent(aiDialogueDoc), true, '仅含 aiDialogue 的信封必须判为有内容')
    assert.equal(prepareInitialValue(aiDialogueDoc).status, 'ok', '合法 aiDialogue 信封应原样放行')
    const renderedDialogue = renderPlateWriteToSuzuri({ richContent: aiDialogueDoc })
    assert.equal(renderedDialogue.suzuriEl.props.aiDialogueParticipants, builtParticipants)
    assert.ok(renderedDialogue.html.includes('夜空助手'), '后台编辑器渲染 aiDialogue 时应使用实时角色预设名')
    assert.ok(renderedDialogue.html.includes('Yozora 站长'), '后台编辑器渲染 aiDialogue 时应使用站长默认名')
    assert.ok(renderedDialogue.html.includes('收到，实时角色预设已生效。'))
  }
}

console.log('PASS admin plate helpers: empty-envelope detection, lexical overwrite guard (re-read before every update), Markdown diff text, placeholder-link drafts reopen with the bad links downgraded, every PlateEditor uploads to persistent storage, publishing waits for uploads and switching documents cancels them, draft box current version and per-version diff formats, Suzuri user-facing copy, and cross-format legacy Lexical draft recovery guard')
