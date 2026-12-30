import { ofetch } from 'ofetch'
import { toast } from 'vue-sonner'
import type { FetchOptions, FetchResponse } from 'ofetch'

import { simpleCamelcaseKeys } from '@mx-space/api-client'

import { API_URL } from '~/constants/env'

import { router } from '../router/router'
import { uuid } from './index'

export class SystemError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
  ) {
    super(message)
    this.name = 'SystemError'
  }
}

export class BusinessError extends Error {
  constructor(
    message: string | string[],
    public statusCode: number,
    public data?: unknown,
  ) {
    super(Array.isArray(message) ? message.join(', ') : message)
    this.name = 'BusinessError'
  }
}

const _uuid = uuid()

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000

export function getRequestUuid(): string {
  return _uuid
}

export function buildApiUrl(
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  baseURL: string = API_URL,
): string {
  const trimmedBase = baseURL.replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const fullPath = `${trimmedBase}${normalizedPath}`

  if (!params) return fullPath

  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value))
    }
  }
  const query = search.toString()
  if (!query) return fullPath
  return `${fullPath}${fullPath.includes('?') ? '&' : '?'}${query}`
}

export const $api = ofetch.create({
  baseURL: API_URL,
  timeout: DEFAULT_REQUEST_TIMEOUT_MS,
  credentials: 'include',

  onRequest({ options }) {
    const headers = new Headers(options.headers)
    headers.set('x-uuid', _uuid)

    // GET 请求添加时间戳防缓存
    if (options.method?.toUpperCase() === 'GET') {
      options.query = {
        ...options.query,
        t: Date.now(),
      }
    }

    options.headers = headers
  },

  onResponseError: handleResponseError,
})

export type RequestOptions<T = unknown> = Omit<FetchOptions<'json'>, 'body'> & {
  data?: T
  /** 跳过响应转换（camelCase 转换和数组解包） */
  bypassTransform?: boolean
}

/**
 * 转换响应数据
 * 1. camelCase 转换
 * 2. 解包后端包装的数组响应 { data: [...] } -> [...]
 */
export function transformResponse<T>(data: unknown, bypass?: boolean): T {
  if (bypass || !data || typeof data !== 'object') {
    return data as T
  }

  let result = simpleCamelcaseKeys(data as Record<string, unknown>)

  if (
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    'data' in result &&
    Array.isArray(result.data) &&
    Object.keys(result).length === 1
  ) {
    result = result.data
  }

  return result as T
}

export const request = {
  async get<T>(url: string, options?: RequestOptions): Promise<T> {
    const { bypassTransform, ...rest } = options || {}
    const result = await $api<unknown>(url, { method: 'GET', ...rest })
    return transformResponse<T>(result, bypassTransform)
  },

  async post<T, D = unknown>(
    url: string,
    options?: RequestOptions<D>,
  ): Promise<T> {
    const { data, bypassTransform, ...rest } = options || {}
    const result = await $api<unknown>(url, {
      method: 'POST',
      body: data as BodyInit,
      ...rest,
    })
    return transformResponse<T>(result, bypassTransform)
  },

  async put<T, D = unknown>(
    url: string,
    options?: RequestOptions<D>,
  ): Promise<T> {
    const { data, bypassTransform, ...rest } = options || {}
    const result = await $api<unknown>(url, {
      method: 'PUT',
      body: data as BodyInit,
      ...rest,
    })
    return transformResponse<T>(result, bypassTransform)
  },

  async patch<T, D = unknown>(
    url: string,
    options?: RequestOptions<D>,
  ): Promise<T> {
    const { data, bypassTransform, ...rest } = options || {}
    const result = await $api<unknown>(url, {
      method: 'PATCH',
      body: data as BodyInit,
      ...rest,
    })
    return transformResponse<T>(result, bypassTransform)
  },

  async delete<T, D = unknown>(
    url: string,
    options?: RequestOptions<D>,
  ): Promise<T> {
    const { data, bypassTransform, ...rest } = options || {}
    const result = await $api<unknown>(url, {
      method: 'DELETE',
      body: data as BodyInit,
      ...rest,
    })
    return transformResponse<T>(result, bypassTransform)
  },
}

// Alias for compatibility
export const apiClient = request

let recentHttpErrorToast: { message: string; at: number } | null = null

export function consumeRecentHttpErrorToast(message: string): boolean {
  if (!recentHttpErrorToast) return false
  const matched =
    recentHttpErrorToast.message === message &&
    Date.now() - recentHttpErrorToast.at < 1500
  if (matched) {
    recentHttpErrorToast = null
  }
  return matched
}

export function handleHttpError(
  status: number,
  data?: { message?: string | string[] },
): never {
  if (status === 401) {
    router.push(
      `/login?from=${encodeURIComponent(router.currentRoute.value.fullPath)}`,
    )
    throw new SystemError('未授权，请重新登录', 401)
  }

  if (status >= 500) {
    toast.error('服务器错误，请稍后重试')
    recentHttpErrorToast = { message: '服务器错误', at: Date.now() }
    throw new SystemError('服务器错误', status)
  }

  const rawMessage = data?.message
  const hasMessage = Array.isArray(rawMessage)
    ? rawMessage.length > 0
    : Boolean(rawMessage)
  const message = hasMessage ? rawMessage! : '请求失败'
  const displayMsg = Array.isArray(message) ? message.join(', ') : message
  toast.error(displayMsg)
  recentHttpErrorToast = { message: displayMsg, at: Date.now() }
  throw new BusinessError(message, status, data)
}

export function handleResponseError({
  response,
}: {
  response: FetchResponse<{ message?: string | string[] }>
}) {
  if (!response) {
    toast.error('网络错误')
    throw new SystemError('网络错误')
  }

  handleHttpError(response.status, response._data)
}
