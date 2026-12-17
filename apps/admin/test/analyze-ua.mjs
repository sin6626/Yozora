import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const require = createRequire(new URL('../package.json', import.meta.url))
const ts = require('typescript')

const formatSource = readFileSync(
  new URL('../src/views/analyze/components/format-ua.ts', import.meta.url),
  'utf8',
)
const code = ts.transpileModule(formatSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText
const mod = { exports: {} }
vm.runInNewContext(code, { module: mod, exports: mod.exports })

const { formatBrowser, formatOs } = mod.exports

assert.equal(
  formatBrowser({ name: 'Chrome', version: '158.0.0.0', major: '158' }),
  'Chrome 158',
  'Chromium 冻结版本 .0.0.0 精简为主版本号且不重复 major',
)
assert.equal(
  formatBrowser({ name: 'Chrome', version: '158.0.7204.50', major: '158' }),
  'Chrome 158.0.7204.50',
  'Client Hints 真实完整版本号完整保留且不重复 major',
)
assert.equal(
  formatBrowser({ name: 'Chrome', version: '135.0.0.0', major: '135', type: 'inapp' }),
  'Chrome 135',
  '不拼接 type 字段',
)
assert.equal(
  formatBrowser({ name: 'Edge', version: '135.0.3179.73', major: '135' }),
  'Edge 135.0.3179.73',
)
assert.equal(
  formatBrowser({ name: 'Safari', version: '18.4', major: '18' }),
  'Safari 18.4',
)
assert.equal(
  formatBrowser({ name: 'Firefox', version: '136.0', major: '136' }),
  'Firefox 136.0',
)
assert.equal(formatBrowser({ name: 'Chrome' }), 'Chrome')
assert.equal(formatBrowser({}), 'N/A')
assert.equal(formatBrowser(undefined), 'N/A')
assert.equal(formatBrowser(null), 'N/A')

assert.equal(formatOs({ name: 'Windows', version: '11' }), 'Windows 11')
assert.equal(formatOs({ name: 'macOS', version: '15.4.0' }), 'macOS 15.4.0')
assert.equal(formatOs({ name: 'Android', version: '15.0.0' }), 'Android 15.0.0')
assert.equal(formatOs({ name: 'Linux' }), 'Linux')
assert.equal(formatOs({}), 'N/A')
assert.equal(formatOs(undefined), 'N/A')
assert.equal(formatOs(null), 'N/A')

const tableSource = readFileSync(
  new URL('../src/views/analyze/components/analyze-data-table.tsx', import.meta.url),
  'utf8',
)
assert.ok(!tableSource.includes('Object.values(ua.browser)'), '不再使用 Object.values(ua.browser)')
assert.ok(!tableSource.includes('Object.values(ua.os)'), '不再使用 Object.values(ua.os)')
const keys = [...tableSource.matchAll(/\bkey:\s*'([^']+)'/g)].map((m) => m[1])
assert.equal(new Set(keys).size, keys.length, `表格列 key 必须唯一，当前：${JSON.stringify(keys)}`)
assert.ok(keys.includes('browser') && keys.includes('os') && keys.includes('ua'), `应包含 browser/os/ua 独立 key：${JSON.stringify(keys)}`)

console.log('PASS admin analyze UA formatting and unique column keys')
