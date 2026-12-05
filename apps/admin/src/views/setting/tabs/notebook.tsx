import {
  CircleAlert as CircleAlertIcon,
  CircleCheck as CircleCheckIcon,
  Copy as CopyIcon,
  Github as GithubIcon,
  KeyRound as KeyRoundIcon,
  PlugZap as PlugZapIcon,
  RotateCcw as RotateCcwIcon,
  Save as SaveIcon,
  Webhook as WebhookIcon,
} from 'lucide-vue-next'
import { NButton, NInput, NSkeleton, NTag } from 'naive-ui'
import { computed, defineComponent, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import type {
  NotebookConfigStatus,
  NotebookOptionsView,
  NotebookTestErrorCode,
  TestNotebookConnectionResult,
  UpdateNotebookOptionsPayload,
} from '~/api/options'
import type { InputHTMLAttributes, PropType } from 'vue'

import { optionsApi } from '~/api/options'
import { SettingsRow, SettingsSection } from '~/layouts/settings-layout'
import { parseDate } from '~/utils/time'

// 与 Core notebook-config.util.ts 同一套规则，前端先拦一次，省得保存才报错
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const REF_RE = /^[A-Za-z0-9._/-]+$/
// 空白或控制字符（U+0000–U+001F、U+007F）
function hasForbiddenChar(value: string) {
  return (
    /\s/.test(value) ||
    Array.from(value).some((c) => {
      const code = c.charCodeAt(0)
      return code < 0x20 || code === 0x7f
    })
  )
}

function repoError(repo: string) {
  if (!repo) return ''
  const [owner = '', name = ''] = repo.split('/')
  if (
    repo.length > 200 ||
    !REPO_RE.test(repo) ||
    ['.', '..'].includes(owner) ||
    ['.', '..'].includes(name)
  ) {
    return '格式应为 owner/repo，只能包含字母、数字、. _ -'
  }
  return ''
}

function refError(ref: string) {
  if (!ref) return ''
  if (
    ref.length > 128 ||
    !REF_RE.test(ref) ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.includes('..') ||
    ref.includes('//')
  ) {
    return '分支名只能包含字母、数字、. _ - /，且不能以 / 开头或结尾'
  }
  return ''
}

function tokenError(token: string) {
  if (!token) return ''
  if (token.length > 512) return 'PAT 过长（最多 512 个字符）'
  if (hasForbiddenChar(token)) return 'PAT 不能包含空白或控制字符'
  return ''
}

function secretError(secret: string) {
  if (!secret) return ''
  if (secret.length < 16) return 'Secret 至少 16 个字符'
  if (secret.length > 256) return 'Secret 最多 256 个字符'
  if (hasForbiddenChar(secret)) return 'Secret 不能包含空白或控制字符'
  return ''
}

/** 32 字节密码学随机数 → 64 位 hex */
function generateSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error('复制失败，请手动选择复制')
  }
}

const statusMeta: Record<
  NotebookConfigStatus,
  { label: string; type: 'default' | 'warning' | 'success'; hint: string }
> = {
  empty: {
    label: '后台未配置',
    type: 'default',
    hint: '后台还没有保存小本子配置。若前台容器的 web.env 已配置环境变量，会自动走兜底；否则前台会提示读取失败。',
  },
  partial: {
    label: '部分配置',
    type: 'warning',
    hint: '已填写的字段由后台生效；留空的字段在前台配置了环境变量时自动回落兜底。仓库和 PAT 都在后台保存后才算由后台接管。',
  },
  configured: {
    label: '后台已配置',
    type: 'success',
    hint: 'GitHub 数据源已由后台接管。保存后经 Webhook 通知前台，几秒内生效，不用重启容器。',
  },
}

