// Batch 5 全栈真实行为回归测试（绝不连真实生产库/对象，绝不使用 src.includes 静态文本匹配）：
// - [60] 慢请求返回时不清空用户已开始输入的下一条碎碎念 / 评论 / 友链申请 / 邮件订阅
// - [46] 独立页删除与拖动排序失败自动回滚，飞行期间阻止并发重排与并发删除
// - [52] 小本子未配置时隐藏导航/手机菜单/搜索/站点地图/RSS声明，feed 返回 404，页面显未配置空态；已配置离线仍显可重试错误与 503
// - [53] 空配置/配置读取失败不含原站长 GitHub/力扣/萌备/个人自述，不触发他人活动请求，完整配置仍原样保留
// - [57] signOut 遇 503/网络异常保留登录态并抛错，AccountMenu 不静默刷新并展示失败提示可重试；复核确认无会话才切 guest
// - [58] 禁用 localStorage/sessionStorage（含 getter 抛 SecurityError）时主题连续切换生效，点赞/赞踩/阅读上报不抛错且不误报网络失败
// - [59] 21 条碎碎念第 1 页删 1 条后点击加载更多经游标精准拿回第 21 条，不跳过也不提前隐藏加载按钮
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

import { loadI18n, runTs } from './lib/i18n-source.mjs'

const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url))
const adminRequire = createRequire(new URL('../apps/admin/package.json', import.meta.url))
const ts = webRequire('typescript')
const React = webRequire('react')
const { renderToStaticMarkup } = webRequire('react-dom/server')
const { zh } = loadI18n()

const plain = (value) => JSON.parse(JSON.stringify(value))

function loadWebModule(relPath, customRequire, extraGlobals = {}) {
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
  const sandbox = {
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
  }
  Object.defineProperties(sandbox, Object.getOwnPropertyDescriptors(extraGlobals))
  vm.runInNewContext(code, sandbox)
  return mod.exports
}

function loadAdminModule(relPath, customRequire, extraGlobals = {}) {
  const source = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
  const isTsx = relPath.endsWith('.tsx')
  const code = ts.transpileModule(source, {
    fileName: relPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...(isTsx ? { jsx: ts.JsxEmit.React, jsxFactory: '__h', jsxFragmentFactory: '__Frag' } : {}),
    },
  }).outputText
  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: customRequire,
    __h: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    __Frag: Symbol('Fragment'),
    URL,
    URLSearchParams,
    process,
    console,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  })
  return mod.exports
}

function findVNode(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  const kids = Array.isArray(node.children)
    ? node.children
    : Array.isArray(node.props?.children)
      ? node.props.children
      : node.props?.children
        ? [node.props.children]
        : []
  for (const child of kids) {
    const found = findVNode(child, predicate)
    if (found) return found
  }
  return null
}

// 轻量单组件 React Hook 驱动器，用于真实执行客户端表单组件的 onSubmit/onClick 与状态迁移
function createHookHarness() {
  const states = []
  const refs = []
  let sIdx = 0
  let rIdx = 0
  return {
    reactMock: {
      ...React,
      useId: () => 'test-id',
      useState: (initial) => {
        const idx = sIdx++
        if (states.length <= idx) {
          states.push(typeof initial === 'function' ? initial() : initial)
        }
        const setState = (next) => {
          states[idx] = typeof next === 'function' ? next(states[idx]) : next
        }
        return [states[idx], setState]
      },
      useRef: (initial) => {
        const idx = rIdx++
        if (refs.length <= idx) refs.push({ current: initial })
        return refs[idx]
      },
      useEffect: () => {},
    },
    render(fn) {
      sIdx = 0
      rIdx = 0
      return fn()
    },
    states,
  }
}

function makeMutableFakeForm(initialFields) {
  const values = { ...initialFields }
  let resetCount = 0
  return {
    values,
    get resetCount() { return resetCount },
    form: {
      __values: values,
      reset() {
        resetCount += 1
        for (const key of Object.keys(values)) {
          values[key] = Array.isArray(values[key]) ? [] : ''
        }
      },
    },
  }
}

class FakeFormData {
  constructor(form) {
    this._values = form.__values
  }
  get(name) {
    const val = this._values[name]
    if (Array.isArray(val)) return val[0] ?? null
    return val ?? null
  }
  getAll(name) {
    const val = this._values[name]
    if (Array.isArray(val)) return [...val]
    return val ? [val] : []
  }
}

