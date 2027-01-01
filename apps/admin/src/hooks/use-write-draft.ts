import { computed, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { PublishedContent } from '~/components/draft/draft-recovery-modal'
import type { DraftModel, DraftRefType } from '~/models/draft'
import type { DraftData } from './use-server-draft'

import {
  isLegacyLexicalRecoveryBlocked,
  shouldPromptDraftRecovery,
} from '~/utils/plate-text'

import { useServerDraft } from './use-server-draft'

export interface UseWriteDraftOptions<T> {
  /** 草稿类型 */
  refType: DraftRefType
  /** 自动保存间隔（毫秒） */
  interval?: number
  /** 获取当前数据的函数 */
  getData: () => DraftData
  /** 从草稿恢复数据到 reactive（isPartial 为 true 时保留未在草稿中的原值） */
  applyDraft: (draft: DraftModel, data: T, isPartial?: boolean) => void
  /** 加载已发布内容并应用到 data */
  loadPublished: (id: string) => Promise<void>
  /** 从关联草稿加载失败切回新建空白草稿时重置表单状态 */
  resetData?: () => void
  /** 草稿标签（用于提示文案），如 "文章"、"手记"、"页面" */
  draftLabel?: string
  /** title 为空使用默认值时的回调 */
  onTitleFallback?: (defaultTitle: string) => void
}

export function useWriteDraft<T>(data: T, options: UseWriteDraftOptions<T>) {
  const {
    refType,
    interval = 10000,
    getData,
    applyDraft,
    loadPublished,
    resetData,
    draftLabel = '内容',
    onTitleFallback,
  } = options

  const route = useRoute()
  const router = useRouter()

  const id = computed(() => route.query.id as string | undefined)
  const draftIdFromRoute = computed(
    () => route.query.draftId as string | undefined,
  )

  const draftInitialized = ref(false)
  const draftLoadFailed = ref(false)
  const draftLoadError = ref<string | null>(null)
  const pendingRetryDraftId = ref<string | undefined>(undefined)
  const pendingRetryRefId = ref<string | undefined>(undefined)
  const pendingRetryPublishedContent = shallowRef<PublishedContent | null>(null)
  const isSelectingListDraft = ref(false)
  /** 仅在切换/载入不同文档或显式重置新建时递增，新建首次发布回填 data.id 绝不递增（防止 WriteEditor 卸载重建） */
  const editorKey = ref(0)

  // Modal states for draft recovery (scene 2)
  const showRecoveryModal = ref(false)
  const recoveryModalDraft = shallowRef<DraftModel | null>(null)
  const recoveryModalPublishedContent = shallowRef<PublishedContent | null>(
    null,
  )

  // Modal states for draft list (scene 3)
  const showListModal = ref(false)
  const listModalDrafts = shallowRef<DraftModel[]>([])

  const serverDraft = useServerDraft(refType, {
    refId: id.value,
    draftId: draftIdFromRoute.value,
    interval,
    getData,
    onDraftCreated: (draftId) => {
      router.replace({ query: { draftId } })
    },
    onTitleFallback,
  })

  /** 是否为编辑模式（编辑已发布内容） */
  const isEditing = computed(() => !!(serverDraft.refId.value || id.value))

  /** 实际关联的已发布内容 ID */
  const actualRefId = computed(() => serverDraft.refId.value || id.value)

  // Handler for recovery modal
  const handleRecoveryModalRecover = (
    version: number | 'published',
    versionData?: DraftModel,
  ) => {
    if (version === 'published') {
      serverDraft.syncMemory()
      serverDraft.startAutoSave()
    } else if (versionData) {
      if (
        isLegacyLexicalRecoveryBlocked(
          recoveryModalPublishedContent.value ?? getData(),
          versionData,
        )
      ) {
        serverDraft.syncMemory()
        serverDraft.startAutoSave()
        return
      }
      serverDraft.syncFromDraft?.(versionData)
      applyDraft(versionData, data, true)
      editorKey.value += 1
      serverDraft.syncMemory()
      serverDraft.startAutoSave()
    }
  }

  const handleRecoveryModalClose = () => {
    showRecoveryModal.value = false
    // If modal is closed without selection, use published version
    serverDraft.syncMemory()
    serverDraft.startAutoSave()
  }

  const loadSelectedDraft = async (targetDraftId: string): Promise<boolean> => {
    serverDraft.stopAutoSave?.()
    draftLoadFailed.value = false
    draftLoadError.value = null
    const draft = await serverDraft.loadDraftById(targetDraftId)
    if (draft) {
      pendingRetryDraftId.value = undefined
      applyDraft(draft, data, false)
      editorKey.value += 1
      serverDraft.syncMemory()
      serverDraft.startAutoSave()
      router.replace({ query: { draftId: targetDraftId } })
      return true
    }
    pendingRetryDraftId.value = targetDraftId
    draftLoadFailed.value = true
    draftLoadError.value =
      serverDraft.loadError?.value || '草稿加载失败，请重试或改为新建空白草稿'
    return false
  }

  // Handler for list modal
  const handleListModalSelect = async (draftId: string): Promise<boolean> => {
    if (isSelectingListDraft.value) return false
    isSelectingListDraft.value = true
    try {
      const ok = await loadSelectedDraft(draftId)
      showListModal.value = false
      return ok
    } finally {
      isSelectingListDraft.value = false
    }
  }

  const handleListModalCreate = () => {
    if (isSelectingListDraft.value) return
    showListModal.value = false
    pendingRetryDraftId.value = undefined
    draftLoadFailed.value = false
    draftLoadError.value = null
    serverDraft.clearDraftTarget?.()
    editorKey.value += 1
    serverDraft.startAutoSave()
  }

  const handleListModalClose = () => {
    if (isSelectingListDraft.value) return
    showListModal.value = false
    serverDraft.startAutoSave()
  }

  const startFreshDraft = () => {
    const hadRefLoadFailure = Boolean(pendingRetryRefId.value)
    pendingRetryDraftId.value = undefined
    pendingRetryRefId.value = undefined
    pendingRetryPublishedContent.value = null
    draftLoadFailed.value = false
    draftLoadError.value = null
    // 若是从关联草稿读取失败转为新开空白，必须先重置已载入的旧发布表单并解除原 refId 绑定，防止后续自动保存克隆旧稿或残留只读状态
    if (hadRefLoadFailure) {
      resetData?.()
    }
    serverDraft.clearDraftTarget?.({ clearRefId: hadRefLoadFailure })
    if (draftIdFromRoute.value || (hadRefLoadFailure && id.value)) {
      const nextQuery = { ...route.query }
      delete nextQuery.draftId
      if (hadRefLoadFailure) {
        delete nextQuery.id
      }
      router.replace({ query: nextQuery })
    }
    editorKey.value += 1
    serverDraft.startAutoSave()
    draftInitialized.value = true
  }

  const loadRelatedDraftForPublished = async (
    targetRefId: string,
    publishedContent: PublishedContent,
  ): Promise<boolean> => {
    serverDraft.stopAutoSave?.()
    draftLoadFailed.value = false
    draftLoadError.value = null
    const relatedDraft = await serverDraft.loadDraftByRef(refType, targetRefId)
    if (serverDraft.loadError?.value) {
      pendingRetryRefId.value = targetRefId
      pendingRetryPublishedContent.value = publishedContent
      draftLoadFailed.value = true
      draftLoadError.value = serverDraft.loadError.value
      return false
    }
    pendingRetryRefId.value = undefined
    pendingRetryPublishedContent.value = null
    if (relatedDraft && shouldPromptDraftRecovery(publishedContent, relatedDraft)) {
      // Show recovery modal instead of dialog
      recoveryModalDraft.value = relatedDraft
      recoveryModalPublishedContent.value = publishedContent
      showRecoveryModal.value = true
    } else {
      serverDraft.syncMemory()
      serverDraft.startAutoSave()
    }
    return true
  }

  /**
   * 初始化草稿（在 onMounted 中调用）
   * @param onBeforeLoadPublished 加载已发布内容前的回调（用于特殊处理）
   */
  const initialize = async (onBeforeLoadPublished?: () => void) => {
    const $id = id.value
    const $draftId = draftIdFromRoute.value

    // 场景1：通过 draftId 加载草稿
    if ($draftId) {
      await loadSelectedDraft($draftId)
      draftInitialized.value = true
      return
    }

    // 场景2：编辑已发布内容
    if ($id && typeof $id === 'string') {
      onBeforeLoadPublished?.()
      await loadPublished($id)
      editorKey.value += 1

      // Get current published content for comparison
      const currentData = getData()
      const publishedContent: PublishedContent = {
        title: currentData.title,
        text: currentData.text,
        contentFormat: currentData.contentFormat,
        content: currentData.content,
        updated: new Date().toISOString(),
      }

      // 检查是否有关联的草稿（失败时阻断自动保存与发布，允许重试）
      await loadRelatedDraftForPublished($id, publishedContent)

      draftInitialized.value = true
      return
    }

    // 场景3：新建入口
    const pendingDrafts = await serverDraft.getNewDrafts(refType)
    if (pendingDrafts.length > 0) {
      // Show list modal instead of dialog
      listModalDrafts.value = pendingDrafts
      showListModal.value = true
    } else {
      serverDraft.startAutoSave()
    }

    draftInitialized.value = true
  }

  const retryLoadDraft = async () => {
    const targetDraftId = pendingRetryDraftId.value || draftIdFromRoute.value
    if (targetDraftId) {
      await loadSelectedDraft(targetDraftId)
      draftInitialized.value = true
      return
    }
    if (pendingRetryRefId.value) {
      const currentData = getData()
      const publishedContent = pendingRetryPublishedContent.value ?? {
        title: currentData.title,
        text: currentData.text,
        contentFormat: currentData.contentFormat,
        content: currentData.content,
        updated: new Date().toISOString(),
      }
      await loadRelatedDraftForPublished(
        pendingRetryRefId.value,
        publishedContent,
      )
      draftInitialized.value = true
      return
    }
    await initialize()
  }

  return {
    /** 路由中的 id 参数 */
    id,
    /** 路由中的 draftId 参数 */
    draftIdFromRoute,
    /** 草稿是否已初始化 */
    draftInitialized,
    /** 编辑器实例会话 key（与新建发布回填的 data.id 解耦） */
    editorKey,
    /** 服务端草稿 hook 实例 */
    serverDraft,
    /** 是否为编辑模式 */
    isEditing,
    /** 实际关联的已发布内容 ID（用于提交时判断是更新还是创建） */
    actualRefId,
    /** 初始化函数（在 onMounted 中调用） */
    initialize,

    // 场景1 & 列表选草稿：加载失败时的重试与显式新建控制
    draftLoadState: {
      failed: draftLoadFailed,
      error: draftLoadError,
      retry: retryLoadDraft,
      startFresh: startFreshDraft,
    },

    // Draft Recovery Modal (场景2) props
    recoveryModal: {
      show: showRecoveryModal,
      draft: recoveryModalDraft,
      publishedContent: recoveryModalPublishedContent,
      onClose: handleRecoveryModalClose,
      onRecover: handleRecoveryModalRecover,
    },

    // Draft List Modal (场景3) props
    listModal: {
      show: showListModal,
      drafts: listModalDrafts,
      draftLabel,
      onClose: handleListModalClose,
      onSelect: handleListModalSelect,
      onCreate: handleListModalCreate,
    },
  }
}
