import { request } from '~/utils/request'

export interface FileItem {
  name: string
  url: string
  created?: number
}

export interface UploadResponse {
  url: string
  name: string
}

export interface OrphanFile {
  id: string
  fileName: string
  fileUrl: string
  created: string
}

export interface OrphanListResponse {
  data: OrphanFile[]
  pagination: {
    currentPage: number
    totalPage: number
    size: number
    total: number
    hasNextPage: boolean
    hasPrevPage: boolean
  }
}

export interface CleanupResult {
  deletedCount: number
  totalOrphan: number
}

export interface ImageStorageOptions {
  enable?: boolean
  endpoint?: string
  bucket?: string
  region?: string
  customDomain?: string
  prefix?: string
}

export type FileUploadType = 'icon' | 'file' | 'avatar' | 'image' | 'video'

export const VIDEO_UPLOAD_TIMEOUT_MS = 300_000

export const filesApi = {
  // 按类型获取文件列表
  getByType: (type: string) => request.get<FileItem[]>(`/files/${type}`),

  // 上传文件
  upload: (file: File, type?: FileUploadType, signal?: AbortSignal) => {
    const formData = new FormData()
    formData.append('file', file)
    const timeout = type === 'video' ? VIDEO_UPLOAD_TIMEOUT_MS : undefined

    let uploadSignal = signal
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    let cleanupAbort: (() => void) | undefined

    if (signal && timeout) {
      const controller = new AbortController()
      const onAbort = () => controller.abort(signal.reason)
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
        cleanupAbort = () => signal.removeEventListener('abort', onAbort)
        timeoutId = setTimeout(() => {
          const error = new Error('视频上传超时，请检查网络后重试')
          error.name = 'TimeoutError'
          controller.abort(error)
        }, timeout)
      }
      uploadSignal = controller.signal
    }

    return request
      .post<UploadResponse>('/files/upload', {
        data: formData,
        signal: uploadSignal,
        ...(timeout !== undefined ? { timeout } : {}),
        ...(import.meta.env.DEV
          ? {
              onResponse: ({ response, options }) => {
                const headers = new Headers(options.headers)
                console.debug('[files/upload]', {
                  method: 'POST',
                  url: '/files/upload',
                  statusCode: response.status,
                  headers: {
                    'content-type':
                      headers.get('content-type') ?? 'multipart/form-data',
                  },
                  params: {
                    type,
                    name: file.name,
                    size: file.size,
                    mime: file.type,
                  },
                  response: {
                    name: response._data?.name,
                    uploaded: response.ok,
                  },
                })
              },
            }
          : {}),
        params: type ? { type } : undefined,
      })
      .finally(() => {
        if (timeoutId !== undefined) clearTimeout(timeoutId)
        cleanupAbort?.()
      })
  },

  // 更新已有文件（覆盖内容，保持文件名不变）
  update: (type: string, name: string, file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return request.put<UploadResponse>(`/files/${type}/${name}`, {
      data: formData,
    })
  },

  // 按类型和名称删除文件
  deleteByTypeAndName: (type: string, name: string) =>
    request.delete<void>(`/files/${type}/${name}`),

  // 重命名文件
  rename: (type: string, name: string, newName: string) =>
    request.patch<void>(`/files/${type}/${name}/rename`, {
      data: { name: newName },
    }),

  // 孤儿图片相关
  orphans: {
    // 获取孤儿文件列表
    list: (page = 1, size = 24) =>
      request.get<OrphanListResponse>('/files/orphans/list', {
        query: { page, size },
      }),

    // 获取孤儿文件数量
    count: () => request.get<{ count: number }>('/files/orphans/count'),

    // 清理孤儿文件
    cleanup: (maxAgeMinutes = 60) =>
      request.post<CleanupResult>('/files/orphans/cleanup', {
        query: { maxAgeMinutes },
      }),

    // 批量删除孤儿文件
    batchDelete: (options: { ids: string[] } | { all: true }) =>
      request.delete<{ deletedCount: number }>('/files/orphans/batch', {
        data: options,
      }),
  },
}