// =========================================================================
// 1. [60] 慢请求返回时不清空用户已输入的新内容（碎碎念 / 评论 / 友链 / 订阅）
// =========================================================================
{
  // (1a) Admin 碎碎念 composer.tsx：发 A → 飞行期输入 B → A 成功返回保留 B；再发 B 不改动 → 成功返回清空
  const vueRef = (v) => ({ value: v })
  const vueComputed = (fn) => ({ get value() { return fn() } })
  const composerMod = loadAdminModule('apps/admin/src/views/murmurs/composer.tsx', (id) => {
    if (id === 'vue') {
      return {
        ref: vueRef,
        computed: vueComputed,
        defineComponent: (opts) => opts,
        onMounted: () => {},
        onBeforeUnmount: () => {},
      }
    }
    if (id === 'lucide-vue-next') return { ImagePlus: 'ImagePlus' }
    if (id === 'naive-ui') return { NButton: 'NButton' }
    if (id === 'vue-sonner') return { toast: { error() {}, success() {} } }
    if (id === '~/api/files') return { filesApi: { upload: async () => ({ url: 'https://img.test/a.webp' }) } }
    if (id === './image-preview') return { useImagePreview: () => ({ open() {}, ImagePreview: () => null }) }
    if (id === './image-stage') return { ImageStage: 'ImageStage' }
    if (id === './index.module.css') return { default: {} }
    if (id === './murmur-images') {
      return {
        parseMurmur: (raw) => ({ text: raw || '', images: [] }),
        composeMurmur: (text) => text,
        defaultWidth: () => 100,
      }
    }
    return adminRequire(id)
  })

  let releaseFirstMurmur
  const sentPayloads = []
  const renderComposer = composerMod.MurmurComposer.setup({
    initialContent: '',
    submitText: '记下',
    placeholder: '',
    autofocus: false,
    onSubmit: async (content) => {
      sentPayloads.push(content)
      if (sentPayloads.length === 1) {
        await new Promise((resolve) => { releaseFirstMurmur = resolve })
      }
    },
  })

  const getTextarea = () => findVNode(renderComposer(), (n) => n.type === 'textarea')
  const getSubmitBtn = () => findVNode(renderComposer(), (n) => n.type === 'NButton')

  getTextarea().props.onInput({ target: { value: '第一条碎碎念 A' } })
  const submitA = getSubmitBtn().props.onClick()
  // 慢请求未返回前，用户开始输入 B
  getTextarea().props.onInput({ target: { value: '下一条碎碎念 B' } })
  releaseFirstMurmur()
  await submitA
  assert.equal(sentPayloads[0], '第一条碎碎念 A')
  assert.equal(getTextarea().props.value, '下一条碎碎念 B', '[60] 碎碎念慢请求 A 返回后绝不清空飞行期间新输入的 B')

  // 不改动直接发送 B，返回后自动清空
  await getSubmitBtn().props.onClick()
  assert.equal(sentPayloads[1], '下一条碎碎念 B')
  assert.equal(getTextarea().props.value, '', '[60] 碎碎念未修改快照时发送成功正常清空')

  // (1b) Web 评论表单 comment-form.tsx：发 A → 飞行期输入 B → A 成功返回不 reset 也不触发 onDone 关闭；未改时正常 reset + onDone
  const commentHarness = createHookHarness()
  let releaseCommentA
  let commentFetches = 0
  let commentDoneCalls = 0
  const commentFormMod = loadWebModule(
    'apps/web/components/comment-form.tsx',
    (id) => {
      if (id === 'react') return commentHarness.reactMock
      if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
      if (id === '../lib/island-store') return { useIsland: () => () => {} }
      if (id === 'lucide-react') return { LogIn: () => null }
      if (id === './account-menu') return { openLoginDialog() {} }
      if (id === './emoji-picker') return { default: () => null }
      if (id === '../lib/i18n/rich') return { rich: (s) => s }
      if (id === './locale-provider') return { useLocale: () => 'zh', useT: () => zh }
      if (id === './comment-refresh-context') return { useCommentRefresh: () => null }
      if (id === './reader-session') {
        return {
          signOut: async () => {},
          useLoginError: () => null,
          useReaderSession: () => ({ status: 'guest' }),
        }
      }
      return webRequire(id)
    },
    {
      FormData: FakeFormData,
      fetch: async () => {
        commentFetches += 1
        if (commentFetches === 1) {
          await new Promise((resolve) => { releaseCommentA = resolve })
        }
        return new Response(JSON.stringify({ id: 'c1' }), { status: 201 })
      },
    },
  )

  const renderComment = () =>
    commentHarness.render(() =>
      commentFormMod.default({
        apiUrl: 'https://api.test',
        allowGuest: true,
        providers: [],
        refId: 'post-1',
        refType: 'Post',
        variant: 'chat',
        onDone: () => { commentDoneCalls += 1 },
      }),
    )

  const commentFormState = makeMutableFakeForm({ author: '读者', mail: 'a@b.test', url: '', text: '评论 A', whisper: '' })
  const commentTree1 = renderComment()
  const pCommentA = commentTree1.props.onSubmit({ preventDefault() {}, currentTarget: commentFormState.form })
  commentFormState.values.text = '下一条评论 B'
  releaseCommentA()
  await pCommentA
  assert.equal(commentFormState.resetCount, 0, '[60] 评论慢请求 A 返回后绝不 reset 飞行期新输入的 B')
  assert.equal(commentFormState.values.text, '下一条评论 B')
  assert.equal(commentDoneCalls, 0, '[60] 评论飞行期输入 B 时绝不调用 onDone 关闭输入框')

  const commentTree2 = renderComment()
  await commentTree2.props.onSubmit({ preventDefault() {}, currentTarget: commentFormState.form })
  assert.equal(commentFormState.resetCount, 1, '[60] 评论未修改快照时成功返回正常 reset')
  assert.equal(commentDoneCalls, 1)

  // (1c) Web 友链申请 link-apply-form.tsx
  const linkHarness = createHookHarness()
  let releaseLinkA
  let linkFetches = 0
  const linkFormMod = loadWebModule(
    'apps/web/components/link-apply-form.tsx',
    (id) => {
      if (id === 'react') return linkHarness.reactMock
      if (id === 'lucide-react') return { Send: () => null }
      if (id === './friend-card') return { default: () => null }
      if (id === './locale-provider') return { useLocale: () => 'zh', useT: () => zh }
      return webRequire(id)
    },
    {
      FormData: FakeFormData,
      fetch: async () => {
        linkFetches += 1
        if (linkFetches === 1) await new Promise((resolve) => { releaseLinkA = resolve })
        return new Response('{}', { status: 201 })
      },
    },
  )
  const renderLink = () => linkHarness.render(() => linkFormMod.default({ apiUrl: 'https://api.test' }))
  const linkState = makeMutableFakeForm({ name: 'Site A', author: 'A', url: 'https://a.test', description: 'Intro A', avatar: '', email: '' })
  const pLinkA = renderLink().props.onSubmit({ preventDefault() {}, currentTarget: linkState.form })
  linkState.values.name = 'Site B'
  releaseLinkA()
  await pLinkA
  assert.equal(linkState.resetCount, 0, '[60] 友链申请慢请求 A 返回后绝不清空飞行期改写的 Site B')
  assert.equal(linkState.values.name, 'Site B')
  await renderLink().props.onSubmit({ preventDefault() {}, currentTarget: linkState.form })
  assert.equal(linkState.resetCount, 1, '[60] 友链申请未改动时成功返回正常 reset')

  // (1d) Web 邮件订阅 subscribe-form.tsx
  const subHarness = createHookHarness()
  let releaseSubA
  let subFetches = 0
  const subFormMod = loadWebModule(
    'apps/web/components/subscribe-form.tsx',
    (id) => {
      if (id === 'react') return subHarness.reactMock
      if (id === 'lucide-react') return { ArrowRight: () => null }
      if (id === '../lib/i18n/rich') return { rich: (s) => s }
      if (id === './locale-provider') return { useLocale: () => 'zh', useT: () => zh }
      return webRequire(id)
    },
    {
      FormData: FakeFormData,
      fetch: async () => {
        subFetches += 1
        if (subFetches === 1) await new Promise((resolve) => { releaseSubA = resolve })
        return new Response('{}', { status: 200 })
      },
    },
  )
  const renderSub = () => subHarness.render(() => subFormMod.default({ apiUrl: 'https://api.test', types: ['post_c', 'note_c'] }))
  const subState = makeMutableFakeForm({ email: 'a@example.com', types: ['post_c'] })
  const pSubA = renderSub().props.onSubmit({ preventDefault() {}, currentTarget: subState.form })
  subState.values.email = 'b@example.com'
  releaseSubA()
  await pSubA
  assert.equal(subState.resetCount, 0, '[60] 邮件订阅慢请求 A 返回后绝不清空新输入的邮箱 B')
  assert.equal(subState.values.email, 'b@example.com')
  await renderSub().props.onSubmit({ preventDefault() {}, currentTarget: subState.form })
  assert.equal(subState.resetCount, 1, '[60] 邮件订阅未改动时成功返回正常 reset')
}

