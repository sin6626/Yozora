// 后台「设置 → 真的小本子」端到端回归测试（零日常库污染、零 publish.json 依赖）。
// 所有 Core 请求（含登录态检查、/options/url、/options/notebook、/options/notebook/test 等）
// 均在浏览器 Fetch.enable 层由内存夹具应答，任何未命中夹具的请求记入 leaked 并判失败。
//
// 隔离栈用法：
//   WEB_URL=http://127.0.0.1:2523 ADMIN_URL=http://127.0.0.1:9529 CORE_URL=http://127.0.0.1:2533 \
//     node scripts/e2e/admin-notebook-settings.mjs
// 可选输出双主题双视口截图：SCREENSHOT_DIR=/path/to/dir
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { openBrowser, sleep } from '../headless-browser.mjs'
import { fakeSocket } from './helpers.mjs'

const admin = (process.env.ADMIN_URL ?? 'http://127.0.0.1:9528').replace(/\/$/, '')
const core = (process.env.CORE_URL ?? process.env.MIX_SPACE_API_URL ?? 'http://127.0.0.1:2533').replace(/\/$/, '')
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
  repo: 'sin6626/KuonShin',
  ref: 'main',
  entryCount: 12,
  authorName: '久遠真',
  generatedAt: '2026-12-05T12:00:00+08:00',
  latencyMs: 124,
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

