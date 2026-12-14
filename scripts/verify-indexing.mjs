import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// 检查灰度时不让搜索引擎收录的开关（apps/web/lib/indexing.ts，docs/deploy-beta.md）：SITE_NOINDEX=1 时 robots.txt 整站禁止、不给站点地图；
// 没设时照常放行、放行分享图 /api/og，仍挡其余 /api/ 和 /debug。用法：node scripts/verify-indexing.mjs（pnpm verify）
const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const source = readFileSync(new URL('../apps/web/lib/indexing.ts', import.meta.url), 'utf8')
const load = (env) => {
  const module = { exports: {} }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module, exports: module.exports, URL, process: { env } })
  return module.exports
}
const plain = (value) => JSON.parse(JSON.stringify(value))

const hidden = load({ SITE_NOINDEX: '1' })
assert.equal(hidden.hiddenFromSearch(), true)
assert.deepEqual(plain(hidden.robotsFor('https://beta.example.com')), { rules: { userAgent: '*', disallow: '/' } }, '灰度时整站禁止收录，不给站点地图')

const open = load({})
assert.equal(open.hiddenFromSearch(), false)
assert.deepEqual(
  plain(open.robotsFor('https://example.com')),
  { rules: { userAgent: '*', allow: ['/', '/api/og'], disallow: ['/api/', '/debug'] }, sitemap: 'https://example.com/sitemap.xml' },
  '正式上线时放行全站与 /api/og，仍禁止其余 /api/ 与 /debug',
)
assert.equal(load({ SITE_NOINDEX: 'true' }).hiddenFromSearch(), false, '只认 1，免得写错时悄悄挡住正式站')

console.log('PASS 灰度不收录开关：SITE_NOINDEX=1 时 robots 整站禁止，正式站放行 /api/og 且仍挡其余 /api/ 和 /debug')

const beta = load({ SITE_NOINDEX: '1', BETA_SHARE_URLS: 'https://beta.example.com/ https://beta.example.com/notes/10' })
assert.equal(beta.betaShareUrls()[0].origin, 'https://beta.example.com')
assert.deepEqual(plain(beta.robotsFor('').rules), [
  { userAgent: ['Twitterbot', 'Discordbot'], allow: ['/$', '/notes/10$', '/api/og?'], disallow: '/' },
  { userAgent: '*', disallow: '/' },
])
assert.equal(load({ BETA_SHARE_URLS: 'https://beta.example.com/' }).betaShareUrls().length, 0, '正式站不采用测试域名')