// =========================================================================
// 2. [46] 独立页删除与拖动排序失败回滚 + 禁止并发重排
// =========================================================================
{
  const pageListMod = loadAdminModule('apps/admin/src/views/manage-pages/list.tsx', (id) => {
    if (id === 'vue') return { defineComponent: (o) => o, onBeforeUnmount() {}, ref: (v) => ({ value: v }), watchEffect() {} }
    if (id === 'lucide-vue-next') return { Plus: '', ExternalLink: '', FileText: '', GripVertical: '', Pencil: '', Trash2: '' }
    if (id === 'naive-ui') return { NButton: '', NPopconfirm: '' }
    if (id === 'sortablejs') return { default: class {} }
    if (id === 'vue-router') return { RouterLink: '' }
    if (id === 'vue-sonner') return { toast: { success() {}, error() {} } }
    if (id === '@tanstack/vue-query') return { useMutation() {}, useQuery() {}, useQueryClient() {} }
    if (id === '@vueuse/core') return { watchOnce() {} }
    if (id === '~/api/pages') return { pagesApi: {} }
    if (id === '~/components/time/relative-time') return { RelativeTime: '' }
    if (id === '~/constants/env') return { WEB_URL: '' }
    if (id === '~/hooks/queries/keys') return { queryKeys: { pages: { list: () => [], all: [] } } }
    if (id === '~/utils/url-slug') {
      return {
        buildExternalUrl: (base, p) => `${base}${p}`,
        buildPageReorderSeq: (rows) => rows.map((r, i) => ({ id: r.id, order: rows.length - i })),
        fetchAllPages: async () => [],
      }
    }
    if (id === '../../components/button/header-action-button') return { HeaderActionButton: '' }
    if (id === '../../layouts/content') return { useLayout: () => ({ setActions() {} }) }
    return adminRequire(id)
  })

  let list = [
    { id: 'p1', title: '关于', slug: 'about', order: 3 },
    { id: 'p2', title: '项目', slug: 'work', order: 2 },
    { id: 'p3', title: '友链', slug: 'links', order: 1 },
  ]
  const events = []
  let failDelete = true
  let failReorder = true
  let reorderCalls = 0
  let releaseReorder
  const ctrl = pageListMod.createPageListController({
    getList: () => list,
    setList: (next) => { list = next },
    deletePage: async () => {
      if (failDelete) throw new Error('500 delete failed')
    },
    reorderPages: async () => {
      reorderCalls += 1
      await new Promise((resolve) => { releaseReorder = resolve })
      if (failReorder) throw new Error('500 reorder failed')
    },
    onDeleteSuccess: () => events.push('del:ok'),
    onDeleteError: () => events.push('del:err'),
    onReorderSuccess: () => events.push('reorder:ok'),
    onReorderError: () => events.push('reorder:err'),
  })

  // 删除失败立即回滚
  assert.equal(await ctrl.remove('p2'), false)
  assert.deepEqual(plain(list.map((x) => x.id)), ['p1', 'p2', 'p3'], '[46] 独立页删除失败必须回滚到原列表')
  assert.deepEqual(events, ['del:err'])

  // 拖动飞行期间阻止并发重排和并发删除，且失败回滚原顺序
  const move1 = ctrl.move(0, 2)
  assert.equal(ctrl.isBusy(), true)
  assert.equal(await ctrl.move(1, 0), false, '[46] 重排飞行期间必须阻止并发重排')
  assert.equal(await ctrl.remove('p1'), false, '[46] 重排飞行期间必须阻止并发删除')
  assert.equal(reorderCalls, 1)
  releaseReorder()
  assert.equal(await move1, false)
  assert.deepEqual(plain(list.map((x) => x.id)), ['p1', 'p2', 'p3'], '[46] 独立页重排失败必须回滚原顺序')
  assert.deepEqual(events, ['del:err', 'reorder:err'])

  // 重排成功保留新顺序并触发刷新回调
  failReorder = false
  const move2 = ctrl.move(0, 2)
  releaseReorder()
  assert.equal(await move2, true)
  assert.deepEqual(plain(list.map((x) => x.id)), ['p2', 'p3', 'p1'])
  assert.deepEqual(events, ['del:err', 'reorder:err', 'reorder:ok'])
}

