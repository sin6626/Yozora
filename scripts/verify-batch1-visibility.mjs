// Batch 1A Web + Admin 离线回归测试（15、30、32）：
// - [15] Admin 手记密码开关与值解耦，开启开关但留空/纯空白阻断发布，关闭开关显式传 null
// - [30] Web 最近动态过滤不可解析到公开目标的发布事件（blog-data.ts + recent-activity.tsx）
// - [32] Web getNote（含带解锁 Cookie）对未到期 publicAt 手记返回 null；noteMetadata 走严格匿名 getPublicNote
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { loadI18n, runTs } from './lib/i18n-source.mjs'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

// 1. Web: blog-data.ts (30 & 32)
{
  const source = readFileSync(new URL('../apps/web/lib/blog-data.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const futurePublicAt = new Date(Date.now() + 3600_000).toISOString()
  const cookieJar = new Map([
    ['note-unlock-14', 'pw-future'],
    ['note-unlock-13', 'pw-locked'],
  ])
  const api = {
    aggregate: {
      getTimeline: async () => ({
        data: {
          posts: [
            { id: 'pub-post-1', title: '公开文章', slug: 'pub-post', created: '2026-12-20T00:00:00Z', category: { name: '技术', slug: 'tech' } },
          ],
          notes: [
            { id: 'pub-note-1', nid: 1, title: '公开手记', created: '2026-12-20T00:00:00Z' },
            { id: 'locked-note-1', nid: 13, title: '加密手记', created: '2026-12-21T00:00:00Z', locked: true },
          ],
        },
      }),
    },
    activity: {
      getRecentActivities: async () => ({
        comment: [],
        like: [],
        recent: [],
        post: [
          { id: 'draft-post-id', title: '未发布私密草稿', slug: 'unpub-secret', created: '2026-12-30T10:00:00Z' },
          { id: 'pub-post-1', title: '公开文章', slug: 'pub-post', created: '2026-12-20T00:00:00Z' },
        ],
        note: [
          { id: 'future-note-id', nid: 14, title: '未来定时手记', created: '2026-12-30T09:00:00Z' },
          { id: 'locked-note-1', nid: 13, title: '加密手记', created: '2026-12-21T00:00:00Z' },
          { id: 'pub-note-1', nid: 1, title: '公开手记', created: '2026-12-20T00:00:00Z' },
        ],
      }),
    },
    note: {
      getNoteByNid: async (nid, options) => {
        if (nid === 14) {
          return {
            data: {
              id: 'scheduled-note',
              nid,
              title: '未来定时标题',
              text: '带密码也能读到的假正文',
              publicAt: futurePublicAt,
              isPublished: true,
              created: '2026-12-14',
            },
          }
        }
        if (nid === 13) {
          if (!options?.password) throw { status: 403 }
          return {
            data: {
              id: 'locked-note-1',
              nid,
              title: '加密手记标题',
              text: 'unlocked body',
              isPublished: true,
              created: '2026-12-14',
            },
          }
        }
        throw { status: 404 }
      },
    },
  }
  const themeConfig = runTs('apps/web/lib/theme-config.ts', { './i18n/msg': loadI18n().msg })
  const noteExtras = runTs('apps/web/lib/note-extras.ts', { './safe-url': { safeUrl: (v) => v } })
  const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
  const contentUrls = runTs('apps/web/lib/content-urls.ts')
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
        : id === './api' ? { getApiClient: () => api, getLiveApiClient: async () => api, httpStatus: (e) => e?.status }
        : id === 'next/cache' ? { cacheLife() {}, cacheTag() {} }
        : id === 'next/headers' ? { cookies: async () => ({ get: (name) => cookieJar.has(name) ? { value: cookieJar.get(name) } : undefined }) }
        : id === 'react' ? { cache: (fn) => fn }
        : require(id),
    URL,
    URLSearchParams,
    Date,
    Promise,
    JSON,
    Map,
    Set,
  })

  // [32] 即使带了解锁 Cookie，getNote 也必须拒绝未到 publicAt 的手记
  assert.equal(await mod.exports.getNote(14, 'zh'), null, '[32] getNote 即使带解锁 Cookie 也不得返回未到 publicAt 的手记')

  // [30] 最近动态只保留可解析到当前公开目标的 post / note 发布事件
  const activities = await mod.exports.getRecentActivity('zh')
  assert.deepEqual(
    Array.from(activities.map((a) => `${a.kind}:${a.title}`)),
    ['post:公开文章', 'note:公开手记'],
    '[30] 未发布博文、定时手记、加密手记的发布动态不得出现在最近动态中',
  )
}

