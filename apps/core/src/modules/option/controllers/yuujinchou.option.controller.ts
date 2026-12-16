import { Body, Get, Patch, Post } from '@nestjs/common'
import { HttpCache } from '~/common/decorators/cache.decorator'
import { ConfigsService } from '~/modules/configs/configs.service'
import { readResponseTextWithLimit } from '~/modules/configs/github-source-config.util'
import {
  isValidYuujinchouRef,
  isValidYuujinchouRepo,
  isValidYuujinchouToken,
  validateYuujinchouIndexShallow,
  type YuujinchouConnectionTestResult,
  type YuujinchouTestErrorCode,
} from '~/modules/configs/yuujinchou-config.util'
import { OptionController } from '../option.decorator'
import {
  TestYuujinchouConnectionDto,
  UpdateYuujinchouOptionsDto,
} from '../option.schema'

const GITHUB_TEST_TIMEOUT_MS = 8000
const MAX_INDEX_BYTES = 2 * 1024 * 1024

function failResult(
  code: YuujinchouTestErrorCode,
  message: string,
  latencyMs?: number,
): YuujinchouConnectionTestResult {
  return {
    ok: false,
    code,
    message,
    ...(latencyMs !== undefined ? { latencyMs } : {}),
  }
}

@OptionController('Yuujinchou', 'yuujinchou')
export class YuujinchouOptionController {
  constructor(private readonly configsService: ConfigsService) {}

  @Get('/')
  @HttpCache.disable
  getYuujinchouOptions() {
    return this.configsService.getYuujinchouOptionsPublic()
  }

  @Patch('/')
  @HttpCache.disable
  updateYuujinchouOptions(@Body() body: UpdateYuujinchouOptionsDto) {
    return this.configsService.patchYuujinchouOptions(body)
  }

  @Post('/test')
  @HttpCache.disable
  async testConnection(
    @Body() body: TestYuujinchouConnectionDto = {},
  ): Promise<YuujinchouConnectionTestResult> {
    const input = body ?? {}
    const saved = await this.configsService.get('yuujinchouOptions')
    const repo = input.repo?.trim() || saved.repo?.trim() || ''
    const ref = input.ref?.trim() || saved.ref?.trim() || 'main'
    const token =
      input.clearToken === true
        ? input.token?.trim() || ''
        : input.token?.trim() || saved.token?.trim() || ''

    if (!repo) {
      return failResult('missing_repo', '请先填写 GitHub 仓库（格式：owner/repo）')
    }
    if (!isValidYuujinchouRepo(repo)) {
      return failResult('invalid_repo', '仓库格式无效，应为 owner/repo')
    }
    if (!isValidYuujinchouRef(ref)) {
      return failResult('invalid_ref', '分支名格式无效')
    }
    if (!token) {
      return failResult(
        'missing_token',
        '后台未保存 GitHub PAT，此处无法直接测试；若前台已通过 web.env 配置兜底，前台页面仍可能正常',
      )
    }
    if (!isValidYuujinchouToken(token)) {
      return failResult(
        'auth_failed',
        'GitHub PAT 格式无效，请检查是否包含多余空白或非法字符',
      )
    }

    const [owner, name] = repo.split('/')
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/friends/index.json?ref=${encodeURIComponent(ref)}`
    const startedAt = performance.now()
    const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))

    let response: Response
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.raw+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Yozora-Yuujinchou',
        },
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(GITHUB_TEST_TIMEOUT_MS),
      })
    } catch (error: unknown) {
      const errName = (error as { name?: string } | null)?.name
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        return failResult('timeout', '连接 GitHub API 超时（8 秒），请稍后重试', elapsed())
      }
      return failResult('network_error', '无法连接到 GitHub API，请检查服务器网络', elapsed())
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {})
      return failResult(
        'redirect_blocked',
        'GitHub 返回了重定向响应，仓库可能已改名或迁移，请核对最新 owner/repo',
        elapsed(),
      )
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {})
      return failResult(
        'auth_failed',
        'GitHub PAT 无效或已过期，请检查或重新生成',
        elapsed(),
      )
    }
    if (response.status === 403) {
      await response.body?.cancel().catch(() => {})
      return failResult(
        'permission_denied',
        'GitHub PAT 权限不足或触发限流（需单仓 Contents: Read-only）',
        elapsed(),
      )
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {})
      return failResult(
        'not_found',
        '未找到仓库、分支或 friends/index.json 文件（私有仓无权访问也会返回 404）',
        elapsed(),
      )
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return failResult(
        'network_error',
        `GitHub API 返回异常状态 (${response.status})`,
        elapsed(),
      )
    }

    let rawText: string
    try {
      const read = await readResponseTextWithLimit(response, MAX_INDEX_BYTES)
      if (!read.ok) {
        return failResult(
          'invalid_schema',
          '已读取 friends/index.json，但文件大小超过 2 MiB 上限',
          elapsed(),
        )
      }
      rawText = read.text
    } catch (error: unknown) {
      const errName = (error as { name?: string } | null)?.name
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        return failResult('timeout', '读取 friends/index.json 超时（8 秒），请稍后重试', elapsed())
      }
      return failResult('network_error', '读取 GitHub 响应中断，请稍后重试', elapsed())
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return failResult('invalid_json', '远端 friends/index.json 不是合法 JSON', elapsed())
    }

    const shallow = validateYuujinchouIndexShallow(parsed)
    if (!shallow.ok) {
      return failResult(shallow.code, shallow.message, elapsed())
    }

    return {
      ok: true,
      repo,
      ref,
      characterCount: shallow.characterCount,
      publicCount: shallow.publicCount,
      lockedCount: shallow.lockedCount,
      generatedAt: shallow.generatedAt,
      latencyMs: elapsed(),
    }
  }
}
