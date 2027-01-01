import type { TopicModel } from '@mx-space/api-client'
import { add } from 'date-fns'
import { isString } from 'es-toolkit/compat'
import {
  BookmarkIcon,
  MapPinIcon,
  SlidersHorizontal as SlidersHIcon,
  Send as TelegramPlaneIcon,
} from 'lucide-vue-next'
import { NButton, NDatePicker, NInput, NSelect, NSpace } from 'naive-ui'
import {
  computed,
  defineComponent,
  onBeforeMount,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  toRaw,
  watchEffect,
} from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { CreateNoteData } from '~/api/notes'
import { notesApi } from '~/api/notes'
import { topicsApi } from '~/api/topics'
import { AiHelperButton } from '~/components/ai/ai-helper'
import { HeaderActionButton } from '~/components/button/header-action-button'
import { DraftListModal } from '~/components/draft/draft-list-modal'
import { DraftLoadErrorModal } from '~/components/draft/draft-load-error-modal'
import { DraftRecoveryModal } from '~/components/draft/draft-recovery-modal'
import { DraftSaveIndicator } from '~/components/draft/draft-save-indicator'
import {
  FieldGroup,
  FormField,
  SectionTitle,
  SwitchRow,
  TextBaseDrawer,
} from '~/components/drawer/text-base-drawer'
import { pendingUploadsError } from '~/components/editor/plate/uploads'
import { WriteEditor } from '~/components/editor/write-editor'
import { SlugInput } from '~/components/editor/write-editor/slug-input'
import { GetLocationButton } from '~/components/location/get-location-button'
import { SearchLocationButton } from '~/components/location/search-button'
import { ParseContentButton } from '~/components/special-button/parse-content'
import { HeaderPreviewButton } from '~/components/special-button/preview'
import { WEB_URL } from '~/constants/env'
import { MOOD_SET, WEATHER_SET } from '~/constants/note'
import { useParsePayloadIntoData } from '~/hooks/use-parse-payload'
import { usePreferredContentFormat } from '~/hooks/use-preferred-content-format'
import { useStoreRef } from '~/hooks/use-store-ref'
import { useWriteDraft } from '~/hooks/use-write-draft'
import { useLayout } from '~/layouts/content'
import type { DraftModel } from '~/models/draft'
import { DraftRefType } from '~/models/draft'
import type { Coordinate, NoteModel } from '~/models/note'
import type { ContentFormat, WriteBaseType } from '~/shared/types/base'
import { isRichFormat, publishFormatError } from '~/shared/types/base'
import { UIStore } from '~/stores/ui'
import {
  applyEmptyFormatChange,
  emptyPlatePublishError,
  hasMarkdownContent,
} from '~/utils/rich-content'
import {
  normalizePublicAt,
  resolveNotePasswordForSubmit,
} from '~/utils/write-guards'
import {
  applyNoteDraft,
  buildNoteDraftData,
} from '~/utils/write-draft-fields'
import {
  buildExternalUrl,
  buildNotePublicPath,
  normalizeNoteSlug,
} from '~/utils/url-slug'
import { getDayOfYear } from '~/utils/time'

type NoteReactiveType = {
  slug: string
  mood: string
  weather: string
  passwordEnabled: boolean
  password: string | null
  publicAt: Date | null
  bookmark: boolean
  isPublished: boolean
  location: null | string
  coordinates: null | Coordinate
  topicId: string | null | undefined
  contentFormat: ContentFormat
  content: string
} & WriteBaseType

const useNoteTopic = () => {
  const topics = ref([] as TopicModel[])

  const fetchTopic = async () => {
    const { data } = await topicsApi.getList({ size: 50 })
    topics.value = data
  }

  return { topics, fetchTopic }
}

