// Batch 1C Admin 离线回归测试（13、14、17、18、19、20、22、23、24）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const admin = new URL('../apps/admin/', import.meta.url)
const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const adminRequire = createRequire(new URL('package.json', admin))
const ts = require('typescript')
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

// --- [13] 打开草稿失败或类型不匹配后，绝不把旧 draftId 绑定为写目标，也绝不自动覆盖原草稿 ---
{
  const updateCalls = []
  const createCalls = []
  const fakeDraftsApi = {
    getById: async (id) => {
      if (id === 'draft-network-fail') throw new Error('network down')
      if (id === 'draft-wrong-type') {
        return {
          id: 'draft-wrong-type',
          refType: 'notes',
          title: 'Note Draft',
          text: 'hello',
          version: 1,
          updated: '2026-12-30T00:00:00Z',
        }
      }
      return null
    },
    getByRef: async () => null,
    getNewDrafts: async () => [],
    update: async (id, payload) => {
      updateCalls.push([id, payload])
      return { id, version: 2, updated: new Date().toISOString() }
    },
    create: async (payload) => {
      createCalls.push(payload)
      return { id: 'draft-brand-new', version: 1, updated: new Date().toISOString() }
    },
  }
  const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
    vue: { ...vue, onUnmounted: () => {} },
    '~/api': { draftsApi: fakeDraftsApi },
    '~/shared/types/base': { isRichFormat },
    '~/utils/rich-content': richContent,
  })
  const state = { title: 'New user input', text: 'Fresh typing', contentFormat: 'markdown', content: '' }
  const routerEvents = []
  const { useWriteDraft } = loadAdmin('hooks/use-write-draft.ts', {
    vue,
    'vue-router': {
      useRoute: () => ({ query: { draftId: 'draft-network-fail' } }),
      useRouter: () => ({ replace: (to) => routerEvents.push(to) }),
    },
    './use-server-draft': { useServerDraft },
    '~/utils/plate-text': plateText,
  })

  const hook = useWriteDraft(state, {
    refType: 'posts',
    getData: () => ({ ...state, typeSpecificData: {} }),
    applyDraft: () => {},
    loadPublished: async () => {},
  })
  await hook.initialize()
  assert.equal(hook.serverDraft.draftId.value, undefined, '[13] 加载草稿失败时绝不能预绑旧 draftId')
  assert.equal(hook.draftLoadState?.failed?.value, true, '[13] 加载失败应停留在可重试失败态')

  // 即使用户此时继续输入并手动保存，在显式选择新建之前也绝不能覆盖 draft-network-fail
  await hook.serverDraft.saveImmediately()
  assert.equal(updateCalls.length, 0, '[13] 绝不能向加载失败的旧 draftId 发起 PUT 覆盖')

  // 类型不匹配同样拒绝绑定
  const wrongTypeRes = await hook.serverDraft.loadDraftById('draft-wrong-type')
  assert.equal(wrongTypeRes, null, '[13] refType 不匹配必须拒绝加载')
  assert.equal(hook.serverDraft.draftId.value, undefined, '[13] refType 不匹配不得绑定 draftId')

  // 用户显式选择新建后，清除旧目标并创建新草稿（POST /drafts）
  hook.draftLoadState.startFresh()
  assert.equal(hook.draftLoadState.failed.value, false)
  await hook.serverDraft.saveImmediately()
  assert.equal(updateCalls.length, 0)
  assert.equal(createCalls.length, 1, '[13] 显式新建后应 POST 新草稿而非覆盖旧草稿')
  hook.serverDraft.stopAutoSave()
}

// --- [14] 发布期间继续编辑：syncMemory(submitSnapshot) 保留未保存脏态 ---
{
  let text = 'Version A'
  const fakeDraftsApi = {
    update: async (id) => ({ id, version: 2, updated: new Date().toISOString() }),
    create: async () => ({ id: 'd1', version: 1, updated: new Date().toISOString() }),
  }
  const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
    vue: { ...vue, onUnmounted: () => {} },
    '~/api': { draftsApi: fakeDraftsApi },
    '~/shared/types/base': { isRichFormat },
    '~/utils/rich-content': richContent,
  })
  const sd = useServerDraft('posts', {
    getData: () => ({ title: 'T', text, contentFormat: 'markdown', content: '', typeSpecificData: {} }),
  })
  const submitSnapshot = sd.getCurrentSnapshot()
  // 发布请求进行期间，用户继续编辑成 B
  text = 'Version A + new paragraph B'
  // 响应回来后只确认发出的 submitSnapshot
  sd.syncMemory(submitSnapshot)
  assert.equal(sd.checkIsSynced(), false, '[14] 发布期间有新编辑时，响应回来不得把最新内容误标为已保存')
  assert.equal(sd.hasUnsavedChanges.value, true)
  // 若发布期间未编辑，确认后应为已同步
  text = 'Version A'
  assert.equal(sd.checkIsSynced(), true)
}

