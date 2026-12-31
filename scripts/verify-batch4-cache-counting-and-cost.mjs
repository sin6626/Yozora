// Batch 4 Web 真实行为回归测试（绝不连真实生产库/对象，绝不使用 src.includes 静态文本匹配）：
// - [48] 博文/手记/独立页更新与删除（含批量）Webhook 同步失效 blog:ai:${id}
// - [49] 短暂超时/5xx 不再把 null/空语言列表写进 1 小时 use cache，上游恢复后立即可见；404 正常缓存
// - [50] proxy.ts 语言开关通过 Webhook 立即失效刷新，且上游短暂故障时与 getSiteLocales 保持一致降级
// - [51] 小本子与友人帐跨副本共享缓存代际令牌（副本 A 调 revalidateTag 后副本 B 立刻丢弃旧 globalThis 快照）
// - [54][55][56] 文章点赞共享并发锁与 5xx 可重试、首页喜欢本站 5xx 不锁当天、思考赞踩权威票数同步
// - [62][63] 冷缓存搜索/筛选仅对当页命中发 getSummary（0 次 availableLanguages），评论多楼续载并发受限
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

import { runTs } from './lib/i18n-source.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')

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
    Request,
    Response,
    Headers,
    AbortSignal,
    AbortController,
    performance,
    process,
    console,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  })
  return mod.exports
}

