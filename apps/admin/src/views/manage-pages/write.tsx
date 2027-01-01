import { isString } from 'es-toolkit/compat'
import {
  FileTextIcon,
  SlidersHorizontal as SlidersHIcon,
  Send as TelegramPlaneIcon,
} from 'lucide-vue-next'
import { NInputNumber } from 'naive-ui'
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  toRaw,
  watchEffect,
} from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { CreatePageData } from '~/api/pages'
import type { DraftModel } from '~/models/draft'
import type { PageModel } from '~/models/page'
import type { ContentFormat, WriteBaseType } from '~/shared/types/base'
import { isRichFormat, publishFormatError } from '~/shared/types/base'

import { pagesApi } from '~/api/pages'
import { HeaderActionButton } from '~/components/button/header-action-button'
import { DraftListModal } from '~/components/draft/draft-list-modal'
import { DraftLoadErrorModal } from '~/components/draft/draft-load-error-modal'
import { DraftRecoveryModal } from '~/components/draft/draft-recovery-modal'
import { DraftSaveIndicator } from '~/components/draft/draft-save-indicator'
import {
  FormField,
  SectionTitle,
  TextBaseDrawer,
} from '~/components/drawer/text-base-drawer'
import { pendingUploadsError } from '~/components/editor/plate/uploads'
import { WriteEditor } from '~/components/editor/write-editor'
import { SlugInput } from '~/components/editor/write-editor/slug-input'
import { ParseContentButton } from '~/components/special-button/parse-content'
import { HeaderPreviewButton } from '~/components/special-button/preview'
import { WEB_URL } from '~/constants/env'
import { useParsePayloadIntoData } from '~/hooks/use-parse-payload'
import { usePreferredContentFormat } from '~/hooks/use-preferred-content-format'
import { useStoreRef } from '~/hooks/use-store-ref'
import { useWriteDraft } from '~/hooks/use-write-draft'
import { useLayout } from '~/layouts/content'
import { DraftRefType } from '~/models/draft'
import { RouteName } from '~/router/name'
import { UIStore } from '~/stores/ui'
import {
  applyEmptyFormatChange,
  emptyPlatePublishError,
} from '~/utils/rich-content'
import {
  applyPageDraft,
  buildPageDraftData,
} from '~/utils/write-draft-fields'
import { buildExternalUrl, validatePageSlug } from '~/utils/url-slug'

type PageReactiveType = WriteBaseType & {
  subtitle: string
  slug: string
  order: number
  contentFormat: ContentFormat
  content: string
}

