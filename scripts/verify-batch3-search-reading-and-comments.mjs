// Batch 3 真实行为回归测试（不连真实数据库/线上，不使用 src.includes 静态文本匹配）：
// - [34] 超过 50 条的话题手记与搜索文章/手记真实分页（第 6 页可达、权威 total 保留）
// - [35] SDK CategoryController.getTagByName 对 C# / CI/CD / 100% / 空格 / 中文安全编码查询
// - [38] 思考恰好 20 条时末页 hasMore=false、21 条时截断为 20 条且 hasMore=true
// - [39] RSS 前 10 篇手记全锁时按页补足收录第 11 篇公开手记，并保持规范链接与稳定 guid
// - [41][42] 多语言最近动态按 (type, id) 精确映射（同中文题不串文、时间线不等长不崩溃），未翻译条目标 lang="zh-CN"
// - [47] Markdown 标题 slugger 对 A / A / A-1 零重复；TOC 定位优先匹配当前可见正文标题
// - [61] 超过 1000 条评论时暴露分页续载元信息，Server Action 校验与续载 + 客户端页合并去重
// - [65] 导航计数与公开时间线一致，排除未发布和未到期内容
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

import { createClient, CategoryController } from '../packages/api-client/dist/index.mjs'
import { fetchAdaptor } from '../packages/api-client/dist/adaptors/fetch.mjs'
import { runTs } from './lib/i18n-source.mjs'
import { i18nServer } from './lib/i18n-mock.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const plain = (value) => JSON.parse(JSON.stringify(value))

function loadModule(relPath, customRequire, extraGlobals = {}) {
  const source = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
  const isTsx = relPath.endsWith('.tsx')
  const code = ts.transpileModule(source, {
    fileName: relPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...(isTsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
    },
  }).outputText
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: customRequire,
    Buffer,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  })
  return mod.exports
}

const safeUrlMod = runTs('apps/web/lib/safe-url.ts')
const contentUrls = runTs('apps/web/lib/content-urls.ts')
const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': safeUrlMod })
const themeConfig = { parseSiteContent: () => ({}), siteTranslation: () => undefined }

