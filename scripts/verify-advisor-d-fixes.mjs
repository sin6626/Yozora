// Advisor (d) 终审阻断项与边界修复离线行为回归（B1、B2、B3、F2）
// - B1：三类写作页（手记、独立页、博文）等待 waitForPendingSave() 期间修改表单/设置中止发布；正式请求发出后在途修改保留新输入并补存
// - B2：getDraftByRef 返回 503 阻断自动/手动写入与发布且支持重试与安全解绑；普通 PUT 保存携带 expectedVersion 并在 409 时停止盲重试保留未保存修改；DraftRecoveryModal 恢复携带 expectedVersion
// - B3：Web getMatchedNotes 话题页与搜索在冷/热缓存索引下，公开->上锁绝不被旧缓存覆盖（只指 nid、无 slug/摘要/统计/AI 请求），上锁->公开绝不被旧缓存反向误锁
// - F2：scripts/write-draft.mjs 预读 2xx 但缺少合法 version 时中止普通写入，绝不发无版本 PUT
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import vm from 'node:vm'
import { loadI18n, runTs } from './lib/i18n-source.mjs'

const execFileAsync = promisify(execFile)
const admin = new URL('../apps/admin/', import.meta.url)
const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url))
const adminRequire = createRequire(new URL('package.json', admin))
const ts = webRequire('typescript')
const vue = adminRequire('vue')
const schema = await import(new URL('node_modules/@suzuri/editor/dist/schema/index.js', admin))

const loadAdmin = (relPath, mocks = {}, extraGlobals = {}) => {
  const mod = { exports: {} }
  const code = ts.transpileModule(readFileSync(new URL(`src/${relPath}`, admin), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: '__h',
      jsxFragmentFactory: '__Frag',
    },
  }).outputText
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) => (id in mocks ? mocks[id] : adminRequire(id)),
    __h: vue.h,
    __Frag: vue.Fragment,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    JSON,
    Promise,
    Object,
    Array,
    Map,
    Set,
    Error,
    ...extraGlobals,
  })
  return mod.exports
}

const { isRichFormat } = loadAdmin('shared/types/base.ts')
const richContent = loadAdmin('utils/rich-content.ts', {
  '@suzuri/editor/schema': schema,
  '~/shared/types/base': { isRichFormat },
})
const plateText = loadAdmin('utils/plate-text.ts', {
  '@suzuri/editor/schema': schema,
})
const writeGuards = loadAdmin('utils/write-guards.ts')
const writeDraftFields = loadAdmin('utils/write-draft-fields.ts', {
  './write-guards': writeGuards,
})
const urlSlug = loadAdmin('utils/url-slug.ts')

const stubComp = (name) =>
  vue.defineComponent({
    name,
    inheritAttrs: false,
    setup(_, { slots, attrs }) {
      return () => vue.h(name, attrs, slots.default?.())
    },
  })

const walkNodes = (node, fn) => {
  if (!node) return
  if (Array.isArray(node)) return node.forEach((n) => walkNodes(n, fn))
  if (typeof node === 'object') {
    fn(node)
    if (Array.isArray(node.children)) walkNodes(node.children, fn)
    else if (typeof node.children?.default === 'function') walkNodes(node.children.default(), fn)
  }
}

