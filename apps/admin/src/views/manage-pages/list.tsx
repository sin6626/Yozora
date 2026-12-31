import {
  Plus as AddIcon,
  ExternalLink,
  FileText,
  GripVertical,
  Pencil,
  Trash2,
} from 'lucide-vue-next'
import { NButton, NPopconfirm } from 'naive-ui'
import Sortable from 'sortablejs'
import { defineComponent, onBeforeUnmount, ref, watchEffect } from 'vue'
import { RouterLink } from 'vue-router'
import { toast } from 'vue-sonner'
import type { PageModel } from '~/models/page'
import type { PropType } from 'vue'

import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { watchOnce } from '@vueuse/core'

import { pagesApi } from '~/api/pages'
import { RelativeTime } from '~/components/time/relative-time'
import { WEB_URL } from '~/constants/env'
import { queryKeys } from '~/hooks/queries/keys'
import {
  buildExternalUrl,
  buildPageReorderSeq,
  fetchAllPages,
} from '~/utils/url-slug'

import { HeaderActionButton } from '../../components/button/header-action-button'
import { useLayout } from '../../layouts/content'

const PageItem = defineComponent({
  name: 'PageItem',
  props: {
    data: {
      type: Object as PropType<PageModel>,
      required: true,
    },
    onDelete: {
      type: Function as PropType<(id: string) => void>,
      required: true,
    },
  },
  setup(props) {
    return () => {
      const row = props.data
      return (
        <div class="group flex items-center gap-3 border-b border-neutral-200 px-4 py-3 transition-colors last:border-b-0 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900/50">
          <GripVertical class="drag-handle h-4 w-4 shrink-0 cursor-grab text-neutral-300 hover:text-neutral-500 active:cursor-grabbing dark:text-neutral-600 dark:hover:text-neutral-400" />

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-4">
              <RouterLink
                to={`/pages/edit?id=${row.id}`}
                class="truncate text-sm font-medium text-neutral-900 dark:text-neutral-100"
              >
                {row.title}
              </RouterLink>
            </div>
            <div class="mt-0.5 flex items-center gap-3">
              <span class="text-xs text-neutral-500 dark:text-neutral-400">
                /{row.slug}
              </span>
              {row.subtitle && (
                <span class="truncate text-xs text-neutral-400 dark:text-neutral-500">
                  {row.subtitle}
                </span>
              )}
            </div>
          </div>

          <div class="flex shrink-0 items-center">
            <RelativeTime
              time={row.created}
              class="text-xs text-neutral-400 group-hover:hidden dark:text-neutral-500"
            />
            <div class="hidden items-center gap-1 group-hover:flex">
              <RouterLink to={`/pages/edit?id=${row.id}`}>
                <NButton quaternary size="tiny" class="!px-2">
                  {{
                    icon: () => <Pencil class="h-3.5 w-3.5 text-neutral-500" />,
                  }}
                </NButton>
              </RouterLink>

              <a
                href={buildExternalUrl(WEB_URL, `/${encodeURIComponent(row.slug)}`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <NButton quaternary size="tiny" class="!px-2">
                  {{
                    icon: () => (
                      <ExternalLink class="h-3.5 w-3.5 text-neutral-500" />
                    ),
                  }}
                </NButton>
              </a>

              <NPopconfirm
                positiveText="取消"
                negativeText="删除"
                onNegativeClick={() => props.onDelete(row.id)}
              >
                {{
                  trigger: () => (
                    <NButton quaternary size="tiny" class="!px-2">
                      {{
                        icon: () => <Trash2 class="h-3.5 w-3.5 text-red-500" />,
                      }}
                    </NButton>
                  ),
                  default: () => (
                    <span class="max-w-48">确定要删除「{row.title}」？</span>
                  ),
                }}
              </NPopconfirm>
            </div>
          </div>
        </div>
      )
    }
  },
})

const EmptyState = defineComponent({
  name: 'EmptyState',
  setup() {
    return () => (
      <div class="flex flex-col items-center justify-center py-16">
        <FileText class="mb-4 h-12 w-12 text-neutral-300 dark:text-neutral-600" />
        <p class="text-sm text-neutral-500 dark:text-neutral-400">还没有页面</p>
        <RouterLink
          to="/pages/edit"
          class="mt-4 text-sm text-blue-500 hover:text-blue-600 hover:underline"
        >
          创建第一个页面
        </RouterLink>
      </div>
    )
  },
})

const reorder = (data: any[], oldIndex: number, newIndex: number) => {
  const result = Array.from(data)
  const [removed] = result.splice(oldIndex, 1)
  result.splice(newIndex, 0, removed)
  return result
}

export function createPageListController(deps: {
  getList: () => PageModel[]
  setList: (next: PageModel[]) => void
  deletePage: (id: string) => Promise<unknown>
  reorderPages: (seq: Array<{ id: string; order: number }>) => Promise<unknown>
  onDeleteSuccess: () => void
  onDeleteError: () => void
  onReorderSuccess: () => void
  onReorderError: () => void
}) {
  let pendingDelete = false
  let pendingReorder = false

  return {
    isBusy: () => pendingDelete || pendingReorder,
    isReordering: () => pendingReorder,
    async remove(id: string) {
      if (pendingDelete || pendingReorder) return false
      const prev = [...deps.getList()]
      pendingDelete = true
      deps.setList(prev.filter((item) => item.id !== id))
      try {
        await deps.deletePage(id)
        deps.onDeleteSuccess()
        return true
      } catch {
        deps.setList(prev)
        deps.onDeleteError()
        return false
      } finally {
        pendingDelete = false
      }
    },
    async move(oldIndex: number, newIndex: number) {
      if (oldIndex === newIndex) return false
      if (pendingDelete || pendingReorder) return false
      const prev = [...deps.getList()]
      const next = reorder(prev, oldIndex, newIndex)
      pendingReorder = true
      deps.setList(next)
      try {
        await deps.reorderPages(buildPageReorderSeq(next))
        deps.onReorderSuccess()
        return true
      } catch {
        deps.setList(prev)
        deps.onReorderError()
        return false
      } finally {
        pendingReorder = false
      }
    },
  }
}

export const ManagePageListView = defineComponent({
  name: 'PageList',
  setup() {
    const queryClient = useQueryClient()

    const { data: pagesData, isLoading } = useQuery({
      queryKey: queryKeys.pages.list(),
      queryFn: () =>
        fetchAllPages((page, size) =>
          pagesApi.getList({
            page,
            size,
            select: 'title subtitle _id id created modified slug order',
          }),
        ),
    })

    const data = ref<PageModel[]>([])
    const mutating = ref(false)

    watchEffect(() => {
      if (!mutating.value && Array.isArray(pagesData.value)) {
        data.value = [...pagesData.value]
      }
    })

    const deleteMutation = useMutation({
      mutationFn: (id: string) => pagesApi.delete(id),
    })

    const reorderMutation = useMutation({
      mutationFn: (seq: Array<{ id: string; order: number }>) =>
        pagesApi.reorder(seq),
    })

    const controller = createPageListController({
      getList: () => data.value,
      setList: (next) => {
        data.value = next
      },
      deletePage: async (id) => {
        mutating.value = true
        try {
          await deleteMutation.mutateAsync(id)
        } finally {
          mutating.value = false
        }
      },
      reorderPages: async (seq) => {
        mutating.value = true
        try {
          await reorderMutation.mutateAsync(seq)
        } finally {
          mutating.value = false
        }
      },
      onDeleteSuccess: () => {
        toast.success('删除成功')
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.all })
      },
      onDeleteError: () => {
        toast.error('删除失败，已恢复列表')
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.all })
      },
      onReorderSuccess: () => {
        toast.success('排序成功')
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.all })
      },
      onReorderError: () => {
        toast.error('排序保存失败，已恢复原顺序')
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.all })
      },
    })

    const handleDelete = (id: string) => {
      void controller.remove(id)
    }

    const wrapperRef = ref<HTMLDivElement>()
    let sortable: Sortable | null = null

    watchEffect(() => {
      sortable?.option('disabled', mutating.value || controller.isBusy())
    })

    watchOnce(
      () => data.value,
      () => {
        if (data.value.length === 0) return

        requestAnimationFrame(() => {
          if (!wrapperRef.value) return
          sortable = new Sortable(wrapperRef.value, {
            animation: 150,
            handle: '.drag-handle',
            ghostClass: 'opacity-50',
            chosenClass: '!bg-neutral-100 dark:!bg-neutral-800',
            onEnd(evt) {
              if (
                typeof evt.oldIndex === 'undefined' ||
                typeof evt.newIndex === 'undefined'
              )
                return
              void controller.move(evt.oldIndex, evt.newIndex)
            },
          })
        })
      },
    )

    onBeforeUnmount(() => sortable?.destroy())

    const { setActions } = useLayout()
    setActions(<HeaderActionButton to="/pages/edit" icon={<AddIcon />} />)

    return () => (
      <div class="overflow-hidden rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        {isLoading.value ? (
          <div class="flex items-center justify-center py-16">
            <span class="text-sm text-neutral-400">加载中...</span>
          </div>
        ) : data.value.length === 0 ? (
          <EmptyState />
        ) : (
          <div ref={wrapperRef}>
            {data.value.map((item) => (
              <PageItem data={item} key={item.id} onDelete={handleDelete} />
            ))}
          </div>
        )}
      </div>
    )
  },
})
