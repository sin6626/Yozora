// 全站统一的规范地址构造、日历日期校验与独立页排序比较（零 React/Next 依赖，供服务端、客户端、proxy 与离线脚本共用）。

export type NotePathInput = {
  nid: number;
  slug?: string | null;
  created?: string | Date | null;
  locked?: boolean;
};

export type PageOrderInput = {
  id: string;
  order?: number | null;
  modified?: string | null;
};

export function isValidUtcDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * 与 Core `slugify(slug, { lower: true, strict: true, trim: true })` 及 Admin 完全一致的手记 slug 规范化：
 * 去除拉丁变音符号，转小写，仅保留 ASCII 字母/数字/连字符，纯中文或纯符号返回 undefined。
 */
export function normalizeNoteSlug(slug?: string | null): string | undefined {
  if (typeof slug !== "string") return undefined;
  const normalized = slug
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s_-]+/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || undefined;
}

/**
 * 与 Core 保持一致的手记规范路径段（不含前导斜杠、未编码原始段）：
 * - 未加密且 normalizeNoteSlug(slug) 非空、created 有效时：["notes", YYYY, M, D, normalizedSlug]（UTC 日期，月日不补零）
 * - 否则（含加密手记、存量纯中文/非法 slug）：["notes", String(nid)]
 */
export function notePathSegments(note: NotePathInput): string[] {
  if (note.locked) {
    return ["notes", String(note.nid)];
  }
  const normalizedSlug = normalizeNoteSlug(note.slug);
  if (normalizedSlug && note.created) {
    const date = note.created instanceof Date ? note.created : new Date(note.created);
    if (Number.isFinite(date.getTime())) {
      return [
        "notes",
        String(date.getUTCFullYear()),
        String(date.getUTCMonth() + 1),
        String(date.getUTCDate()),
        normalizedSlug,
      ];
    }
  }
  return ["notes", String(note.nid)];
}

export function noteHref(note: NotePathInput): string {
  return `/${notePathSegments(note).map(encodeURIComponent).join("/")}`;
}

export function postHref(categorySlug: string, slug: string): string {
  return `/posts/${encodeURIComponent(categorySlug)}/${encodeURIComponent(slug)}`;
}

export function pageHref(slug: string): string {
  return `/${encodeURIComponent(slug)}`;
}

export function categoryHref(slug: string): string {
  return `/categories/${encodeURIComponent(slug)}`;
}

export function parseNoteDateParams(raw: {
  year: string;
  month: string;
  day: string;
  slug: string;
}): { year: number; month: number; day: number; slug: string; rawPath: string } | null {
  if (!/^\d{4}$/.test(raw.year) || !/^\d{1,2}$/.test(raw.month) || !/^\d{1,2}$/.test(raw.day)) {
    return null;
  }
  const year = Number(raw.year);
  const month = Number(raw.month);
  const day = Number(raw.day);
  if (!isValidUtcDateParts(year, month, day)) {
    return null;
  }
  let decodedSlug: string;
  try {
    decodedSlug = decodeURIComponent(raw.slug);
  } catch {
    return null;
  }
  const normalizedSlug = normalizeNoteSlug(decodedSlug);
  if (!normalizedSlug) {
    return null;
  }
  return {
    year,
    month,
    day,
    slug: normalizedSlug,
    rawPath: `/notes/${raw.year}/${raw.month}/${raw.day}/${encodeURIComponent(decodedSlug)}`,
  };
}

/**
 * 与 Core 独立页列表（order: -1, modified: -1, _id: 1）完全一致的降序与并列稳定排序规则。
 */
export function comparePagesOrder(a: PageOrderInput, b: PageOrderInput): number {
  const orderDiff = (b.order ?? 0) - (a.order ?? 0);
  if (orderDiff !== 0) return orderDiff;
  const modA = a.modified ? Date.parse(a.modified) : 0;
  const modB = b.modified ? Date.parse(b.modified) : 0;
  const safeModA = Number.isFinite(modA) ? modA : 0;
  const safeModB = Number.isFinite(modB) ? modB : 0;
  if (safeModB !== safeModA) return safeModB - safeModA;
  return String(a.id).localeCompare(String(b.id));
}
