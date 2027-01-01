// 从 scripts/verify-admin-plate.mjs 拆出的草稿恢复跨格式防回归保护验证（保持单文件 <= 1000 行）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

export async function verifyAdminPlateDraftRecovery({
  admin,
  load,
  plateTextExports,
  require,
  ts,
  vue,
  words,
}) {
  const { isLegacyLexicalRecoveryBlocked, shouldPromptDraftRecovery } =
    plateTextExports

  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'plate' },
      { contentFormat: 'lexical' },
    ),
    true,
  )
  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'plate' },
      { contentFormat: 'plate' },
    ),
    false,
  )
  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'plate' },
      { contentFormat: 'markdown' },
    ),
    false,
  )
  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'markdown' },
      { contentFormat: 'lexical' },
    ),
    true,
    '拆除 Haklex 后，Markdown 文章也不得恢复旧版 Lexical 草稿',
  )
  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'lexical' },
      { contentFormat: 'lexical' },
    ),
    true,
    '任何旧版 Lexical 候选一律不可恢复',
  )
  assert.equal(
    isLegacyLexicalRecoveryBlocked(
      { contentFormat: 'markdown' },
      { contentFormat: 'plate' },
    ),
    false,
  )
  assert.equal(
    shouldPromptDraftRecovery(
      { contentFormat: 'plate' },
      { contentFormat: 'lexical' },
    ),
    false,
  )
  assert.equal(
    shouldPromptDraftRecovery(
      { contentFormat: 'plate' },
      { contentFormat: 'plate' },
    ),
    true,
  )
  assert.equal(
    shouldPromptDraftRecovery(
      { contentFormat: 'markdown' },
      { contentFormat: 'markdown' },
    ),
    true,
  )
  assert.equal(
    shouldPromptDraftRecovery(
      { contentFormat: 'markdown' },
      { contentFormat: 'plate' },
    ),
    true,
  )
  assert.equal(
    shouldPromptDraftRecovery(
      { contentFormat: 'markdown' },
      { contentFormat: 'lexical' },
    ),
    false,
    'Markdown 文章遇到旧版 Lexical 关联草稿时跳过恢复弹窗',
  )
  assert.equal(shouldPromptDraftRecovery({ contentFormat: 'plate' }, null), false)

  for (const page of ['manage-posts', 'manage-notes', 'manage-pages']) {
    const source = readFileSync(new URL(`src/views/${page}/write.tsx`, admin), 'utf8')
    assert.ok(
      source.includes('useWriteDraft(') && source.includes('<DraftRecoveryModal'),
      `${page} 必须走共享的 useWriteDraft + DraftRecoveryModal`,
    )
  }

  const createUseWriteDraftHarness = ({
    query = {},
    publishedDoc = {
      title: 'Published',
      text: 'pub',
      contentFormat: 'plate',
      content: words,
    },
    relatedDraft = null,
    draftById = null,
    newDrafts = [],
  }) => {
    const events = []
    const state = {
      title: '',
      text: '',
      contentFormat: 'markdown',
      content: '',
    }
    const fakeRouter = {
      replace: (to) => events.push(['router.replace', to]),
    }
    const fakeServerDraft = {
      draftId: vue.ref(undefined),
      refId: vue.ref(query.id),
      isSaving: vue.ref(false),
      lastSavedTime: vue.ref(null),
      lastSavedVersion: vue.ref(0),
      hasUnsavedChanges: vue.ref(false),
      loadDraftById: async (id) => {
        events.push(['loadDraftById', id])
        return draftById
      },
      loadDraftByRef: async (refType, id) => {
        events.push(['loadDraftByRef', refType, id])
        return relatedDraft
      },
      getNewDrafts: async (refType) => {
        events.push(['getNewDrafts', refType])
        return newDrafts
      },
      syncMemory: () => events.push(['syncMemory']),
      startAutoSave: () => events.push(['startAutoSave']),
    }
    const { useWriteDraft } = load('hooks/use-write-draft.ts', {
      vue,
      'vue-router': {
        useRoute: () => ({ query }),
        useRouter: () => fakeRouter,
      },
      './use-server-draft': {
        useServerDraft: () => fakeServerDraft,
      },
      '~/utils/plate-text': plateTextExports,
    })
    const applied = []
    const hook = useWriteDraft(state, {
      refType: 'post',
      getData: () => ({
        title: state.title,
        text: state.text,
        contentFormat: state.contentFormat,
        content: state.content,
        typeSpecificData: {},
      }),
      applyDraft: (draft, target, isPartial) => {
        applied.push({
          id: draft.id,
          version: draft.version,
          contentFormat: draft.contentFormat,
          isPartial,
        })
        target.title = draft.title
        target.text = draft.text
        target.contentFormat = draft.contentFormat || 'markdown'
        target.content = draft.content || ''
      },
      loadPublished: async () => {
        state.title = publishedDoc.title
        state.text = publishedDoc.text
        state.contentFormat = publishedDoc.contentFormat
        state.content = publishedDoc.content
      },
    })
    return { hook, state, events, applied }
  }

  // 场景 2：已发布 plate + 旧 lexical 关联草稿 → 跳过恢复弹窗，直接同步并开启自动保存
  {
    const staleLexicalDraft = {
      id: 'draft-stale-lex',
      version: 3,
      title: '旧草稿',
      text: 'old lexical',
      contentFormat: 'lexical',
      content: '{"root":{"type":"root","children":[]}}',
      updated: '2026-11-01T00:00:00Z',
    }
    const { hook, state, events, applied } = createUseWriteDraftHarness({
      query: { id: 'post-plate-1' },
      publishedDoc: {
        title: '正式 Suzuri',
        text: '你好',
        contentFormat: 'plate',
        content: words,
      },
      relatedDraft: staleLexicalDraft,
    })
    await hook.initialize()
    assert.equal(
      hook.recoveryModal.show.value,
      false,
      '已发布 plate + 旧 lexical 草稿不得弹出恢复弹窗',
    )
    assert.equal(hook.recoveryModal.draft.value, null)
    assert.equal(applied.length, 0, '不得把旧 lexical 草稿应用到已发布 plate 文档')
    assert.equal(state.contentFormat, 'plate', '编辑器保持 Suzuri (plate)')
    assert.ok(
      events.some((e) => e[0] === 'syncMemory') &&
        events.some((e) => e[0] === 'startAutoSave'),
      '跳过弹窗后必须正常 syncMemory + startAutoSave',
    )
  }

  // 场景 2：已发布 plate + plate 关联草稿 → 正常弹窗；恢复 plate 允许，恢复 history 里的 lexical 被拦截
  {
    const plateDraft = {
      id: 'draft-plate-2',
      version: 4,
      title: '新草稿',
      text: '新内容',
      contentFormat: 'plate',
      content: words,
      updated: '2026-12-01T00:00:00Z',
    }
    const lexicalHistory = {
      id: 'draft-plate-2',
      version: 1,
      title: '更早的旧版',
      text: 'legacy',
      contentFormat: 'lexical',
      content: '{"root":{"type":"root","children":[]}}',
      updated: '2026-10-01T00:00:00Z',
    }
    const { hook, state, applied } = createUseWriteDraftHarness({
      query: { id: 'post-plate-2' },
      publishedDoc: {
        title: '正式 Suzuri',
        text: '旧内容',
        contentFormat: 'plate',
        content: words,
      },
      relatedDraft: plateDraft,
    })
    await hook.initialize()
    assert.equal(
      hook.recoveryModal.show.value,
      true,
      '已发布 plate + plate 草稿应正常弹出恢复弹窗',
    )
    assert.equal(hook.recoveryModal.draft.value?.id, 'draft-plate-2')

    hook.recoveryModal.onRecover(1, lexicalHistory)
    assert.equal(
      applied.length,
      0,
      '从 history 选择旧 lexical 版本必须被 handleRecoveryModalRecover 拦截',
    )
    assert.equal(state.contentFormat, 'plate', '拦截后文档格式保持 plate 不变')

    hook.recoveryModal.onRecover(4, plateDraft)
    assert.equal(applied.length, 1, '恢复 plate 版本应正常应用')
    assert.equal(state.title, '新草稿')
    assert.equal(state.contentFormat, 'plate')
  }

  // 场景 2：已发布 markdown + markdown / plate 关联草稿 → 保持原行为正常弹窗
  for (const draftFormat of ['markdown', 'plate']) {
    const { hook } = createUseWriteDraftHarness({
      query: { id: `post-md-${draftFormat}` },
      publishedDoc: {
        title: 'MD 文章',
        text: '# Hello',
        contentFormat: 'markdown',
        content: '',
      },
      relatedDraft: {
        id: `draft-${draftFormat}`,
        version: 2,
        title: 'MD 草稿',
        text: '# Draft',
        contentFormat: draftFormat,
        content: draftFormat === 'plate' ? words : '',
        updated: '2026-12-01T00:00:00Z',
      },
    })
    await hook.initialize()
    assert.equal(
      hook.recoveryModal.show.value,
      true,
      `已发布 markdown + ${draftFormat} 草稿应保持原行为弹出恢复弹窗`,
    )
  }

  // 场景 1：?draftId= 显式打开旧 lexical 草稿 → 正常保留，不误伤
  {
    const explicitLexical = {
      id: 'draft-explicit-lex',
      version: 2,
      title: '显式打开旧草稿',
      text: 'legacy',
      contentFormat: 'lexical',
      content: '{"root":{"type":"root","children":[]}}',
      updated: '2026-11-01T00:00:00Z',
    }
    const { hook, state, applied } = createUseWriteDraftHarness({
      query: { draftId: 'draft-explicit-lex' },
      draftById: explicitLexical,
    })
    await hook.initialize()
    assert.equal(applied.length, 1, '场景 1 显式 ?draftId= 打开 lexical 草稿不得被误伤')
    assert.equal(state.contentFormat, 'lexical')
    assert.equal(hook.recoveryModal.show.value, false)
  }

  // 场景 3：新建入口未发布草稿列表 → 正常保留，不误伤独立草稿
  {
    const { hook } = createUseWriteDraftHarness({
      query: {},
      newDrafts: [
        {
          id: 'new-lex',
          version: 1,
          title: '独立旧草稿',
          text: 'x',
          contentFormat: 'lexical',
          content: '{}',
          updated: '2026-11-01T00:00:00Z',
        },
        {
          id: 'new-plate',
          version: 1,
          title: '独立新草稿',
          text: 'y',
          contentFormat: 'plate',
          content: words,
          updated: '2026-12-01T00:00:00Z',
        },
      ],
    })
    await hook.initialize()
    assert.equal(hook.listModal.show.value, true, '场景 3 新建草稿列表不得被误伤')
    assert.equal(hook.listModal.drafts.value.length, 2)
  }

  // DraftRecoveryModal 组件行为测试：主草稿是 plate 但 history 中有 lexical 版本时，选中该历史版本必须禁用恢复并阻止 onRecover
  {
    const historyList = vue.ref([
      {
        version: 1,
        title: '旧 Lexical 快照',
        savedAt: '2026-10-01T00:00:00Z',
        isFullSnapshot: true,
      },
    ])
    const historyVersionCalls = []
    const fakeDraftsApi = {
      getHistory: async () => historyList.value,
      getHistoryVersion: async (id, version) => {
        historyVersionCalls.push([id, version])
        if (version === 1) {
          return {
            id,
            version: 1,
            title: '旧 Lexical 快照',
            text: 'legacy text',
            contentFormat: 'lexical',
            content: '{"root":{"type":"root","children":[]}}',
          }
        }
        throw new Error(`unexpected history version ${version}`)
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
    const modalSource = readFileSync(
      new URL('src/components/draft/draft-recovery-modal.tsx', admin),
      'utf8',
    )
    const modalCode = ts.transpileModule(modalSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        jsxFactory: '__h',
        jsxFragmentFactory: '__Frag',
      },
    }).outputText
    const modalMod = { exports: {} }
    const modalMocks = {
      vue: { ...vue, onBeforeUnmount: () => {} },
      'lucide-vue-next': {
        GitCompare: stubComp('GitCompare'),
        X: stubComp('X'),
      },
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
      '~/utils/plate-text': plateTextExports,
    }
    vm.runInNewContext(modalCode, {
      module: modalMod,
      exports: modalMod.exports,
      require: (id) => modalMocks[id] ?? require(id),
      __h: vue.h,
      __Frag: vue.Fragment,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      performance: { now: () => 0 },
      console,
    })
    const { DraftRecoveryModal } = modalMod.exports
    const recovered = []
    let closed = 0
    const currentPlateDraft = {
      id: 'draft-mixed-1',
      version: 2,
      title: '当前 Suzuri 草稿',
      text: '你好',
      contentFormat: 'plate',
      content: words,
      updated: '2026-12-02T00:00:00Z',
    }
    const publishedPlate = {
      title: '已发布 Suzuri',
      text: '旧',
      contentFormat: 'plate',
      content: words,
      updated: '2026-12-01T00:00:00Z',
    }
    const renderModal = DraftRecoveryModal.setup(
      {
        show: true,
        draft: currentPlateDraft,
        publishedContent: publishedPlate,
        onClose: () => {
          closed++
        },
        onRecover: (v, d) => recovered.push([v, d]),
      },
      { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
    )
    const walkVNodes = (node, visitor) => {
      if (!node) return
      if (Array.isArray(node)) {
        for (const item of node) walkVNodes(item, visitor)
        return
      }
      if (typeof node === 'object') {
        visitor(node)
        if (Array.isArray(node.children)) walkVNodes(node.children, visitor)
        else if (
          node.children &&
          typeof node.children === 'object' &&
          typeof node.children.default === 'function'
        ) {
          walkVNodes(node.children.default(), visitor)
        }
      }
    }
    const findConfirmButton = (tree) => {
      let btn = null
      walkVNodes(tree, (n) => {
        if (n.props?.['data-testid'] === 'draft-recovery-confirm') btn = n
      })
      return btn
    }
    const findVersionItem = (tree, version) => {
      let item = null
      walkVNodes(tree, (n) => {
        if (n.type?.name === 'VersionListItem' && n.props?.version === version)
          item = n
      })
      return item
    }
    const findFormatNotice = (tree) => {
      let notice = null
      walkVNodes(tree, (n) => {
        if (n.props?.['data-testid'] === 'draft-format-notice') notice = n
      })
      return notice
    }

    const initialTree = renderModal()
    const initialBtn = findConfirmButton(initialTree)
    assert.ok(initialBtn, '应渲染恢复确认按钮')
    assert.equal(
      initialBtn.props.disabled,
      false,
      '选中当前 plate 草稿时恢复按钮必须可用',
    )

    const v1Item = findVersionItem(initialTree, 1)
    assert.ok(v1Item, '版本列表应包含历史版本 v1')
    await v1Item.props.onClick()
    const legacyTree = renderModal()
    const legacyBtn = findConfirmButton(legacyTree)
    assert.equal(
      legacyBtn.props.disabled,
      true,
      '选中旧版 lexical 历史版本时恢复按钮必须禁用',
    )
    const noticeNode = findFormatNotice(legacyTree)
    assert.ok(
      noticeNode &&
        /Suzuri 格式/.test(String(noticeNode.children)) &&
        !/plate/i.test(String(noticeNode.children)),
      '选中旧版 lexical 历史版本时应显示不含 plate 的 Suzuri 禁止提示',
    )
    await legacyBtn.props.onClick()
    assert.equal(recovered.length, 0, '旧版 lexical 历史版本绝不得触发 onRecover')
    assert.equal(closed, 0, '拦截时不得关闭弹窗')

    const currentItem = findVersionItem(legacyTree, 'current')
    await currentItem.props.onClick()
    const plateTree = renderModal()
    const plateBtn = findConfirmButton(plateTree)
    assert.equal(
      plateBtn.props.disabled,
      false,
      '切回当前 plate 草稿后恢复按钮应重新可用',
    )
    const beforeCalls = historyVersionCalls.length
    await plateBtn.props.onClick()
    assert.equal(
      historyVersionCalls.length,
      beforeCalls,
      '恢复当前草稿不应再请求 getHistoryVersion(current)',
    )
    assert.equal(recovered.length, 1)
    assert.equal(recovered[0][0], 2)
    assert.equal(recovered[0][1].contentFormat, 'plate')
    assert.equal(closed, 1)
  }
}