async function mountWriteView(kind, options = {}) {
  const viewFile =
    kind === 'post'
      ? 'views/manage-posts/write.tsx'
      : kind === 'note'
        ? 'views/manage-notes/write.tsx'
        : 'views/manage-pages/write.tsx'

  const toasts = []
  const routerCalls = []
  const apiCalls = []
  const draftCalls = []
  const routeQuery = vue.reactive({ ...(options.initialQuery ?? {}) })
  const mountedCbs = []
  let layoutActionsVNode = null
  let releaseDraftSave = null
  let releasePublish = null
  let nextPublishResponse = null

  const applyRouteReplace = (to) => {
    routerCalls.push(['replace', to])
    for (const k of Object.keys(routeQuery)) delete routeQuery[k]
    Object.assign(routeQuery, to.query ?? {})
  }

  const fakeDraftsApi = {
    getById: async (id) => (options.onGetById ? options.onGetById(id) : null),
    getByRef: async (refType, refId) =>
      options.onGetByRef ? options.onGetByRef(refType, refId) : null,
    getNewDrafts: async () => [],
    create: async (payload) => {
      draftCalls.push(['create', payload])
      if (releaseDraftSave) {
        await new Promise((r) => {
          releaseDraftSave.resolve = r
        })
      }
      return { id: `draft-${kind}-1`, version: 4, updated: new Date().toISOString() }
    },
    update: async (id, payload) => {
      draftCalls.push(['update', id, payload])
      if (releaseDraftSave) {
        await new Promise((r) => {
          releaseDraftSave.resolve = r
        })
      }
      return { id, version: (payload.expectedVersion ?? 4) + 1, updated: new Date().toISOString() }
    },
  }

  const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
    vue: { ...vue, onUnmounted: () => {} },
    '~/api': { draftsApi: fakeDraftsApi },
    '~/shared/types/base': { isRichFormat },
    '~/utils/rich-content': richContent,
  })

  const { useWriteDraft } = loadAdmin('hooks/use-write-draft.ts', {
    vue,
    'vue-router': {
      useRoute: () => ({ query: routeQuery }),
      useRouter: () => ({
        replace: async (to) => applyRouteReplace(to),
        push: async (to) => {
          routerCalls.push(['push', to])
        },
      }),
    },
    './use-server-draft': { useServerDraft },
    '~/utils/plate-text': plateText,
  })

  let captured = null
  const wrappedUseWriteDraft = (data, opts) => {
    const ret = useWriteDraft(data, {
      ...opts,
      ...(options.autoSaveIntervalMs !== undefined
        ? { interval: options.autoSaveIntervalMs }
        : {}),
    })
    captured = { data, ret }
    return ret
  }

  const fakeCrudApi = {
    getById: async (id) => ({
      id,
      nid: 88,
      title: 'Published Title',
      text: 'Published Body',
      slug: 'published-slug',
      categoryId: 'cat-1',
      contentFormat: 'markdown',
      content: '',
      created: '2026-12-01T00:00:00Z',
      related: [],
      password: null,
      publicAt: null,
      ...(options.publishedOverrides ?? {}),
    }),
    create: async (payload) => {
      apiCalls.push(['create', payload])
      if (releasePublish) {
        await new Promise((r) => {
          releasePublish.resolve = r
        })
      }
      return (
        nextPublishResponse ?? {
          id: `created-${kind}-1`,
          nid: 101,
          title: payload.title,
          text: payload.text,
          slug: payload.slug,
          images: [],
        }
      )
    },
    update: async (id, payload) => {
      apiCalls.push(['update', id, payload])
      if (releasePublish) {
        await new Promise((r) => {
          releasePublish.resolve = r
        })
      }
      return (
        nextPublishResponse ?? {
          id,
          nid: 88,
          title: payload.title,
          text: payload.text,
          slug: payload.slug,
          images: [],
        }
      )
    },
  }

  const mod = loadAdmin(
    viewFile,
    {
      vue: {
        ...vue,
        onBeforeMount: (fn) => fn(),
        onMounted: (fn) => {
          mountedCbs.push(fn)
        },
        onBeforeUnmount: () => {},
        watchEffect: (fn) => fn(),
      },
      'vue-router': {
        useRouter: () => ({
          replace: async (to) => applyRouteReplace(to),
          push: async (to) => {
            routerCalls.push(['push', to])
          },
        }),
      },
      'vue-sonner': {
        toast: {
          success: (m) => toasts.push(['success', m]),
          warning: (m) => toasts.push(['warning', m]),
          info: (m) => toasts.push(['info', m]),
          error: (m) => toasts.push(['error', m]),
        },
      },
      'date-fns': { add: (d) => d },
      'es-toolkit/compat': { isString: (v) => typeof v === 'string' },
      'lucide-vue-next': new Proxy({}, { get: () => stubComp('Icon') }),
      'naive-ui': new Proxy({}, { get: () => stubComp('Naive') }),
      '~/api/posts': { postsApi: fakeCrudApi },
      '~/api/notes': { notesApi: fakeCrudApi },
      '~/api/pages': { pagesApi: fakeCrudApi },
      '~/api/categories': { categoriesApi: { getList: async () => [] } },
      '~/api/topics': { topicsApi: { getList: async () => ({ data: [] }) } },
      '~/components/ai/ai-helper': { AiHelperButton: stubComp('AiHelperButton') },
      '~/components/button/header-action-button': {
        HeaderActionButton: stubComp('HeaderActionButton'),
      },
      '~/components/draft/draft-list-modal': { DraftListModal: stubComp('DraftListModal') },
      '~/components/draft/draft-load-error-modal': {
        DraftLoadErrorModal: stubComp('DraftLoadErrorModal'),
      },
      '~/components/draft/draft-recovery-modal': {
        DraftRecoveryModal: stubComp('DraftRecoveryModal'),
      },
      '~/components/draft/draft-save-indicator': {
        DraftSaveIndicator: stubComp('DraftSaveIndicator'),
      },
      '~/components/drawer/text-base-drawer': {
        FieldGroup: stubComp('FieldGroup'),
        FormField: stubComp('FormField'),
        SectionTitle: stubComp('SectionTitle'),
        SwitchRow: stubComp('SwitchRow'),
        TextBaseDrawer: stubComp('TextBaseDrawer'),
      },
      '~/components/editor/plate/uploads': { pendingUploadsError: () => null },
      '~/components/editor/write-editor': { WriteEditor: stubComp('WriteEditor') },
      '~/components/editor/write-editor/slug-input': { SlugInput: stubComp('SlugInput') },
      '~/components/location/get-location-button': {
        GetLocationButton: stubComp('GetLocationButton'),
      },
      '~/components/location/search-button': {
        SearchLocationButton: stubComp('SearchLocationButton'),
      },
      '~/components/special-button/parse-content': {
        ParseContentButton: stubComp('ParseContentButton'),
      },
      '~/components/special-button/preview': {
        HeaderPreviewButton: stubComp('HeaderPreviewButton'),
      },
      '~/constants/env': { WEB_URL: 'https://example.com' },
      '~/constants/note': { MOOD_SET: [], WEATHER_SET: [] },
      '~/hooks/use-parse-payload': {
        useParsePayloadIntoData: (target) => (payload) => Object.assign(target, payload),
      },
      '~/hooks/use-preferred-content-format': {
        usePreferredContentFormat: () => ({
          preferredContentFormat: vue.ref('markdown'),
          setPreferredContentFormat: () => {},
        }),
      },
      '~/hooks/use-store-ref': {
        useStoreRef: (store) =>
          store === 'CategoryStore'
            ? {
                data: vue.ref([{ id: 'cat-1', name: 'Tech', slug: 'tech' }]),
                fetch: async () => {},
                get: () => ({ id: 'cat-1', name: 'Tech', slug: 'tech' }),
              }
            : { viewport: vue.ref({ mobile: false, pad: false }) },
      },
      '~/hooks/use-write-draft': { useWriteDraft: wrappedUseWriteDraft },
      '~/layouts/content': {
        useLayout: () => ({
          setTitle: () => {},
          setHeaderClass: () => {},
          setActions: (vnode) => {
            layoutActionsVNode = vnode
          },
          setContentPadding: () => {},
          setHeaderSubtitle: () => {},
        }),
      },
      '~/models/draft': { DraftRefType: { Post: 'posts', Note: 'notes', Page: 'pages' } },
      '~/router/name': { RouteName: { ListPage: 'ListPage' } },
      '~/shared/types/base': { isRichFormat, publishFormatError: async () => null },
      '~/stores/category': { CategoryStore: 'CategoryStore' },
      '~/stores/ui': { UIStore: 'UIStore' },
      '~/utils/rich-content': richContent,
      '~/utils/write-guards': writeGuards,
      '~/utils/write-draft-fields': writeDraftFields,
      '~/utils/url-slug': urlSlug,
      '~/utils/time': { getDayOfYear: () => 1 },
      './hooks/use-memo-post-list': {
        useMemoPostList: () => ({
          datalist: vue.ref([]),
          loading: vue.ref(false),
          append: () => {},
          fetchNext: () => {},
          refresh: () => {},
        }),
      },
    },
    { window: { addEventListener: () => {}, removeEventListener: () => {} } },
  )

  const renderView = mod.default.setup(
    {},
    { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
  )
  for (const cb of mountedCbs) {
    await cb()
  }
  for (let i = 0; i < 20 && !captured.ret.draftInitialized.value; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }

  const getPublishClick = () => {
    let handler = null
    walkNodes(layoutActionsVNode, (n) => {
      if (n.type?.name === 'HeaderActionButton' && n.props?.name === '发布') {
        handler = n.props.onClick
      }
    })
    return handler
  }

  return {
    data: captured.data,
    ret: captured.ret,
    renderView,
    toasts,
    routerCalls,
    apiCalls,
    draftCalls,
    routeQuery,
    getPublishClick,
    dispose: () => {
      captured.ret.serverDraft.stopAutoSave()
    },
    setReleaseDraftSave: (v) => {
      releaseDraftSave = v
    },
    setReleasePublish: (v) => {
      releasePublish = v
    },
    setNextPublishResponse: (v) => {
      nextPublishResponse = v
    },
  }
}

