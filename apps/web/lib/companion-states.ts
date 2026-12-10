import { isFocusedActivityApp } from "./companion-activity";
import {
  MAX_TYPING_CPS,
  THINKING_HOLD_MS,
  type PresenceApp,
  type PresenceMedia,
  type PresenceTyping,
} from "./presence";

export type CompanionStateId = "typing" | "thinking" | "idle" | "sleep";
export type CompanionDisplayKey = CompanionStateId | "listening";

export type CompanionStateSpec = {
  id: CompanionStateId;
  frameSize: 384;
  columns: number;
  rows: number;
  frames: number;
  durationsMs: readonly number[];
  staticFrame: number;
  speedDriver: "cps" | "fixed";
};

export const COMPANION_STATE_IDS: readonly CompanionStateId[] = ["typing", "thinking", "idle", "sleep"];
export const COMPANION_DISPLAY_KEYS: readonly CompanionDisplayKey[] = ["typing", "thinking", "idle", "listening", "sleep"];

export const COMPANION_STATES: Readonly<Record<CompanionStateId, CompanionStateSpec>> = Object.freeze({
  typing: Object.freeze({
    id: "typing",
    frameSize: 384,
    columns: 3,
    rows: 2,
    frames: 6,
    durationsMs: [150, 150, 150, 150, 150, 150],
    staticFrame: 0,
    speedDriver: "cps",
  }),
  thinking: Object.freeze({
    id: "thinking",
    frameSize: 384,
    columns: 1,
    rows: 1,
    frames: 1,
    durationsMs: [0],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
  idle: Object.freeze({
    id: "idle",
    frameSize: 384,
    columns: 2,
    rows: 1,
    frames: 2,
    durationsMs: [2800, 150],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
  sleep: Object.freeze({
    id: "sleep",
    frameSize: 384,
    columns: 3,
    rows: 2,
    frames: 6,
    durationsMs: [500, 500, 500, 500, 500, 500],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
});

export const ANNOUNCE_COOLDOWN_MS = 30_000;
export const ANNOUNCE_DURATION_MS = 4_000;

export type ResolveCompanionInput = {
  app: PresenceApp | null;
  media: PresenceMedia | null;
  typing: PresenceTyping | null;
  typingExpiresAt: number | null;
  lastTypingEndedAt: number | null;
  now: number;
};

export type CompanionResolution = {
  state: CompanionStateId;
  listening: boolean;
  displayKey: CompanionDisplayKey;
  cps: number;
  nextExpiryAt: number | null;
};

export function clampCps(cps: number): number {
  if (!Number.isFinite(cps) || cps <= 0) return 0;
  return Math.min(cps, MAX_TYPING_CPS);
}

export function cpsToFrameMs(cps: number): number {
  const c = clampCps(cps);
  if (c <= 1) return 220;
  if (c <= 4) return 220 - ((c - 1) / 3) * 70;
  if (c <= 8) return 150 - ((c - 4) / 4) * 60;
  if (c < 12) return 90 - ((c - 8) / 4) * 25;
  return 65;
}

export function resolveCompanionState(input: ResolveCompanionInput): CompanionResolution {
  const { app, media, typing, typingExpiresAt, lastTypingEndedAt, now } = input;
  const typingLive = typing !== null && typing.active && typing.cps > 0 && typingExpiresAt !== null && now < typingExpiresAt;

  if (typingLive) {
    return {
      state: "typing",
      listening: false,
      displayKey: "typing",
      cps: clampCps(typing.cps),
      nextExpiryAt: typingExpiresAt,
    };
  }

  const online = Boolean(app || media);
  const holdActive = lastTypingEndedAt !== null && now >= lastTypingEndedAt && now - lastTypingEndedAt < THINKING_HOLD_MS;
  const focused = online && isFocusedActivityApp(app?.name);

  if (focused || holdActive) {
    return {
      state: "thinking",
      listening: false,
      displayKey: "thinking",
      cps: 0,
      nextExpiryAt: holdActive ? lastTypingEndedAt + THINKING_HOLD_MS : null,
    };
  }

  if (online) {
    const listening = Boolean(media);
    return {
      state: "idle",
      listening,
      displayKey: listening ? "listening" : "idle",
      cps: 0,
      nextExpiryAt: null,
    };
  }

  return {
    state: "sleep",
    listening: false,
    displayKey: "sleep",
    cps: 0,
    nextExpiryAt: null,
  };
}

export function shouldAnnounceCompanionChange({
  prevKey,
  nextKey,
  lastAnnouncedAt,
  now,
}: {
  prevKey: CompanionDisplayKey | null;
  nextKey: CompanionDisplayKey;
  lastAnnouncedAt: number | null;
  now: number;
}): boolean {
  if (prevKey === null || prevKey === nextKey) return false;
  if (
    (prevKey === "typing" && nextKey === "thinking") ||
    (prevKey === "thinking" && nextKey === "typing")
  ) {
    return false;
  }
  if (lastAnnouncedAt !== null && now - lastAnnouncedAt < ANNOUNCE_COOLDOWN_MS) {
    return false;
  }
  return true;
}

export function companionTextLang(locale: string, text: string, zhSource: string): "zh-CN" | undefined {
  return locale !== "zh" && text === zhSource ? "zh-CN" : undefined;
}

// 读屏的“区域：状态”。前半句以中日文结尾用全角冒号，否则（英文等）用半角冒号加空格；
// 看文字不看站点语言，所以外文页面没有译文、退回中文时也用全角
const CJK_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]$/u;
export function companionRegionLabel(region: string, status: string): string {
  return CJK_END.test(region) ? `${region}：${status}` : `${region}: ${status}`;
}
