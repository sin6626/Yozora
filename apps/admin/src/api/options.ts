import type { FormDSL } from '~/components/config-form/types'

import { request } from '~/utils/request'

export interface SystemOptions {
  [key: string]: any
}

interface UrlOptions {
  webUrl: string
  adminUrl: string
  serverUrl: string
  wsUrl: string
}

export interface EmailTemplateResponse {
  template: string
  props: any
}

export type NotebookConfigStatus = 'empty' | 'partial' | 'configured'

/** GET/PATCH /options/notebook 的脱敏视图（不含密钥明文） */
export interface NotebookOptionsView {
  repo: string
  ref: string
  tokenConfigured: boolean
  tokenMasked: string
  webhookSecretConfigured: boolean
  webhookSecretMasked: string
  status: NotebookConfigStatus
  updatedAt: string | null
}

/** 三态：不传 = 保持；非空 = 替换；clear* = 清空 */
export interface UpdateNotebookOptionsPayload {
  repo?: string
  ref?: string
  token?: string
  clearToken?: boolean
  webhookSecret?: string
  clearWebhookSecret?: boolean
}

export interface TestNotebookConnectionPayload {
  repo?: string
  ref?: string
  token?: string
  clearToken?: boolean
}

export type NotebookTestErrorCode =
  | 'missing_repo'
  | 'invalid_repo'
  | 'invalid_ref'
  | 'missing_token'
  | 'auth_failed'
  | 'permission_denied'
  | 'not_found'
  | 'redirect_blocked'
  | 'timeout'
  | 'network_error'
  | 'invalid_json'
  | 'invalid_schema'

export type TestNotebookConnectionResult =
  | {
      ok: true
      repo: string
      ref: string
      entryCount: number
      authorName?: string
      generatedAt: string
      latencyMs: number
    }
  | {
      ok: false
      code: NotebookTestErrorCode
      message: string
      latencyMs?: number
    }

export type YuujinchouConfigStatus = NotebookConfigStatus
export type YuujinchouOptionsView = NotebookOptionsView
export type UpdateYuujinchouOptionsPayload = UpdateNotebookOptionsPayload
export type TestYuujinchouConnectionPayload = TestNotebookConnectionPayload
export type YuujinchouTestErrorCode = NotebookTestErrorCode

export type TestYuujinchouConnectionResult =
  | {
      ok: true
      repo: string
      ref: string
      characterCount: number
      publicCount: number
      lockedCount: number
      generatedAt: string
      latencyMs: number
    }
  | {
      ok: false
      code: YuujinchouTestErrorCode
      message: string
      latencyMs?: number
    }

export const optionsApi = {
  // 获取所有配置
  getAll: () => request.get<SystemOptions>('/options'),

  // 获取指定配置（后端直接返回配置对象）
  get: <T = any>(key: string) => request.get<T>(`/options/${key}`),

  // 获取 URL 配置。Core 把这个对象包在 { data: … } 里，request 只解包数组，这里自己拆（检查 scripts/verify-admin-oauth-callback.mjs）
  getUrl: async () => {
    const res = await request.get<UrlOptions | { data: UrlOptions }>('/options/url')
    return 'data' in res ? res.data : res
  },

  // 更新指定配置
  patch: (key: string, data: any) =>
    request.patch<void>(`/options/${key}`, { data }),

  // 小本子数据源：专属读写口，密钥只回脱敏摘要
  getNotebook: () => request.get<NotebookOptionsView>('/options/notebook'),

  updateNotebook: (data: UpdateNotebookOptionsPayload) =>
    request.patch<NotebookOptionsView>('/options/notebook', { data }),

  testNotebookConnection: (data: TestNotebookConnectionPayload) =>
    request.post<TestNotebookConnectionResult>('/options/notebook/test', {
      data,
    }),

  // 友人帐数据源：专属读写口，密钥只回脱敏摘要
  getYuujinchou: () => request.get<YuujinchouOptionsView>('/options/yuujinchou'),

  updateYuujinchou: (data: UpdateYuujinchouOptionsPayload) =>
    request.patch<YuujinchouOptionsView>('/options/yuujinchou', { data }),

  testYuujinchouConnection: (data: TestYuujinchouConnectionPayload) =>
    request.post<TestYuujinchouConnectionResult>('/options/yuujinchou/test', {
      data,
    }),

  // 获取表单 DSL Schema
  getFormSchema: () => request.get<FormDSL>('/config/form-schema'),

  // 获取邮件模板
  getEmailTemplate: (params: { type: string }) =>
    request.get<EmailTemplateResponse>('/options/email/template', {
      params,
      bypassTransform: true,
    }),

  // 更新邮件模板
  updateEmailTemplate: (params: { type: string }, data: { source: string }) =>
    request.put<void>('/options/email/template', { params, data }),

  // 删除邮件模板
  deleteEmailTemplate: (params: { type: string }) =>
    request.delete<void>('/options/email/template', { params }),
}