// ============================================================================
// B1: 三类写作页（手记、独立页、博文）× 2 场景 = 6 组真实组件行为回归
// ============================================================================
for (const kind of ['note', 'page', 'post']) {
  // 场景 1：等待 waitForPendingSave() 期间修改表单/设置 -> 必须中止本次发布、0 错配请求、保留新输入、不离页
  {
    const ctx = await mountWriteView(kind)
    ctx.data.title = `Title V1 ${kind}`
    ctx.data.text = `Body V1 ${kind}`
    if ('slug' in ctx.data) ctx.data.slug = `slug-v1-${kind}`
    if ('categoryId' in ctx.data) ctx.data.categoryId = 'cat-1'
    if (kind === 'note') {
      ctx.data.passwordEnabled = false
      ctx.data.password = null
      ctx.data.isPublished = true
    }

    const draftGate = {}
    ctx.setReleaseDraftSave(draftGate)
    const inFlightSave = ctx.ret.serverDraft.saveDraft()

    const publishPromise = ctx.getPublishClick()()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(ctx.apiCalls.length, 0, `[B1] ${kind}: 等待草稿保存期间不得提前发布`)

    // 在 waitForPendingSave() 释放前修改表单与关键安全/路由设置
    if (kind === 'note') {
      ctx.data.passwordEnabled = true
      ctx.data.password = 'super-secret-2026'
      ctx.data.text = 'Confidential Note Body V2'
    } else if (kind === 'page') {
      ctx.data.title = 'Page Title V2'
      ctx.data.text = 'Page Body V2'
      ctx.data.slug = 'page-slug-v2'
    } else {
      ctx.data.text = 'Post Body V2'
      ctx.data.slug = 'post-slug-v2'
    }

    draftGate.resolve()
    await inFlightSave
    ctx.setReleaseDraftSave(null)
    await publishPromise

    assert.equal(
      ctx.apiCalls.length,
      0,
      `[B1] ${kind}: 等待保存期间内容/设置变化必须中止本次发布，绝不可混发两时刻数据`,
    )
    assert.equal(
      ctx.toasts.some(([level, msg]) => level === 'warning' && msg.includes('已取消本次发布')),
      true,
      `[B1] ${kind}: 应明确 warning 提示已取消本次发布`,
    )
    assert.equal(
      ctx.routerCalls.some(([m]) => m === 'push'),
      false,
      `[B1] ${kind}: 中止发布后绝不离页`,
    )
    assert.equal(
      ctx.ret.serverDraft.hasUnsavedChanges.value,
      true,
      `[B1] ${kind}: 新修改必须保持未保存状态以便后续保存`,
    )
    if (kind === 'note') {
      assert.equal(ctx.data.passwordEnabled, true)
      assert.equal(ctx.data.password, 'super-secret-2026')
      assert.equal(ctx.data.text, 'Confidential Note Body V2')
    } else if (kind === 'page') {
      assert.equal(ctx.data.title, 'Page Title V2')
      assert.equal(ctx.data.text, 'Page Body V2')
      assert.equal(ctx.data.slug, 'page-slug-v2')
    } else {
      assert.equal(ctx.data.text, 'Post Body V2')
      assert.equal(ctx.data.slug, 'post-slug-v2')
    }
    ctx.dispose()
  }

  // 场景 2：正式发布请求已发出后在途修改表单 -> 保留新输入、不回填旧响应、不离页、自动补存草稿
  {
    const ctx = await mountWriteView(kind)
    ctx.data.title = `Title Publish ${kind}`
    ctx.data.text = `Body Publish V1 ${kind}`
    if ('slug' in ctx.data) ctx.data.slug = `slug-pub-v1-${kind}`
    if ('categoryId' in ctx.data) ctx.data.categoryId = 'cat-1'

    const publishGate = {}
    ctx.setReleasePublish(publishGate)
    ctx.setNextPublishResponse({
      id: `pub-${kind}-1`,
      nid: 120,
      title: ctx.data.title,
      text: `Body Publish V1 ${kind}`,
      slug: `slug-pub-v1-${kind}`,
      images: [],
    })

    const publishPromise = ctx.getPublishClick()()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(ctx.apiCalls.length, 1, `[B1] ${kind}: 表单未变时应发出正式发布请求`)
    const draftCallsBefore = ctx.draftCalls.length

    // 在途继续编辑正文
    ctx.data.text = `Body In-Flight V2 ${kind}`

    publishGate.resolve()
    await publishPromise
    await ctx.ret.serverDraft.waitForPendingSave()

    assert.equal(
      ctx.data.text,
      `Body In-Flight V2 ${kind}`,
      `[B1] ${kind}: 发布在途新编辑绝不能被服务端旧响应覆盖`,
    )
    assert.equal(
      ctx.routerCalls.some(([m]) => m === 'push'),
      false,
      `[B1] ${kind}: 发布在途有新编辑时绝不离页`,
    )
    assert.ok(
      ctx.draftCalls.length > draftCallsBefore,
      `[B1] ${kind}: 发布在途有新编辑时必须触发草稿补存`,
    )
    ctx.dispose()
  }
}

