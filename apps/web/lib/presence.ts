export type PresenceApp = { name: string; icon?: string };
export type PresenceMedia = { title: string; artist?: string; player?: string; duration?: number; elapsed?: number; at?: number };
export type PresenceTyping = { active: true; cps: number; at: number };
export type OwnerPresencePreview = { app: PresenceApp | null; media: PresenceMedia | null };
export type OwnerPresence = OwnerPresencePreview & { typing: PresenceTyping | null };

export type TypingSource = "ws" | "snapshot";

export type TimedPresenceState = {
  presence: OwnerPresence;
  ready: boolean;
  typingSource: TypingSource | null;
  typingReceivedAt: number | null;
  typingExpiresAt: number | null;
  lastTypingEndedAt: number | null;
};

export const WS_TYPING_TTL_MS = 12_000;
export const SNAPSHOT_TYPING_TTL_MS = 5_000;
export const THINKING_HOLD_MS = 30_000;
export const PRESENCE_READY_TIMEOUT_MS = 1_500;
export const MAX_TYPING_CPS = 20;

export const emptyPresence: OwnerPresence = { app: null, media: null, typing: null };

export const initialTimedPresence: TimedPresenceState = {
  presence: emptyPresence,
  ready: false,
  typingSource: null,
  typingReceivedAt: null,
  typingExpiresAt: null,
  lastTypingEndedAt: null,
};

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

function toApp(value: unknown): PresenceApp | null {
  const raw = (value ?? {}) as Record<string, unknown>;
  const name = text(raw.name);
  if (!name) return null;
  const app: PresenceApp = { name };
  const icon = text(raw.iconUrl);
  if (icon && /^https:\/\//i.test(icon)) app.icon = icon;
  return app;
}

function toMedia(value: unknown): PresenceMedia | null {
  const raw = (value ?? {}) as Record<string, unknown>;
  const title = text(raw.title);
  if (!title) return null;
  const media: PresenceMedia = { title };
  for (const key of ["artist", "player"] as const) {
    const val = text(raw[key]);
    if (val) media[key] = val;
  }
  for (const key of ["duration", "elapsed", "at"] as const) {
    const val = number(raw[key]);
    if (val !== undefined) media[key] = val;
  }
  return media;
}

function toTyping(value: unknown): PresenceTyping | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.active !== true) return null;
  const cps = number(raw.cps);
  if (cps === undefined || cps <= 0) return null;
  return {
    active: true,
    cps: Math.min(cps, MAX_TYPING_CPS),
    at: number(raw.at) ?? 0,
  };
}

export function presenceFromSnapshot(body: unknown): OwnerPresence {
  const raw = (body ?? {}) as Record<string, unknown>;
  return { app: toApp(raw.processInfo), media: toMedia(raw.mediaInfo), typing: toTyping(raw.typingInfo) };
}

export function applyPresenceEvent(state: OwnerPresence, message: unknown): OwnerPresence | null {
  if (!message || typeof message !== "object") return null;
  const { type, data } = message as { type?: unknown; data?: unknown };
  if (type === "fn#ps-update") return { ...state, app: toApp((data as { processInfo?: unknown } | null)?.processInfo) };
  if (type === "fn#media-update") return { ...state, media: toMedia(data) };
  if (type === "fn#typing-update") return { ...state, typing: toTyping(data) };
  return null;
}

export function isTypingLive(state: TimedPresenceState, now: number): boolean {
  return state.presence.typing !== null && state.typingExpiresAt !== null && now < state.typingExpiresAt;
}

function activeHold(lastTypingEndedAt: number | null, now: number): number | null {
  if (lastTypingEndedAt === null) return null;
  return now - lastTypingEndedAt >= 0 && now - lastTypingEndedAt < THINKING_HOLD_MS ? lastTypingEndedAt : null;
}