const testCodeTitle: Record<NotebookTestErrorCode, string> = {
  missing_repo: '缺少仓库',
  invalid_repo: '仓库格式无效',
  invalid_ref: '分支名无效',
  missing_token: '没有可用的 PAT',
  auth_failed: 'PAT 无效',
  permission_denied: '权限不足或被限流',
  not_found: '找不到文件',
  redirect_blocked: '仓库发生了重定向',
  timeout: '连接超时',
  network_error: '网络错误',
  invalid_json: '文件不是合法 JSON',
  invalid_schema: '文件结构不符合 v1',
}

const monoClass = 'font-mono text-xs break-all'

// NInput 的 inputProps 类型不认 data-*，统一在这里转一次
function inputAttrs(testid: string, extra: InputHTMLAttributes = {}) {
  return {
    'data-testid': testid,
    spellcheck: false,
    class: '!font-mono',
    ...extra,
  } as InputHTMLAttributes
}

/** PAT / Webhook Secret 共用的三态控件：保持 / 替换 / 待清空 */
const SecretField = defineComponent({
  name: 'NotebookSecretField',
  props: {
    kind: { type: String as PropType<'token' | 'secret'>, required: true },
    configured: { type: Boolean, required: true },
    masked: { type: String, required: true },
    value: { type: String, required: true },
    clearPending: { type: Boolean, required: true },
    error: { type: String, default: '' },
    placeholderEmpty: { type: String, required: true },
    revealed: { type: Boolean, default: false },
    onUpdateValue: {
      type: Function as PropType<(v: string) => void>,
      required: true,
    },
    onClear: { type: Function as PropType<() => void>, required: true },
    onUndoClear: { type: Function as PropType<() => void>, required: true },
  },
  setup(props, { slots }) {
    const id = (name: string) => `notebook-${props.kind}-${name}`

    return () => (
      <div class="flex flex-col gap-2">
        <div
          class="flex min-h-6 flex-wrap items-center gap-2"
          data-testid={id('status')}
          data-state={
            props.clearPending
              ? 'clear-pending'
              : props.configured
                ? 'configured'
                : 'empty'
          }
        >
          {props.clearPending ? (
            <>
              <NTag size="small" type="warning" bordered={false}>
                待清空
              </NTag>
              <span class="text-xs text-neutral-500 dark:text-neutral-400">
                保存后清除；若已配置环境变量将回落兜底
              </span>
            </>
          ) : props.configured ? (
            <>
              <NTag size="small" type="success" bordered={false}>
                已配置
              </NTag>
              <code
                class={[monoClass, 'text-neutral-600 dark:text-neutral-300']}
                data-testid={id('masked')}
              >
                {props.masked}
              </code>
            </>
          ) : (
            <NTag size="small" bordered={false}>
              未配置
            </NTag>
          )}
        </div>

        <NInput
          type={props.revealed ? 'text' : 'password'}
          showPasswordOn="click"
          value={props.value}
          disabled={props.clearPending}
          status={props.error ? 'error' : undefined}
          placeholder={
            props.clearPending
              ? '已标记清空，撤销后才能输入新值'
              : props.configured
                ? '留空保持原密钥；输入新值将替换'
                : props.placeholderEmpty
          }
          onUpdateValue={props.onUpdateValue}
          inputProps={inputAttrs(id('input'), { autocomplete: 'new-password' })}
        />
        {props.error && (
          <p class="m-0 text-xs text-red-600 dark:text-red-400">
            {props.error}
          </p>
        )}

        <div class="flex flex-wrap items-center gap-2">
          {slots.actions?.()}
          {props.clearPending ? (
            <NButton
              size="small"
              secondary
              onClick={props.onUndoClear}
              data-testid={id('undo-clear-btn')}
            >
              撤销清空
            </NButton>
          ) : (
            props.configured && (
              <NButton
                size="small"
                text
                type="error"
                onClick={props.onClear}
                data-testid={id('clear-btn')}
              >
                清空已保存密钥
              </NButton>
            )
          )}
        </div>
      </div>
    )
  },
})

