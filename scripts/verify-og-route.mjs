// 检查 apps/web/app/api/og/route.tsx 与 apps/web/lib/blog-data.ts 的公开可见性边界和 HEAD/GET 错误头一致性：
// 1. getPublicNote 绝不读取访客解锁 Cookie（即便浏览器带了 note-unlock-<nid>，加密手记仍返回 locked: true）；
// 2. /api/og 对加密/私密手记不触发渲染、不缓存，返回 404；
// 3. 公开手记改为加密/私密/删除后，立即返回 404，绝不返回旧缓存图；
// 4. 公开手记修改标题后立即渲染新图，而内容未变时带垃圾 query 参数仍命中同一 PNG 缓存；
// 5. GET 与 HEAD 在 404/500 下保持一致的 text/plain Content-Type，且 HEAD 响应体为空。
// 用法：node scripts/verify-og-route.mjs（已并入 pnpm verify）
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { loadI18n, runTs } from './lib/i18n-source.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')

// Part 1: 验证 blog-data.ts 的 getPublicNote 即使在解锁 Cookie 存在时也绝不传 password 给 Core
{
  const source = readFileSync(new URL('../apps/web/lib/blog-data.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const cookieJar = new Map([['note-unlock-13', 'top-secret-password']])
  const receivedPasswords = []
  let cookiesReadCount = 0
  const memo = (fn) => {
    const seen = new Map()
    return (...args) => {
      const key = JSON.stringify(args)
      if (!seen.has(key)) seen.set(key, fn(...args))
      return seen.get(key)
    }
  }
  const themeConfig = runTs('apps/web/lib/theme-config.ts', { './i18n/msg': loadI18n().msg })
  const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': { safeUrl: (v) => v } })
  const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
  const contentUrls = runTs('apps/web/lib/content-urls.ts')
  const futurePublicAt = new Date(Date.now() + 3600_000).toISOString()
  const pastPublicAt = new Date(Date.now() - 3600_000).toISOString()
  const api = {
    note: {
      getNoteByNid: async (nid, options) => {
        receivedPasswords.push([nid, options?.password])
        if (nid === 13) {
          if (!options?.password) throw { status: 403 }
          return { data: { id: 'secret-note', nid, title: '私密日记标题', text: 'secret', created: '2026-12-14' } }
        }
        // Core 对 publicAt > now 的未来定时手记仅清空正文、不锁标题和心情/天气
        if (nid === 14) {
          return { data: { id: 'scheduled-note', nid, title: '未来定时标题', text: '', mood: '期待', weather: '晴', publicAt: futurePublicAt, created: '2026-12-14' } }
        }
        if (nid === 15) {
          return { data: { id: 'bad-date-note', nid, title: '异常定时标题', text: '', publicAt: 'not-a-valid-date', created: '2026-12-14' } }
        }
        if (nid === 16) {
          return { data: { id: 'past-scheduled-note', nid, title: '已到期定时手记', text: 'body', publicAt: pastPublicAt, created: '2026-12-14' } }
        }
        // JS Date.parse 会把 2025-02-30 静默滚成 2025-03-02，必须被严格日历校验拒绝
        if (nid === 17) {
          return { data: { id: 'rollover-date-note', nid, title: '滚月非法日期手记', text: '', publicAt: '2025-02-30T00:00:00.000Z', created: '2026-12-14' } }
        }
        // JS Date.UTC 会把 0..99 年静默映射到 1900..1999，合法公元 0..99 年的过去日期必须正常放行
        if (nid === 18) {
          return { data: { id: 'year-99-note', nid, title: '公元99年手记', text: 'body', publicAt: '0099-12-31T23:59:59.000Z', created: '2026-12-14' } }
        }
        if (nid === 19) {
          return { data: { id: 'year-0000-leap-note', nid, title: '公元0年闰日手记', text: 'body', publicAt: '0000-02-29T00:00:00.000Z', created: '2026-12-14' } }
        }
        if (nid === 20) {
          return { data: { id: 'year-0001-nonleap-note', nid, title: '公元1年非法闰日手记', text: '', publicAt: '0001-02-29T00:00:00.000Z', created: '2026-12-14' } }
        }
        throw { status: 404 }
      },
    },
  }
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) =>
      id === 'server-only' ? {}
        : id === './excerpt' ? { excerpt: (v) => v ?? '', readingMinutes: () => 1 }
        : id === './social' ? { socialLinks: () => [], socialCards: () => [] }
        : id === './theme-config' ? themeConfig
        : id === './note-extras' ? noteExtras
        : id === './thinking' ? { parseQuote: () => null }
        : id === './content-urls' ? contentUrls
        : id === './i18n/config' ? i18nConfig
        : id === './i18n/data' ? { getI18nBundle: async () => ({ messages: {}, site: {}, projects: {} }) }
        : id === './safe-url' ? { safeUrl: (v) => v }
        : id === './api' ? { getApiClient: () => api, getLiveApiClient: async () => api }
        : id === 'react' ? { cache: memo }
        : id === 'next/headers' ? { cookies: async () => { cookiesReadCount++; return { get: (n) => cookieJar.has(n) ? { name: n, value: cookieJar.get(n) } : undefined } } }
        : id === 'next/cache' ? { cacheLife: () => {}, cacheTag: () => {} }
        : require(id),
  })

  assert.equal(typeof mod.exports.getPublicNote, 'function', 'blog-data.ts 必须导出匿名专用 getPublicNote')
  const pubResult = await mod.exports.getPublicNote(13, 'zh')
  assert.deepEqual(JSON.parse(JSON.stringify(pubResult)), { locked: true }, '即使存在解锁 Cookie，getPublicNote 对加密手记也必须返回 locked: true')
  assert.equal(cookiesReadCount, 0, 'getPublicNote 绝不能调用 cookies()')
  assert.deepEqual(receivedPasswords, [[13, undefined]], 'getPublicNote 传给 Core 的 password 必须为 undefined')

  // 未来 publicAt 与无法解析/非法日历的非空 publicAt 必须视为未公开（返回 null），已到期的 publicAt 正常返回
  assert.equal(await mod.exports.getPublicNote(14, 'zh'), null, '未来定时手记（publicAt > now）必须被 getPublicNote 拒绝')
  assert.equal(await mod.exports.getPublicNote(15, 'zh'), null, '无法解析的非空 publicAt 必须按安全侧拒绝')
  assert.equal(await mod.exports.getPublicNote(17, 'zh'), null, '非法日历滚月日期 2025-02-30T00:00:00.000Z 必须被 getPublicNote 拒绝')
  assert.equal(await mod.exports.getPublicNote(20, 'zh'), null, '非闰年 0001-02-29T00:00:00.000Z 必须被 getPublicNote 拒绝')
  const pastNote = await mod.exports.getPublicNote(16, 'zh')
  assert.equal(pastNote?.locked, false)
  assert.equal(pastNote?.title, '已到期定时手记', '已过期的 publicAt 应正常公开返回')
  const year99Note = await mod.exports.getPublicNote(18, 'zh')
  assert.equal(year99Note?.locked, false)
  assert.equal(year99Note?.title, '公元99年手记', '合法过去日期 0099-12-31T23:59:59.000Z 应正常放行')
  const year0LeapNote = await mod.exports.getPublicNote(19, 'zh')
  assert.equal(year0LeapNote?.locked, false)
  assert.equal(year0LeapNote?.title, '公元0年闰日手记', '合法闰年过去日期 0000-02-29T00:00:00.000Z 应正常放行')
  assert.equal(cookiesReadCount, 0, '上述所有 getPublicNote 调用均不能读 Cookie')

  // 对照：普通详情页 getNote 仍然支持访客解锁 Cookie，但对未到 publicAt 的定时手记同样必须拒绝返回（Batch 1 #32）
  const unlocked = await mod.exports.getNote(13, 'zh')
  assert.equal(unlocked.locked, false)
  assert.equal(unlocked.title, '私密日记标题')
  const detailScheduled = await mod.exports.getNote(14, 'zh')
  assert.equal(detailScheduled, null, '普通详情页 getNote（含解锁态）同样必须遵守 publicAt 公开时间约束')
}

