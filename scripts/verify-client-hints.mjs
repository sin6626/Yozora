import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }

function loadTs(relPath, mocks = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(relPath, import.meta.url), 'utf8'), { compilerOptions }).outputText
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    URL,
    URLSearchParams,
    Headers,
    Response,
    Request,
    AbortController,
    AbortSignal,
    performance,
    setTimeout,
    clearTimeout,
    console,
    process,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
    ...globals,
  })
  return mod.exports
}

const plain = (value) => JSON.parse(JSON.stringify(value))

// 1. Chromium high-entropy values: caches once, filters GREASE brands, omits empty fields
let calls = 0
const chOk = loadTs('../apps/web/lib/client-hints.ts', {}, {
  navigator: {
    userAgentData: {
      getHighEntropyValues: async (hints) => {
        calls++
        assert.deepEqual(plain(hints), ['platform', 'platformVersion', 'model', 'fullVersionList'])
        return {
          platform: 'Windows',
          platformVersion: '15.0.0',
          model: '',
          fullVersionList: [
            { brand: 'Not(A:Brand', version: '99.0.0.0' },
            { brand: 'Chromium', version: '135.0.7049.84' },
            { brand: 'Google Chrome', version: '135.0.7049.84' },
          ],
        }
      },
    },
  },
})

const first = await chOk.readClientHints()
const second = await chOk.readClientHints()
assert.equal(calls, 1, '整个 SPA 会话只请求一次高熵值')
assert.deepEqual(plain(first), {
  chPlatform: 'Windows',
  chPlatformVersion: '15.0.0',
  chFullVersionList: 'Chromium;v=135.0.7049.84,Google Chrome;v=135.0.7049.84',
})
assert.deepEqual(plain(second), plain(first))

// 2. Android mobile with model
const chAndroid = loadTs('../apps/web/lib/client-hints.ts', {}, {
  navigator: {
    userAgentData: {
      getHighEntropyValues: async () => ({
        platform: 'Android',
        platformVersion: '15.0.0',
        model: 'Pixel 9',
        fullVersionList: [{ brand: 'Google Chrome', version: '135.0.7049.84' }],
      }),
    },
  },
})
assert.deepEqual(plain(await chAndroid.readClientHints()), {
  chPlatform: 'Android',
  chPlatformVersion: '15.0.0',
  chModel: 'Pixel 9',
  chFullVersionList: 'Google Chrome;v=135.0.7049.84',
})

// 2b. All-zero placeholder platformVersion (0.0.0 / 0.0 / 0) is omitted
for (const zeroVer of ['0.0.0', '0.0', '0']) {
  const chZero = loadTs('../apps/web/lib/client-hints.ts', {}, {
    navigator: {
      userAgentData: {
        getHighEntropyValues: async () => ({
          platform: 'Linux',
          platformVersion: zeroVer,
          model: '',
          fullVersionList: [{ brand: 'Google Chrome', version: '135.0.7049.84' }],
        }),
      },
    },
  })
  const out = plain(await chZero.readClientHints())
  assert.equal(out.chPlatformVersion, undefined, `全零占位 platformVersion (${zeroVer}) 应被过滤`)
  assert.equal(out.chPlatform, 'Linux')
  assert.equal(out.chFullVersionList, 'Google Chrome;v=135.0.7049.84')
}

// 3. Safari / Firefox without userAgentData degrades silently to empty object
const chUnsupported = loadTs('../apps/web/lib/client-hints.ts', {}, { navigator: {} })
assert.deepEqual(plain(await chUnsupported.readClientHints()), {})

// 4. Permission error / rejection degrades silently without throwing
const chError = loadTs('../apps/web/lib/client-hints.ts', {}, {
  navigator: {
    userAgentData: {
      getHighEntropyValues: async () => {
        throw new Error('NotAllowedError')
      },
    },
  },
})
assert.deepEqual(plain(await chError.readClientHints()), {})

// 5. Slow browser API falls back after short timeout without blocking pageview
const chTimeout = loadTs('../apps/web/lib/client-hints.ts', {}, {
  navigator: {
    userAgentData: {
      getHighEntropyValues: () => new Promise(() => {}),
    },
  },
})
const t0 = Date.now()
assert.deepEqual(plain(await chTimeout.readClientHints(50)), {})
assert.ok(Date.now() - t0 < 500, '超时兜底不应长时间阻塞')

// 6. proxy.ts Accept-CH header check (preserves Vary and skips static files)
const nextServer = require('next/server')
const i18nConfig = loadTs('../apps/web/lib/i18n/config.ts')
const proxyMod = loadTs(
  '../apps/web/proxy.ts',
  { 'next/server': nextServer, './lib/i18n/config': i18nConfig },
  {
    fetch: async () => new Response(JSON.stringify({ enabled: true, languages: ['en'] }), { status: 200 }),
  },
)
const zhRes = await proxyMod.proxy(new nextServer.NextRequest('http://127.0.0.1:2323/posts'))
assert.equal(
  zhRes.headers.get('accept-ch'),
  'Sec-CH-UA-Platform-Version, Sec-CH-UA-Model, Sec-CH-UA-Full-Version-List',
  '中文页面响应应下发 Accept-CH',
)
assert.equal(zhRes.headers.get('vary'), 'Accept-Language, Cookie', 'Vary 不应被破坏')

const enRes = await proxyMod.proxy(new nextServer.NextRequest('http://127.0.0.1:2323/en/posts'))
assert.equal(
  enRes.headers.get('accept-ch'),
  'Sec-CH-UA-Platform-Version, Sec-CH-UA-Model, Sec-CH-UA-Full-Version-List',
  '外文页面响应应下发 Accept-CH',
)

const staticRes = await proxyMod.proxy(new nextServer.NextRequest('http://127.0.0.1:2323/favicon.ico'))
assert.equal(staticRes.headers.get('accept-ch'), null, '静态资源不下发 Accept-CH')

console.log('PASS web client-hints collection, timeout/error fallback, and proxy Accept-CH')