// ============================================================================
// B2: getDraftByRef 503 阻断 + 重试/安全解绑 + 普通 PUT 带 expectedVersion + 409 停自动保存 + restoreVersion 传 expectedVersion
// ============================================================================
{
  let failRefLoad = true
  const ctx = await mountWriteView('post', {
    initialQuery: { id: '507f1f77bcf86cd799439011' },
    onGetByRef: async () => {
      if (failRefLoad) {
        const err = new Error('Service Unavailable')
        err.statusCode = 503
        throw err
      }
      return {
        id: 'draft-ref-v7',
        refType: 'posts',
        refId: '507f1f77bcf86cd799439011',
        title: 'Remote Unsaved v7',
        text: 'Remote Unsaved Body v7',
        contentFormat: 'markdown',
        version: 7,
        updated: new Date().toISOString(),
        typeSpecificData: { slug: 'published-slug' },
      }
    },
  })

  // 503 后必须进入加载失败阻断态：自动保存、手动保存、发布全部被拦截
  assert.equal(ctx.ret.draftLoadState.failed.value, true, '[B2] getDraftByRef 503 必须置 failed=true')
  assert.ok(ctx.ret.draftLoadState.error.value?.includes('关联草稿读取失败'))

  ctx.data.text = 'Local edit while ref draft failed'
  await ctx.ret.serverDraft.saveDraft()
  await ctx.ret.serverDraft.saveImmediately()
  await ctx.getPublishClick()()
  assert.equal(ctx.draftCalls.length, 0, '[B2] 关联草稿读取失败时绝不可发起 POST/PUT 覆写远端草稿')
  assert.equal(ctx.apiCalls.length, 0, '[B2] 关联草稿读取失败时绝不可发布')

  // 重试成功后解除阻断并展示恢复弹窗
  failRefLoad = false
  await ctx.ret.draftLoadState.retry()
  assert.equal(ctx.ret.draftLoadState.failed.value, false, '[B2] 重试成功后应清除失败阻断态')
  assert.equal(ctx.ret.recoveryModal.show.value, true, '[B2] 恢复远端未发布草稿后应弹出恢复弹窗')
  assert.equal(ctx.ret.serverDraft.lastSavedVersion.value, 7)

  // [R1-1] 验证三类写作页从关联草稿 503 点击 startFresh() 后完整重置已载入的旧发布数据与 nid，且静置超过自动保存周期发出 0 次草稿保存请求
  for (const kind of ['note', 'page', 'post']) {
    const ctxFresh = await mountWriteView(kind, {
      initialQuery: { id: '507f1f77bcf86cd799439012' },
      autoSaveIntervalMs: 25,
      publishedOverrides: {
        nid: 88,
        title: `Old Secret ${kind}`,
        text: `Old Body ${kind}`,
        slug: `old-slug-${kind}`,
        contentFormat: 'lexical',
        content: '{"root":{"type":"root","children":[]}}',
        password: 'my-old-secret-password',
        created: '2024-03-15T10:00:00.000Z',
        meta: { cover: 'https://img.example/old-cover.jpg' },
        images: [{ src: 'https://img.example/old-img.jpg' }],
      },
      onGetByRef: async () => {
        const err = new Error('503 ref down')
        err.statusCode = 503
        throw err
      },
    })
    assert.equal(ctxFresh.ret.draftLoadState.failed.value, true)
    assert.equal(ctxFresh.data.id, '507f1f77bcf86cd799439012')
    assert.equal(ctxFresh.data.contentFormat, 'lexical')

    ctxFresh.ret.draftLoadState.startFresh()

    assert.equal(ctxFresh.ret.draftLoadState.failed.value, false)
    assert.equal(ctxFresh.ret.serverDraft.refId.value, undefined, `[R1-1] ${kind}: startFresh 必须清除原 refId`)
    assert.equal(ctxFresh.routeQuery.id, undefined, `[R1-1] ${kind}: startFresh 必须移除路由 query.id`)
    assert.equal(ctxFresh.data.id, undefined, `[R1-1] ${kind}: startFresh 必须清空 data.id`)
    assert.equal(ctxFresh.data.title, '', `[R1-1] ${kind}: startFresh 必须清空 data.title`)
    assert.equal(ctxFresh.data.text, '', `[R1-1] ${kind}: startFresh 必须清空 data.text`)
    assert.equal(ctxFresh.data.content, '', `[R1-1] ${kind}: startFresh 必须清空 data.content`)
    assert.equal(ctxFresh.data.slug, '', `[R1-1] ${kind}: startFresh 必须清空 data.slug`)
    assert.equal(ctxFresh.data.meta, undefined, `[R1-1] ${kind}: startFresh 必须清空 data.meta`)
    assert.deepEqual(Array.from(ctxFresh.data.images), [], `[R1-1] ${kind}: startFresh 必须清空 data.images`)
    assert.equal(
      ctxFresh.data.contentFormat,
      'markdown',
      `[R1-1] ${kind}: startFresh 必须恢复首选新建格式而非残留 lexical`,
    )
    if ('created' in ctxFresh.data) {
      assert.equal(ctxFresh.data.created, undefined, `[R1-1] ${kind}: startFresh 必须清空历史 created`)
    }
    if (kind === 'note') {
      assert.equal(ctxFresh.data.passwordEnabled, false, '[R1-1] note: startFresh 必须关闭 passwordEnabled')
      assert.equal(ctxFresh.data.password, null, '[R1-1] note: startFresh 必须清空明文 password')
      assert.equal(ctxFresh.data.nid, undefined, '[R1-1] note: startFresh 必须清空 data.nid')
      let foundOldNid = false
      walkNodes(ctxFresh.renderView(), (n) => {
        if (n?.props && JSON.stringify(n.props).includes('/notes/88')) {
          foundOldNid = true
        }
      })
      assert.equal(foundOldNid, false, '[R1-1] note: startFresh 后副标题/链接不得残留旧 nid 88')
    }

    // 静置超过多个自动保存周期（interval=25ms，等待 90ms），绝不可把旧内容克隆进新草稿
    await new Promise((r) => setTimeout(r, 90))
    assert.equal(
      ctxFresh.draftCalls.length,
      0,
      `[R1-1] ${kind}: startFresh 零输入静置超过自动保存间隔后必须发出 0 次草稿保存请求`,
    )
    assert.equal(
      ctxFresh.ret.serverDraft.hasUnsavedChanges.value,
      false,
      `[R1-1] ${kind}: startFresh 后空白表单应保持无未保存修改`,
    )
    ctxFresh.dispose()
  }
  ctx.dispose()
}

