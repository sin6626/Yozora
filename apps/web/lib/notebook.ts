import { formatDate } from "./date";

export type NotebookImage = {
  path: string;
  alt?: string;
  width?: number;
  height?: number;
  hash: string;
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
  entries: NotebookEntry[];
};

export type NotebookMediaLayout = "strip" | "single" | "grid-2" | "grid-3" | "grid-4";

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

function parseIsoTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string") throw schemaError(`Notebook ${field} 必须是字符串`);
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) throw schemaError(`Notebook ${field} 必须是带时区的 ISO 8601 时间戳`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw schemaError(`Notebook ${field} 时间分量越界`);
  }
  if (match[8] !== "Z") {
    const tzHour = Number(match[10]);
    const tzMinute = Number(match[11]);
    if (tzHour > 23 || tzMinute > 59) throw schemaError(`Notebook ${field} 时区偏移越界`);
  }
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second ||
    Number.isNaN(Date.parse(value))
  ) {
    throw schemaError(`Notebook ${field} 不是真实存在的日历日期`);
  }
  return value;
}

function parsePositiveInt(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw schemaError(`Notebook ${field} 必须是正整数`);
  }
  return value;
}

function parseImage(raw: unknown, index: number): NotebookImage {
  if (!isRecord(raw)) throw schemaError(`Notebook images[${index}] 必须是对象`);
  if (typeof raw.path !== "string") throw schemaError(`Notebook images[${index}].path 缺失`);
  const asset = parseNotebookAssetPath(raw.path);
  if (!asset) throw schemaError(`Notebook images[${index}].path 非法: ${raw.path}`);
  if (typeof raw.hash !== "string" || !NOTEBOOK_HASH_RE.test(raw.hash)) {
    throw schemaError(`Notebook images[${index}].hash 格式无效`);
  }
  if (raw.alt !== undefined && (typeof raw.alt !== "string" || raw.alt.length > 200)) {
    throw schemaError(`Notebook images[${index}].alt 无效`);
  }
  const width = parsePositiveInt(raw.width, `images[${index}].width`);
  const height = parsePositiveInt(raw.height, `images[${index}].height`);
  return {
    path: asset.relPath,
    hash: raw.hash,
    ...(raw.alt ? { alt: raw.alt } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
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
  if (!Array.isArray(raw.entries)) throw schemaError("Notebook index.json 缺少 entries 数组");
  const seen = new Set<string>();
  const entries = raw.entries.map((item, index) => {
    const entry = parseEntry(item, index);
    if (seen.has(entry.id)) throw schemaError(`Notebook index.json 存在重复 id: ${entry.id}`);
    seen.add(entry.id);
    return entry;
  });
  entries.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.id.localeCompare(b.id));
  return { version: 1, generatedAt, entries };
}

// 前端纯按图片数量与自然宽高比自动排版，无需数据模型手工指定布局
export function notebookImageLayout(images: readonly Pick<NotebookImage, "width" | "height">[]): NotebookMediaLayout {
  if (images.length === 1) {
    const { width, height } = images[0];
    if (width && height && height / width > 2) return "strip";
    return "single";
  }
  if (images.length === 2) return "grid-2";
  if (images.length === 3) return "grid-3";
  return "grid-4";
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
  { page = 1, size = 20, tag, id }: { page?: number; size?: number; tag?: string; id?: string } = {},
): { data: NotebookEntry[]; pagination: NotebookPagination } {
  const filtered = id
    ? entries.filter((entry) => entry.id === id)
    : tag
      ? entries.filter((entry) => entry.tags.includes(tag))
      : [...entries];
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
