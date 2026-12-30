import { NButton, NModal, NSpace } from 'naive-ui'
import { defineComponent } from 'vue'
import type { PropType } from 'vue'

export const DraftLoadErrorModal = defineComponent({
  name: 'DraftLoadErrorModal',
  props: {
    show: {
      type: Boolean,
      required: true,
    },
    error: {
      type: String as PropType<string | null>,
      default: null,
    },
    onRetry: {
      type: Function as PropType<() => void>,
      required: true,
    },
    onStartFresh: {
      type: Function as PropType<() => void>,
      required: true,
    },
  },
  setup(props) {
    return () => (
      <NModal
        show={props.show}
        maskClosable={false}
        closeOnEsc={false}
        transformOrigin="center"
      >
        <div
          class="w-[460px] max-w-[90vw] rounded-xl bg-white p-6 shadow-xl dark:bg-neutral-900"
          role="alertdialog"
          aria-modal="true"
        >
          <h2 class="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            草稿加载失败
          </h2>
          <p class="mt-2 text-sm text-neutral-600 dark:text-neutral-300">
            {props.error ||
              '无法读取指定草稿，已暂停自动保存以防止覆盖原草稿。'}
          </p>
          <div class="mt-5 flex justify-end">
            <NSpace>
              <NButton onClick={props.onStartFresh}>新建空白草稿</NButton>
              <NButton type="primary" onClick={props.onRetry}>
                重新加载草稿
              </NButton>
            </NSpace>
          </div>
        </div>
      </NModal>
    )
  },
})