// 用 AST 把每个带 "use cache" 指令体的 async 函数包进真实模拟的 Next.js 缓存存储：
// 仅成功返回落缓存，抛错绝不写入缓存；可通过 cacheStore.clear() 模拟 revalidateTag 失效。
function loadModuleWithSimulatedNextCache(relPath, customRequire, cacheStore, extraGlobals = {}) {
  const src = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
  const sf = ts.createSourceFile(relPath, src, ts.ScriptTarget.ES2022, true)
  const edits = []
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body && node.body.statements.length > 0) {
      const first = node.body.statements[0]
      if (
        ts.isExpressionStatement(first) &&
        ts.isStringLiteral(first.expression) &&
        first.expression.text === 'use cache'
      ) {
        const fnName = node.name.text
        const bodyStart = node.body.getStart(sf) + 1
        const bodyEnd = node.body.getEnd() - 1
        edits.push({
          start: bodyStart,
          end: bodyEnd,
          replacement: `\n  return __runSimulatedNextCache(${JSON.stringify(fnName)}, Array.from(arguments), async () => {\n${src.slice(bodyStart, bodyEnd)}\n  });\n`,
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  edits.sort((a, b) => b.start - a.start)
  let transformed = src
  for (const e of edits) {
    transformed = transformed.slice(0, e.start) + e.replacement + transformed.slice(e.end)
  }
  const code = ts.transpileModule(transformed, {
    fileName: relPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: customRequire,
    __runSimulatedNextCache: async (name, args, fn) => {
      const key = `${name}:${JSON.stringify(args)}`
      if (cacheStore.has(key)) return cacheStore.get(key)
      const value = await fn()
      cacheStore.set(key, value)
      return value
    },
    Buffer,
    URL,
    URLSearchParams,
    Request,
    Response,
    Headers,
    AbortSignal,
    AbortController,
    performance,
    process,
    console,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  })
  return mod.exports
}

const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
const contentUrls = runTs('apps/web/lib/content-urls.ts')
const safeUrlMod = runTs('apps/web/lib/safe-url.ts')
const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': safeUrlMod })
const webhookEvents = runTs('apps/web/lib/webhook-events.ts')

// =========================================================================
// 1. [48] & [50] Webhook 触发 blog:ai:${id} 失效 + 联动 proxy.ts 语言开关缓存
// =========================================================================
{
  i18nConfig.resetProxyLocalesCacheForTest()
  const revalidatedTags = []
  const webhookRoute = loadModule('apps/web/app/api/webhooks/mix-space/route.ts', (id) => {
    if (id === 'next/cache') return { revalidateTag: (tag, opts) => revalidatedTags.push({ tag, opts }) }
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id.endsWith('/lib/webhook-events')) return webhookEvents
    if (id.endsWith('/lib/i18n/config')) return i18nConfig
    if (id.endsWith('/lib/notebook-data')) return { invalidateNotebookConfigAndCache() {} }
    if (id.endsWith('/lib/yuujinchou-data')) return { invalidateYuujinchouConfigAndCache() {} }
    return require(id)
  })
  const proxyMod = loadModule('apps/web/proxy.ts', (id) => {
    if (id === 'next/server') return require('next/server')
    if (id === './lib/i18n/config') return i18nConfig
    return require(id)
  })

  const prevSecret = process.env.MIX_SPACE_WEBHOOK_SECRET
  const secret = 'batch4-webhook-secret'
  process.env.MIX_SPACE_WEBHOOK_SECRET = secret
  const postWebhook = async (event, bodyObj) => {
    const body = JSON.stringify(bodyObj)
    const sig = createHmac('sha256', secret).update(body).digest('hex')
    return webhookRoute.POST(
      new Request('http://localhost/api/webhooks/mix-space', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-event': event,
          'x-webhook-signature256': sig,
        },
        body,
      }),
    )
  }

  try {
    const docId1 = '66aa00000000000000000001'
    const docId2 = '66aa00000000000000000002'

    // [48] 单篇 POST_UPDATE & 批量 NOTE_UPDATE 必须精确失效 blog:ai:${id}
    const beforePost = revalidatedTags.length
    assert.equal((await postWebhook('POST_UPDATE', { id: docId1 })).status, 200)
    assert.deepEqual(
      revalidatedTags.slice(beforePost).map((x) => x.tag),
      ['blog:posts', 'blog:categories', `blog:ai:${docId1}`],
      '[48] POST_UPDATE 必须同步失效对应文档的 blog:ai:<id>',
    )

    const beforeBatch = revalidatedTags.length
    assert.equal((await postWebhook('NOTE_UPDATE', { ids: [docId1, docId2] })).status, 200)
    assert.deepEqual(
      revalidatedTags.slice(beforeBatch).map((x) => x.tag),
      ['blog:notes', `blog:ai:${docId1}`, `blog:ai:${docId2}`],
      '[48] 批量 NOTE_UPDATE 必须失效每篇文档的 blog:ai:<id>',
    )

    // [50] proxy.ts 语言列表 60s 内存缓存收到 OPTION_UPDATE Webhook 后立即失效重拉，上游短暂故障时保留最近可用值
    let coreLocalesResp = { status: 200, body: { enabled: true, languages: ['en'] } }
    let fetchCount = 0
    const mockLoad = async () => {
      fetchCount += 1
      if (coreLocalesResp.status >= 500) {
        return new Response('down', { status: coreLocalesResp.status })
      }
      return new Response(JSON.stringify(coreLocalesResp.body), { status: coreLocalesResp.status })
    }

    const t0 = 1_000_000
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, t0)), ['zh', 'en'])
    assert.equal(fetchCount, 1)
    // 30 秒内命中缓存不重查
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, t0 + 30_000)), ['zh', 'en'])
    assert.equal(fetchCount, 1)

    // 后台新开日语并通过 OPTION_UPDATE Webhook 通知
    coreLocalesResp = { status: 200, body: { enabled: true, languages: ['en', 'ja'] } }
    assert.equal((await postWebhook('OPTION_UPDATE', { id: docId1, key: 'aiOptions' })).status, 200)

    // 即使仍在原 60s 窗口内（t0 + 31s），proxy 也必须立即重新读取 Core 拿到 ['zh', 'en', 'ja']
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, t0 + 31_000)), ['zh', 'en', 'ja'], '[50] Webhook 后 proxy 立即刷新新语言列表')
    assert.equal(fetchCount, 2)

    // Core 短暂 503 时，proxy 与 getSiteLocales 均保留上次可用 ['zh', 'en', 'ja']，不错误回退成仅中文
    coreLocalesResp = { status: 503, body: null }
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, t0 + 100_000)), ['zh', 'en', 'ja'], '[50] Core 短暂 503 时 proxy 保留最近可用语言列表')

    // [50] proxy.ts readLocales 优先内网 + 携带内部密钥，内网失败自动兜底公网
    const prevInternal = process.env.MIX_SPACE_INTERNAL_API_URL
    const prevPublic = process.env.MIX_SPACE_API_URL
    const prevKey = process.env.YOZORA_INTERNAL_KEY
    process.env.MIX_SPACE_INTERNAL_API_URL = 'http://127.0.0.1:2333/api/v2'
    process.env.MIX_SPACE_API_URL = 'https://public.example.test/api/v2'
    process.env.YOZORA_INTERNAL_KEY = 'secret-internal-key'
    try {
      const seenCalls = []
      const internalFirstRes = await proxyMod.readLocales(null, async (url, init) => {
        seenCalls.push({ url, key: init?.headers?.['x-yozora-internal-key'] })
        if (String(url).startsWith('http://127.0.0.1:2333')) {
          return new Response('internal down', { status: 503 })
        }
        return new Response(JSON.stringify({ enabled: true, languages: ['en'] }), { status: 200 })
      })
      assert.equal(internalFirstRes.ok, true)
      assert.deepEqual(plain(internalFirstRes.locales), ['zh', 'en'])
      assert.deepEqual(seenCalls, [
        { url: 'http://127.0.0.1:2333/api/v2/ai/i18n', key: 'secret-internal-key' },
        { url: 'https://public.example.test/api/v2/ai/i18n', key: undefined },
      ], '[50] proxy.ts readLocales 必须内网优先带内部密钥、失败自动兜底公网')
    } finally {
      if (prevInternal === undefined) delete process.env.MIX_SPACE_INTERNAL_API_URL
      else process.env.MIX_SPACE_INTERNAL_API_URL = prevInternal
      if (prevPublic === undefined) delete process.env.MIX_SPACE_API_URL
      else process.env.MIX_SPACE_API_URL = prevPublic
      if (prevKey === undefined) delete process.env.YOZORA_INTERNAL_KEY
      else process.env.YOZORA_INTERNAL_KEY = prevKey
    }

    // [50] i18n/data.ts 使用真实模拟 Next "use cache"（可清库模拟 revalidateTag("i18n")），全程单调时钟 performance.now()
    i18nConfig.resetProxyLocalesCacheForTest()
    const i18nCacheStore = new Map()
    const i18nCacheTags = []
    let i18nDataStatus = 200
    let i18nDataLanguages = ['en']
    let i18nBundleStatus = 200
    let i18nLangFetches = 0
    const i18nDataMod = loadModuleWithSimulatedNextCache(
      'apps/web/lib/i18n/data.ts',
      (id) => {
        if (id === 'server-only') return {}
        if (id === 'next/cache') return { cacheLife() {}, cacheTag: (...t) => i18nCacheTags.push(...t) }
        if (id === './config') return i18nConfig
        if (id === '../api') {
          return {
            coreFetch: async (path) => {
              if (path === '/ai/i18n') {
                i18nLangFetches += 1
                return i18nDataStatus === 200
                  ? new Response(JSON.stringify({ enabled: true, languages: i18nDataLanguages }), { status: 200 })
                  : new Response('boom', { status: 503 })
              }
              return i18nBundleStatus === 200
                ? new Response(JSON.stringify({ messages: { 'nav.posts': 'Posts' }, site: {}, projects: {} }), { status: 200 })
                : new Response('bundle 503', { status: 503 })
            },
          }
        }
        return require(id)
      },
      i18nCacheStore,
    )

    // (a) 场景 1：i18n 标签刷出新值不被旧 60s 窗口覆盖，且每次必经 loadLanguages() 绑定 cacheTag("i18n")
    coreLocalesResp = { status: 200, body: { enabled: true, languages: ['en'] } }
    const tProxyOld = performance.now()
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, tProxyOld)), ['zh', 'en'])
    // 略等 2ms，保证 loadLanguages() 的单调起点 fetchedAt 严格晚于 tProxyOld
    await new Promise((r) => setTimeout(r, 2))
    // 模拟跨实例 revalidateTag("i18n") 后，Core 已更新为 ['en', 'ja']，但本机 proxy 的 60s 窗口仍未过期
    i18nDataLanguages = ['en', 'ja']
    i18nCacheStore.clear()
    i18nCacheTags.length = 0
    assert.deepEqual(
      plain(await i18nDataMod.getSiteLocales()),
      ['zh', 'en', 'ja'],
      '[50] i18n 标签刷出新值绝不被本机旧 60s 窗口覆盖',
    )
    assert.ok(i18nCacheTags.includes('i18n'), '[50] getSiteLocales 必须经过 loadLanguages 绑定 cacheTag("i18n")')
    const fetchesAfterWarm = i18nLangFetches
    // 预热真实模拟缓存后，再次读取必须命中模拟缓存，不重复请求 Core
    assert.deepEqual(plain(await i18nDataMod.getSiteLocales()), ['zh', 'en', 'ja'])
    assert.equal(i18nLangFetches, fetchesAfterWarm, '[50] 命中已预热的真实模拟 Next 缓存时不重复请求 Core')

    // (b) 场景 2：无 Webhook 时，60s 后 proxy 窗口刷新出新启停结果 ['en', 'fr']（1h Next cache 未清仍为旧值），getSiteLocales 立即同步且不重拉 Core
    coreLocalesResp = { status: 200, body: { enabled: true, languages: ['en', 'fr'] } }
    const tProxyNew = performance.now() + 70_000
    assert.deepEqual(plain(await proxyMod.enabledLocales(mockLoad, tProxyNew)), ['zh', 'en', 'fr'])
    assert.deepEqual(
      plain(await i18nDataMod.getSiteLocales()),
      ['zh', 'en', 'fr'],
      '[50] 无 Webhook 下 proxy 刷新出新启停语言后，getSiteLocales 立即同步新快照',
    )
    assert.equal(i18nLangFetches, fetchesAfterWarm, '[50] 命中 1h 模拟缓存后通过 fetchedAt 比较采用更新的共享快照，零额外 Core 请求')

    // (c) 场景 3：Core 503 时保留最近可用语言列表与最近可用词典
    i18nCacheStore.clear()
    i18nDataStatus = 503
    assert.deepEqual(
      plain(await i18nDataMod.getSiteLocales()),
      ['zh', 'en', 'fr'],
      '[50] Core 短暂 503 时 getSiteLocales 保留最近可用语言列表',
    )
    const firstBundle = await i18nDataMod.getI18nBundle('en')
    assert.equal(firstBundle.messages['nav.posts'], 'Posts')
    i18nCacheStore.clear()
    i18nBundleStatus = 503
    const fallbackBundle = await i18nDataMod.getI18nBundle('en')
    assert.equal(fallbackBundle.messages['nav.posts'], 'Posts', '[50] getI18nBundle 遇到 503 时必须保留最近可用词典')

    // (d) 场景 4：慢旧请求晚到不回写覆盖新结果（过代丢弃并自动重读 + 陈旧起点拒写）
    i18nConfig.resetProxyLocalesCacheForTest()
    let slowReqCalls = 0
    let releaseSlowLocales
    const slowLocalesStarted = new Promise((resolve) => {
      releaseSlowLocales = resolve
    })
    let finishSlowLocales
    const slowFetchGate = new Promise((resolve) => {
      finishSlowLocales = resolve
    })
    const raceLoad = async () => {
      slowReqCalls += 1
      if (slowReqCalls === 1) {
        releaseSlowLocales()
        await slowFetchGate
        return new Response(JSON.stringify({ enabled: true, languages: ['en'] }), { status: 200 })
      }
      return new Response(JSON.stringify({ enabled: true, languages: ['en', 'de'] }), { status: 200 })
    }
    const slowReqPromise = proxyMod.enabledLocales(raceLoad, 5000)
    // 同代并发合流：第二个并发调用复用同一个 inFlight Promise，不额外发请求
    const joinedReqPromise = proxyMod.enabledLocales(raceLoad, 5000)
    await slowLocalesStarted
    assert.equal(slowReqCalls, 1, '[50] 同代并发请求必须合流')
    // 请求在途期间收到 Webhook 失效（generation 递增）
    assert.equal((await postWebhook('OPTION_UPDATE', { id: docId1, key: 'aiOptions' })).status, 200)
    // 放行慢旧响应 ['en']：proxy 必须丢弃该过代响应不回写缓存，并自动重读新代拿到 ['zh', 'en', 'de']
    finishSlowLocales()
    const [raceRes1, raceRes2] = await Promise.all([slowReqPromise, joinedReqPromise])
    assert.deepEqual(plain(raceRes1), ['zh', 'en', 'de'], '[50] 过代慢旧响应绝不回写覆盖，自动重读拿到最新列表')
    assert.deepEqual(plain(raceRes2), ['zh', 'en', 'de'])
    assert.equal(slowReqCalls, 2)
    // 显式测试更早起点 startedAt < store.fetchedAt 绝不允许回写倒退
    const curState = i18nConfig.getProxyLocalesState()
    const rejected = i18nConfig.setProxyLocalesCache(['zh'], true, curState.fetchedAt - 10, curState.generation)
    assert.equal(rejected, false, '[50] 早于已落地 fetchedAt 的慢旧结果必须被拒绝回写')
    assert.deepEqual(plain(i18nConfig.getProxyLocalesState().locales), ['zh', 'en', 'de'])
  } finally {
    if (prevSecret === undefined) delete process.env.MIX_SPACE_WEBHOOK_SECRET
    else process.env.MIX_SPACE_WEBHOOK_SECRET = prevSecret
  }
}

