// Core 云函数 /fn/ps/update（scripts/install-ps-function.mjs 安装）：
// - POST：按 process/media（Yohaku Companion，TTL 120s）与 typing（纯数字敲键频次，TTL 10s）分通道局部更新，互不读写/续期/清空；
// - GET：聚合返回 processName、processInfo、mediaInfo、typingInfo；
// - DELETE：带密钥清空全部通道。

type Process = { name: string; iconUrl?: string }
type Media = { title: string; artist?: string; player?: string; duration?: number; elapsed?: number; at?: number }
type Typing = { active: true; cps: number; at: number }
type TypingAction = { kind: 'set'; value: Typing } | { kind: 'clear' } | { kind: 'ignore' }
type Context = {
  req: { method: string; body?: unknown }
  isAuthenticated: boolean
  secret: { key?: unknown }
  storage: {
    cache: {
      get<T>(key: string): Promise<T | null>
      set(key: string, value: unknown, ttl?: number): Promise<void>
      del(key: string): Promise<void>
    }
  }
  broadcast?: (type: string, data: unknown) => void
  throws(status: number, message: string): never
}

const presenceTtl = 120
const typingTtl = 10
const seekTolerance = 5
const maxCps = 20
const cpsStep = 0.5
const cpsBroadcastDelta = 0.5
const typingRebroadcastMs = 4000

const hasOwn = (obj: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(obj, key)

function text(value: unknown, max: number) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function seconds(value: unknown, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined
}

function toProcess(value: unknown): Process | null {
  const raw = (typeof value === 'string' ? { name: value } : value ?? {}) as Record<string, unknown>
  const name = text(raw.name, 64)
  if (!name) return null
  const iconUrl = text(raw.iconUrl, 512)
  return iconUrl && /^https:\/\//i.test(iconUrl) ? { name, iconUrl } : { name }
}

function toMedia(value: unknown, now: number): Media | null {
  const raw = (value ?? {}) as Record<string, unknown>
  const title = text(raw.title, 128)
  if (!title) return null
  const media: Media = { title }
  const artist = text(raw.artist, 128)
  const player = text(raw.processName, 64)
  const duration = seconds(raw.duration, 24 * 3600)
  const elapsed = seconds(raw.elapsedTime, duration ?? 24 * 3600)
  if (artist) media.artist = artist
  if (player) media.player = player
  if (duration) media.duration = duration
  if (elapsed !== undefined) Object.assign(media, { elapsed, at: now })
  return media
}

// 非法形状一律忽略（不动现有状态），仅显式 null / active: false / cps <= 0 才清空；cps 取整到 0.5 档避免暴露精确键数
function parseTyping(value: unknown, now: number): TypingAction {
  if (value === null) return { kind: 'clear' }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'ignore' }
  const raw = value as Record<string, unknown>
  if (raw.active === false) return { kind: 'clear' }
  if ((raw.active === true || raw.active === undefined) && typeof raw.cps === 'number' && Number.isFinite(raw.cps) && raw.cps <= 0) {
    return { kind: 'clear' }
  }
  if (raw.active !== true) return { kind: 'ignore' }
  if (typeof raw.cps !== 'number' || !Number.isFinite(raw.cps)) return { kind: 'ignore' }
  const clamped = Math.min(raw.cps, maxCps)
  const cps = Math.max(cpsStep, Math.round(clamped / cpsStep) * cpsStep)
  return { kind: 'set', value: { active: true, cps, at: now } }
}

async function read(ctx: Context) {
  const [processInfo, mediaInfo, typingInfo] = await Promise.all([
    ctx.storage.cache.get<Process>('ps'),
    ctx.storage.cache.get<Media>('media'),
    ctx.storage.cache.get<Typing>('typing'),
  ])
  return {
    processName: processInfo?.name ?? null,
    processInfo: processInfo ?? null,
    mediaInfo: mediaInfo ?? null,
    typingInfo: typingInfo ?? null,
  }
}

const sameApp = (a: Process | null, b: Process | null) => a?.name === b?.name && a?.iconUrl === b?.iconUrl
const songOf = (media: Media | null) => JSON.stringify(media ? [media.title, media.artist, media.player] : null)
// Companion 仅在切歌/暂停/拖动时重采样，心跳原样重发旧进度；同一首歌且进度数字未变时沿用首次收到时间
const sameSample = (before: Media | null, media: Media | null) =>
  songOf(before) === songOf(media) && before?.elapsed !== undefined && before.elapsed === media?.elapsed && Boolean(before.at)
