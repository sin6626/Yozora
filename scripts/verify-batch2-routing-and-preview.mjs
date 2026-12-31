// Batch 2 跨端真实行为回归测试（不连线上库、不依赖静态字符串匹配）：
// 覆盖 01-12、33、40、43、44、45、66、67、68、70 在 Web/Admin/Proxy/Preview/Feed/Sitemap 中的真实运行行为。
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { runTs } from './lib/i18n-source.mjs'

const plain = (value) => JSON.parse(JSON.stringify(value))

const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
const contentUrls = runTs('apps/web/lib/content-urls.ts')
const commentAnchor = runTs('apps/web/lib/comment-anchor.ts')
const safeUrlMod = runTs('apps/web/lib/safe-url.ts')
const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': safeUrlMod })
const previewProtocol = runTs('apps/web/lib/preview-protocol.ts', {
  './safe-url': safeUrlMod,
  './note-extras': noteExtras,
})
const adminUrlSlug = runTs('apps/admin/src/utils/url-slug.ts')
const adminPreviewPayload = runTs('apps/admin/src/components/special-button/preview-payload.ts')
const realtimeMod = runTs('apps/web/lib/realtime.ts')

// ---------------------------------------------------------------------------
// 1. [#01, #04, #09, #68] 手记规范地址、UTC 跨日、加密保护、前后台规则一致
// ---------------------------------------------------------------------------
{
  // UTC 跨日：东八区 2026-05-02 01:00 = UTC 2026-05-01 17:00
  const crossDayCreated = '2026-05-02T01:00:00+08:00'
  assert.equal(
    contentUrls.noteHref({ nid: 14, slug: 'midnight-note', created: crossDayCreated }),
    '/notes/2026/5/1/midnight-note',
    'Web 手记路径应按 UTC 日期构造',
  )
  assert.equal(
    adminUrlSlug.buildNotePublicPath({ nid: 14, slug: 'Midnight Note!', created: crossDayCreated }),
    '/notes/2026/5/1/midnight-note',
    'Admin 手记路径应按同一 UTC 与 slug 规范化规则构造',
  )

  // 无 slug 回退 /notes/{nid}
  assert.equal(contentUrls.noteHref({ nid: 14, slug: '', created: crossDayCreated }), '/notes/14')
  assert.equal(adminUrlSlug.buildNotePublicPath({ nid: 14, slug: '', created: crossDayCreated }), '/notes/14')

  // 加密手记绝不泄露 slug
  assert.equal(
    contentUrls.noteHref({ nid: 14, slug: 'secret-slug', created: crossDayCreated, locked: true }),
    '/notes/14',
  )
  assert.equal(
    adminUrlSlug.buildNotePublicPath({ nid: 14, slug: 'secret-slug', created: crossDayCreated, locked: true }),
    '/notes/14',
  )

  // 纯中文 / 纯符号 slug 规范化为空（Web/Admin 均回退 /notes/{nid}，保护存量旧数据不跳 400）
  assert.equal(adminUrlSlug.normalizeNoteSlug('我的日记'), undefined)
  assert.equal(adminUrlSlug.normalizeNoteSlug('!!!'), undefined)
  assert.equal(adminUrlSlug.normalizeNoteSlug('  Café & Note 2026  '), 'cafe-note-2026')
  assert.equal(contentUrls.normalizeNoteSlug('我的日记'), undefined)
  assert.equal(contentUrls.normalizeNoteSlug('  Café & Note 2026  '), 'cafe-note-2026')
  assert.equal(
    contentUrls.noteHref({ nid: 14, slug: '存量中文旧路径', created: crossDayCreated }),
    '/notes/14',
    'Web 面对存量纯中文手记 slug 必须安全回退 /notes/{nid}',
  )
  assert.equal(
    contentUrls.parseNoteDateParams({ year: '2026', month: '5', day: '1', slug: encodeURIComponent('中文') }),
    null,
    '日期路由中的纯中文 slug 必须返回 null 触发 404',
  )

  // Admin 已有 nid 但缺 created 时绝不拿今天日期拼 404 链接；仅新建无 nid 时允许今天预览
  assert.equal(
    adminUrlSlug.buildNotePublicPath({ nid: 14, slug: 'old-note', created: undefined }),
    '/notes/14',
  )
  assert.match(
    adminUrlSlug.buildNotePublicPath({ nid: undefined, slug: 'draft-note', created: undefined }),
    /^\/notes\/\d{4}\/\d{1,2}\/\d{1,2}\/draft-note$/,
  )

  // 实时播报 NOTE_CREATE：存量纯中文 slug 回退 /notes/{nid}
  const chineseSlugActions = realtimeMod.realtimeActions(
    {
      type: 'NOTE_CREATE',
      data: { id: '507f1f77bcf86cd799439013', nid: 20, slug: '纯中文', created: '2026-05-02T00:00:00Z', title: '中文' },
    },
    { path: '/', article: null },
  )
  assert.equal(chineseSlugActions[0].href, '/notes/20')

  // 非法日历日期拒绝（#04）
  assert.equal(
    contentUrls.parseNoteDateParams({ year: '2026', month: '2', day: '31', slug: 'a' }),
    null,
  )
  assert.equal(
    contentUrls.parseNoteDateParams({ year: '2025', month: '2', day: '29', slug: 'a' }),
    null,
  )
  const leap = contentUrls.parseNoteDateParams({ year: '2024', month: '2', day: '29', slug: 'leap' })
  assert.equal(leap?.rawPath, '/notes/2024/2/29/leap')

  // 实时播报 NOTE_CREATE：有 slug 走规范地址，加密或无 slug 走 /notes/{nid}
  const pubActions = realtimeMod.realtimeActions(
    {
      type: 'NOTE_CREATE',
      data: { id: '507f1f77bcf86cd799439011', nid: 18, slug: 'aurora', created: '2026-05-02T00:00:00Z', title: '极光' },
    },
    { path: '/', article: null },
  )
  assert.equal(pubActions[0].href, '/notes/2026/5/2/aurora')
  const lockedActions = realtimeMod.realtimeActions(
    {
      type: 'NOTE_CREATE',
      data: { id: '507f1f77bcf86cd799439012', nid: 19, slug: 'hidden', password: '*', created: '2026-05-02T00:00:00Z', title: '秘密' },
    },
    { path: '/', article: null },
  )
  assert.equal(lockedActions[0].href, '/notes/19')
}