// 2. Web: page-metadata.ts (32) — noteMetadata 必须调用 getPublicNote，绝不读解锁态 getNote
{
  const contentUrls = runTs('apps/web/lib/content-urls.ts')
  const source = readFileSync(new URL('../apps/web/lib/page-metadata.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const calls = []
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) =>
      id === 'server-only' ? {}
        : id === 'next/navigation' ? { unstable_rethrow() {} }
        : id === './blog-data' ? {
            siteName: 'Yozora',
            siteDescription: 'desc',
            getArticleTranslation: async () => null,
            getCategories: async () => [],
            getNote: async () => {
              calls.push('getNote')
              return { locked: false, id: 'n1', nid: 13, title: '泄露给爬虫的加密标题', text: 'secret' }
            },
            getPublicNote: async () => {
              calls.push('getPublicNote')
              return { locked: true }
            },
            getPage: async () => null,
            getPost: async () => null,
            getSiteDescription: async () => ({ text: 'desc', original: false }),
            getSiteSettings: async () => ({ name: 'Yozora' }),
          }
        : id === './content-urls' ? contentUrls
        : id === './i18n/config' ? { defaultLocale: 'zh', localizeHref: (p) => p, ogLocale: () => 'zh_CN' }
        : id === './excerpt' ? { excerpt: (v) => v ?? '' }
        : id === './og' ? { ogSize: { width: 1200, height: 630 } }
        : id === './i18n/server' ? { getLocale: async () => 'zh', getT: async () => ({}) }
        : id === './yuujinchou-data' ? { getPublicYuujinchouCharacter: async () => null, lookupYuujinchouLockedForUnlock: async () => ({ status: 'none' }) }
        : require(id),
    URLSearchParams,
  })
  const meta = await mod.exports.noteMetadata(Promise.resolve({ nid: '13' }))
  assert.deepEqual(calls, ['getPublicNote'], '[32] noteMetadata 必须调用严格匿名的 getPublicNote 而非 getNote')
  assert.deepEqual(JSON.parse(JSON.stringify(meta)), {}, '[32] 加密或未到期手记的 noteMetadata 必须返回空对象')
}

// 3. Web: recent-activity.tsx (30) — 即使直接传入无 href 的 post/note 发布事件也不渲染
{
  const source = readFileSync(new URL('../apps/web/components/recent-activity.tsx', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const i18n = {
    getLocale: async () => 'zh',
    getT: async () => ({
      activity: {
        aThinking: '一条思考',
        deleted: '已删除',
        somewhere: '某处',
        commented: '{author} 评论了 {target}',
        wroteThinking: '写了 {thinking}',
        thinking: '思考',
        liked: '喜欢了 {title}',
        published: '发布了 {title}',
        failed: '失败',
        quiet: '安静',
      },
    }),
  }
  const mod = { exports: {} }
  const Icon = () => createElement('svg')
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) =>
      id === 'lucide-react' ? { Feather: Icon, FileText: Icon, Heart: Icon, Lightbulb: Icon, MessageSquare: Icon }
        : id === './locale-provider' ? { default: ({ href, children }) => createElement('a', { href }, children) }
        : id === './reveal' ? { default: ({ as = 'li', children }) => createElement(as, null, children) }
        : id === 'next/navigation' ? { unstable_rethrow() {} }
        : id === '../lib/blog-data' ? { getRecentActivity: async () => [] }
        : id === '../lib/date' ? { formatDate: (v) => v }
        : id === '../lib/i18n/rich' ? { rich: (tpl, vars) => [tpl, ...Object.values(vars)] }
        : id === '../lib/i18n/server' ? i18n
        : require(id),
  })
  const html = renderToStaticMarkup(
    await mod.exports.RecentActivityItems({
      items: [
        { key: 'post-unpub', kind: 'post', created: '2026-12-30', title: '未公开草稿', href: null },
        { key: 'post-pub', kind: 'post', created: '2026-12-29', title: '公开文章', href: '/posts/tech/pub' },
      ],
    }),
  )
  assert.equal(html.includes('未公开草稿'), false, '[30] RecentActivityItems 不得渲染无公开链接的发布条目')
  assert.equal(html.includes('公开文章'), true, '[30] 正常公开文章条目应保留渲染')
}

// 4. Admin: [15] 手记密码开关与值解耦，留空/纯空白阻断发布
{
  const writeSource = readFileSync(new URL('../apps/admin/src/views/manage-notes/write.tsx', import.meta.url), 'utf8')
  assert.ok(
    writeSource.includes('resolveNotePasswordForSubmit') && writeSource.includes('passwordEnabled'),
    '[15] manage-notes/write.tsx 必须使用独立的 passwordEnabled 状态与 resolveNotePasswordForSubmit 校验',
  )
  const guardSource = readFileSync(new URL('../apps/admin/src/utils/write-guards.ts', import.meta.url), 'utf8')
  const guardCode = ts.transpileModule(guardSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const guardMod = { exports: {} }
  vm.runInNewContext(guardCode, { module: guardMod, exports: guardMod.exports })
  const { resolveNotePasswordForSubmit } = guardMod.exports
  assert.equal(resolveNotePasswordForSubmit(true, '').ok, false, '开关开启且密码为空时必须阻断')
  assert.equal(resolveNotePasswordForSubmit(true, '   ').ok, false, '开关开启且密码为纯空白时必须阻断')
  assert.equal(resolveNotePasswordForSubmit(true, null).ok, false, '开关开启且密码为 null 时必须阻断')
  assert.deepEqual(JSON.parse(JSON.stringify(resolveNotePasswordForSubmit(true, 'secret123'))), { ok: true, password: 'secret123' })
  assert.deepEqual(JSON.parse(JSON.stringify(resolveNotePasswordForSubmit(false, ''))), { ok: true, password: null })
  assert.deepEqual(JSON.parse(JSON.stringify(resolveNotePasswordForSubmit(false, 'old'))), { ok: true, password: null })
}

console.log('PASS batch1-visibility (Web + Admin): 15, 30, 32')