// B2: 普通 PUT 保存必须传 expectedVersion，收到 409/12009 时停止盲重试并保留未保存修改
{
  const updatePayloads = []
  let nextUpdateShouldConflict = false
  const listeners = new Map()
  const fakeDraftsApi = {
    getById: async () => ({
      id: 'draft-cas-1',
      refType: 'posts',
      title: 'T1',
      text: 'Body v7',
      contentFormat: 'markdown',
      version: 7,
      updated: new Date().toISOString(),
      typeSpecificData: {},
    }),
    getByRef: async () => null,
    getNewDrafts: async () => [],
    create: async () => ({ id: 'draft-cas-1', version: 1, updated: new Date().toISOString() }),
    update: async (id, payload) => {
      updatePayloads.push({ id, payload })
      if (nextUpdateShouldConflict) {
        const err = new Error('草稿版本已更新，请重新加载后再保存')
        err.statusCode = 409
        err.code = 12009
        throw err
      }
      return {
        id,
        version: (payload.expectedVersion ?? 0) + 1,
        updated: new Date().toISOString(),
      }
    },
  }

  const { useServerDraft } = loadAdmin(
    'hooks/use-server-draft.ts',
    {
      vue: { ...vue, onUnmounted: () => {} },
      '~/api': { draftsApi: fakeDraftsApi },
      '~/shared/types/base': { isRichFormat },
      '~/utils/rich-content': richContent,
    },
    {
      window: {
        addEventListener: (ev, fn) => listeners.set(ev, fn),
        removeEventListener: () => {},
      },
    },
  )

  const form = vue.reactive({
    title: 'T1',
    text: 'Body v7',
    contentFormat: 'markdown',
    content: '',
    images: [],
    meta: null,
    typeSpecificData: {},
  })
  const draft = useServerDraft('posts', {
    interval: 10000,
    retryDelaysMs: [10, 20],
    getData: () => ({ ...form }),
  })

  await draft.loadDraftById('draft-cas-1')
  assert.equal(draft.lastSavedVersion.value, 7)

  // 第一次普通保存必须携带 expectedVersion: 7，成功后推进到 8
  form.text = 'Body v8'
  await draft.saveDraft()
  assert.equal(updatePayloads.length, 1)
  assert.equal(updatePayloads[0].payload.expectedVersion, 7, '[B2] 普通 PUT 保存必须携带 expectedVersion')
  assert.equal(draft.lastSavedVersion.value, 8)

  // 第二次保存遇 409：必须停自动保存、设 versionConflict=true、保留 hasUnsavedChanges=true，且不再重试
  nextUpdateShouldConflict = true
  form.text = 'Body v9 local unsaved'
  await draft.saveDraft()
  assert.equal(updatePayloads.length, 2)
  assert.equal(updatePayloads[1].payload.expectedVersion, 8)
  assert.equal(draft.versionConflict.value, true, '[B2] 409 冲突必须标记 versionConflict=true')
  assert.equal(draft.hasUnsavedChanges.value, true, '[B2] 409 冲突必须保留本地未保存修改')
  assert.ok(draft.saveError.value?.includes('版本冲突'))

  // 即使继续修改或触发 online 事件，普通自动保存也不得盲重试覆盖
  form.text = 'Body v9 edited more'
  await draft.saveDraft()
  listeners.get('online')?.()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(updatePayloads.length, 2, '[B2] 409 冲突后不得静默自动重试覆写远端')
  draft.stopAutoSave()
}