// ---------------------------------------------------------------------------
// 2. [#08, #43] Proxy 精确段放行（/apiary、/posts/dev/v1.json）与切回中文（?lang=zh）
// ---------------------------------------------------------------------------
{
  const makeNextResponse = () => {
    const createRes = (kind, url = null, status = 200) => {
      const cookiesMap = new Map()
      return {
        kind,
        url: url ? String(url) : null,
        status,
        headers: new Headers(),
        cookies: {
          set(name, value, opts) {
            cookiesMap.set(name, { value, opts })
          },
          get(name) {
            return cookiesMap.get(name)
          },
        },
      }
    }
    return {
      next: () => createRes('next'),
      redirect: (url, status) => createRes('redirect', url, status),
      rewrite: (url) => createRes('rewrite', url, 200),
    }
  }

  const fakeNextServer = { NextResponse: makeNextResponse() }
  const proxyMod = runTs('apps/web/proxy.ts', {
    'next/server': fakeNextServer,
    './lib/i18n/config': i18nConfig,
  })

  // Mock global fetch so enabledLocales() sees ['zh', 'en', 'ja']
  const prevFetch = globalThis.fetch
  process.env.MIX_SPACE_API_URL = 'http://127.0.0.1:2333/api/v2'
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ enabled: true, languages: ['en', 'ja'] }),
  })

  const makeReq = (pathWithQuery, { cookieLocale, acceptLanguage } = {}) => {
    const url = new URL(`https://sin6626.me${pathWithQuery}`)
    const headers = new Headers()
    if (acceptLanguage) headers.set('accept-language', acceptLanguage)
    return {
      url: url.href,
      nextUrl: url,
      headers,
      cookies: {
        get: (name) => (name === 'NEXT_LOCALE' && cookieLocale ? { value: cookieLocale } : undefined),
      },
    }
  }

  try {
    // 静态判定与系统段判定
    assert.equal(proxyMod.isSystemBypassPath('/api'), true)
    assert.equal(proxyMod.isSystemBypassPath('/api/og'), true)
    assert.equal(proxyMod.isSystemBypassPath('/_next/static/chunk.js'), true)
    assert.equal(proxyMod.isSystemBypassPath('/apiary'), false, '/apiary 绝不能被 /api 误放行')
    assert.equal(proxyMod.isStaticAssetPath('/posts/dev/v1.json'), false, '带扩展名博文路径不能跳过语言改写')
    assert.equal(proxyMod.isStaticAssetPath('/en/posts/dev/v1.json'), false)
    assert.equal(proxyMod.isStaticAssetPath('/robots.txt'), true)
    assert.equal(proxyMod.isStaticAssetPath('/sitemap.xml'), true)
    assert.equal(proxyMod.isStaticAssetPath('/feed.xml'), true)
    assert.equal(proxyMod.isStaticAssetPath('/notebook/feed.xml'), true)
    assert.equal(proxyMod.isStaticAssetPath('/assets/logo.png'), true)
    assert.equal(proxyMod.isStaticAssetPath('/sample-media/live-clip.mp4'), true)

    // 阻断项 2：/notebook/feed.xml 与 /sample-media/* 经 proxy() 必须直接放行（next）
    const notebookFeedRes = await proxyMod.proxy(makeReq('/notebook/feed.xml', { cookieLocale: 'en' }))
    assert.equal(notebookFeedRes.kind, 'next')
    const sampleMediaRes = await proxyMod.proxy(makeReq('/sample-media/live-clip.mp4', { cookieLocale: 'en' }))
    assert.equal(sampleMediaRes.kind, 'next')

    // /apiary 经过 proxy 正常改写成 /zh/apiary
    const apiaryRes = await proxyMod.proxy(makeReq('/apiary'))
    assert.equal(apiaryRes.kind, 'rewrite')
    assert.equal(new URL(apiaryRes.url).pathname, '/zh/apiary')

    // /posts/dev/v1.json 经过 proxy 正常改写成 /zh/posts/dev/v1.json（或在英文偏好下跳 /en/posts/dev/v1.json）
    const jsonPostZh = await proxyMod.proxy(makeReq('/posts/dev/v1.json'))
    assert.equal(jsonPostZh.kind, 'rewrite')
    assert.equal(new URL(jsonPostZh.url).pathname, '/zh/posts/dev/v1.json')

    const jsonPostEn = await proxyMod.proxy(makeReq('/posts/dev/v1.json', { cookieLocale: 'en' }))
    assert.equal(jsonPostEn.kind, 'redirect')
    assert.equal(new URL(jsonPostEn.url).pathname, '/en/posts/dev/v1.json')

    // [#43] 带着 NEXT_LOCALE=en 或 Accept-Language: en 点「中文」(?lang=zh) 必须写 NEXT_LOCALE=zh 且落回中文干净地址
    const backToZh = await proxyMod.proxy(
      makeReq('/posts/dev/hello?lang=zh&page=2', { cookieLocale: 'en', acceptLanguage: 'en-US,en;q=0.9' }),
    )
    assert.equal(backToZh.kind, 'redirect')
    assert.equal(backToZh.status, 307)
    assert.equal(new URL(backToZh.url).pathname, '/posts/dev/hello')
    assert.equal(new URL(backToZh.url).search, '?page=2')
    assert.equal(backToZh.cookies.get('NEXT_LOCALE')?.value, 'zh')

    // 从 /en/... 带 ?lang=zh 同样剥离 /en 前缀并写 NEXT_LOCALE=zh
    const fromEnPrefix = await proxyMod.proxy(
      makeReq('/en/notes/2026/5/1/star?lang=zh', { cookieLocale: 'en' }),
    )
    assert.equal(fromEnPrefix.kind, 'redirect')
    assert.equal(new URL(fromEnPrefix.url).pathname, '/notes/2026/5/1/star')
    assert.equal(fromEnPrefix.cookies.get('NEXT_LOCALE')?.value, 'zh')

    // 随后的无前缀中文访问带着 NEXT_LOCALE=zh 不再被 Accept-Language: en 踢回 /en
    const stayZh = await proxyMod.proxy(
      makeReq('/posts/dev/hello', { cookieLocale: 'zh', acceptLanguage: 'en-US,en;q=0.9' }),
    )
    assert.equal(stayZh.kind, 'rewrite')
    assert.equal(new URL(stayZh.url).pathname, '/zh/posts/dev/hello')
  } finally {
    globalThis.fetch = prevFetch
  }
}

