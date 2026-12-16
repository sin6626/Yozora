import type { YuujinchouOptionsConfig } from './configs.schema'
import {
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

export type YuujinchouConfigStatus = GitHubSourceConfigStatus
export type YuujinchouOptionsPublicView = GitHubSourceOptionsPublicView
export type UpdateYuujinchouOptionsInput = UpdateGitHubSourceOptionsInput
export type YuujinchouTestErrorCode = GitHubSourceTestErrorCode

export type YuujinchouConnectionTestResult =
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

export const isValidYuujinchouRepo = isValidGitHubRepo
export const isValidYuujinchouRef = isValidGitHubRef
export const isValidYuujinchouToken = isValidGitHubToken
export const isValidYuujinchouWebhookSecret = isValidGitHubWebhookSecret
export { maskSecret }

export function toPublicYuujinchouOptions(
  raw: Partial<YuujinchouOptionsConfig> | undefined,
): YuujinchouOptionsPublicView {
  return toPublicGitHubSourceOptions(raw)
}

// 仅做连通性与基础结构浅校验，完整严格 Schema 校验以 apps/web/lib/yuujinchou.ts 为唯一真相源
export function validateYuujinchouIndexShallow(
  raw: unknown,
):
  | {
      ok: true
      characterCount: number
      publicCount: number
      lockedCount: number
      generatedAt: string
    }
  | { ok: false; code: 'invalid_schema'; message: string } {
  const invalid = {
    ok: false as const,
    code: 'invalid_schema' as const,
    message: '已读取 friends/index.json，但基础结构不符合 v1 规范',
  }
  if (!isPlainRecord(raw)) return invalid
  if (raw.version !== 1) return invalid
  if (typeof raw.generatedAt !== 'string' || !raw.generatedAt.trim()) {
    return invalid
  }
  if (!Array.isArray(raw.characters)) return invalid

  let publicCount = 0
  let lockedCount = 0
  for (const item of raw.characters) {
    if (!isPlainRecord(item)) return invalid
    if (typeof item.slug !== 'string' || !item.slug.trim()) return invalid
    if (item.visibility === 'public') {
      publicCount += 1
    } else if (item.visibility === 'locked') {
      lockedCount += 1
    } else {
      return invalid
    }
  }

  return {
    ok: true,
    characterCount: raw.characters.length,
    publicCount,
    lockedCount,
    generatedAt: raw.generatedAt,
  }
}
