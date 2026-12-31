import type { Locale } from "./i18n/config";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const MEMORY_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const QUOTE_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const HASH_RE = /^[a-f0-9]{8,16}$/;
export const OBJECT_ID_RE = /^[a-f0-9]{24}$/;
export const NO_RE = /^\d{3}$/;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const LOCAL_ASSET_KEY_RE = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,3}$/;
export const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const SCRYPT_RE = /^scrypt\$N=16384,r=8,p=1\$[a-f0-9]{32}\$[a-f0-9]{64}$/;
export const ISO_UTC8_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\+08:00$/;
const PARTIAL_DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const FULL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

const VALID_ORIGINS = new Set(["owner", "friend", "co-created"]);
const VALID_CAMERAS = new Set(["bust", "full"]);
const VALID_MOTIONS = new Set(["breathe", "none"]);
const VALID_I18N_LOCALES = new Set(["en", "ja"]);
const VALID_LIVE2D_ENGINES = new Set(["kuon-shin", "lumire"]);

export type YuujinchouVisibility = "public" | "locked";
export type YuujinchouOrigin = "owner" | "friend" | "co-created";
export type YuujinchouLive2dEngine = "kuon-shin" | "lumire";

export type YuujinchouAsset = {
  path: string;
  hash: string;
  width?: number;
  height?: number;
  alt?: string;
};

export type YuujinchouExpression = {
  id: string;
  label: string;
  short?: string;
};

export type YuujinchouStageLive2d = {
  kind: "live2d";
  engine?: YuujinchouLive2dEngine;
  rigUrl: string;
  assetBaseUrl: string;
  localAssetKey?: string;
  poster: YuujinchouAsset;
  defaultExpression?: string;
  defaultCamera?: "bust" | "full";
  defaultGlasses?: boolean;
  expressions: YuujinchouExpression[];
};

export type YuujinchouStagePortrait = {
  kind: "portrait";
  image: YuujinchouAsset;
  focalPoint?: { x: number; y: number };
  motion?: "breathe" | "none";
};

export type YuujinchouStage = YuujinchouStageLive2d | YuujinchouStagePortrait;

export type YuujinchouTitle = {
  label: string;
  since?: string;
  note?: string;
};

export type YuujinchouQuote = {
  id: string;
  text: string;
  context?: string;
  date?: string;
};

export type YuujinchouMemoryI18n = Partial<Record<"en" | "ja", { content: string }>>;

export type YuujinchouMemory = {
  id: string;
  date: string;
  updatedAt?: string;
  tags: string[];
  mood?: string;
  content: string;
  images: YuujinchouAsset[];
  i18n?: YuujinchouMemoryI18n;
};

export type YuujinchouLocaleOverlay = {
  name?: string;
  ruby?: string;
  aliases?: string[];
  worldRole?: string;
  summary?: string;
  firstMet?: string;
  titles?: YuujinchouTitle[];
  quotes?: YuujinchouQuote[];
};

export type YuujinchouCharacterRaw = {
  slug: string;
  no?: string;
  visibility: YuujinchouVisibility;
  order: number;
  name: string;
  ruby?: string;
  aliases: string[];
  worldRole: string;
  origin: YuujinchouOrigin;
  accentColor: string;
  seal: string;
  summary: string;
  metAt?: string;
  firstMet: string;
  titles: YuujinchouTitle[];
  quotes: YuujinchouQuote[];
  avatar: YuujinchouAsset;
  stage: YuujinchouStage;
  memories: YuujinchouMemory[];
  allowComment: boolean;
  commentRefId: string;
  passwordHash?: string;
  lockHint?: string;
  createdAt: string;
  updatedAt: string;
  i18n?: Partial<Record<"en" | "ja", YuujinchouLocaleOverlay>>;
};

export type YuujinchouIndex = {
  version: 1;
  generatedAt: string;
  characters: YuujinchouCharacterRaw[];
};

export type YuujinchouMediaView = {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
};

export type YuujinchouRosterEntry = {
  slug: string;
  no?: string;
  name: string;
  avatarUrl: string;
  accentColor: string;
  seal: string;
  worldRole: string;
  fallbackLang?: "zh-CN";
};

export type YuujinchouStageView =
  | {
      kind: "live2d";
      engine?: YuujinchouLive2dEngine;
      rigUrl: string;
      assetBaseUrl: string;
      poster: YuujinchouMediaView;
      defaultExpression?: string;
      defaultCamera?: "bust" | "full";
      defaultGlasses?: boolean;
      expressions: YuujinchouExpression[];
    }
  | {
      kind: "portrait";
      image: YuujinchouMediaView;
      focalPoint?: { x: number; y: number };
      motion?: "breathe" | "none";
    };