// --- [17][18][19][22] 统一草稿字段序列化与恢复（Post / Note / Page） ---
{
  const writeGuards = loadAdmin('utils/write-guards.ts')
  const fields = loadAdmin('utils/write-draft-fields.ts', {
    './write-guards': writeGuards,
  })

  // [18] publicAt 字符串 -> Date 归一，非法值兜底提示，序列化不抛 TypeError
  const iso = '2026-12-31T12:00:00.000Z'
  const normOk = writeGuards.normalizePublicAt(iso)
  assert.equal(normOk.invalid, false)
  assert.ok(normOk.value instanceof Date)
  assert.equal(normOk.value.toISOString(), iso)
  assert.equal(writeGuards.normalizePublicAt('not-a-date').invalid, true)
  assert.equal(writeGuards.serializeDateField(iso), iso)

  // [19] 置顶文章静置多次取快照，pin 时间戳保持稳定（不会每次 new Date()）
  const postData = {
    title: 'Pinned Post',
    text: 'Body',
    slug: 'pinned',
    categoryId: 'cat-1',
    copyright: true,
    tags: ['a'],
    summary: 'sum',
    pin: '2026-12-01T00:00:00.000Z',
    pinOrder: 2,
    relatedId: ['p2'],
    isPublished: true,
    allowComment: false,
    created: '2026-11-11T00:00:00.000Z',
    images: [{ src: 'https://img.example/1.png' }],
    meta: { cover: 'https://img.example/cover.png' },
    contentFormat: 'markdown',
    content: '',
  }
  const snap1 = JSON.stringify(fields.buildPostDraftData(postData))
  await new Promise((r) => setTimeout(r, 15))
  const snap2 = JSON.stringify(fields.buildPostDraftData(postData))
  assert.equal(snap1, snap2, '[19] 置顶文章静置多次生成草稿快照必须完全一致')

  // [22] Post allowComment / created / 显式清空 summary & pin 往返
  const clearedPost = {
    ...postData,
    summary: '',
    pin: null,
    allowComment: false,
    created: undefined,
  }
  const clearedPostDraft = {
    ...fields.buildPostDraftData(clearedPost),
    id: 'dp1',
    version: 2,
  }
  const postTarget = { ...postData }
  fields.applyPostDraft(clearedPostDraft, postTarget, true)
  assert.equal(postTarget.summary, '', '[22] 显式清空 summary 必须保留为空串而非回退旧值')
  assert.equal(postTarget.pin, null, '[22] 显式取消置顶必须保留为 null')
  assert.equal(postTarget.allowComment, false, '[22] allowComment: false 必须往返保留')
  assert.equal(postTarget.created, undefined, '[22] 显式清空 created 必须保留为 undefined')

  // [17] 老历史快照（JSON 字符串 typeSpecificData、无 meta/images）恢复时：还原 isPublished，保留现有 meta/images
  const noteTarget = {
    title: 'Current',
    text: 'Current body',
    slug: 'cur',
    mood: '平静',
    weather: '晴',
    passwordEnabled: false,
    password: null,
    publicAt: new Date('2026-12-31T00:00:00.000Z'),
    bookmark: false,
    location: '北京',
    coordinates: null,
    topicId: 'topic-1',
    isPublished: true,
    allowComment: true,
    created: '2026-12-01T00:00:00.000Z',
    images: [{ src: 'https://img.example/existing.png' }],
    meta: { cover: 'https://img.example/existing-cover.png', banner: 'keep me' },
    contentFormat: 'markdown',
    content: '',
  }
  const legacyNoteHistory = {
    id: 'dn1',
    version: 1,
    title: 'Old Note',
    text: 'Old body',
    contentFormat: 'markdown',
    typeSpecificData: JSON.stringify({ isPublished: false, mood: '开心' }),
    hasMeta: false,
    hasImages: false,
  }
  const legacyResult = fields.applyNoteDraft(legacyNoteHistory, noteTarget, true)
  assert.equal(noteTarget.isPublished, false, '[17] 字符串形态历史快照的 isPublished 必须正确还原')
  assert.deepEqual(noteTarget.meta, { cover: 'https://img.example/existing-cover.png', banner: 'keep me' }, '[17] 老历史快照缺 meta 时不得清空现有封面/横幅')
  assert.deepEqual(noteTarget.images, [{ src: 'https://img.example/existing.png' }], '[17] 老历史快照缺 images 时不得清空现有图片')
  assert.equal(legacyResult.missingLegacyFields, true)

  // [22] Note 显式清空 topicId、publicAt、allowComment: false、created
  const clearedNoteDraft = {
    ...fields.buildNoteDraftData({
      ...noteTarget,
      topicId: null,
      publicAt: null,
      allowComment: false,
      created: '2026-10-10T00:00:00.000Z',
    }),
    id: 'dn2',
    version: 3,
  }
  fields.applyNoteDraft(clearedNoteDraft, noteTarget, true)
  assert.equal(noteTarget.topicId, null, '[22] 手记显式清空 topicId 必须生效')
  assert.equal(noteTarget.publicAt, null, '[22] 手记显式清空 publicAt 必须生效')
  assert.equal(noteTarget.allowComment, false, '[22] 手记 allowComment 必须往返保留')
  assert.equal(noteTarget.created, '2026-10-10T00:00:00.000Z', '[22] 手记 created 必须往返保留')

  // [22] Page allowComment 与显式清空 subtitle
  const pageTarget = {
    title: 'About',
    text: 'Body',
    slug: 'about',
    subtitle: 'Old subtitle',
    order: 2,
    allowComment: true,
    images: [],
    meta: undefined,
    contentFormat: 'markdown',
    content: '',
  }
  const clearedPageDraft = {
    ...fields.buildPageDraftData({ ...pageTarget, subtitle: '', allowComment: false }),
    id: 'dpg1',
    version: 2,
  }
  fields.applyPageDraft(clearedPageDraft, pageTarget, true)
  assert.equal(pageTarget.subtitle, '', '[22] 独立页显式清空 subtitle 必须生效')
  assert.equal(pageTarget.allowComment, false, '[22] 独立页 allowComment 必须往返保留')
  // [17][21][22] 清空封面/meta 时 build*DraftData 显式输出 meta: null，且部分恢复清空目标旧 meta
  {
    const postBuilt = fields.buildPostDraftData({ ...postData, meta: undefined })
    const noteBuilt = fields.buildNoteDraftData({ ...noteTarget, meta: undefined })
    const pageBuilt = fields.buildPageDraftData({ ...pageTarget, meta: undefined })
    assert.equal(postBuilt.meta, null, '[21][22] buildPostDraftData 清空 meta 必须显式为 null')
    assert.equal(noteBuilt.meta, null, '[21][22] buildNoteDraftData 清空 meta 必须显式为 null')
    assert.equal(pageBuilt.meta, null, '[21][22] buildPageDraftData 清空 meta 必须显式为 null')
    assert.equal(JSON.parse(JSON.stringify(noteBuilt)).meta, null, '[21][22] JSON 序列化后仍保留 meta: null')

    const noteWithCover = {
      ...noteTarget,
      meta: { cover: 'https://img.example/old-cover.jpg' },
    }
    fields.applyNoteDraft({ ...noteBuilt, id: 'dn-clear-meta', version: 4 }, noteWithCover, true)
    assert.equal(noteWithCover.meta, undefined, '[17][22] 部分恢复 meta: null 草稿必须清空目标原有封面/meta')

    // useServerDraft 行为验证：带封面载入后清空 meta，自动保存确实发 meta: null
    const sentMetaPayloads = []
    let liveMeta = { cover: 'https://img.example/old-cover.jpg' }
    const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
      vue: { ...vue, onUnmounted: () => {} },
      '~/api': {
        draftsApi: {
          getById: async (id) => ({
            id,
            refType: 'notes',
            title: 'T',
            text: 'B',
            contentFormat: 'markdown',
            content: '',
            images: [],
            meta: { cover: 'https://img.example/old-cover.jpg' },
            typeSpecificData: {},
            version: 1,
            updated: '2026-12-30T00:00:00Z',
          }),
          update: async (id, payload) => {
            sentMetaPayloads.push(payload)
            return { id, version: 2, updated: new Date().toISOString() }
          },
        },
      },
      '~/shared/types/base': { isRichFormat },
      '~/utils/rich-content': richContent,
    })
    const sdMeta = useServerDraft('notes', {
      getData: () => ({
        title: 'T',
        text: 'B',
        contentFormat: 'markdown',
        content: '',
        images: [],
        meta: liveMeta ?? null,
        typeSpecificData: {},
      }),
    })
    await sdMeta.loadDraftById('draft-meta-1')
    assert.equal(sdMeta.checkIsSynced(), true)
    liveMeta = undefined
    assert.equal(sdMeta.checkIsSynced(), false, '[21] 清空 meta 后必须检测为未保存')
    await sdMeta.saveImmediately()
    assert.equal(sentMetaPayloads.length, 1)
    assert.equal(sentMetaPayloads[0].meta, null, '[21] 清空 meta 后 PUT 必须显式传递 meta: null')
  }
}

