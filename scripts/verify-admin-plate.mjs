// 后台的 Plate（Suzuri）小工具：
// - hasRichContent 认 Plate 信封：只有空段落不算有内容（不会为空文章自动存草稿），有字或图片、表格等元素才算；
// - lexicalOverwriteError：已发布的旧版 Lexical 文章只能按 Lexical 保存，改存成 Plate 或 Markdown 一律拦下；
// - diffTextOf：草稿历史只存 content，Plate 的版本对比用派生出来的 Markdown。
// 用法：node scripts/verify-admin-plate.mjs（已并入 pnpm verify）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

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

const { hasRichContent, richContentForComparison } = load('utils/rich-content.ts')
const { isRichFormat, lexicalOverwriteError, publishFormatError } = load('shared/types/base.ts')
const { diffTextOf, plateMarkdown, canLexicalDiff, formatChangeNotice } = load('utils/plate-text.ts', { '@suzuri/editor/schema': schema })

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
const fakeHelper = { helperApi: { linkMeta: async (url) => ({ title: `Meta for ${url}`, description: 'desc' }) } }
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
assert.equal((await uploads.uploadVideo({ name: 'clip.mp4' })).url, 'https://img.example/clip.mp4')
assert.equal((await uploads.uploadAudio({ name: 'voice.mp3' })).url, 'https://img.example/voice.mp3')
await assert.rejects(uploads.uploadVideo({ name: 'blob.mp4' }), /地址无效/, 'blob: 视频地址不写进正文')
assert.deepEqual(await uploads.resolveLinkCard('https://example.com'), { title: 'Meta for https://example.com', description: 'desc' })
assert.deepEqual(uploaded, ['image', 'image', 'image', 'file', 'file', 'file', 'file'], '封面传图床、短片/视频/音频传附件')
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
  assert.equal(diffSides({ contentFormat: 'lexical', content: '{"a":1}' }, { contentFormat: 'lexical', content: '{"a":2}' }).kind, 'rich', '两边都是 Lexical 用富文本对比')
  assert.equal(diffSides({ contentFormat: 'lexical', content: '{"a":1}', text: 'lex' }, plateV2).kind, 'text', '一边不是 Lexical 就按文字对比')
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

// 迁移后的 Plate 文章还带着旧的 Lexical 草稿：恢复弹窗不能拿 Plate 信封喂给 Lexical 对比器（@haklex/rich-diff 会抛错）
const lexicalDoc = { contentFormat: 'lexical', content: '{"root":{}}' }
assert.equal(canLexicalDiff(lexicalDoc, lexicalDoc), true)
assert.equal(canLexicalDiff({ contentFormat: 'plate', content: words }, lexicalDoc), false, 'Plate 对 Lexical 不走 Lexical 对比')
assert.equal(canLexicalDiff(lexicalDoc, { contentFormat: 'lexical' }), false, '缺正文不走 Lexical 对比')
assert.match(formatChangeNotice({ contentFormat: 'plate' }, { contentFormat: 'lexical' }), /lexical 格式/, '格式不同要提示')
assert.equal(formatChangeNotice({ contentFormat: 'plate' }, { contentFormat: 'plate' }), null)

console.log('PASS admin plate helpers: empty-envelope detection, lexical overwrite guard (re-read before every update), Markdown diff text, placeholder-link drafts reopen with the bad links downgraded, every PlateEditor uploads to persistent storage, publishing waits for uploads and switching documents cancels them, draft box current version and per-version diff formats')