const TestResult = defineComponent({
  name: 'NotebookTestResult',
  props: {
    result: {
      type: Object as PropType<TestNotebookConnectionResult>,
      required: true,
    },
  },
  setup(props) {
    return () => {
      const r = props.result
      const ok = r.ok
      return (
        <div
          role="status"
          data-testid="notebook-test-result"
          data-result-ok={String(ok)}
          data-result-code={ok ? 'ok' : r.code}
          class={[
            'flex gap-3 rounded-lg border px-3 py-2.5 text-sm',
            ok
              ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-900/60 dark:bg-green-950/40 dark:text-green-300'
              : 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300',
          ]}
        >
          {ok ? (
            <CircleCheckIcon class="mt-0.5 size-4 shrink-0" />
          ) : (
            <CircleAlertIcon class="mt-0.5 size-4 shrink-0" />
          )}
          <div class="min-w-0 flex-1">
            {ok ? (
              <>
                <div class="font-medium">
                  连接成功 · 共 {r.entryCount} 条已发布记录
                  {r.authorName ? ` · 作者：${r.authorName}` : ''}
                </div>
                <div class="mt-0.5 text-xs opacity-80">
                  <span class="font-mono break-all">
                    {r.repo}@{r.ref}
                  </span>
                  {` · 耗时 ${r.latencyMs}ms`}
                </div>
              </>
            ) : (
              <>
                <div class="flex flex-wrap items-center gap-x-2 font-medium">
                  {testCodeTitle[r.code] ?? '测试失败'}
                  <code class="font-mono text-xs font-normal opacity-70">
                    {r.code}
                  </code>
                </div>
                <div class="mt-0.5 text-xs leading-relaxed opacity-90">
                  {r.message}
                  {r.latencyMs !== undefined ? ` · 耗时 ${r.latencyMs}ms` : ''}
                </div>
              </>
            )}
          </div>
        </div>
      )
    }
  },
})

