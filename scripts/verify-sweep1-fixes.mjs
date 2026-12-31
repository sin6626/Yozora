// Sweep Round 1 缺陷防线与真实行为回归测试（BUG-01 / BUG-02 / BUG-03 / BUG-04）：
// - [BUG-01] 静态扫描 apps/web/app/** 严禁同级目录出现多个动态段目录（[a] vs [b] / [...b] / [[...b]]），
//            并真实执行 notes/[...segments]/page.tsx 验证 1 段、4 段与其他段数的分派行为；
// - [BUG-02] AST 扫描 apps/admin/src/** 所有 new Sortable(...) 的类名选项，严禁包含空格，并验证 page-sort-chosen 样式；
// - [BUG-03] 校验 YOZORA_INTERNAL_KEY < 32 字符前置零请求跳过、401/403/404 与构建期不可达脱敏降级、运行期 503 仍不落 1h 缓存；
// - [BUG-04] 验证 Admin 博文外链对含 & # ? 空格 点号 中文的分类/文章 slug 分段编码且不再存在裸拼模板。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = fileURLToPath(new URL('..', import.meta.url))
const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = webRequire('typescript')
const React = webRequire('react')

// =========================================================================
// 1. [BUG-01] Web 动态路由同级冲突静态防线 + notes/[...segments] 真实分派
// =========================================================================
{
  const { getSortedRoutes } = webRequire('next/dist/shared/lib/router/utils/sorted-routes')
  const appRoot = join(root, 'apps/web/app')
  const discoveredRoutes = []

  // 1) 反证防线有效：原 BUG-01 冲突路由必须被 Next.js 官方 getSortedRoutes 拦下
  assert.throws(
    () => getSortedRoutes(['/[locale]/notes/[nid]', '/[locale]/notes/[year]/[month]/[day]/[slug]']),
    /different slug names for the same dynamic path/i,
    '[BUG-01] 防线必须能捕获同级 [nid] vs [year] 动态段冲突',
  )

  // 2) 递归扫描 apps/web/app/** 所有 page/route 路由，并校验同级槽位冲突与 Next.js getSortedRoutes
  const singleDynRe = /^\[[^.\]][^\]]*\]$/
  const catchAllRe = /^\[\.\.\.[^\]]+\]$/
  const optCatchAllRe = /^\[\[\.\.\.[^\]]+\]\]$/
  const conflicts = []

  function scanAppDir(dir, segments = []) {
    const entries = readdirSync(dir, { withFileTypes: true })
    const singleDyn = []
    const catchAll = []
    const optCatchAll = []
    let hasEndpoint = false

    for (const entry of entries) {
      if (entry.isFile() && /^(?:page|route)\.(?:tsx?|jsx?|mdx?)$/.test(entry.name)) {
        hasEndpoint = true
        continue
      }
      if (!entry.isDirectory()) continue
      // 跳过平行路由插槽目录（@slot）与路由组（(group)）本身作为路径段，仅展开其内部路由
      if (entry.name.startsWith('@')) {
        scanAppDir(join(dir, entry.name), segments)
        continue
      }
      if (entry.name.startsWith('(') && entry.name.endsWith(')')) {
        scanAppDir(join(dir, entry.name), segments)
        continue
      }
      if (optCatchAllRe.test(entry.name)) optCatchAll.push(entry.name)
      else if (catchAllRe.test(entry.name)) catchAll.push(entry.name)
      else if (singleDynRe.test(entry.name)) singleDyn.push(entry.name)
      scanAppDir(join(dir, entry.name), [...segments, entry.name])
    }

    if (hasEndpoint) {
      discoveredRoutes.push('/' + segments.join('/'))
    }
    if (singleDyn.length > 1) {
      conflicts.push({ parent: relative(root, dir), kind: 'single', segments: singleDyn.sort() })
    }
    if (catchAll.length + optCatchAll.length > 1) {
      conflicts.push({ parent: relative(root, dir), kind: 'catch-all', segments: [...catchAll, ...optCatchAll].sort() })
    }
  }

  scanAppDir(appRoot)
  assert.deepEqual(
    conflicts,
    [],
    `[BUG-01] 同级目录发现冲突的动态路由段，会导致 next start/dev 启动即崩：${JSON.stringify(conflicts)}`,
  )
  assert.ok(discoveredRoutes.includes('/[locale]/notes/[...segments]'), '[BUG-01] 应存在合并后的 /[locale]/notes/[...segments] 路由')
  const sorted = getSortedRoutes(discoveredRoutes)
  assert.ok(sorted.length === discoveredRoutes.length, '[BUG-01] 全站路由必须无冲突通过 Next.js getSortedRoutes 校验')

  // 真实加载 apps/web/app/[locale]/notes/[...segments]/page.tsx 验证分派契约
  const routePath = 'apps/web/app/[locale]/notes/[...segments]/page.tsx'
  const routeCode = ts.transpileModule(readFileSync(join(root, routePath), 'utf8'), {
    fileName: routePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText

  const calls = []
  const NOT_FOUND = new Error('NEXT_NOT_FOUND')
  const mod = { exports: {} }
  vm.runInNewContext(routeCode, {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id === 'react') return React
      if (id === 'next/navigation') return { notFound() { throw NOT_FOUND } }
      if (id === '@/components/page-loading') return { default: () => null }
      if (id === '@/lib/page-metadata') {
        return {
          noteMetadata: async (p) => {
            const resolved = await p
            calls.push(['meta:nid', resolved])
            return { title: `nid:${resolved.nid}` }
          },
          noteDateMetadata: async (p) => {
            const resolved = await p
            calls.push(['meta:date', resolved])
            return { title: `date:${resolved.year}/${resolved.month}/${resolved.day}/${resolved.slug}` }
          },
        }
      }
      if (id === '@/components/note-detail') {
        return {
          default: async ({ params }) => {
            const resolved = await params
            calls.push(['body:nid', resolved])
            return null
          },
          NoteDateDetail: async ({ params }) => {
            const resolved = await params
            calls.push(['body:date', resolved])
            return null
          },
        }
      }
      return webRequire(id)
    },
  })

  const plain = (v) => JSON.parse(JSON.stringify(v))

  // 1 段 -> nid
  assert.deepEqual(
    plain(await mod.exports.generateMetadata({ params: Promise.resolve({ locale: 'zh', segments: ['14'] }) })),
    { title: 'nid:14' },
  )
  // 4 段 -> year/month/day/slug
  assert.deepEqual(
    plain(await mod.exports.generateMetadata({ params: Promise.resolve({ locale: 'zh', segments: ['2026', '5', '1', 'night-rain'] }) })),
    { title: 'date:2026/5/1/night-rain' },
  )
  // 2 / 3 / 5 段 -> generateMetadata 返回 {}
  for (const bad of [['2026', '5'], ['2026', '5', '1'], ['a', 'b', 'c', 'd', 'e']]) {
    assert.deepEqual(
      plain(await mod.exports.generateMetadata({ params: Promise.resolve({ locale: 'zh', segments: bad }) })),
      {},
      `[BUG-01] 非法段数 ${bad.length} 的 generateMetadata 必须返回空对象`,
    )
  }

  // 页面正文分派：提取 Suspense 子组件 NoteRouteBody 真实执行
  const execPageBody = async (segments) => {
    const suspenseEl = await mod.exports.default({ params: Promise.resolve({ locale: 'zh', segments }) })
    const routeBodyEl = suspenseEl.props.children
    const targetEl = await routeBodyEl.type(routeBodyEl.props)
    if (targetEl && typeof targetEl.type === 'function') {
      await targetEl.type(targetEl.props)
    }
  }
  await execPageBody(['14'])
  await execPageBody(['2026', '5', '1', 'night-rain'])
  for (const bad of [['2026', '5'], ['2026', '5', '1'], ['a', 'b', 'c', 'd', 'e']]) {
    await assert.rejects(() => execPageBody(bad), (err) => err === NOT_FOUND, `[BUG-01] 段数 ${bad.length} 必须触发 notFound()`)
  }
  assert.deepEqual(plain(calls), [
    ['meta:nid', { nid: '14' }],
    ['meta:date', { year: '2026', month: '5', day: '1', slug: 'night-rain' }],
    ['body:nid', { nid: '14' }],
    ['body:date', { year: '2026', month: '5', day: '1', slug: 'night-rain' }],
  ])
}

