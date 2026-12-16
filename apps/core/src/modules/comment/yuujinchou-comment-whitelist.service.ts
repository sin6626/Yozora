import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { Injectable, Logger } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'

import { BusinessEvents } from '~/constants/business-event.constant'
import { ConfigsService } from '~/modules/configs/configs.service'
import {
  isPlainRecord,
  isValidGitHubRef,
  isValidGitHubRepo,
  isValidGitHubToken,
  readResponseTextWithLimit,
} from '~/modules/configs/github-source-config.util'

const HEX24_RE = /^[a-f\d]{24}$/i
const WHITELIST_TTL_MS = 60_000
const MIN_MISS_REFRESH_INTERVAL_MS = 30_000
const FETCH_TIMEOUT_MS = 8_000
const MAX_INDEX_BYTES = 2 * 1024 * 1024

function parseWhitelistMap(raw: unknown): Map<string, boolean> | null {
  if (!isPlainRecord(raw)) return null
  if (raw.version !== 1 || !Array.isArray(raw.characters)) return null

  const map = new Map<string, boolean>()
  for (const item of raw.characters) {
    if (!isPlainRecord(item)) continue
    const refId =
      typeof item.commentRefId === 'string' ? item.commentRefId.trim() : ''
    if (!HEX24_RE.test(refId)) continue
    map.set(refId.toLowerCase(), item.allowComment === true)
  }
  return map
}

/**
 * 友人帐评论目标白名单服务：
 * - 内存中仅保存 commentRefId(24位hex) -> allowComment(boolean)，严禁留存 passwordHash 或角色正文。
 * - 本地 SHIN_FRIENDS_LOCAL_DIR 模式按 friends/index.json 的 mtimeMs/ino/size 热感知重读。
 * - GitHub 模式 TTL <= 60s；未命中时触发强制刷新但限频 >= 30s 并 singleflight 合并；异常时沿用旧表或安全返回 false（绝不抛 500）。
 */
@Injectable()
export class YuujinchouCommentWhitelistService {
  private readonly logger = new Logger(YuujinchouCommentWhitelistService.name)

  private whitelist: Map<string, boolean> | null = null
  private loadedAt = 0
  private lastAttemptAt = 0
  private localFingerprint: string | null = null
  private inflight: Promise<void> | null = null
  private generation = 0

  constructor(private readonly configsService: ConfigsService) {}

  @OnEvent(BusinessEvents.OPTION_UPDATE)
  handleOptionUpdate(payload?: { key?: string }) {
    if (payload?.key === 'yuujinchouOptions') {
      this.clearCache()
    }
  }

  public clearCache() {
    this.generation += 1
    this.whitelist = null
    this.loadedAt = 0
    this.lastAttemptAt = 0
    this.localFingerprint = null
    this.inflight = null
  }

  public async isAllowed(commentRefId: string): Promise<boolean> {
    if (typeof commentRefId !== 'string' || !HEX24_RE.test(commentRefId)) {
      return false
    }
    const normalized = commentRefId.toLowerCase()

    const localDir = process.env.SHIN_FRIENDS_LOCAL_DIR?.trim()
    if (localDir) {
      await this.ensureLocalLoaded(localDir)
      return this.whitelist?.get(normalized) === true
    }

    if (this.localFingerprint !== null) {
      this.clearCache()
    }

    const now = Date.now()
    const expired = this.whitelist === null || now - this.loadedAt > WHITELIST_TTL_MS
    const inFailureCooldown =
      this.inflight === null &&
      this.lastAttemptAt > this.loadedAt &&
      now - this.lastAttemptAt < MIN_MISS_REFRESH_INTERVAL_MS

    if (expired) {
      if (!inFailureCooldown) {
        await this.refreshFromGitHub()
      }
    } else if (
      this.whitelist?.get(normalized) !== true &&
      (this.inflight !== null ||
        now - this.lastAttemptAt >= MIN_MISS_REFRESH_INTERVAL_MS)
    ) {
      await this.refreshFromGitHub()
    }

    return this.whitelist?.get(normalized) === true
  }

  private async ensureLocalLoaded(localDir: string): Promise<void> {
    const indexPath = path.join(path.resolve(localDir), 'friends', 'index.json')
    try {
      const info = await stat(indexPath)
      const fingerprint = `${indexPath}:${info.ino}:${info.mtimeMs}:${info.size}`
      if (this.whitelist !== null && this.localFingerprint === fingerprint) {
        return
      }
      const rawText = await readFile(indexPath, 'utf8')
      if (Buffer.byteLength(rawText, 'utf8') > MAX_INDEX_BYTES) {
        this.logger.warn('Local shin-friends index exceeds 2 MiB limit')
        this.whitelist = null
        this.localFingerprint = null
        return
      }
      const parsed = parseWhitelistMap(JSON.parse(rawText))
      if (!parsed) {
        this.logger.warn('Local shin-friends index failed shallow schema check')
        this.whitelist = null
        this.localFingerprint = null
        return
      }
      this.whitelist = parsed
      this.localFingerprint = fingerprint
      this.loadedAt = Date.now()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      this.logger.warn(
        `Failed to load local shin-friends whitelist (${code ?? 'parse_error'})`,
      )
      this.whitelist = null
      this.localFingerprint = null
    }
  }

  private async refreshFromGitHub(): Promise<void> {
    if (this.inflight) {
      return this.inflight
    }
    const gen = this.generation
    const run = this.doRefreshFromGitHub(gen).finally(() => {
      if (this.inflight === run) {
        this.inflight = null
      }
    })
    this.inflight = run
    return run
  }

  private async doRefreshFromGitHub(gen: number): Promise<void> {
    if (gen !== this.generation) return
    this.lastAttemptAt = Date.now()

    let saved: { repo?: string; ref?: string; token?: string } | undefined
    try {
      saved = await this.configsService.get('yuujinchouOptions')
    } catch {
      saved = undefined
    }
    if (gen !== this.generation) return

    const repo =
      saved?.repo?.trim() || process.env.SHIN_FRIENDS_GITHUB_REPO?.trim() || ''
    const ref =
      saved?.ref?.trim() ||
      process.env.SHIN_FRIENDS_GITHUB_REF?.trim() ||
      'main'
    const token =
      saved?.token?.trim() ||
      process.env.SHIN_FRIENDS_GITHUB_TOKEN?.trim() ||
      ''

    if (
      !isValidGitHubRepo(repo) ||
      !isValidGitHubRef(ref) ||
      !isValidGitHubToken(token)
    ) {
      return
    }

    const [owner, name] = repo.split('/')
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/friends/index.json?ref=${encodeURIComponent(ref)}`

    try {
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.raw+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Yozora-Yuujinchou-Core',
        },
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })

      if (!response.ok || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel().catch(() => {})
        this.logger.warn(
          `GitHub shin-friends whitelist fetch returned status ${response.status}`,
        )
        return
      }

      const read = await readResponseTextWithLimit(response, MAX_INDEX_BYTES)
      if (!read.ok) {
        this.logger.warn('GitHub shin-friends index exceeds 2 MiB limit')
        return
      }

      const parsed = parseWhitelistMap(JSON.parse(read.text))
      if (!parsed) {
        this.logger.warn('GitHub shin-friends index failed shallow schema check')
        return
      }

      if (gen !== this.generation) return
      this.whitelist = parsed
      this.loadedAt = Date.now()
    } catch (error) {
      const name = (error as { name?: string } | null)?.name ?? 'Error'
      this.logger.warn(`GitHub shin-friends whitelist fetch failed (${name})`)
    }
  }
}