const PageWriteView = defineComponent(() => {
  const uiStore = useStoreRef(UIStore)
  const isMobile = computed(
    () => uiStore.viewport.value.mobile || uiStore.viewport.value.pad,
  )

  const {
    setTitle,
    setHeaderClass,
    setActions,
    setContentPadding,
    setHeaderSubtitle,
  } = useLayout()
  const { preferredContentFormat, setPreferredContentFormat } =
    usePreferredContentFormat()

  setContentPadding(false)

  const resetReactive: () => PageReactiveType = () => ({
    text: '',
    title: '',
    order: 0,
    slug: '',
    subtitle: '',
    allowComment: true,
    id: undefined,
    images: [],
    meta: undefined,
    contentFormat: preferredContentFormat.value,
    content: '',
  })

  const parsePayloadIntoReactiveData = (payload: PageModel) =>
    useParsePayloadIntoData(data)(payload)
  const data = reactive<PageReactiveType>(resetReactive())

  const router = useRouter()

  const applyDraft = (
    draft: DraftModel,
    target: PageReactiveType,
    isPartial?: boolean,
  ) => {
    const res = applyPageDraft(draft, target, isPartial)
    if (res.missingLegacyFields) {
      toast.info('该历史版本为旧快照，未包含封面/附加字段或图片，已保留当前值')
    }
  }

  const loadPublished = async (id: string) => {
    const payload = await pagesApi.getById(id)
    parsePayloadIntoReactiveData(payload as PageModel)
    data.contentFormat = (payload as any).contentFormat || 'markdown'
    data.content = (payload as any).content || ''
  }

  const resetData = () => {
    const fresh = resetReactive()
    for (const key of Object.keys(data)) {
      if (!(key in fresh)) {
        delete (data as Record<string, unknown>)[key]
      }
    }
    Object.assign(data, fresh)
  }

  const {
    id,
    editorKey,
    serverDraft,
    isEditing,
    actualRefId,
    initialize,
    draftLoadState,
    recoveryModal,
    listModal,
  } = useWriteDraft(data, {
    refType: DraftRefType.Page,
    interval: 10000,
    draftLabel: '页面',
    getData: () => buildPageDraftData(data),
    applyDraft,
    loadPublished,
    resetData,
    onTitleFallback: (title) => {
      data.title = title
    },
  })

  const loading = computed(() => !!(id.value && typeof data.id === 'undefined'))

  const handleKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault()
      serverDraft.saveImmediately()
    }
  }

  onMounted(() => {
    initialize()
    window.addEventListener('keydown', handleKeyDown)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeyDown)
  })

  const drawerShow = ref(false)

  const handleSubmit = async () => {
    if (draftLoadState.failed.value) {
      toast.error('请先重新加载草稿或改为新建空白草稿后再发布')
      return
    }
    const uploading = pendingUploadsError()
    if (uploading) {
      toast.error(uploading)
      return
    }
    // 点击瞬间一次性采集不可变发布快照，后续校验、payload 构造、异步等待复核与在途编辑比对共用同一份快照
    const submitSnapshot = serverDraft.getCurrentSnapshot()
    const capturedData = JSON.parse(
      JSON.stringify(toRaw(data)),
    ) as PageReactiveType
    const capturedRefId = actualRefId.value

    if (!capturedData.title || capturedData.title.trim().length === 0) {
      toast.error('标题为空')
      return
    }
    if (!capturedData.slug || !capturedData.slug.trim()) {
      toast.error('路径为空')
      return
    }
    const pageSlugCheck = validatePageSlug(capturedData.slug)
    if (pageSlugCheck.error || !pageSlugCheck.normalized) {
      toast.error(pageSlugCheck.error || '路径无效，请更换其他路径')
      return
    }
    const emptyBodyError = emptyPlatePublishError(
      capturedData.contentFormat,
      capturedData.content,
    )
    if (emptyBodyError) {
      toast.error(emptyBodyError)
      return
    }

    // 提交前现读库里的格式校验，防止覆盖旧格式内容（见 publishFormatError）
    const formatError = await publishFormatError(
      isString(actualRefId.value) ? actualRefId.value : undefined,
      capturedData.contentFormat,
      async (id) =>
        ((await pagesApi.getById(id)) as { contentFormat?: string })
          .contentFormat,
    )
    if (formatError) {
      toast.error(formatError)
      return
    }

    await serverDraft.waitForPendingSave()

    if (
      serverDraft.getCurrentSnapshot() !== submitSnapshot ||
      actualRefId.value !== capturedRefId
    ) {
      toast.warning(
        '等待草稿保存期间内容或设置已更新，已取消本次发布，请确认后重新提交',
      )
      return
    }

    const payload = {
      ...capturedData,
      title: capturedData.title.trim(),
      slug: pageSlugCheck.normalized,
      contentFormat: capturedData.contentFormat,
      content: isRichFormat(capturedData.contentFormat)
        ? capturedData.content
        : undefined,
    }

    const draftId = serverDraft.draftId.value
    const draftVersion = serverDraft.lastSavedVersion.value || undefined

    let editedDuringSubmit = false
    let hasDraftConflict = false

    if (actualRefId.value) {
      if (!isString(actualRefId.value)) return
      const result = await pagesApi.update(actualRefId.value, {
        ...payload,
        draftId,
        draftVersion,
      })
      editedDuringSubmit = serverDraft.getCurrentSnapshot() !== submitSnapshot
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = (result as any).images || []
        if (result.slug) data.slug = result.slug
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        hasDraftConflict = Boolean((result as any).draftPublishConflict)
        if (hasDraftConflict) {
          toast.warning('修改已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('修改成功')
        }
      }
    } else {
      const result = await pagesApi.create({
        ...payload,
        draftId,
        draftVersion,
      } as CreatePageData)
      editedDuringSubmit = serverDraft.getCurrentSnapshot() !== submitSnapshot
      if (result?.id) {
        data.id = result.id
        serverDraft.bindRefId(result.id)
      }
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = (result as any).images || []
        if (result.slug) data.slug = result.slug
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        hasDraftConflict = Boolean((result as any).draftPublishConflict)
        if (hasDraftConflict) {
          if (result?.id) {
            await router.replace({ query: { id: result.id } })
          }
          toast.warning('页面已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('发布成功')
        }
      }
    }

    if (!editedDuringSubmit && !hasDraftConflict) {
      router.push({ name: RouteName.ListPage, hash: '|publish' })
    }
  }

  setHeaderClass('pt-1')

  watchEffect(() => {
    setTitle(isEditing.value ? '修改页面' : '新建页面')

    setHeaderSubtitle(
      <DraftSaveIndicator
        isSaving={serverDraft.isSaving}
        hasUnsavedChanges={serverDraft.hasUnsavedChanges}
        lastSavedTime={serverDraft.lastSavedTime}
        saveError={serverDraft.saveError}
        onRetry={serverDraft.saveImmediately}
      />,
    )

    setActions(
      <>
        {!isMobile.value && !isRichFormat(data.contentFormat) && (
          <ParseContentButton
            data={data}
            onHandleYamlParsedMeta={(meta) => {
              const { title, slug, subtitle, ...rest } = meta
              data.title = title ?? data.title
              data.slug = slug ?? data.slug
              data.subtitle = subtitle ?? data.subtitle
              data.meta = { ...rest }
            }}
          />
        )}
        {!isMobile.value && <HeaderPreviewButton data={data} />}
        <HeaderActionButton
          icon={<SlidersHIcon />}
          name="页面设置"
          onClick={() => {
            drawerShow.value = true
          }}
        />
        <HeaderActionButton
          icon={<TelegramPlaneIcon />}
          name="发布"
          variant="primary"
          onClick={handleSubmit}
        />
      </>,
    )
  })

  return () => (
    <>
      <WriteEditor
        key={editorKey.value}
        loading={loading.value}
        autoFocus={isEditing.value ? 'content' : 'title'}
        title={data.title}
        onTitleChange={(v) => {
          data.title = v
        }}
        titlePlaceholder="输入标题..."
        text={data.text}
        onChange={(v) => {
          data.text = v
        }}
        contentFormat={data.contentFormat}
        onContentFormatChange={(v) => {
          applyEmptyFormatChange(data, v, setPreferredContentFormat)
        }}
        richContent={data.content ? JSON.parse(data.content) : undefined}
        onRichContentChange={(v) => {
          data.content = JSON.stringify(v)
        }}
        saveConfirmFn={serverDraft.checkIsSynced}
        variant="post"
        subtitleSlot={() => {
          const slugCheck = validatePageSlug(data.slug)
          return (
            <div class="space-y-2">
              <SlugInput
                prefix={`${WEB_URL.replace(/\/+$/, '')}/`}
                value={data.slug}
                copyValue={
                  slugCheck.normalized && !slugCheck.error
                    ? buildExternalUrl(
                        WEB_URL,
                        `/${encodeURIComponent(slugCheck.normalized)}`,
                      )
                    : undefined
                }
                errorText={slugCheck.error}
                hintText={slugCheck.hint}
                onChange={(v) => {
                  data.slug = v
                }}
                placeholder="slug"
              />
            <input
              class={[
                'w-full bg-transparent outline-none',
                'text-sm text-neutral-600 dark:text-neutral-400',
                'border-none px-1 py-0.5',
                'placeholder:text-neutral-400 dark:placeholder:text-neutral-500',
              ]}
              placeholder="输入副标题..."
              value={data.subtitle}
              onInput={(e) => {
                data.subtitle = (e.target as HTMLInputElement).value
              }}
            />
          </div>
          )
        }}
      />

      <TextBaseDrawer
        title="页面设定"
        disabledItem={['date-picker']}
        onUpdateShow={(s) => {
          drawerShow.value = s
        }}
        data={data}
        show={drawerShow.value}
      >
        <SectionTitle icon={FileTextIcon}>页面选项</SectionTitle>

        <FormField
          label="页面顺序"
          description="用于控制页面在导航中的显示顺序"
        >
          <NInputNumber
            class="w-full"
            placeholder="输入排序数字"
            value={data.order}
            onUpdateValue={(e) => void (data.order = e ?? 0)}
            min={0}
          />
        </FormField>
      </TextBaseDrawer>

      {recoveryModal.draft.value && recoveryModal.publishedContent.value && (
        <DraftRecoveryModal
          show={recoveryModal.show.value}
          onClose={recoveryModal.onClose}
          draft={recoveryModal.draft.value}
          publishedContent={recoveryModal.publishedContent.value}
          onRecover={recoveryModal.onRecover}
        />
      )}

      <DraftListModal
        show={listModal.show.value}
        onClose={listModal.onClose}
        drafts={listModal.drafts.value}
        draftLabel={listModal.draftLabel}
        onSelect={listModal.onSelect}
        onCreate={listModal.onCreate}
      />

      <DraftLoadErrorModal
        show={draftLoadState.failed.value}
        error={draftLoadState.error.value}
        onRetry={draftLoadState.retry}
        onStartFresh={draftLoadState.startFresh}
      />
    </>
  )
})

export default PageWriteView
