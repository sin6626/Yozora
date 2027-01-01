import { computed, onUnmounted, ref } from 'vue'
import type { DraftModel, DraftRefType, TypeSpecificData } from '~/models/draft'

import { draftsApi } from '~/api'
import { isRichFormat } from '~/shared/types/base'
import {
  createEmptyPlateContent,
  hasMarkdownContent,
  hasRichContent,
  richContentForComparison,
} from '~/utils/rich-content'

export interface DraftData {
  title: string
  text: string
  contentFormat?: 'markdown' | 'lexical' | 'plate'
  content?: string
  images?: any[]
  meta?: Record<string, any> | null
  typeSpecificData: TypeSpecificData
}

const DEFAULT_RETRY_DELAYS_MS = [3000, 6000, 12000]

function isDraftConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as {
    statusCode?: number
    status?: number
    code?: number
    response?: { status?: number; data?: { code?: number } }
    data?: { code?: number }
  }
  const status = err.statusCode ?? err.status ?? err.response?.status
  const code = err.code ?? err.data?.code ?? err.response?.data?.code
  return status === 409 || code === 12009
}

function isTransientSaveError(error: unknown): boolean {
  if (isDraftConflictError(error)) return false
  if (!error || typeof error !== 'object') return true
  const err = error as { name?: string; statusCode?: number; status?: number }
  if (err.name === 'SystemError') return true
  const status = err.statusCode ?? err.status
  if (typeof status !== 'number') return true
  return status >= 500 || status === 408 || status === 429
}

