import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// RSS 全文（apps/web/lib/feed.ts）：Markdown 与 Plate 转 HTML、危险内容去掉、authorNote/spoiler 清理、
// 相对地址补全、CDATA 里的 ]]> 安全拆开、XML 非法字符去掉。
const webPkg = new URL('../apps/web/package.json', import.meta.url)
const require = createRequire(webPkg)
const ts = require('typescript')
const dist = new URL('../apps/web/node_modules/@suzuri/editor/dist/', import.meta.url)
const suzuriSchema = await import(new URL('schema/index.js', dist))
const suzuriStatic = await import(new URL('static/index.js', dist))

const sharedParticipantsMod = (() => {
  const mod = { exports: {} }
  const src = ts.transpileModule(
    readFileSync(new URL('../shared/ai-dialogue-participants.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  vm.runInNewContext(src, { module: mod, exports: mod.exports, require, URL })
  return mod.exports
})()

const code = ts.transpileModule(readFileSync(new URL('../apps/web/lib/feed.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const module = { exports: {} }
const dynamicModules = {
  '@suzuri/editor/schema': suzuriSchema,
  '@suzuri/editor/static': suzuriStatic,
  '../../../shared/ai-dialogue-participants': sharedParticipantsMod,
}
const vmRequire = (id) => (id in dynamicModules ? dynamicModules[id] : require(id))
vm.runInNewContext(code, { module, exports: module.exports, require: vmRequire, URL })
const { markdownToFeedHtml, plateToFeedHtml, feedItemToHtml, cdata, escapeXml } = module.exports

const link = 'https://example.test/posts/tech/hello'
const { createEnvelope, toMarkdown } = suzuriSchema
const projection = toMarkdown(createEnvelope({ children: [{
  type: 'image', url: '/media/cover.jpg', alt: '封面', width: '60%', naturalWidth: 640, children: [{ text: '' }],
}] }))
assert.ok(projection.ok)
const feedImage = await markdownToFeedHtml(projection.markdown, link)
assert.match(feedImage, /<img [^>]*src="https:\/\/example\.test\/media\/cover\.jpg"/)
assert.doesNotMatch(feedImage, /naturalWidth|&lt;img/i)

// Plate RSS 渲染：authorNote 彻底剥离、spoiler 遮罩、相对地址补全、零原始 MDX/span style/script/iframe 泄露
const plateEnvelope = createEnvelope({
  children: [
    { type: 'heading', level: 2, children: [{ text: 'Plate 章节' }] },
    {
      type: 'paragraph',
      children: [
        { text: '公开内容 ' },
        { text: '着色字', color: '#4b85e8' },
        { text: ' 与 ' },
        { text: 'RSS_SECRET_SPOILER', spoiler: true },
        { text: ' ' },
        {
          type: 'link',
          url: 'https://secret-rss-link.example/hidden?token=1',
          children: [{ text: 'RSS_HIDDEN_LINK_LABEL', spoiler: true }],
        },
        { type: 'authorNote', content: 'RSS_PRIVATE_AUTHOR_NOTE', children: [{ text: '' }] },
        { text: ' ' },
        { type: 'link', url: '/notes/42?a=1&b=2', children: [{ text: '手记链接' }] },
      ],
    },
    {
      type: 'callout',
      variant: 'tip',
      icon: '✨',
      children: [{ type: 'paragraph', children: [{ text: '提示框里的文字' }] }],
    },
    { type: 'image', url: '/media/plate-cover.jpg?a=1&b=2', alt: '封面图', children: [{ text: '' }] },
    {
      type: 'gallery',
      layout: 'grid',
      columns: 2,
      items: [{ url: '/media/g1.jpg', alt: '画廊图', caption: '图注' }],
      children: [{ text: '' }],
    },
    { type: 'livePhoto', url: '/media/live.jpg', videoUrl: '/media/live.mp4', alt: '实况', children: [{ text: '' }] },
    { type: 'equation', latex: 'E = mc^2', children: [{ text: '' }] },
    { type: 'mediaEmbed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', children: [{ text: '' }] },
  ],
})
const plateHtml = await feedItemToHtml(
  { contentFormat: 'plate', content: JSON.stringify(plateEnvelope), text: 'fallback text' },
  link,
)
assert.ok(plateHtml.includes('Plate 章节') && plateHtml.includes('公开内容') && plateHtml.includes('提示框里的文字'))
assert.equal(plateHtml.includes('RSS_PRIVATE_AUTHOR_NOTE'), false, 'Plate RSS 不得泄露 authorNote')
assert.equal(plateHtml.includes('RSS_SECRET_SPOILER'), false, 'Plate RSS 不得泄露 spoiler 明文')
assert.equal(plateHtml.includes('RSS_HIDDEN_LINK_LABEL'), false, 'Plate RSS 不得泄露全剧透链接文本')
assert.equal(plateHtml.includes('secret-rss-link.example'), false, 'Plate RSS 不得泄露全剧透链接的隐藏 URL')
assert.ok(plateHtml.includes('■■■'), 'Plate RSS 的 spoiler 应被遮罩')
assert.doesNotMatch(plateHtml, /<(?:authorNote|spoiler|callout)\b|<span\s+style=/i, `Plate RSS 不得出现原始 MDX/内联样式标签：${plateHtml}`)
assert.ok(plateHtml.includes('src="https://example.test/media/plate-cover.jpg?a=1&amp;b=2"'), `Plate RSS 单图相对地址补全且 query 仅转义一次：${plateHtml}`)
assert.ok(plateHtml.includes('src="https://example.test/media/g1.jpg"'), 'Plate RSS 画廊相对地址补全')
assert.ok(plateHtml.includes('href="https://example.test/media/live.mp4"'), 'Plate RSS 实况图短片相对地址补全')
assert.ok(plateHtml.includes('href="https://example.test/notes/42?a=1&amp;b=2"'), `Plate RSS 相对链接补全且 query 仅转义一次：${plateHtml}`)
assert.equal(plateHtml.includes('&amp;amp;'), false, `Plate RSS 不得二次转义 &amp;：${plateHtml}`)
assert.ok(!/<script|<iframe/i.test(plateHtml), 'Plate RSS 不得输出 script/iframe')

// Plate RSS 的 aiDialogue 输出：朴素「名字 + 正文」引用块，无 <button> / <details> / data-ai-copy-source，支持实时角色预设与已删预设回退，相对链接补全
const aiDialogueFeedEnvelope = createEnvelope({
  children: [
    {
      type: 'aiDialogue',
      provider: 'anthropic',
      model: 'Claude Opus',
      speakerId: 'yozora-helper',
      assistantName: '旧预设快照',
      assistantAvatar: '/avatars/old.webp',
      autoplay: true,
      messages: [
        { id: 'turn-1', role: 'user', content: '请介绍 [手记](/notes/9) 里的要点。' },
        {
          id: 'turn-2',
          role: 'assistant',
          thinkingDuration: '3s',
          thinking: '内部思考链不应污染 RSS 正文',
          content: '要点是**轻量稳定**，详见 [文档](/posts/tech/guide?x=1&y=2)。',
        },
        {
          id: 'turn-3',
          role: 'assistant',
          speakerId: 'retired-preset',
          provider: 'openai',
          name: '归档助手',
          content: '已删除预设自动使用快照名称。',
        },
      ],
      children: [{ text: '' }],
    },
  ],
})
const feedParticipants = sharedParticipantsMod.buildSiteAiDialogueParticipants({
  ownerName: 'Yozora 站长',
  ownerAvatar: '/avatars/owner.webp',
  speakers: [
    {
      id: 'yozora-helper',
      name: '夜空助手',
      avatar: '/avatars/helper.webp',
      provider: 'anthropic',
      model: 'Claude Opus',
    },
  ],
})
const aiFeedHtml = await feedItemToHtml(
  { contentFormat: 'plate', content: JSON.stringify(aiDialogueFeedEnvelope), text: 'fallback' },
  link,
  feedParticipants,
)
assert.ok(aiFeedHtml.includes('<blockquote>'), `aiDialogue RSS 应输出引用块：${aiFeedHtml}`)
assert.ok(aiFeedHtml.includes('<strong>Yozora 站长</strong>'), 'aiDialogue RSS 应显示站长名')
assert.ok(aiFeedHtml.includes('<strong>夜空助手</strong>'), 'aiDialogue RSS 应使用实时 speakerId 预设名')
assert.equal(aiFeedHtml.includes('旧预设快照'), false, 'aiDialogue RSS 中被实时预设覆盖的旧快照名不应出现')
assert.ok(aiFeedHtml.includes('<strong>归档助手</strong>'), 'aiDialogue RSS 已删预设应回退快照名')
assert.ok(aiFeedHtml.includes('轻量稳定') && aiFeedHtml.includes('已删除预设自动使用快照名称。'), 'aiDialogue RSS 应保留正文内容')
assert.ok(aiFeedHtml.includes('href="https://example.test/notes/9"'), 'aiDialogue RSS 内相对链接应补全为绝对地址')
assert.ok(aiFeedHtml.includes('href="https://example.test/posts/tech/guide?x=1&amp;y=2"'), 'aiDialogue RSS 内 query 仅转义一次')
assert.equal(aiFeedHtml.includes('&amp;amp;'), false)
assert.doesNotMatch(aiFeedHtml, /<button\b/i, `aiDialogue RSS 不得包含隐藏按钮：${aiFeedHtml}`)
assert.doesNotMatch(aiFeedHtml, /<details\b/i, `aiDialogue RSS 不得包含 <details> 折叠块：${aiFeedHtml}`)
assert.equal(aiFeedHtml.includes('data-ai-copy-source'), false, 'aiDialogue RSS 不得包含重复的 data-ai-copy-source')
assert.equal(aiFeedHtml.includes('内部思考链不应污染 RSS 正文'), false, 'aiDialogue RSS 不应混入折叠思考文本')

// 损坏或缺失的 Plate 信封失败关闭为原文链接，绝不回退渲染未受信任的 item.text（哪怕伪装在代码块里也不泄露 authorNote / spoiler）
const untrustedPlateText = [
  '```md',
  '<authorNote content="CODEBLOCK_SECRET" />',
  '<spoiler>CODEBLOCK_SPOILER</spoiler>',
  '```',
  '可见 <authorNote content="a > b FALLBACK_SECRET" /> 与 <spoiler>FALLBACK_SPOILER</spoiler>',
].join('\n')
const brokenPlateDirect = await plateToFeedHtml('{broken', link)
assert.equal(brokenPlateDirect, `<p><a href="${link}">${link}</a></p>`, '损坏 Plate 信封应失败关闭为原文链接')
const brokenPlateFeed = await feedItemToHtml(
  { contentFormat: 'plate', content: '{broken', text: untrustedPlateText },
  link,
)
assert.equal(brokenPlateFeed, `<p><a href="${link}">${link}</a></p>`, '损坏 Plate 条目应失败关闭为原文链接')
for (const secret of ['CODEBLOCK_SECRET', 'CODEBLOCK_SPOILER', 'FALLBACK_SECRET', 'FALLBACK_SPOILER']) {
  assert.equal(brokenPlateFeed.includes(secret), false, `损坏 Plate 条目不得泄露 ${secret}`)
}
const linkWithQuery = 'https://example.test/posts/tech/hello?a=1&b=2'
const escapedQueryLink = 'https://example.test/posts/tech/hello?a=1&amp;b=2'
for (const missingContent of [undefined, '', '   ']) {
  const missingPlateFeed = await feedItemToHtml(
    { contentFormat: 'plate', content: missingContent, text: untrustedPlateText },
    linkWithQuery,
  )
  assert.equal(
    missingPlateFeed,
    `<p><a href="${escapedQueryLink}">${escapedQueryLink}</a></p>`,
    '缺失/空白 Plate 内容应失败关闭为单次转义的原文链接',
  )
  assert.equal(missingPlateFeed.includes('&amp;amp;'), false, '失败关闭链接不得二次转义 &amp;')
  for (const secret of ['CODEBLOCK_SECRET', 'CODEBLOCK_SPOILER', 'FALLBACK_SECRET', 'FALLBACK_SPOILER']) {
    assert.equal(missingPlateFeed.includes(secret), false, `缺失 Plate 条目不得泄露 ${secret}`)
  }
}
assert.equal(await plateToFeedHtml('{broken', 'javascript:alert(1)'), '', '非法协议的失败关闭链接应被丢弃')

// 普通/历史 Markdown 条目里残留的 authorNote 与 spoiler 同样被清理
const legacyMdHtml = await feedItemToHtml(
  { contentFormat: 'markdown', text: '公开 <authorNote content="x > y LEGACY_NOTE" /> <spoiler>LEGACY_SP</spoiler>' },
  link,
)
assert.equal(legacyMdHtml.includes('LEGACY_NOTE'), false, '历史 Markdown 条目不得泄露 authorNote')
assert.equal(legacyMdHtml.includes('LEGACY_SP'), false, '历史 Markdown 条目不得泄露 spoiler 明文')
assert.ok(legacyMdHtml.includes('■■■'), '历史 Markdown 条目 spoiler 应被遮罩')

const html = await markdownToFeedHtml([
  '## 标题', '', '**粗体** 与 `code`', '', '| A | B |', '| - | - |', '| 1 | 2 |', '',
  '```js', 'const end = "]]>"', '```', '',
  '![图](https://img.example.test/a.png) ![相对](/media/b.png)', '',
  '[站内](/notes/1) [锚点](#part) [危险](javascript:alert(1))', '',
  '<script>alert(1)</script>', '', '<iframe src="https://evil.test"></iframe>', '', '<img src=x onerror="alert(1)">',
].join('\n'), link)

assert.ok(html.includes('<h2>标题</h2>') && html.includes('<strong>粗体</strong>') && html.includes('<code>code</code>'))
assert.ok(html.includes('<table>') && html.includes('<td>1</td>'), 'GFM 表格')
assert.ok(html.includes('<pre><code class="language-js">'), '代码块带语言')
assert.ok(html.includes('src="https://img.example.test/a.png"'), '绝对图片地址原样保留')
assert.ok(html.includes('src="https://example.test/media/b.png"'), '相对图片地址补成站点绝对地址')
assert.ok(html.includes('href="https://example.test/notes/1"') && html.includes('href="https://example.test/posts/tech/hello#part"'), '相对链接、锚点补全')
assert.ok(!/javascript:/i.test(html), 'javascript: 地址被去掉')
assert.ok(!/<script|<iframe|<img[^>]*onerror/i.test(html), `原始 HTML 不能变成元素：${html}`)

// CDATA：]]> 拆成两段，去掉 CDATA 标记后原文不变，且只在结尾出现一次完整的 ]]>
const raw = 'a ]]> b ]]]> c'
const wrapped = cdata(raw)
assert.equal(wrapped.replace(/<!\[CDATA\[|\]\]>/g, ''), raw)
assert.ok(wrapped.startsWith('<![CDATA[') && wrapped.endsWith(']]>'))
assert.equal(cdata(html).replace(/<!\[CDATA\[|\]\]>/g, ''), html)
// XML 1.0 不允许的控制字符去掉，换行和制表保留
assert.equal(cdata('a\u0000b\u000Bc\n\t'), '<![CDATA[abc\n\t]]>')
assert.equal(escapeXml('<a & "b">\u0008'), '&lt;a &amp; &quot;b&quot;&gt;')
console.log('verify-feed: ok')
