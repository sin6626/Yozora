/**
 * WriteEditor facade
 * 根据 contentFormat 分发：plate → PlateWriteEditor（Suzuri），lexical → 只读提示，其余 → MarkdownWriteEditor
 */
import { NAlert } from 'naive-ui'
import { defineComponent } from 'vue'
import type { SuzuriEnvelope } from '@suzuri/editor/schema'
import type { PropType, VNode } from 'vue'
import type { ContentFormat } from '~/shared/types/base'
import type { WriteEditorVariant } from './types'

import { lexicalPlainText } from '~/utils/plate-text'

import { editorBaseProps } from '../universal/props'
import { MarkdownWriteEditor } from './MarkdownWriteEditor'
import { PlateWriteEditor } from './PlateWriteEditor'
import { WriteEditorBase } from './WriteEditorBase'

export { MarkdownWriteEditor } from './MarkdownWriteEditor'
export { PlateWriteEditor } from './PlateWriteEditor'
export { WriteEditorBase } from './WriteEditorBase'
export type { WriteEditorVariant } from './types'

export const WriteEditor = defineComponent({
  name: 'WriteEditor',
  props: {
    ...editorBaseProps,
    loading: {
      type: Boolean,
      required: true,
    },
    title: {
      type: String,
      required: true,
    },
    onTitleChange: {
      type: Function as PropType<(value: string) => void>,
      required: true,
    },
    titlePlaceholder: {
      type: String,
      default: '输入标题...',
    },
    subtitleSlot: {
      type: [Object, Function] as PropType<VNode | (() => VNode)>,
    },
    autoFocus: {
      type: [String, Boolean] as PropType<'title' | 'content' | false>,
      default: false,
    },
    contentFormat: {
      type: String as PropType<ContentFormat>,
      default: 'markdown',
    },
    onContentFormatChange: {
      type: Function as PropType<(value: ContentFormat) => void>,
    },
    richContent: {
      type: Object as PropType<SuzuriEnvelope | Record<string, unknown>>,
    },
    onRichContentChange: {
      type: Function as PropType<(value: SuzuriEnvelope) => void>,
    },
    variant: {
      type: String as PropType<WriteEditorVariant>,
      default: 'post',
    },
  },
  setup(props) {
    return () => {
      if (props.contentFormat === 'plate') {
        return (
          <PlateWriteEditor
            loading={props.loading}
            title={props.title}
            onTitleChange={props.onTitleChange}
            titlePlaceholder={props.titlePlaceholder}
            subtitleSlot={props.subtitleSlot}
            autoFocus={props.autoFocus}
            contentFormat={props.contentFormat}
            onContentFormatChange={props.onContentFormatChange}
            richContent={props.richContent as SuzuriEnvelope | undefined}
            onRichContentChange={props.onRichContentChange}
            onTextChange={props.onChange}
            saveConfirmFn={props.saveConfirmFn}
            variant={props.variant}
          />
        )
      }
      if (props.contentFormat === 'lexical') {
        const fallbackText =
          props.text ||
          (props.richContent
            ? lexicalPlainText(JSON.stringify(props.richContent))
            : '')
        return (
          <WriteEditorBase
            loading={props.loading}
            title={props.title}
            onTitleChange={() => {}}
            titlePlaceholder={props.titlePlaceholder}
            subtitleSlot={props.subtitleSlot}
            contentFormat={props.contentFormat}
            hasContent={true}
          >
            <div class="space-y-4">
              <NAlert
                type="warning"
                title="旧版 Lexical 富文本，后台已不能编辑"
                data-testid="lexical-legacy-notice"
              >
                旧版编辑器已移除，当前内容仅作只读展示，也不会自动保存；如需继续编辑，请先通过迁移脚本转为新编辑器（Suzuri）格式。
              </NAlert>
              <pre
                class="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-neutral-200 bg-neutral-50 p-4 font-mono text-sm leading-relaxed text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
                data-testid="lexical-readonly-text"
              >
                {fallbackText || '（无纯文本预览）'}
              </pre>
            </div>
          </WriteEditorBase>
        )
      }

      return (
        <MarkdownWriteEditor
          loading={props.loading}
          title={props.title}
          onTitleChange={props.onTitleChange}
          titlePlaceholder={props.titlePlaceholder}
          subtitleSlot={props.subtitleSlot}
          autoFocus={props.autoFocus}
          text={props.text}
          onChange={props.onChange}
          renderMode={props.renderMode}
          unSaveConfirm={props.unSaveConfirm}
          saveConfirmFn={props.saveConfirmFn}
          contentFormat={props.contentFormat}
          onContentFormatChange={props.onContentFormatChange}
        />
      )
    }
  },
})