export const useServerDraft = (
  refType: DraftRefType,
  options: {
    /** 关联的已发布内容 ID（编辑模式） */
    refId?: string
    /** 路由中的待加载草稿 ID（仅作参考，必须加载成功且类型匹配后才绑定为写目标） */
    draftId?: string
    /** 自动保存间隔（毫秒） */
    interval?: number
    /** 网络/服务端错误退避重试间隔列表（毫秒） */
    retryDelaysMs?: number[]
    /** 获取当前数据的函数 */
    getData: () => DraftData
    /** 草稿首次创建时的回调（用于更新 URL） */
    onDraftCreated?: (draftId: string) => void
    /** title 为空使用默认值时的回调（用于同步 UI） */
    onTitleFallback?: (defaultTitle: string) => void
  },
) => {
  const {
    refId,
    interval = 10000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    getData,
    onDraftCreated,
    onTitleFallback,
  } = options

  // 绝不将路由上的 draftId 预填为写目标；只有 loadDraftById 成功且 refType 匹配才绑定
  const draftId = ref<string | undefined>(undefined)
  const currentRefId = ref<string | undefined>(refId)
  const lastSavedVersion = ref(0)
  const isSaving = ref(false)
  const lastSavedTime = ref<Date | null>(null)
  const saveError = ref<string | null>(null)
  const versionConflict = ref(false)
  const loadError = ref<string | null>(null)
  const memoPreviousData = ref<string | null>(null)
  let lastFailedSnapshot: string | null = null
  let retryCount = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let writeBlockedByLoadFailure = false
  let stateEpoch = 0
  let pendingSave: Promise<void> | null = null
  let disposed = false
  let autoSaveTimer: ReturnType<typeof setInterval> | null = null

  const clearRetryTimer = () => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const resetFailureGuard = () => {
    lastFailedSnapshot = null
    saveError.value = null
    versionConflict.value = false
    retryCount = 0
    clearRetryTimer()
    stateEpoch += 1
  }

  const getSnapshot = (data: DraftData) =>
    JSON.stringify({
      ...data,
      meta: data.meta ?? null,
      text: isRichFormat(data.contentFormat) ? undefined : data.text,
      content: isRichFormat(data.contentFormat)
        ? richContentForComparison(data.content)
        : data.content,
    })

  const getCurrentSnapshot = () =>
    getSnapshot(JSON.parse(JSON.stringify(getData())))

  const hasChanges = (data: DraftData) =>
    getSnapshot(data) !== memoPreviousData.value

  const hasContent = (data: DraftData) =>
    !!data.title.trim() ||
    (isRichFormat(data.contentFormat)
      ? hasRichContent(data.content)
      : hasMarkdownContent(data.text))

  const scheduleTransientRetry = (attemptEpoch: number, snapshot: string) => {
    clearRetryTimer()
    if (disposed || retryCount >= retryDelaysMs.length) return
    const delay = retryDelaysMs[retryCount]
    retryCount += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed || attemptEpoch !== stateEpoch) return
      if (getCurrentSnapshot() !== snapshot) return
      void doSave({ isRetry: true })
    }, delay)
  }

  const doSave = (saveOptions?: {
    force?: boolean
    isRetry?: boolean
  }): Promise<void> => {
    if (disposed || writeBlockedByLoadFailure) return Promise.resolve()
    if (versionConflict.value && !saveOptions?.force) return Promise.resolve()
    if (pendingSave) return pendingSave
    const data: DraftData = JSON.parse(JSON.stringify(getData()))
    // Legacy Lexical documents are read-only; never autosave or write them back.
    if (data.contentFormat === 'lexical') return Promise.resolve()
    if (!hasContent(data) && !memoPreviousData.value) return Promise.resolve()
    if (!hasChanges(data)) return Promise.resolve()

    if (!data.title.trim()) {
      data.title = 'Untitled'
      onTitleFallback?.(data.title)
    }
    const snapshot = getSnapshot(data)
    if (
      !saveOptions?.force &&
      lastFailedSnapshot !== null &&
      snapshot === lastFailedSnapshot
    ) {
      return Promise.resolve()
    }
    if (saveOptions?.force) {
      lastFailedSnapshot = null
      retryCount = 0
      clearRetryTimer()
    }
    if (!saveOptions?.isRetry) {
      clearRetryTimer()
    }
    const attemptEpoch = stateEpoch
    isSaving.value = true
    pendingSave = (async () => {
      try {
        const payload = {
          ...data,
          title: data.title.trim(),
          content:
            data.contentFormat === 'plate'
              ? data.content || createEmptyPlateContent()
              : isRichFormat(data.contentFormat)
                ? data.content
                : undefined,
          images: data.images?.filter((img) => img != null && img.src),
        }
        let response: DraftModel
        if (draftId.value) {
          response = await draftsApi.update(draftId.value, {
            ...payload,
            ...(lastSavedVersion.value > 0
              ? { expectedVersion: lastSavedVersion.value }
              : {}),
          })
        } else {
          response = await draftsApi.create({
            ...payload,
            refType,
            refId: currentRefId.value,
          })
          draftId.value = response.id
          if (!disposed) onDraftCreated?.(response.id)
        }
        memoPreviousData.value = snapshot
        resetFailureGuard()
        lastSavedVersion.value = response.version
        lastSavedTime.value = new Date()
      } catch (error) {
        console.error('[Draft] Save failed:', error)
        if (isDraftConflictError(error)) {
          versionConflict.value = true
          stopAutoSave()
          clearRetryTimer()
          saveError.value =
            '远端草稿存在更新版本（版本冲突），已暂停自动保存，请刷新核对后再处理'
          lastFailedSnapshot = snapshot
          return
        }
        const message =
          error instanceof Error && error.message
            ? error.message
            : '草稿保存失败'
        saveError.value = message
        if (
          attemptEpoch === stateEpoch &&
          getSnapshot(JSON.parse(JSON.stringify(getData()))) === snapshot
        ) {
          if (isTransientSaveError(error)) {
            // 网络/服务端瞬时错误：不永久跳过未修改快照，按上限退避重试并在联网恢复时重触发
            scheduleTransientRetry(attemptEpoch, snapshot)
          } else {
            // 业务/参数校验错误：对同一未修改快照去重，避免每 10 秒重复报错
            lastFailedSnapshot = snapshot
          }
        }
      }
    })().finally(() => {
      isSaving.value = false
      pendingSave = null
    })
    return pendingSave
  }

  const handleOnline = () => {
    if (disposed || writeBlockedByLoadFailure || versionConflict.value) return
    if (saveError.value && !checkIsSynced()) {
      retryCount = 0
      clearRetryTimer()
      void doSave({ isRetry: true })
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', handleOnline)
  }

  const syncFromDraft = (draft: DraftModel) => {
    if (!draft?.id) return
    draftId.value = draft.id
    writeBlockedByLoadFailure = false
    loadError.value = null
    versionConflict.value = false
    lastSavedVersion.value = draft.version
    lastSavedTime.value = new Date(draft.updated || draft.created || Date.now())
    if (draft.refId) {
      currentRefId.value = draft.refId
    }
  }

  const clearDraftTarget = (clearOptions?: { clearRefId?: boolean }) => {
    draftId.value = undefined
    if (clearOptions?.clearRefId) {
      currentRefId.value = undefined
    }
    writeBlockedByLoadFailure = false
    loadError.value = null
    lastSavedVersion.value = 0
    lastSavedTime.value = null
    memoPreviousData.value = null
    resetFailureGuard()
  }

  const bindRefId = (id: string) => {
    currentRefId.value = id
  }

  // 加载指定 ID 的草稿
  const loadDraftById = async (id: string): Promise<DraftModel | null> => {
    loadError.value = null
    try {
      const draft = await draftsApi.getById(id)
      if (!draft?.id) {
        draftId.value = undefined
        writeBlockedByLoadFailure = true
        loadError.value = '未找到该草稿，请重试或改为新建草稿'
        return null
      }
      if (draft.refType && draft.refType !== refType) {
        draftId.value = undefined
        writeBlockedByLoadFailure = true
        loadError.value = '该草稿与当前写作类型不匹配，已阻止覆盖'
        return null
      }
      syncFromDraft(draft)
      memoPreviousData.value = getSnapshot({
        title: draft.title,
        text: draft.text,
        contentFormat: draft.contentFormat,
        content: draft.content,
        images: draft.images,
        meta: draft.meta ?? null,
        typeSpecificData: draft.typeSpecificData || {},
      })
      resetFailureGuard()
      return draft
    } catch (error) {
      draftId.value = undefined
      writeBlockedByLoadFailure = true
      loadError.value =
        error instanceof Error && error.message
          ? `草稿加载失败：${error.message}`
          : '草稿加载失败，请重试'
      return null
    }
  }

  // 按关联内容加载草稿：严格区分「合法无草稿返回 null」与「读取异常」，异常时阻断写入防止覆盖远端未读草稿
  const loadDraftByRef = async (
    type: DraftRefType,
    id: string,
  ): Promise<DraftModel | null> => {
    loadError.value = null
    try {
      const draft = await draftsApi.getByRef(type, id)
      writeBlockedByLoadFailure = false
      if (draft?.id) {
        syncFromDraft(draft)
        memoPreviousData.value = getSnapshot({
          title: draft.title,
          text: draft.text,
          contentFormat: draft.contentFormat,
          content: draft.content,
          images: draft.images,
          meta: draft.meta ?? null,
          typeSpecificData: draft.typeSpecificData || {},
        })
        resetFailureGuard()
      }
      return draft
    } catch (error) {
      draftId.value = undefined
      writeBlockedByLoadFailure = true
      stopAutoSave()
      loadError.value =
        error instanceof Error && error.message
          ? `关联草稿读取失败：${error.message}`
          : '关联草稿读取失败，已暂停自动保存以防止覆盖远端草稿'
      return null
    }
  }

  // 获取新建草稿列表（无关联的草稿）
  const getNewDrafts = async (type: DraftRefType): Promise<DraftModel[]> => {
    try {
      return await draftsApi.getNewDrafts(type)
    } catch {
      return []
    }
  }

  // 创建新草稿（仅用于需要立即获取 draftId 的场景）
  const createDraft = async (
    initialTitle?: string,
  ): Promise<DraftModel | null> => {
    if (disposed || writeBlockedByLoadFailure) return null
    try {
      const response = await draftsApi.create({
        refType,
        refId: currentRefId.value,
        title: initialTitle?.trim() || 'Untitled',
        text: '',
        typeSpecificData: {},
      })
      draftId.value = response.id
      writeBlockedByLoadFailure = false
      lastSavedVersion.value = response.version
      lastSavedTime.value = new Date(response.updated || response.created)
      return response
    } catch {
      return null
    }
  }

  // 删除草稿
  const deleteDraft = async () => {
    if (!draftId.value) return

    try {
      await draftsApi.delete(draftId.value)
      clearDraftTarget()
    } catch (error) {
      console.error('[Draft] Delete failed:', error)
    }
  }

  // 开始自动保存
  const startAutoSave = () => {
    stopAutoSave()
    autoSaveTimer = setInterval(() => {
      const data = getData()
      if (hasChanges(data)) {
        void doSave()
      }
    }, interval)
  }

  // 停止自动保存
  const stopAutoSave = () => {
    if (autoSaveTimer) {
      clearInterval(autoSaveTimer)
      autoSaveTimer = null
    }
  }

  const waitForPendingSave = async () => {
    while (pendingSave) await pendingSave
  }

  const saveImmediately = async () => {
    await waitForPendingSave()
    await doSave({ force: true })
  }

  // 更新记忆数据（支持传入显式提交快照，避免发布期间的新修改被误标为已保存）
  const syncMemory = (baselineSnapshot?: string) => {
    memoPreviousData.value = baselineSnapshot ?? getCurrentSnapshot()
    resetFailureGuard()
  }

  // 检查当前数据是否与已保存的草稿一致
  const checkIsSynced = (): boolean => {
    const data = getData()
    if (data.contentFormat === 'lexical') return true
    // 如果没有任何内容且没有保存过，视为同步
    if (!hasContent(data) && !memoPreviousData.value) return true
    return !hasChanges(data)
  }

  // 组件卸载时停止自动保存并清理监听
  onUnmounted(() => {
    disposed = true
    stopAutoSave()
    clearRetryTimer()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', handleOnline)
    }
  })

  return {
    draftId: computed(() => draftId.value),
    /** 关联的已发布内容 ID（从草稿加载后更新） */
    refId: computed(() => currentRefId.value),
    isSaving: computed(() => isSaving.value),
    lastSavedTime: computed(() => lastSavedTime.value),
    lastSavedVersion: computed(() => lastSavedVersion.value),
    saveError: computed(() => saveError.value),
    versionConflict: computed(() => versionConflict.value),
    loadError: computed(() => loadError.value),
    hasUnsavedChanges: computed(() => !checkIsSynced()),

    saveDraft: () => doSave(),
    saveImmediately,
    waitForPendingSave,
    getCurrentSnapshot,
    syncFromDraft,
    clearDraftTarget,
    bindRefId,
    loadDraftById,
    loadDraftByRef,
    getNewDrafts,
    createDraft,
    deleteDraft,
    startAutoSave,
    stopAutoSave,
    syncMemory,
    checkIsSynced,
  }
}