// =========================================================================
// 3. [52] 小本子未配置态与已配置离线态分离（数据层 / 导航 / 搜索 / sitemap / feed / 页面）
// =========================================================================
{
  const dateMod = loadWebModule('apps/web/lib/date.ts', webRequire)
  const notebookLib = loadWebModule('apps/web/lib/notebook.ts', (id) => (id === './date' ? dateMod : webRequire(id)))
  const i18nConfig = runTs('apps/web/lib/i18n/config.ts')
  const contentUrls = runTs('apps/web/lib/content-urls.ts')

  // (3a) 未配置环境：isNotebookConfigured()=false, loadNotebookState()=unconfigured
  const nbDataUnconfigured = loadWebModule(
    'apps/web/lib/notebook-data.ts',
    (id) => {
      if (id === 'next/cache') return { cacheLife() {}, cacheTag() {}, revalidateTag() {} }
      if (id === 'next/navigation') return { unstable_rethrow() {} }
      if (id === 'next/server') return { connection: async () => {} }
      if (id === './notebook') return notebookLib
      return webRequire(id)
    },
    { globalThis: {}, process: { env: {} } },
  )
  assert.equal(await nbDataUnconfigured.isNotebookConfigured(), false, '[52] 无配置时 isNotebookConfigured 必须返回 false')
  assert.deepEqual(plain(await nbDataUnconfigured.loadNotebookState()), { status: 'unconfigured' })

  // (3a-2) 内网 Core 配置路径、脱敏布尔 "use cache"、冷启动零 randomBytes 与 unstable_rethrow 透传
  {
    const realCrypto = webRequire('node:crypto')
    let randomBytesCalls = 0
    const trackedCrypto = {
      ...realCrypto,
      randomBytes: (...args) => {
        randomBytesCalls += 1
        return realCrypto.randomBytes(...args)
      },
    }
    const simulatedCache = new Map()
    const seenCacheLives = []
    const seenCacheTags = []
    const prerenderSentinel = Object.assign(new Error('NEXT_PRERENDER_INTERRUPTED'), {
      digest: 'NEXT_PRERENDER_INTERRUPTED',
    })
    const mockUnstableRethrow = (err) => {
      if (err && typeof err === 'object' && 'digest' in err) throw err
    }

    // 用 AST 把带 "use cache" 的 async 函数包进 simulatedCache，验证 503 不落缓存且返回值仅为脱敏布尔值
    const nbSrc = readFileSync(new URL('../apps/web/lib/notebook-data.ts', import.meta.url), 'utf8')
    const nbSf = ts.createSourceFile('apps/web/lib/notebook-data.ts', nbSrc, ts.ScriptTarget.ES2022, true)
    const edits = []
    const walk = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body && node.body.statements.length > 0) {
        const first = node.body.statements[0]
        if (ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use cache') {
          const bodyStart = node.body.getStart(nbSf) + 1
          const bodyEnd = node.body.getEnd() - 1
          edits.push({
            start: bodyStart,
            end: bodyEnd,
            replacement: `\n  return __simCache(${JSON.stringify(node.name.text)}, async () => {\n${nbSrc.slice(bodyStart, bodyEnd)}\n  });\n`,
          })
        }
      }
      ts.forEachChild(node, walk)
    }
    walk(nbSf)
    edits.sort((a, b) => b.start - a.start)
    let transformedNb = nbSrc
    for (const e of edits) {
      transformedNb = transformedNb.slice(0, e.start) + e.replacement + transformedNb.slice(e.end)
    }
    const nbCode = ts.transpileModule(transformedNb, {
      fileName: 'apps/web/lib/notebook-data.ts',
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText

    let coreMode = 'configured'
    const coreGlobal = {}
    const nbMod = { exports: {} }
    vm.runInNewContext(nbCode, {
      module: nbMod,
      exports: nbMod.exports,
      __simCache: async (name, fn) => {
        if (simulatedCache.has(name)) return simulatedCache.get(name)
        const val = await fn()
        simulatedCache.set(name, val)
        return val
      },
      require: (id) => {
        if (id === 'node:crypto') return trackedCrypto
        if (id === 'next/cache') {
          return {
            cacheLife: (life) => seenCacheLives.push(life),
            cacheTag: (...tags) => seenCacheTags.push(...tags),
            revalidateTag() {},
          }
        }
        if (id === 'next/navigation') return { unstable_rethrow: mockUnstableRethrow }
        if (id === 'next/server') return { connection: async () => {} }
        if (id === './notebook') return notebookLib
        return webRequire(id)
      },
      globalThis: coreGlobal,
      process: {
        env: {
          MIX_SPACE_API_URL: 'http://127.0.0.1:2333/api/v2',
          YOZORA_INTERNAL_KEY: 'internal-key-secret-padding-000000000001',
        },
      },
      fetch: async (url, init) => {
        assert.equal(String(url), 'http://127.0.0.1:2333/api/v2/internal/notebook-config')
        assert.equal(init?.headers?.['x-yozora-internal-key'], 'internal-key-secret-padding-000000000001')
        if (coreMode === 'prerender') throw prerenderSentinel
        if (coreMode === '503') return new Response('down', { status: 503 })
        if (coreMode === 'empty') {
          return new Response(JSON.stringify({ repo: '', ref: 'main', token: '', webhookSecret: '', updatedAt: '' }), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            repo: 'owner/notebook',
            ref: 'main',
            token: 'ghp_super_secret_token_never_cache',
            webhookSecret: 'whsec_never_cache',
            updatedAt: '2026-05-01T00:00:00Z',
          }),
          { status: 200 },
        )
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

    // 1) Core 返回已配置：仅缓存脱敏布尔值 true，零明文密钥、零 randomBytes，且 cacheLife 满足 stale >= 300
    const configuredRes = await nbMod.exports.isNotebookConfigured()
    assert.strictEqual(configuredRes, true, '[52] 内网 Core 返回已配置时 isNotebookConfigured 为 true')
    assert.strictEqual(randomBytesCalls, 0, '[52] 冷启动调用 isNotebookConfigured 绝不触发 crypto.randomBytes')
    assert.strictEqual(simulatedCache.get('cachedCoreNotebookConfigured'), true, '[52] "use cache" 仅存储脱敏布尔值')
    assert.equal(JSON.stringify([...simulatedCache.entries()]).includes('ghp_super_secret'), false, '[52] 缓存中绝不包含明文 token')
    assert.equal(JSON.stringify([...simulatedCache.entries()]).includes('whsec_never_cache'), false, '[52] 缓存中绝不包含明文 webhookSecret')
    assert.ok(seenCacheLives.some((l) => l.stale >= 300 && l.revalidate === l.expire && l.expire >= 300), '[52] cacheLife 满足 PPR 静态外壳门槛')
    assert.ok(seenCacheTags.includes('notebook'), '[52] cacheTag 绑定 notebook')

    // 2) Core 返回未配置：清缓存后返回 false，仍零 randomBytes
    simulatedCache.clear()
    coreMode = 'empty'
    assert.strictEqual(await nbMod.exports.isNotebookConfigured(), false, '[52] 内网 Core 返回未配置时 isNotebookConfigured 为 false')
    assert.strictEqual(randomBytesCalls, 0)

    // 3) Core 临时 503：cachedCoreNotebookConfigured 抛错绝不落缓存；无 lastKnownCoreConfig 返 false，有 lastKnownCoreConfig 兜底返 true；恢复后立即可见 true
    simulatedCache.clear()
    coreMode = '503'
    assert.strictEqual(await nbMod.exports.isNotebookConfigured(), false)
    assert.equal(simulatedCache.has('cachedCoreNotebookConfigured'), false, '[52] Core 临时 503 绝不落入 1 小时缓存')
    coreGlobal[Symbol.for('yozora.notebook.store')].lastKnownCoreConfig = {
      repo: 'owner/notebook',
      ref: 'main',
      token: 'ghp_cached_in_mem',
      webhookSecret: '',
      updatedAt: '',
    }
    assert.strictEqual(await nbMod.exports.isNotebookConfigured(), true, '[52] Core 临时 503 时可回退 lastKnownCoreConfig')
    assert.equal(simulatedCache.has('cachedCoreNotebookConfigured'), false)
    coreMode = 'configured'
    assert.strictEqual(await nbMod.exports.isNotebookConfigured(), true, '[52] Core 恢复后立即恢复 true 并写入缓存')
    assert.strictEqual(simulatedCache.get('cachedCoreNotebookConfigured'), true)
    assert.strictEqual(randomBytesCalls, 0)

    // 4) Next 预渲染控制异常必须经 unstable_rethrow 原样透传（含 isNotebookConfigured 及 4 处调用点）
    simulatedCache.clear()
    coreMode = 'prerender'
    await assert.rejects(() => nbMod.exports.isNotebookConfigured(), (err) => err === prerenderSentinel, '[52] isNotebookConfigured 绝不吞掉 Next 预渲染控制异常')

    const headerSearchRethrow = loadWebModule('apps/web/components/header-search.tsx', (id) => {
      if (id === 'next/navigation') return { unstable_rethrow: mockUnstableRethrow }
      if (id === '../lib/blog-data') return { getNavigationData: async () => ({ pageMeta: [] }) }
      if (id === '../lib/i18n/server') return { getLocale: async () => 'zh', getT: async () => zh }
      if (id === '../lib/notebook-data') return { isNotebookConfigured: async () => { throw prerenderSentinel } }
      if (id === './command-search') return { default: () => null }
      return webRequire(id)
    })
    await assert.rejects(() => headerSearchRethrow.default(), (err) => err === prerenderSentinel, '[52] HeaderSearch 必须经 unstable_rethrow 透传预渲染控制异常')

    const sitemapRethrow = loadWebModule('apps/web/app/sitemap.ts', (id) => {
      if (id === 'next/navigation') return { unstable_rethrow: mockUnstableRethrow }
      if (id === '@/lib/blog-data') return { getSiteUrl: async () => 'https://example.test', getNavigationData: async () => ({ pageMeta: [] }), getCategories: async () => [], getTimeline: async () => [] }
      if (id === '@/lib/content-urls') return contentUrls
      if (id === '@/lib/i18n/config') return i18nConfig
      if (id === '@/lib/i18n/data') return { getSiteLocales: async () => ['zh'] }
      if (id === '@/lib/yuujinchou-data') return { getPublicYuujinchouRoster: async () => ({ status: 'unconfigured', roster: [] }) }
      if (id === '@/lib/notebook-data') return { isNotebookConfigured: async () => { throw prerenderSentinel } }
      return webRequire(id)
    })
    await assert.rejects(() => sitemapRethrow.default(), (err) => err === prerenderSentinel, '[52] sitemap 必须经 unstable_rethrow 透传预渲染控制异常')

    const nbPageRethrow = loadWebModule('apps/web/app/[locale]/notebook/page.tsx', (id) => {
      if (id === 'next/navigation') return { unstable_rethrow: mockUnstableRethrow }
      if (id === '@/components/notebook-list') return { default: () => null }
      if (id === '@/lib/i18n/server') return { getT: async () => zh }
      if (id === '@/lib/notebook-data') return { isNotebookConfigured: async () => { throw prerenderSentinel } }
      return webRequire(id)
    })
    await assert.rejects(() => nbPageRethrow.generateMetadata(), (err) => err === prerenderSentinel, '[52] notebook/page generateMetadata 必须经 unstable_rethrow 透传预渲染控制异常')
  }

  // (3b) 导航桌面 + 手机菜单：notebookEnabled=false 隐藏 /notebook，true 显示 /notebook
  let mobileSections = []
  const navMenuMod = loadWebModule('apps/web/components/navigation-menu.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === 'react') return React
    if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
    if (id === '@base-ui/react/navigation-menu') {
      const box = (tag) => ({ children, render }) => {
        if (render && React.isValidElement(render)) return React.cloneElement(render, {}, children)
        return React.createElement(tag, null, children)
      }
      return {
        NavigationMenu: {
          Root: box('nav'),
          List: box('ul'),
          Item: box('li'),
          Trigger: box('button'),
          Content: box('div'),
          Link: box('a'),
          Icon: box('span'),
          Portal: ({ children }) => React.createElement(React.Fragment, null, children),
          Positioner: box('div'),
          Popup: box('div'),
          Viewport: box('div'),
        },
      }
    }
    if (id === 'lucide-react') return { ArrowRight: () => null, ArrowUpRight: () => null, ChevronDown: () => null }
    if (id === 'motion/react') return { LayoutGroup: ({ children }) => children, MotionConfig: ({ children }) => children, motion: { span: () => React.createElement('span') } }
    if (id === './locale-provider') return { default: ({ href, children }) => React.createElement('a', { href }, children), useLocale: () => 'zh', useLocalePathname: () => '/', useT: () => zh }
    if (id === '../lib/i18n/config') return i18nConfig
    if (id === '../lib/island-store') return { useIsland: () => () => {} }
    if (id === '../lib/date') return dateMod
    if (id === './contact-card') return { default: () => null }
    if (id === './social-tooltip') return { default: ({ children }) => children, SocialTooltipGroup: ({ children }) => children }
    if (id === './mobile-menu') return { default: ({ sections }) => { mobileSections = sections; return null } }
    if (id === './roll-text') return { default: ({ children }) => children }
    if (id === './locked-mark') return { default: () => null }
    return webRequire(id)
  })

  const htmlHidden = renderToStaticMarkup(
    React.createElement(navMenuMod.default, {
      state: { status: 'ready', pages: [], panels: null, notebookEnabled: false, socials: [] },
    }),
  )
  assert.equal(htmlHidden.includes('/notebook'), false, '[52] 小本子未配置时桌面导航隐藏 /notebook')
  assert.equal(mobileSections.some((s) => s.href === '/notebook'), false, '[52] 小本子未配置时手机菜单隐藏 /notebook')

  const htmlShown = renderToStaticMarkup(
    React.createElement(navMenuMod.default, {
      state: { status: 'ready', pages: [], panels: null, notebookEnabled: true, socials: [] },
    }),
  )
  assert.equal(htmlShown.includes('/notebook'), true, '[52] 小本子已配置时桌面导航正常显示 /notebook')
  assert.equal(mobileSections.some((s) => s.href === '/notebook'), true, '[52] 小本子已配置时手机菜单正常显示 /notebook')

  // (3c) 搜索入口 header-search.tsx、sitemap.ts 与 notebook/page.tsx metadata
  let searchLinks = []
  const headerSearchHidden = loadWebModule('apps/web/components/header-search.tsx', (id) => {
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id === '../lib/blog-data') return { getNavigationData: async () => ({ pageMeta: [] }) }
    if (id === '../lib/i18n/server') return { getLocale: async () => 'zh', getT: async () => zh }
    if (id === '../lib/notebook-data') return { isNotebookConfigured: async () => false }
    if (id === './command-search') return { default: ({ links }) => { searchLinks = links; return null } }
    return webRequire(id)
  })
  renderToStaticMarkup(await headerSearchHidden.default())
  assert.equal(searchLinks.some((l) => l.href === '/notebook'), false, '[52] 小本子未配置时搜索弹窗隐藏 /notebook')

  const sitemapHidden = loadWebModule('apps/web/app/sitemap.ts', (id) => {
    if (id === '@/lib/blog-data') return { getSiteUrl: async () => 'https://example.test', getNavigationData: async () => ({ pageMeta: [] }), getCategories: async () => [], getTimeline: async () => [] }
    if (id === '@/lib/content-urls') return contentUrls
    if (id === '@/lib/i18n/config') return i18nConfig
    if (id === '@/lib/i18n/data') return { getSiteLocales: async () => ['zh'] }
    if (id === '@/lib/yuujinchou-data') return { getPublicYuujinchouRoster: async () => ({ status: 'unconfigured', roster: [] }) }
    if (id === '@/lib/notebook-data') return { isNotebookConfigured: async () => false }
    return webRequire(id)
  })
  const sitemapUrls = (await sitemapHidden.default()).map((e) => e.url)
  assert.equal(sitemapUrls.some((u) => u.endsWith('/notebook')), false, '[52] 小本子未配置时 sitemap 不收录 /notebook')

  const nbPageHidden = loadWebModule('apps/web/app/[locale]/notebook/page.tsx', (id) => {
    if (id === '@/components/notebook-list') return { default: () => null }
    if (id === '@/lib/i18n/server') return { getT: async () => zh }
    if (id === '@/lib/notebook-data') return { isNotebookConfigured: async () => false }
    return webRequire(id)
  })
  const hiddenMeta = await nbPageHidden.generateMetadata()
  assert.equal(hiddenMeta.alternates, undefined, '[52] 小本子未配置时不声明 RSS alternates')

  // (3d) feed.xml：未配置返 404，已配置但离线返 503
  let nbFeedError = new notebookLib.NotebookError('source_unconfigured', 'unconfigured')
  const nbFeedMod = loadWebModule('apps/web/app/notebook/feed.xml/route.ts', (id) => {
    if (id === 'next/navigation') return { unstable_rethrow() {} }
    if (id === 'next/server') return { connection: async () => {} }
    if (id === '@/lib/blog-data') return { getSiteSettings: async () => ({ siteUrl: 'https://example.test', name: 'Yozora' }) }
    if (id === '@/lib/feed') return { cdata: (s) => s, escapeXml: (s) => s }
    if (id === '@/lib/notebook') return notebookLib
    if (id === '@/lib/notebook-data') return { loadNotebookIndex: async () => { throw nbFeedError } }
    return webRequire(id)
  })
  assert.equal((await nbFeedMod.GET()).status, 404, '[52] 小本子未配置时 feed.xml 返回 404 而非 503')
  nbFeedError = new notebookLib.NotebookError('remote_fetch_failed', 'github down')
  assert.equal((await nbFeedMod.GET()).status, 503, '[52] 小本子已配置但离线时 feed.xml 仍返回 503')

  // (3e) notebook-list.tsx：未配置展示温和空态（无 LoadError 重试），已配置离线仍展示 LoadError
  let nbListError = new notebookLib.NotebookError('source_unconfigured', 'unconfigured')
  const nbListMod = loadWebModule('apps/web/components/notebook-list.tsx', (id) => {
    if (id === 'next/headers') return { headers: async () => new Headers() }
    if (id === 'next/navigation') return { notFound() { throw new Error('NOT_FOUND') }, unstable_rethrow() {} }
    if (id === '../lib/i18n/config') return i18nConfig
    if (id === '../lib/i18n/server') return { getLocale: async () => 'zh', getT: async () => zh }
    if (id === '../lib/notebook') return notebookLib
    if (id === '../lib/notebook-data') {
      return {
        NOTEBOOK_PROXY_FAILURE_HEADER: 'x-yozora-notebook-proxy-token',
        verifyNotebookProxyFailureToken: () => null,
        loadNotebookIndex: async () => { throw nbListError },
      }
    }
    if (id === './load-error') return { default: ({ what, href }) => React.createElement('div', { 'data-load-error': what, 'data-retry-href': href }) }
    if (id === './notebook-body') return { default: () => null }
    if (id === './notebook-book') return { default: () => null }
    return webRequire(id)
  })
  const unconfiguredHtml = renderToStaticMarkup(await nbListMod.default({ searchParams: Promise.resolve({}) }))
  assert.ok(unconfiguredHtml.includes(zh.notebook.unconfiguredHeading), '[52] 直接访问未配置的小本子展示清晰未配置提示')
  assert.equal(unconfiguredHtml.includes('data-load-error'), false, '[52] 未配置不渲染可反复重试的 LoadError')

  nbListError = new notebookLib.NotebookError('remote_fetch_failed', 'offline')
  const offlineHtml = renderToStaticMarkup(await nbListMod.default({ searchParams: Promise.resolve({}) }))
  assert.equal(offlineHtml.includes('data-load-error'), true, '[52] 已配置但临时离线仍保留可重试 LoadError')
}