// --- [13] DraftListModal 选择草稿慢加载阻塞关闭 + 加载失败进错误恢复态，可重试或新建解除阻断 ---
{
  let failOnce = true
  let resolveSlowGet = null
  const createPayloads = []
  const fakeDraftsApi = {
    getNewDrafts: async () => [
      {
        id: 'list-draft-1',
        refType: 'posts',
        title: '未完成草稿',
        text: '草稿正文',
        contentFormat: 'markdown',
        version: 2,
        updated: '2026-12-30T00:00:00Z',
      },
    ],
    getById: async (id) => {
      await new Promise((r) => {
        resolveSlowGet = r
      })
      if (failOnce) {
        failOnce = false
        throw new Error('502 Bad Gateway')
      }
      return {
        id,
        refType: 'posts',
        title: '成功加载的草稿',
        text: '重试成功正文',
        contentFormat: 'markdown',
        version: 2,
        updated: '2026-12-30T00:00:00Z',
      }
    },
    create: async (payload) => {
      createPayloads.push(payload)
      return { id: 'brand-new-after-list-fail', version: 1, updated: new Date().toISOString() }
    },
  }
  const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
    vue: { ...vue, onUnmounted: () => {} },
    '~/api': { draftsApi: fakeDraftsApi },
    '~/shared/types/base': { isRichFormat },
    '~/utils/rich-content': richContent,
  })
  const state = { title: '', text: '', contentFormat: 'markdown', content: '' }
  const routeQuery = {}
  const { useWriteDraft } = loadAdmin('hooks/use-write-draft.ts', {
    vue,
    'vue-router': {
      useRoute: () => ({ query: routeQuery }),
      useRouter: () => ({ replace: (to) => Object.assign(routeQuery, to.query) }),
    },
    './use-server-draft': { useServerDraft },
    '~/utils/plate-text': plateText,
  })
  const hook = useWriteDraft(state, {
    refType: 'posts',
    getData: () => ({ ...state, typeSpecificData: {} }),
    applyDraft: (d, t) => {
      t.title = d.title
      t.text = d.text
    },
    loadPublished: async () => {},
  })

  await hook.initialize()
  assert.equal(hook.listModal.show.value, true)

  const stubComp = (name) =>
    vue.defineComponent({
      name,
      inheritAttrs: false,
      setup(_, { slots, attrs }) {
        return () => vue.h(name, attrs, slots.default?.())
      },
    })
  const { DraftListModal } = loadAdmin('components/draft/draft-list-modal.tsx', {
    vue,
    'lucide-vue-next': { X: stubComp('X') },
    'naive-ui': { NButton: stubComp('NButton'), NCheckbox: stubComp('NCheckbox'), NModal: stubComp('NModal') },
    './file-preview': { FilePreview: stubComp('FilePreview') },
  })
  const renderListModal = DraftListModal.setup(
    {
      show: true,
      drafts: hook.listModal.drafts.value,
      draftLabel: '文章',
      onClose: hook.listModal.onClose,
      onSelect: hook.listModal.onSelect,
      onCreate: hook.listModal.onCreate,
    },
    { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
  )
  const walkNodes = (node, fn) => {
    if (!node) return
    if (Array.isArray(node)) return node.forEach((n) => walkNodes(n, fn))
    if (typeof node === 'object') {
      fn(node)
      if (Array.isArray(node.children)) walkNodes(node.children, fn)
      else if (typeof node.children?.default === 'function') walkNodes(node.children.default(), fn)
    }
  }
  let continueBtn = null
  walkNodes(renderListModal(), (n) => {
    if (n.props?.['data-testid'] === 'draft-list-continue') continueBtn = n
  })
  assert.ok(continueBtn)

  // 点击继续编辑：异步请求尚未返回前，列表弹窗必须保持打开且阻断关闭
  const selectPromise = continueBtn.props.onClick()
  assert.equal(hook.listModal.show.value, true, '[13] 加载选中草稿期间不得提前关闭 DraftListModal')
  hook.listModal.onClose()
  assert.equal(hook.listModal.show.value, true, '[13] 加载选中草稿期间 onClose 必须被阻断')

  // 放行首次请求 -> 触发 502 失败
  resolveSlowGet()
  await selectPromise
  assert.equal(hook.listModal.show.value, false, '[13] 加载结束后关闭列表弹窗')
  assert.equal(hook.draftLoadState.failed.value, true, '[13] 列表选草稿加载失败必须进入 DraftLoadErrorModal 失败恢复态')
  assert.equal(hook.serverDraft.draftId.value, undefined)

  // 重试应真正重拉 list-draft-1 并加载成功
  const retryPromise = hook.draftLoadState.retry()
  resolveSlowGet()
  await retryPromise
  assert.equal(hook.draftLoadState.failed.value, false, '[13] 重试 list-draft-1 成功后应清除失败态')
  assert.equal(state.title, '成功加载的草稿')
  assert.equal(hook.serverDraft.draftId.value, 'list-draft-1')

  // 再次模拟列表选草稿失败后点「新建空白草稿」：必须解除 writeBlockedByLoadFailure 并允许正常 POST 保存
  failOnce = true
  const failAgain = hook.listModal.onSelect('list-draft-1')
  resolveSlowGet()
  await failAgain
  assert.equal(hook.draftLoadState.failed.value, true)
  hook.draftLoadState.startFresh()
  assert.equal(hook.draftLoadState.failed.value, false)
  state.title = '全新空白文章'
  state.text = '全新正文'
  await hook.serverDraft.saveImmediately()
  assert.equal(createPayloads.length, 1, '[13] 列表失败后选新建必须解除写阻断并正常 POST 创建新草稿')
  hook.serverDraft.stopAutoSave()
}
{
  const restoreCalls = []
  const historyList = vue.ref([
    { version: 1, title: 'v1', savedAt: '2026-12-01T00:00:00Z', isFullSnapshot: true },
  ])
  const fakeDraftsApi = {
    getHistory: async () => historyList.value,
    getHistoryVersion: async (id, version) => ({
      id,
      version,
      title: 'v1 title',
      text: 'v1 text',
      contentFormat: 'markdown',
      typeSpecificData: { isPublished: false },
      hasMeta: true,
      hasImages: true,
      meta: { cover: 'https://img.example/v1.png' },
      images: [],
    }),
    restoreVersion: async (id, version) => {
      restoreCalls.push([id, version])
      return {
        id,
        version: 3,
        title: 'v1 title',
        text: 'v1 text',
        contentFormat: 'markdown',
        typeSpecificData: { isPublished: false },
        meta: { cover: 'https://img.example/v1.png' },
        images: [],
        updated: '2026-12-30T01:00:00Z',
      }
    },
  }
  const stubComp = (name) =>
    vue.defineComponent({
      name,
      inheritAttrs: false,
      setup(_, { slots, attrs }) {
        return () => vue.h(name, attrs, slots.default?.())
      },
    })
  const { DraftRecoveryModal } = loadAdmin(
    'components/draft/draft-recovery-modal.tsx',
    {
      vue: { ...vue, onBeforeUnmount: () => {} },
      'lucide-vue-next': { GitCompare: stubComp('GitCompare'), X: stubComp('X') },
      'naive-ui': {
        NButton: stubComp('NButton'),
        NModal: stubComp('NModal'),
        NScrollbar: stubComp('NScrollbar'),
        NSpin: stubComp('NSpin'),
      },
      '@tanstack/vue-query': {
        useQuery: () => ({ data: historyList, isLoading: vue.ref(false) }),
      },
      'vue-sonner': {
        toast: { error: () => {}, warning: () => {}, info: () => {}, success: () => {} },
      },
      '~/api/drafts': { draftsApi: fakeDraftsApi },
      '~/components/layout': { SplitPanel: stubComp('SplitPanel') },
      './diff-preview': { DiffPreview: stubComp('DiffPreview') },
      './version-list-item': { VersionListItem: stubComp('VersionListItem') },
      '~/utils/plate-text': plateText,
    },
    { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, performance: { now: () => 0 } },
  )
  const recovered = []
  const render = DraftRecoveryModal.setup(
    {
      show: true,
      draft: {
        id: 'draft-restore-1',
        version: 2,
        title: 'v2 title',
        text: 'v2 text',
        contentFormat: 'markdown',
        updated: '2026-12-02T00:00:00Z',
      },
      publishedContent: {
        title: 'pub',
        text: 'pub',
        contentFormat: 'markdown',
        updated: '2026-12-01T00:00:00Z',
      },
      onClose: () => {},
      onRecover: (v, d) => recovered.push([v, d]),
    },
    { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
  )
  const walk = (node, fn) => {
    if (!node) return
    if (Array.isArray(node)) return node.forEach((n) => walk(n, fn))
    if (typeof node === 'object') {
      fn(node)
      if (Array.isArray(node.children)) walk(node.children, fn)
      else if (typeof node.children?.default === 'function') walk(node.children.default(), fn)
    }
  }
  const tree1 = render()
  let v1Item = null
  walk(tree1, (n) => {
    if (n.type?.name === 'VersionListItem' && n.props?.version === 1) v1Item = n
  })
  assert.ok(v1Item, '应找到 v1 历史版本')
  await v1Item.props.onClick()
  const tree2 = render()
  let confirmBtn = null
  walk(tree2, (n) => {
    if (n.props?.['data-testid'] === 'draft-recovery-confirm') confirmBtn = n
  })
  await confirmBtn.props.onClick()
  assert.deepEqual(restoreCalls, [['draft-restore-1', 1]], '[23] 恢复旧历史版本必须调用 draftsApi.restoreVersion 真实落盘')
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0][1].version, 3, '[23] 回调必须收到服务端落盘后的新草稿版本')
}

