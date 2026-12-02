import { formatDate } from "./date";

export type NotebookImage = {
  path: string;
  alt?: string;
  width?: number;
  height?: number;
  hash: string;
};

export type NotebookProfileAvatar = Pick<NotebookImage, "path" | "hash" | "width" | "height">;

export type NotebookProfile = {
  name: string;
  handle?: string;
  bio?: string;
  avatar?: NotebookProfileAvatar;
};

export type NotebookEntry = {
  id: string;
  publishedAt: string;
  updatedAt?: string;
  tags: string[];
  content: string;
  images: NotebookImage[];
};

export type NotebookIndex = {
  version: 1;
  generatedAt: string;
  profile?: NotebookProfile;
  entries: NotebookEntry[];
};

export type NotebookMediaLayout = "strip" | "single" | "grid-2" | "grid-3" | "grid-4";

export const NOTEBOOK_PAGE_SIZE = 20;

export type NotebookMediaView = "all" | "media" | "comic";

export type NotebookFilterState = {
  view: NotebookMediaView;
  tag?: string;
  day?: string;
  id?: string;
  page: number;
};

export type NotebookActivityDay = {
  date: string;
  count: number;
  hasMedia: boolean;
  hasComic: boolean;
  latestEntryId?: string;
};

export type NotebookActivitySummary = {
  days: NotebookActivityDay[];
  activeDays: number;
  totalEntries: number;
};

export type NotebookPagination = {
  currentPage: number;
  totalPage: number;
  size: number;
  total: number;
  hasPrevPage: boolean;
  hasNextPage: boolean;
};

export type NotebookErrorCode =
  | "source_unconfigured"
  | "source_invalid_config"
  | "local_read_failed"
  | "remote_fetch_failed"
  | "invalid_json"
  | "invalid_schema"
  | "unknown";

export class NotebookError extends Error {
  constructor(
    public readonly code: NotebookErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NotebookError";
  }
}

export function getNotebookErrorCode(error: unknown): NotebookErrorCode {
  return error instanceof NotebookError ? error.code : "unknown";
}

export const NOTEBOOK_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const NOTEBOOK_HASH_RE = /^[a-f0-9]{8,16}$/;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PROFILE_HANDLE_RE = /^@[a-zA-Z0-9._-]{1,40}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const BIO_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const SHANGHAI_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const INVALID_XML_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const NOTEBOOK_IMAGE_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

export function isNotebookId(value: string): boolean {
  return NOTEBOOK_ID_RE.test(value);
}

// 严格校验 1..3 层安全路径段与光栅图片扩展名（拒绝 ..、隐藏文件、反斜杠与 .svg）
export function parseNotebookAssetPath(input: string | readonly string[]): { relPath: string; ext: string; mime: string } | null {
  let segments: readonly string[];
  if (typeof input === "string") {
    if (!input || input.startsWith("/") || input.endsWith("/") || input.includes("\\")) return null;
    segments = input.split("/");
  } else {
    segments = input;
  }
  if (segments.length < 1 || segments.length > 3) return null;
  for (const segment of segments) {
    if (!SEGMENT_RE.test(segment) || segment.includes("..")) return null;
  }
  const filename = segments[segments.length - 1];
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = filename.slice(dot).toLowerCase();
  const mime = Object.hasOwn(NOTEBOOK_IMAGE_MIME, ext) ? NOTEBOOK_IMAGE_MIME[ext] : undefined;
  if (!mime) return null;
  return { relPath: segments.join("/"), ext, mime };
}