// =========================================================================
// 4. [53] 空配置与配置读取失败去原站长硬编码（且不触发他人活动请求）
// =========================================================================
{
  const themeConfig = runTs('apps/web/lib/theme-config.ts', { './i18n/msg': loadI18n().msg })
  const emptyParsed = plain(themeConfig.parseSiteContent(null, 'zh', {}))
  assert.deepEqual(emptyParsed.accounts, { github: null, leetcode: null }, '[53] 空配置默认 GitHub/力扣账号为 null')
  assert.equal(emptyParsed.footer.icp, null, '[53] 空配置默认萌备号为 null')
  assert.equal(/sin6626|sin-mt|20265334|大三学生/i.test(JSON.stringify(emptyParsed)), false, '[53] 空配置不露出原站长身份信息')

  // 已配置的 theme/yozora 完整保留原样
  const customParsed = plain(themeConfig.parseSiteContent({
    accounts: { github: 'custom-user', leetcode: 'custom-lc' },
    footer: { icp: { label: '萌ICP备9999号', href: 'https://icp.gov.moe/?keyword=9999' } },
  }, 'zh', {}))
  assert.deepEqual(customParsed.accounts, { github: 'custom-user', leetcode: 'custom-lc' })
  assert.deepEqual(customParsed.footer.icp, { label: '萌ICP备9999号', href: 'https://icp.gov.moe/?keyword=9999' })

  // 空配置下 getActivitySky 直接返回 null，且 0 次外部 fetch
  let externalFetches = 0
  const skyCalendar = loadWebModule('apps/web/lib/sky-calendar.ts', webRequire)
  const activitySkyMod = loadWebModule(
    'apps/web/lib/activity-sky.ts',
    (id) => {
      if (id === 'server-only') return {}
      if (id === 'next/cache') return { cacheLife() {}, cacheTag() {} }
      if (id === './api') return { getApiClient: () => ({ snippet: { getByReferenceAndName: async () => { throw new Error('should not query core') } } }) }
      if (id === './blog-data') return { getSiteContent: async () => emptyParsed }
      if (id === './sky-calendar') return skyCalendar
      return webRequire(id)
    },
    {
      fetch: async () => {
        externalFetches += 1
        throw new Error('must not fetch')
      },
    },
  )
  assert.equal(await activitySkyMod.getActivitySky(), null, '[53] 空配置时 getActivitySky 返回 null')
  assert.equal(externalFetches, 0, '[53] 空配置绝不替陌生站点请求他人 GitHub/力扣活动')
}