// --- [24] 网络错误不永久跳过未修改快照，带上限退避重试 + online 重触发；4xx 业务错误保留去重 ---
{
  const listeners = new Map()
  const fakeWindow = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
  }
  let attempts = 0
  const fakeDraftsApi = {
    create: async () => {
      attempts += 1
      if (attempts <= 2) {
        const err = new Error('网络错误')
        err.name = 'SystemError'
        err.statusCode = 503
        throw err
      }
      return { id: 'd-retry', version: 1, updated: new Date().toISOString() }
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
    { window: fakeWindow },
  )
  const sd = useServerDraft('pages', {
    retryDelaysMs: [10, 20, 40],
    getData: () => ({ title: 'Retry Test', text: 'unchanged body', contentFormat: 'markdown', content: '', typeSpecificData: {} }),
  })
  await sd.saveDraft()
  assert.equal(attempts, 1)
  assert.equal(sd.checkIsSynced(), false)
  // 等待退避重试自动触发并成功（无需修改正文）
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(attempts, 3, '[24] 网络/5xx 错误应在未修改内容时按退避自动重试并最终成功')
  assert.equal(sd.checkIsSynced(), true)
  assert.equal(sd.draftId.value, 'd-retry')

  // 退避耗尽后联网恢复（online）应重新触发保存；4xx 业务校验错误则保持去重
  let onlineAttempts = 0
  const sdOnline = useServerDraft('pages', {
    retryDelaysMs: [5],
    getData: () => ({ title: 'Online Retry', text: 'body', contentFormat: 'markdown', content: '', typeSpecificData: {} }),
  })
  fakeDraftsApi.create = async () => {
    onlineAttempts += 1
    if (onlineAttempts <= 2) {
      const err = new Error('离线')
      err.name = 'SystemError'
      throw err
    }
    return { id: 'd-online', version: 1, updated: new Date().toISOString() }
  }
  await sdOnline.saveDraft()
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(onlineAttempts, 2, '[24] 首次 + 1 次退避耗尽')
  assert.equal(sdOnline.checkIsSynced(), false)
  listeners.get('online')?.()
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(onlineAttempts, 3, '[24] 恢复联网 online 事件必须重新触发保存并成功')
  assert.equal(sdOnline.checkIsSynced(), true)

  let bizAttempts = 0
  fakeDraftsApi.create = async () => {
    bizAttempts += 1
    const err = new Error('标题非法')
    err.name = 'BusinessError'
    err.statusCode = 400
    throw err
  }
  const sdBiz = useServerDraft('pages', {
    retryDelaysMs: [5],
    getData: () => ({ title: 'Bad Input', text: 'body', contentFormat: 'markdown', content: '', typeSpecificData: {} }),
  })
  await sdBiz.saveDraft()
  await sdBiz.saveDraft()
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(bizAttempts, 1, '[24] 4xx 业务校验错误应对未修改快照保留去重，不重复刷请求')

  // 独立页必须注册 Cmd/Ctrl+S 快捷键
  const pageWriteSrc = readFileSync(new URL('src/views/manage-pages/write.tsx', admin), 'utf8')
  assert.ok(
    /keydown/.test(pageWriteSrc) && /saveImmediately/.test(pageWriteSrc),
    '[24] manage-pages/write.tsx 必须支持 Cmd/Ctrl+S 立即保存快捷键',
  )
}

