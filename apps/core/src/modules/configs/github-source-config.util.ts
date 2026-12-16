export const GITHUB_SOURCE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
export const GITHUB_SOURCE_REF_RE = /^[A-Za-z0-9._/-]+$/
export const GITHUB_SOURCE_SECRET_FORBIDDEN_RE = /[\s\u0000-\u001F\u007F]/

export const GITHUB_SOURCE_REPO_MAX_LEN = 200
export const GITHUB_SOURCE_REF_MAX_LEN = 128
export const GITHUB_SOURCE_TOKEN_MAX_LEN = 512
export const GITHUB_SOURCE_WEBHOOK_SECRET_MIN_LEN = 16
export const GITHUB_SOURCE_WEBHOOK_SECRET_MAX_LEN = 256

const KNOWN_TOKEN_PREFIXES = [
  'github_pat_',
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
] as const

export type GitHubSourceConfigStatus = 'empty' | 'partial' | 'configured'

export interface GitHubSourceOptionsConfig {
  repo?: string
  ref?: string
  token?: string
  webhookSecret?: string
  updatedAt?: string
}

export interface GitHubSourceOptionsPublicView {
  repo: string
  ref: string
  tokenConfigured: boolean
  tokenMasked: string
  webhookSecretConfigured: boolean
  webhookSecretMasked: string
  status: GitHubSourceConfigStatus
  updatedAt: string | null
}

export interface UpdateGitHubSourceOptionsInput {
  repo?: string
  ref?: string
  token?: string
  clearToken?: boolean
  webhookSecret?: string
  clearWebhookSecret?: boolean
}

export type GitHubSourceTestErrorCode =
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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isValidGitHubRepo(repo: string): boolean {
  if (!repo || repo.length > GITHUB_SOURCE_REPO_MAX_LEN) return false
  if (!GITHUB_SOURCE_REPO_RE.test(repo)) return false
  const [owner, name] = repo.split('/')
  if (!owner || !name) return false
  if (owner === '.' || owner === '..' || name === '.' || name === '..') {
    return false
  }
  return true
}

export function isValidGitHubRef(ref: string): boolean {
  if (!ref || ref.length > GITHUB_SOURCE_REF_MAX_LEN) return false
  if (!GITHUB_SOURCE_REF_RE.test(ref)) return false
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

export function isValidGitHubToken(token: string): boolean {
  if (!token || token.length > GITHUB_SOURCE_TOKEN_MAX_LEN) return false
  return !GITHUB_SOURCE_SECRET_FORBIDDEN_RE.test(token)
}

export function isValidGitHubWebhookSecret(secret: string): boolean {
  if (
    !secret ||
    secret.length < GITHUB_SOURCE_WEBHOOK_SECRET_MIN_LEN ||
    secret.length > GITHUB_SOURCE_WEBHOOK_SECRET_MAX_LEN
  ) {
    return false
  }
  return !GITHUB_SOURCE_SECRET_FORBIDDEN_RE.test(secret)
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

export function toPublicGitHubSourceOptions(
  raw: Partial<GitHubSourceOptionsConfig> | undefined,
): GitHubSourceOptionsPublicView {
  const repo = raw?.repo?.trim() ?? ''
  const ref = raw?.ref?.trim() ?? ''
  const token = raw?.token?.trim() ?? ''
  const webhookSecret = raw?.webhookSecret?.trim() ?? ''
  const updatedAt = raw?.updatedAt?.trim() || null

  const tokenConfigured = token.length > 0
  const webhookSecretConfigured = webhookSecret.length > 0

  let status: GitHubSourceConfigStatus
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

export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      return { ok: false }
    }
  }

  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false }
    return { ok: true, text }
  }

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return { ok: true, text: Buffer.concat(chunks).toString('utf8') }
}
