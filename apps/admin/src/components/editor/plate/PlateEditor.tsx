import type {
  SuzuriAudioUploadHandler,
  SuzuriExcalidrawEditorRenderer,
  SuzuriExcalidrawSaveHandler,
  SuzuriHeadingLevel,
  SuzuriLinkCardResolver,
  SuzuriLivePhotoDownloadHandler,
  SuzuriLivePhotoUploadHandler,
  SuzuriNotifyHandler,
  SuzuriPlaceholders,
  SuzuriToolbarVariant,
  SuzuriUploadHandler,
  SuzuriVideoUploadHandler,
} from '@suzuri/editor/react'
import type {
  SuzuriAiDialogueParticipants,
  SuzuriDocumentInput,
  SuzuriEnvelope,
} from '@suzuri/editor/schema'
import type { PropType } from 'vue'
import type { Root } from 'react-dom/client'

import { SuzuriEditor } from '@suzuri/editor/react'
import { toMarkdown } from '@suzuri/editor/schema'
import { createElement, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import type { PlateInitialValue } from './initial-value'

import { prepareInitialValue } from './initial-value'
import { DEFAULT_AI_DIALOGUE_PARTICIPANTS } from '../../../../../../shared/ai-dialogue-participants'
import { consumeRecentHttpErrorToast } from '~/utils/request'
import { hasMarkdownContent } from '~/utils/rich-content'

import '@fontsource-variable/noto-serif-sc'
import './plate-editor.css'

const LazyExcalidrawModal = lazy(() => import('./ExcalidrawModal'))

const defaultHeadingPlaceholder = (level: SuzuriHeadingLevel) => `标题 ${level}`

export const DEFAULT_SUZURI_PLACEHOLDERS = {
  paragraph: '输入 / 打开命令菜单…',
  heading: defaultHeadingPlaceholder,
  caption: '添加图片说明…',
} satisfies Required<SuzuriPlaceholders>

export function resolveSuzuriPlaceholders(
  placeholder?: string,
  placeholders?: SuzuriPlaceholders,
): SuzuriPlaceholders {
  return {
    paragraph:
      placeholders?.paragraph ??
      placeholder ??
      DEFAULT_SUZURI_PLACEHOLDERS.paragraph,
    heading: placeholders?.heading ?? DEFAULT_SUZURI_PLACEHOLDERS.heading,
    caption: placeholders?.caption ?? DEFAULT_SUZURI_PLACEHOLDERS.caption,
  }
}

const handleSuzuriNotify: SuzuriNotifyHandler = ({ type, message }) => {
  if (type === 'error' && consumeRecentHttpErrorToast(message)) {
    return
  }
  toast[type](message)
}

const defaultExcalidrawRenderer: SuzuriExcalidrawEditorRenderer = (ctx) =>
  createElement(
    Suspense,
    {
      fallback: createElement(
        'div',
        {
          style: {
            display: 'flex',
            height: '420px',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '14px',
            opacity: 0.7,
          },
        },
        '正在加载白板画布…',
      ),
    },
    createElement(LazyExcalidrawModal, ctx),
  )

// Vue 挂 React 的 Suzuri（Plate 54）编辑器，仿 rich/RichEditor.tsx：props 变了重新 render，
// 内容变化回传带 schema 身份的信封和它的 Markdown 投影（Core 保存时会按同样规则重新生成 text）。
// 换 documentKey 会重建编辑器并清空撤销历史。深浅色跟着 <html class="dark">（Suzuri 的变量认 .dark 祖先）。
// 初值先经 prepareInitialValue：占位链接等不合法的链接降成文字再打开并提示，修不好就只读显示原文，不让编辑器初始化时抛错。
export const PlateEditor = defineComponent({
  props: {
    initialValue: [String, Object, Array] as PropType<SuzuriDocumentInput>,
    documentKey: { type: String, default: 'default' },
    placeholder: String,
    placeholders: Object as PropType<SuzuriPlaceholders>,
    aiDialogueParticipants: Object as PropType<SuzuriAiDialogueParticipants>,
    variant: {
      type: String as PropType<'article' | 'note'>,
      default: 'article',
    },
    surface: {
      type: String as PropType<'solid' | 'transparent'>,
      default: 'transparent',
    },
    stickyToolbar: {
      type: Boolean,
      default: false,
    },
    toolbarVariant: {
      type: String as PropType<SuzuriToolbarVariant>,
      default: 'card',
    },
    readOnly: Boolean,
    onUploadImage: Function as PropType<SuzuriUploadHandler>,
    onUploadLivePhoto: Function as PropType<SuzuriLivePhotoUploadHandler>,
    onDownloadLivePhoto: Function as PropType<SuzuriLivePhotoDownloadHandler>,
    onUploadVideo: Function as PropType<SuzuriVideoUploadHandler>,
    onUploadAudio: Function as PropType<SuzuriAudioUploadHandler>,
    onSaveExcalidraw: Function as PropType<SuzuriExcalidrawSaveHandler>,
    onResolveLinkCard: Function as PropType<SuzuriLinkCardResolver>,
    renderExcalidrawEditor: Function as PropType<SuzuriExcalidrawEditorRenderer>,
  },
  emits: {
    change: (_envelope: SuzuriEnvelope) => true,
    textChange: (_text: string) => true,
  },
  setup(props, { emit, expose }) {
    const container = ref<HTMLDivElement>()
    let root: Root | null = null
    let unmounting = false
    const prepared = ref<PlateInitialValue>({ status: 'ok', value: undefined })

    const render = () => {
      prepared.value = prepareInitialValue(props.initialValue)
      const initial = prepared.value
      if (initial.status === 'invalid') {
        root?.render(
          createElement('pre', { className: 'plate-editor-raw' }, initial.text),
        )
        return
      }
      const resolvedPlaceholders = resolveSuzuriPlaceholders(
        props.placeholder,
        props.placeholders,
      )
      root?.render(
        createElement(SuzuriEditor, {
          initialValue: initial.value,
          documentKey: props.documentKey,
          placeholder: props.placeholder ?? resolvedPlaceholders.paragraph,
          placeholders: resolvedPlaceholders,
          aiDialogueParticipants:
            props.aiDialogueParticipants ?? DEFAULT_AI_DIALOGUE_PARTICIPANTS,
          font: props.variant === 'note' ? 'serif' : 'sans',
          variant: 'default',
          surface: props.surface,
          stickyToolbar: props.stickyToolbar,
          toolbarVariant: props.toolbarVariant,
          readOnly: props.readOnly,
          onUploadImage: props.onUploadImage,
          onUploadLivePhoto: props.onUploadLivePhoto,
          onDownloadLivePhoto: props.onDownloadLivePhoto,
          onUploadVideo: props.onUploadVideo,
          onUploadAudio: props.onUploadAudio,
          onSaveExcalidraw: props.onSaveExcalidraw,
          onResolveLinkCard: props.onResolveLinkCard,
          onNotify: handleSuzuriNotify,
          renderExcalidrawEditor:
            props.renderExcalidrawEditor ?? defaultExcalidrawRenderer,
          onChange: ({ envelope }) => {
            if (unmounting) return
            emit('change', envelope)
            const markdown = toMarkdown(envelope)
            if (markdown.ok) {
              const projected = markdown.markdown.trim()
              emit('textChange', hasMarkdownContent(projected) ? projected : '')
            }
          },
        }),
      )
    }

    onMounted(() => {
      root = createRoot(container.value!)
      render()
      watch(
        () => [
          props.documentKey,
          props.placeholder,
          props.placeholders,
          props.aiDialogueParticipants,
          props.variant,
          props.surface,
          props.stickyToolbar,
          props.toolbarVariant,
          props.readOnly,
          props.onUploadImage,
          props.onUploadLivePhoto,
          props.onDownloadLivePhoto,
          props.onUploadVideo,
          props.onUploadAudio,
          props.onSaveExcalidraw,
          props.onResolveLinkCard,
          props.renderExcalidrawEditor,
        ],
        render,
      )
    })

    onBeforeUnmount(() => {
      unmounting = true
      root?.unmount()
      root = null
    })

    expose({
      focus: () =>
        container.value
          ?.querySelector<HTMLElement>('[contenteditable="true"]')
          ?.focus(),
    })

    const notice = () => {
      const initial = prepared.value
      if (initial.status === 'repaired') {
        return `有 ${initial.links.length} 个链接地址还没填好（${initial.links.map((url) => url || '空地址').join('、')}），已改成普通文字打开。原稿没有改动，编辑后按新内容保存；需要链接请重新添加。`
      }
      if (initial.status === 'invalid') {
        return `这份正文不符合编辑器格式，只能只读查看，不会自动保存覆盖：${initial.error}`
      }
      return null
    }

    return () => (
      <div class="h-full w-full">
        {notice() && (
          <div
            class={[
              'plate-editor-notice',
              prepared.value.status === 'invalid' && 'is-error',
            ]}
            role={prepared.value.status === 'invalid' ? 'alert' : 'status'}
          >
            {notice()}
          </div>
        )}
        <div
          class={[
            'plate-editor h-full w-full',
            props.variant === 'note' && 'plate-editor-note',
          ]}
          ref={container}
        />
      </div>
    )
  },
})
