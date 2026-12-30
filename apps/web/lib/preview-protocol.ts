// /preview 桌面实时预览协议（零 React/Next 依赖，供服务端、客户端与离线测试共用）。

import { safeUrl } from "./safe-url";
import { parseNoteMeta, type NoteBanner } from "./note-extras";

export type PreviewRenderData = {
  id: string;
  title: string;
  subtitle?: string;
  text: string;
  created?: string;
  mood?: string;
  weather?: string;
  cover?: string;
  banner?: NoteBanner;
};

const DEV_PREVIEW_ORIGINS = [
  "http://127.0.0.1:9528",
  "http://localhost:9528",
  "http://127.0.0.1:2323",
  "http://localhost:2323",
];

function toOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * 汇总允许连接 /preview 的后台来源白名单：
 * - PREVIEW_ALLOWED_ORIGINS（逗号分隔）
 * - ADMIN_URL / MIX_SPACE_ADMIN_URL / NEXT_PUBLIC_ADMIN_URL
 * - 当前站点 siteUrl 同源
 * - 非生产环境自动放行本地开发后台端口
 */
export function resolveAllowedPreviewOrigins(
  env: Record<string, string | undefined>,
  siteUrl?: string | null,
): string[] {
  const candidates: string[] = [];
  const addList = (value?: string) => {
    if (!value) return;
    for (const part of value.split(",")) {
      const origin = toOrigin(part);
      if (origin) candidates.push(origin);
    }
  };
  addList(env.PREVIEW_ALLOWED_ORIGINS);
  addList(env.ADMIN_URL);
  addList(env.MIX_SPACE_ADMIN_URL);
  addList(env.NEXT_PUBLIC_ADMIN_URL);
  const siteOrigin = toOrigin(siteUrl);
  if (siteOrigin) candidates.push(siteOrigin);
  if (env.NODE_ENV !== "production") {
    candidates.push(...DEV_PREVIEW_ORIGINS);
  }
  return [...new Set(candidates)];
}

export function isAllowedPreviewOrigin(
  candidateOrigin: string | null | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (!candidateOrigin || typeof candidateOrigin !== "string") return false;
  const normalized = toOrigin(candidateOrigin);
  if (!normalized || normalized !== candidateOrigin) return false;
  return allowedOrigins.includes(normalized);
}

/**
 * 校验并提取来自后台预览窗口的 postMessage 载荷：
 * 仅白名单保留渲染所需字段，丢弃 password、location、coordinates 等敏感字段。
 */
export function parsePreviewMessage(
  raw: unknown,
  expectedKey: string,
): PreviewRenderData | null {
  if (!expectedKey) return null;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const envelope = parsed as Record<string, unknown>;
  if (envelope.type !== "preview" || envelope.key !== expectedKey) return null;
  if (!envelope.data || typeof envelope.data !== "object") return null;
  const data = envelope.data as Record<string, unknown>;
  const str = (value: unknown) => (typeof value === "string" ? value : undefined);
  const { cover, banner } = parseNoteMeta(data.meta);
  const directCover = safeUrl(str(data.cover));
  return {
    id: str(data.id) ?? "preview",
    title: str(data.title) ?? "",
    subtitle: str(data.subtitle),
    text: str(data.text) ?? "",
    created: str(data.created),
    mood: str(data.mood),
    weather: str(data.weather),
    cover: cover ?? directCover ?? undefined,
    banner: banner ?? undefined,
  };
}