// =========================================================================
// 1. [35] SDK CategoryController.getTagByName 特殊字符端到端编码验证
// =========================================================================
{
  const capturedUrls = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url
    capturedUrls.push(url)
    const parsed = new URL(url)
    const tag = parsed.searchParams.get('name') ?? ''
    return new Response(
      JSON.stringify({
        tag,
        data: [
          {
            id: '660000000000000000000001',
            title: `Tagged ${tag}`,
            slug: 'tagged-post',
            category: { id: 'c1', name: 'Tech', slug: 'tech' },
            created: '2026-05-01T00:00:00.000Z',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  try {
    const sdk = createClient(fetchAdaptor)('https://api.example.test/api/v2', {
      controllers: [CategoryController],
    })
    for (const tagName of ['C#', 'CI/CD', '100% pass', '100%20', '前端 笔记']) {
      const res = await sdk.category.getTagByName(tagName)
      assert.equal(res.tag, tagName, `SDK 返回的 tag 应保持原样: ${tagName}`)
      const lastUrl = capturedUrls.at(-1)
      const parsed = new URL(lastUrl)
      assert.equal(parsed.pathname, '/api/v2/categories/tags/by-name', `必须走不冲突的二级路由 /categories/tags/by-name: ${tagName}`)
      assert.equal(parsed.searchParams.get('name'), tagName, `查询参数解码后必须精确等于原标签名: ${tagName}`)
      assert.equal(parsed.hash, '', `绝不能把 # 误当作 URL fragment 截断: ${tagName}`)
    }
  } finally {
    globalThis.fetch = origFetch
  }
}

// =========================================================================
// 2. 构建真实 blog-data.ts 沙盒测试 [34][38][39][41][42][61][65]
// =========================================================================
{
  const makePosts = (count) =>
    Array.from({ length: count }, (_, i) => {
      const idx = i + 1
      const id = `66a00000000000000000${String(idx).padStart(4, '0')}`
      return {
        id,
        title: `搜索文章 ${idx}`,
        slug: `search-post-${idx}`,
        summary: `摘要 ${idx}`,
        text: `正文 ${idx}`,
        created: new Date(Date.UTC(2026, 4, 1) + idx * 60_000).toISOString(),
        categoryId: 'cat-1',
        category: { id: 'cat-1', name: '技术', slug: 'tech' },
        tags: ['C#'],
        count: { read: 1, like: 0 },
      }
    })

  const makeNotes = (count) =>
    Array.from({ length: count }, (_, i) => {
      const idx = i + 1
      const id = `66b00000000000000000${String(idx).padStart(4, '0')}`
      return {
        id,
        nid: idx,
        slug: `topic-note-${idx}`,
        title: `话题手记 ${idx}`,
        text: `手记正文 ${idx}`,
        created: new Date(Date.UTC(2026, 4, 1) + idx * 60_000).toISOString(),
        topic: { id: 'topic-big', name: '大话题', slug: 'big-topic' },
        count: { read: 2, like: 1 },
      }
    })

  const allPosts55 = makePosts(55)
  const allNotes55 = makeNotes(55)

  // 可变测试场景句柄
  let feedNotePages = []
  let feedExcludeLockedSeen = []
  let recentlySource = []
  let timelineData = { posts: [], notes: [] }
  let localizedPostsByLang = {}
  let localizedNotesByLang = {}
  let localizedPagesByLang = {}
  let activityPayload = { comment: [], like: [], post: [], note: [], recent: [] }
  let siteInfoPayload = { postCount: 99, noteCount: 88, totalWordCount: 12345, firstPublishDate: '2025-01-01T00:00:00.000Z' }
  let commentTotalPages = 22
  const commentCalls = []

  const makeApi = (lang = 'zh') => ({
    ai: {
      getSummary: async () => null,
      getAvailableLanguages: async () => [],
      getTranslation: async ({ articleId }) => localizedPagesByLang[lang]?.[articleId] ?? null,
    },
    post: {
      getList: async (page = 1, size = 10) => {
        if (lang !== 'zh' && localizedPostsByLang[lang]) {
          const list = localizedPostsByLang[lang]
          return { data: list, pagination: { total: list.length, totalPage: 1, currentPage: 1, size } }
        }
        const start = (page - 1) * size
        const totalPage = Math.max(1, Math.ceil(allPosts55.length / size))
        return {
          data: allPosts55.slice(start, start + size),
          pagination: {
            total: allPosts55.length,
            size,
            currentPage: page,
            totalPage,
            hasPrevPage: page > 1,
            hasNextPage: page < totalPage,
          },
        }
      },
    },
    note: {
      getList: async (page = 1, size = 10, options = {}) => {
        if (options.excludeLocked) {
          feedExcludeLockedSeen.push({ page, size, excludeLocked: options.excludeLocked })
          const pageData = feedNotePages[page - 1] ?? []
          return {
            data: pageData,
            pagination: {
              total: feedNotePages.flat().length,
              size,
              currentPage: page,
              totalPage: Math.max(1, feedNotePages.length),
              hasPrevPage: page > 1,
              hasNextPage: page < feedNotePages.length,
            },
          }
        }
        if (lang !== 'zh' && localizedNotesByLang[lang]) {
          const list = localizedNotesByLang[lang]
          return { data: list, pagination: { total: list.length, totalPage: 1, currentPage: 1, size } }
        }
        const start = (page - 1) * size
        const totalPage = Math.max(1, Math.ceil(allNotes55.length / size))
        return {
          data: allNotes55.slice(start, start + size),
          pagination: {
            total: allNotes55.length,
            size,
            currentPage: page,
            totalPage,
            hasPrevPage: page > 1,
            hasNextPage: page < totalPage,
          },
        }
      },
      getNoteByTopicId: async (_topicId, page = 1, size = 10) => {
        const start = (page - 1) * size
        const totalPage = Math.max(1, Math.ceil(allNotes55.length / size))
        return {
          data: allNotes55.slice(start, start + size),
          pagination: {
            total: allNotes55.length,
            size,
            currentPage: page,
            totalPage,
            hasPrevPage: page > 1,
            hasNextPage: page < totalPage,
          },
        }
      },
    },
    search: {
      search: async (type, _keyword, options = {}) => {
        const page = options.page ?? 1
        const size = options.size ?? 10
        const pool = type === 'post' ? allPosts55 : allNotes55
        const start = (page - 1) * size
        const totalPage = Math.max(1, Math.ceil(pool.length / size))
        return {
          data: pool.slice(start, start + size),
          pagination: {
            total: pool.length,
            size,
            currentPage: page,
            totalPage,
            hasPrevPage: page > 1,
            hasNextPage: page < totalPage,
          },
        }
      },
    },
    category: {
      getAllCategories: async () => ({ data: [{ id: 'cat-1', name: lang === 'en' ? 'Tech' : '技术', slug: 'tech', type: 0, count: 3, created: '2026-01-01' }] }),
      getAllTags: async () => ({ data: [] }),
    },
    topic: {
      getAll: async () => ({ data: [] }),
    },
    page: {
      getList: async () => ({ data: [{ id: 'page-about', title: '关于', subtitle: '关于我' }], pagination: { total: 1, totalPage: 1 } }),
    },
    aggregate: {
      getTimeline: async () => ({ data: timelineData }),
      getAggregateData: async () => ({
        categories: [{ id: 'cat-1', name: '技术', slug: 'tech' }],
        pageMeta: [{ id: 'page-about', title: '关于', slug: 'about', order: 1 }],
      }),
    },
    activity: {
      getRecentActivities: async () => activityPayload,
    },
    recently: {
      getList: async ({ size }) => ({ data: recentlySource.slice(0, size) }),
    },
    comment: {
      getByRefId: async (refId, { page = 1, size = 50 }) => {
        commentCalls.push({ refId, page, size })
        const data = Array.from({ length: page <= commentTotalPages ? 2 : 0 }, (_, idx) => ({
          id: `c-p${page}-${idx + 1}`,
          author: `Reader p${page}-${idx + 1}`,
          text: `Comment page ${page} #${idx + 1}`,
          created: new Date(Date.UTC(2026, 4, 1) + (page * 10 + idx) * 1000).toISOString(),
          replies: [],
        }))
        return {
          data,
          readers: {},
          pagination: {
            total: commentTotalPages * 50,
            currentPage: page,
            totalPage: commentTotalPages,
            size,
            hasPrevPage: page > 1,
            hasNextPage: page < commentTotalPages,
          },
        }
      },
      getThreadReplies: async () => ({ replies: [], done: true, readers: {} }),
    },
    proxy: {
      aggregate: {
        site_info: {
          get: async () => siteInfoPayload,
        },
      },
    },
  })

  const blogData = loadModule('apps/web/lib/blog-data.ts', (id) => {
    if (id === 'server-only') return {}
    if (id === './content-urls') return contentUrls
    if (id === './excerpt') return { excerpt: (v) => v ?? '', readingMinutes: () => 1 }
    if (id === './social') return { socialLinks: () => [], socialCards: () => [] }
    if (id === './theme-config') return themeConfig
    if (id === './note-extras') return noteExtras
    if (id === './thinking') return { parseQuote: () => null }
    if (id === './i18n/config') return i18nConfig
    if (id === './i18n/data') return { getI18nBundle: async () => ({ site: {}, projects: {} }) }
    if (id === './safe-url') return { safeUrl: (v) => (v && /^https?:\/\//i.test(v) ? v : undefined) }
    if (id === './api') return { getApiClient: (lang) => makeApi(lang), getLiveApiClient: async (lang) => makeApi(lang) }
    if (id === 'react') return { cache: (fn) => fn }
    if (id === 'next/headers') return { cookies: async () => ({ get: () => undefined }) }
    if (id === 'next/cache') return { cacheLife() {}, cacheTag() {} }
    return require(id)
  })

  // --- [34] >50 话题与搜索分页 ---
  const postSearchPage6 = await blogData.getMatchedPosts({ keyword: '搜索' }, 6)
  assert.equal(postSearchPage6.pagination.total, 55, '[34] 博文搜索必须保留权威 total=55')
  assert.equal(postSearchPage6.pagination.totalPage, 6, '[34] 博文搜索必须有 6 页')
  assert.equal(postSearchPage6.pagination.hasPrevPage, true)
  assert.equal(postSearchPage6.pagination.hasNextPage, false)
  assert.equal(postSearchPage6.data.length, 5, '[34] 博文搜索第 6 页返回 51..55 条')
  assert.equal(postSearchPage6.data[0].slug, 'search-post-51')

  const topicPage6 = await blogData.getMatchedNotes({ topicId: 'topic-big' }, 6)
  assert.equal(topicPage6.pagination.total, 55, '[34] 话题手记必须保留权威 total=55')
  assert.equal(topicPage6.pagination.totalPage, 6)
  assert.equal(topicPage6.data.length, 5, '[34] 话题手记第 6 页返回 51..55 条')
  assert.equal(topicPage6.data[0].slug, 'topic-note-51')
  assert.equal(contentUrls.noteHref(topicPage6.data[0]), '/notes/2026/5/1/topic-note-51')

  const noteSearchPage6 = await blogData.getMatchedNotes({ keyword: '话题' }, 6)
  assert.equal(noteSearchPage6.pagination.total, 55)
  assert.equal(noteSearchPage6.data.length, 5)
  assert.equal(noteSearchPage6.data[4].nid, 55)

  // --- [38] 思考满 20 条边界 ---
  const makeRecently = (n) =>
    Array.from({ length: n }, (_, i) => ({
      id: `66c00000000000000000${String(i + 1).padStart(4, '0')}`,
      content: `Thinking #${i + 1}`,
      created: new Date(Date.UTC(2026, 4, 1) + i * 60_000).toISOString(),
      up: 0,
      down: 0,
      comments: 0,
      allowComment: true,
    }))
  recentlySource = makeRecently(20)
  const exact20 = await blogData.getRecently()
  assert.equal(exact20.data.length, 20, '[38] 恰好 20 条时返回 20 条')
  assert.equal(exact20.hasMore, false, '[38] 恰好 20 条时末页绝不显示“更早”按钮')

  recentlySource = makeRecently(21)
  const moreThan20 = await blogData.getRecently()
  assert.equal(moreThan20.data.length, 20, '[38] 21 条时仍只展示前 20 条')
  assert.equal(moreThan20.hasMore, true, '[38] 21 条时正确标记 hasMore=true')
  assert.equal(moreThan20.data.at(-1).id, recentlySource[19].id, '[38] 游标为第 20 条 ID')

  // --- [39] RSS 前 10 篇全锁时收录第 11 篇公开手记，并保持规范链接与稳定 guid ---
  const lockedPage1 = Array.from({ length: 10 }, (_, i) => ({
    id: `66d00000000000000000${String(i + 1).padStart(4, '0')}`,
    nid: 200 - i,
    title: `Locked Note ${i + 1}`,
    created: new Date(Date.UTC(2026, 5, 10) - i * 60_000).toISOString(),
    locked: true,
  }))
  const unlockedNote11 = {
    id: '66d000000000000000000099',
    nid: 189,
    slug: 'eleventh-public-note',
    title: '第 11 篇公开手记',
    text: '公开手记正文',
    created: '2026-06-09T12:00:00.000Z',
  }
  feedNotePages = [lockedPage1, [unlockedNote11]]
  feedExcludeLockedSeen = []
  const feedItems = await blogData.getFeedItems()
  assert.equal(feedExcludeLockedSeen[0]?.excludeLocked, true, '[39] RSS 查询手记必须传 excludeLocked=true')
  const matchedNoteFeed = feedItems.find((item) => item.title === '第 11 篇公开手记')
  assert.ok(matchedNoteFeed, '[39] 前 10 篇手记全锁时第 11 篇公开手记仍须进入 RSS')
  assert.ok(!feedItems.some((item) => item.title.startsWith('Locked Note')), '[39] RSS 不得收录加锁手记')
  assert.deepEqual(plain(matchedNoteFeed.path), ['notes', '2026', '6', '9', 'eleventh-public-note'], '[39] RSS link 使用规范日期+slug')
  assert.deepEqual(plain(matchedNoteFeed.guidPath), ['notes', '189'], '[39] RSS guid 保持 /notes/{nid} 向后稳定')

  // --- [41] & [42] 多语言最近动态精确按 (type, id) 映射 + 未翻译保留 zh-CN ---
  const postAId = '66e000000000000000000001'
  const postBId = '66e000000000000000000002'
  const noteAId = '66e000000000000000000003'
  const noteBId = '66e000000000000000000004'
  timelineData = {
    posts: [
      { id: postAId, title: '同名标题', slug: 'same-title-a', created: '2026-06-05T00:00:00.000Z', category: { name: '技术', slug: 'tech' } },
      { id: postBId, title: '同名标题', slug: 'same-title-b', created: '2026-06-04T00:00:00.000Z', category: { name: '技术', slug: 'tech' } },
    ],
    notes: [
      { id: noteAId, nid: 10, slug: 'note-translated', title: '同名标题', created: '2026-06-03T00:00:00.000Z' },
      { id: noteBId, nid: 11, slug: 'note-untranslated', title: '未译手记', created: '2026-06-02T00:00:00.000Z' },
    ],
  }
  // 英文版：postA 已译、postB 未译（Core 原样返回中文且无 isTranslated）、noteA 已译、noteB 未译
  localizedPostsByLang.en = [
    { id: postAId, title: 'English Post A', isTranslated: true },
    { id: postBId, title: '同名标题', isTranslated: false },
  ]
  localizedNotesByLang.en = [
    { id: noteAId, title: 'English Note A', isTranslated: true },
    { id: noteBId, title: '未译手记' },
  ]
  localizedPagesByLang.en = {
    'page-about': null, // 未翻译页面
  }

  // 直接校验 getLocalizedNames('en') 只登记确认已翻译条目
  const namesEn = await blogData.getLocalizedNames('en')
  assert.deepEqual(plain(namesEn.titles), { [postAId]: 'English Post A', [noteAId]: 'English Note A' }, '[42] 译名表只登记 isTranslated=true 的文章/手记与有译文的页面')

  // 验证时间线 [42]：已译项不标 zh-CN，未译项必须标 zh-CN
  const enTimeline = await blogData.getTimeline('en')
  const byIdTimeline = Object.fromEntries(enTimeline.map((item) => [item.id, item]))
  assert.equal(byIdTimeline[postAId].title, 'English Post A')
  assert.equal(byIdTimeline[postAId].titleLang, undefined, '[42] 已译文章不标 zh-CN')
  assert.equal(byIdTimeline[postBId].title, '同名标题')
  assert.equal(byIdTimeline[postBId].titleLang, 'zh-CN', '[42] 未译文章保留 zh-CN 标注')
  assert.equal(byIdTimeline[noteAId].title, 'English Note A')
  assert.equal(byIdTimeline[noteAId].titleLang, undefined, '[42] 已译手记不标 zh-CN')
  assert.equal(byIdTimeline[noteBId].title, '未译手记')
  assert.equal(byIdTimeline[noteBId].titleLang, 'zh-CN', '[42] 未译手记保留 zh-CN 标注')

  // 验证最近动态 [41]：同中文标题的不同 ID（postA vs postB vs noteA）绝不串文，未译页保留 zh-CN
  activityPayload = {
    comment: [
      { id: postAId, type: 'posts', title: '同名标题', slug: 'same-title-a', author: 'Alice', text: 'on A', created: '2026-06-06T03:00:00.000Z' },
      { id: postBId, type: 'posts', title: '同名标题', slug: 'same-title-b', author: 'Bob', text: 'on B', created: '2026-06-06T02:00:00.000Z' },
      { id: 'page-about', type: 'pages', title: '关于', slug: 'about', author: 'Cara', text: 'on page', created: '2026-06-06T01:00:00.000Z' },
    ],
    like: [
      { id: 'like-1', refId: noteAId, type: 'notes', nid: 10, slug: 'note-translated', title: '同名标题', created: '2026-06-06T04:00:00.000Z' },
      { id: 'like-2', refId: postBId, type: 'posts', slug: 'same-title-b', title: '同名标题', created: '2026-06-06T03:30:00.000Z' },
    ],
    post: [
      { id: postAId, title: '同名标题', slug: 'same-title-a', created: '2026-06-05T00:00:00.000Z' },
      { id: postBId, title: '同名标题', slug: 'same-title-b', created: '2026-06-04T00:00:00.000Z' },
    ],
    note: [
      { id: noteAId, nid: 10, slug: 'note-translated', title: '同名标题', created: '2026-06-03T00:00:00.000Z' },
      { id: noteBId, nid: 11, slug: 'note-untranslated', title: '未译手记', created: '2026-06-02T00:00:00.000Z' },
    ],
    recent: [],
  }

  const enActivity = await blogData.getRecentActivity('en')
  const commentA = enActivity.find((x) => x.kind === 'comment' && x.author === 'Alice')
  const commentB = enActivity.find((x) => x.kind === 'comment' && x.author === 'Bob')
  const commentPage = enActivity.find((x) => x.kind === 'comment' && x.author === 'Cara')
  const likeNoteA = enActivity.find((x) => x.key === 'like-like-1')
  const likePostB = enActivity.find((x) => x.key === 'like-like-2')

  assert.equal(commentA.title, 'English Post A', '[41] 同题文章 A 精确命中自身译名')
  assert.equal(commentA.href, '/posts/tech/same-title-a')
  assert.equal(commentA.titleLang, undefined)

  assert.equal(commentB.title, '同名标题', '[41] 同题未译文章 B 绝不被文章 A 的译名串文')
  assert.equal(commentB.href, '/posts/tech/same-title-b')
  assert.equal(commentB.titleLang, 'zh-CN', '[42] 同题未译文章 B 保留 zh-CN')

  assert.equal(likeNoteA.title, 'English Note A', '[41] 点赞手记按 refId 精确命中手记译名')
  assert.equal(likeNoteA.href, '/notes/2026/6/3/note-translated')
  assert.equal(likePostB.title, '同名标题', '[41] 点赞未译文章 B 精确回退中文不串文')
  assert.equal(likePostB.href, '/posts/tech/same-title-b')
  assert.equal(likePostB.titleLang, 'zh-CN')

  assert.equal(commentPage.title, '关于')
  assert.equal(commentPage.titleLang, 'zh-CN', '[42] 未译页面评论保留 zh-CN')

  // --- 阻断项 4 ([41])：跨日手记评论/点赞在时间线未命中时绝不用互动日期拼 404 日期路径 ---
  activityPayload = {
    comment: [
      {
        id: '66ee00000000000000000088',
        type: 'notes',
        nid: 88,
        slug: 'cross-day-note',
        title: '跨日手记',
        noteCreated: '2026-05-01T00:00:00.000Z',
        author: 'CrossDayReader',
        text: 'commented in June',
        created: '2026-06-15T12:00:00.000Z',
      },
      {
        id: '66ee00000000000000000089',
        type: 'notes',
        nid: 89,
        slug: 'missing-created-note',
        title: '无创建日手记',
        author: 'LegacyReader',
        text: 'legacy payload without noteCreated',
        created: '2026-06-16T12:00:00.000Z',
      },
    ],
    like: [
      {
        id: 'like-missing-created',
        refId: '66ee00000000000000000090',
        type: 'notes',
        nid: 90,
        slug: 'like-no-note-created',
        title: '点赞缺创建日',
        created: '2026-06-17T08:00:00.000Z',
      },
    ],
    post: [],
    note: [],
    recent: [],
  }
  const crossDayActivity = await blogData.getRecentActivity('zh')
  const withNoteCreated = crossDayActivity.find((x) => x.author === 'CrossDayReader')
  const withoutNoteCreated = crossDayActivity.find((x) => x.author === 'LegacyReader')
  const likeWithoutNoteCreated = crossDayActivity.find((x) => x.key === 'like-like-missing-created')
  assert.equal(withNoteCreated.href, '/notes/2026/5/1/cross-day-note', '[41] 时间线未命中但带 noteCreated 时按手记真实创建日拼规范路径')
  assert.equal(withoutNoteCreated.href, '/notes/89', '[41] 评论缺 noteCreated 时回退 /notes/{nid}，绝不用评论日期拼 404')
  assert.equal(likeWithoutNoteCreated.href, '/notes/90', '[41] 点赞缺 noteCreated 时回退 /notes/{nid}，绝不用点赞日期拼 404')

  // --- 阻断项 1 ([42])：外文页面 TimelineList / PostDetail / NoteDetail / HeaderSearch DOM lang="zh-CN" 完整验证 ---
  // 1) getNavigationData('en') 输出未译页面 titleLang 与 subtitleLang
  const enNavData = await blogData.getNavigationData('en')
  assert.equal(enNavData.pageMeta[0].title, '关于')
  assert.equal(enNavData.pageMeta[0].titleLang, 'zh-CN', '[42] 外文未译独立页标题标 zh-CN')
  assert.equal(enNavData.pageMeta[0].subtitle, '关于我')
  assert.equal(enNavData.pageMeta[0].subtitleLang, 'zh-CN', '[42] 外文未译独立页副标题标 zh-CN')

  // 2) TimelineList 真实渲染：未译标题包 <span lang="zh-CN">，已译不标，LockedMark 不被包进 zh-CN
  const lockedUntranslatedNote = {
    id: '66e000000000000000000005',
    nid: 12,
    title: '未译加锁手记',
    created: '2026-06-01T00:00:00.000Z',
    locked: true,
  }
  timelineData = {
    ...timelineData,
    notes: [...timelineData.notes, lockedUntranslatedNote],
  }
  const enI18nMock = { ...i18nServer(ts), getLocale: async () => 'en' }
  const timelineListMod = loadModule('apps/web/components/timeline-list.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === './locale-provider') return { default: (props) => React.createElement('a', props) }
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id === '../lib/blog-data') return blogData
    if (id === '../lib/content-urls') return contentUrls
    if (id === '../lib/date') return { formatDate: (v) => String(v).slice(0, 10).replaceAll('-', '/') }
    if (id === '../lib/i18n/config') return i18nConfig
    if (id === '../lib/i18n/server') return enI18nMock
    if (id === './load-error') return { default: () => null }
    if (id === './locked-mark') return { default: ({ label }) => React.createElement('span', { className: 'locked-mark', 'aria-label': label }) }
    if (id === './reveal') return { default: ({ as: Tag = 'div', children, ...rest }) => React.createElement(Tag, rest, children) }
    return require(id)
  })
  const timelineHtml = renderToStaticMarkup(await timelineListMod.default({}))
  assert.ok(timelineHtml.includes('<span>English Post A</span>'), '[42] TimelineList 已译文章不标 zh-CN')
  assert.ok(timelineHtml.includes('<span lang="zh-CN">同名标题</span>'), '[42] TimelineList 未译文章标题标 lang="zh-CN"')
  assert.ok(
    timelineHtml.includes('<span class="locked-mark"') && timelineHtml.includes('</span><span lang="zh-CN">未译加锁手记</span>'),
    '[42] TimelineList 未译加锁手记仅包裹标题文本，不把 LockedMark 读屏词包进 zh-CN',
  )

  // 3) HeaderSearch 把未译独立页的 labelLang / noteLang 透传给 CommandSearch
  let capturedCommandLinks = []
  const headerSearchMod = loadModule('apps/web/components/header-search.tsx', (id) => {
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id === '../lib/blog-data') return blogData
    if (id === '../lib/i18n/server') return enI18nMock
    if (id === '../lib/notebook-data') return { isNotebookConfigured: async () => true }
    if (id === './command-search') {
      return {
        default: ({ links }) => {
          capturedCommandLinks = links
          return null
        },
      }
    }
    return require(id)
  })
  renderToStaticMarkup(await headerSearchMod.default())
  const aboutQuickLink = capturedCommandLinks.find((l) => l.href === '/about')
  assert.equal(aboutQuickLink?.labelLang, 'zh-CN', '[42] HeaderSearch 透传未译页面 labelLang')
  assert.equal(aboutQuickLink?.noteLang, 'zh-CN', '[42] HeaderSearch 透传未译页面 noteLang')

  // 4) NoteDetail 相邻手记渲染：LockedMark 在外，未译相邻手记标题标 lang="zh-CN"，已译不标
  const noteDetailMod = loadModule('apps/web/components/note-detail.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === 'lucide-react') {
      const Icon = () => null
      return { ArrowLeft: Icon, ArrowRight: Icon }
    }
    if (id === 'next/navigation') return { notFound() {}, permanentRedirect() {}, redirect() {}, unstable_rethrow() {} }
    if (id === '../lib/blog-data') {
      return {
        getNote: async () => ({
          locked: false,
          hasPassword: false,
          id: noteAId,
          nid: 10,
          slug: 'note-translated',
          title: '同名标题',
          text: 'body',
          allowComment: true,
          count: { read: 1, like: 0 },
          created: '2026-06-03T00:00:00.000Z',
          newer: { nid: 12, title: '未译加锁手记', titleLang: 'zh-CN', locked: true },
          older: { nid: 9, title: 'Translated Older Note', titleLang: undefined, locked: false },
        }),
        getNoteBySlugDate: async () => null,
      }
    }
    if (id === '../lib/config') return { getApiUrl: () => 'http://api.test' }
    if (id === '../lib/content-urls') return contentUrls
    if (id === '../lib/date') return { formatDate: (v) => String(v) }
    if (id === '../lib/i18n/config') return i18nConfig
    if (id === '../lib/i18n/server') return enI18nMock
    if (id === './article-ai') return { loadArticleAi: async () => ({ summary: null, languages: [], locale: 'en', translation: null, original: 'zh-CN' }), ArticleLanguages: () => null, ArticleAiNotes: () => null }
    if (id === './article-aside') return { default: () => null }
    if (id === './article-body') return { default: () => null }
    if (id === './article-stats') return { default: () => null }
    if (id === './back-link') return { default: () => null }
    if (id === './comments') return { default: () => null }
    if (id === './island-reading') return { default: () => null }
    if (id === './load-error') return { default: () => null }
    if (id === './locale-provider') return { default: (props) => React.createElement('a', props) }
    if (id === './locked-mark') return { default: ({ label }) => React.createElement('span', { className: 'locked-mark', 'aria-label': label }) }
    if (id === './note-extras') return { NoteBanner: () => null, NoteCover: () => null, NoteTimeline: () => null, NoteTopicCard: () => null }
    if (id === './note-unlock') return { default: () => null }
    if (id === './notifications') return { ArticleNotifications: () => null, ReadingCount: () => null, ReadCount: () => null }
    return require(id)
  })
  const noteDetailOuter = await noteDetailMod.default({ params: Promise.resolve({ nid: '10' }) })
  const noteDetailHtml = renderToStaticMarkup(await noteDetailOuter.type(noteDetailOuter.props))
  assert.ok(
    noteDetailHtml.includes('<span class="neighbor-title"><span class="locked-mark"') &&
      noteDetailHtml.includes('</span><span lang="zh-CN">未译加锁手记</span></span>'),
    '[42] NoteDetail 相邻未译加锁手记仅包裹标题文本为 zh-CN',
  )
  assert.ok(
    noteDetailHtml.includes('<span>Translated Older Note</span>'),
    '[42] NoteDetail 已译相邻手记不标 zh-CN',
  )

  // 验证 recent-activity.tsx 真实把 titleLang 渲染到 <b lang="zh-CN">
  const i18nMock = i18nServer(ts)
  const recentActivityComp = loadModule('apps/web/components/recent-activity.tsx', (id) => {
    if (id === 'lucide-react') {
      const Icon = () => null
      return { Feather: Icon, FileText: Icon, Heart: Icon, Lightbulb: Icon, MessageSquare: Icon }
    }
    if (id === './locale-provider') return { default: (props) => React.createElement('a', props) }
    if (id === './reveal') return { default: ({ as: Tag = 'div', children, ...rest }) => React.createElement(Tag, rest, children) }
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id === '../lib/blog-data') return blogData
    if (id === '../lib/date') return { formatDate: (v) => String(v) }
    if (id === '../lib/i18n/rich') return runTs('apps/web/lib/i18n/rich.tsx')
    if (id === '../lib/i18n/server') return i18nMock
    return require(id)
  })
  const activityHtml = renderToStaticMarkup(await recentActivityComp.RecentActivityItems({ items: [commentA, commentB] }))
  assert.ok(activityHtml.includes('<b lang="zh-CN">同名标题</b>'), '[42] 未译标题在 DOM 中输出 lang="zh-CN"')
  assert.ok(activityHtml.includes('<b>English Post A</b>'), '[42] 已译标题不加 lang="zh-CN"')

  // --- [65] 导航计数排除未发布和未到期内容 ---
  siteInfoPayload = { postCount: 99, noteCount: 88, totalWordCount: 12345, firstPublishDate: '2025-01-01T00:00:00.000Z' }
  const panels = await blogData.getNavigationPanels('zh')
  assert.equal(panels.postCount, 2, '[65] 导航文章数必须来自公开时间线（排除未发布）')
  assert.equal(panels.noteCount, 3, '[65] 导航手记数必须来自公开时间线（排除未到期/未发布）')
  assert.equal(panels.stats.writings, 5, '[65] 导航总篇数与公开时间线一致')

  // --- [61] 超 1000 条主评论分页加载更多 + Server Action + 页合并去重 ---
  commentTotalPages = 22
  commentCalls.length = 0
  const initialComments = await blogData.loadCommentsWithLimit('66f000000000000000000001')
  assert.equal(commentCalls.length, 20, '[61] 首屏默认加载前 20 页')
  assert.equal(initialComments.total, 1100)
  assert.equal(initialComments.hasMore, true, '[61] 超过 20 页时必须暴露 hasMore=true')
  assert.equal(initialComments.nextPage, 21, '[61] nextPage 指向第 21 页')

  const loadMoreAction = loadModule('apps/web/components/comment-load-more-action.ts', (id) => {
    if (id === '../lib/blog-data') return blogData
    return require(id)
  })
  assert.deepEqual(plain(await loadMoreAction.loadMoreCommentsAction('invalid-id', 21)), { ok: false }, '[61] 非法 refId 必须拒绝')
  assert.deepEqual(plain(await loadMoreAction.loadMoreCommentsAction('66f000000000000000000001', 0)), { ok: false }, '[61] 非法页码 0 必须拒绝')

  const page21 = await loadMoreAction.loadMoreCommentsAction('66f000000000000000000001', 21)
  assert.equal(page21.ok, true)
  assert.equal(page21.page, 21)
  assert.equal(page21.hasMore, true)
  assert.equal(page21.nextPage, 22)

  const page22 = await loadMoreAction.loadMoreCommentsAction('66f000000000000000000001', 22)
  assert.equal(page22.ok, true)
  assert.equal(page22.page, 22)
  assert.equal(page22.hasMore, false)
  assert.equal(page22.nextPage, null)

  // 验证 mergeCommentPages 去重与计数
  const commentMoreMod = loadModule('apps/web/components/comment-more.tsx', (id) => {
    if (id === '../lib/comment-anchor') return runTs('apps/web/lib/comment-anchor.ts')
    if (id === './comment-items') return { default: () => null }
    if (id === './comment-load-more-action') return loadMoreAction
    if (id === './locale-provider') return { useT: () => ({ comments: {} }) }
    return require(id)
  })
  const initialIds = new Set(initialComments.data.map((t) => t.id))
  const state0 = {
    extraThreads: [],
    loadedCount: initialComments.data.length,
    total: initialComments.total,
    nextPage: 21,
    hasMore: true,
  }
  const state1 = commentMoreMod.mergeCommentPages(state0, {
    ...page21,
    // 人为塞入一条与首屏重复的主楼验证去重
    data: [initialComments.data[0], ...page21.data],
  }, initialIds)
  assert.equal(state1.extraThreads.length, 2, '[61] 页边界重复主楼被自动去重')
  assert.equal(state1.loadedCount, state0.loadedCount + 2)
  assert.equal(state1.hasMore, true)
  assert.equal(state1.nextPage, 22)

  const state2 = commentMoreMod.mergeCommentPages(state1, page22, initialIds)
  assert.equal(state2.extraThreads.length, 4)
  assert.equal(state2.hasMore, false, '[61] 最后一页加载完毕后 hasMore=false')
  assert.equal(state2.nextPage, null)

  // --- 阻断项 3 ([61])：模拟 React Strict Mode 双挂载竞态（首轮 cleanup 后二轮挂载共享在途 Promise 连续拉到第 22 页） ---
  let resolvePage21
  const page21Deferred = new Promise((resolve) => {
    resolvePage21 = resolve
  })
  const strictModeFetchedPages = []
  let strictCursor = { nextPage: 21, hasMore: true }
  const loadedThreadIds = new Set(initialComments.data.map((t) => t.id))
  const strictLoader = commentMoreMod.createCommentPageLoader({
    fetchPage: async (page) => {
      strictModeFetchedPages.push(page)
      if (page === 21) return page21Deferred
      return await loadMoreAction.loadMoreCommentsAction('66f000000000000000000001', page)
    },
    onPageLoaded: (res) => {
      strictCursor = { nextPage: res.nextPage, hasMore: res.hasMore && res.nextPage !== null }
      for (const thread of res.data) loadedThreadIds.add(thread.id)
    },
  })

  let cancelled1 = false
  let cancelled2 = false
  const foundTargets = []

  // Effect #1 启动第 21 页请求
  const effect1Promise = commentMoreMod.seekCommentAnchor({
    getHash: () => '#comments-c-p22-2',
    hasElement: (id) => loadedThreadIds.has(id.replace(/^comment-/, '')),
    getCursor: () => strictCursor,
    loadPage: strictLoader,
    onFound: (id) => foundTargets.push(`effect1:${id}`),
    isCancelled: () => cancelled1,
  })
  // Strict Mode 立即执行 Effect #1 cleanup 并触发 Effect #2 重入（此时第 21 页仍在途！）
  cancelled1 = true
  const effect2Promise = commentMoreMod.seekCommentAnchor({
    getHash: () => '#comments-c-p22-2',
    hasElement: (id) => loadedThreadIds.has(id.replace(/^comment-/, '')),
    getCursor: () => strictCursor,
    loadPage: strictLoader,
    onFound: (id) => foundTargets.push(`effect2:${id}`),
    isCancelled: () => cancelled2,
  })

  // 释放挂起的第 21 页响应
  resolvePage21(page21)
  await Promise.all([effect1Promise, effect2Promise])

  assert.deepEqual(strictModeFetchedPages, [21, 22], '[61] Strict Mode 双挂载复用第 21 页在途请求（不重复发）并无缝续拉第 22 页')
  assert.deepEqual(foundTargets, ['effect2:comment-c-p22-2'], '[61] Effect #2 不被在途锁短路，最终命中第 22 页目标评论并定位')
}

// =========================================================================
// 3. [47] Markdown 标题 slugger 零重复 + TOC 仅定位当前可见正文标题
// =========================================================================
{
  const articleBodyMod = loadModule('apps/web/components/article-body.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === './code-frame') return { default: () => null, canHighlight: () => false, highlight: async () => '' }
    if (id === './plate-content') return { default: () => null }
    return require(id)
  })

  const s1 = articleBodyMod.createSlugger()
  assert.deepEqual(
    ['A', 'A', 'A-1'].map(s1),
    ['a', 'a-1', 'a-1-1'],
    '[47] A / A / A-1 绝不生成重复锚点',
  )

  const s2 = articleBodyMod.createSlugger()
  assert.deepEqual(
    ['A-1', 'A', 'A'].map(s2),
    ['a-1', 'a', 'a-2'],
    '[47] A-1 / A / A 跳过已被占用的 a-1',
  )

  const s3 = articleBodyMod.createSlugger()
  const many = ['节', '节', '节-1', '节', '节-1'].map(s3)
  assert.equal(new Set(many).size, many.length, '[47] 任意中文与后缀交错标题零重复')

  // 验证 article-toc.tsx findVisibleHeadingById 跳过隐藏旧页面中的同名标题，精准命中当前可见标题
  const hiddenHeading = {
    id: 'intro',
    tagName: 'H2',
    textContent: '旧页引言',
    checkVisibility: () => false,
    getBoundingClientRect: () => ({ width: 200, height: 30, top: 100 }),
  }
  const visibleHeading = {
    id: 'intro',
    tagName: 'H2',
    textContent: '当前页引言',
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ width: 240, height: 32, top: 180 }),
  }
  const fakeDocument = {
    querySelector: (sel) => (sel === 'main' ? { querySelectorAll: () => [hiddenHeading, visibleHeading] } : null),
    getElementById: () => hiddenHeading,
  }
  const tocMod = loadModule(
    'apps/web/components/article-toc.tsx',
    (id) => {
      if (id.endsWith('.css')) return {}
      if (id === './locale-provider') return { useT: () => ({ article: { toc: '目录' } }) }
      return require(id)
    },
    { document: fakeDocument },
  )
  const resolved = tocMod.findVisibleHeadingById('intro')
  assert.equal(resolved, visibleHeading, '[47] TOC 定位必须选中当前可见正文中的标题，不误命中隐藏旧页面')
}

console.log('PASS Batch 3 behavioral regressions (#34, #35, #38, #39, #41, #42, #47, #61, #65)')