// B2: DraftRecoveryModal 恢复历史版本必须传 props.draft.version 作为 expectedVersion
{
  const restoreCalls = []
  const toasts = []
  const modalMod = loadAdmin('components/draft/draft-recovery-modal.tsx', {
    vue: { ...vue, onBeforeUnmount: () => {} },
    '@tanstack/vue-query': {
      useQuery: () => ({
        data: vue.ref([{ version: 1, title: 'v1', savedAt: '2026-12-01T00:00:00Z' }]),
        isLoading: vue.ref(false),
      }),
    },
    'vue-sonner': {
      toast: { error: (m) => toasts.push(m) },
    },
    'lucide-vue-next': new Proxy({}, { get: () => stubComp('Icon') }),
    'naive-ui': new Proxy({}, { get: () => stubComp('Naive') }),
    '~/components/layout': { SplitPanel: stubComp('SplitPanel') },
    './diff-preview': { DiffPreview: stubComp('DiffPreview') },
    './version-list-item': { VersionListItem: stubComp('VersionListItem') },
    '~/utils/plate-text': plateText,
    '~/api/drafts': {
      draftsApi: {
        getHistoryVersion: async () => ({
          version: 1,
          title: 'v1',
          text: 'v1 body',
          contentFormat: 'markdown',
          hasMeta: false,
          hasImages: false,
        }),
        restoreVersion: async (id, version, expectedVersion) => {
          restoreCalls.push({ id, version, expectedVersion })
          const err = new Error('conflict')
          err.statusCode = 409
          throw err
        },
      },
    },
  })

  let recovered = false
  const render = modalMod.DraftRecoveryModal.setup(
    {
      show: true,
      onClose: () => {},
      draft: {
        id: 'd-modal-1',
        version: 5,
        title: 'v5',
        text: 'v5 body',
        contentFormat: 'markdown',
        updated: '2026-12-02T00:00:00Z',
      },
      publishedContent: {
        title: 'pub',
        text: 'pub body',
        contentFormat: 'markdown',
        updated: '2026-12-01T00:00:00Z',
      },
      onRecover: () => {
        recovered = true
      },
    },
    { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
  )
  // 选中历史版本 v1 后点击恢复按钮
  let v1ItemClick = null
  walkNodes(render(), (n) => {
    if (n.type?.name === 'VersionListItem' && n.props?.version === 1) {
      v1ItemClick = n.props.onClick
    }
  })
  assert.ok(v1ItemClick, '[B2] 必须能选中历史版本 v1')
  await v1ItemClick()
  let recoverBtnClick = null
  walkNodes(render(), (n) => {
    if (n.props?.type === 'primary' && typeof n.props?.onClick === 'function') {
      recoverBtnClick = n.props.onClick
    }
  })
  assert.ok(recoverBtnClick, '[B2] 必须找到恢复按钮')
  await recoverBtnClick()
  assert.deepEqual(restoreCalls, [{ id: 'd-modal-1', version: 1, expectedVersion: 5 }])
  assert.equal(recovered, false, '[B2] 恢复遇 409 冲突不得回调覆盖编辑器')
  assert.equal(
    toasts.some((m) => m.includes('已有更新版本')),
    true,
    '[B2] 恢复遇 409 必须弹出中文冲突提示',
  )
}

// ============================================================================
// B3: Web getMatchedNotes 话题与搜索双向状态切换（冷/热全站缓存索引）
// ============================================================================
{
  const source = readFileSync(new URL('../apps/web/lib/blog-data.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const contentUrls = runTs('apps/web/lib/content-urls.ts')
  const themeConfig = runTs('apps/web/lib/theme-config.ts', { './i18n/msg': loadI18n().msg })
  const noteExtras = runTs('apps/web/lib/note-extras.ts', {
    './safe-url': { safeUrl: (v) => (v && /^https?:\/\//i.test(v) ? v : undefined) },
  })
  const i18nConfig = runTs('apps/web/lib/i18n/config.ts')

  let aiSummaryCalls = 0
  let cachedIndexNotes = []
  let liveTopicNotes = []
  let liveSearchNotes = []

  const api = {
    ai: {
      getSummary: async () => {
        aiSummaryCalls += 1
        return { summary: 'LEAKED AI SUMMARY' }
      },
      getAvailableLanguages: async () => [],
      getTranslation: async () => null,
    },
    note: {
      getList: async () => ({
        data: cachedIndexNotes,
        pagination: { total: cachedIndexNotes.length, totalPage: 1 },
      }),
      getNoteByTopicId: async () => ({
        data: liveTopicNotes,
        pagination: {
          total: liveTopicNotes.length,
          size: 10,
          currentPage: 1,
          totalPage: 1,
          hasPrevPage: false,
          hasNextPage: false,
        },
      }),
    },
    search: {
      search: async () => ({
        data: liveSearchNotes,
        pagination: {
          total: liveSearchNotes.length,
          size: 10,
          currentPage: 1,
          totalPage: 1,
          hasPrevPage: false,
          hasNextPage: false,
        },
      }),
    },
    aggregate: {
      getAggregateData: async () => ({ categories: [], pageMeta: [] }),
    },
  }

  const mod = { exports: {} }
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (id) =>
      id === 'server-only'
        ? {}
        : id === './content-urls'
          ? contentUrls
          : id === './excerpt'
            ? { excerpt: (v) => v ?? '', readingMinutes: () => 2 }
            : id === './social'
              ? { socialLinks: () => [], socialCards: () => [] }
              : id === './theme-config'
                ? themeConfig
                : id === './note-extras'
                  ? noteExtras
                  : id === './thinking'
                    ? { parseQuote: () => null }
                    : id === './i18n/config'
                      ? i18nConfig
                      : id === './i18n/data'
                        ? { getI18nBundle: async () => ({ messages: {}, site: {}, projects: {} }) }
                        : id === './safe-url'
                          ? { safeUrl: (v) => (v && /^https?:\/\//i.test(v) ? v : undefined) }
                          : id === './api'
                            ? { getApiClient: () => api, getLiveApiClient: async () => api }
                            : id === 'react'
                              ? { cache: (fn) => fn }
                              : id === 'next/headers'
                                ? { cookies: async () => ({ get: () => undefined }) }
                                : id === 'next/cache'
                                  ? { cacheLife: () => {}, cacheTag: () => {} }
                                  : webRequire(id),
  })
  const blogData = mod.exports

  // 1) 热缓存（旧全站索引含公开 slug + 正文 + 阅读统计）+ Core 现取已上锁（locked: true）
  aiSummaryCalls = 0
  cachedIndexNotes = [
    {
      id: 'n-lock-1',
      nid: 42,
      slug: 'previous-public-slug',
      title: 'Previously Public Note',
      text: 'previously public secret body',
      created: '2026-12-20T08:00:00.000Z',
      count: { read: 128, like: 9 },
      locked: false,
    },
  ]
  liveTopicNotes = [
    {
      id: 'n-lock-1',
      nid: 42,
      title: 'Previously Public Note',
      created: '2026-12-20T08:00:00.000Z',
      locked: true,
    },
  ]
  const topicLockedRes = await blogData.getMatchedNotes({ topicId: 'topic-1' }, 1, 'zh')
  assert.equal(topicLockedRes.data.length, 1)
  const lockedCard = topicLockedRes.data[0]
  assert.equal(lockedCard.locked, true, '[B3] 现取 locked:true 绝不可被旧缓存索引覆写成 false')
  assert.equal(lockedCard.slug, undefined, '[B3] 锁卡绝不可带出旧缓存 slug')
  assert.equal(lockedCard.excerpt, null, '[B3] 锁卡绝不可带出旧缓存摘要')
  assert.equal(lockedCard.stats, null, '[B3] 锁卡绝不可带出旧缓存阅读/点赞统计')
  assert.equal(aiSummaryCalls, 0, '[B3] 锁卡绝不可触发 AI 摘要请求')
  assert.equal(
    `/${contentUrls.notePathSegments(lockedCard).join('/')}`,
    '/notes/42',
    '[B3] 锁卡路径只能指向 /notes/{nid}',
  )

  // 2) 冷缓存（索引为空）+ 现取上锁同样安全
  aiSummaryCalls = 0
  cachedIndexNotes = []
  const topicColdLockedRes = await blogData.getMatchedNotes({ topicId: 'topic-1' }, 1, 'zh')
  assert.equal(topicColdLockedRes.data[0].locked, true)
  assert.equal(topicColdLockedRes.data[0].slug, undefined)
  assert.equal(topicColdLockedRes.data[0].excerpt, null)
  assert.equal(topicColdLockedRes.data[0].stats, null)
  assert.equal(aiSummaryCalls, 0)

  // 3) 反向状态切换（上锁 -> 公开）：旧索引残存 locked: true，现取已公开 -> 不被反向误锁
  cachedIndexNotes = [
    {
      id: 'n-unlock-2',
      nid: 43,
      title: 'Now Public Note',
      created: '2026-12-21T08:00:00.000Z',
      locked: true,
    },
  ]
  liveTopicNotes = [
    {
      id: 'n-unlock-2',
      nid: 43,
      slug: 'now-public-slug',
      title: 'Now Public Note',
      text: 'public text after unlock',
      created: '2026-12-21T08:00:00.000Z',
      count: { read: 5, like: 2 },
      locked: false,
    },
  ]
  const topicUnlockedRes = await blogData.getMatchedNotes({ topicId: 'topic-1' }, 1, 'zh')
  const unlockedCard = topicUnlockedRes.data[0]
  assert.equal(unlockedCard.locked, false, '[B3] 刚解锁公开的手记绝不可被旧缓存锁定态反向误锁')
  assert.equal(unlockedCard.slug, 'now-public-slug')
  assert.ok(unlockedCard.excerpt, '[B3] 解锁后的公开手记应正常返回摘要')
  assert.deepEqual(JSON.parse(JSON.stringify(unlockedCard.stats)), { minutes: 2, reads: 5, likes: 2 })
  assert.equal(
    `/${contentUrls.notePathSegments(unlockedCard).join('/')}`,
    '/notes/2026/12/21/now-public-slug',
  )

  // 4) 搜索分支对称防线：旧缓存含公开项、现取搜索结果带 locked: true 时同样不得泄漏
  aiSummaryCalls = 0
  cachedIndexNotes = [
    {
      id: 'n-lock-1',
      nid: 42,
      slug: 'previous-public-slug',
      title: 'Previously Public Note',
      text: 'previously public secret body',
      created: '2026-12-20T08:00:00.000Z',
      count: { read: 128, like: 9 },
      locked: false,
    },
  ]
  liveSearchNotes = [
    {
      id: 'n-lock-1',
      nid: 42,
      title: 'Previously Public Note',
      created: '2026-12-20T08:00:00.000Z',
      locked: true,
    },
  ]
  const searchLockedRes = await blogData.getMatchedNotes({ keyword: 'Previously' }, 1, 'zh')
  assert.equal(searchLockedRes.data[0].locked, true)
  assert.equal(searchLockedRes.data[0].slug, undefined)
  assert.equal(searchLockedRes.data[0].excerpt, null)
  assert.equal(searchLockedRes.data[0].stats, null)
  assert.equal(aiSummaryCalls, 0)
}

// ============================================================================
// F2: scripts/write-draft.mjs 预读 2xx 响应缺少合法正整数 version 时中止普通写入
// ============================================================================
{
  const scriptPath = resolve(import.meta.dirname, 'write-draft.mjs')
  const tempDir = mkdtempSync(join(tmpdir(), 'yozora-advisor-d-f2-'))
  const stateDir = join(tempDir, 'state')
  mkdirSync(stateDir, { recursive: true })
  const configPath = join(tempDir, 'publish.json')
  const mdMissingVer = join(tempDir, 'missing-ver.md')
  const mdZeroVer = join(tempDir, 'zero-ver.md')
  const createdFiles = [configPath, mdMissingVer, mdZeroVer]

  let getResponseBody = {}
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(getResponseBody))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()

  writeFileSync(
    configPath,
    JSON.stringify({
      local: { api: `http://127.0.0.1:${port}`, admin: 'http://127.0.0.1:9528', token: 'tok' },
    }),
  )
  writeFileSync(
    mdMissingVer,
    `---\ntype: note\ntitle: 缺版本测试\ndrafts:\n  local: draft-no-ver\n---\n正文\n`,
  )
  writeFileSync(
    mdZeroVer,
    `---\ntype: note\ntitle: 零版本测试\ndrafts:\n  local: draft-zero-ver\n---\n正文\n`,
  )

  const runCli = async (mdFile) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, mdFile], {
        env: {
          ...process.env,
          YOZORA_DRAFT_CONFIG_PATH: configPath,
          YOZORA_DRAFT_STATE_DIR: stateDir,
        },
      })
      return { code: 0, stdout, stderr }
    } catch (err) {
      return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
    }
  }

  try {
    // 1) 200 缺 version 字段
    getResponseBody = { id: 'draft-no-ver', title: 'broken proxy response' }
    const res1 = await runCli(mdMissingVer)
    assert.notEqual(res1.code, 0, '[F2] 预读 2xx 缺 version 时必须非零退出中止')
    assert.equal(
      requests.some((r) => r.startsWith('PUT ') || r.startsWith('POST ')),
      false,
      `[F2] 预读缺 version 绝不得发 PUT/POST，实际：${requests.join(', ')}`,
    )

    // 2) 200 version=0 非正整数
    requests.length = 0
    getResponseBody = { id: 'draft-zero-ver', version: 0 }
    const res2 = await runCli(mdZeroVer)
    assert.notEqual(res2.code, 0, '[F2] 预读 version=0 时必须非零退出中止')
    assert.equal(
      requests.some((r) => r.startsWith('PUT ') || r.startsWith('POST ')),
      false,
      `[F2] 预读 version=0 绝不得发 PUT/POST，实际：${requests.join(', ')}`,
    )
  } finally {
    server.close()
    for (const f of createdFiles) {
      try {
        unlinkSync(f)
      } catch {}
    }
    try {
      rmdirSync(stateDir)
    } catch {}
    try {
      rmdirSync(tempDir)
    } catch {}
  }
}

console.log('verify-advisor-d-fixes: OK (B1 x6, B2 ref503+CAS+restore, B3 cold/hot+bidirectional, F2 missing-version)')