// ---------------------------------------------------------------------------
// 3. [#01, #05, #40, #70] Sitemap modified 与规范路径、Feed 稳定 GUID、详情页永久跳转与元信息
// ---------------------------------------------------------------------------
{
  const sitemapMod = runTs('apps/web/app/sitemap.ts', {
    '@/lib/blog-data': {
      getSiteUrl: async () => 'https://sin6626.me',
      getNavigationData: async () => ({ categories: [], pageMeta: [{ slug: 'about', title: '关于', subtitle: null }] }),
      getCategories: async () => [{ slug: 'dev', name: '开发' }],
      getTimeline: async () => [
        {
          kind: 'post',
          id: 'p1',
          title: 'Post 1',
          slug: 'hello-world',
          created: '2026-01-01T00:00:00.000Z',
          modified: '2026-04-15T08:00:00.000Z',
          category: { slug: 'dev', name: '开发' },
        },
        {
          kind: 'note',
          id: 'n1',
          nid: 14,
          slug: 'night-rain',
          title: '夜雨',
          created: '2026-05-01T10:00:00.000Z',
          modified: '2026-05-03T12:00:00.000Z',
          locked: false,
        },
        {
          kind: 'note',
          id: 'n2',
          nid: 15,
          slug: 'secret',
          title: '加锁日记',
          created: '2026-05-02T10:00:00.000Z',
          modified: null,
          locked: true,
        },
      ],
    },
    '@/lib/content-urls': contentUrls,
    '@/lib/i18n/config': i18nConfig,
    '@/lib/i18n/data': { getSiteLocales: async () => ['zh', 'en'] },
    '@/lib/notebook-data': { isNotebookConfigured: async () => true },
    '@/lib/yuujinchou-data': { getPublicYuujinchouRoster: async () => ({ status: 'empty', roster: [] }) },
  })
  const entries = await sitemapMod.default()
  const postEntry = entries.find((e) => e.url === 'https://sin6626.me/posts/dev/hello-world')
  assert.ok(postEntry, 'sitemap 应包含规范文章路径')
  assert.equal(postEntry.lastModified, '2026-04-15T08:00:00.000Z', 'sitemap lastModified 应优先使用 modified')

  const noteEntry = entries.find((e) => e.url === 'https://sin6626.me/notes/2026/5/1/night-rain')
  assert.ok(noteEntry, 'sitemap 公开带 slug 手记应输出规范日期+slug 路径')
  assert.equal(noteEntry.lastModified, '2026-05-03T12:00:00.000Z')

  assert.equal(
    entries.some((e) => e.url.includes('/notes/15') || e.url.includes('secret')),
    false,
    'sitemap 不应包含加密手记',
  )

  // Feed RSS: <link> 走规范路径，<guid> 保持 /notes/{nid} 不重推旧条目
  const feedRoute = runTs('apps/web/app/feed.xml/route.ts', {
    '@/lib/ai-dialogue': { getAiDialogueParticipants: async () => ({}) },
    '@/lib/blog-data': {
      getSiteSettings: async () => ({
        siteUrl: 'https://sin6626.me',
        name: 'Yozora',
        description: 'desc',
      }),
      getFeedItems: async () => [
        {
          title: '夜雨',
          path: ['notes', '2026', '5', '1', 'night-rain'],
          guidPath: ['notes', '14'],
          created: '2026-05-01T10:00:00.000Z',
          category: '手记',
          description: 'desc',
          text: 'hello',
        },
      ],
    },
    '@/lib/feed': {
      cdata: (s) => `<![CDATA[${s}]]>`,
      escapeXml: (s) => s,
      feedItemToHtml: async (item) => `<p>${item.text}</p>`,
    },
  })
  const feedRes = await feedRoute.GET()
  const xml = await feedRes.text()
  assert.ok(xml.includes('<link>https://sin6626.me/notes/2026/5/1/night-rain</link>'))
  assert.ok(xml.includes('<guid isPermaLink="true">https://sin6626.me/notes/14</guid>'))
}

