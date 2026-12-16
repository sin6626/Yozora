// 后台「设定 → 友人帐」端到端回归测试（零日常库污染、零 publish.json 依赖）。
// 所有 Core 请求（含登录态检查、/options/url、/options/yuujinchou、/options/yuujinchou/test 等）
// 均在浏览器 Fetch.enable 层由内存夹具应答，任何未命中夹具的请求记入 leaked 并判失败。
//
// 用法：
//   ADMIN_URL=http://127.0.0.1:9528 CORE_URL=http://127.0.0.1:2333 node scripts/e2e/admin-yuujinchou-settings.mjs
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { openBrowser, sleep } from '../headless-browser.mjs'
import { fakeSocket } from './helpers.mjs'

const admin = (process.env.ADMIN_URL ?? 'http://127.0.0.1:9528').replace(/\/$/, '')
const core = (process.env.CORE_URL ?? process.env.MIX_SPACE_API_URL ?? 'http://127.0.0.1:2333').replace(/\/$/, '')
const adminOrigin = new URL(admin).origin
const screenshotDir = process.env.SCREENSHOT_DIR?.trim() || ''

const KNOWN_PREFIXES = ['github_pat_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']
function maskSecret(raw) {
  const value = (raw ?? '').trim()
  if (!value) return ''
  if (value.length < 12) return '••••••••'
  const tail = value.slice(-4)
  const prefix = KNOWN_PREFIXES.find((p) => value.startsWith(p))
  return prefix ? `${prefix}••••${tail}` : `••••${tail}`
}

const state = {
  repo: '',
  ref: '',
  token: '',
  webhookSecret: '',
  updatedAt: null,
}

function buildPublicView() {
  const repo = state.repo.trim()
  const ref = state.ref.trim()
  const tokenConfigured = state.token.trim().length > 0
  const webhookSecretConfigured = state.webhookSecret.trim().length > 0
  const status =
    repo && tokenConfigured
      ? 'configured'
      : repo || ref || tokenConfigured || webhookSecretConfigured
        ? 'partial'
        : 'empty'
  return {
    repo,
    ref,
    tokenConfigured,
    tokenMasked: maskSecret(state.token),
    webhookSecretConfigured,
    webhookSecretMasked: maskSecret(state.webhookSecret),
    status,
    updatedAt: state.updatedAt,
  }
}

let nextTestResponse = {
  ok: true,
  repo: 'sin6626/shin-friends',
  ref: 'main',
  characterCount: 3,
  publicCount: 2,
  lockedCount: 1,
  generatedAt: '2026-12-16T12:00:00+08:00',
  latencyMs: 96,
}

const patchedPayloads = []
const testPayloads = []
const leaked = []

function corsHeaders(reqHeaders = {}) {
  const reqAllow =
    reqHeaders['access-control-request-headers'] ||
    reqHeaders['Access-Control-Request-Headers'] ||
    'authorization, content-type, x-api-key'
  return [
    { name: 'Access-Control-Allow-Origin', value: adminOrigin },
    { name: 'Access-Control-Allow-Credentials', value: 'true' },
    { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, PUT, DELETE, OPTIONS' },
    { name: 'Access-Control-Allow-Headers', value: reqAllow },
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
  ]
}

const interceptOrigins = [
  ...new Set([
    new URL(core).origin,
    'http://127.0.0.1:2533',
    'http://127.0.0.1:2333',
    'http://localhost:2533',
    'http://localhost:2333',
  ]),
]

const b = await openBrowser({ port: 9366 })

const waitForSelector = async (selector, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = await b.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
    if (found) return
    await sleep(100)
  }
  throw new Error(`等待元素超时: ${selector}`)
}

const waitForCondition = async (expr, label, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await b.evaluate(expr)) return
    await sleep(100)
  }
  throw new Error(`等待条件超时: ${label}`)
}