// =========================================================================
// 5. [57] 退出接口报错保留登录态并提供清晰失败反馈与重试
// =========================================================================
{
  let signOutMode = '503'
  let sessionMode = 'reader'
  const sessionMod = loadWebModule(
    'apps/web/components/reader-session.ts',
    (id) => {
      if (id === 'react') return React
      if (id === './locale-provider') return { useT: () => zh }
      if (id === '../lib/address-typing') return { realHref: () => 'https://example.test/' }
      return webRequire(id)
    },
    {
      fetch: async (url) => {
        if (String(url).endsWith('/auth/sign-out')) {
          if (signOutMode === 'network') throw new Error('ECONNRESET')
          if (signOutMode === '503') return new Response('down', { status: 503 })
          if (signOutMode === '500') return new Response('err', { status: 500 })
          return new Response('{}', { status: 200 })
        }
        if (String(url).endsWith('/auth/get-session')) {
          if (sessionMode === 'reader') {
            return new Response(JSON.stringify({ user: { name: 'Alice', role: 'reader' } }), { status: 200 })
          }
          return new Response(JSON.stringify({ user: null }), { status: 200 })
        }
        throw new Error(`unexpected ${url}`)
      },
    },
  )

  const readerState = { status: 'reader', reader: { name: 'Alice', isOwner: false } }
  sessionMod.setReaderSessionForTest(readerState, 'https://api.test')

  // 503 且会话仍有效：抛错且保持登录态
  await assert.rejects(() => sessionMod.signOut('https://api.test'), /HTTP 503/)
  assert.equal(sessionMod.getReaderSessionSnapshot().status, 'reader', '[57] signOut 返回 503 且会话仍在时保留登录态')

  // 网络拒绝：抛错且保持登录态
  signOutMode = 'network'
  await assert.rejects(() => sessionMod.signOut('https://api.test'), /ECONNRESET/)
  assert.equal(sessionMod.getReaderSessionSnapshot().status, 'reader', '[57] signOut 网络拒绝时保留登录态')

  // 500 但复核确认服务端已无会话：安全切换 guest
  signOutMode = '500'
  sessionMode = 'guest'
  await sessionMod.signOut('https://api.test')
  assert.equal(sessionMod.getReaderSessionSnapshot().status, 'guest', '[57] 复核确认服务端已登出才切换为 guest')

  // 200 正常登出
  sessionMod.setReaderSessionForTest(readerState, 'https://api.test')
  signOutMode = '200'
  await sessionMod.signOut('https://api.test')
  assert.equal(sessionMod.getReaderSessionSnapshot().status, 'guest')

  // AccountMenu 菜单退出失败：不调用 router.refresh()，展示 role="alert" 失败提示，重试成功后刷新
  const menuHarness = createHookHarness()
  let refreshCount = 0
  let failLogoutOnce = true
  const accountMenuMod = loadWebModule('apps/web/components/account-menu.tsx', (id) => {
    if (id.endsWith('.css')) return {}
    if (id === 'react') return menuHarness.reactMock
    if (id === 'next/navigation') return { useRouter: () => ({ refresh: () => { refreshCount += 1 } }) }
    if (id === 'lucide-react') return { CircleUserRound: () => null, LoaderCircle: () => null, LogOut: () => null, X: () => null }
    if (id === 'zustand') return { create: () => (init) => { let st = {}; st = init((p) => { st = { ...st, ...(typeof p === 'function' ? p(st) : p) } }); const hook = () => st; hook.getState = () => st; return hook } }
    if (id === '../lib/island-store') return { useIsland: () => () => {} }
    if (id === './locale-provider') return { useT: () => zh }
    if (id === '@base-ui/react/dialog') return { Dialog: { Root: () => null, Portal: () => null, Backdrop: () => null, Popup: () => null, Title: () => null, Description: () => null, Close: () => null } }
    if (id === '@base-ui/react/menu') {
      return {
        Menu: {
          Root: 'MenuRoot',
          Trigger: 'MenuTrigger',
          Portal: 'MenuPortal',
          Positioner: 'MenuPositioner',
          Popup: 'MenuPopup',
          Group: 'MenuGroup',
          GroupLabel: 'MenuGroupLabel',
          Separator: 'MenuSeparator',
          Item: 'MenuItem',
        },
      }
    }
    if (id === './reader-session') {
      return {
        providerNames: { github: 'GitHub', google: 'Google' },
        signIn: async () => {},
        signOut: async () => {
          if (failLogoutOnce) {
            failLogoutOnce = false
            throw new Error('503')
          }
        },
        useLoginError: () => null,
        useReaderSession: () => readerState,
      }
    }
    return webRequire(id)
  })

  // AccountMenu 渲染 AccountDropdown 子组件：直接展开执行 AccountDropdown 的函数本体
  const renderMenu = () => {
    const outer = menuHarness.render(() =>
      accountMenuMod.default({ apiUrl: 'https://api.test', providers: [], site: { name: 'Yozora' }, host: false }),
    )
    const dropdownEl = outer.props.children[0]
    return dropdownEl.type(dropdownEl.props)
  }

  const dropTree1 = renderMenu()
  const logoutItem1 = findVNode(dropTree1, (n) => n.type === 'MenuItem')
  logoutItem1.props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(refreshCount, 0, '[57] 退出接口失败时绝不静默调用 router.refresh()')
  const dropTreeAfterFail = renderMenu()
  const alertNode = findVNode(dropTreeAfterFail, (n) => n.props?.role === 'alert')
  assert.equal(alertNode?.props?.children, zh.account.logoutFailed, '[57] 退出失败时菜单内必须展示明确错误反馈')

  // 再次点击退出重试成功
  const logoutItem2 = findVNode(dropTreeAfterFail, (n) => n.type === 'MenuItem')
  logoutItem2.props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(refreshCount, 1, '[57] 重试退出成功后才刷新页面')
}