// ---------------------------------------------------------------------------
// 4. [#05, #70, #01, #02] 详情页与列表页规范永久跳转 & Canonical Metadata
// ---------------------------------------------------------------------------
{
  class RedirectSignal extends Error {
    constructor(target, permanent = true) {
      super(`${permanent ? 'PERMANENT_REDIRECT' : 'TEMP_REDIRECT'}:${target}`)
      this.target = target
      this.permanent = permanent
    }
  }
  class NotFoundSignal extends Error {
    constructor() {
      super('NOT_FOUND')
    }
  }
  const navMock = {
    permanentRedirect: (target) => {
      throw new RedirectSignal(target, true)
    },
    redirect: (target) => {
      throw new RedirectSignal(target, false)
    },
    notFound: () => {
      throw new NotFoundSignal()
    },
    unstable_rethrow: (err) => {
      if (err instanceof RedirectSignal || err instanceof NotFoundSignal) throw err
    },
  }

  // PostMetadata & PostDetail: 改名/换分类后的旧地址写入规范 canonical/og:url 且 308 跳转
  const pageMetaMod = runTs('apps/web/lib/page-metadata.ts', {
    'server-only': {},
    'next/navigation': navMock,
    './blog-data': {
      siteName: 'Yozora',
      siteDescription: 'desc',
      getSiteSettings: async () => ({ name: 'Yozora' }),
      getArticleTranslation: async () => null,
      getPost: async () => ({
        id: 'p1',
        slug: 'new-slug',
        title: '标题',
        summary: '摘要',
        text: '正文',
        category: { name: '新分类', slug: 'new-cat' },
      }),
      getPublicNote: async () => ({
        id: 'n1',
        nid: 14,
        slug: 'star-note',
        title: '手记',
        text: '内容',
        created: '2026-05-01T10:00:00.000Z',
        locked: false,
      }),
      getPublicNoteBySlugDate: async () => ({
        id: 'n1',
        nid: 14,
        slug: 'star-note',
        title: '手记',
        text: '内容',
        created: '2026-05-01T10:00:00.000Z',
        locked: false,
      }),
      getPage: async () => ({
        id: 'pg1',
        slug: 'about-sin',
        title: '关于我',
        subtitle: '副标题',
      }),
      getCategories: async () => [{ id: 'c1', name: '新分类', slug: 'new-cat' }],
      resolveCategoryBySlug: async () => ({ id: 'c1', name: '新分类', slug: 'new-cat' }),
      getSiteDescription: async () => ({ text: 'desc', original: false }),
    },
    './content-urls': contentUrls,
    './i18n/config': i18nConfig,
    './excerpt': { excerpt: (t) => t },
    './og': { ogSize: { width: 1200, height: 630 } },
    './i18n/server': {
      getLocale: async () => 'en',
      getT: async () => ({ posts: { categoryDescription: (n) => n }, nav: { moreLinks: { yuujinchou: { label: 'y', note: 'n' } } } }),
    },
    './yuujinchou-data': {},
  })

  const postMeta = await pageMetaMod.postMetadata(Promise.resolve({ category: 'old-cat', slug: 'old-slug' }))
  assert.equal(postMeta.openGraph.url, '/en/posts/new-cat/new-slug', '旧文章路径的 og:url 必须指向规范地址')
  assert.equal(postMeta.alternates.canonical, '/en/posts/new-cat/new-slug')

  const pageMeta = await pageMetaMod.pageMetadata(Promise.resolve({ slug: 'old-about' }))
  assert.equal(pageMeta.openGraph.url, '/en/about-sin')

  const catMeta = await pageMetaMod.categoryMetadata(Promise.resolve({ slug: 'old-cat' }))
  assert.equal(catMeta.openGraph.url, '/en/categories/new-cat')

  const noteMeta = await pageMetaMod.noteMetadata(Promise.resolve({ nid: '14' }))
  assert.equal(noteMeta.openGraph.url, '/en/notes/2026/5/1/star-note')

  // 无效日期 noteDateMetadata 返回空对象
  const badDateMeta = await pageMetaMod.noteDateMetadata(
    Promise.resolve({ year: '2026', month: '2', day: '31', slug: 'x' }),
  )
  assert.deepEqual(plain(badDateMeta), {})

  // NoteDetail & NoteDateDetail 真实行为：公开有 slug 跳转，加密不跳不泄，非法日期 404
  const stub = () => null
  let currentNoteResponse = null
  const noteDetailMod = runTs('apps/web/components/note-detail.tsx', {
    react: { Suspense: stub, createElement: () => null },
    'react/jsx-runtime': { jsx: () => null, jsxs: () => null, Fragment: stub },
    'lucide-react': { ArrowLeft: stub, ArrowRight: stub },
    './locale-provider': { default: stub },
    './locked-mark': { default: stub },
    'next/navigation': navMock,
    '../lib/blog-data': {
      getNote: async () => currentNoteResponse,
      getNoteBySlugDate: async () => currentNoteResponse,
    },
    '../lib/content-urls': contentUrls,
    '../lib/date': { formatDate: () => '2026/05/01' },
    '../lib/i18n/config': i18nConfig,
    '../lib/config': { getApiUrl: () => 'http://127.0.0.1:2333/api/v2' },
    './article-body': { default: stub },
    './article-aside': { default: stub },
    './article-ai': { ArticleAiNotes: stub, ArticleLanguages: stub, loadArticleAi: async () => ({ languages: [], locale: 'en', translation: null }) },
    './article-stats': { default: stub },
    './comments': { default: stub },
    './notifications': { ArticleNotifications: stub, ReadCount: stub, ReadingCount: stub },
    './island-reading': { default: stub },
    './note-unlock': { default: stub },
    '../lib/i18n/server': {
      getLocale: async () => 'en',
      getT: async () => ({ notes: { title: 'Notes', noBody: '', neighbors: '' }, list: { crumb: '', mood: (x) => x, weather: (x) => x, newer: '', older: '', loadingComments: '' }, entry: { locked: '' } }),
    },
    './post-detail.css': {},
    './load-error': { default: stub },
    './note-extras': { NoteBanner: stub, NoteCover: stub, NoteTimeline: stub, NoteTopicCard: stub },
    './back-link': { default: stub },
  })

  // /notes/14 公开有 slug → 308 跳转到 /en/notes/2026/5/1/star-note
  currentNoteResponse = {
    locked: false,
    hasPassword: false,
    id: 'n1',
    nid: 14,
    slug: 'star-note',
    created: '2026-05-01T10:00:00.000Z',
    title: '星',
    text: '正文',
    allowComment: true,
    count: { read: 0, like: 0 },
  }
  await assert.rejects(
    () => noteDetailMod.default({ params: Promise.resolve({ nid: '14' }) }),
    (err) => err instanceof RedirectSignal && err.target === '/en/notes/2026/5/1/star-note',
  )

  // /notes/14 加锁手记 → 不重定向、不泄露 slug，直接渲染锁屏视图
  currentNoteResponse = { locked: true }
  const lockedRender = await noteDetailMod.default({ params: Promise.resolve({ nid: '14' }) })
  assert.notEqual(lockedRender, undefined)

  // /notes/2026/2/31/star-note 非法日期 → notFound
  await assert.rejects(
    () => noteDetailMod.NoteDateDetail({ params: Promise.resolve({ year: '2026', month: '2', day: '31', slug: 'star-note' }) }),
    (err) => err instanceof NotFoundSignal,
  )

  // /notes/2026/5/1/old-slug 改日改名后 → 308 跳转到新日期新 slug
  currentNoteResponse = {
    locked: false,
    hasPassword: false,
    id: 'n1',
    nid: 14,
    slug: 'new-star',
    created: '2026-05-06T10:00:00.000Z',
    title: '星',
    text: '正文',
    allowComment: true,
    count: { read: 0, like: 0 },
  }
  await assert.rejects(
    () => noteDetailMod.NoteDateDetail({ params: Promise.resolve({ year: '2026', month: '5', day: '1', slug: 'old-slug' }) }),
    (err) => err instanceof RedirectSignal && err.permanent === true && err.target === '/en/notes/2026/5/6/new-star',
  )

  // 阻断项 5：/notes/2026/5/1/中文 → notFound；已解锁的密码手记绝不发 308，仅临时 307 跳转 /notes/{nid}
  await assert.rejects(
    () => noteDetailMod.NoteDateDetail({ params: Promise.resolve({ year: '2026', month: '5', day: '1', slug: encodeURIComponent('中文') }) }),
    (err) => err instanceof NotFoundSignal,
  )
  currentNoteResponse = {
    locked: false,
    hasPassword: true,
    id: 'n2',
    nid: 19,
    slug: undefined,
    created: '2026-05-01T10:00:00.000Z',
    title: '已解锁密码手记',
    text: '正文',
    allowComment: true,
    count: { read: 0, like: 0 },
  }
  await assert.rejects(
    () => noteDetailMod.NoteDateDetail({ params: Promise.resolve({ year: '2026', month: '5', day: '1', slug: 'was-public' }) }),
    (err) => err instanceof RedirectSignal && err.permanent === false && err.target === '/en/notes/19',
    '已解锁密码手记不得发永久 308，避免日后取消密码时形成浏览器永久重定向死循环',
  )
}

