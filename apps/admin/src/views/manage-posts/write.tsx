import { isString } from 'es-toolkit/compat'
import {
  FolderIcon,
  SlidersHorizontal as SlidersHIcon,
  Send as TelegramPlaneIcon,
} from 'lucide-vue-next'
import { NDynamicTags, NInput, NInputNumber, NSelect } from 'naive-ui'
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
import type { CategoryModel } from '~/models/category'
import type { DraftModel } from '~/models/draft'
import type { PostModel } from '~/models/post'
import type { ContentFormat, WriteBaseType } from '~/shared/types/base'
import { isRichFormat, publishFormatError } from '~/shared/types/base'
import type { SelectMixedOption } from 'naive-ui/lib/select/src/interface'

import { categoriesApi } from '~/api/categories'
import { postsApi } from '~/api/posts'
import { AiHelperButton } from '~/components/ai/ai-helper'
import { HeaderActionButton } from '~/components/button/header-action-button'
import { DraftListModal } from '~/components/draft/draft-list-modal'
import { DraftLoadErrorModal } from '~/components/draft/draft-load-error-modal'
import { DraftRecoveryModal } from '~/components/draft/draft-recovery-modal'
import { DraftSaveIndicator } from '~/components/draft/draft-save-indicator'
import {
  FormField,
  SectionTitle,
  SwitchRow,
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
import { CategoryStore } from '~/stores/category'
import { UIStore } from '~/stores/ui'
import {
  applyEmptyFormatChange,
  emptyPlatePublishError,
  hasMarkdownContent,
} from '~/utils/rich-content'
import {
  applyPostDraft,
  buildPostDraftData,
} from '~/utils/write-draft-fields'
import {
  buildExternalUrl,
  buildPostPublicPath,
  validatePostSlug,
} from '~/utils/url-slug'

import { useMemoPostList } from './hooks/use-memo-post-list'

type PostReactiveType = WriteBaseType & {
  slug: string
  categoryId: string
  copyright: boolean
  tags: string[]
  summary: string
  pinOrder: number
  pin: string | null
  relatedId: string[]
  isPublished: boolean
  contentFormat: ContentFormat
  content: string
}

const PostWriteView = defineComponent(() => {
  const {
    setTitle,
    setHeaderClass,
    setActions,
    setContentPadding,
    setHeaderSubtitle,
  } = useLayout()

  setContentPadding(false)

  const categoryStore = useStoreRef(CategoryStore)
  const uiStore = useStoreRef(UIStore)
  const isMobile = computed(
    () => uiStore.viewport.value.mobile || uiStore.viewport.value.pad,
  )
  const { preferredContentFormat, setPreferredContentFormat } =
    usePreferredContentFormat()

  onMounted(async () => {
    await categoryStore.fetch()
  })

  const resetReactive: () => PostReactiveType = () => ({
    categoryId: categoryStore.data?.value?.[0]?.id ?? '',
    slug: '',
    text: '',
    title: '',
    copyright: true,
    tags: [],
    summary: '',
    allowComment: true,
    id: undefined,
    images: [],
    meta: undefined,
    pin: null,
    pinOrder: 1,
    relatedId: [],
    created: undefined,
    isPublished: true,
    contentFormat: preferredContentFormat.value,
    content: '',
  })

  const postListState = useMemoPostList()
  const data = reactive<PostReactiveType>(resetReactive())
  const parsePayloadIntoReactiveData = useParsePayloadIntoData(data)

  const router = useRouter()

  const applyDraft = (
    draft: DraftModel,
    target: PostReactiveType,
    isPartial?: boolean,
  ) => {
    const res = applyPostDraft(draft, target, isPartial)
    if (res.missingLegacyFields) {
      toast.info('该历史版本为旧快照，未包含封面/附加字段或图片，已保留当前值')
    }
  }

  const loadPublished = async (id: string) => {
    const payload = await postsApi.getById(id)
    const postData = payload as any
    postData.relatedId = postData.related?.map((r: any) => r.id) || []
    postListState.append(postData.related)
    parsePayloadIntoReactiveData(postData as PostModel)
    data.pin =
      typeof postData.pin === 'string' && postData.pin.trim()
        ? postData.pin
        : postData.pin
          ? new Date(postData.pin).toISOString()
          : null
    data.contentFormat = postData.contentFormat || 'markdown'
    data.content = postData.content || ''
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
    refType: DraftRefType.Post,
    interval: 10000,
    draftLabel: '文章',
    getData: () => buildPostDraftData(data),
    applyDraft,
    loadPublished,
    resetData,
    onTitleFallback: (defaultTitle) => {
      data.title = defaultTitle
    },
  })

  const loading = computed(() => !!(id.value && typeof data.id === 'undefined'))

  const category = computed(
    () =>
      categoryStore.get(data.categoryId) ||
      categoryStore.data?.value?.[0] ||
      ({} as CategoryModel),
  )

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
    ) as PostReactiveType
    const capturedCategoryId = category.value.id
    const capturedRefId = actualRefId.value

    if (!capturedData.title || capturedData.title.trim().length === 0) {
      toast.error('标题为空')
      return
    }
    if (!capturedData.slug || capturedData.slug.trim().length === 0) {
      toast.error('路径为空')
      return
    }
    const postSlugCheck = validatePostSlug(capturedData.slug)
    if (postSlugCheck.error || !postSlugCheck.normalized) {
      toast.error(postSlugCheck.error || '路径无效，请使用有效英文/数字 slug')
      return
    }
    if (!capturedCategoryId) {
      toast.error('请选择分类')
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
        ((await postsApi.getById(id)) as { contentFormat?: string })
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
      slug: postSlugCheck.normalized,
      categoryId: capturedCategoryId,
      summary: capturedData.summary?.trim() || null,
      pin: capturedData.pin || null,
      draftId: serverDraft.draftId.value,
      draftVersion: serverDraft.lastSavedVersion.value || undefined,
      contentFormat: capturedData.contentFormat,
      content: isRichFormat(capturedData.contentFormat)
        ? capturedData.content
        : undefined,
    }

    if (actualRefId.value) {
      if (!isString(actualRefId.value)) return
      const result = await postsApi.update(actualRefId.value, payload)
      const editedDuringSubmit =
        serverDraft.getCurrentSnapshot() !== submitSnapshot
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = result.images || []
        if (result.slug) data.slug = result.slug
        if ((result as any).created) data.created = (result as any).created
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        if ((result as any).draftPublishConflict) {
          toast.warning('修改已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('修改成功')
        }
      }
    } else {
      const result = await postsApi.create(payload)
      const editedDuringSubmit =
        serverDraft.getCurrentSnapshot() !== submitSnapshot
      data.id = result.id
      serverDraft.bindRefId(result.id)
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = result.images || []
        if (result.slug) data.slug = result.slug
        if ((result as any).created) data.created = (result as any).created
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        await router.replace({ query: { id: result.id } })
        if ((result as any).draftPublishConflict) {
          toast.warning('文章已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('发布成功')
        }
      }
    }
  }

  const handleOpenDrawer = () => {
    drawerShow.value = true
    if (postListState.loading.value) {
      postListState.fetchNext()
    }
  }

  const handleFetchNext = (e: Event) => {
    const currentTarget = e.currentTarget as HTMLElement
    if (
      currentTarget.scrollTop + currentTarget.offsetHeight + 10 >=
      currentTarget.scrollHeight
    ) {
      postListState.fetchNext()
    }
  }

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeyDown)
    postListState.refresh()
  })

  setHeaderClass('pt-1')
  watchEffect(() => {
    setTitle(isEditing.value ? '修改文章' : '撰写新文章')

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
              const { title, slug, ...rest } = meta
              data.title = title ?? data.title
              data.slug = slug ?? data.slug
              data.meta = { ...rest }
            }}
          />
        )}
        {!isMobile.value && <HeaderPreviewButton data={data} />}
        <HeaderActionButton
          icon={<SlidersHIcon />}
          name="文章设置"
          onClick={handleOpenDrawer}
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
          const slugCheck = validatePostSlug(data.slug)
          return (
            <SlugInput
              prefix={`${WEB_URL.replace(/\/+$/, '')}/posts/${encodeURIComponent(category.value.slug || '')}/`}
              value={data.slug}
              copyValue={
                category.value.slug && slugCheck.normalized && !slugCheck.error
                  ? buildExternalUrl(
                      WEB_URL,
                      buildPostPublicPath(
                        category.value.slug,
                        slugCheck.normalized,
                      ),
                    )
                  : undefined
              }
              errorText={slugCheck.error}
              hintText={slugCheck.hint}
              onChange={(v) => {
                data.slug = v
              }}
              placeholder="slug"
            >
              {(!data.title || !data.slug) && hasMarkdownContent(data.text) && (
                <AiHelperButton reactiveData={data} />
              )}
            </SlugInput>
          )
        }}
      />

      <TextBaseDrawer
        title="文章设定"
        show={drawerShow.value}
        scope="post"
        onUpdateShow={(s) => {
          drawerShow.value = s
        }}
        data={data}
      >
        <SectionTitle icon={FolderIcon}>分类与标签</SectionTitle>

        <FormField label="分类" required>
          <NSelect
            placeholder="请选择分类"
            options={
              categoryStore.data.value?.map((i) => ({
                label: i.name,
                value: i.id,
              })) || []
            }
            value={data.categoryId}
            onUpdateValue={(v) => {
              data.categoryId = v
            }}
          />
        </FormField>

        <FormField label="标签">
          <NDynamicTags
            value={data.tags}
            onUpdateValue={(e) => {
              data.tags.length = 0
              data.tags.push(...e)
            }}
          >
            {{
              input({ submit }) {
                const Component = defineComponent({
                  setup() {
                    const tagsRef = ref([] as SelectMixedOption[])
                    const loading = ref(false)
                    const value = ref('')
                    const selectRef = ref()
                    onMounted(async () => {
                      loading.value = true
                      if (selectRef.value) {
                        selectRef.value.$el.querySelector('input').focus()
                      }
                      const tagData = await categoriesApi.getList({
                        type: 'Tag',
                      })
                      tagsRef.value = tagData.map((i) => ({
                        label: `${i.name} (${i.count})`,
                        value: i.name,
                        key: i.name,
                      }))
                      loading.value = false
                    })
                    return () => (
                      <NSelect
                        ref={selectRef}
                        size={'small'}
                        value={value.value}
                        clearable
                        loading={loading.value}
                        filterable
                        tag
                        options={tagsRef.value}
                        onUpdateValue={(e) => {
                          void (value.value = e)
                          submit(e)
                        }}
                      />
                    )
                  },
                })
                return <Component />
              },
            }}
          </NDynamicTags>
        </FormField>

        <FormField label="关联阅读">
          <NSelect
            maxTagCount={3}
            multiple
            options={postListState.datalist.value.map((i) => ({
              label: i.title,
              value: i.id,
            }))}
            loading={postListState.loading.value}
            filterable
            placeholder="搜索标题"
            value={data.relatedId}
            onUpdateValue={(val) => {
              data.relatedId = val
            }}
            onScroll={handleFetchNext}
          />
        </FormField>

        <FormField label="摘要">
          <NInput
            type="textarea"
            placeholder="请输入摘要（可选）"
            value={data.summary}
            rows={3}
            autosize={{ minRows: 3 }}
            onUpdateValue={(v) => void (data.summary = v)}
          />
        </FormField>

        <SectionTitle>发布选项</SectionTitle>

        <SwitchRow
          label="版权注明"
          description="在文章底部显示版权信息"
          modelValue={data.copyright}
          onUpdate={(e) => void (data.copyright = e)}
        />

        <SwitchRow
          label="置顶"
          description="在文章列表中优先显示"
          modelValue={!!data.pin}
          onUpdate={(e) => {
            if (!e) {
              data.pin = null
              data.pinOrder = 0
            } else {
              if (!data.pin) {
                data.pin = new Date().toISOString()
              }
              data.pinOrder = data.pinOrder || 1
            }
          }}
        />

        {data.pin && (
          <div class="mb-4 ml-4 border-l-2 border-neutral-200 pl-4 dark:border-neutral-700">
            <FormField label="置顶顺序">
              <NInputNumber
                class="w-full"
                value={data.pinOrder}
                onUpdateValue={(e) => void (data.pinOrder = e || 1)}
                min={1}
                placeholder="数字越大越靠前"
              />
            </FormField>
          </div>
        )}

        <SwitchRow
          label="发布状态"
          modelValue={data.isPublished}
          onUpdate={(e) => void (data.isPublished = e)}
          checkedText="已发布"
          uncheckedText="草稿"
        />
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

export default PostWriteView