// =========================================================================
// 6. [58] 禁用浏览器存储（含 SecurityError）时主题切换与互动组件容错
// =========================================================================
{
  const throwSec = () => {
    const err = new Error('The operation is insecure.')
    err.name = 'SecurityError'
    throw err
  }
  const blockedStorageGlobal = {}
  Object.defineProperty(blockedStorageGlobal, 'localStorage', { get: throwSec, enumerable: true })
  Object.defineProperty(blockedStorageGlobal, 'sessionStorage', { get: throwSec, enumerable: true })

  const fakeDoc = {
    documentElement: { dataset: { theme: 'dark' } },
    startViewTransition: undefined,
  }
  const fakeWin = {
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
    removeEventListener() {},
  }

  // (6a) 主题切换连续两次（dark -> light -> dark）
  const themeSandbox = { document: fakeDoc, window: fakeWin }
  Object.defineProperty(themeSandbox, 'localStorage', { get: throwSec, enumerable: true })
  const themeMod = loadWebModule(
    'apps/web/components/theme-switcher.tsx',
    (id) => {
      if (id.endsWith('.css')) return {}
      if (id === 'lucide-react') return { Moon: () => null, Sun: () => null }
      if (id === './locale-provider') return { useT: () => zh }
      return webRequire(id)
    },
    themeSandbox,
  )
  assert.equal(themeMod.readTheme(), 'dark')
  themeMod.toggleTheme()
  assert.equal(fakeDoc.documentElement.dataset.theme, 'light', '[58] 禁用 localStorage 时首次切换必须切到 light')
  assert.equal(themeMod.readTheme(), 'light')
  themeMod.toggleTheme()
  assert.equal(fakeDoc.documentElement.dataset.theme, 'dark', '[58] 禁用 localStorage 时二次切换必须切回 dark')
  assert.equal(themeMod.readTheme(), 'dark')

  // (6b) 文章点赞：localStorage getter 全抛错，服务端 204 成功绝不误报网络失败，且内存态立即标记已赞
  const likeSandbox = {}
  Object.defineProperty(likeSandbox, 'localStorage', { get: throwSec, enumerable: true })
  const likeMod = loadWebModule(
    'apps/web/lib/use-article-like.ts',
    (id) => {
      if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
      if (id === '../components/locale-provider') return { useLocale: () => 'zh', useT: () => zh }
      return webRequire(id)
    },
    likeSandbox,
  )
  assert.equal(likeMod.readArticleLiked('liked:post:p58'), false, '[58] 禁用 localStorage 时读取点赞状态不抛错')
  const likeResult = await likeMod.submitArticleLike({
    apiUrl: 'https://api.test',
    id: 'p58',
    type: 'post',
    like: 3,
    chinese: true,
    likeFailed: '失败',
    likeNetwork: '网络错误',
    fetcher: async () => new Response(null, { status: 204 }),
  })
  assert.deepEqual(plain(likeResult), { status: 'liked', alreadySupported: false }, '[58] 禁用 localStorage 时点赞成功绝不误报网络错误')
  assert.equal(likeMod.readArticleLiked('liked:post:p58'), true, '[58] 禁用 localStorage 时内存回退立即记住已赞状态')

  // (6c) 思考赞踩：禁用 localStorage 时读写不抛错
  const attSandbox = {}
  Object.defineProperty(attSandbox, 'localStorage', { get: throwSec, enumerable: true })
  const attMod = loadWebModule(
    'apps/web/components/recently-attitude.tsx',
    (id) => {
      if (id === 'lucide-react') return { ThumbsDown: () => null, ThumbsUp: () => null }
      if (id === 'next/navigation') return { useRouter: () => ({ refresh() {} }) }
      if (id === './locale-provider') return { useT: () => zh }
      return webRequire(id)
    },
    attSandbox,
  )
  assert.equal(attMod.readStoredAttitude('attitude:r58'), null, '[58] 禁用 localStorage 时读取赞踩不抛错')
  attMod.writeStoredAttitude('attitude:r58', 'up')

  // (6d) 阅读上报：禁用 sessionStorage 时不抛错、正常上报一次、二次去重不重发
  const statsSandbox = {}
  Object.defineProperty(statsSandbox, 'sessionStorage', { get: throwSec, enumerable: true })
  const statsMod = loadWebModule(
    'apps/web/components/article-stats.tsx',
    (id) => {
      if (id === 'lucide-react') return { Heart: () => null }
      if (id === '../lib/use-article-like') return likeMod
      if (id === './locale-provider') return { useT: () => zh }
      return webRequire(id)
    },
    statsSandbox,
  )
  let ackCalls = 0
  const ackFetch = async () => {
    ackCalls += 1
    return new Response(null, { status: 204 })
  }
  assert.equal(statsMod.reportArticleReadOnce({ apiUrl: 'https://api.test', id: 'p58', type: 'post', fetcher: ackFetch }), true)
  assert.equal(statsMod.reportArticleReadOnce({ apiUrl: 'https://api.test', id: 'p58', type: 'post', fetcher: ackFetch }), false)
  assert.equal(ackCalls, 1, '[58] 禁用 sessionStorage 时阅读上报不抛错且每页仅上报一次')
}

