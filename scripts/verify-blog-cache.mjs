import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { loadI18n, runTs } from './lib/i18n-source.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const source = readFileSync(new URL('../apps/web/lib/blog-data.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const lifetimes = [], tags = [], calls = []
let detailCalls = 0
// React cache 替身：按参数记住第一次的结果，模拟同一次渲染里的去重
// 读者浏览器里的 Cookie（加密手记解锁后存密码，lib/blog-data.ts 的 noteUnlockCookie）
const cookieJar = new Map()
const memo = (fn) => { const seen = new Map(); return (...args) => { const key = JSON.stringify(args); if (!seen.has(key)) seen.set(key, fn(...args)); return seen.get(key) } }
const themeConfig = { exports: runTs('apps/web/lib/theme-config.ts', { './i18n/msg': loadI18n().msg }) }
const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': { safeUrl: (value) => value && /^https?:\/\//i.test(value) ? value : undefined } })
const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
// 后台“AI i18n”翻好的译文（Core GET /ai/i18n/:lang），按语言替换
const emptyBundle = { messages: {}, site: {}, projects: {} }
let i18nBundles = {}
const category = { id: 'category-id', name: '技术', slug: 'technology', type: 0, count: 1, created: '2026-10-22' }
const post = { id: 'post-id', title: '正文', text: 'body', slug: 'test', category, created: '2026-10-22', liked: true, content: 'unused JSON', copyright: false, related: [{ id: 'rel-b', title: '旧标题 B', slug: 'b' }, { id: 'rel-draft', title: '草稿', slug: 'draft' }, { id: 'rel-a', title: 'A', slug: 'a' }] }
const note = { id: 'note-id', nid: 5, title: '手记', text: 'note body', created: '2026-10-22', mood: '开心', weather: '晴', topic: { id: 't1', name: '近况', slug: 'now', introduce: 'unused' }, meta: { cover: 'https://img.test/cover.webp', banner: { type: 'warning', message: '旧文', className: 'x' } }, password: 'secret', liked: true, content: 'unused JSON' }
const project = { id: 'project-id', name: '作品', description: '简介', avatar: 'https://example.com/a.png', text: 'unused', created: '2026-10-22' }
let invalidNavigation = false
let projectList = [project]
let themeSnippet = null
let detailError
const api = {
  ai: {
    getSummary: async () => null,
    getAvailableLanguages: async () => [],
    getTranslation: async () => null,
  },
  aggregate: {
    getTimeline: async () => ({ data: { posts: [{ id: 'rel-a', title: 'A', slug: 'a', created: '2026-10-21', category }, { id: 'rel-b', title: '新标题 B', slug: 'b', created: '2026-10-20', category }], notes: [] } }),
    getAggregateData: async () => ({ categories: invalidNavigation ? null : [category], pageMeta: [{ id: 'page-id', title: '关于我', slug: 'about' }], user: { privateField: 'not for cache' } }) },
  category: {
    getAllCategories: async () => ({ data: [category] }),
    getAllTags: async () => ({ data: [{ name: 'Vue', count: 1, extra: 'x' }, { name: ' 前端', count: 3 }] }),
    getTagByName: async (name) => { calls.push(['tag', name]); if (name === 'missing') throw { status: 404 }; return { tag: name, data: [{ ...post, text: 'leak' }] } },
  },
  note: {
    getList: async (...args) => { calls.push(args); return { data: [note], pagination: { total: 1 } } },
    getNoteByTopicId: async (id, page, size, options) => { calls.push(['topic', id, page, size, options]); return id === 't1' ? { data: [{ ...note, text: 'leak' }], pagination: { total: 9 } } : { data: [], pagination: { total: 0 } } },
    getNoteByNid: async (nid, options) => { calls.push(['note', nid, options]); if (detailError) throw detailError; return { data: note, prev: { nid: 6, title: '较新' }, next: { nid: 4 } } },
  },
  project: { getAll: async () => ({ data: projectList }) },
  snippet: { getByReferenceAndName: async () => themeSnippet },
  comment: {
    // 两页主评论；第一条主评论有 2 条回复被折叠（Core 只给头尾），要用楼中楼接口按游标取回
    getByRefId: async (refId, options) => {
      calls.push(['comments', refId, options])
      const reply = (id, created) => ({ id, author: '回复者', mail: 'leak@example.com', ip: '1.2.3.4', agent: 'UA', text: id, created, parentCommentId: 'comment-id', avatar: 'https://example.com/r.png' })
      const first = { id: 'comment-id', author: '快照名', readerId: 'reader-id', mail: 'leak@example.com', ip: '1.2.3.4', agent: 'UA', text: '评论', created: '2026-10-22', pin: true, isDeleted: false, location: '上海', replies: [reply('head', '2026-10-23'), reply('tail', '2026-10-26')], replyWindow: { hiddenCount: 2, nextCursor: 'head' } }
      const second = { id: 'old-id', author: '旧评论', text: '更早', created: '2026-10-01', replies: [], replyWindow: { hiddenCount: 0 } }
      return {
        data: options.page === 1 ? [first] : [second],
        pagination: { total: 2, totalPage: 2 },
        readers: { 'reader-id': { name: '读者', image: 'https://example.com/a.png', email: 'reader@example.com' } },
      }
    },
    getThreadReplies: async (rootId, params) => {
      calls.push(['thread', rootId, params])
      const middle = (id, created) => ({ id, author: '中间', readerId: 'owner-id', mail: 'leak@example.com', text: id, created, parentCommentId: 'comment-id' })
      return params.cursor === 'head'
        ? { replies: [middle('mid-1', '2026-10-24')], nextCursor: 'mid-1', remaining: 1, done: false, readers: { 'owner-id': { name: '站长', role: 'owner', email: 'owner@example.com' } } }
        : { replies: [middle('mid-2', '2026-10-25')], remaining: 0, done: true, readers: { 'owner-id': { name: '站长', role: 'owner', email: 'owner@example.com' } } }
    },
  },
  search: {
    search: async (type, keyword, options = {}) => {
      const page = options.page ?? 1
      const size = options.size ?? 10
      calls.push(['search', type, keyword, { page, size }])
      const all = type === 'post' ? [{ ...post, text: 'leak' }] : [{ ...note, text: 'leak' }]
      const data = page === 1 ? all : []
      return {
        data,
        pagination: {
          total: all.length,
          size,
          currentPage: page,
          totalPage: 1,
          hasPrevPage: page > 1,
          hasNextPage: false,
        },
      }
    },
  },
  topic: { getAll: async () => ({ data: [{ id: 't1', name: '近况', slug: 'now', introduce: '最近在做的事', description: '更长的一段介绍' }, { id: 't2', name: '空话题', slug: 'empty' }] }) },
  page: { getList: async () => ({ data: [{ id: 'page-id', subtitle: ' about me ' }] }), getBySlug: async () => detailError ? Promise.reject(detailError) : ({ id: 'page-id', title: '关于我', subtitle: 'about me', text: 'page body', contentFormat: 'lexical', content: 'unused JSON', allowComment: true }) },
  post: {
    getList: async (...args) => { calls.push(args); return { data: [post], pagination: { total: 1 } } },
    getPost: async () => { detailCalls++; if (detailError) throw detailError; return post },
  },
}
const contentUrls = runTs('apps/web/lib/content-urls.ts')
const module = { exports: {} }
vm.runInNewContext(code, {
  module, exports: module.exports,
  require: (id) => id === 'server-only' ? {} : id === './content-urls' ? contentUrls : id === './excerpt' ? { excerpt: (value) => value ?? '', readingMinutes: () => 1 } : id === './social' ? { socialLinks: () => [], socialCards: () => [] } : id === './theme-config' ? themeConfig.exports : id === './note-extras' ? noteExtras : id === './thinking' ? { parseQuote: () => null } : id === './i18n/config' ? i18nConfig : id === './i18n/data' ? { getI18nBundle: async (lang) => i18nBundles[lang] ?? emptyBundle } : id === './safe-url' ? { safeUrl: (value) => value && /^https?:\/\//i.test(value) ? value : undefined } : id === './api' ? { getApiClient: () => api, getLiveApiClient: async () => api } : id === 'react' ? { cache: memo } : id === 'next/headers' ? { cookies: async () => ({ get: (name) => cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined }) } : id === 'next/cache' ? { cacheLife: (value) => lifetimes.push(value), cacheTag: (...value) => tags.push(...value) } : require(id),
})
const cache = module.exports
const navigation = await cache.getNavigationData()
assert.equal('user' in navigation, false)
assert.equal(navigation.pageMeta[0].subtitle, 'about me', '导航“首页”面板的页面副标题取自后台页面')
assert.equal((await cache.getCategories())[0].slug, 'technology')
const list = await cache.getPosts(2, 'category-id')
assert.equal(calls[0][0], 2)
assert.equal(calls[0][2].categoryIds[0], 'category-id')
assert.equal('liked' in list.data[0], false)
assert.equal('text' in list.data[0], false, '列表只返回摘录，不把正文带给页面')
const detail = await cache.getPost('technology', 'test')
assert.equal('liked' in detail, false)
assert.equal(JSON.stringify(detail.count), JSON.stringify({ read: 0, like: 0 }), '缺少计数时补 0')
assert.equal('content' in detail, false, 'Markdown 文章不缓存 content')
assert.equal(detail.text, 'body')
assert.deepEqual(JSON.parse(JSON.stringify(detail.related)), [{ id: 'rel-b', title: '新标题 B', href: '/posts/technology/b' }, { id: 'rel-a', title: 'A', href: '/posts/technology/a' }], '关联阅读按后台顺序，只列时间线里已发布的文章')
assert.equal(detail.copyright, false, '后台“版权注明”开关原样带到详情')
// 4 次：导航、分类、列表里读 AI 摘要（getArticleAi）、详情换算关联阅读用的时间线。文章列表和详情每次现取，不进 Next 缓存（2026-11-09）
assert.equal(lifetimes.length, 4)
assert.ok(lifetimes.every(p => p.revalidate >= 300 && p.expire === p.revalidate), "缓存不留过期窗口（见 scripts/verify-cache-life.mjs）")
const notes = await cache.getNotes(3)
assert.equal(calls[1][0], 3)
assert.equal(notes.data[0].topic, '近况')
assert.equal('password' in notes.data[0] || 'text' in notes.data[0], false)
const noteDetail = await cache.getNote(5)
assert.equal('password' in noteDetail || 'liked' in noteDetail || 'content' in noteDetail, false)
assert.equal(JSON.stringify(noteDetail.newer), JSON.stringify({ nid: 6, title: '较新', locked: false }))
assert.equal(noteDetail.older, null)
assert.equal(JSON.stringify(noteDetail.topic), JSON.stringify({ id: 't1', name: '近况', slug: 'now' }), '详情里的话题带 id 和 slug，可以取话题卡片、链回话题筛选')
// 后台手记 meta 的头图与横幅，解析成普通 JSON 放进详情（"use cache" 只能返回普通对象）
assert.equal(JSON.stringify([noteDetail.cover, noteDetail.banner]), JSON.stringify(['https://img.test/cover.webp', { type: 'warning', message: '旧文' }]))
assert.equal('meta' in noteDetail, false)
const projects = await cache.getProjects()
assert.equal('text' in projects[0], false)
const page = await cache.getPage('about')
assert.equal(page.text, 'page body')
assert.equal(page.content, undefined, '旧 Lexical 页面不再缓存 content，直接走 Markdown 兜底')
assert.equal(page.allowComment, true, '评论区需要这篇内容自己的允许评论开关')
const foundPosts = await cache.searchPosts('关键词')
const foundNotes = await cache.searchNotes('关键词')
assert.ok(calls.some(c => c[0] === 'search' && c[1] === 'post' && c[2] === '关键词') && calls.some(c => c[0] === 'search' && c[1] === 'note'))
assert.equal(foundPosts.total, 1)
assert.equal('text' in foundPosts.data[0] || 'text' in foundNotes.data[0] || 'password' in foundNotes.data[0], false)
assert.equal(foundPosts.data[0].category.slug, 'technology')
const topics = await cache.getTopics()
assert.equal(JSON.stringify(topics), JSON.stringify([{ id: 't1', name: '近况', slug: 'now', introduce: '最近在做的事', description: '更长的一段介绍', count: 9 }]), '话题带上后台填的简介和详细描述')
const byTopic = await cache.getNotesByTopic('t1')
assert.equal(byTopic.total, 9)
assert.equal('text' in byTopic.data[0], false)
assert.equal(calls.at(-1)[4].sortOrder, -1)
const tagList = await cache.getTags()
assert.equal(JSON.stringify(tagList), JSON.stringify([{ name: ' 前端', count: 3 }, { name: 'Vue', count: 1 }]))
const plain = (value) => JSON.parse(JSON.stringify(value))
const tagged = await cache.getMatchedPosts({ tag: ' 前端' }, 1)
assert.equal(calls.filter((call) => call[0] === 'tag').at(-1)[1], ' 前端', '标签名原样传给 Core')
assert.equal(tagged.data[0].id, 'post-id')
assert.equal('text' in tagged.data[0], false, '筛选结果不带正文')
assert.equal(typeof tagged.data[0].excerpt?.text, 'string', '筛选结果和普通列表同一种条目（有摘要）')
assert.deepEqual(plain(tagged.pagination), { total: 1, size: 10, currentPage: 1, totalPage: 1, hasPrevPage: false, hasNextPage: false })
assert.equal((await cache.getMatchedPosts({ tag: 'missing' }, 1)).pagination.total, 0, '标签下没有文章时 Core 返回 404，当作没有结果')
const searchedPosts = await cache.getMatchedPosts({ keyword: '前端' }, 1)
assert.deepEqual(plain(calls.filter((call) => call[0] === 'search').at(-1)), ['search', 'post', '前端', { page: 1, size: 10 }])
assert.deepEqual(plain(searchedPosts.data.map((entry) => entry.id)), ['post-id'], '搜索结果按页直接向 Core 请求并命中完整条目')
const topicNotes = await cache.getMatchedNotes({ topicId: 't1' }, 1)
assert.equal(topicNotes.data[0].nid, 5)
assert.equal((await cache.getMatchedNotes({ keyword: '近况' }, 2)).data.length, 0, '超出页数时这一页为空（列表页据此 404）')
// 只剩 Next 拼出来的和站点级的：AI 摘要（仅当页命中时按需调用，空页与索引构建不触发）、索引、话题、标签、话题下的手记等；列表、详情、搜索、筛选结果本身每次现取
assert.equal(lifetimes.length, 16)
assert.ok(lifetimes.every(p => p.revalidate >= 300 && p.expire === p.revalidate), "缓存不留过期窗口（见 scripts/verify-cache-life.mjs）")
post.contentFormat = 'lexical'
assert.equal((await cache.getPost('technology', 'lexical')).content, undefined, '旧 Lexical 文章不再缓存 content，走 Markdown 兜底')
post.contentFormat = 'plate'
assert.equal((await cache.getPost('technology', 'plate')).content, 'unused JSON', 'Plate 文章缓存 content（Suzuri 信封）')
post.contentFormat = 'markdown'
assert.equal((await cache.getPost('technology', 'markdown')).content, undefined, 'Markdown 文章不缓存 content')
delete post.contentFormat
// 缓存函数抛出的错误会丢失 status，所以 404/403 必须在函数内转成返回值。
detailError = { status: 404 }
assert.equal(await cache.getPost('technology', 'missing'), null)
assert.equal(await cache.getNote(999), null)
assert.equal(await cache.getPage('missing'), null)
detailError = { status: 403 }
assert.equal((await cache.getNote(7)).locked, true)
assert.equal(JSON.stringify(calls.findLast((c) => c[0] === 'note')), JSON.stringify(['note', 7, {}]), '没解锁过的加密手记不带密码')
// 解锁过：带上这篇 Cookie 里的密码向 Core 读全文；别的手记的 Cookie 不会被带上
detailError = undefined
cookieJar.set('note-unlock-8', 'pw-8')
cookieJar.set('note-unlock-9', 'pw-9')
assert.equal((await cache.getNote(8)).locked, false)
assert.equal(JSON.stringify(calls.findLast((c) => c[0] === 'note')), JSON.stringify(['note', 8, { password: 'pw-8' }]))
cookieJar.clear()
detailError = { status: 403 }
detailError = { status: 500 }
await assert.rejects(cache.getPost('technology', 'broken'))
detailError = undefined
invalidNavigation = true
await assert.rejects(cache.getNavigationData(), /导航数据/)
// 外文页面没有译文的手记标题仍是中文：带 titleLang，展示组件据此标 lang="zh-CN"（Codex 复查：话题卡片、左侧时间线漏标）
assert.equal(byTopic.data[0].titleLang, undefined, '中文页面不标')
assert.equal((await cache.getNotesByTopic('t1', 'en')).data[0].titleLang, 'zh-CN', '外文页面没译文的标题标 zh-CN')
assert.ok((await cache.getTimeline('en')).every((item) => item.titleLang === 'zh-CN'), '时间线条目同样标')
console.log('PASS public cache projections, key parameters, tag coverage and lifetime constraints')
const comments = await cache.getComments('post-id')
assert.deepEqual([...calls.filter(([kind]) => kind === 'comments').slice(-2).map(([, , options]) => options.page)], [1, 2], '主评论按页读完')
assert.equal(comments.data.length, 2)
assert.equal(comments.total, 2)
const [thread] = comments.data
assert.equal(thread.author, '读者', '登录读者显示读者名而不是快照')
assert.equal(thread.avatar, 'https://example.com/a.png')
assert.equal(thread.pinned, true)
assert.equal('hiddenReplies' in thread, false)
assert.deepEqual([...thread.replies.map((reply) => reply.id)], ['head', 'mid-1', 'mid-2', 'tail'], '折叠的回复按时间补进头尾之间')
assert.equal(thread.replies[1].owner, true, '楼中楼接口返回的读者资料也用上（站长身份）')
assert.equal(thread.replies[0].parentId, 'comment-id')
assert.equal(/leak@|reader@|owner@|1\.2\.3\.4|"UA"/.test(JSON.stringify(comments)), false, '评论缓存不含邮箱、IP、UA')

// 作品名和介绍各自有没有译文（后台“AI i18n”翻的，Core GET /ai/i18n/:lang 的 projects）：没有的那一项显示中文并单独标 zh-CN，有的那一项不标
projectList = ['both', 'none', 'name', 'desc'].map((id) => ({ ...project, id, name: `中文名-${id}`, description: `中文介绍-${id}` }))
for (const lang of ['en', 'ja']) {
  i18nBundles = { [lang]: { ...emptyBundle, projects: { both: { name: `N-${lang}`, description: `D-${lang}` }, name: { name: `N-${lang}` }, desc: { description: `D-${lang}` } } } }
  const byId = Object.fromEntries((await cache.getProjects(lang)).map((item) => [item.id, item]))
  const shown = (id) => [byId[id].name, byId[id].nameLang, byId[id].description, byId[id].descriptionLang]
  assert.deepEqual(shown('both'), [`N-${lang}`, undefined, `D-${lang}`, undefined], `${lang} 两项都有译文`)
  assert.deepEqual(shown('none'), ['中文名-none', 'zh-CN', '中文介绍-none', 'zh-CN'], `${lang} 两项都没有译文`)
  assert.deepEqual(shown('name'), [`N-${lang}`, undefined, '中文介绍-name', 'zh-CN'], `${lang} 只译了名字：介绍标中文`)
  assert.deepEqual(shown('desc'), ['中文名-desc', 'zh-CN', `D-${lang}`, undefined], `${lang} 只译了介绍：名字标中文、介绍不标`)
}
assert.deepEqual((await cache.getProjects('zh')).map((item) => [item.nameLang, item.descriptionLang]), projectList.map(() => [undefined, undefined]), '中文页面不标')
projectList = [project]
i18nBundles = {}

// 同一次请求里元数据（不带 lang）和正文（带 lang）要同一篇文章：只向 Core 要一次
detailCalls = 0
await cache.getPost('technology', 'dedupe')
await cache.getPost('technology', 'dedupe', 'en')
assert.equal(detailCalls, 1, '元数据和正文共用一次 Core 请求（React cache 包在不带 lang 的原始请求上）')

// 缓存分层（docs/architecture-cache-plan.md 的分类表）：这些函数每次现取，不能带 "use cache"；其余导出的读取函数都要带
const dataSource = readFileSync(new URL('../apps/web/lib/blog-data.ts', import.meta.url), 'utf8')
const live = ['getPost', 'getNote', 'getPage', 'getPosts', 'getNotes', 'getMatchedPosts', 'getMatchedNotes', 'getComments', 'getRecentActivity', 'getLinks', 'getLinkApplyOpen', 'getAllSays', 'getMurmurs', 'getRecently', 'getProjects', 'getSiteLikes', 'searchPosts', 'searchNotes']
const bodies = new Map([...dataSource.matchAll(/^(?:export )?async function (\w+)\([^]*?\n\}/gm)].map(([body, name]) => [name.replace(/^load/, 'get'), body]))
for (const name of live) {
  assert.ok(bodies.has(name), `找不到 ${name}`)
  assert.ok(!bodies.get(name).includes('"use cache"'), `${name} 应每次现取`)
  assert.ok(!/getApiClient\(/.test(bodies.get(name)), `${name} 要用转发读者 IP 的 getLiveApiClient`)
}
for (const [name, body] of bodies) {
  if (live.includes(name) || !/^get[A-Z]/.test(name) || !/getApiClient\(/.test(body)) continue
  assert.ok(body.includes('"use cache"'), `${name} 直接请求 Core 却没有 "use cache"，要么放进 Next 缓存，要么加进现取名单`)
}
// 带 "use cache" 的函数里读不到请求头：不能用现取客户端、不能调用现取函数（含 corePost 这类原始请求）
const liveCall = new RegExp(`\\b(getLiveApiClient|core(?:Post|Note|Page)|${live.join('|')})\\(`)
for (const [name, body] of bodies) {
  if (!body.includes('"use cache"')) continue
  assert.ok(!liveCall.test(body), `${name} 带 "use cache"，却调用了现取的 ${body.match(liveCall)?.[1]}`)
}
// 首页第一屏下面那块（getHomeFeed）放在 Next 缓存里、和首屏一起进页面骨架：文章、手记、碎碎念、评论、思考的 Webhook 事件
// 作废的标签它都要挂上，否则后台改了内容首页要等 5 分钟才变
{
  const feedTags = [...bodies.get('getHomeFeed').matchAll(/cacheTag\(([^)]*)\)/g)].flatMap(([, list]) => [...list.matchAll(/"([^"]+)"/g)].map(([, tag]) => tag))
  const events = readFileSync(new URL('../apps/web/lib/webhook-events.ts', import.meta.url), 'utf8')
  for (const kind of ['POST', 'NOTE', 'MURMUR', 'COMMENT', 'RECENTLY']) {
    const tags = [...events.match(new RegExp(`\\b${kind}: \\{ tags: \\[([^\\]]*)\\]`))[1].matchAll(/"([^"]+)"/g)].map(([, tag]) => tag)
    for (const tag of tags) assert.ok(feedTags.includes(tag), `getHomeFeed 要挂 ${tag}（${kind}_* 事件作废它），否则首页不跟着更新`)
  }
}
// blog-data 以外：访客能触发的服务端函数（"use server"）一律用现取客户端，否则带着内部密钥、不带读者 IP，绕过 Core 的限流；
// 其他地方用 getApiClient 的只能是带 "use cache" 的文件
const { readdirSync } = await import('node:fs')
const webRoot = new URL('../apps/web/', import.meta.url)
const files = readdirSync(webRoot, { recursive: true }).filter((file) => /^(app|components|lib)\//.test(file) && /\.tsx?$/.test(file) && !/^lib\/(blog-data|api)\.ts$/.test(file))
for (const file of files) {
  const text = readFileSync(new URL(file, webRoot), 'utf8')
  if (!/getApiClient\(/.test(text)) continue
  assert.ok(!text.includes('"use server"'), `${file} 是服务端函数（访客能触发），要用 getLiveApiClient`)
  assert.ok(text.includes('"use cache"'), `${file} 用了不带读者 IP 的 getApiClient，却不在 "use cache" 里`)
}
// 带密码的手记（2026-11-15 站长定“标题加锁”）：Core 的列表、话题、时间线、前后手记里给 locked: true，只有标题等几项。
// 列表条目标出 locked、不给摘要和阅读时长（会透露篇幅）；时间线、话题、前后手记带 locked；RSS 不收
{
  const lockedNote = { id: 'locked-id', nid: 12, title: '上锁的', created: '2026-11-11', mood: '平静', weather: '阴', topic: note.topic, count: { read: 3, like: 1 }, locked: true }
  const saved = { list: api.note.getList, topic: api.note.getNoteByTopicId, nid: api.note.getNoteByNid, timeline: api.aggregate.getTimeline }
  api.note.getList = async () => ({ data: [lockedNote, note], pagination: { total: 2, totalPage: 1 } })
  api.note.getNoteByTopicId = async () => ({ data: [lockedNote], pagination: { total: 1 } })
  api.note.getNoteByNid = async () => ({ data: note, prev: { id: 'locked-id', nid: 12, title: '上锁的', locked: true }, next: null })
  api.aggregate.getTimeline = async () => ({ data: { posts: [], notes: [lockedNote, note] } })
  const listed = (await cache.getNotes(1)).data
  const entry = listed.find((item) => item.id === 'locked-id')
  assert.equal(entry.title, '上锁的')
  assert.equal(entry.locked, true, '列表条目标出上了锁')
  assert.equal(entry.excerpt, null, '上锁的手记不给摘要')
  assert.equal(entry.stats, null, '上锁的手记不给阅读时长')
  assert.equal(listed.find((item) => item.id === 'note-id').locked, false)
  assert.ok(!(await cache.getFeedItems()).some((item) => item.title === '上锁的'), 'RSS 不收上锁的手记')
  assert.equal((await cache.getTimeline()).find((item) => item.id === 'locked-id')?.locked, true, '时间线条目带 locked')
  assert.equal((await cache.getNotesByTopic('t1')).data[0].locked, true, '话题列表带 locked')
  assert.equal((await cache.getNote(13)).newer.locked, true, '前后手记带 locked')
  Object.assign(api.note, { getList: saved.list, getNoteByTopicId: saved.topic, getNoteByNid: saved.nid })
  api.aggregate.getTimeline = saved.timeline
}

// 列表轻投影与防缓存污染回归（2026-12-24 线上慢接口复盘）：
// 1. getNavigationData / getNotes / getNoteIndex / getLocalizedNames 必须通过 select 瘦身，不拉无用的重富文本 content；
// 2. getThemeConfig 与 getNavigationData 遇到瞬时超时/5xx 必须向上抛错，绝不吞成空值污染 "use cache"（404 仍正常返 null）。
{
  const prevInvalidNavigation = invalidNavigation
  invalidNavigation = false
  const saved = {
    pageList: api.page.getList,
    postList: api.post.getList,
    noteList: api.note.getList,
    snippet: api.snippet.getByReferenceAndName,
  }
  const seen = { page: [], post: [], note: [] }
  api.page.getList = async (...args) => { seen.page.push(args); return { data: [{ id: 'page-id', title: '关于我', subtitle: ' about me ' }], pagination: { total: 1, totalPage: 1 } } }
  api.post.getList = async (...args) => { seen.post.push(args); return { data: [post], pagination: { total: 1, totalPage: 1 } } }
  api.note.getList = async (...args) => { seen.note.push(args); return { data: [note], pagination: { total: 1, totalPage: 1 } } }

  await cache.getNavigationData()
  assert.deepEqual(plain(seen.page.at(-1)[2]?.select ?? null), ['subtitle'], 'getNavigationData 仅拉 subtitle，不拉页面正文与 Plate JSON')

  await cache.getNotes(1)
  assert.ok(Array.isArray(seen.note.at(-1)[2]?.select) && !seen.note.at(-1)[2].select.includes('content'), 'getNotes 显式 select 且不拉 content')

  seen.page.length = 0; seen.post.length = 0; seen.note.length = 0
  await cache.getLocalizedNames('en')
  assert.ok(seen.post.length === 1 && Array.isArray(seen.post[0][2]?.select) && !seen.post[0][2].select.includes('content') && seen.post[0][2]?.truncate === 1, 'getLocalizedNames 文章列表用轻 select + truncate 瘦身')
  assert.ok(seen.note.length === 2 && seen.note.every((c) => Array.isArray(c[2]?.select) && !c[2].select.includes('content')), 'getLocalizedNames 两次手记列表均用轻 select 且不拉 content')
  assert.deepEqual(plain(seen.note[1][2]?.select), ['mood', 'weather'], 'getLocalizedNames 中文手记对照仅拉 mood/weather')
  assert.deepEqual(plain(seen.page[0][2]?.select), ['title', 'subtitle'], 'getLocalizedNames 页面列表仅拉 title/subtitle')

  // getThemeConfig: 404 返回 null，瞬时超时/500 必须抛错不污染缓存
  api.snippet.getByReferenceAndName = async () => { throw { status: 404 } }
  assert.equal(await cache.getThemeConfig(), null, 'theme/yozora 不存在（404）返回 null')
  api.snippet.getByReferenceAndName = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }
  await assert.rejects(cache.getThemeConfig(), (e) => e?.name === 'TimeoutError', 'getThemeConfig 超时不吞错，防止 null 污染 "use cache"')

  // getNavigationData: page.getList 或 getLocalizedNames 瞬时失败必须抛错不污染 1 小时缓存
  api.page.getList = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }
  await assert.rejects(cache.getNavigationData(), (e) => e?.name === 'TimeoutError', 'getNavigationData 在 page.getList 超时不吞成空副标题污染缓存')
  api.page.getList = saved.pageList
  api.post.getList = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }
  await assert.rejects(cache.getNavigationData('en'), (e) => e?.name === 'TimeoutError', 'getNavigationData("en") 在译名表超时时不吞成中文污染 1 小时缓存')

  api.page.getList = saved.pageList
  api.post.getList = saved.postList
  api.note.getList = saved.noteList
  api.snippet.getByReferenceAndName = saved.snippet
  invalidNavigation = prevInvalidNavigation
}
console.log('verify-blog-cache: ok')