export type YuujinchouMemoryView = {
  id: string;
  date: string;
  updatedAt?: string;
  tags: string[];
  mood?: string;
  content: string;
  images: YuujinchouMediaView[];
  fallbackLang?: "zh-CN";
};

export type YuujinchouFallbackField =
  | "name"
  | "ruby"
  | "aliases"
  | "worldRole"
  | "summary"
  | "firstMet"
  | "titles"
  | "quotes";

/** 面向前端/UI 的只读视图 DTO：类型层彻底剥离 passwordHash 与 localAssetKey */
export type YuujinchouCharacterView = {
  slug: string;
  no?: string;
  visibility: YuujinchouVisibility;
  order: number;
  name: string;
  ruby?: string;
  aliases: string[];
  worldRole: string;
  origin: YuujinchouOrigin;
  accentColor: string;
  seal: string;
  summary: string;
  metAt?: string;
  firstMet: string;
  titles: YuujinchouTitle[];
  quotes: YuujinchouQuote[];
  avatar: YuujinchouMediaView;
  stage: YuujinchouStageView;
  memories: YuujinchouMemoryView[];
  allowComment: boolean;
  commentRefId: string;
  createdAt: string;
  updatedAt: string;
  fallbackLang?: "zh-CN";
  fallbackFields: YuujinchouFallbackField[];
};

export type YuujinchouErrorCode =
  | "source_unconfigured"
  | "source_invalid_config"
  | "local_read_failed"
  | "remote_fetch_failed"
  | "invalid_json"
  | "invalid_schema"
  | "unknown";

export type YuujinchouCharacterPageResult =
  | { status: "ok"; view: YuujinchouCharacterView; roster: YuujinchouRosterEntry[] }
  | { status: "locked"; slug: string; lockHint?: string }
  | { status: "not_found" }
  | { status: "unconfigured" }
  | { status: "error"; code: YuujinchouErrorCode };

export class YuujinchouError extends Error {
  constructor(
    public readonly code: YuujinchouErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YuujinchouError";
  }
}

function failSchema(message: string): never {
  throw new YuujinchouError("invalid_schema", message);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidCalendarDate(ymd: string): boolean {
  const m = FULL_DATE_RE.exec(ymd);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isValidPartialDate(value: string): boolean {
  const m = PARTIAL_DATE_RE.exec(value);
  if (!m) return false;
  if (m[3] !== undefined) return isValidCalendarDate(value);
  if (m[2] !== undefined) {
    const month = Number(m[2]);
    return month >= 1 && month <= 12;
  }
  return true;
}

function assertUtc8Timestamp(value: unknown, field: string): string {
  if (typeof value !== "string") failSchema(`${field} 必须是字符串`);
  const m = ISO_UTC8_RE.exec(value);
  if (!m) failSchema(`${field} 必须是严格带 +08:00 时区的 ISO 8601 时间戳`);
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    failSchema(`${field} 时间分量越界`);
  }
  const c = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    c.getUTCFullYear() !== year ||
    c.getUTCMonth() !== month - 1 ||
    c.getUTCDate() !== day ||
    c.getUTCHours() !== hour ||
    c.getUTCMinutes() !== minute ||
    c.getUTCSeconds() !== second ||
    Number.isNaN(Date.parse(value))
  ) {
    failSchema(`${field} 不是真实存在的日历日期`);
  }
  return value;
}

function isValidHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

function assertNonEmptyLine(value: unknown, field: string, maxLen: number): string {
  if (typeof value !== "string") failSchema(`${field} 必须是字符串`);
  if (!value.trim() || value.length > maxLen || CONTROL_CHAR_RE.test(value)) {
    failSchema(`${field} 不能为空、超过 ${maxLen} 字或包含控制字符`);
  }
  return value.trim();
}

function assertOptionalLine(
  value: unknown,
  field: string,
  maxLen: number,
  allowEmpty = false,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") failSchema(`${field} 必须是字符串`);
  if ((!allowEmpty && !value.trim()) || value.length > maxLen || CONTROL_CHAR_RE.test(value)) {
    failSchema(`${field} 超过 ${maxLen} 字或包含控制字符`);
  }
  return value.trim();
}

function assertMultilineText(value: unknown, field: string, maxLen?: number): string {
  if (typeof value !== "string") failSchema(`${field} 必须是字符串`);
  if (!value.trim() || (maxLen !== undefined && value.length > maxLen) || MULTILINE_CONTROL_RE.test(value)) {
    failSchema(`${field} 内容非法${maxLen !== undefined ? `或超过 ${maxLen} 字` : ""}`);
  }
  return value;
}