// ---------------------------------------------------------------------------
// 5. [#66, #12, #67, #44, #45, #07] 桌面预览安全协议、评论锚点、Admin 工具与 >50 页排序
// ---------------------------------------------------------------------------
{
  // /preview 允许来源白名单与脱敏协议
  const prodOrigins = previewProtocol.resolveAllowedPreviewOrigins(
    { NODE_ENV: 'production', ADMIN_URL: 'https://admin.sin6626.me/panel' },
    'https://sin6626.me',
  )
  assert.deepEqual(plain(prodOrigins), ['https://admin.sin6626.me', 'https://sin6626.me'])
  assert.equal(previewProtocol.isAllowedPreviewOrigin('https://admin.sin6626.me', prodOrigins), true)
  assert.equal(previewProtocol.isAllowedPreviewOrigin('https://evil.example.com', prodOrigins), false)
  assert.equal(previewProtocol.isAllowedPreviewOrigin('javascript:alert(1)', prodOrigins), false)
  assert.equal(previewProtocol.isAllowedPreviewOrigin('https://admin.sin6626.me/extra', prodOrigins), false)

  // key 校验与仅保留渲染字段
  assert.equal(
    previewProtocol.parsePreviewMessage(
      JSON.stringify({ type: 'preview', key: 'wrong', data: { title: 'Hi', text: 'Body' } }),
      'secret-key',
    ),
    null,
  )
  const parsedMsg = previewProtocol.parsePreviewMessage(
    JSON.stringify({
      type: 'preview',
      key: 'secret-key',
      data: {
        id: 'preview-1',
        title: '草稿标题',
        subtitle: '副标题',
        text: '正文内容',
        password: 'leak-password',
        location: '秘密地址',
        meta: { cover: 'https://cdn.sin6626.me/c.png', banner: { type: 'info', message: '提示' } },
      },
    }),
    'secret-key',
  )
  assert.equal(parsedMsg.title, '草稿标题')
  assert.equal(parsedMsg.cover, 'https://cdn.sin6626.me/c.png')
  assert.equal('password' in parsedMsg, false)
  assert.equal('location' in parsedMsg, false)

  // Admin 预览发包脱敏
  const safePayload = adminPreviewPayload.sanitizePreviewPayload(
    {
      id: 'n1',
      title: 'T',
      password: 'do-not-send',
      coordinates: { latitude: 31, longitude: 121 },
      location: 'Shanghai',
      meta: { cover: 'https://cdn.sin6626.me/a.png', secretToken: 'abc' },
    },
    'rendered md',
  )
  assert.equal('password' in safePayload, false)
  assert.equal('coordinates' in safePayload, false)
  assert.equal('location' in safePayload, false)
  assert.deepEqual(plain(safePayload.meta), { cover: 'https://cdn.sin6626.me/a.png' })

  // [#12] 评论锚点单复数兼容
  assert.equal(commentAnchor.parseCommentAnchorId('#comment-65f123abc'), 'comment-65f123abc')
  assert.equal(commentAnchor.parseCommentAnchorId('#comments-65f123abc'), 'comment-65f123abc')
  assert.equal(commentAnchor.parseCommentAnchorId('#comments'), null)
  assert.equal(commentAnchor.parseCommentAnchorId('#other-123'), null)

  // [#67] TopArticles 外链拼接不重复编码
  assert.equal(
    adminUrlSlug.buildExternalUrl('https://sin6626.me/', adminUrlSlug.buildPostPublicPath('技术笔记', 'v1.json')),
    `https://sin6626.me/posts/${encodeURIComponent('技术笔记')}/v1.json`,
  )

  // [#44, #45] Admin 与 Web 独立页排序完全一致，且 >50 页全量拉取不截断
  const pages125 = Array.from({ length: 125 }, (_, i) => ({
    id: `pg-${String(i + 1).padStart(3, '0')}`,
    order: 125 - i,
    modified: '2026-05-01T00:00:00.000Z',
  }))
  const fetched = await adminUrlSlug.fetchAllPages(async (page, size) => ({
    data: pages125.slice((page - 1) * size, page * size),
    pagination: { totalPage: Math.ceil(pages125.length / size) },
  }))
  assert.equal(fetched.length, 125, '应分页拉完超过 50 条的全部独立页')

  // 把最后一项拖到最顶部后重排，Web 按 comparePagesOrder 排序与 Admin 顺序完全一致
  const dragged = [fetched[124], ...fetched.slice(0, 124)]
  const seq = adminUrlSlug.buildPageReorderSeq(dragged)
  assert.equal(new Set(seq.map((s) => s.order)).size, 125, '全局重排后所有 order 唯一不冲突')
  const orderMap = new Map(seq.map((s) => [s.id, s.order]))
  const webSorted = [...fetched]
    .map((p) => ({ ...p, order: orderMap.get(p.id) }))
    .sort(contentUrls.comparePagesOrder)
  assert.deepEqual(
    webSorted.map((p) => p.id),
    dragged.map((p) => p.id),
    'Admin 拖拽后顺序与 Web 导航排序必须完全一致',
  )

  // [#07, #09] Admin 保留字与 slugify 预览校验与 Core 严格对齐
  for (const slug of ['notes', 'posts', 'preview', 'zh', 'en', 'ja', 'api', '_next']) {
    assert.equal(adminUrlSlug.isReservedPageSlug(slug), true, slug)
  }
  for (const slug of ['me', 'about', 'now', 'uses', 'apiary']) {
    assert.equal(adminUrlSlug.isReservedPageSlug(slug), false, slug)
  }
  assert.deepEqual(plain(adminUrlSlug.validatePostSlug('Hello World')), {
    normalized: 'Hello-World',
    hint: '保存后将规范为：Hello-World',
  })
  const postCn = adminUrlSlug.validatePostSlug('中文')
  assert.equal(postCn.normalized, undefined)
  assert.ok(postCn.error, '纯中文博文 slug 必须给出错误阻断')

  const pageEmojiReserved = adminUrlSlug.validatePageSlug('notes ❤️')
  assert.equal(pageEmojiReserved.normalized, 'notes')
  assert.ok(pageEmojiReserved.error?.includes('保留字'), '"notes ❤️" 标准化为 notes 后必须命中保留字拦截')

  const pageCn = adminUrlSlug.validatePageSlug('中文')
  assert.equal(pageCn.normalized, undefined)
  assert.ok(pageCn.error && !pageCn.error.includes('保留字'), '纯中文独立页 slug 应报无效路径而非保留字')

  // 阻断项 3 & 4：Admin comment-reference 思考评论外链、历史手记真实 created 与加锁脱敏 hasPassword
  const commentRefMod = runTs('apps/admin/src/views/comments/components/comment-reference.ts', {
    '~/utils/url-slug': adminUrlSlug,
  })
  const thinkingWithText = commentRefMod.getCommentReferenceInfo(
    {
      id: 'cmt-1',
      refType: 'recentlies',
      ref: { id: '507f1f77bcf86cd799439051', content: '第一行\n第二行思考内容' },
    },
    'https://sin6626.me',
  )
  assert.equal(thinkingWithText.title, '第一行 第二行思考内容')
  assert.equal(thinkingWithText.link, 'https://sin6626.me/thinking/507f1f77bcf86cd799439051#comment-cmt-1')

  const thinkingEmpty = commentRefMod.getCommentReferenceInfo(
    {
      id: 'cmt-2',
      refType: 'recentlies',
      ref: { _id: '507f1f77bcf86cd799439052', content: '   ' },
    },
    'https://sin6626.me',
  )
  assert.equal(thinkingEmpty.title, '思考')
  assert.equal(thinkingEmpty.link, 'https://sin6626.me/thinking/507f1f77bcf86cd799439052#comment-cmt-2')

  const historicalNoteComment = commentRefMod.getCommentReferenceInfo(
    {
      id: 'cmt-3',
      refType: 'notes',
      ref: { nid: 14, slug: 'spring-rain', title: '春雨', created: '2025-03-10T00:00:00.000Z', hasPassword: false },
    },
    'https://sin6626.me',
  )
  assert.equal(historicalNoteComment.link, 'https://sin6626.me/notes/2025/3/10/spring-rain#comment-cmt-3')

  const missingCreatedNoteComment = commentRefMod.getCommentReferenceInfo(
    {
      id: 'cmt-4',
      refType: 'notes',
      ref: { nid: 14, slug: 'spring-rain', title: '春雨', hasPassword: false },
    },
    'https://sin6626.me',
  )
  assert.equal(missingCreatedNoteComment.link, 'https://sin6626.me/notes/14#comment-cmt-4')

  const lockedNoteComment = commentRefMod.getCommentReferenceInfo(
    {
      id: 'cmt-5',
      refType: 'notes',
      ref: { nid: 15, slug: 'secret-slug', title: '加锁日记', created: '2025-03-10T00:00:00.000Z', hasPassword: true },
    },
    'https://sin6626.me',
  )
  assert.equal(lockedNoteComment.link, 'https://sin6626.me/notes/15#comment-cmt-5')
}