const NoteWriteView = defineComponent(() => {
  const defaultTitle = ref('新建日记')
  const router = useRouter()
  const uiStore = useStoreRef(UIStore)
  const { preferredContentFormat, setPreferredContentFormat } =
    usePreferredContentFormat()
  const isMobile = computed(
    () => uiStore.viewport.value.mobile || uiStore.viewport.value.pad,
  )

  const resetReactive: () => NoteReactiveType = () => ({
    text: '',
    title: '',
    slug: '',
    bookmark: false,
    mood: '',
    passwordEnabled: false,
    password: null,
    publicAt: null,
    weather: '',
    location: '',
    coordinates: null,
    allowComment: true,
    isPublished: true,
    id: undefined,
    nid: undefined,
    topicId: undefined,
    images: [],
    meta: undefined,
    created: undefined,
    contentFormat: preferredContentFormat.value,
    content: '',
  })

  const parsePayloadIntoReactiveData = (payload: NoteModel) =>
    useParsePayloadIntoData(data)(payload)
  const data = reactive<NoteReactiveType>(resetReactive())
  const nid = ref<number>()

  const applyDraft = (
    draft: DraftModel,
    target: NoteReactiveType,
    isPartial?: boolean,
  ) => {
    const res = applyNoteDraft(draft, target, isPartial)
    if (res.missingLegacyFields) {
      toast.info('该历史版本为旧快照，未包含封面/附加字段或图片，已保留当前值')
    }
  }

  const loadPublished = async (id: string) => {
    const noteData = await notesApi.getById(id, { single: true })
    if (noteData.topic) {
      topics.value.push(noteData.topic)
    }
    nid.value = noteData.nid

    const created = new Date((noteData as any).created)
    defaultTitle.value = `记录 ${created.getFullYear()} 年第 ${getDayOfYear(created)} 天`

    parsePayloadIntoReactiveData(noteData as NoteModel)
    const normalizedPublicAt = normalizePublicAt((noteData as any).publicAt)
    if (normalizedPublicAt.invalid) {
      toast.warning('原公开时间格式异常，已重置为空，请重新确认后再保存')
    }
    data.publicAt = normalizedPublicAt.value
    data.passwordEnabled =
      typeof (noteData as any).password === 'string' &&
      (noteData as any).password.trim().length > 0
    if (!data.passwordEnabled) {
      data.password = null
    }
    data.contentFormat = (noteData as any).contentFormat || 'markdown'
    data.content = (noteData as any).content || ''
  }

  const resetData = () => {
    const fresh = resetReactive()
    for (const key of Object.keys(data)) {
      if (!(key in fresh)) {
        delete (data as Record<string, unknown>)[key]
      }
    }
    Object.assign(data, fresh)
    nid.value = undefined
    const currentTime = new Date()
    defaultTitle.value = `记录 ${currentTime.getFullYear()} 年第 ${getDayOfYear(currentTime)} 天`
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
    refType: DraftRefType.Note,
    interval: 10000,
    draftLabel: '手记',
    getData: () => buildNoteDraftData(data),
    applyDraft,
    loadPublished,
    resetData,
    onTitleFallback: (title) => {
      data.title = title
    },
  })

  const loading = computed(() => !!(id.value && typeof data.id === 'undefined'))

  onBeforeMount(() => {
    if (id.value) return
    const currentTime = new Date()
    defaultTitle.value = `记录 ${currentTime.getFullYear()} 年第 ${getDayOfYear(currentTime)} 天`
  })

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
  const enablePassword = computed(() => data.passwordEnabled)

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
    ) as NoteReactiveType
    const capturedRefId = actualRefId.value

    if (!capturedData.title || capturedData.title.trim().length === 0) {
      toast.error('标题为空')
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
    const passwordCheck = resolveNotePasswordForSubmit(
      capturedData.passwordEnabled,
      capturedData.password,
    )
    if (!passwordCheck.ok) {
      toast.error(passwordCheck.error)
      drawerShow.value = true
      return
    }
    const rawSlug = (capturedData.slug ?? '').trim()
    const normalizedSlug = rawSlug ? normalizeNoteSlug(rawSlug) : undefined
    if (rawSlug && !normalizedSlug) {
      toast.error('Slug 需包含有效的英文字母或数字，或留空使用 nid 路径')
      drawerShow.value = true
      return
    }

    // 提交前现读库里的格式校验，防止覆盖旧格式内容（见 publishFormatError）
    const formatError = await publishFormatError(
      isString(actualRefId.value) ? actualRefId.value : undefined,
      capturedData.contentFormat,
      async (id) =>
        ((await notesApi.getById(id, { single: true })) as {
          contentFormat?: string
        }).contentFormat,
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

    const { passwordEnabled: _passwordEnabled, ...rawCaptured } = capturedData
    const payload = {
      ...rawCaptured,
      title: capturedData.title?.trim() || defaultTitle.value,
      // 显式传 null 表示清空已有 slug（Core 会 $unset 释放唯一索引）；非空则使用与 Core 一致的规范化结果
      slug: normalizedSlug ?? null,
      password: passwordCheck.password,
      publicAt: capturedData.publicAt
        ? (() => {
            const date = new Date(capturedData.publicAt)
            return +date - Date.now() <= 0 ? null : date
          })()
        : null,
      contentFormat: capturedData.contentFormat,
      content: isRichFormat(capturedData.contentFormat)
        ? capturedData.content
        : undefined,
    }

    const draftId = serverDraft.draftId.value
    const draftVersion = serverDraft.lastSavedVersion.value || undefined

    if (actualRefId.value) {
      if (!isString(actualRefId.value)) return
      const result = await notesApi.update(actualRefId.value, {
        ...payload,
        draftId,
        draftVersion,
      })
      const editedDuringSubmit =
        serverDraft.getCurrentSnapshot() !== submitSnapshot
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = (result as any).images || []
        data.slug = (result as any).slug ?? ''
        if ((result as any).created) {
          data.created = (result as any).created
        }
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        if ((result as any).draftPublishConflict) {
          toast.warning('修改已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('修改成功')
        }
      }
    } else {
      const result = await notesApi.create({
        ...payload,
        draftId,
        draftVersion,
      } as CreateNoteData)
      const editedDuringSubmit =
        serverDraft.getCurrentSnapshot() !== submitSnapshot
      data.id = result.id
      nid.value = result.nid
      serverDraft.bindRefId(result.id)
      if (editedDuringSubmit) {
        serverDraft.syncMemory(submitSnapshot)
        void serverDraft.saveDraft()
        toast.info('已发布上一版内容；发布期间的新修改已保留并正在保存草稿')
      } else {
        data.text = result.text
        data.images = (result as any).images || []
        data.slug = (result as any).slug ?? ''
        if ((result as any).created) {
          data.created = (result as any).created
        }
        serverDraft.syncMemory(serverDraft.getCurrentSnapshot())
        await router.replace({ query: { id: result.id } })
        if ((result as any).draftPublishConflict) {
          toast.warning('日记已发布，但检测到草稿在发布期间已有更新版本，已保留新草稿')
        } else {
          toast.success('发布成功')
        }
      }
    }
  }

  const { fetchTopic, topics } = useNoteTopic()

  const {
    setTitle,
    setHeaderClass,
    setActions,
    setContentPadding,
    setHeaderSubtitle,
  } = useLayout()

  setContentPadding(false)
  setHeaderClass('pt-1')

  watchEffect(() => {
    setTitle(isEditing.value ? '修改日记' : '撰写日记')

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
              const { title, mood, weather, ...rest } = meta
              data.title = title ?? data.title
              data.mood = mood ?? data.mood
              data.weather = weather ?? data.weather
              data.meta = { ...rest }
            }}
          />
        )}
        {!isMobile.value && <HeaderPreviewButton data={data} />}
        <HeaderActionButton
          icon={<SlidersHIcon />}
          name="日记设置"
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
        titlePlaceholder={defaultTitle.value}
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
        variant="note"
        subtitleSlot={() => {
          const publicPath = buildNotePublicPath({
            slug: data.slug,
            created: data.created,
            nid: nid.value,
            locked: data.passwordEnabled,
          })
          return (
            <div class="flex items-center gap-2 text-sm text-neutral-500">
              <span>{publicPath ? buildExternalUrl(WEB_URL, publicPath) : buildExternalUrl(WEB_URL, '/notes')}</span>
              {hasMarkdownContent(data.text) && (
                <AiHelperButton reactiveData={data} />
              )}
            </div>
          )
        }}
      />

      <TextBaseDrawer
        title="日记设定"
        data={data}
        show={drawerShow.value}
        scope="note"
        onUpdateShow={(s) => {
          drawerShow.value = s
        }}
      >
        <SectionTitle icon={BookmarkIcon}>日记信息</SectionTitle>

        <FormField
          label="Slug"
          description="用于 SEO 路径，留空则使用旧 nid 路径"
        >
          {(() => {
            const raw = data.slug.trim()
            const normalized = raw ? normalizeNoteSlug(raw) : undefined
            const date = data.created ? new Date(data.created) : new Date()
            const datePrefix = `${WEB_URL.replace(/\/+$/, '')}/notes/${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}/`
            const slugError =
              raw && !normalized
                ? '无法生成有效英文/数字 slug，保存将被拒绝（请修改或留空）'
                : undefined
            const slugHint =
              raw && normalized && normalized !== raw
                ? `保存后将规范为：${normalized}`
                : undefined
            const resolvedPath = buildNotePublicPath({
              slug: normalized,
              created: data.created,
              nid: nid.value,
              locked: data.passwordEnabled,
            })
            return (
              <SlugInput
                prefix={datePrefix}
                value={data.slug}
                copyValue={
                  resolvedPath ? buildExternalUrl(WEB_URL, resolvedPath) : undefined
                }
                errorText={slugError}
                hintText={slugHint}
                onChange={(value) => {
                  data.slug = value
                }}
                placeholder="note-slug"
              />
            )
          })()}
        </FormField>

        <div class="grid grid-cols-2 gap-3">
          <FormField label="心情" required>
            <NSelect
              clearable
              value={data.mood}
              filterable
              tag
              options={MOOD_SET.map((i) => ({ label: i, value: i }))}
              onUpdateValue={(e) => void (data.mood = e)}
              placeholder="选择心情"
            />
          </FormField>
          <FormField label="天气" required>
            <NSelect
              clearable
              value={data.weather}
              filterable
              tag
              options={WEATHER_SET.map((i) => ({ label: i, value: i }))}
              onUpdateValue={(e) => void (data.weather = e)}
              placeholder="选择天气"
            />
          </FormField>
        </div>

        <FormField label="专栏">
          <NSelect
            clearable
            options={topics.value.map((topic) => ({
              label: topic.name,
              value: topic.id!,
              key: topic.id,
            }))}
            value={data.topicId}
            onUpdateValue={(value) => {
              data.topicId = value
            }}
            onFocus={() => {
              fetchTopic()
            }}
            placeholder="选择专栏"
          />
        </FormField>

        <SectionTitle icon={MapPinIcon}>位置信息</SectionTitle>

        <div class="mb-4 flex items-center gap-2">
          <GetLocationButton
            onChange={(amap, coordinates) => {
              data.location = amap.formattedAddress
              data.coordinates = {
                longitude: coordinates[0],
                latitude: coordinates[1],
              }
            }}
          />
          <SearchLocationButton
            placeholder={data.location}
            onChange={(locationName, coo) => {
              data.location = locationName
              data.coordinates = coo
            }}
          />
          <NButton
            size="tiny"
            disabled={!data.location}
            onClick={() => {
              data.location = ''
              data.coordinates = null
            }}
          >
            清除
          </NButton>
        </div>

        {(data.location || data.coordinates) && (
          <FieldGroup>
            {data.location && (
              <div class="text-sm text-neutral-600 dark:text-neutral-300">
                {data.location}
              </div>
            )}
            {data.coordinates && (
              <div class="mt-1 text-xs text-neutral-400">
                {data.coordinates.longitude.toFixed(6)},{' '}
                {data.coordinates.latitude.toFixed(6)}
              </div>
            )}
          </FieldGroup>
        )}

        <SectionTitle>隐私与发布</SectionTitle>

        <SwitchRow
          label="设定密码"
          description="启用后需要输入密码才能查看"
          modelValue={enablePassword.value}
          onUpdate={(e) => {
            data.passwordEnabled = e
            if (e) {
              if (data.password === null) data.password = ''
            } else {
              data.password = null
            }
          }}
        />

        {enablePassword.value && (
          <div class="mb-4 ml-4 border-l-2 border-neutral-200 pl-4 dark:border-neutral-700">
            <FormField
              label="输入密码"
              description={
                !data.password?.trim()
                  ? '请输入非空密码，或关闭上方「设定密码」开关后再发布'
                  : undefined
              }
            >
              <NInput
                placeholder="设置访问密码"
                type="password"
                status={!data.password?.trim() ? 'error' : undefined}
                value={data.password}
                inputProps={{
                  name: 'note-password',
                  autocapitalize: 'off',
                  autocomplete: 'new-password',
                }}
                onInput={(e) => void (data.password = e)}
              />
            </FormField>
          </div>
        )}

        <FormField label="公开时间" description="设置后将在指定时间自动公开">
          <NDatePicker
            class="w-full"
            type="datetime"
            isDateDisabled={(ts: number) => +new Date(ts) - Date.now() < 0}
            placeholder="选择时间"
            clearable
            value={data.publicAt ? +new Date(data.publicAt) : undefined}
            onUpdateValue={(e) => {
              data.publicAt = e ? new Date(e) : null
            }}
          >
            {{
              footer: () => {
                const date = new Date()
                return (
                  <NSpace size="small">
                    <NButton
                      size="tiny"
                      onClick={() => {
                        data.publicAt = add(date, { days: 1 })
                      }}
                    >
                      一天后
                    </NButton>
                    <NButton
                      size="tiny"
                      onClick={() => {
                        data.publicAt = add(date, { weeks: 1 })
                      }}
                    >
                      一周后
                    </NButton>
                    <NButton
                      size="tiny"
                      onClick={() => {
                        data.publicAt = add(date, { days: 14 })
                      }}
                    >
                      半个月后
                    </NButton>
                    <NButton
                      size="tiny"
                      onClick={() => {
                        data.publicAt = add(date, { months: 1 })
                      }}
                    >
                      一个月后
                    </NButton>
                  </NSpace>
                )
              },
            }}
          </NDatePicker>
        </FormField>

        <SwitchRow
          label="标记为回忆项"
          description="在回忆列表中高亮显示"
          modelValue={data.bookmark}
          onUpdate={(e) => void (data.bookmark = e)}
        />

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

export default NoteWriteView