// =========================================================================
// 2. [BUG-02] Admin SortableJS 类名配置 AST 防线（严禁含空格）
// =========================================================================
{
  const adminSrcRoot = join(root, 'apps/admin/src')
  const classOptionNames = new Set(['chosenClass', 'ghostClass', 'dragClass', 'fallbackClass', 'swapClass'])
  const violations = []
  let sortableCount = 0

  function collectFiles(dir) {
    const out = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...collectFiles(full))
      else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full)
    }
    return out
  }

  for (const file of collectFiles(adminSrcRoot)) {
    const src = readFileSync(file, 'utf8')
    if (!src.includes('Sortable')) continue
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2022, true)
    const visit = (node) => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'Sortable' &&
        node.arguments &&
        node.arguments.length >= 2 &&
        ts.isObjectLiteralExpression(node.arguments[1])
      ) {
        sortableCount += 1
        for (const prop of node.arguments[1].properties) {
          if (!ts.isPropertyAssignment(prop)) continue
          const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null
          if (!name || !classOptionNames.has(name)) continue
          if (!ts.isStringLiteral(prop.initializer) && !ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
            violations.push(`${relative(root, file)}: ${name} 必须是静态单类名字符串`)
            continue
          }
          const value = prop.initializer.text
          if (!value || /\s/.test(value)) {
            violations.push(`${relative(root, file)}: ${name}=${JSON.stringify(value)} 包含空格或为空，会触发 DOMTokenList InvalidCharacterError`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.ok(sortableCount >= 1, '[BUG-02] 应至少扫描到 1 处 SortableJS 配置')
  assert.deepEqual(violations, [], `[BUG-02] SortableJS 类名配置违规：${violations.join('; ')}`)

  const adminCss = readFileSync(join(root, 'apps/admin/src/index.css'), 'utf8')
  assert.match(adminCss, /\.page-sort-chosen\s*\{/, '[BUG-02] index.css 必须提供 .page-sort-chosen 浅色高亮样式')
  assert.match(adminCss, /html\.dark\s+\.page-sort-chosen\s*\{/, '[BUG-02] index.css 必须提供 html.dark .page-sort-chosen 暗色高亮样式')
}

// =========================================================================
// 3. [BUG-03] 小本子短密钥 (<32) 零请求跳过、401/403/404 与构建期降级
// =========================================================================
{
  const dateCode = ts.transpileModule(readFileSync(join(root, 'apps/web/lib/date.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const dateMod = { exports: {} }
  vm.runInNewContext(dateCode, { module: dateMod, exports: dateMod.exports, require: webRequire })

  const nbLibCode = ts.transpileModule(readFileSync(join(root, 'apps/web/lib/notebook.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const nbLib = { exports: {} }
  vm.runInNewContext(nbLibCode, {
    module: nbLib,
    exports: nbLib.exports,
    require: (id) => (id === './date' ? dateMod.exports : webRequire(id)),
    URL,
    URLSearchParams,
  })

  function loadNotebookData({ env, fetcher }) {
    const src = readFileSync(join(root, 'apps/web/lib/notebook-data.ts'), 'utf8')
    const code = ts.transpileModule(src, {
      fileName: 'apps/web/lib/notebook-data.ts',
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const mod = { exports: {} }
    const g = {}
    vm.runInNewContext(code, {
      module: mod,
      exports: mod.exports,
      globalThis: g,
      process: { env },
      fetch: fetcher,
      require: (id) => {
        if (id === 'next/cache') return { cacheLife() {}, cacheTag() {}, revalidateTag() {} }
        if (id === 'next/navigation') {
          return {
            unstable_rethrow(err) {
              if (err && typeof err === 'object' && 'digest' in err) throw err
            },
          }
        }
        if (id === 'next/server') return { connection: async () => {} }
        if (id === './notebook') return nbLib.exports
        return webRequire(id)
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
      console,
      setTimeout,
      clearTimeout,
    })
    return mod.exports
  }

  // (3a) 短密钥 (< 32 字符)：0 次网络请求，直接回退环境变量判断
  let shortKeyFetches = 0
  const shortKeyMod = loadNotebookData({
    env: {
      MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2',
      YOZORA_INTERNAL_KEY: 'sweep1-short-key',
    },
    fetcher: async () => {
      shortKeyFetches += 1
      return new Response('forbidden', { status: 403 })
    },
  })
  assert.strictEqual(await shortKeyMod.isNotebookConfigured(), false, '[BUG-03] 短密钥且无 env 配置返回 false')
  assert.strictEqual(await shortKeyMod.cachedCoreNotebookConfigured(), false, '[BUG-03] 短密钥直调 cachedCoreNotebookConfigured 不发请求')
  const shortCfg = await shortKeyMod.resolveNotebookRuntimeConfig()
  assert.strictEqual(shortCfg.repo, '')
  assert.strictEqual(shortKeyFetches, 0, '[BUG-03] 短密钥 (< 32 字符) 必须前置跳过，绝不发送必败 403 请求')

  // (3b) 合法 64 位密钥但 Core 返回 401/403/404：脱敏返回 false（不抛错炸预渲染）
  const validKey64 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  for (const status of [401, 403, 404]) {
    const mod = loadNotebookData({
      env: { MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2', YOZORA_INTERNAL_KEY: validKey64 },
      fetcher: async () => new Response('denied', { status }),
    })
    assert.strictEqual(
      await mod.cachedCoreNotebookConfigured(),
      false,
      `[BUG-03] HTTP ${status} 必须优雅降级返回布尔值而非抛错击穿预渲染`,
    )
  }

  // (3c) 构建期 (phase-production-build) 上游不可达/503：优雅降级不炸 next build；运行期 503 仍抛错不落缓存
  const buildErrMod = loadNotebookData({
    env: {
      NEXT_PHASE: 'phase-production-build',
      MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2',
      YOZORA_INTERNAL_KEY: validKey64,
    },
    fetcher: async () => { throw new Error('ECONNREFUSED') },
  })
  assert.strictEqual(await buildErrMod.cachedCoreNotebookConfigured(), false, '[BUG-03] 构建期 Core 不可达优雅降级，不炸 next build')

  const build503Mod = loadNotebookData({
    env: {
      NEXT_PHASE: 'phase-production-build',
      MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2',
      YOZORA_INTERNAL_KEY: validKey64,
    },
    fetcher: async () => new Response('down', { status: 503 }),
  })
  assert.strictEqual(await build503Mod.cachedCoreNotebookConfigured(), false, '[BUG-03] 构建期 Core 503 优雅降级，不炸 next build')

  const runtime503Mod = loadNotebookData({
    env: {
      MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2',
      YOZORA_INTERNAL_KEY: validKey64,
    },
    fetcher: async () => new Response('down', { status: 503 }),
  })
  await assert.rejects(
    () => runtime503Mod.cachedCoreNotebookConfigured(),
    /status_503/,
    '[BUG-03] 运行期瞬时 503 仍必须抛错，绝不把临时故障写入 1 小时缓存',
  )
}

// =========================================================================
// 4. [BUG-04] Admin 博文列表外链分段编码回归与无裸拼模板检查
// =========================================================================
{
  const urlSlugCode = ts.transpileModule(readFileSync(join(root, 'apps/admin/src/utils/url-slug.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const urlSlug = { exports: {} }
  vm.runInNewContext(urlSlugCode, { module: urlSlug, exports: urlSlug.exports })

  const { buildExternalUrl, buildPostPublicPath } = urlSlug.exports
  const cases = [
    ['dev & ops', 'a#b?c d.e 中文'],
    ['c#', '100% ready?v=1&x=2'],
    ['后端/笔记', 'v1.2.3 release'],
  ]
  for (const [cat, slug] of cases) {
    const full = buildExternalUrl('https://sin6626.me/', buildPostPublicPath(cat, slug))
    const parsed = new URL(full)
    assert.equal(parsed.origin, 'https://sin6626.me')
    assert.equal(parsed.search, '', `[BUG-04] ? 必须被编码进路径而非截断为 query：${full}`)
    assert.equal(parsed.hash, '', `[BUG-04] # 必须被编码进路径而非截断为 hash：${full}`)
    const [, prefix, encCat, encSlug] = parsed.pathname.split('/')
    assert.equal(prefix, 'posts')
    assert.equal(decodeURIComponent(encCat), cat)
    assert.equal(decodeURIComponent(encSlug), slug)
  }

  // AST 检查 manage-posts/list.tsx 不再包含裸拼 /posts/ 模板字面量
  const postListFile = join(root, 'apps/admin/src/views/manage-posts/list.tsx')
  const postListSrc = readFileSync(postListFile, 'utf8')
  const sf = ts.createSourceFile(postListFile, postListSrc, ts.ScriptTarget.ES2022, true)
  const rawTemplates = []
  let buildPostCallCount = 0
  const walkPostList = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'buildPostPublicPath') {
      buildPostCallCount += 1
    }
    if (ts.isTemplateExpression(node)) {
      const text = node.getText(sf)
      if (/\/posts\/\$\{/.test(text) && !text.includes('/posts/edit?id=')) {
        rawTemplates.push(text)
      }
    }
    ts.forEachChild(node, walkPostList)
  }
  walkPostList(sf)
  assert.deepEqual(rawTemplates, [], `[BUG-04] manage-posts/list.tsx 仍存在裸拼文章外链模板：${rawTemplates.join(', ')}`)
  assert.ok(buildPostCallCount >= 2, '[BUG-04] manage-posts/list.tsx 卡片与表格视图均必须调用 buildPostPublicPath')
}

console.log('PASS Sweep Round 1 regressions (BUG-01 route conflict + dispatch, BUG-02 SortableJS single class, BUG-03 notebook short-key/403/build fallback, BUG-04 post list URL encoding)')