export function notebookMediaUrl(image: Pick<NotebookImage, "path" | "hash">): string {
  const parsed = parseNotebookAssetPath(image.path);
  if (!parsed || !NOTEBOOK_HASH_RE.test(image.hash)) {
    throw new Error(`Notebook 图片路径或哈希无效: ${image.path}`);
  }
  const encoded = parsed.relPath.split("/").map(encodeURIComponent).join("/");
  return `/api/notebook/media/${encoded}?v=${encodeURIComponent(image.hash)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function schemaError(message: string): NotebookError {
  return new NotebookError("invalid_schema", message);
}

type ParsedIsoInstant = { epochSec: number; fracNs: number };

function parseIsoTimestampParts(
  value: string,
  makeError: (message: string) => Error,
  field: string,
): ParsedIsoInstant {
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) throw makeError(`Notebook ${field} 必须是带时区的 ISO 8601 时间戳`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw makeError(`Notebook ${field} 时间分量越界`);
  }
  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const tzHour = Number(match[10]);
    const tzMinute = Number(match[11]);
    if (tzHour > 23 || tzMinute > 59) throw makeError(`Notebook ${field} 时区偏移越界`);
    offsetMinutes = (match[9] === "+" ? 1 : -1) * (tzHour * 60 + tzMinute);
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw makeError(`Notebook ${field} 不是真实存在的日历日期`);
  }
  return {
    epochSec: utcMs / 1000 - offsetMinutes * 60,
    fracNs: Number((match[7] ?? "").padEnd(9, "0")),
  };
}

function compareParsedInstants(a: ParsedIsoInstant, b: ParsedIsoInstant): -1 | 0 | 1 {
  if (a.epochSec !== b.epochSec) return a.epochSec < b.epochSec ? -1 : 1;
  if (a.fracNs !== b.fracNs) return a.fracNs < b.fracNs ? -1 : 1;
  return 0;
}

export function compareNotebookTimestamps(a: string, b: string): -1 | 0 | 1 {
  const aInstant = parseIsoTimestampParts(a, (msg) => new RangeError(msg), "timestamp");
  const bInstant = parseIsoTimestampParts(b, (msg) => new RangeError(msg), "timestamp");
  return compareParsedInstants(aInstant, bInstant);
}

function parseIsoTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string") throw schemaError(`Notebook ${field} 必须是字符串`);
  parseIsoTimestampParts(value, schemaError, field);
  return value;
}

function parsePositiveInt(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw schemaError(`Notebook ${field} 必须是正整数`);
  }
  return value;
}

function parseAssetRef(raw: unknown, field: string): NotebookProfileAvatar {
  if (!isRecord(raw)) throw schemaError(`Notebook ${field} 必须是对象`);
  if (typeof raw.path !== "string") throw schemaError(`Notebook ${field}.path 缺失`);
  const asset = parseNotebookAssetPath(raw.path);
  if (!asset) throw schemaError(`Notebook ${field}.path 非法: ${raw.path}`);
  if (typeof raw.hash !== "string" || !NOTEBOOK_HASH_RE.test(raw.hash)) {
    throw schemaError(`Notebook ${field}.hash 格式无效`);
  }
  const width = parsePositiveInt(raw.width, `${field}.width`);
  const height = parsePositiveInt(raw.height, `${field}.height`);
  return {
    path: asset.relPath,
    hash: raw.hash,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

function parseImage(raw: unknown, index: number): NotebookImage {
  if (!isRecord(raw)) throw schemaError(`Notebook images[${index}] 必须是对象`);
  const base = parseAssetRef(raw, `images[${index}]`);
  if (raw.alt !== undefined && (typeof raw.alt !== "string" || raw.alt.length > 200)) {
    throw schemaError(`Notebook images[${index}].alt 无效`);
  }
  return {
    ...base,
    ...(raw.alt ? { alt: raw.alt } : {}),
  };
}

function parseProfile(raw: unknown): NotebookProfile {
  if (!isRecord(raw)) throw schemaError("Notebook profile 必须是对象");
  if (typeof raw.name !== "string") throw schemaError("Notebook profile.name 必须是字符串");
  const name = raw.name.trim();
  if (!name || name.length > 60 || CONTROL_CHAR_RE.test(name)) {
    throw schemaError("Notebook profile.name 无效");
  }

  let handle: string | undefined;
  if (raw.handle !== undefined) {
    if (typeof raw.handle !== "string") throw schemaError("Notebook profile.handle 必须是字符串");
    const trimmed = raw.handle.trim();
    if (!PROFILE_HANDLE_RE.test(trimmed)) {
      throw schemaError("Notebook profile.handle 格式无效");
    }
    handle = trimmed;
  }

  let bio: string | undefined;
  if (raw.bio !== undefined) {
    if (typeof raw.bio !== "string") throw schemaError("Notebook profile.bio 必须是字符串");
    const trimmed = raw.bio.trim();
    if (!trimmed || trimmed.length > 200 || BIO_CONTROL_CHAR_RE.test(trimmed)) {
      throw schemaError("Notebook profile.bio 无效");
    }
    bio = trimmed;
  }

  const avatar = raw.avatar === undefined ? undefined : parseAssetRef(raw.avatar, "profile.avatar");
  return {
    name,
    ...(handle ? { handle } : {}),
    ...(bio ? { bio } : {}),
    ...(avatar ? { avatar } : {}),
  };
}

function parseEntry(raw: unknown, index: number): NotebookEntry {
  if (!isRecord(raw)) throw schemaError(`Notebook entries[${index}] 必须是对象`);
  if (raw.status !== undefined && raw.status !== "published") {
    throw schemaError(`Notebook entries[${index}].status 非公开态`);
  }
  if (typeof raw.id !== "string" || !NOTEBOOK_ID_RE.test(raw.id)) {
    throw schemaError(`Notebook entries[${index}].id 格式无效`);
  }
  const publishedAt = parseIsoTimestamp(raw.publishedAt, `entries[${index}].publishedAt`);
  const updatedAt = raw.updatedAt === undefined ? undefined : parseIsoTimestamp(raw.updatedAt, `entries[${index}].updatedAt`);
  if (typeof raw.content !== "string") {
    throw schemaError(`Notebook entries[${index}].content 必须是字符串`);
  }
  if (!Array.isArray(raw.tags)) throw schemaError(`Notebook entries[${index}].tags 必须是数组`);
  const tagSet = new Set<string>();
  for (const tag of raw.tags) {
    if (typeof tag !== "string" || !tag.trim()) {
      throw schemaError(`Notebook entries[${index}].tags 含非法标签`);
    }
    tagSet.add(tag.trim());
  }
  if (!Array.isArray(raw.images)) {
    throw schemaError(`Notebook entries[${index}].images 必须是数组`);
  }
  const images = raw.images.map((item, imgIndex) => parseImage(item, imgIndex));
  if (!raw.content.trim() && images.length === 0) {
    throw schemaError(`Notebook entries[${index}] 正文与图片不能同时为空`);
  }
  return {
    id: raw.id,
    publishedAt,
    ...(updatedAt ? { updatedAt } : {}),
    tags: [...tagSet],
    content: raw.content,
    images,
  };
}

export function parseNotebookIndex(raw: unknown): NotebookIndex {
  if (!isRecord(raw)) throw schemaError("Notebook index.json 根节点必须是对象");
  if (raw.version !== 1) throw schemaError(`Notebook index.json 版本不受支持: ${String(raw.version)}`);
  const generatedAt = parseIsoTimestamp(raw.generatedAt, "generatedAt");
  const profile = raw.profile === undefined ? undefined : parseProfile(raw.profile);
  if (!Array.isArray(raw.entries)) throw schemaError("Notebook index.json 缺少 entries 数组");

  const mediaHashes = new Map<string, string>();
  const registerMedia = (asset: Pick<NotebookImage, "path" | "hash">) => {
    const existing = mediaHashes.get(asset.path);
    if (existing !== undefined && existing !== asset.hash) {
      throw schemaError(`Notebook 媒体路径存在冲突哈希: ${asset.path}`);
    }
    mediaHashes.set(asset.path, asset.hash);
  };
  if (profile?.avatar) registerMedia(profile.avatar);

  const seen = new Set<string>();
  const entries = raw.entries.map((item, index) => {
    const entry = parseEntry(item, index);
    if (seen.has(entry.id)) throw schemaError(`Notebook index.json 存在重复 id: ${entry.id}`);
    seen.add(entry.id);
    for (const image of entry.images) registerMedia(image);
    return entry;
  });
  entries.sort((a, b) => compareNotebookTimestamps(b.publishedAt, a.publishedAt) || a.id.localeCompare(b.id));
  return {
    version: 1,
    generatedAt,
    ...(profile ? { profile } : {}),
    entries,
  };
}

export function isTallVerticalStrip(image: Pick<NotebookImage, "width" | "height">): boolean {
  return Boolean(image.width && image.height && image.height / image.width > 2);
}

// 前端纯按图片数量与自然宽高比自动排版，无需数据模型手工指定布局
export function notebookImageLayout(images: readonly Pick<NotebookImage, "width" | "height">[]): NotebookMediaLayout {
  if (images.length === 1) {
    return isTallVerticalStrip(images[0]) ? "strip" : "single";
  }
  if (images.length === 2) return "grid-2";
  if (images.length === 3) return "grid-3";
  return "grid-4";
}

export function parseNotebookMediaView(value: string | undefined): NotebookMediaView | null {
  if (value === undefined || value === "" || value === "all") return "all";
  if (value === "media" || value === "comic") return value;
  return null;
}

// 仅严格 4 张四格漫画或单张长竖条漫归入 comic，5 张及以上普通配图不归入 comic
export function isNotebookComicEntry(entry: Pick<NotebookEntry, "images">): boolean {
  if (entry.images.length === 4) return true;
  return entry.images.length === 1 && isTallVerticalStrip(entry.images[0]);
}

export function matchesNotebookMediaView(entry: Pick<NotebookEntry, "images">, view: NotebookMediaView): boolean {
  switch (view) {
    case "all":
      return true;
    case "media":
      return entry.images.length > 0;
    case "comic":
      return isNotebookComicEntry(entry);
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}

export function filterNotebookByView(entries: readonly NotebookEntry[], view: NotebookMediaView): NotebookEntry[] {
  return view === "all" ? [...entries] : entries.filter((entry) => matchesNotebookMediaView(entry, view));
}

export function countNotebookViews(entries: readonly NotebookEntry[]): Record<NotebookMediaView, number> {
  let media = 0;
  let comic = 0;
  for (const entry of entries) {
    if (entry.images.length > 0) media += 1;
    if (isNotebookComicEntry(entry)) comic += 1;
  }
  return { all: entries.length, media, comic };
}

function formatUtcDateKey(ms: number): string {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

export function parseNotebookDay(value: string | undefined): string | null {
  if (!value) return null;
  const match = SHANGHAI_DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return isValidCalendarDate(year, month, day) ? value : null;
}

// 仅接受东八区自然日 YYYY-MM-DD、严格带时区 ISO 8601、Date 或 epoch 毫秒，彻底杜绝宿主时区漂移
export function toShanghaiDateKey(value: string | Date | number): string {
  if (typeof value === "string") {
    if (SHANGHAI_DATE_RE.test(value)) {
      const validDay = parseNotebookDay(value);
      if (!validDay) throw new RangeError(`Invalid calendar date: ${value}`);
      return validDay;
    }
    const instant = parseIsoTimestampParts(value, (msg) => new RangeError(msg), "timestamp");
    return formatUtcDateKey(instant.epochSec * 1000);
  }
  const ms = typeof value === "number" ? value : Object.prototype.toString.call(value) === "[object Date]" ? value.getTime() : Number.NaN;
  if (!Number.isFinite(ms)) throw new RangeError(`Invalid timestamp: ${String(value)}`);
  return formatUtcDateKey(ms);
}

// 按东八区日期聚合近 N 日（默认 14 日）星点活跃度，使用纯 UTC+8 日历算术不受运行环境时区影响
export function computeNotebookActivity(
  entries: readonly NotebookEntry[],
  { days = 14, endDate }: { days?: number; endDate?: string | Date | number } = {},
): NotebookActivitySummary {
  if (!Number.isInteger(days) || days < 1) {
    throw new RangeError(`Notebook activity days must be a positive integer: ${String(days)}`);
  }
  const endKey = toShanghaiDateKey(endDate ?? Date.now());
  const [endYear, endMonth, endDay] = endKey.split("-").map(Number);
  const endUtcMs = Date.UTC(endYear, endMonth - 1, endDay);
  const startUtcMs = endUtcMs - (days - 1) * DAY_MS;

  const byDay = new Map<
    string,
    { count: number; hasMedia: boolean; hasComic: boolean; latestEntryId: string; latestInstant: ParsedIsoInstant }
  >();

  for (const entry of entries) {
    let instant: ParsedIsoInstant;
    try {
      instant = parseIsoTimestampParts(entry.publishedAt, (msg) => new RangeError(msg), "publishedAt");
    } catch {
      continue;
    }
    const key = formatUtcDateKey(instant.epochSec * 1000);
    const [year, month, day] = key.split("-").map(Number);
    const dayUtcMs = Date.UTC(year, month - 1, day);
    if (dayUtcMs < startUtcMs || dayUtcMs > endUtcMs) continue;

    const hasMedia = entry.images.length > 0;
    const hasComic = isNotebookComicEntry(entry);
    const bucket = byDay.get(key);
    if (!bucket) {
      byDay.set(key, { count: 1, hasMedia, hasComic, latestEntryId: entry.id, latestInstant: instant });
    } else {
      bucket.count += 1;
      if (hasMedia) bucket.hasMedia = true;
      if (hasComic) bucket.hasComic = true;
      const cmp = compareParsedInstants(instant, bucket.latestInstant);
      if (cmp > 0 || (cmp === 0 && entry.id.localeCompare(bucket.latestEntryId) < 0)) {
        bucket.latestEntryId = entry.id;
        bucket.latestInstant = instant;
      }
    }
  }

  const resultDays: NotebookActivityDay[] = [];
  let activeDays = 0;
  let totalEntries = 0;

  for (let offset = days - 1; offset >= 0; offset--) {
    const current = new Date(endUtcMs - offset * DAY_MS);
    const date = `${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, "0")}-${String(current.getUTCDate()).padStart(2, "0")}`;
    const bucket = byDay.get(date);
    if (bucket) {
      activeDays += 1;
      totalEntries += bucket.count;
      resultDays.push({
        date,
        count: bucket.count,
        hasMedia: bucket.hasMedia,
        hasComic: bucket.hasComic,
        latestEntryId: bucket.latestEntryId,
      });
    } else {
      resultDays.push({ date, count: 0, hasMedia: false, hasComic: false });
    }
  }

  return { days: resultDays, activeDays, totalEntries };
}

export function collectNotebookTags(entries: readonly NotebookEntry[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

export function paginateNotebookEntries(
  entries: readonly NotebookEntry[],
  {
    page = 1,
    size = 20,
    tag,
    view = "all",
    day,
    id,
  }: { page?: number; size?: number; tag?: string; view?: NotebookMediaView; day?: string; id?: string } = {},
): { data: NotebookEntry[]; pagination: NotebookPagination } {
  const filtered = id
    ? entries.filter((entry) => entry.id === id)
    : entries.filter(
        (entry) =>
          matchesNotebookMediaView(entry, view) &&
          (!tag || entry.tags.includes(tag)) &&
          (!day || toShanghaiDateKey(entry.publishedAt) === day),
      );
  const total = filtered.length;
  const totalPage = Math.max(1, Math.ceil(total / size));
  const start = (page - 1) * size;
  return {
    data: filtered.slice(start, start + size),
    pagination: {
      currentPage: page,
      totalPage,
      size,
      total,
      hasPrevPage: page > 1,
      hasNextPage: page < totalPage,
    },
  };
}

export function notebookEntryTitle(entry: Pick<NotebookEntry, "content" | "publishedAt">): string {
  const firstLine = entry.content
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replace(/^>\s*/, "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[`*_~]/g, "")
        .trim(),
    )
    .find(Boolean);
  if (!firstLine) return `小本子 · ${formatDate(entry.publishedAt)}`;
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
}