// Part 2: 验证 app/api/og/route.tsx 的可见性核验、内容指纹缓存、HEAD/GET 错误 Content-Type
{
  const ogCacheMod = runTs('apps/web/lib/og-cache.ts', {})
  const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
  const msgMod = runTs('apps/web/lib/i18n/msg.ts')
  const zhMod = runTs('apps/web/lib/i18n/messages/zh.ts', { '../msg': msgMod })

  let noteState = { locked: true }
  let renderCount = 0
  let renderVariant = 'v1'
  let shouldThrowRender = false
  let getNoteCalled = false
  let activeCache = null

  class FakeImageResponse {
    constructor(element) {
      renderCount++
      if (shouldThrowRender) throw new Error('simulated satori failure')
      this.payload = Buffer.from(`PNG:${renderVariant}:${element.props.cover.title}:${element.props.byline}`)
    }
    async arrayBuffer() {
      return this.payload.buffer.slice(this.payload.byteOffset, this.payload.byteOffset + this.payload.byteLength)
    }
  }

  const routeRequireMap = {
    'next/og': { ImageResponse: FakeImageResponse },
    '@/components/share-cover': { default: function ShareCover(props) { return props } },
    '@/lib/blog-data': {
      siteName: 'Yozora',
      getArticleTranslation: async () => null,
      getNote: async () => { getNoteCalled = true; throw new Error('OG route must NOT call cookie-reading getNote') },
      getPublicNote: async (nid) => (nid === 13 ? noteState : null),
      getOwner: async () => ({ name: 'Sin', avatar: '' }),
      getPage: async () => null,
      getPost: async () => null,
      getSiteDescription: async () => ({ text: 'desc' }),
      getSiteSettings: async () => ({ name: 'Sin’s Yozora' }),
    },
    '@/lib/yuujinchou-data': {
      getPublicYuujinchouCharacter: async () => null,
    },
    '@/lib/date': { formatDate: () => '2026-12-14' },
    '@/lib/i18n/config': i18nConfig,
    '@/lib/i18n/data': { getI18nBundle: async () => ({ messages: {} }) },
    '@/lib/i18n/messages': { zh: zhMod.default },
    '@/lib/i18n/msg': msgMod,
    '@/lib/og': { loadCoverFont: async () => Buffer.from('font'), loadImage: async () => null, ogSize: { width: 1200, height: 630 } },
    '@/lib/og-cache': {
      ...ogCacheMod,
      createOgCache: (...args) => {
        activeCache = ogCacheMod.createOgCache(...args)
        return activeCache
      },
    },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  }
  const routeSrc = readFileSync(new URL('../apps/web/app/api/og/route.tsx', import.meta.url), 'utf8')
  const routeCode = ts.transpileModule(routeSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const routeErrors = []
  const routeMod = { exports: {} }
  vm.runInNewContext(routeCode, {
    module: routeMod,
    exports: routeMod.exports,
    require: (id) => routeRequireMap[id] ?? require(id),
    process, AbortSignal, URL, URLSearchParams,
    console: { ...console, error: (...args) => routeErrors.push(args) },
    Response, Buffer, Uint8Array,
  })
  const route = routeMod.exports

  const req = (path, headers = {}) => ({
    nextUrl: new URL(`https://sin6626.me${path}`),
    headers: new Headers(headers),
  })

  // 1) 加密手记必须走 getPublicNote 返回 404、不渲染、不缓存；且 HEAD/GET 的 404 带 text/plain 与 Cache-Control: no-store
  const lockedGet = await route.GET(req('/api/og?v=2&type=note&nid=13'))
  const lockedHead = await route.HEAD(req('/api/og?v=2&type=note&nid=13'))
  assert.equal(getNoteCalled, false, 'OG 路由绝不能调用读 Cookie 的 getNote')
  assert.equal(lockedGet.status, 404)
  assert.equal(lockedHead.status, 404)
  assert.equal(renderCount, 0, '加密手记不应触发 Satori 渲染')
  assert.match(lockedGet.headers.get('content-type') ?? '', /^text\/plain\b/i)
  assert.match(lockedHead.headers.get('content-type') ?? '', /^text\/plain\b/i, 'HEAD 404 必须保留 text/plain Content-Type')
  assert.equal(lockedGet.headers.get('cache-control'), 'no-store', '404 GET 必须禁止缓存（no-store）')
  assert.equal(lockedHead.headers.get('cache-control'), 'no-store', '404 HEAD 必须禁止缓存（no-store）')
  assert.equal((await lockedHead.arrayBuffer()).byteLength, 0, 'HEAD 404 响应体必须为空')

  // 2) 非法参数 404 的 HEAD 也必须保留 text/plain Content-Type 与 no-store
  const badHead = await route.HEAD(req('/api/og?type=nope'))
  assert.equal(badHead.status, 404)
  assert.match(badHead.headers.get('content-type') ?? '', /^text\/plain\b/i, '非法参数 HEAD 404 必须保留 text/plain Content-Type')
  assert.equal(badHead.headers.get('cache-control'), 'no-store', '非法参数 404 必须禁止缓存')

  // 3) 公开手记：HEAD 渲染一次，随后 GET 与垃圾 query 参数均命中缓存（不重复渲染）；Cache-Control 要求回源校验并带强 ETag
  noteState = { locked: false, id: 'note-13', nid: 13, title: '本篇写人', mood: '平静', weather: '晴', created: '2026-12-14' }
  const pubHead = await route.HEAD(req('/api/og?v=2&type=note&nid=13'))
  const pubGet = await route.GET(req('/api/og?v=2&type=note&nid=13'))
  const junkGet = await route.GET(req('/api/og?v=99&type=note&nid=13&utm_source=x'))
  assert.equal(pubHead.status, 200)
  assert.equal(pubGet.status, 200)
  assert.equal(junkGet.status, 200)
  assert.equal(pubHead.headers.get('cache-control'), 'public, max-age=0, must-revalidate', 'OG 图 HEAD 必须要求每次回源校验')
  assert.equal(pubGet.headers.get('cache-control'), 'public, max-age=0, must-revalidate', 'OG 图 GET 必须要求每次回源校验')
  const etag = pubGet.headers.get('etag')
  assert.match(etag ?? '', /^"[a-f0-9]{64}"$/, 'OG 图必须带基于内容指纹的强 ETag')
  assert.equal(pubHead.headers.get('etag'), etag)
  assert.equal(renderCount, 1, '相同公开内容的 HEAD + GET + 垃圾 query 只应渲染 1 次')
  const body1 = Buffer.from(await pubGet.arrayBuffer()).toString()
  assert.equal(Number(pubHead.headers.get('content-length')), Buffer.byteLength(body1))
  assert.match(body1, /本篇写人/)

  // 3b) If-None-Match 严格按引号边界解析：
  //     - "old,*,tag" 中的逗号与星号在引号内，绝不能误判为通配符（必须返回 200）
  //     - 独立 *、精确 "<etag>"、弱标签 W/"<etag>" 与多值列表 "a,b", "<etag>" 正确返回 304
  const commaStarMiss = await route.GET(req('/api/og?v=2&type=note&nid=13', { 'if-none-match': '"old,*,tag"' }))
  assert.equal(commaStarMiss.status, 200, 'If-None-Match: "old,*,tag" 绝不能误判通配符返回 304')
  for (const headerVal of ['*', etag, `W/${etag}`, `"a,b", ${etag}`]) {
    const res304 = await route.GET(req('/api/og?v=2&type=note&nid=13', { 'if-none-match': headerVal }))
    assert.equal(res304.status, 304, `If-None-Match: ${headerVal} 应返回 304`)
    assert.equal(res304.headers.get('etag'), etag)
    assert.equal(res304.headers.get('cache-control'), 'public, max-age=0, must-revalidate')
    assert.equal((await res304.arrayBuffer()).byteLength, 0)
  }
  assert.equal(renderCount, 1)

  // 3c) 强 ETag 必须基于实际 PNG 字节计算：相同文本/头像 URL 但渲染字节变化时，ETag 必变且旧 If-None-Match 返回 200
  activeCache.clear()
  renderVariant = 'v2-avatar-changed'
  const changedBytesGet = await route.GET(req('/api/og?v=2&type=note&nid=13', { 'if-none-match': etag }))
  assert.equal(changedBytesGet.status, 200, '相同元数据但 PNG 字节变化时，旧 If-None-Match 必须返回 200 而非 304')
  const etag2 = changedBytesGet.headers.get('etag')
  assert.notEqual(etag2, etag, 'PNG 实际字节变化时强 ETag 必须变化')
  assert.equal(renderCount, 2)

  // 4) 公开手记修改标题后：不返回旧图，立即渲染新图，ETag 随之变化
  noteState = { ...noteState, title: '修改后的标题' }
  const updatedGet = await route.GET(req('/api/og?v=2&type=note&nid=13', { 'if-none-match': etag2 }))
  assert.equal(updatedGet.status, 200)
  assert.notEqual(updatedGet.headers.get('etag'), etag2)
  assert.equal(renderCount, 3, '标题变更必须重新渲染')
  assert.match(Buffer.from(await updatedGet.arrayBuffer()).toString(), /修改后的标题/)

  // 5) 公开手记转为加密/私密或被删除后：即便带旧 ETag 也必须立即返回 404 + no-store，绝不返回 304 或旧 PNG 缓存
  noteState = { locked: true }
  const relockedGet = await route.GET(req('/api/og?v=2&type=note&nid=13', { 'if-none-match': etag }))
  assert.equal(relockedGet.status, 404, '转加密后即便带旧 ETag 也必须返回 404')
  assert.equal(relockedGet.headers.get('cache-control'), 'no-store')
  assert.equal((await route.HEAD(req('/api/og?v=2&type=note&nid=13'))).status, 404, '转加密后 HEAD 必须返回 404')
  noteState = null
  assert.equal((await route.GET(req('/api/og?v=2&type=note&nid=13'))).status, 404, '删除后 GET 必须返回 404')
  assert.equal((await route.HEAD(req('/api/og?v=2&type=note&nid=13'))).status, 404, '删除后 HEAD 必须返回 404')

  // 6) 渲染抛错 500：HEAD/GET 均保留 text/plain Content-Type 与 Cache-Control: no-store
  noteState = { locked: false, id: 'note-13', nid: 13, title: '触发异常的新标题', mood: '平静', weather: '晴', created: '2026-12-14' }
  shouldThrowRender = true
  const errHead = await route.HEAD(req('/api/og?v=2&type=note&nid=13'))
  const errGet = await route.GET(req('/api/og?v=2&type=note&nid=13'))
  assert.equal(errHead.status, 500)
  assert.equal(errGet.status, 500)
  assert.match(errHead.headers.get('content-type') ?? '', /^text\/plain\b/i, 'HEAD 500 必须保留 text/plain Content-Type')
  assert.match(errGet.headers.get('content-type') ?? '', /^text\/plain\b/i)
  assert.equal(errHead.headers.get('cache-control'), 'no-store', '500 HEAD 必须禁止缓存')
  assert.equal(errGet.headers.get('cache-control'), 'no-store', '500 GET 必须禁止缓存')
  assert.equal((await errHead.arrayBuffer()).byteLength, 0)
  assert.equal(routeErrors.length, 2, '500 场景应记录错误日志')
}

console.log('PASS og-route: anonymous getPublicNote (no cookie, blocks future/invalid publicAt), visibility recheck before cache/ETag, must-revalidate + no-store headers')