export function parseYuujinchouAssetPath(
  input: string | readonly string[],
): { relPath: string; ext: string; mime: string } | null {
  let segs: string[];
  if (typeof input === "string") {
    if (!input || input.startsWith("/") || input.endsWith("/") || input.includes("\\")) return null;
    segs = input.split("/");
  } else {
    if (!Array.isArray(input) || input.length === 0) return null;
    segs = [...input];
  }
  if (segs.length < 1 || segs.length > 4) return null;
  for (const s of segs) {
    if (typeof s !== "string" || !SEGMENT_RE.test(s) || s.includes("..")) return null;
  }
  const name = segs[segs.length - 1];
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = name.slice(dot).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  return mime ? { relPath: segs.join("/"), ext, mime } : null;
}

function parseAssetRef(
  raw: unknown,
  field: string,
  ownerSlug: string,
  seenAssetHashes: Map<string, string>,
): YuujinchouAsset {
  if (!isPlainRecord(raw)) failSchema(`${field} 必须是对象`);
  const parsedPath = typeof raw.path === "string" ? parseYuujinchouAssetPath(raw.path) : null;
  if (!parsedPath) failSchema(`${field}.path 非法`);
  if (!parsedPath.relPath.startsWith(`${ownerSlug}/`)) {
    failSchema(`${field}.path 必须归属于角色目录 ${ownerSlug}/`);
  }
  if (typeof raw.hash !== "string" || !HASH_RE.test(raw.hash)) {
    failSchema(`${field}.hash 非法`);
  }
  const prevHash = seenAssetHashes.get(parsedPath.relPath);
  if (prevHash !== undefined && prevHash !== raw.hash) {
    failSchema(`${field}.path (${parsedPath.relPath}) 存在同路径异哈希冲突`);
  }
  seenAssetHashes.set(parsedPath.relPath, raw.hash);

  const asset: YuujinchouAsset = { path: parsedPath.relPath, hash: raw.hash };
  if (raw.width !== undefined) {
    if (typeof raw.width !== "number" || !Number.isInteger(raw.width) || raw.width <= 0) {
      failSchema(`${field}.width 非法`);
    }
    asset.width = raw.width;
  }
  if (raw.height !== undefined) {
    if (typeof raw.height !== "number" || !Number.isInteger(raw.height) || raw.height <= 0) {
      failSchema(`${field}.height 非法`);
    }
    asset.height = raw.height;
  }
  if (raw.alt !== undefined) {
    const alt = assertOptionalLine(raw.alt, `${field}.alt`, 200, true);
    if (alt !== undefined) asset.alt = alt;
  }
  return asset;
}

function parseTitles(raw: unknown, field: string, requireNonEmpty: boolean): YuujinchouTitle[] {
  if (!Array.isArray(raw)) failSchema(`${field} 必须是数组`);
  if (requireNonEmpty && raw.length < 1) failSchema(`${field} 至少包含 1 项`);
  return raw.map((item, idx) => {
    if (!isPlainRecord(item)) failSchema(`${field}[${idx}] 必须是对象`);
    const label = assertNonEmptyLine(item.label, `${field}[${idx}].label`, 60);
    let since: string | undefined;
    if (item.since !== undefined) {
      if (typeof item.since !== "string" || (item.since !== "现在" && !isValidPartialDate(item.since))) {
        failSchema(`${field}[${idx}].since 格式非法`);
      }
      since = item.since;
    }
    const note = assertOptionalLine(item.note, `${field}[${idx}].note`, 120, true);
    return { label, ...(since !== undefined ? { since } : {}), ...(note !== undefined ? { note } : {}) };
  });
}

function parseQuotes(raw: unknown, field: string): YuujinchouQuote[] {
  if (!Array.isArray(raw)) failSchema(`${field} 必须是数组`);
  const seenIds = new Set<string>();
  return raw.map((item, idx) => {
    if (!isPlainRecord(item)) failSchema(`${field}[${idx}] 必须是对象`);
    if (typeof item.id !== "string" || !QUOTE_ID_RE.test(item.id)) {
      failSchema(`${field}[${idx}].id 非法`);
    }
    if (seenIds.has(item.id)) failSchema(`${field}[${idx}].id 重复`);
    seenIds.add(item.id);
    // 允许换行台词（<= 280 字符，禁止 MULTILINE_CONTROL_RE），与 friends-core.mjs / PRD 4.2 对齐
    const text = assertMultilineText(item.text, `${field}[${idx}].text`, 280);
    const context = assertOptionalLine(item.context, `${field}[${idx}].context`, 120, true);
    let date: string | undefined;
    if (item.date !== undefined) {
      if (typeof item.date !== "string" || !isValidCalendarDate(item.date)) {
        failSchema(`${field}[${idx}].date 必须是合法 YYYY-MM-DD 日期`);
      }
      date = item.date;
    }
    return { id: item.id, text, ...(context !== undefined ? { context } : {}), ...(date !== undefined ? { date } : {}) };
  });
}