export const TabNotebook = defineComponent({
  name: 'TabNotebook',
  setup() {
    const loading = ref(true)
    const loadFailed = ref(false)
    const saving = ref(false)
    const testing = ref(false)

    const server = ref<NotebookOptionsView | null>(null)
    const webUrl = ref('')

    // 表单草稿。密钥明文只活在这几个 ref 里，保存/重置后立即清空
    const repo = ref('')
    const branch = ref('')
    const token = ref('')
    const secret = ref('')
    const clearToken = ref(false)
    const clearSecret = ref(false)
    const generatedSecret = ref('')

    const testResult = ref<TestNotebookConnectionResult | null>(null)

    function resetForm(view: NotebookOptionsView) {
      repo.value = view.repo
      branch.value = view.ref
      token.value = ''
      secret.value = ''
      clearToken.value = false
      clearSecret.value = false
      generatedSecret.value = ''
    }

    async function load() {
      loading.value = true
      loadFailed.value = false
      try {
        const [view, url] = await Promise.all([
          optionsApi.getNotebook(),
          optionsApi.getUrl().catch(() => null),
        ])
        server.value = view
        webUrl.value = url?.webUrl ?? ''
        resetForm(view)
      } catch {
        loadFailed.value = true
      } finally {
        loading.value = false
      }
    }

    onMounted(load)

    // 测试结果只对应当时的草稿，草稿一变就作废
    watch([repo, branch, token, clearToken], () => {
      testResult.value = null
    })

    const repoTrim = computed(() => repo.value.trim())
    const refTrim = computed(() => branch.value.trim())
    const tokenTrim = computed(() => token.value.trim())
    const secretTrim = computed(() => secret.value.trim())

    const errors = computed(() => ({
      repo: repoError(repoTrim.value),
      ref: refError(refTrim.value),
      token: tokenError(tokenTrim.value),
      secret: secretError(secretTrim.value),
    }))
    const hasError = computed(() => Object.values(errors.value).some(Boolean))

    const changes = computed(() => {
      const s = server.value
      if (!s) return [] as string[]
      const list: string[] = []
      if (repoTrim.value !== s.repo) list.push('仓库')
      if (refTrim.value !== s.ref) list.push('分支')
      if (clearToken.value) list.push('清空 PAT')
      else if (tokenTrim.value) list.push('替换 PAT')
      if (clearSecret.value) list.push('清空 Webhook Secret')
      else if (secretTrim.value) list.push('替换 Webhook Secret')
      return list
    })
    const isDirty = computed(() => changes.value.length > 0)

    const webhookUrl = computed(() =>
      webUrl.value
        ? `${webUrl.value.replace(/\/+$/, '')}/api/webhooks/notebook`
        : '',
    )

    function markClearToken() {
      token.value = ''
      clearToken.value = true
    }

    function markClearSecret() {
      secret.value = ''
      generatedSecret.value = ''
      clearSecret.value = true
    }

    function handleGenerate() {
      const value = generateSecret()
      clearSecret.value = false
      secret.value = value
      generatedSecret.value = value
    }

    function handleReset() {
      if (server.value) resetForm(server.value)
    }

    async function handleSave() {
      const s = server.value
      if (!s || !isDirty.value || hasError.value || saving.value) return

      const payload: UpdateNotebookOptionsPayload = {}
      if (repoTrim.value !== s.repo) payload.repo = repoTrim.value
      if (refTrim.value !== s.ref) payload.ref = refTrim.value
      if (clearToken.value) payload.clearToken = true
      else if (tokenTrim.value) payload.token = tokenTrim.value
      if (clearSecret.value) payload.clearWebhookSecret = true
      else if (secretTrim.value) payload.webhookSecret = secretTrim.value

      saving.value = true
      try {
        const view = await optionsApi.updateNotebook(payload)
        server.value = view
        resetForm(view)
        toast.success('已保存，前台几秒内生效')
      } catch {
        // 错误提示由 request 统一弹出；草稿保留，方便修改后重试
      } finally {
        saving.value = false
      }
    }

    async function handleTest() {
      if (testing.value) return
      testing.value = true
      testResult.value = null
      try {
        testResult.value = await optionsApi.testNotebookConnection({
          repo: repoTrim.value || undefined,
          ref: refTrim.value || undefined,
          token: clearToken.value ? undefined : tokenTrim.value || undefined,
          clearToken: clearToken.value || undefined,
        })
      } catch {
        // 鉴权或服务端异常由 request 统一提示
      } finally {
        testing.value = false
      }
    }

    const StatusStrip = () => {
      const s = server.value!
      const meta = statusMeta[s.status]
      return (
        <div class="mb-6 flex flex-col gap-2 rounded-lg border border-neutral-200 px-4 py-3 dark:border-neutral-800">
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div class="flex items-center gap-2">
              <NTag
                size="small"
                type={meta.type}
                bordered={false}
                data-testid="notebook-status-badge"
                data-status={s.status}
              >
                {meta.label}
              </NTag>
              {s.status === 'empty' && (
                <span class="text-xs text-neutral-500 dark:text-neutral-400">
                  若已配置环境变量将走兜底
                </span>
              )}
            </div>
            <span
              class="text-xs text-neutral-500 tabular-nums dark:text-neutral-400"
              data-testid="notebook-updated-at"
            >
              {s.updatedAt
                ? `最近更新 ${parseDate(s.updatedAt, 'yyyy 年 M 月 d 日 HH:mm:ss')}`
                : '尚未在后台保存过'}
            </span>
          </div>
          <p class="m-0 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
            {meta.hint}
          </p>
          <p class="m-0 text-xs leading-relaxed text-neutral-400 dark:text-neutral-500">
            生效顺序：后台已保存的字段 → 前台 web.env 环境变量 →
            默认值（分支默认 main）。本地开发设置了 KUONSHIN_LOCAL_DIR
            时只读本地目录。
          </p>
        </div>
      )
    }

    const SaveBar = () => (
      <div
        class="sticky bottom-0 z-10 -mx-6 -mb-6 mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 bg-white px-6 py-3 dark:border-neutral-800 dark:bg-neutral-900"
        data-testid="notebook-save-bar"
        data-dirty={String(isDirty.value)}
      >
        <span class="min-w-0 text-xs text-neutral-500 dark:text-neutral-400">
          {isDirty.value ? (
            <>
              <span class="font-medium text-amber-600 dark:text-amber-400">
                {changes.value.length} 项未保存
              </span>
              ：{changes.value.join('、')}
            </>
          ) : (
            '没有未保存的修改'
          )}
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <NButton
            size="small"
            disabled={!isDirty.value || saving.value}
            onClick={handleReset}
            renderIcon={() => <RotateCcwIcon size={14} />}
            data-testid="notebook-reset-btn"
          >
            重置改动
          </NButton>
          <NButton
            size="small"
            type="primary"
            loading={saving.value}
            disabled={!isDirty.value || hasError.value}
            onClick={handleSave}
            renderIcon={() => <SaveIcon size={14} />}
            data-testid="notebook-save-btn"
          >
            保存配置
          </NButton>
        </div>
      </div>
    )

    return () => {
      if (loading.value) {
        return (
          <div class="space-y-4" data-testid="notebook-settings-root">
            <NSkeleton text style={{ height: '72px' }} />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} class="flex gap-8">
                <NSkeleton text style={{ width: '120px', height: '16px' }} />
                <NSkeleton text style={{ width: '100%', height: '34px' }} />
              </div>
            ))}
          </div>
        )
      }

      if (loadFailed.value || !server.value) {
        return (
          <div
            class="flex flex-col items-center gap-3 py-16 text-center"
            data-testid="notebook-settings-root"
          >
            <p class="m-0 text-sm text-neutral-500 dark:text-neutral-400">
              读取小本子配置失败
            </p>
            <NButton size="small" onClick={load}>
              重试
            </NButton>
          </div>
        )
      }

      const s = server.value
      return (
        <div data-testid="notebook-settings-root">
          <StatusStrip />

          <SettingsSection
            title="GitHub 数据源"
            description="小本子内容从这个仓库的 notebook/index.json 读取"
            icon={GithubIcon}
          >
            <SettingsRow
              title="仓库"
              description="格式 owner/repo，例如 sin6626/KuonShin"
            >
              <NInput
                value={repo.value}
                onUpdateValue={(v) => (repo.value = v)}
                status={errors.value.repo ? 'error' : undefined}
                placeholder="留空回落环境变量 KUONSHIN_GITHUB_REPO"
                inputProps={inputAttrs('notebook-repo-input')}
              />
              {errors.value.repo && (
                <p class="m-0 mt-1.5 text-xs text-red-600 dark:text-red-400">
                  {errors.value.repo}
                </p>
              )}
            </SettingsRow>

            <SettingsRow
              title="分支"
              description="留空回落环境变量，最终默认 main"
            >
              <NInput
                value={branch.value}
                onUpdateValue={(v) => (branch.value = v)}
                status={errors.value.ref ? 'error' : undefined}
                placeholder="main"
                inputProps={inputAttrs('notebook-ref-input')}
              />
              {errors.value.ref && (
                <p class="m-0 mt-1.5 text-xs text-red-600 dark:text-red-400">
                  {errors.value.ref}
                </p>
              )}
            </SettingsRow>

            <SettingsRow
              title="GitHub 只读 PAT"
              description="Fine-grained token，只授权这一个仓库的 Contents: Read-only。保存后只显示脱敏摘要。"
            >
              <SecretField
                kind="token"
                configured={s.tokenConfigured}
                masked={s.tokenMasked}
                value={token.value}
                clearPending={clearToken.value}
                error={errors.value.token}
                placeholderEmpty="粘贴 github_pat_…"
                onUpdateValue={(v) => (token.value = v)}
                onClear={markClearToken}
                onUndoClear={() => (clearToken.value = false)}
              />
            </SettingsRow>

            <SettingsRow
              title="测试连接"
              description="用当前填写的内容（留空项用已保存的值）读取一次 notebook/index.json，不会保存。"
            >
              <div class="flex flex-col gap-3">
                <div>
                  <NButton
                    size="small"
                    secondary
                    loading={testing.value}
                    onClick={handleTest}
                    renderIcon={() => <PlugZapIcon size={14} />}
                    data-testid="notebook-test-btn"
                  >
                    {testing.value ? '测试中…' : '测试连接'}
                  </NButton>
                </div>
                {testResult.value && <TestResult result={testResult.value} />}
              </div>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title="Webhook 自动刷新"
            description="KuonShin 仓库 push 后通知前台立刻刷新小本子"
            icon={WebhookIcon}
          >
            <SettingsRow
              title="接收地址"
              description="填到 GitHub 仓库 Settings → Webhooks 的 Payload URL"
            >
              <div class="flex flex-col gap-2">
                {webhookUrl.value ? (
                  <div class="flex items-start gap-2">
                    <code
                      class={[
                        monoClass,
                        'min-w-0 flex-1 rounded-md bg-neutral-100 px-2.5 py-2 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200',
                      ]}
                      data-testid="notebook-webhook-url"
                    >
                      {webhookUrl.value}
                    </code>
                    <NButton
                      size="small"
                      secondary
                      onClick={() =>
                        copyText(webhookUrl.value, '已复制 Webhook 地址')
                      }
                      renderIcon={() => <CopyIcon size={14} />}
                      data-testid="notebook-webhook-url-copy-btn"
                    >
                      复制
                    </NButton>
                  </div>
                ) : (
                  <p
                    class="m-0 text-xs text-amber-600 dark:text-amber-400"
                    data-testid="notebook-webhook-url"
                  >
                    还没有设置网站地址，请先在「网站设置」里填写前台地址。
                  </p>
                )}
                <ul class="m-0 list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  <li>
                    Content type 选{' '}
                    <code class="font-mono">application/json</code>
                  </li>
                  <li>Events 只选 Just the push event</li>
                  <li>Secret 与下方保存的值保持一致</li>
                </ul>
              </div>
            </SettingsRow>

            <SettingsRow
              title="Webhook Secret"
              description="验签用的密钥，至少 16 个字符。轮换时先在这里保存，再同步改 GitHub 上的 Secret。"
            >
              <SecretField
                kind="secret"
                configured={s.webhookSecretConfigured}
                masked={s.webhookSecretMasked}
                value={secret.value}
                clearPending={clearSecret.value}
                error={errors.value.secret}
                placeholderEmpty="点「生成随机密钥」或粘贴已有的 Secret"
                revealed={
                  !!generatedSecret.value &&
                  secret.value === generatedSecret.value
                }
                onUpdateValue={(v) => (secret.value = v)}
                onClear={markClearSecret}
                onUndoClear={() => (clearSecret.value = false)}
              >
                {{
                  actions: () =>
                    !clearSecret.value && (
                      <>
                        <NButton
                          size="small"
                          secondary
                          onClick={handleGenerate}
                          renderIcon={() => <KeyRoundIcon size={14} />}
                          data-testid="notebook-secret-generate-btn"
                        >
                          生成随机密钥
                        </NButton>
                        {secretTrim.value && (
                          <NButton
                            size="small"
                            secondary
                            onClick={() =>
                              copyText(
                                secretTrim.value,
                                '已复制，记得填到 GitHub',
                              )
                            }
                            renderIcon={() => <CopyIcon size={14} />}
                            data-testid="notebook-secret-copy-btn"
                          >
                            复制
                          </NButton>
                        )}
                      </>
                    ),
                }}
              </SecretField>
              {generatedSecret.value &&
                secret.value === generatedSecret.value && (
                  <p class="m-0 mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                    新密钥只在保存前可见。先复制填到 GitHub，再点保存。
                  </p>
                )}
            </SettingsRow>
          </SettingsSection>

          <SaveBar />
        </div>
      )
    }
  },
})