// --- [14][20] 三类写作页真实组件行为回归：等待保存、draftVersion 透传、冲突警告、发布中继续编辑、editorKey 首次发布不重挂载 ---
{
  const writeGuards = loadAdmin('utils/write-guards.ts')
  const writeDraftFields = loadAdmin('utils/write-draft-fields.ts', {
    './write-guards': writeGuards,
  })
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

  async function testWriteView(kind) {
    const viewFile =
      kind === 'post'
        ? 'views/manage-posts/write.tsx'
        : kind === 'note'
          ? 'views/manage-notes/write.tsx'
          : 'views/manage-pages/write.tsx'
    const toasts = []
    const routerCalls = []
    const apiCalls = []
    const draftUpdateCalls = []
    let releaseDraftSave = null
    let releasePublish = null
    let nextPublishResponse = null
    let mountedCb = null
    let layoutActionsVNode = null

    const fakeDraftsApi = {
      getById: async () => null,
      getByRef: async () => null,
      getNewDrafts: async () => [],
      create: async (payload) => {
        draftUpdateCalls.push(['create', payload])
        if (releaseDraftSave) {
          await new Promise((r) => {
            releaseDraftSave.resolveWait = r
          })
        }
        return { id: `draft-${kind}-1`, version: 4, updated: new Date().toISOString() }
      },
      update: async (id, payload) => {
        draftUpdateCalls.push(['update', id, payload])
        return { id, version: 5, updated: new Date().toISOString() }
      },
    }

    const { useServerDraft } = loadAdmin('hooks/use-server-draft.ts', {
      vue: { ...vue, onUnmounted: () => {} },
      '~/api': { draftsApi: fakeDraftsApi },
      '~/shared/types/base': { isRichFormat },
      '~/utils/rich-content': richContent,
    })

    const routeQuery = vue.reactive({})
    const applyRouteReplace = (to) => {
      routerCalls.push(['replace', to])
      for (const k of Object.keys(routeQuery)) delete routeQuery[k]
      Object.assign(routeQuery, to.query ?? {})
    }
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

    let capturedWriteDraftReturn = null
    const wrappedUseWriteDraft = (data, opts) => {
      const ret = useWriteDraft(data, opts)
      capturedWriteDraftReturn = { data, ret }
      return ret
    }

    const fakeCrudApi = {
      getById: async (id) => ({
        id,
        nid: 88,
        title: 'Loaded Published',
        text: 'Loaded body',
        slug: 'loaded-slug',
        categoryId: 'cat-1',
        contentFormat: 'markdown',
        content: '',
        created: '2026-12-01T00:00:00Z',
        related: [],
      }),
      create: async (payload) => {
        apiCalls.push(['create', payload])
        if (releasePublish) {
          await new Promise((r) => {
            releasePublish.resolve = r
          })
        }
        return nextPublishResponse
      },
      update: async (id, payload) => {
        apiCalls.push(['update', id, payload])
        if (releasePublish) {
          await new Promise((r) => {
            releasePublish.resolve = r
          })
        }
        return nextPublishResponse
      },
    }

    const fakeWindow = {
      addEventListener: () => {},
      removeEventListener: () => {},
    }

    const mod = loadAdmin(
      viewFile,
      {
        vue: {
          ...vue,
          onBeforeMount: (fn) => fn(),
          onMounted: (fn) => {
            mountedCb = fn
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
        '~/components/button/header-action-button': { HeaderActionButton: stubComp('HeaderActionButton') },
        '~/components/draft/draft-list-modal': { DraftListModal: stubComp('DraftListModal') },
        '~/components/draft/draft-load-error-modal': { DraftLoadErrorModal: stubComp('DraftLoadErrorModal') },
        '~/components/draft/draft-recovery-modal': { DraftRecoveryModal: stubComp('DraftRecoveryModal') },
        '~/components/draft/draft-save-indicator': { DraftSaveIndicator: stubComp('DraftSaveIndicator') },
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
        '~/components/location/get-location-button': { GetLocationButton: stubComp('GetLocationButton') },
        '~/components/location/search-button': { SearchLocationButton: stubComp('SearchLocationButton') },
        '~/components/special-button/parse-content': { ParseContentButton: stubComp('ParseContentButton') },
        '~/components/special-button/preview': { HeaderPreviewButton: stubComp('HeaderPreviewButton') },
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
        '~/utils/url-slug': loadAdmin('utils/url-slug.ts'),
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
      { window: fakeWindow },
    )

    const ViewComp = mod.default
    const renderView = ViewComp.setup({}, { slots: {}, attrs: {}, emit: () => {}, expose: () => {} })
    if (mountedCb) await mountedCb()

    const { data, ret } = capturedWriteDraftReturn
    const getWriteEditorKey = () => {
      let keyVal = Symbol('missing')
      walkNodes(renderView(), (n) => {
        if (n.type?.name === 'WriteEditor') keyVal = n.key
      })
      return keyVal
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

    // 1) [20] + [14 Blocker 4] 首次新建发布：先等待进行中的草稿保存、带 draftId+draftVersion、遇 draftPublishConflict 弹 warning、且 WriteEditor key 保持不变！
    data.title = `Title ${kind}`
    data.text = `Body V1 ${kind}`
    if ('slug' in data) data.slug = `slug-${kind}`
    if ('categoryId' in data) data.categoryId = 'cat-1'

    const initialEditorKey = getWriteEditorKey()
    releaseDraftSave = {}
    const inFlightSave = ret.serverDraft.saveDraft()
    nextPublishResponse = {
      id: `created-${kind}-1`,
      nid: 99,
      title: data.title,
      text: data.text,
      images: [],
      draftPublishConflict: true,
    }
    const publishClick = getPublishClick()
    assert.ok(publishClick, `${kind}: 必须找到发布按钮 onClick`)
    const publishPromise = publishClick()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(apiCalls.length, 0, `[20] ${kind}: 进行中草稿保存未结束前不得提前发出发布请求`)
    releaseDraftSave.resolveWait()
    await inFlightSave
    releaseDraftSave = null
    await publishPromise

    assert.equal(apiCalls.length, 1, `${kind}: 草稿保存完成后应调用 create`)
    assert.equal(apiCalls[0][0], 'create')
    assert.equal(apiCalls[0][1].draftId, `draft-${kind}-1`, `[20] ${kind}: 发布必须携带 draftId`)
    assert.equal(apiCalls[0][1].draftVersion, 4, `[20] ${kind}: 发布必须携带 draftVersion`)
    assert.equal(
      toasts.some(([level]) => level === 'warning'),
      true,
      `[20] ${kind}: draftPublishConflict=true 时必须弹出 warning 提示`,
    )
    if (kind === 'page') {
      assert.equal(
        routerCalls.some(([method]) => method === 'push'),
        false,
        '[20] page: draftPublishConflict=true 时不得直接 router.push 离页吞掉警告',
      )
    }
    assert.equal(data.id, `created-${kind}-1`)
    assert.equal(
      getWriteEditorKey(),
      initialEditorKey,
      `[14 Blocker 4] ${kind}: 新建首次发布回填 data.id 后，WriteEditor 的 key 绝不得变化（防止卸载重挂载）`,
    )

    // 2) [14] 发布期间继续编辑：旧响应回来绝不覆盖新正文、保留未保存脏态、触发补存、独立页不跳离、WriteEditor key 不变
    toasts.length = 0
    routerCalls.length = 0
    const beforeEditUpdateCalls = draftUpdateCalls.length
    releasePublish = {}
    nextPublishResponse = {
      id: `created-${kind}-1`,
      nid: 99,
      title: data.title,
      text: `Body V1 ${kind}`,
      images: [],
    }
    const updatePromise = publishClick()
    await new Promise((r) => setTimeout(r, 10))
    // 发布请求在途中时，用户继续输入新段落
    data.text = `Body V1 ${kind} + typed during publish`
    releasePublish.resolve()
    releasePublish = null
    await updatePromise
    await new Promise((r) => setTimeout(r, 10))

    assert.equal(
      data.text,
      `Body V1 ${kind} + typed during publish`,
      `[14] ${kind}: 发布期间新输入的正文绝不能被旧响应覆盖`,
    )
    assert.equal(
      draftUpdateCalls.length > beforeEditUpdateCalls,
      true,
      `[14] ${kind}: 发布期间有新编辑时应安排补存草稿`,
    )
    assert.equal(
      toasts.some(([level]) => level === 'info'),
      true,
      `[14] ${kind}: 应提示已保留发布期间的新修改`,
    )
    if (kind === 'page') {
      assert.equal(
        routerCalls.some(([method]) => method === 'push'),
        false,
        '[14] page: 发布期间有新修改时绝不得自动跳离页面',
      )
    }
    assert.equal(getWriteEditorKey(), initialEditorKey, `[14] ${kind}: 更新发布后 WriteEditor key 保持不变`)

    // 3) [14 Blocker 4] 显式重置新建或加载另一篇文档时，editorKey 必须正确切换
    ret.draftLoadState.startFresh()
    const keyAfterFresh = getWriteEditorKey()
    assert.notEqual(
      keyAfterFresh,
      initialEditorKey,
      `[14 Blocker 4] ${kind}: 显式新建重置时 editorKey 必须递增以重置编辑器会话`,
    )
    routeQuery.id = `other-${kind}-2`
    await ret.initialize()
    assert.notEqual(
      getWriteEditorKey(),
      keyAfterFresh,
      `[14 Blocker 4] ${kind}: 加载另一篇已有文档时 editorKey 必须递增`,
    )

    ret.serverDraft.stopAutoSave()
  }

  await testWriteView('post')
  await testWriteView('note')
  await testWriteView('page')
}

console.log('PASS batch1-admin-drafts: 13, 14, 17, 18, 19, 20, 22, 23, 24')
