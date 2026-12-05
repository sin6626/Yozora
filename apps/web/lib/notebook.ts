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
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const INVALID_XML_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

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

// 仅严格 4 张四格漫画或单张长竖条漫归入 comic，5 张及以上普通配图不归入 comic
export function isNotebookComicEntry(entry: Pick<NotebookEntry, "images">): boolean {
  if (entry.images.length === 4) return true;
  return entry.images.length === 1 && isTallVerticalStrip(entry.images[0]);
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

export function notebookHref(id?: string): string {
  return id ? `/notebook?id=${encodeURIComponent(id)}` : "/notebook";
}

// 地址里只认 ?id=（打开本子翻到哪一条）；写错、重复时返回 null 触发真实 HTTP 404，其他参数不管（旧的筛选链接照样打开本子）
export function parseNotebookQuery(
  input: URLSearchParams | Readonly<Record<string, string | string[] | undefined>>,
): { id?: string } | null {
  const values = input instanceof URLSearchParams ? input.getAll("id") : input.id === undefined ? [] : [input.id].flat();
  if (values.length === 0) return {};
  return values.length === 1 && isNotebookId(values[0]) ? { id: values[0] } : null;
}

export type NotebookPage = { key: string } & (
  | { kind: "inside" } // 封面内侧：这本子是谁的
  | { kind: "contents"; from: number }
  | { kind: "text"; entry: number; part: number; image?: 0 } // image：第一张图贴在这页字的下面
  | { kind: "image"; entry: number; image: number }
  | { kind: "unwritten" } // 写到的最后一页之后
  | { kind: "blank" }
);

export const NOTEBOOK_CONTENTS_ROWS = 14;

// 一条的字在浏览器里量出来的样子：占几页、最后一页写了几行、一页几行、一行多高（px）
export type NotebookTextFit = { parts: number; lines: number; rows: number; line: number };

// 最后一页下面空着至少这么多，第一张图才贴过来：空处要过半页，漫画上的字才看得清
export const NOTEBOOK_INLINE_MIN_SHARE = 0.52;
export const NOTEBOOK_INLINE_MIN_PX = 240;

// 第一张图要不要贴在字的最后一页下面（像手账那样不浪费半页纸）。
// 摊开的本子（facing）上一段话配一张图（字只有一页）不贴：左页写字、右页贴图，面对面摊开，贴过来右页就空了；手机上一次只看一页，没有这个例外
export function inlinesFirstImage(images: number, fit: NotebookTextFit | undefined, facing = true): boolean {
  if (!fit || images === 0 || (facing && images === 1 && fit.parts === 1)) return false;
  const spare = fit.rows - fit.lines;
  return spare >= fit.rows * NOTEBOOK_INLINE_MIN_SHARE && spare * fit.line >= NOTEBOOK_INLINE_MIN_PX;
}

// 把条目（从早到晚）排进一页页纸：偶数下标是左页，奇数是右页。
// 有图的条目从左页开始，字和图面对面；纯文字的接着往下写。一条的字写不下时占几页、最后一页剩多少由 fits 给出（浏览器里量）
export function layoutNotebook(
  entries: readonly { id: string; images: readonly unknown[] }[],
  fits: Readonly<Record<string, NotebookTextFit>> = {},
): NotebookPage[] {
  const pages: NotebookPage[] = [{ kind: "inside", key: "inside" }];
  const padToLeft = () => {
    if (pages.length % 2 === 1) pages.push({ kind: "blank", key: `after:${pages[pages.length - 1].key}` });
  };
  for (let from = 0; from === 0 || from < entries.length; from += NOTEBOOK_CONTENTS_ROWS) {
    pages.push({ kind: "contents", from, key: `contents:${from}` });
  }
  entries.forEach(({ id, images }, entry) => {
    if (images.length > 0) padToLeft();
    const parts = fits[id]?.parts ?? 1;
    const inline = inlinesFirstImage(images.length, fits[id]);
    for (let part = 0; part < parts; part++) {
      pages.push({ kind: "text", entry, part, key: `text:${id}:${part}`, ...(inline && part === parts - 1 ? { image: 0 as const } : {}) });
    }
    images.forEach((_, image) => {
      if (!(inline && image === 0)) pages.push({ kind: "image", entry, image, key: `image:${id}:${image}` });
    });
  });
  pages.push({ kind: "unwritten", key: "unwritten" });
  padToLeft();
  return pages;
}

// 手机上一屏一页：目录（连着封面内侧那几行）写不下也接着往后排，每条的字写不下接到下一页，图一张一页。
// 目录的“占几页”和每条的字一样量（键是 NOTEBOOK_PHONE_CONTENTS）；目录页的 from 是它是目录的第几页
export const NOTEBOOK_PHONE_CONTENTS = "@contents";
export function layoutNotebookPhone(
  entries: readonly { id: string; images: readonly unknown[] }[],
  fits: Readonly<Record<string, NotebookTextFit>> = {},
): NotebookPage[] {
  const pages: NotebookPage[] = [];
  for (let from = 0; from < (fits[NOTEBOOK_PHONE_CONTENTS]?.parts ?? 1); from++) pages.push({ kind: "contents", from, key: `contents:${from}` });
  entries.forEach(({ id, images }, entry) => {
    const parts = fits[id]?.parts ?? 1;
    const inline = inlinesFirstImage(images.length, fits[id], false);
    for (let part = 0; part < parts; part++) {
      pages.push({ kind: "text", entry, part, key: `text:${id}:${part}`, ...(inline && part === parts - 1 ? { image: 0 as const } : {}) });
    }
    images.forEach((_, image) => {
      if (!(inline && image === 0)) pages.push({ kind: "image", entry, image, key: `image:${id}:${image}` });
    });
  });
  return pages;
}

// 第 to 面的左页。越界的夹到第一面、最后一面：量完字重新分页后面数会变少，手里还拿着旧面数的地方（翻到一半松手）不会读到不存在的页
export function notebookSpreadKey(pages: readonly NotebookPage[], to: number): string {
  return pages[Math.min(Math.max(Math.floor(to) || 0, 0), pages.length / 2 - 1) * 2].key;
}

// 贴在纸上的图按什么比例贴：图读出来以后按真实像素（索引里没写宽高、或者写的和图对不上），读出来之前按索引写的
export function notebookPrintRatio(width?: number, height?: number, natural?: number): number | undefined {
  if (natural && Number.isFinite(natural) && natural > 0) return natural;
  return width && height ? width / height : undefined;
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