function parseStage(
  raw: unknown,
  field: string,
  ownerSlug: string,
  seenAssetHashes: Map<string, string>,
): YuujinchouStage {
  if (!isPlainRecord(raw)) failSchema(`${field} 必须是对象`);
  if (raw.kind === "live2d") {
    let engine: YuujinchouLive2dEngine | undefined;
    if (raw.engine !== undefined) {
      if (typeof raw.engine !== "string" || !VALID_LIVE2D_ENGINES.has(raw.engine)) {
        failSchema(`${field}.engine 非法（仅支持 kuon-shin 或 lumire）`);
      }
      engine = raw.engine as YuujinchouLive2dEngine;
    }
    if (!isValidHttpsUrl(raw.rigUrl)) failSchema(`${field}.rigUrl 必须是合法 HTTPS URL`);
    if (!isValidHttpsUrl(raw.assetBaseUrl)) failSchema(`${field}.assetBaseUrl 必须是合法 HTTPS URL`);
    let localAssetKey: string | undefined;
    if (raw.localAssetKey !== undefined) {
      if (typeof raw.localAssetKey !== "string" || !LOCAL_ASSET_KEY_RE.test(raw.localAssetKey)) {
        failSchema(`${field}.localAssetKey 非法`);
      }
      localAssetKey = raw.localAssetKey;
    }
    const poster = parseAssetRef(raw.poster, `${field}.poster`, ownerSlug, seenAssetHashes);
    const defaultExpression = assertOptionalLine(raw.defaultExpression, `${field}.defaultExpression`, 64);
    let defaultCamera: "bust" | "full" | undefined;
    if (raw.defaultCamera !== undefined) {
      if (typeof raw.defaultCamera !== "string" || !VALID_CAMERAS.has(raw.defaultCamera)) {
        failSchema(`${field}.defaultCamera 非法`);
      }
      defaultCamera = raw.defaultCamera as "bust" | "full";
    }
    let defaultGlasses: boolean | undefined;
    if (raw.defaultGlasses !== undefined) {
      if (typeof raw.defaultGlasses !== "boolean") failSchema(`${field}.defaultGlasses 必须是布尔值`);
      defaultGlasses = raw.defaultGlasses;
    }
    const expressions: YuujinchouExpression[] = [];
    if (raw.expressions !== undefined) {
      if (!Array.isArray(raw.expressions)) {
        failSchema(`${field}.expressions 必须是数组`);
      }
      const seenExprIds = new Set<string>();
      for (let i = 0; i < raw.expressions.length; i++) {
        const expr = raw.expressions[i];
        if (!isPlainRecord(expr)) failSchema(`${field}.expressions[${i}] 必须是对象`);
        const id = assertNonEmptyLine(expr.id, `${field}.expressions[${i}].id`, 64);
        if (seenExprIds.has(id)) failSchema(`${field}.expressions[${i}].id 重复`);
        seenExprIds.add(id);
        const label = assertNonEmptyLine(expr.label, `${field}.expressions[${i}].label`, 40);
        const short = assertOptionalLine(expr.short, `${field}.expressions[${i}].short`, 16);
        expressions.push({ id, label, ...(short !== undefined ? { short } : {}) });
      }
    }
    return {
      kind: "live2d",
      ...(engine !== undefined ? { engine } : {}),
      rigUrl: raw.rigUrl,
      assetBaseUrl: raw.assetBaseUrl,
      ...(localAssetKey !== undefined ? { localAssetKey } : {}),
      poster,
      ...(defaultExpression !== undefined ? { defaultExpression } : {}),
      ...(defaultCamera !== undefined ? { defaultCamera } : {}),
      ...(defaultGlasses !== undefined ? { defaultGlasses } : {}),
      expressions,
    };
  }

  if (raw.kind === "portrait") {
    const image = parseAssetRef(raw.image, `${field}.image`, ownerSlug, seenAssetHashes);
    let focalPoint: { x: number; y: number } | undefined;
    if (raw.focalPoint !== undefined) {
      if (!isPlainRecord(raw.focalPoint)) failSchema(`${field}.focalPoint 必须是对象`);
      const { x, y } = raw.focalPoint;
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        failSchema(`${field}.focalPoint.x/y 必须在 0..1 之间`);
      }
      focalPoint = { x, y };
    }
    let motion: "breathe" | "none" | undefined;
    if (raw.motion !== undefined) {
      if (typeof raw.motion !== "string" || !VALID_MOTIONS.has(raw.motion)) {
        failSchema(`${field}.motion 非法`);
      }
      motion = raw.motion as "breathe" | "none";
    }
    return {
      kind: "portrait",
      image,
      ...(focalPoint ? { focalPoint } : {}),
      ...(motion ? { motion } : {}),
    };
  }

  failSchema(`${field}.kind 必须为 live2d 或 portrait`);
}