const setInput = async (testid, value) => {
  await b.evaluate(`(() => {
    const el = document.querySelector('[data-testid="${testid}"]');
    if (!el) throw new Error('missing input: ${testid}');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await sleep(120)
}

const clickTestId = async (testid) => {
  await b.evaluate(`(() => {
    const el = document.querySelector('[data-testid="${testid}"]');
    if (!el) throw new Error('missing button: ${testid}');
    el.scrollIntoView({ block: 'center' });
    el.click();
  })()`)
  await sleep(150)
}

const setTheme = async (scheme) => {
  await b.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: scheme }],
  })
  await waitForCondition(
    `document.documentElement.classList.contains('dark') === ${scheme === 'dark'}`,
    `切换 ${scheme} 主题`,
  )
  await sleep(200)
}

const capture = async (name) => {
  if (!screenshotDir) return
  mkdirSync(screenshotDir, { recursive: true })
  const { result } = await b.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(path.join(screenshotDir, name), Buffer.from(result.data, 'base64'))
}

const assertNoHorizontalOverflow = async (label) => {
  const metrics = await b.evaluate(`(() => {
    const doc = document.documentElement;
    const root = document.querySelector('[data-testid="yuujinchou-settings-root"]');
    const scrollBox = root?.closest('.n-scrollbar-container');
    const panel = root?.parentElement;
    const rect = root?.getBoundingClientRect();
    const saveRect = root?.querySelector('[data-testid="yuujinchou-save-bar"]')?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: doc.scrollWidth,
      rootVisible: Boolean(root && rect && rect.width > 0 && rect.height > 0),
      scrollBoxOverflow: scrollBox ? scrollBox.scrollWidth - scrollBox.clientWidth : 0,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
      rootRight: rect ? rect.right : 0,
      saveBarRight: saveRect ? saveRect.right : 0,
      saveBarLeft: saveRect ? saveRect.left : 0,
    };
  })()`)
  assert.equal(metrics.rootVisible, true, `${label}: yuujinchou-settings-root 必须可见`)
  assert.ok(
    metrics.docScrollWidth <= metrics.innerWidth + 1,
    `${label}: 页面出现横向溢出 (docScrollWidth=${metrics.docScrollWidth}, innerWidth=${metrics.innerWidth})`,
  )
  assert.ok(metrics.scrollBoxOverflow <= 1, `${label}: 滚动容器出现横向溢出`)
  assert.ok(metrics.panelOverflow <= 1, `${label}: 面板外框出现横向溢出`)
  assert.ok(
    metrics.rootRight <= metrics.innerWidth + 1 && metrics.saveBarRight <= metrics.innerWidth + 1 && metrics.saveBarLeft >= -1,
    `${label}: 内容越出视口边界 (${JSON.stringify(metrics)})`,
  )
}

try {
  await b.setViewport(1920, 991)
  await b.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `${fakeSocket}
window.__copied = [];
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (text) => { window.__copied.push(String(text)); },
    readText: async () => window.__copied.at(-1) ?? '',
  },
});`,
  })

  await b.send('Fetch.enable', {
    patterns: interceptOrigins.map((origin) => ({ urlPattern: `${origin}/*` })),
  })

  b.listeners.push((m) => {
    if (m.method !== 'Fetch.requestPaused') return
    const { requestId, request } = m.params
    const url = new URL(request.url)
    const pathname = url.pathname.replace(/^\/api\/v2/, '')
    const method = request.method.toUpperCase()

    const fulfill = (body, status = 200) =>
      b.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: corsHeaders(request.headers),
        body: body === null ? '' : Buffer.from(JSON.stringify(body)).toString('base64'),
      })

    if (method === 'OPTIONS') return fulfill(null, 204)
    if (method === 'GET' && pathname === '/') return fulfill({ name: 'mx-space', version: 'fixture' })
    if (method === 'GET' && pathname === '/options') {
      return fulfill({
        seo: { title: 'Sin Personal Space', description: '' },
        url: { webUrl: 'https://sin6626.me', adminUrl: admin, serverUrl: core, wsUrl: core },
        yuujinchouOptions: {
          repo: state.repo.trim(),
          ref: state.ref.trim(),
          token: '',
          webhookSecret: '',
          updatedAt: state.updatedAt ?? '',
        },
      })
    }
    if (method === 'GET' && pathname === '/owner/check_logged') return fulfill({ ok: 1 })
    if (method === 'GET' && pathname === '/owner') {
      return fulfill({
        id: 'owner-fixture-001',
        name: 'Sin',
        username: 'sin',
        mail: 'sin@example.com',
        avatar: '',
        url: 'https://sin6626.me',
        introduce: 'fixture owner',
      })
    }
    if (method === 'GET' && pathname === '/config/form-schema') {
      return fulfill({
        groups: [{ key: 'seo', title: 'SEO', description: '站点信息', sections: [] }],
      })
    }
    if (method === 'GET' && pathname === '/options/url') {
      return fulfill({
        data: {
          webUrl: 'https://sin6626.me',
          adminUrl: admin,
          serverUrl: core,
          wsUrl: core,
        },
      })
    }
    if (method === 'GET' && pathname === '/options/yuujinchou') {
      return fulfill(buildPublicView())
    }
    if (method === 'PATCH' && pathname === '/options/yuujinchou') {
      const payload = JSON.parse(request.postData || '{}')
      patchedPayloads.push(payload)
      if (typeof payload.repo === 'string') state.repo = payload.repo.trim()
      if (typeof payload.ref === 'string') state.ref = payload.ref.trim()
      if (payload.clearToken) state.token = ''
      else if (typeof payload.token === 'string' && payload.token.trim()) state.token = payload.token.trim()
      if (payload.clearWebhookSecret) state.webhookSecret = ''
      else if (typeof payload.webhookSecret === 'string' && payload.webhookSecret.trim()) {
        state.webhookSecret = payload.webhookSecret.trim()
      }
      state.updatedAt = '2026-12-16T16:30:00.000Z'
      return fulfill(buildPublicView())
    }
    if (method === 'POST' && pathname === '/options/yuujinchou/test') {
      const payload = JSON.parse(request.postData || '{}')
      testPayloads.push(payload)
      return fulfill(nextTestResponse)
    }
    leaked.push(`${method} ${request.url}`)
    return b.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
  })

  // 1. 打开设定 → 友人帐（初始空态）
  await b.goto(`${admin}/#/setting?group=yuujinchou`, 2500)
  await waitForSelector('[data-testid="yuujinchou-status-badge"]')

  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-status-badge"]').dataset.status`), 'empty')
  assert.match(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-updated-at"]').textContent`), /尚未在后台保存过/)
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-token-status"]').dataset.state`), 'empty')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-secret-status"]').dataset.state`), 'empty')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="yuujinchou-webhook-url"]').textContent.trim()`),
    'https://sin6626.me/api/webhooks/yuujinchou',
  )
  await clickTestId('yuujinchou-webhook-url-copy-btn')
  assert.equal(await b.evaluate(`window.__copied.at(-1)`), 'https://sin6626.me/api/webhooks/yuujinchou')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-save-bar"]').dataset.dirty`), 'false')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-save-btn"]').disabled`), true)

  // 2. 填写仓库/分支/PAT + 生成 64-hex Secret + 复制 + 保存
  const rawPat = 'github_pat_yuu_e2e_token_9876543210'
  await setInput('yuujinchou-repo-input', 'sin6626/shin-friends')
  await setInput('yuujinchou-ref-input', 'main')
  await setInput('yuujinchou-token-input', rawPat)
  await clickTestId('yuujinchou-secret-generate-btn')

  const generatedSecret = await b.evaluate(`document.querySelector('[data-testid="yuujinchou-secret-input"]').value`)
  assert.match(generatedSecret, /^[0-9a-f]{64}$/, '一键生成必须输出 64 位小写 hex Secret')
  await clickTestId('yuujinchou-secret-copy-btn')
  assert.equal(await b.evaluate(`window.__copied.at(-1)`), generatedSecret)
  await clickTestId('yuujinchou-save-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="yuujinchou-status-badge"]')?.dataset.status === 'configured'`,
    '保存后进入 configured 态',
  )

  // 3. 验证脱敏展示与零明文泄漏
  assert.deepEqual(patchedPayloads[0], {
    repo: 'sin6626/shin-friends',
    ref: 'main',
    token: rawPat,
    webhookSecret: generatedSecret,
  })
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-token-masked"]').textContent.trim()`), 'github_pat_••••3210')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-secret-masked"]').textContent.trim()`), `••••${generatedSecret.slice(-4)}`)
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-token-input"]').value`), '')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-secret-input"]').value`), '')
  const leakCheck = await b.evaluate(`(() => {
    const hay = document.body.innerHTML + '\\n' + JSON.stringify(Object.entries(localStorage)) + '\\n' + JSON.stringify(Object.entries(sessionStorage));
    return { hasPat: hay.includes(${JSON.stringify(rawPat)}), hasSecret: hay.includes(${JSON.stringify(generatedSecret)}) };
  })()`)
  assert.deepEqual(leakCheck, { hasPat: false, hasSecret: false }, 'DOM/Storage 不得残留任何密钥明文')

  // 4. 测试连接成功（核对角色计数）+ 双主题双视口零溢出
  await clickTestId('yuujinchou-test-btn')
  await waitForSelector('[data-testid="yuujinchou-test-result"]')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-test-result"]').dataset.resultOk`), 'true')
  assert.match(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-test-result"]').textContent`), /3 位角色.*公开 2.*封印 1/)

  await setTheme('light')
  await assertNoHorizontalOverflow('desktop-light')
  await capture('yuu-desktop-light.png')
  await setTheme('dark')
  await assertNoHorizontalOverflow('desktop-dark')
  await capture('yuu-desktop-dark.png')

  await b.setViewport(375, 812)
  await b.evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(600)
  const detailVisibleOnMobile = await b.evaluate(`(() => {
    const el = document.querySelector('[data-testid="yuujinchou-settings-root"]');
    return Boolean(el && el.getBoundingClientRect().width > 0);
  })()`)
  if (!detailVisibleOnMobile) {
    await b.evaluate(`(() => {
      const target = [...document.querySelectorAll('button')].find(
        (el) => el.getBoundingClientRect().width > 0 && el.textContent?.includes('友人帐') && el.textContent?.includes('数据源'),
      );
      if (!target) throw new Error('移动端设置列表未找到「友人帐」按钮');
      target.click();
    })()`)
    await waitForCondition(
      `Boolean(document.querySelector('[data-testid="yuujinchou-settings-root"]')?.getBoundingClientRect().width > 0)`,
      '移动端进入友人帐详情页',
    )
  }
  await setTheme('light')
  await assertNoHorizontalOverflow('mobile-light')
  await setTheme('dark')
  await assertNoHorizontalOverflow('mobile-dark')

  // 切回桌面继续诊断与留空保秘/清空校验
  await setTheme('light')
  await b.setViewport(1920, 991)
  await b.evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(600)
  await waitForSelector('[data-testid="yuujinchou-test-btn"]')

  for (const [code, message] of [
    ['auth_failed', 'GitHub PAT 无效或已过期'],
    ['not_found', '未找到仓库、分支或 friends/index.json 文件'],
    ['redirect_blocked', 'GitHub 返回了重定向响应'],
  ]) {
    nextTestResponse = { ok: false, code, message, latencyMs: 75 }
    await clickTestId('yuujinchou-test-btn')
    await waitForCondition(
      `document.querySelector('[data-testid="yuujinchou-test-result"]')?.dataset.resultCode === ${JSON.stringify(code)}`,
      `诊断码 ${code}`,
    )
    assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-test-result"]').dataset.resultOk`), 'false')
  }

  // 待清空 PAT + 测试连接带 clearToken: true + 撤销清空
  await clickTestId('yuujinchou-token-clear-btn')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-token-input"]').disabled`), true)
  nextTestResponse = { ok: false, code: 'missing_token', message: '后台未保存 GitHub PAT', latencyMs: 10 }
  await clickTestId('yuujinchou-test-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="yuujinchou-test-result"]')?.dataset.resultCode === 'missing_token'`,
    '诊断码 missing_token',
  )
  assert.equal(testPayloads.at(-1).clearToken, true)
  assert.equal(testPayloads.at(-1).token, undefined)
  await clickTestId('yuujinchou-token-undo-clear-btn')
  assert.equal(await b.evaluate(`document.querySelector('[data-testid="yuujinchou-token-status"]').dataset.state`), 'configured')

  // 留空保秘改分支 + 清空 PAT 保存回退 partial
  await setInput('yuujinchou-ref-input', 'release')
  await clickTestId('yuujinchou-save-btn')
  await waitForCondition(`document.querySelector('[data-testid="yuujinchou-save-bar"]')?.dataset.dirty === 'false'`, '留空保存 ref')
  assert.deepEqual(patchedPayloads[1], { ref: 'release' })

  await clickTestId('yuujinchou-token-clear-btn')
  await clickTestId('yuujinchou-save-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="yuujinchou-status-badge"]')?.dataset.status === 'partial'`,
    '清空 PAT 后回退 partial',
  )
  assert.deepEqual(patchedPayloads[2], { clearToken: true })

  assert.deepEqual(leaked, [], `检测到未命中夹具的泄漏请求: ${leaked.join(', ')}`)
  assert.deepEqual(b.errors, [], `页面出现控制台报错或未捕获异常: ${b.errors.join(' | ')}`)
  console.log('PASS admin-yuujinchou-settings E2E (empty -> save+generate64hex -> masked/zero-plaintext -> test ok/error codes -> keep-secret -> clear/undo -> 4x viewport/theme overflow)')
} finally {
  await b.close()
}