function sameSong(before: Media | null, media: Media | null, now: number) {
  if (songOf(before) !== songOf(media)) return false
  if (before?.elapsed === undefined || !before.at || media?.elapsed === undefined || sameSample(before, media)) return true
  return Math.abs(before.elapsed + (now - before.at) / 1000 - media.elapsed) <= seekTolerance
}

async function savePresenceKey(ctx: Context, key: 'ps' | 'media', value: Process | Media | null) {
  if (value) await ctx.storage.cache.set(key, value, presenceTtl)
  else await ctx.storage.cache.del(key)
}

async function updatePresence(ctx: Context, body: Record<string, unknown> | null, now: number) {
  const [beforeProcess, beforeMedia] = await Promise.all([
    ctx.storage.cache.get<Process>('ps'),
    ctx.storage.cache.get<Media>('media'),
  ])
  const process = body ? toProcess(body.process) : null
  const media = body ? toMedia(body.media, now) : null
  if (media && sameSample(beforeMedia, media)) media.at = beforeMedia?.at
  if (!sameApp(beforeProcess, process)) {
    ctx.broadcast?.('ps-update', { processInfo: process, process: process?.name ?? null, ts: now })
  }
  if (!sameSong(beforeMedia, media, now)) ctx.broadcast?.('media-update', media)
  await Promise.all([savePresenceKey(ctx, 'ps', process), savePresenceKey(ctx, 'media', media)])
  return { processName: process?.name ?? null, processInfo: process, mediaInfo: media }
}

async function updateTyping(ctx: Context, rawTyping: unknown, now: number) {
  const action = parseTyping(rawTyping, now)
  if (action.kind === 'ignore') return {}

  const before = await ctx.storage.cache.get<Typing>('typing')
  if (action.kind === 'clear') {
    if (before) ctx.broadcast?.('typing-update', null)
    await ctx.storage.cache.del('typing')
    return { typingInfo: null }
  }

  const next = action.value
  const shouldBroadcast =
    !before ||
    Math.abs(next.cps - before.cps) >= cpsBroadcastDelta ||
    now - before.at >= typingRebroadcastMs

  // 不广播的心跳只续 Redis TTL、保留上次已广播的 cps 与 at，确保 4s 续播与缓慢爬升基准不被心跳覆盖
  const stored = shouldBroadcast ? next : before
  if (shouldBroadcast) ctx.broadcast?.('typing-update', next)
  await ctx.storage.cache.set('typing', stored, typingTtl)
  return { typingInfo: stored }
}

async function update(ctx: Context, body: Record<string, unknown> | null) {
  const now = Date.now()
  if (body === null) {
    const [presence, typing] = await Promise.all([
      updatePresence(ctx, null, now),
      updateTyping(ctx, null, now),
    ])
    return { ok: 1, ...presence, ...typing }
  }

  const hasPresence = hasOwn(body, 'process') || hasOwn(body, 'media')
  const hasTyping = hasOwn(body, 'typing')
  const runPresence = hasPresence || !hasTyping

  const [presence, typing] = await Promise.all([
    runPresence ? updatePresence(ctx, body, now) : Promise.resolve({}),
    hasTyping ? updateTyping(ctx, body.typing, now) : Promise.resolve({}),
  ])
  return { ok: 1, ...presence, ...typing }
}

export default async function handler(ctx: Context) {
  const method = String(ctx.req.method).toUpperCase()
  if (method === 'GET') return read(ctx)
  if (method !== 'POST' && method !== 'DELETE') ctx.throws(405, 'Method Not Allowed')
  const body =
    ctx.req.body && typeof ctx.req.body === 'object' && !Array.isArray(ctx.req.body)
      ? (ctx.req.body as Record<string, unknown>)
      : {}
  const key = ctx.secret?.key
  if (!ctx.isAuthenticated && (typeof key !== 'string' || !key || body.key !== key)) ctx.throws(401, 'Unauthorized')
  return update(ctx, method === 'DELETE' ? null : body)
}