function parseMemoryI18n(raw: unknown, field: string): YuujinchouMemoryI18n | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) failSchema(`${field} 必须是对象`);
  const out: YuujinchouMemoryI18n = {};
  for (const [lang, overlay] of Object.entries(raw)) {
    if (!VALID_I18N_LOCALES.has(lang)) failSchema(`${field}.${lang} 仅支持 en/ja`);
    if (!isPlainRecord(overlay)) failSchema(`${field}.${lang} 必须是对象`);
    if (typeof overlay.content !== "string" || MULTILINE_CONTROL_RE.test(overlay.content)) {
      failSchema(`${field}.${lang}.content 非法`);
    }
    out[lang as "en" | "ja"] = { content: overlay.content };
  }
  return out;
}

function parseMemories(
  raw: unknown,
  field: string,
  ownerSlug: string,
  seenAssetHashes: Map<string, string>,
): YuujinchouMemory[] {
  if (!Array.isArray(raw)) failSchema(`${field} 必须是数组`);
  const seenIds = new Set<string>();
  return raw.map((item, idx) => {
    const f = `${field}[${idx}]`;
    if (!isPlainRecord(item)) failSchema(`${f} 必须是对象`);
    if (item.visibility !== undefined && item.visibility !== "public") {
      failSchema(`${f}.visibility 不允许把 hidden 记忆编入索引`);
    }
    if (typeof item.id !== "string" || !MEMORY_ID_RE.test(item.id)) failSchema(`${f}.id 非法`);
    if (seenIds.has(item.id)) failSchema(`${f}.id 重复`);
    seenIds.add(item.id);
    const date = assertUtc8Timestamp(item.date, `${f}.date`);
    const updatedAt = item.updatedAt !== undefined ? assertUtc8Timestamp(item.updatedAt, `${f}.updatedAt`) : undefined;
    const tags: string[] = [];
    if (item.tags !== undefined) {
      if (!Array.isArray(item.tags)) failSchema(`${f}.tags 必须是数组`);
      for (let t = 0; t < item.tags.length; t++) {
        tags.push(assertNonEmptyLine(item.tags[t], `${f}.tags[${t}]`, 32));
      }
    }
    const mood = assertOptionalLine(item.mood, `${f}.mood`, 24, true);
    if (typeof item.content !== "string" || MULTILINE_CONTROL_RE.test(item.content)) {
      failSchema(`${f}.content 非法`);
    }
    const images: YuujinchouAsset[] = [];
    if (item.images !== undefined) {
      if (!Array.isArray(item.images)) failSchema(`${f}.images 必须是数组`);
      for (let i = 0; i < item.images.length; i++) {
        images.push(parseAssetRef(item.images[i], `${f}.images[${i}]`, ownerSlug, seenAssetHashes));
      }
    }
    // 允许纯图无字记忆（images.length > 0 且 content === ""），仅正文与图片同空时报错
    if (!item.content.trim() && images.length === 0) {
      failSchema(`${f} 正文与图片不能同时为空`);
    }
    const i18n = parseMemoryI18n(item.i18n, `${f}.i18n`);
    return {
      id: item.id,
      date,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      tags,
      ...(mood ? { mood } : {}),
      content: item.content,
      images,
      ...(i18n !== undefined ? { i18n } : {}),
    };
  });
}