const b = await openBrowser({ port: 9362 })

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
    const root = document.querySelector('[data-testid="notebook-settings-root"]');
    const scrollBox = root?.closest('.n-scrollbar-container');
    const panel = root?.parentElement;
    const rect = root?.getBoundingClientRect();
    const saveRect = root?.querySelector('[data-testid="notebook-save-bar"]')?.getBoundingClientRect();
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
  assert.equal(metrics.rootVisible, true, `${label}: notebook-settings-root 必须可见`)
  assert.ok(
    metrics.docScrollWidth <= metrics.innerWidth + 1,
    `${label}: 页面出现横向溢出 (docScrollWidth=${metrics.docScrollWidth}, innerWidth=${metrics.innerWidth})`,
  )
  assert.ok(
    metrics.scrollBoxOverflow <= 1,
    `${label}: 滚动容器出现横向溢出 (scrollBoxOverflow=${metrics.scrollBoxOverflow})`,
  )
  assert.ok(
    metrics.panelOverflow <= 1,
    `${label}: 面板外框出现横向溢出 (panelOverflow=${metrics.panelOverflow})`,
  )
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

    if (method === 'OPTIONS') {
      return fulfill(null, 204)
    }

    if (method === 'GET' && pathname === '/') {
      return fulfill({ name: 'mx-space', version: 'fixture' })
    }
    if (method === 'GET' && pathname === '/options') {
      return fulfill({
        seo: { title: 'Sin Personal Space', description: '' },
        url: { webUrl: 'https://sin6626.me', adminUrl: admin, serverUrl: core, wsUrl: core },
        notebookOptions: {
          repo: state.repo.trim(),
          ref: state.ref.trim(),
          token: '',
          webhookSecret: '',
          updatedAt: state.updatedAt ?? '',
        },
      })
    }
    if (method === 'GET' && pathname === '/owner/check_logged') {
      return fulfill({ ok: 1 })
    }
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
    if (method === 'GET' && pathname === '/options/notebook') {
      return fulfill(buildPublicView())
    }
    if (method === 'PATCH' && pathname === '/options/notebook') {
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
      state.updatedAt = '2026-12-05T16:30:00.000Z'
      return fulfill(buildPublicView())
    }
    if (method === 'POST' && pathname === '/options/notebook/test') {
      const payload = JSON.parse(request.postData || '{}')
      testPayloads.push(payload)
      return fulfill(nextTestResponse)
    }
    // 侧边栏或全局健康探针如未命中夹具则明确记为 leaked 并阻断，绝不转发到真实 Core
    leaked.push(`${method} ${request.url}`)
    return b.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
  })

  // 1. 打开设置 → 真的小本子（初始空态）
  await b.goto(`${admin}/#/setting?group=notebook`, 2500)
  await waitForSelector('[data-testid="notebook-status-badge"]')

  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-status-badge"]').dataset.status`),
    'empty',
    '初始应为 empty 未配置态',
  )
  assert.match(
    await b.evaluate(`document.querySelector('[data-testid="notebook-updated-at"]').textContent`),
    /尚未在后台保存过/,
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'empty',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-status"]').dataset.state`),
    'empty',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-webhook-url"]').textContent.trim()`),
    'https://sin6626.me/api/webhooks/notebook',
  )
  await clickTestId('notebook-webhook-url-copy-btn')
  assert.equal(
    await b.evaluate(`window.__copied.at(-1)`),
    'https://sin6626.me/api/webhooks/notebook',
    '复制 Webhook 地址应写入准确 URL',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-save-bar"]').dataset.dirty`),
    'false',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-save-btn"]').disabled`),
    true,
    '无改动时保存按钮应禁用',
  )

  // 2. 填写仓库/分支/PAT + 生成 64-hex Webhook Secret + 复制 + 保存
  const rawPat = 'github_pat_e2e_secret_token_9876543210'
  await setInput('notebook-repo-input', 'sin6626/KuonShin')
  await setInput('notebook-ref-input', 'main')
  await setInput('notebook-token-input', rawPat)
  await clickTestId('notebook-secret-generate-btn')

  const generatedSecret = await b.evaluate(`document.querySelector('[data-testid="notebook-secret-input"]').value`)
  assert.match(generatedSecret, /^[0-9a-f]{64}$/, '一键生成必须输出 64 位小写 hex Secret')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-input"]').type`),
    'text',
    '新生成的 Secret 保存前应临时可见',
  )
  await clickTestId('notebook-secret-copy-btn')
  assert.equal(
    await b.evaluate(`window.__copied.at(-1)`),
    generatedSecret,
    '复制生成的 Secret 应精确匹配',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-save-bar"]').dataset.dirty`),
    'true',
  )
  await clickTestId('notebook-save-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="notebook-status-badge"]')?.dataset.status === 'configured'`,
    '保存后进入 configured 态',
  )

  // 3. 验证脱敏展示与零明文泄漏
  assert.equal(patchedPayloads.length, 1)
  assert.deepEqual(patchedPayloads[0], {
    repo: 'sin6626/KuonShin',
    ref: 'main',
    token: rawPat,
    webhookSecret: generatedSecret,
  })
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'configured',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-masked"]').textContent.trim()`),
    'github_pat_••••3210',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-status"]').dataset.state`),
    'configured',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-masked"]').textContent.trim()`),
    `••••${generatedSecret.slice(-4)}`,
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-input"]').value`),
    '',
    '保存后 PAT 明文输入框必须清空',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-input"]').value`),
    '',
    '保存后 Webhook Secret 明文输入框必须清空',
  )
  const leakCheck = await b.evaluate(`(() => {
    const html = document.body.innerHTML;
    const ls = JSON.stringify(Object.entries(localStorage));
    const ss = JSON.stringify(Object.entries(sessionStorage));
    const hay = html + '\\n' + ls + '\\n' + ss;
    return {
      hasPat: hay.includes(${JSON.stringify(rawPat)}),
      hasSecret: hay.includes(${JSON.stringify(generatedSecret)}),
    };
  })()`)
  assert.deepEqual(leakCheck, { hasPat: false, hasSecret: false }, 'DOM/localStorage/sessionStorage 不得残留任何密钥明文')

  // 4. 测试连接成功 + 桌面/移动 × 浅色/暗色 4 组实机溢出检查与截图
  await clickTestId('notebook-test-btn')
  await waitForSelector('[data-testid="notebook-test-result"]')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]').dataset.resultOk`),
    'true',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]').dataset.resultCode`),
    'ok',
  )
  assert.match(
    await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]').textContent`),
    /12.*久遠真/,
  )

  // 4 组双主题双视口检查（通过 prefers-color-scheme 驱动 UIStore + Naive UI darkTheme + html.dark 同步切换）
  await setTheme('light')
  await assertNoHorizontalOverflow('desktop-light')
  await capture('desktop-light.png')

  await setTheme('dark')
  await assertNoHorizontalOverflow('desktop-dark')
  await capture('desktop-dark.png')

  await b.setViewport(375, 812)
  await b.evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(600)
  // 移动视口 MasterDetailLayout 切换后会回到列表，点击「真的小本子」进入详情面板
  const detailVisibleOnMobile = await b.evaluate(`(() => {
    const el = document.querySelector('[data-testid="notebook-settings-root"]');
    return Boolean(el && el.getBoundingClientRect().width > 0);
  })()`)
  if (!detailVisibleOnMobile) {
    await b.evaluate(`(() => {
      const target = [...document.querySelectorAll('button')].find(
        (el) => el.getBoundingClientRect().width > 0 && el.textContent?.includes('真的小本子') && el.textContent?.includes('数据源'),
      );
      if (!target) throw new Error('移动端设置列表未找到「真的小本子」按钮');
      target.click();
    })()`)
    await waitForCondition(
      `(() => { const el = document.querySelector('[data-testid="notebook-settings-root"]'); return Boolean(el && el.getBoundingClientRect().width > 0 && document.querySelector('[data-testid="notebook-status-badge"]')); })()`,
      '移动端进入真的小本子详情页',
    )
  }
  await setTheme('light')
  await assertNoHorizontalOverflow('mobile-light')
  await capture('mobile-light.png')

  await setTheme('dark')
  await assertNoHorizontalOverflow('mobile-dark')
  await capture('mobile-dark.png')

  // 恢复桌面浅色继续功能流验证（等待 MasterDetailLayout 切回双栏并完成 TabNotebook 重挂载）
  await setTheme('light')
  await b.setViewport(1920, 991)
  await b.evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(600)
  await waitForCondition(
    `(() => {
      const root = document.querySelector('[data-testid="notebook-settings-root"]');
      const badge = document.querySelector('[data-testid="notebook-status-badge"]');
      const listBtn = [...document.querySelectorAll('button')].find((el) => el.textContent?.includes('真的小本子') && el.textContent?.includes('数据源'));
      return Boolean(
        root && badge && listBtn &&
        root.getBoundingClientRect().width > 300 &&
        listBtn.getBoundingClientRect().width > 100 &&
        listBtn.getBoundingClientRect().right <= root.getBoundingClientRect().left + 40
      );
    })()`,
    '切回桌面双栏布局并等待详情面板就绪',
  )

  // 5. 测试连接失败诊断矩阵：auth_failed (401)、not_found (404)、redirect_blocked (3xx)、missing_token
  for (const [code, message] of [
    ['auth_failed', 'GitHub PAT 无效或已过期，请检查或重新生成'],
    ['not_found', '未找到仓库、分支或 notebook/index.json 文件（私有仓无权访问也会返回 404）'],
    ['redirect_blocked', 'GitHub 返回了重定向响应，仓库可能已改名或迁移，请核对最新 owner/repo'],
  ]) {
    nextTestResponse = { ok: false, code, message, latencyMs: 88 }
    await clickTestId('notebook-test-btn')
    await waitForCondition(
      `document.querySelector('[data-testid="notebook-test-result"]')?.dataset.resultCode === ${JSON.stringify(code)}`,
      `诊断码 ${code}`,
    )
    assert.equal(
      await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]').dataset.resultOk`),
      'false',
    )
    assert.match(
      await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]').textContent`),
      new RegExp(code),
    )
  }

  // 标记待清空 PAT 后点测试连接 → 传递 clearToken: true，展示 missing_token 诊断条
  await clickTestId('notebook-token-clear-btn')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'clear-pending',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-input"]').disabled`),
    true,
    '待清空状态下 PAT 输入框应禁用',
  )
  nextTestResponse = {
    ok: false,
    code: 'missing_token',
    message: '后台未保存 GitHub PAT，此处无法直接测试；若前台已通过 web.env 配置兜底，前台页面仍可能正常',
    latencyMs: 12,
  }
  await clickTestId('notebook-test-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="notebook-test-result"]')?.dataset.resultCode === 'missing_token'`,
    '诊断码 missing_token',
  )
  assert.equal(testPayloads.at(-1).clearToken, true, '标记清空后测试连接必须携带 clearToken: true')
  assert.equal(testPayloads.at(-1).token, undefined, '标记清空后测试连接不得携带 token')

  // 撤销清空 → 恢复 configured 态且输入框解除禁用、旧测试结果自动作废
  await clickTestId('notebook-token-undo-clear-btn')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'configured',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-input"]').disabled`),
    false,
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-test-result"]')`),
    null,
    '草稿变更后旧测试结果应自动清空',
  )

  // 6. 留空保秘修改 ref
  await setInput('notebook-ref-input', 'release')
  await clickTestId('notebook-save-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="notebook-save-bar"]')?.dataset.dirty === 'false'`,
    '留空保存 ref 后清除 dirty 状态',
  )
  assert.equal(patchedPayloads.length, 2)
  assert.deepEqual(patchedPayloads[1], { ref: 'release' }, '留空保秘保存时只能提交改动的 ref 字段')
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'configured',
    '留空保存后原 PAT 必须保留',
  )
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-secret-status"]').dataset.state`),
    'configured',
    '留空保存后原 Webhook Secret 必须保留',
  )

  // 7. 再次标记清空 PAT 并保存 → 状态回退为 partial
  await clickTestId('notebook-token-clear-btn')
  await clickTestId('notebook-save-btn')
  await waitForCondition(
    `document.querySelector('[data-testid="notebook-status-badge"]')?.dataset.status === 'partial'`,
    '清空 PAT 保存后应回退为 partial',
  )
  assert.equal(patchedPayloads.length, 3)
  assert.deepEqual(patchedPayloads[2], { clearToken: true })
  assert.equal(
    await b.evaluate(`document.querySelector('[data-testid="notebook-token-status"]').dataset.state`),
    'empty',
  )

  assert.deepEqual(leaked, [], `检测到未命中夹具的泄漏请求: ${leaked.join(', ')}`)
  assert.deepEqual(b.errors, [], `页面出现控制台报错或未捕获异常: ${b.errors.join(' | ')}`)
  console.log(
    'PASS admin-notebook-settings E2E (empty -> save+generate64hex -> masked/zero-plaintext -> test ok/auth_failed/not_found/redirect_blocked/missing_token -> keep-secret patch -> clear/undo/clear-save -> 4x viewport/theme overflow)',
  )
} finally {
  await b.close()
}
