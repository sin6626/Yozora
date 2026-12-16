import type { NotebookOptionsConfig } from './configs.schema'
import {
  GITHUB_SOURCE_REF_MAX_LEN,
  GITHUB_SOURCE_REF_RE,
  GITHUB_SOURCE_REPO_MAX_LEN,
  GITHUB_SOURCE_REPO_RE,
  GITHUB_SOURCE_SECRET_FORBIDDEN_RE,
  GITHUB_SOURCE_TOKEN_MAX_LEN,
  GITHUB_SOURCE_WEBHOOK_SECRET_MAX_LEN,
  GITHUB_SOURCE_WEBHOOK_SECRET_MIN_LEN,
  isPlainRecord,
  isValidGitHubRef,
  isValidGitHubRepo,
  isValidGitHubToken,
  isValidGitHubWebhookSecret,
  maskSecret,
  toPublicGitHubSourceOptions,
  type GitHubSourceConfigStatus,
  type GitHubSourceOptionsPublicView,
  type GitHubSourceTestErrorCode,
  type UpdateGitHubSourceOptionsInput,
} from './github-source-config.util'

export const NOTEBOOK_REPO_RE = GITHUB_SOURCE_REPO_RE
export const NOTEBOOK_REF_RE = GITHUB_SOURCE_REF_RE
export const NOTEBOOK_SECRET_FORBIDDEN_RE = GITHUB_SOURCE_SECRET_FORBIDDEN_RE

export const NOTEBOOK_REPO_MAX_LEN = GITHUB_SOURCE_REPO_MAX_LEN
export const NOTEBOOK_REF_MAX_LEN = GITHUB_SOURCE_REF_MAX_LEN
export const NOTEBOOK_TOKEN_MAX_LEN = GITHUB_SOURCE_TOKEN_MAX_LEN
export const NOTEBOOK_WEBHOOK_SECRET_MIN_LEN =
  GITHUB_SOURCE_WEBHOOK_SECRET_MIN_LEN
export const NOTEBOOK_WEBHOOK_SECRET_MAX_LEN =
  GITHUB_SOURCE_WEBHOOK_SECRET_MAX_LEN

export type NotebookConfigStatus = GitHubSourceConfigStatus
export type NotebookOptionsPublicView = GitHubSourceOptionsPublicView
export type UpdateNotebookOptionsInput = UpdateGitHubSourceOptionsInput
export type NotebookTestErrorCode = GitHubSourceTestErrorCode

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

export const isValidNotebookRepo = isValidGitHubRepo
export const isValidNotebookRef = isValidGitHubRef
export const isValidNotebookToken = isValidGitHubToken
export const isValidNotebookWebhookSecret = isValidGitHubWebhookSecret
export { maskSecret }

export function toPublicNotebookOptions(
  raw: Partial<NotebookOptionsConfig> | undefined,
): NotebookOptionsPublicView {
  return toPublicGitHubSourceOptions(raw)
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