function parseI18n(raw: unknown, field: string): Partial<Record<"en" | "ja", YuujinchouLocaleOverlay>> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) failSchema(`${field} 必须是对象`);
  const out: Partial<Record<"en" | "ja", YuujinchouLocaleOverlay>> = {};
  for (const [lang, overlay] of Object.entries(raw)) {
    if (!VALID_I18N_LOCALES.has(lang)) failSchema(`${field}.${lang} 仅支持 en/ja`);
    if (!isPlainRecord(overlay)) failSchema(`${field}.${lang} 必须是对象`);
    const lf = `${field}.${lang}`;
    const parsed: YuujinchouLocaleOverlay = {};
    if (overlay.name !== undefined) parsed.name = assertNonEmptyLine(overlay.name, `${lf}.name`, 60);
    if (overlay.ruby !== undefined) parsed.ruby = assertOptionalLine(overlay.ruby, `${lf}.ruby`, 40, true);
    if (overlay.aliases !== undefined) {
      if (!Array.isArray(overlay.aliases)) failSchema(`${lf}.aliases 必须是数组`);
      parsed.aliases = overlay.aliases.map((a, i) => assertNonEmptyLine(a, `${lf}.aliases[${i}]`, 40));
    }
    if (overlay.worldRole !== undefined) parsed.worldRole = assertNonEmptyLine(overlay.worldRole, `${lf}.worldRole`, 40);
    if (overlay.summary !== undefined) parsed.summary = assertNonEmptyLine(overlay.summary, `${lf}.summary`, 240);
    if (overlay.firstMet !== undefined) parsed.firstMet = assertMultilineText(overlay.firstMet, `${lf}.firstMet`);
    if (overlay.titles !== undefined) parsed.titles = parseTitles(overlay.titles, `${lf}.titles`, false);
    if (overlay.quotes !== undefined) parsed.quotes = parseQuotes(overlay.quotes, `${lf}.quotes`);
    out[lang as "en" | "ja"] = parsed;
  }
  return out;
}

export function parseYuujinchouIndex(raw: unknown): YuujinchouIndex {
  if (!isPlainRecord(raw)) failSchema("friends/index.json 根节点必须是对象");
  if (raw.version !== 1) failSchema("friends/index.json version 必须为 1");
  const generatedAt = assertUtc8Timestamp(raw.generatedAt, "generatedAt");
  if (!Array.isArray(raw.characters)) failSchema("characters 必须是数组");

  const seenSlugs = new Set<string>();
  const seenRefIds = new Set<string>();
  const seenAssetHashes = new Map<string, string>();
  const characters: YuujinchouCharacterRaw[] = [];

  for (let i = 0; i < raw.characters.length; i++) {
    const item = raw.characters[i];
    const f = `characters[${i}]`;
    if (!isPlainRecord(item)) failSchema(`${f} 必须是对象`);
    if (typeof item.slug !== "string" || !SLUG_RE.test(item.slug)) failSchema(`${f}.slug 非法`);
    if (seenSlugs.has(item.slug)) failSchema(`${f}.slug 重复: ${item.slug}`);
    seenSlugs.add(item.slug);

    let no: string | undefined;
    if (item.no !== undefined) {
      if (typeof item.no !== "string" || !NO_RE.test(item.no)) failSchema(`${f}.no 必须是 3 位数字`);
      no = item.no;
    }

    if (item.visibility !== "public" && item.visibility !== "locked") {
      failSchema(`${f}.visibility 在索引中仅允许 public 或 locked`);
    }
    if (typeof item.order !== "number" || !Number.isSafeInteger(item.order)) failSchema(`${f}.order 必须是整数`);

    const name = assertNonEmptyLine(item.name, `${f}.name`, 60);
    const ruby = assertOptionalLine(item.ruby, `${f}.ruby`, 40, true);
    const aliases: string[] = [];
    if (!Array.isArray(item.aliases)) failSchema(`${f}.aliases 必须是数组`);
    for (let a = 0; a < item.aliases.length; a++) {
      aliases.push(assertNonEmptyLine(item.aliases[a], `${f}.aliases[${a}]`, 40));
    }
    const worldRole = assertNonEmptyLine(item.worldRole, `${f}.worldRole`, 40);
    if (typeof item.origin !== "string" || !VALID_ORIGINS.has(item.origin)) failSchema(`${f}.origin 非法`);
    if (typeof item.accentColor !== "string" || !HEX_COLOR_RE.test(item.accentColor)) failSchema(`${f}.accentColor 非法`);
    if (
      typeof item.seal !== "string" ||
      !item.seal.trim() ||
      [...item.seal.trim()].length > 4 ||
      CONTROL_CHAR_RE.test(item.seal)
    ) {
      failSchema(`${f}.seal 长度需为 1..4 个字符且无控制字符`);
    }
    const seal = item.seal.trim();
    const summary = assertNonEmptyLine(item.summary, `${f}.summary`, 160);
    let metAt: string | undefined;
    if (item.metAt !== undefined) {
      if (typeof item.metAt !== "string" || !isValidPartialDate(item.metAt)) failSchema(`${f}.metAt 非法`);
      metAt = item.metAt;
    }
    // 主档案 firstMet 必填非空、titles 至少 1 项，与 PRD 4.2 / friends-core.mjs 完全一致
    const firstMet = assertMultilineText(item.firstMet, `${f}.firstMet`);
    const titles = parseTitles(item.titles, `${f}.titles`, true);
    const quotes = parseQuotes(item.quotes, `${f}.quotes`);

    if (typeof item.allowComment !== "boolean") failSchema(`${f}.allowComment 必须是布尔值`);
    if (typeof item.commentRefId !== "string" || !OBJECT_ID_RE.test(item.commentRefId)) {
      failSchema(`${f}.commentRefId 必须是 24 位小写 hex`);
    }
    if (seenRefIds.has(item.commentRefId)) failSchema(`${f}.commentRefId 重复`);
    seenRefIds.add(item.commentRefId);

    let passwordHash: string | undefined;
    if (item.visibility === "locked") {
      if (typeof item.passwordHash !== "string" || !SCRYPT_RE.test(item.passwordHash)) {
        failSchema(`${f}.passwordHash 在 locked 状态下必须为合法 scrypt 哈希`);
      }
      passwordHash = item.passwordHash;
    } else if (item.passwordHash !== undefined) {
      failSchema(`${f}.passwordHash 不允许出现在 public 角色中`);
    }

    const lockHint = assertOptionalLine(item.lockHint, `${f}.lockHint`, 80, true);
    const createdAt = assertUtc8Timestamp(item.createdAt, `${f}.createdAt`);
    const updatedAt = assertUtc8Timestamp(item.updatedAt, `${f}.updatedAt`);
    const avatar = parseAssetRef(item.avatar, `${f}.avatar`, item.slug, seenAssetHashes);
    const stage = parseStage(item.stage, `${f}.stage`, item.slug, seenAssetHashes);
    const memories = parseMemories(item.memories, `${f}.memories`, item.slug, seenAssetHashes);
    const i18n = parseI18n(item.i18n, `${f}.i18n`);

    characters.push({
      slug: item.slug,
      ...(no !== undefined ? { no } : {}),
      visibility: item.visibility,
      order: item.order,
      name,
      ...(ruby ? { ruby } : {}),
      aliases,
      worldRole,
      origin: item.origin as YuujinchouOrigin,
      accentColor: item.accentColor,
      seal,
      summary,
      ...(metAt !== undefined ? { metAt } : {}),
      firstMet,
      titles,
      quotes,
      avatar,
      stage,
      memories,
      allowComment: item.allowComment,
      commentRefId: item.commentRefId,
      ...(passwordHash !== undefined ? { passwordHash } : {}),
      ...(lockHint ? { lockHint } : {}),
      createdAt,
      updatedAt,
      ...(i18n !== undefined ? { i18n } : {}),
    });
  }

  return { version: 1, generatedAt, characters };
}