// ---------------------------------------------------------------------------
// 6. 阻断项 1 跨端实测：Core PageService.reorder / AiSlugBackfillService 批量载荷 → Web Webhook POST()
// ---------------------------------------------------------------------------
{
  const webhookEvents = runTs('apps/web/lib/webhook-events.ts')
  const revalidatedTags = []
  const webhookRoute = runTs('apps/web/app/api/webhooks/mix-space/route.ts', {
    'next/cache': {
      revalidateTag: (tag, opts) => revalidatedTags.push({ tag, opts }),
    },
    'next/navigation': { unstable_rethrow: () => {} },
    '../../../../lib/notebook-data': { invalidateNotebookConfigAndCache: () => {} },
    '../../../../lib/yuujinchou-data': { invalidateYuujinchouConfigAndCache: () => {} },
    '../../../../lib/i18n/config': { invalidateProxyLocalesCache: () => {} },
    '../../../../lib/webhook-events': webhookEvents,
  })
  const prevSecret = process.env.MIX_SPACE_WEBHOOK_SECRET
  const secret = 'batch2-webhook-test-secret'
  process.env.MIX_SPACE_WEBHOOK_SECRET = secret
  const sendWebhook = async (event, payloadObj) => {
    const body = JSON.stringify(payloadObj)
    const sig = createHmac('sha256', secret).update(body).digest('hex')
    const req = new Request('http://localhost/api/webhooks/mix-space', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-event': event,
        'x-webhook-signature256': sig,
      },
      body,
    })
    return webhookRoute.POST(req)
  }
  try {
    const id1 = '507f1f77bcf86cd799439061'
    const id2 = '507f1f77bcf86cd799439062'

    // PageService.reorder 批量事件 → 200 并失效 blog:pages 及对应文档 blog:ai:<id>
    const beforeReorder = revalidatedTags.length
    const reorderRes = await sendWebhook('PAGE_UPDATE', { reordered: true, ids: [id1, id2] })
    assert.equal(reorderRes.status, 200)
    assert.deepEqual(plain(await reorderRes.json()), { event: 'PAGE_UPDATE', revalidated: true })
    assert.deepEqual(
      revalidatedTags.slice(beforeReorder).map((item) => item.tag),
      ['blog:pages', `blog:ai:${id1}`, `blog:ai:${id2}`],
    )

    // AiSlugBackfillService 批量事件 → 200 并失效 blog:notes 及对应文档 blog:ai:<id>
    const beforeBackfill = revalidatedTags.length
    const backfillRes = await sendWebhook('NOTE_UPDATE', { backfilled: 2, ids: [id1, id2] })
    assert.equal(backfillRes.status, 200)
    assert.deepEqual(plain(await backfillRes.json()), { event: 'NOTE_UPDATE', revalidated: true })
    assert.deepEqual(
      revalidatedTags.slice(beforeBackfill).map((item) => item.tag),
      ['blog:notes', `blog:ai:${id1}`, `blog:ai:${id2}`],
    )

    // 非法批量载荷（空 ids、非法 hex、非批量事件传 ids）一律 400 且不清缓存
    const countBefore = revalidatedTags.length
    assert.equal((await sendWebhook('PAGE_UPDATE', { reordered: true, ids: [] })).status, 400)
    assert.equal((await sendWebhook('NOTE_UPDATE', { backfilled: 1, ids: ['not-a-hex-id'] })).status, 400)
    assert.equal((await sendWebhook('POST_UPDATE', { ids: [id1] })).status, 400)
    assert.equal(revalidatedTags.length, countBefore)
  } finally {
    if (prevSecret === undefined) delete process.env.MIX_SPACE_WEBHOOK_SECRET
    else process.env.MIX_SPACE_WEBHOOK_SECRET = prevSecret
  }
}

console.log('PASS batch2 routing, canonical URLs, UTC dates, proxy matcher/lang-switch, preview protocol, comments anchor & page ordering')