// 生产 GET /fn/ps/update 有 15 秒接口缓存，且跨时钟不可信：一律按本机接收时刻计寿命，未过期 WS 不被旧快照 null 覆盖
export function applySnapshot(
  state: TimedPresenceState,
  snapshot: OwnerPresence,
  now: number,
  { fromVisibilityReturn = false }: { fromVisibilityReturn?: boolean } = {},
): TimedPresenceState {
  const liveWs = state.typingSource === "ws" && isTypingLive(state, now);
  const wasLive = isTypingLive(state, now);
  const existingHold = activeHold(state.lastTypingEndedAt, now);

  if (liveWs) {
    return {
      ...state,
      ready: true,
      presence: { app: snapshot.app, media: snapshot.media, typing: state.presence.typing },
      lastTypingEndedAt: existingHold,
    };
  }

  if (snapshot.typing) {
    return {
      presence: { app: snapshot.app, media: snapshot.media, typing: snapshot.typing },
      ready: true,
      typingSource: "snapshot",
      typingReceivedAt: now,
      typingExpiresAt: now + SNAPSHOT_TYPING_TTL_MS,
      lastTypingEndedAt: null,
    };
  }

  const endedAt = state.ready && wasLive && !fromVisibilityReturn ? now : existingHold;
  return {
    presence: { app: snapshot.app, media: snapshot.media, typing: null },
    ready: true,
    typingSource: null,
    typingReceivedAt: null,
    typingExpiresAt: null,
    lastTypingEndedAt: endedAt,
  };
}

export function applyRealtimeMessage(
  state: TimedPresenceState,
  message: unknown,
  now: number,
  { visible = true }: { visible?: boolean } = {},
): TimedPresenceState {
  const nextPresence = applyPresenceEvent(state.presence, message);
  if (!nextPresence) return state;

  const { type } = message as { type?: unknown };
  const existingHold = activeHold(state.lastTypingEndedAt, now);

  if (type !== "fn#typing-update") {
    return {
      ...state,
      ready: true,
      presence: nextPresence,
      lastTypingEndedAt: existingHold,
    };
  }

  if (nextPresence.typing) {
    return {
      presence: nextPresence,
      ready: true,
      typingSource: "ws",
      typingReceivedAt: now,
      typingExpiresAt: now + WS_TYPING_TTL_MS,
      lastTypingEndedAt: null,
    };
  }

  const endedAt = visible && isTypingLive(state, now) ? now : existingHold;
  return {
    presence: nextPresence,
    ready: true,
    typingSource: null,
    typingReceivedAt: null,
    typingExpiresAt: null,
    lastTypingEndedAt: endedAt,
  };
}

export function reconcileClock(
  state: TimedPresenceState,
  now: number,
  { visible = true }: { visible?: boolean } = {},
): TimedPresenceState {
  let typing = state.presence.typing;
  let typingSource = state.typingSource;
  let typingReceivedAt = state.typingReceivedAt;
  let typingExpiresAt = state.typingExpiresAt;
  let lastTypingEndedAt = state.lastTypingEndedAt;
  let changed = false;

  if (typing !== null && typingExpiresAt !== null && now >= typingExpiresAt) {
    const expiredAt = typingExpiresAt;
    typing = null;
    typingSource = null;
    typingReceivedAt = null;
    typingExpiresAt = null;
    lastTypingEndedAt = visible && now - expiredAt < THINKING_HOLD_MS ? expiredAt : null;
    changed = true;
  }

  if (lastTypingEndedAt !== null && (now < lastTypingEndedAt || now - lastTypingEndedAt >= THINKING_HOLD_MS)) {
    lastTypingEndedAt = null;
    changed = true;
  }

  if (!changed) return state;
  return {
    ...state,
    presence: { ...state.presence, typing },
    typingSource,
    typingReceivedAt,
    typingExpiresAt,
    lastTypingEndedAt,
  };
}

export function markPresenceReady(state: TimedPresenceState): TimedPresenceState {
  return state.ready ? state : { ...state, ready: true };
}

export function nextPresenceDeadline(state: TimedPresenceState, now: number): number | null {
  if (state.presence.typing !== null && state.typingExpiresAt !== null) {
    return Math.max(now, state.typingExpiresAt);
  }
  if (state.lastTypingEndedAt !== null) {
    const end = state.lastTypingEndedAt + THINKING_HOLD_MS;
    return end > now ? end : now;
  }
  return null;
}

export function mediaPosition(media: PresenceMedia, now: number) {
  if (media.elapsed === undefined) return undefined;
  const position = media.elapsed + (media.at ? Math.max(0, now - media.at) / 1000 : 0);
  return media.duration ? Math.min(position, media.duration) : position;
}

export function formatClock(totalSeconds: number) {
  const s = Math.floor(totalSeconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
