import type { NotebookOptionsConfig } from './configs.schema'

export const NOTEBOOK_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
export const NOTEBOOK_REF_RE = /^[A-Za-z0-9._/-]+$/
export const NOTEBOOK_SECRET_FORBIDDEN_RE = /[\s\u0000-\u001F\u007F]/

export const NOTEBOOK_REPO_MAX_LEN = 200
export const NOTEBOOK_REF_MAX_LEN = 128
export const NOTEBOOK_TOKEN_MAX_LEN = 512
export const NOTEBOOK_WEBHOOK_SECRET_MIN_LEN = 16
export const NOTEBOOK_WEBHOOK_SECRET_MAX_LEN = 256

const KNOWN_TOKEN_PREFIXES = [
  'github_pat_',
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
] as const

export type NotebookConfigStatus = 'empty' | 'partial' | 'configured'

export interface NotebookOptionsPublicView {
  repo: string
  ref: string
  tokenConfigured: boolean
  tokenMasked: string
  webhookSecretConfigured: boolean
  webhookSecretMasked: string
  status: NotebookConfigStatus
  updatedAt: string | null
}

export interface UpdateNotebookOptionsInput {
  repo?: string
  ref?: string
  token?: string
  clearToken?: boolean
  webhookSecret?: string
  clearWebhookSecret?: boolean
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

export type NotebookConnectionTestResult =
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

export function isValidNotebookRepo(repo: string): boolean {
  if (!repo || repo.length > NOTEBOOK_REPO_MAX_LEN) return false
  if (!NOTEBOOK_REPO_RE.test(repo)) return false
  const [owner, name] = repo.split('/')
  if (!owner || !name) return false
  if (owner === '.' || owner === '..' || name === '.' || name === '..') {
    return false
  }
  return true
}

export function isValidNotebookRef(ref: string): boolean {
  if (!ref || ref.length > NOTEBOOK_REF_MAX_LEN) return false
  if (!NOTEBOOK_REF_RE.test(ref)) return false
  if (
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.includes('..') ||
    ref.includes('//')
  ) {
    return false
  }
  return true
}

export function isValidNotebookToken(token: string): boolean {
  if (!token || token.length > NOTEBOOK_TOKEN_MAX_LEN) return false
  return !NOTEBOOK_SECRET_FORBIDDEN_RE.test(token)
}

export function isValidNotebookWebhookSecret(secret: string): boolean {
  if (
    !secret ||
    secret.length < NOTEBOOK_WEBHOOK_SECRET_MIN_LEN ||
    secret.length > NOTEBOOK_WEBHOOK_SECRET_MAX_LEN
  ) {
    return false
  }
  return !NOTEBOOK_SECRET_FORBIDDEN_RE.test(secret)
}

export function maskSecret(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (!value) return ''
  // 短密钥全掩码，绝不暴露首尾字符
  if (value.length < 12) return '••••••••'
  const prefix = KNOWN_TOKEN_PREFIXES.find((p) => value.startsWith(p))
  if (prefix && value.length >= prefix.length + 6) {
    return `${prefix}••••${value.slice(-4)}`
  }
  return `${value.slice(0, 4)}••••${value.slice(-4)}`
}

export function toPublicNotebookOptions(
  raw: Partial<NotebookOptionsConfig> | undefined,
): NotebookOptionsPublicView {
  const repo = raw?.repo?.trim() ?? ''
  const ref = raw?.ref?.trim() ?? ''
  const token = raw?.token?.trim() ?? ''
  const webhookSecret = raw?.webhookSecret?.trim() ?? ''
  const updatedAt = raw?.updatedAt?.trim() || null

  const tokenConfigured = token.length > 0
  const webhookSecretConfigured = webhookSecret.length > 0

  let status: NotebookConfigStatus
  if (repo && tokenConfigured) {
    status = 'configured'
  } else if (!repo && !ref && !tokenConfigured && !webhookSecretConfigured) {
    status = 'empty'
  } else {
    status = 'partial'
  }

  return {
    repo,
    ref,
    tokenConfigured,
    tokenMasked: maskSecret(token),
    webhookSecretConfigured,
    webhookSecretMasked: maskSecret(webhookSecret),
    status,
    updatedAt,
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// 仅做连通性与基础结构浅校验，完整严格 Schema 校验以 apps/web/lib/notebook.ts 为唯一真相源
export function validateNotebookIndexShallow(
  raw: unknown,
):
  | { ok: true; entryCount: number; authorName?: string; generatedAt: string }
  | { ok: false; code: 'invalid_schema'; message: string } {
  const invalid = {
    ok: false as const,
    code: 'invalid_schema' as const,
    message: '已读取 notebook/index.json，但基础结构不符合 v1 规范',
  }
  if (!isPlainRecord(raw)) return invalid
  if (raw.version !== 1) return invalid
  if (typeof raw.generatedAt !== 'string' || !raw.generatedAt.trim()) {
    return invalid
  }
  if (!Array.isArray(raw.entries)) return invalid

  let authorName: string | undefined
  if (raw.profile !== undefined) {
    if (!isPlainRecord(raw.profile)) return invalid
    if (raw.profile.name !== undefined) {
      if (typeof raw.profile.name !== 'string' || !raw.profile.name.trim()) {
        return invalid
      }
      authorName = raw.profile.name.trim()
    }
  }

  return {
    ok: true,
    entryCount: raw.entries.length,
    ...(authorName ? { authorName } : {}),
    generatedAt: raw.generatedAt,
  }
}