export function buildYuujinchouMediaUrl(asset: Pick<YuujinchouAsset, "path" | "hash">): string {
  const encodedPath = asset.path.split("/").map(encodeURIComponent).join("/");
  return `/api/yuujinchou/media/${encodedPath}?v=${encodeURIComponent(asset.hash)}`;
}

function toMediaView(asset: YuujinchouAsset): YuujinchouMediaView {
  return {
    url: buildYuujinchouMediaUrl(asset),
    ...(asset.alt !== undefined ? { alt: asset.alt } : {}),
    ...(asset.width !== undefined ? { width: asset.width } : {}),
    ...(asset.height !== undefined ? { height: asset.height } : {}),
  };
}

function pickOverlay(character: YuujinchouCharacterRaw, locale: Locale): YuujinchouLocaleOverlay | undefined {
  if (locale === "en" || locale === "ja") {
    return character.i18n?.[locale];
  }
  return undefined;
}

export function toRosterEntry(character: YuujinchouCharacterRaw, locale: Locale): YuujinchouRosterEntry {
  const overlay = pickOverlay(character, locale);
  const fallbackToZh = locale !== "zh" && (!overlay?.name || !overlay?.worldRole);
  return {
    slug: character.slug,
    ...(character.no !== undefined ? { no: character.no } : {}),
    name: overlay?.name ?? character.name,
    avatarUrl: buildYuujinchouMediaUrl(character.avatar),
    accentColor: character.accentColor,
    seal: character.seal,
    worldRole: overlay?.worldRole ?? character.worldRole,
    ...(fallbackToZh ? { fallbackLang: "zh-CN" as const } : {}),
  };
}

