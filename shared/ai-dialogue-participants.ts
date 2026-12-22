// 站点共享的 AI 对话（aiDialogue）参与者配置构造与校验：
// 供 apps/admin（编辑态）、apps/web（静态读者）与 apps/web/lib/feed.ts（RSS）共用同一套规则。
// Yozora 保持通用主题定位：默认不硬编码站长真实姓名或个人角色素材，
// 站长昵称/头像在运行时分别从 Core 个人资料读取（兜底「站长」），角色预设可按需在 theme/yozora 片段的 aiDialogue.speakers 中配置。

export const AI_DIALOGUE_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'custom',
] as const

export type AiDialogueProvider = (typeof AI_DIALOGUE_PROVIDERS)[number]

export interface AiDialogueSpeakerPreset {
  readonly id: string
  readonly name: string
  readonly avatar?: string
  readonly provider?: AiDialogueProvider
  readonly model?: string
}

export interface AiDialogueUserPreset {
  readonly label?: string
  readonly avatar?: string
}

export interface AiDialogueParticipants {
  readonly user?: AiDialogueUserPreset
  readonly speakers?: readonly AiDialogueSpeakerPreset[]
}

export const DEFAULT_AI_DIALOGUE_USER_LABEL = '站长'
export const AI_DIALOGUE_SPEAKER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const MAX_LABEL_LENGTH = 120
const MAX_AVATAR_URL_LENGTH = 2048
const PROVIDER_SET: ReadonlySet<string> = new Set(AI_DIALOGUE_PROVIDERS)

/**
 * 静态站点角色预设扩展位（保持为空以维持通用主题洁净；
 * 若站点固定维护角色预设，可在此处登记或通过 theme/yozora 的 aiDialogue.speakers 下发）。
 * 规则：id 必须匹配 /^[A-Za-z0-9_-]{1,64}$/ 且上线后不可修改或复用。
 */
export const SITE_AI_DIALOGUE_SPEAKERS: readonly AiDialogueSpeakerPreset[] =
  Object.freeze([])

export const DEFAULT_AI_DIALOGUE_PARTICIPANTS: AiDialogueParticipants =
  Object.freeze({
    user: Object.freeze({ label: DEFAULT_AI_DIALOGUE_USER_LABEL }),
  })

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeShortLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let cleaned = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) cleaned += value[i]
  }
  const trimmed = cleaned.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= MAX_LABEL_LENGTH) return trimmed
  let end = MAX_LABEL_LENGTH
  const last = trimmed.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return trimmed.slice(0, end).trim() || undefined
}

/**
 * 校验持久化头像地址：仅允许 http(s):// 或不含 .. / 空白 / 控制字符的根相对 /path；
 * 拒绝 javascript:、blob:、data: 与协议相对 // 地址。
 */
export function sanitizePersistentAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_AVATAR_URL_LENGTH) return undefined
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return undefined
  }
  if (trimmed.includes('\\')) return undefined
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return undefined
    const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? ''
    if (pathOnly.split('/').includes('..')) return undefined
    return trimmed
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined
    }
    return trimmed
  } catch {
    return undefined
  }
}

export function parseAiDialogueSpeakers(
  raw: unknown,
): readonly AiDialogueSpeakerPreset[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const list: AiDialogueSpeakerPreset[] = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!AI_DIALOGUE_SPEAKER_ID_RE.test(id) || seen.has(id)) continue
    const name = sanitizeShortLabel(item.name)
    if (!name) continue
    const avatar = sanitizePersistentAvatarUrl(item.avatar)
    const provider =
      typeof item.provider === 'string' && PROVIDER_SET.has(item.provider)
        ? (item.provider as AiDialogueProvider)
        : undefined
    const model = sanitizeShortLabel(item.model)
    seen.add(id)
    list.push(
      Object.freeze({
        id,
        name,
        ...(avatar ? { avatar } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
      }),
    )
  }
  return Object.freeze(list)
}

export function parseThemeAiDialogueSpeakers(
  themeConfig: unknown,
): readonly AiDialogueSpeakerPreset[] {
  if (!isPlainObject(themeConfig) || !isPlainObject(themeConfig.aiDialogue)) {
    return []
  }
  return parseAiDialogueSpeakers(themeConfig.aiDialogue.speakers)
}

export interface BuildSiteAiDialogueParticipantsInput {
  readonly ownerName?: string | null
  readonly ownerAvatar?: string | null
  readonly speakers?: readonly AiDialogueSpeakerPreset[] | unknown
}

export function buildSiteAiDialogueParticipants(
  input?: BuildSiteAiDialogueParticipantsInput,
): AiDialogueParticipants {
  const label =
    sanitizeShortLabel(input?.ownerName) || DEFAULT_AI_DIALOGUE_USER_LABEL
  const avatar = sanitizePersistentAvatarUrl(input?.ownerAvatar)
  const mergedSpeakers = parseAiDialogueSpeakers([
    ...SITE_AI_DIALOGUE_SPEAKERS,
    ...(Array.isArray(input?.speakers) ? input.speakers : []),
  ])

  if (
    label === DEFAULT_AI_DIALOGUE_USER_LABEL &&
    !avatar &&
    mergedSpeakers.length === 0
  ) {
    return DEFAULT_AI_DIALOGUE_PARTICIPANTS
  }

  return Object.freeze({
    user: Object.freeze({
      label,
      ...(avatar ? { avatar } : {}),
    }),
    ...(mergedSpeakers.length > 0 ? { speakers: mergedSpeakers } : {}),
  })
}

export function serializeAiDialogueParticipants(
  participants: AiDialogueParticipants | undefined,
): string {
  if (!participants) return ''
  return JSON.stringify({
    user: participants.user ?? null,
    speakers: participants.speakers ?? [],
  })
}
