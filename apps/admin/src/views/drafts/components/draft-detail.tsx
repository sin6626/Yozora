import { defineComponent } from 'vue'
import type { DraftModel } from '~/models/draft'
import type { PropType } from 'vue'

import { DraftDetailBase } from './draft-detail-base'
import { diffSides } from './draft-versions'
import { MarkdownDiffPanel } from './markdown-diff-panel'

export const DraftDetail = defineComponent({
  name: 'DraftDetail',
  props: {
    draft: {
      type: Object as PropType<DraftModel>,
      required: true,
    },
    isMobile: {
      type: Boolean,
      default: false,
    },
    onBack: {
      type: Function as PropType<() => void>,
    },
    onDelete: {
      type: Function as PropType<(id: string) => void>,
      required: true,
    },
  },
  setup(props) {
    // 每个版本按各自格式投影成文本对比
    return () => (
      <DraftDetailBase
        draft={props.draft}
        isMobile={props.isMobile}
        onBack={props.onBack}
        onDelete={props.onDelete}
        diffContent={(slotProps) => {
          const sides = diffSides(slotProps.selected, slotProps.current)
          return (
            <MarkdownDiffPanel
              oldText={sides.oldText}
              newText={sides.newText}
              oldVersion={slotProps.selectedVersion}
              newVersion={slotProps.currentVersion}
            />
          )
        }}
      />
    )
  },
})