export function toCharacterView(
  character: YuujinchouCharacterRaw,
  locale: Locale,
  options: { useLocalLive2d: boolean },
): YuujinchouCharacterView {
  const overlay = pickOverlay(character, locale);
  const isForeign = locale !== "zh";
  const fallbackFields: YuujinchouFallbackField[] = [];
  if (isForeign) {
    if (!overlay?.name) fallbackFields.push("name");
    if (character.ruby && !overlay?.ruby) fallbackFields.push("ruby");
    if (character.aliases.length > 0 && !overlay?.aliases) fallbackFields.push("aliases");
    if (!overlay?.worldRole) fallbackFields.push("worldRole");
    if (!overlay?.summary) fallbackFields.push("summary");
    if (!overlay?.firstMet) fallbackFields.push("firstMet");
    if (character.titles.length > 0 && !overlay?.titles) fallbackFields.push("titles");
    if (character.quotes.length > 0 && !overlay?.quotes) fallbackFields.push("quotes");
  }

  let stage: YuujinchouStageView;
  if (character.stage.kind === "live2d") {
    const localKey = options.useLocalLive2d ? character.stage.localAssetKey : undefined;
    const encodedKey = localKey ? localKey.split("/").map(encodeURIComponent).join("/") : undefined;
    const rigUrl = encodedKey ? `/api/yuujinchou/local-live2d/${encodedKey}/rig.webp.json` : character.stage.rigUrl;
    const assetBaseUrl = encodedKey ? `/api/yuujinchou/local-live2d/${encodedKey}/` : character.stage.assetBaseUrl;
    stage = {
      kind: "live2d",
      ...(character.stage.engine !== undefined ? { engine: character.stage.engine } : {}),
      rigUrl,
      assetBaseUrl,
      poster: toMediaView(character.stage.poster),
      ...(character.stage.defaultExpression !== undefined ? { defaultExpression: character.stage.defaultExpression } : {}),
      ...(character.stage.defaultCamera !== undefined ? { defaultCamera: character.stage.defaultCamera } : {}),
      ...(character.stage.defaultGlasses !== undefined ? { defaultGlasses: character.stage.defaultGlasses } : {}),
      expressions: character.stage.expressions.map((e) => ({ ...e })),
    };
  } else {
    stage = {
      kind: "portrait",
      image: toMediaView(character.stage.image),
      ...(character.stage.focalPoint ? { focalPoint: { ...character.stage.focalPoint } } : {}),
      ...(character.stage.motion ? { motion: character.stage.motion } : {}),
    };
  }

  const resolvedLocaleKey = locale === "en" || locale === "ja" ? locale : undefined;
  const memories: YuujinchouMemoryView[] = character.memories.map((m) => {
    const translatedContent = resolvedLocaleKey ? m.i18n?.[resolvedLocaleKey]?.content : undefined;
    const content = translatedContent !== undefined ? translatedContent : m.content;
    const memoryFallback = isForeign && translatedContent === undefined && Boolean(m.content.trim());
    return {
      id: m.id,
      date: m.date,
      ...(m.updatedAt !== undefined ? { updatedAt: m.updatedAt } : {}),
      tags: [...m.tags],
      ...(m.mood !== undefined ? { mood: m.mood } : {}),
      content,
      images: m.images.map(toMediaView),
      ...(memoryFallback ? { fallbackLang: "zh-CN" as const } : {}),
    };
  });

  const rubyVal = overlay?.ruby ?? character.ruby;
  return {
    slug: character.slug,
    ...(character.no !== undefined ? { no: character.no } : {}),
    visibility: character.visibility,
    order: character.order,
    name: overlay?.name ?? character.name,
    ...(rubyVal ? { ruby: rubyVal } : {}),
    aliases: [...(overlay?.aliases ?? character.aliases)],
    worldRole: overlay?.worldRole ?? character.worldRole,
    origin: character.origin,
    accentColor: character.accentColor,
    seal: character.seal,
    summary: overlay?.summary ?? character.summary,
    ...(character.metAt !== undefined ? { metAt: character.metAt } : {}),
    firstMet: overlay?.firstMet ?? character.firstMet,
    titles: (overlay?.titles ?? character.titles).map((t) => ({ ...t })),
    quotes: (overlay?.quotes ?? character.quotes).map((q) => ({ ...q })),
    avatar: toMediaView(character.avatar),
    stage,
    memories,
    allowComment: character.allowComment,
    commentRefId: character.commentRefId,
    createdAt: character.createdAt,
    updatedAt: character.updatedAt,
    ...(fallbackFields.length > 0 ? { fallbackLang: "zh-CN" as const } : {}),
    fallbackFields,
  };
}
