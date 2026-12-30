import {
  buildApiUrl,
  DEFAULT_REQUEST_TIMEOUT_MS,
  getRequestUuid,
  handleHttpError,
  request,
  transformResponse,
} from '~/utils/request'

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

function toAbortReason(reason: unknown): unknown {
  return reason !== undefined
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError')
}

function parseRawJson(xhr: XMLHttpRequest): { ok: boolean; value: unknown } {
  const text = typeof xhr.responseText === 'string' ? xhr.responseText : ''
  if (!text.trim()) return { ok: false, value: undefined }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, value: undefined }
  }
}

function isValidUploadResponse(data: unknown): data is UploadResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const record = data as Record<string, unknown>
  return (
    typeof record.url === 'string' &&
    record.url.trim().length > 0 &&
    typeof record.name === 'string' &&
    record.name.trim().length > 0
  )
}

export const filesApi = {
  // 按类型获取文件列表
  getByType: (type: string) => request.get<FileItem[]>(`/files/${type}`),

  // 上传文件（使用 XMLHttpRequest 支持真实上传进度与取消，其余接口沿用 ofetch）
  upload: (
    file: File,
    type?: FileUploadType,
    signal?: AbortSignal,
    onProgress?: (percent: number) => void,
  ): Promise<UploadResponse> => {
    if (signal?.aborted) {
      return Promise.reject(toAbortReason(signal.reason))
    }

    const url = buildApiUrl('/files/upload', type ? { type } : undefined)
    const formData = new FormData()
    formData.append('file', file)

    const timeoutMs =
      type === 'video'
        ? VIDEO_UPLOAD_TIMEOUT_MS
        : signal
          ? undefined
          : DEFAULT_REQUEST_TIMEOUT_MS

    const logDevUpload = (
      statusCode: number,
      responseData: unknown,
      ok: boolean,
    ) => {
      if (!import.meta.env.DEV) return
      const record =
        responseData && typeof responseData === 'object'
          ? (responseData as Record<string, unknown>)
          : undefined
      console.debug('[files/upload]', {
        statusCode,
        method: 'POST',
        url,
        params: {
          type,
          name: file.name,
          size: file.size,
          mime: file.type,
        },
        response: {
          name: typeof record?.name === 'string' ? record.name : undefined,
          uploaded: ok,
        },
      })
    }

    return new Promise<UploadResponse>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      let settled = false
      let timeoutId: ReturnType<typeof setTimeout> | undefined

      const cleanup = () => {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId)
          timeoutId = undefined
        }
        signal?.removeEventListener('abort', handleSignalAbort)
        if (xhr.upload) {
          xhr.upload.onprogress = null
        }
        xhr.onload = null
        xhr.onerror = null
        xhr.onabort = null
        xhr.ontimeout = null
      }

      const resolveOnce = (value: UploadResponse) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }

      const rejectOnce = (reason: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(reason)
      }

      const handleTimeout = () => {
        const error = new Error(
          type === 'video'
            ? '视频上传超时，请检查网络后重试'
            : '文件上传超时，请检查网络后重试',
        )
        error.name = 'TimeoutError'
        rejectOnce(error)
        xhr.abort()
      }

      const handleSignalAbort = () => {
        rejectOnce(toAbortReason(signal?.reason))
        xhr.abort()
      }

      const handleUploadProgress = (event: ProgressEvent<EventTarget>) => {
        if (settled || !onProgress) return
        if (!event.lengthComputable || !(event.total > 0)) return
        const percent = Math.max(
          0,
          Math.min(100, Math.round((event.loaded / event.total) * 100)),
        )
        onProgress(percent)
      }

      const handleNetworkError = () => {
        logDevUpload(0, undefined, false)
        rejectOnce(new Error('网络错误，文件上传失败，请检查网络连接后重试'))
      }

      const handleLoad = () => {
        if (settled) return
        const status = xhr.status
        if (status === 0) {
          handleNetworkError()
          return
        }

        const parsed = parseRawJson(xhr)
        if (status < 200 || status >= 300) {
          const rawErrorData =
            parsed.ok &&
            parsed.value &&
            typeof parsed.value === 'object' &&
            !Array.isArray(parsed.value)
              ? (parsed.value as { message?: string | string[] })
              : undefined
          logDevUpload(status, rawErrorData, false)
          try {
            handleHttpError(status, rawErrorData)
          } catch (error) {
            rejectOnce(error)
          }
          return
        }

        if (!parsed.ok) {
          logDevUpload(status, undefined, false)
          rejectOnce(new Error('上传响应格式无效'))
          return
        }

        const transformed = transformResponse<unknown>(parsed.value)
        if (!isValidUploadResponse(transformed)) {
          logDevUpload(status, transformed, false)
          rejectOnce(new Error('上传响应缺少有效的文件地址或文件名'))
          return
        }

        logDevUpload(status, transformed, true)
        resolveOnce({ url: transformed.url, name: transformed.name })
      }

      const handleXhrAbort = () => {
        const reason = signal?.aborted
          ? toAbortReason(signal.reason)
          : new DOMException('The operation was aborted.', 'AbortError')
        rejectOnce(reason)
      }

      xhr.open('POST', url, true)
      xhr.withCredentials = true
      xhr.setRequestHeader('x-uuid', getRequestUuid())

      if (xhr.upload) {
        xhr.upload.onprogress = handleUploadProgress
      }
      xhr.onload = handleLoad
      xhr.onerror = handleNetworkError
      xhr.onabort = handleXhrAbort
      xhr.ontimeout = handleTimeout

      if (signal) {
        signal.addEventListener('abort', handleSignalAbort, { once: true })
      }
      if (timeoutMs !== undefined) {
        timeoutId = setTimeout(handleTimeout, timeoutMs)
      }

      try {
        xhr.send(formData)
      } catch (error) {
        rejectOnce(error)
      }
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