function escapeAttr(value: string): string {
  return value
    .replace(INVALID_XML_RE, "")
    .replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);
}

export function resolveFeedHttpUrl(value: string | undefined, baseUrl: string): string | undefined {
  const raw = value?.trim();
  if (!raw || raw.startsWith("//") || raw.includes("\\")) return undefined;
  if (SCHEME_RE.test(raw) && !/^https?:\/\//i.test(raw)) return undefined;
  try {
    const parsed = new URL(raw, baseUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

const NOTEBOOK_LINK_BASE = "https://notebook.invalid/notebook";

// 复用 resolveFeedHttpUrl：放行合法相对站内链接（含 ./posts、/posts、?tag=...、#sec）与无凭据 http(s) 外链
export function safeNotebookLinkHref(value: string | undefined): { href: string; external: boolean } | null {
  const raw = value?.trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  const resolved = resolveFeedHttpUrl(raw, NOTEBOOK_LINK_BASE);
  if (!resolved) return null;
  if (/^https?:\/\//i.test(raw)) {
    return { href: resolved, external: true };
  }
  if (raw.startsWith("#")) {
    return { href: raw, external: false };
  }
  const parsed = new URL(resolved);
  if (parsed.pathname.startsWith("//")) return null;
  return { href: `${parsed.pathname}${parsed.search}${parsed.hash}`, external: false };
}

export function notebookHref({
  tag,
  view,
  day,
  id,
  page = 1,
}: {
  tag?: string;
  view?: NotebookMediaView;
  day?: string;
  id?: string;
  page?: number;
}): string {
  if (id) return `/notebook?id=${encodeURIComponent(id)}`;
  const params = new URLSearchParams();
  if (view && view !== "all") params.set("view", view);
  if (day) params.set("day", day);
  if (tag) params.set("tag", tag);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/notebook?${query}` : "/notebook";
}

export function parseNotebookSearch(
  search: string,
  validEntryIds?: ReadonlySet<string>,
): NotebookFilterState {
  const params = new URLSearchParams(search);
  const rawId = params.get("id")?.trim();
  if (rawId && isNotebookId(rawId) && (!validEntryIds || validEntryIds.has(rawId))) {
    return { view: "all", id: rawId, page: 1 };
  }
  const parsedView = parseNotebookMediaView(params.get("view") ?? undefined) ?? "all";
  const parsedDay = parseNotebookDay(params.get("day") ?? undefined) ?? undefined;
  const rawTag = params.get("tag")?.trim() || undefined;
  const rawPage = params.get("page");
  const parsedPage = rawPage && /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1;
  return {
    view: parsedView,
    ...(rawTag ? { tag: rawTag } : {}),
    ...(parsedDay ? { day: parsedDay } : {}),
    page: Number.isSafeInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1,
  };
}

// 严格查询参数校验（供 proxy.ts 与服务端 NotebookList 共用）：任何非法/空/重复参数均返回 null 触发真实 HTTP 404
export function parseNotebookStrictQuery(
  input: URLSearchParams | Readonly<Record<string, string | string[] | undefined>>,
): NotebookFilterState | null {
  const readSingle = (key: string): { ok: true; value: string | undefined } | { ok: false } => {
    if (input instanceof URLSearchParams) {
      const values = input.getAll(key);
      if (values.length === 0) return { ok: true, value: undefined };
      if (values.length > 1) return { ok: false };
      return { ok: true, value: values[0] };
    }
    const raw = input[key];
    if (raw === undefined) return { ok: true, value: undefined };
    if (typeof raw !== "string") return { ok: false };
    return { ok: true, value: raw };
  };

  const pageParam = readSingle("page");
  if (!pageParam.ok) return null;
  const rawPage = pageParam.value ?? "1";
  if (!/^[1-9]\d*$/.test(rawPage)) return null;
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page)) return null;

  const idParam = readSingle("id");
  if (!idParam.ok) return null;
  let id: string | undefined;
  if (idParam.value !== undefined) {
    if (!isNotebookId(idParam.value) || page !== 1) return null;
    id = idParam.value;
  }

  const viewParam = readSingle("view");
  if (!viewParam.ok) return null;
  let view: NotebookMediaView = "all";
  if (viewParam.value !== undefined) {
    if (!viewParam.value) return null;
    const parsedView = parseNotebookMediaView(viewParam.value);
    if (!parsedView) return null;
    view = parsedView;
  }

  const dayParam = readSingle("day");
  if (!dayParam.ok) return null;
  let day: string | undefined;
  if (dayParam.value !== undefined) {
    const parsedDay = parseNotebookDay(dayParam.value);
    if (!parsedDay) return null;
    day = parsedDay;
  }

  const tagParam = readSingle("tag");
  if (!tagParam.ok) return null;
  let tag: string | undefined;
  if (tagParam.value !== undefined) {
    const trimmed = tagParam.value.trim();
    if (!trimmed) return null;
    tag = trimmed;
  }

  if (id) return { view: "all", id, page: 1 };
  return {
    view,
    ...(tag ? { tag } : {}),
    ...(day ? { day } : {}),
    page,
  };
}

export function notebookImagesFeedHtml(images: readonly NotebookImage[], siteUrl: string): string {
  if (!images.length) return "";
  const base = siteUrl.replace(/\/$/, "");
  return images
    .map((image) => {
      const src = `${base}${notebookMediaUrl(image)}`;
      const widthAttr = image.width ? ` width="${image.width}"` : "";
      const heightAttr = image.height ? ` height="${image.height}"` : "";
      return `<p><img src="${escapeAttr(src)}" alt="${escapeAttr(image.alt ?? "")}"${widthAttr}${heightAttr} /></p>`;
    })
    .join("");
}