// =========================================================================
// 2. [49] & [62] & [63] 消除 AI 1 小时负缓存 + 冷缓存列表/筛选 AI 成本 + 评论并发限流
// =========================================================================
{
  const summaryCalls = []
  const langCalls = []
  let failSummaryOnce = true
  let failLangOnce = true
  let currentInFlightThreads = 0
  let maxInFlightThreads = 0

  // 模拟 30 篇文章，搜索与标签仅命中其中 2 篇
  const posts30 = Array.from({ length: 30 }, (_, i) => ({
    id: `66bb0000000000000000${String(i + 1).padStart(4, '0')}`,
    title: `文章 ${i + 1}`,
    slug: `post-${i + 1}`,
    summary: `手写摘要 ${i + 1}`,
    text: `正文 ${i + 1}`,
    created: new Date(Date.UTC(2026, 4, 1) + i * 60_000).toISOString(),
    categoryId: 'cat-1',
    category: { id: 'cat-1', name: '技术', slug: 'tech' },
    tags: i < 2 ? ['target'] : ['other'],
    count: { read: 1, like: 0 },
  }))

  // 带真实模拟 Next "use cache" 行为：仅成功返回结果落缓存，抛错绝不写入缓存！
  const simulatedNextCache = new Map()

  let failNamesOnce = false
  let failTopicsOnce = false
  let failSummaryForAll = false
  let failFlakyAlways = false
  let stuckCommentMode = false
  let stuckCommentCalls = 0
  const makeBlogApi = (lang = 'zh') => ({
    ai: {
      getSummary: async ({ articleId, lang: sumLang }) => {
        summaryCalls.push({ articleId, lang: sumLang })
        if (failSummaryForAll) throw new Error('503 summary down')
        if (articleId === 'article-flaky' && (failSummaryOnce || failFlakyAlways)) {
          failSummaryOnce = false
          throw new DOMException('timeout', 'TimeoutError')
        }
        if (articleId === 'article-404') throw { status: 404 }
        return { summary: `AI摘要:${articleId}` }
      },
      getAvailableLanguages: async (articleId) => {
        langCalls.push(articleId)
        if (articleId === 'article-flaky' && (failLangOnce || failFlakyAlways)) {
          failLangOnce = false
          throw new Error('503 upstream')
        }
        if (articleId === 'article-404') throw { status: 404 }
        return { data: ['en', 'ja'] }
      },
      getTranslation: async () => {
        if (failNamesOnce) {
          failNamesOnce = false
          throw new Error('503 localized names down')
        }
        return { title: 'About', subtitle: 'Intro' }
      },
    },
    proxy: {
      aggregate: {
        site_info: {
          get: async () => ({ postCount: 30, noteCount: 0, totalWordCount: 1000, firstPublishDate: '2026-01-01' }),
        },
      },
    },
    aggregate: {
      getTimeline: async () => ({
        data: { posts: posts30.slice(0, 2), notes: [] },
      }),
    },
    topic: {
      getAll: async () => {
        if (failTopicsOnce) {
          failTopicsOnce = false
          throw new Error('503 topics down')
        }
        return { data: [{ id: 'topic-1', name: '随想', slug: 'random' }] }
      },
    },
    page: {
      getList: async () => ({
        data: [{ id: 'page-1', title: '关于', subtitle: '简介' }],
        pagination: { total: 1, totalPage: 1, currentPage: 1, size: 50 },
      }),
    },
    note: {
      getList: async () => ({ data: [], pagination: { total: 0, totalPage: 1, currentPage: 1, size: 10 } }),
      getNoteByTopicId: async () => ({ data: [], pagination: { total: 1, totalPage: 1, currentPage: 1, size: 1 } }),
    },
    murmur: {
      getList: async () => ({ data: [], pagination: { total: 0, totalPage: 1, currentPage: 1, size: 6 } }),
    },
    activity: {
      getRecentActivities: async () => ({ posts: [], notes: [], comments: [], likes: [], recent: [] }),
    },
    post: {
      getList: async (page = 1, size = 50) => {
        const start = (page - 1) * size
        const slice = posts30.slice(start, start + size).map((post, idx) =>
          lang === 'en'
            ? { ...post, title: `Article ${start + idx + 1}`, isTranslated: true }
            : post,
        )
        return {
          data: slice,
          pagination: { total: posts30.length, totalPage: 1, currentPage: page, size, hasPrevPage: false, hasNextPage: false },
        }
      },
    },
    category: {
      getTagByName: async () => ({
        tag: 'target',
        data: posts30.slice(0, 2).map(({ id }) => ({ id })),
      }),
      getAllCategories: async () => ({ data: [{ id: 'cat-1', name: lang === 'en' ? 'Tech' : '技术', slug: 'tech', type: 0, count: 30, created: '2026-01-01' }] }),
    },
    search: {
      search: async () => ({
        data: posts30.slice(0, 2),
        pagination: { total: 2, totalPage: 1, currentPage: 1, size: 10, hasPrevPage: false, hasNextPage: false },
      }),
    },
    comment: {
      getByRefId: async () => ({
        data: stuckCommentMode
          ? [
              {
                id: 'root-stuck',
                author: 'S',
                text: 'stuck root',
                created: '2026-05-01T00:00:00.000Z',
                replies: [],
                replyWindow: { hiddenCount: 5, nextCursor: 'same-cursor' },
              },
            ]
          : Array.from({ length: 18 }, (_, i) => ({
              id: `root-${i + 1}`,
              author: `A${i + 1}`,
              text: `root ${i + 1}`,
              created: '2026-05-01T00:00:00.000Z',
              replies: [],
              replyWindow: { hiddenCount: 1, nextCursor: `cur-${i + 1}` },
            })),
        readers: {},
        pagination: { total: 18, totalPage: 1, currentPage: 1, size: 50 },
      }),
      getThreadReplies: async (threadId) => {
        if (stuckCommentMode) {
          stuckCommentCalls += 1
          return {
            replies: [{ id: `rep-${stuckCommentCalls}`, author: 'R', text: 'loop', created: '2026-05-01T01:00:00.000Z' }],
            nextCursor: 'same-cursor',
            done: false,
            readers: {},
          }
        }
        currentInFlightThreads += 1
        maxInFlightThreads = Math.max(maxInFlightThreads, currentInFlightThreads)
        await new Promise((r) => setTimeout(r, 15))
        currentInFlightThreads -= 1
        return {
          replies: [{ id: `rep-${threadId}`, author: 'R', text: 'mid', created: '2026-05-01T01:00:00.000Z' }],
          done: true,
          readers: {},
        }
      },
    },
  })

  const blogData = loadModuleWithSimulatedNextCache('apps/web/lib/blog-data.ts', (id) => {
    if (id === 'server-only') return {}
    if (id === './content-urls') return contentUrls
    if (id === './excerpt') return { excerpt: (v) => v ?? '', readingMinutes: () => 1 }
    if (id === './social') return { socialLinks: () => [], socialCards: () => [] }
    if (id === './theme-config') return { parseSiteContent: () => ({}), siteTranslation: () => undefined }
    if (id === './note-extras') return noteExtras
    if (id === './thinking') return { parseQuote: () => null }
    if (id === './i18n/config') return i18nConfig
    if (id === './i18n/data') return { getI18nBundle: async () => ({ site: {}, projects: {} }) }
    if (id === './safe-url') return safeUrlMod
    if (id === './api') return { getApiClient: (lang) => makeBlogApi(lang), getLiveApiClient: async (lang) => makeBlogApi(lang) }
    if (id === 'react') return { cache: (fn) => fn }
    if (id === 'next/headers') return { cookies: async () => ({ get: () => undefined }) }
    if (id === 'next/cache') return { cacheLife() {}, cacheTag() {} }
    return require(id)
  }, simulatedNextCache)

  // [49] 短暂超时降级返回空，且绝不写入 simulatedNextCache；上游恢复后立刻成功并落缓存；404 合法缓存
  const firstFlaky = await blogData.getArticleAi('article-flaky', 'zh')
  assert.deepEqual(plain(firstFlaky), { summary: null, languages: [] }, '[49] 首次超时时外层优雅降级')
  assert.equal(simulatedNextCache.size, 0, '[49] 临时超时抛错绝不落 Next 缓存')
  const secondFlaky = await blogData.getArticleAi('article-flaky', 'zh')
  assert.deepEqual(plain(secondFlaky), { summary: 'AI摘要:article-flaky', languages: ['en', 'ja'] }, '[49] 上游恢复后立即拿到真实摘要与语言列表')
  assert.ok(simulatedNextCache.size >= 2, '[49] 成功结果写入 Next 缓存')
  failFlakyAlways = true
  const thirdFlakyFromCache = await blogData.getArticleAi('article-flaky', 'zh')
  assert.deepEqual(plain(thirdFlakyFromCache), { summary: 'AI摘要:article-flaky', languages: ['en', 'ja'] }, '[49] 命中已落盘的模拟 Next 缓存')
  failFlakyAlways = false

  // 404 正常返回空并落缓存，二次请求不重打 Core
  const callsBefore404 = summaryCalls.length
  assert.deepEqual(plain(await blogData.getArticleAi('article-404', 'zh')), { summary: null, languages: [] })
  assert.equal(summaryCalls.length, callsBefore404 + 1)
  assert.deepEqual(plain(await blogData.getArticleAi('article-404', 'zh')), { summary: null, languages: [] })
  assert.equal(summaryCalls.length, callsBefore404 + 1, '[49] 明确 404 命中缓存不反复回源')

  // [49] "use cache" 内部（getTimeline / getNavigationPanels / getHomeFeed / getFeedItems）遇到 503 必须抛错不落缓存，恢复后拿回完整数据
  failNamesOnce = true
  await assert.rejects(() => blogData.getTimeline('en'), /503 localized names down/, '[49] getTimeline(en) 内部绝不吞掉译名 503')
  const timelineEn = await blogData.getTimeline('en')
  assert.deepEqual(plain(timelineEn.map((x) => x.title)), ['Article 2', 'Article 1'], '[49] 上游恢复后 getTimeline(en) 立即拿到真实译名')

  failTopicsOnce = true
  await assert.rejects(() => blogData.getNavigationPanels('zh'), /503 topics down/, '[49] getNavigationPanels 内部绝不吞掉 getTopics 503')
  const navPanels = await blogData.getNavigationPanels('zh')
  assert.equal(navPanels.topics.length, 1, '[49] 上游恢复后 getNavigationPanels 立即拿到完整话题面板')

  failSummaryForAll = true
  await assert.rejects(() => blogData.getFeedItems(), /503 summary down/, '[49] getFeedItems 内部绝不吞掉 AI 摘要 503')
  failSummaryForAll = false
  const feedItems = await blogData.getFeedItems()
  assert.ok(feedItems.length > 0 && feedItems.every((item) => item.description?.startsWith('AI摘要:')), '[49] 恢复后 getFeedItems 正常返回完整摘要')
  simulatedNextCache.clear()

  // [63] 冷缓存搜索与标签筛选：30 篇文章仅命中 2 篇 → 只对这 2 篇发 getSummary，绝不向全站 30 篇发请求，且 0 次 availableLanguages
  summaryCalls.length = 0
  langCalls.length = 0
  const tagRes = await blogData.getMatchedPosts({ tag: 'target' }, 1, 'zh')
  assert.equal(tagRes.data.length, 2)
  assert.deepEqual(summaryCalls.map((c) => c.articleId), [posts30[0].id, posts30[1].id], '[63] 标签筛选仅对当前页 2 篇发 getSummary，不为全站 30 篇发 AI 请求')
  assert.equal(langCalls.length, 0, '[63] 列表/标签筛选绝不请求 availableLanguages')

  simulatedNextCache.clear()
  summaryCalls.length = 0
  langCalls.length = 0
  const searchRes = await blogData.getMatchedPosts({ keyword: '文章' }, 1, 'zh')
  assert.equal(searchRes.data.length, 2)
  assert.deepEqual(summaryCalls.map((c) => c.articleId), [posts30[0].id, posts30[1].id], '[63] 搜索结果仅对当前页命中发 getSummary')
  assert.equal(langCalls.length, 0, '[63] 搜索列表绝不请求 availableLanguages')

  // [62] 18 条带折叠回复的主楼并发补齐，同时在途并发受限于 6
  const commentsRes = await blogData.getComments('66bb00000000000000000001')
  assert.equal(commentsRes.data.length, 18)
  assert.ok(maxInFlightThreads >= 2 && maxInFlightThreads <= 6, `[62] 多楼回复补齐并发必须受控于 <=6，实际峰值=${maxInFlightThreads}`)

  // [62] 重复 nextCursor 死循环守卫：hydrateCommentThreads 必须立刻终止
  stuckCommentMode = true
  stuckCommentCalls = 0
  const stuckRes = await blogData.getComments('66bb00000000000000000001')
  assert.equal(stuckRes.data.length, 1)
  assert.equal(stuckCommentCalls, 1, '[62] 遇到重复 nextCursor 时 seenCursors 立即终止循环')
  stuckCommentMode = false
}