// =========================================================================
// 7. [59] Admin 碎碎念 21 条删去第 1 页 1 条后再加载下一页精准拿回第 21 条
// =========================================================================
{
  const murmursIndexMod = loadAdminModule('apps/admin/src/views/murmurs/index.tsx', (id) => {
    if (id === 'vue') return { computed: (fn) => ({ value: fn() }), defineComponent: (o) => o, onMounted() {}, ref: (v) => ({ value: v }) }
    if (id === 'lucide-vue-next') return { MessageCircleMore: '', Pencil: '', Trash2: '' }
    if (id === 'naive-ui') return { NButton: '', NPopconfirm: '', NSkeleton: '', NTooltip: '' }
    if (id === 'vue-sonner') return { toast: { success() {}, error() {} } }
    if (id === '~/api/murmurs') return { murmursApi: {} }
    if (id === './composer') return { MurmurComposer: '' }
    if (id === './image-preview') return { useImagePreview: () => ({ open() {}, ImagePreview: () => null }) }
    if (id === './index.module.css') return { default: {} }
    if (id === './murmur-body') return { MurmurBody: '' }
    return adminRequire(id)
  })

  // 模拟 21 条后端记录（按 created desc, id desc 排）
  let db = Array.from({ length: 21 }, (_, idx) => {
    const rank = idx + 1
    return {
      id: (0x670000000000000000000100n - BigInt(rank)).toString(16).padStart(24, '0'),
      content: `碎碎念 #${rank}`,
      created: new Date(Date.UTC(2026, 4, 1, 12, 0, 0) - rank * 1000).toISOString(),
    }
  })

  const queryBackend = ({ page = 1, size = 20, beforeCreated, beforeId }) => {
    if (beforeCreated && beforeId) {
      const beforeTs = Date.parse(beforeCreated)
      const matched = db.filter((item) => {
        const ts = Date.parse(item.created)
        return ts < beforeTs || (ts === beforeTs && item.id < beforeId)
      })
      const data = matched.slice(0, size)
      return { data, pagination: { total: db.length, hasNextPage: matched.length > size } }
    }
    const start = (page - 1) * size
    const data = db.slice(start, start + size)
    return { data, pagination: { total: db.length, hasNextPage: start + size < db.length } }
  }

  // 第 1 页拉 20 条
  let loaded = []
  const firstParams = murmursIndexMod.buildNextMurmurCursorParams(loaded, 20)
  const firstRes = queryBackend(firstParams)
  loaded.push(...firstRes.data)
  assert.equal(loaded.length, 20)
  assert.equal(firstRes.pagination.hasNextPage, true)

  // 删除第 1 页第 1 条（#1）
  const deletedId = loaded[0].id
  db = db.filter((x) => x.id !== deletedId)
  loaded = loaded.filter((x) => x.id !== deletedId)
  assert.equal(loaded.length, 19)

  // 点击加载更多：使用最后一条的 (created, id) 游标，精准拿回第 21 条绝不跳过！
  const nextParams = murmursIndexMod.buildNextMurmurCursorParams(loaded, 20)
  assert.equal(nextParams.beforeId, loaded.at(-1).id)
  const nextRes = queryBackend(nextParams)
  assert.deepEqual(plain(nextRes.data.map((x) => x.content)), ['碎碎念 #21'], '[59] 删去第 1 页 1 条后加载下一页必须精准拿回原第 21 条')
  assert.equal(nextRes.pagination.hasNextPage, false)
  assert.equal(nextRes.pagination.total, 20)
}

console.log('PASS Batch 5 behavioral regressions (#46, #52, #53, #57, #58, #59, #60)')