// =========================================================================
// 3. [51] 小本子与友人帐跨副本共享缓存代际校验（副本 A revalidateTag → 副本 B 立即丢弃旧快照）
// =========================================================================
{
  // 模拟多副本共享的 Next.js cacheTag 缓存层（如 Redis Cache Handler）
  const sharedTagVersion = { notebook: 1, yuujinchou: 1 }
  const makeNextCacheForReplica = () => {
    const tagCache = new Map()
    return {
      cacheLife() {},
      cacheTag(tag) {
        tagCache.set('__lastTag__', tag)
      },
      revalidateTag(tag) {
        sharedTagVersion[tag] = (sharedTagVersion[tag] ?? 1) + 1
      },
    }
  }

  // 模拟带 "use cache" 语义：因为 Node vm 不跑 Next 编译器，我们用可控的 sharedTagVersion
  // 通过劫持 Date.now / randomBytes 或直接在两个独立 globalThis 副本下验证：
  // 当副本 B 的 cachedNotebookSharedEpoch 返回值随 sharedTagVersion 变化时，副本 B 即使未清自身 globalThis 也必须重新拉取 v2！
  const dateMod = loadModule('apps/web/lib/date.ts', require)
  const notebookLib = loadModule('apps/web/lib/notebook.ts', (id) => (id === './date' ? dateMod : require(id)))

  const replicaAGlobal = {}
  const replicaBGlobal = {}
  let notebookDocVersion = 1
  let githubFetches = 0
  const makeNotebookDoc = (ver) =>
    JSON.stringify({
      version: 1,
      generatedAt: `2026-12-0${ver}T10:00:00+08:00`,
      entries: [
        {
          id: `nb-v${ver}`,
          publishedAt: `2026-12-0${ver}T10:00:00+08:00`,
          tags: [],
          content: `Version ${ver}`,
          images: [],
        },
      ],
    })

  // 用自定义 crypto/Date 让同一 sharedTagVersion.notebook 产出稳定 epoch（模拟 Next "use cache" 命中），
  // 一旦 revalidateTag('notebook') 递增 sharedTagVersion.notebook，epoch 立即变化（模拟 Next 缓存失效后重新生成）！
  const makeSharedEpochEnv = (tagName) => ({
    Date: { now: () => sharedTagVersion[tagName] * 1000 },
    cryptoOverride: {
      randomBytes: (len) => Buffer.alloc(len, sharedTagVersion[tagName]),
    },
  })

  const createNotebookReplica = (replicaGlobal) => {
    const env = makeSharedEpochEnv('notebook')
    const realCrypto = require('node:crypto')
    return loadModule(
      'apps/web/lib/notebook-data.ts',
      (id) => {
        if (id === 'node:crypto') return { ...realCrypto, randomBytes: env.cryptoOverride.randomBytes }
        if (id === 'next/cache') return makeNextCacheForReplica()
        if (id === 'next/server') return { connection: async () => {} }
        if (id === './notebook') return notebookLib
        return require(id)
      },
      {
        globalThis: replicaGlobal,
        Date: new Proxy(Date, {
          get(target, prop) {
            if (prop === 'now') return env.Date.now
            return Reflect.get(target, prop)
          },
        }),
        fetch: async () => {
          githubFetches += 1
          return new Response(makeNotebookDoc(notebookDocVersion), { status: 200 })
        },
        process: {
          env: {
            KUONSHIN_GITHUB_REPO: 'sin6626/notebook',
            KUONSHIN_GITHUB_REF: 'main',
            KUONSHIN_GITHUB_TOKEN: 'ghp_test_token',
          },
        },
      },
    )
  }

  const replicaA = createNotebookReplica(replicaAGlobal)
  const replicaB = createNotebookReplica(replicaBGlobal)

  // 两个副本各自热加载 v1 并缓存进自己的 globalThis
  assert.equal((await replicaA.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal((await replicaB.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal(githubFetches, 2)
  // 再次读取：同 epoch 命中各自本地 globalThis，零额外网络开销！
  assert.equal((await replicaB.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal(githubFetches, 2, '[51] 单副本同 epoch 下零额外远端请求')

  // 远端推送 v2；仅副本 A 收到 Webhook（调用副本 A 的 invalidate + 共享 revalidateTag('notebook')），不触碰副本 B 的 globalThis
  notebookDocVersion = 2
  replicaA.invalidateNotebookCache()
  sharedTagVersion.notebook += 1

  // 副本 A 收到 Webhook 失效后连续两次读取：仅触发 1 次 GitHub 请求，绝不自驱逐！
  const nbFetchesBeforeA = githubFetches
  assert.equal((await replicaA.loadNotebookIndex()).entries[0].id, 'nb-v2', '[51] 小本子副本 A Webhook 失效后第 1 次读取拉取 v2')
  assert.equal((await replicaA.loadNotebookIndex()).entries[0].id, 'nb-v2', '[51] 小本子副本 A Webhook 失效后第 2 次读取命中缓存不自驱逐')
  assert.equal(githubFetches, nbFetchesBeforeA + 1, '[51] 小本子副本 A Webhook 后连续两次读取仅触发 1 次 GitHub 请求')

  // 副本 B 下次请求发现共享 epoch 变更（E1 -> E2），立即丢弃自己 globalThis 中的 v1 旧快照并拉取 v2！
  assert.equal((await replicaB.loadNotebookIndex()).entries[0].id, 'nb-v2', '[51] 小本子副本 B 经共享 epoch 立即感知失效并拉取 v2')
  assert.equal(githubFetches, nbFetchesBeforeA + 2)

  // [51] 同副本（共享同一 globalThis）下 Proxy chunk（无 Next cache 上下文）与 RSC chunk 交替访问：零乒乓、仅 1 次 GitHub 请求！
  const sameReplicaGlobal = {}
  let pingPongFetches = 0
  let pingPongVersion = 1
  const createNotebookChunk = (isProxyRuntime) => {
    const env = makeSharedEpochEnv('notebook')
    const realCrypto = require('node:crypto')
    return loadModule(
      'apps/web/lib/notebook-data.ts',
      (id) => {
        if (id === 'node:crypto') return { ...realCrypto, randomBytes: env.cryptoOverride.randomBytes }
        if (id === 'next/cache') {
          if (isProxyRuntime) {
            return {
              cacheLife() { throw new Error('use cache is not available in proxy') },
              cacheTag() { throw new Error('use cache is not available in proxy') },
              revalidateTag() {},
            }
          }
          return makeNextCacheForReplica()
        }
        if (id === 'next/server') return { connection: async () => {} }
        if (id === './notebook') return notebookLib
        return require(id)
      },
      {
        globalThis: sameReplicaGlobal,
        Date: new Proxy(Date, {
          get(target, prop) {
            if (prop === 'now') return env.Date.now
            return Reflect.get(target, prop)
          },
        }),
        fetch: async () => {
          pingPongFetches += 1
          return new Response(makeNotebookDoc(pingPongVersion), { status: 200 })
        },
        process: {
          env: {
            KUONSHIN_GITHUB_REPO: 'sin6626/notebook',
            KUONSHIN_GITHUB_REF: 'main',
            KUONSHIN_GITHUB_TOKEN: 'ghp_test_token',
          },
        },
      },
    )
  }
  const nbProxyChunk = createNotebookChunk(true)
  const nbRscChunk = createNotebookChunk(false)
  assert.equal((await nbProxyChunk.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal((await nbRscChunk.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal((await nbProxyChunk.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal((await nbRscChunk.loadNotebookIndex()).entries[0].id, 'nb-v1')
  assert.equal(pingPongFetches, 1, '[51] 小本子 Proxy 与 RSC 共享 globalThis 交替读取零乒乓失效')
  pingPongVersion = 2
  sharedTagVersion.notebook += 1
  assert.equal((await nbRscChunk.loadNotebookIndex()).entries[0].id, 'nb-v2', '[51] 共享 epoch 变更后 RSC 立即拉取 v2')
  assert.equal(pingPongFetches, 2)
  // 本副本收到 Webhook 后 Proxy 先预热 v3，随后 RSC 紧接读取：因 lastSharedEpoch 已重置为 null，RSC 仅记录新基线不自驱逐，仍仅 1 次请求
  pingPongVersion = 3
  nbRscChunk.invalidateNotebookCache()
  sharedTagVersion.notebook += 1
  assert.equal((await nbProxyChunk.loadNotebookIndex()).entries[0].id, 'nb-v3')
  assert.equal((await nbRscChunk.loadNotebookIndex()).entries[0].id, 'nb-v3')
  assert.equal(pingPongFetches, 3, '[51] 小本子 Webhook 清理后 Proxy 先热、RSC 后读仅触发 1 次 GitHub 请求')

  // 同样验证友人帐跨副本共享 epoch
  const yuujinchouLib = loadModule('apps/web/lib/yuujinchou.ts', require)
  const yuujinchouAuth = loadModule('apps/web/lib/yuujinchou-auth.ts', (id) => (id === './yuujinchou' ? yuujinchouLib : require(id)))
  const yReplicaAGlobal = {}
  const yReplicaBGlobal = {}
  let yVersion = 1
  let yFetches = 0
  const makeYDoc = (ver) =>
    JSON.stringify({
      version: 1,
      generatedAt: `2026-12-1${ver}T18:00:00+08:00`,
      characters: [
        {
          slug: `star-v${ver}`,
          no: '001',
          visibility: 'public',
          order: 1,
          name: `星 v${ver}`,
          aliases: ['星'],
          worldRole: '旅人',
          origin: 'owner',
          accentColor: '#7E6BA8',
          seal: '星',
          summary: '夜空里常亮的星。',
          metAt: '2026-01-01',
          firstMet: '初见',
          titles: [{ label: '旅人', since: '现在', note: '住进观星台' }],
          quotes: [],
          allowComment: true,
          commentRefId: '1cd4625029296662acdb8007',
          createdAt: `2026-12-1${ver}T18:00:00+08:00`,
          updatedAt: `2026-12-1${ver}T18:00:00+08:00`,
          avatar: { path: `star-v${ver}/avatar.webp`, hash: '770a231f', width: 200, height: 200 },
          stage: {
            kind: 'live2d',
            rigUrl: `https://assets.invalid/yuujinchou/live2d/star-v${ver}/v2/rig.webp.json`,
            assetBaseUrl: `https://assets.invalid/yuujinchou/live2d/star-v${ver}/v2/`,
            localAssetKey: `star-v${ver}/v2`,
            poster: { path: `star-v${ver}/poster.webp`, hash: '3925efc8', width: 400, height: 600 },
            defaultExpression: 'calm_truth',
            defaultCamera: 'bust',
            defaultGlasses: false,
            expressions: [{ id: 'calm_truth', short: '沉静', label: '沉静求真' }],
          },
          memories: [],
        },
      ],
    })

  const createYuujinchouReplica = (replicaGlobal) => {
    const env = makeSharedEpochEnv('yuujinchou')
    const realCrypto = require('node:crypto')
    return loadModule(
      'apps/web/lib/yuujinchou-data.ts',
      (id) => {
        if (id === 'node:crypto') return { ...realCrypto, randomBytes: env.cryptoOverride.randomBytes }
        if (id === 'next/cache') return makeNextCacheForReplica()
        if (id === 'next/server') return { connection: async () => {} }
        if (id === 'next/headers') return { cookies: async () => ({ get: () => undefined }) }
        if (id === './yuujinchou') return yuujinchouLib
        if (id === './yuujinchou-auth') return yuujinchouAuth
        return require(id)
      },
      {
        globalThis: replicaGlobal,
        Date: new Proxy(Date, {
          get(target, prop) {
            if (prop === 'now') return env.Date.now
            return Reflect.get(target, prop)
          },
        }),
        fetch: async () => {
          yFetches += 1
          return new Response(makeYDoc(yVersion), { status: 200 })
        },
        process: {
          env: {
            SHIN_FRIENDS_GITHUB_REPO: 'sin6626/shin-friends',
            SHIN_FRIENDS_GITHUB_REF: 'main',
            SHIN_FRIENDS_GITHUB_TOKEN: 'ghp_test_token',
          },
        },
      },
    )
  }

  const yA = createYuujinchouReplica(yReplicaAGlobal)
  const yB = createYuujinchouReplica(yReplicaBGlobal)
  assert.equal((await yA.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal((await yB.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal(yFetches, 2)
  assert.equal((await yB.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal(yFetches, 2, '[51] 友人帐单副本同 epoch 下零额外远端请求')

  yVersion = 2
  yA.invalidateYuujinchouCache()
  sharedTagVersion.yuujinchou += 1
  const yFetchesBeforeA = yFetches
  assert.equal((await yA.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v2', '[51] 友人帐副本 A Webhook 失效后第 1 次读取拉取 v2')
  assert.equal((await yA.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v2', '[51] 友人帐副本 A Webhook 失效后第 2 次读取命中缓存不自驱逐')
  assert.equal(yFetches, yFetchesBeforeA + 1, '[51] 友人帐副本 A Webhook 后连续两次读取仅触发 1 次 GitHub 请求')

  assert.equal((await yB.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v2', '[51] 友人帐副本 B 经共享 epoch 立即感知失效并拉取 v2')
  assert.equal(yFetches, yFetchesBeforeA + 2)

  // [51] 友人帐同副本 Proxy chunk 与 RSC chunk 交替访问：零乒乓、仅 1 次 GitHub 请求
  const ySameReplicaGlobal = {}
  let yPingPongFetches = 0
  let yPingPongVersion = 1
  const createYuujinchouChunk = (isProxyRuntime) => {
    const env = makeSharedEpochEnv('yuujinchou')
    const realCrypto = require('node:crypto')
    return loadModule(
      'apps/web/lib/yuujinchou-data.ts',
      (id) => {
        if (id === 'node:crypto') return { ...realCrypto, randomBytes: env.cryptoOverride.randomBytes }
        if (id === 'next/cache') {
          if (isProxyRuntime) {
            return {
              cacheLife() { throw new Error('use cache is not available in proxy') },
              cacheTag() { throw new Error('use cache is not available in proxy') },
              revalidateTag() {},
            }
          }
          return makeNextCacheForReplica()
        }
        if (id === 'next/server') return { connection: async () => {} }
        if (id === 'next/headers') return { cookies: async () => ({ get: () => undefined }) }
        if (id === './yuujinchou') return yuujinchouLib
        if (id === './yuujinchou-auth') return yuujinchouAuth
        return require(id)
      },
      {
        globalThis: ySameReplicaGlobal,
        Date: new Proxy(Date, {
          get(target, prop) {
            if (prop === 'now') return env.Date.now
            return Reflect.get(target, prop)
          },
        }),
        fetch: async () => {
          yPingPongFetches += 1
          return new Response(makeYDoc(yPingPongVersion), { status: 200 })
        },
        process: {
          env: {
            SHIN_FRIENDS_GITHUB_REPO: 'sin6626/shin-friends',
            SHIN_FRIENDS_GITHUB_REF: 'main',
            SHIN_FRIENDS_GITHUB_TOKEN: 'ghp_test_token',
          },
        },
      },
    )
  }
  const yProxyChunk = createYuujinchouChunk(true)
  const yRscChunk = createYuujinchouChunk(false)
  assert.equal((await yProxyChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal((await yRscChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal((await yProxyChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal((await yRscChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v1')
  assert.equal(yPingPongFetches, 1, '[51] 友人帐 Proxy 与 RSC 共享 globalThis 交替读取零乒乓失效')
  yPingPongVersion = 2
  sharedTagVersion.yuujinchou += 1
  assert.equal((await yRscChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v2', '[51] 友人帐共享 epoch 变更后 RSC 立即拉取 v2')
  assert.equal(yPingPongFetches, 2)
  yPingPongVersion = 3
  yRscChunk.invalidateYuujinchouCache()
  sharedTagVersion.yuujinchou += 1
  assert.equal((await yProxyChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v3')
  assert.equal((await yRscChunk.getPublicYuujinchouRoster('zh')).roster[0].slug, 'star-v3')
  assert.equal(yPingPongFetches, 3, '[51] 友人帐 Webhook 清理后 Proxy 先热、RSC 后读仅触发 1 次 GitHub 请求')
}

// =========================================================================
// 4. [54][55][56] 前端并发点赞锁、5xx 允许重试、首页喜欢本站、思考赞踩权威同步
// =========================================================================
{
  const articleLikeMod = loadModule('apps/web/lib/use-article-like.ts', (id) => {
    if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
    if (id === '../components/locale-provider') return { useLocale: () => 'zh', useT: () => ({ article: {} }) }
    return require(id)
  })

  const storeMap = new Map()
  const fakeStorage = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => { storeMap.set(k, v) },
  }

  // [54] 两个按钮并发触发同一篇文章点赞：共享 inFlight 锁仅发出 1 次请求
  let likeFetchCount = 0
  let releaseLike
  const likeDeferred = new Promise((resolve) => {
    releaseLike = resolve
  })
  const p1 = articleLikeMod.submitArticleLike({
    apiUrl: 'https://api.test',
    id: 'post-concurrent',
    type: 'post',
    like: 10,
    chinese: true,
    likeFailed: '点赞失败',
    likeNetwork: '网络错误',
    storage: fakeStorage,
    fetcher: async () => {
      likeFetchCount += 1
      return likeDeferred
    },
  })
  const p2 = articleLikeMod.submitArticleLike({
    apiUrl: 'https://api.test',
    id: 'post-concurrent',
    type: 'post',
    like: 10,
    chinese: true,
    likeFailed: '点赞失败',
    likeNetwork: '网络错误',
    storage: fakeStorage,
    fetcher: async () => {
      likeFetchCount += 1
      return new Response(null, { status: 204 })
    },
  })
  releaseLike(new Response(null, { status: 204 }))
  const [res1, res2] = await Promise.all([p1, p2])
  assert.equal(likeFetchCount, 1, '[54] 同一文档双按钮并发点击只发 1 次请求')
  assert.deepEqual(plain(res1), { status: 'liked', alreadySupported: false })
  assert.deepEqual(plain(res2), { status: 'skipped' })
  assert.equal(fakeStorage.getItem('liked:post:post-concurrent'), '1')

  // [55] 503 服务故障绝不写入 localStorage，允许用户立即重试成功
  const failRes = await articleLikeMod.submitArticleLike({
    apiUrl: 'https://api.test',
    id: 'post-retry',
    type: 'post',
    like: 5,
    chinese: true,
    likeFailed: '点赞失败',
    likeNetwork: '网络错误',
    storage: fakeStorage,
    fetcher: async () => new Response(JSON.stringify({ message: 'Internal Error' }), { status: 503 }),
  })
  assert.equal(failRes.status, 'error')
  assert.equal(fakeStorage.getItem('liked:post:post-retry'), null, '[55] 文章点赞 503 绝不写 localStorage 锁死重试')

  const retryOk = await articleLikeMod.submitArticleLike({
    apiUrl: 'https://api.test',
    id: 'post-retry',
    type: 'post',
    like: 5,
    chinese: true,
    likeFailed: '点赞失败',
    likeNetwork: '网络错误',
    storage: fakeStorage,
    fetcher: async () => new Response(null, { status: 204 }),
  })
  assert.deepEqual(plain(retryOk), { status: 'liked', alreadySupported: false })
  assert.equal(fakeStorage.getItem('liked:post:post-retry'), '1')

  // [55] 首页「喜欢本站」resolveSiteLikeOutcome：5xx / 429 绝不写当天标记，仅 200 和 400/12003 写入
  const siteActionsMod = loadModule('apps/web/components/site-actions.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === '@base-ui/react/toast') return { Toast: { Provider: () => null, useToastManager: () => ({ toasts: [], add() {} }) } }
    if (id === 'lucide-react') return { Bell: () => null, Heart: () => null }
    if (id === './locale-provider') return { useLocale: () => 'zh', useT: () => ({ siteActions: {} }) }
    if (id === './subscribe-popover') return { default: () => null }
    return require(id)
  })
  const opts = { thanks: '谢谢', oncePerDay: '一天一次', network: '网络故障' }
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 503 }, { message: 'Service Unavailable' }, opts)),
    { markLikedToday: false, increment: false, text: '网络故障', hearts: 0 },
    '[55] 首页喜欢本站 503 绝不写当天锁',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 429 }, null, opts)),
    { markLikedToday: false, increment: false, text: '网络故障', hearts: 0 },
    '[55] 首页喜欢本站 429 绝不写当天锁',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 400 }, null, opts)),
    { markLikedToday: false, increment: false, text: '网络故障', hearts: 0 },
    '[55] 首页喜欢本站无消息体的 HTTP 400 绝不锁当天重试',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 400 }, { code: 10001, message: '参数错误' }, opts)),
    { markLikedToday: false, increment: false, text: '网络故障', hearts: 0 },
    '[55] 首页喜欢本站非重复业务码的 HTTP 400 绝不锁当天重试',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 400 }, { code: 12003, message: '你已经支持过啦！: 一天一次就够啦' }, opts)),
    { markLikedToday: true, increment: false, text: '一天一次', hearts: 4 },
    '[55] 首页喜欢本站 12003 + BizException 双重拼接文案统一输出干净 oncePerDay',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: false, status: 400 }, { message: '一天一次就够啦' }, opts)),
    { markLikedToday: true, increment: false, text: '一天一次', hearts: 4 },
    '[55] 首页喜欢本站兼容旧版一天一次文案的 400 重复拒收统一输出 oncePerDay',
  )
  assert.deepEqual(
    plain(siteActionsMod.resolveSiteLikeOutcome({ ok: true, status: 204 }, null, opts)),
    { markLikedToday: true, increment: true, text: '谢谢', hearts: 10 },
  )

  // [56] 思考赞踩 applyAttitudeResponse 优先采用服务端权威 up/down/attitude
  const attitudeMod = loadModule('apps/web/components/recently-attitude.tsx', (id) => {
    if (id === 'lucide-react') return { ThumbsDown: () => null, ThumbsUp: () => null }
    if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
    if (id === './locale-provider') return { useT: () => ({ thinking: {} }) }
    return require(id)
  })
  assert.deepEqual(
    plain(attitudeMod.applyAttitudeResponse({ mine: 'up', up: 99, down: 99 }, 'down', { code: 1, up: 4, down: 2, attitude: 'down' })),
    { mine: 'down', up: 4, down: 2 },
    '[56] 思考赞踩直接使用服务端权威票数与个人态度',
  )
  assert.deepEqual(
    plain(attitudeMod.applyAttitudeResponse({ mine: 'down', up: 4, down: 2 }, 'down', { code: -1, up: 4, down: 1, attitude: null })),
    { mine: null, up: 4, down: 1 },
  )
}

console.log('PASS Batch 4 behavioral regressions (#48, #49, #50, #51, #54, #55, #56, #62, #63)')
