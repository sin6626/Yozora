// Admin 端统一的 URL 规范化、保留字校验与独立页排序辅助（零 Vue/DOM 依赖，便于离线回归测试与三端对齐）。

const RTL_LANG_CODES = new Set(['ar', 'he', 'fa', 'ur'])

export const RESERVED_PAGE_SLUGS = new Set([
  'posts',
  'notes',
  'categories',
  'projects',
  'timeline',
  'friends',
  'says',
  'murmurs',
  'thinking',
  'notebook',
  'yuujinchou',
  'debug',
  'preview',
  'api',
  '_next',
  'admin',
  'proxy',
  'auth',
  'oauth',
  'login',
  'logout',
  'webhook',
  'webhooks',
  'health',
  'feed',
  'feed.xml',
  'rss',
  'atom',
  'sitemap',
  'sitemap.xml',
  'robots.txt',
  'favicon.ico',
  'manifest.webmanifest',
  'assets',
  'images',
  'live2d',
  'static',
  'public',
  'search',
  'tags',
  'topics',
  'archives',
])

const COMMON_REGIONAL_LOCALES = new Set([
  'zh-cn',
  'zh-tw',
  'zh-hk',
  'zh-sg',
  'en-us',
  'en-gb',
  'ja-jp',
  'ko-kr',
])

function isKnownLanguageCode(value: string): boolean {
  if (!/^[a-z]{2,3}$/.test(value)) {
    return false
  }
  if (RTL_LANG_CODES.has(value)) {
    return true
  }
  try {
    return (
      new Intl.DisplayNames(['en'], {
        type: 'language',
        fallback: 'none',
      }).of(value) !== undefined
    )
  } catch {
    return false
  }
}

export function isReservedPageSlug(slug: string): boolean {
  const normalized = slug.trim().toLowerCase()
  if (!normalized) {
    return false
  }
  if (
    RESERVED_PAGE_SLUGS.has(normalized) ||
    COMMON_REGIONAL_LOCALES.has(normalized)
  ) {
    return true
  }
  return isKnownLanguageCode(normalized)
}

/**
 * 与 Core `slugify(slug, { lower: true, strict: true, trim: true })` 一致的手记 slug 规范化：
 * 去除拉丁变音符号，转小写，空白转 `-`，仅保留 ASCII 字母/数字/连字符，折叠并裁掉首尾 `-`。
 * 若输入纯中文或纯符号，返回 undefined。
 */
export function normalizeNoteSlug(slug?: string | null): string | undefined {
  if (typeof slug !== 'string') {
    return undefined
  }
  const normalized = slug
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s_-]+/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return normalized || undefined
}

/**
 * 与 Core 默认 `slugify(slug)` 一致的博文/独立页 slug 标准化：
 * 保留大小写与 ASCII 可打印符号（去除 `/`、变音符号、非 ASCII/emoji），空白折叠为 `-`，裁掉首尾 `-`。
 * 纯中文或纯 emoji 等标准化后为空的输入返回 undefined。
 */
export function normalizeContentSlug(slug?: string | null): string | undefined {
  if (typeof slug !== 'string') {
    return undefined
  }
  const normalized = slug
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\//g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return normalized || undefined
}

export interface SlugValidationResult {
  normalized?: string
  error?: string
  hint?: string
}

export function validatePostSlug(rawInput: string): SlugValidationResult {
  const raw = rawInput.trim()
  if (!raw) return {}
  const normalized = normalizeContentSlug(raw)
  if (!normalized) {
    return {
      error: '无法生成有效英文/数字 slug，保存将被拒绝（请修改路径）',
    }
  }
  return {
    normalized,
    hint: normalized !== raw ? `保存后将规范为：${normalized}` : undefined,
  }
}

export function validatePageSlug(rawInput: string): SlugValidationResult {
  const raw = rawInput.trim()
  if (!raw) return {}
  const normalized = normalizeContentSlug(raw)
  if (!normalized) {
    return {
      error: '无法生成有效页面路径，请使用英文字母、数字或连字符',
    }
  }
  if (isReservedPageSlug(raw) || isReservedPageSlug(normalized)) {
    return {
      normalized,
      error: `「${normalized}」为系统保留字，请更换其他路径`,
    }
  }
  return {
    normalized,
    hint: normalized !== raw ? `保存后将规范为：${normalized}` : undefined,
  }
}

export function buildNotePublicPath(note: {
  nid?: number
  slug?: string | null
  created?: string | Date | null
  locked?: boolean
}): string {
  if (!note.locked) {
    const normalizedSlug = normalizeNoteSlug(note.slug)
    if (normalizedSlug) {
      // 仅在新建未保存预览（无 nid）时允许用当前时间兜底；已有 nid 但缺少有效 created 时一律回退 /notes/{nid}，避免拼出今天日期的 404 地址
      const date = note.created
        ? new Date(note.created)
        : note.nid === undefined
          ? new Date()
          : null
      if (date && Number.isFinite(date.getTime())) {
        return `/notes/${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}/${encodeURIComponent(normalizedSlug)}`
      }
    }
  }
  return note.nid !== undefined ? `/notes/${note.nid}` : ''
}

export function buildPostPublicPath(
  categorySlug: string,
  postSlug: string,
): string {
  return `/posts/${encodeURIComponent(categorySlug)}/${encodeURIComponent(postSlug)}`
}

export function buildExternalUrl(webUrl: string, path: string): string {
  const base = webUrl.replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalizedPath}`
}

/**
 * 与 Core/Web 的独立页降序排序一致：列表顶部获得最大的 order 值。
 */
export function buildPageReorderSeq<T extends { id: string }>(
  orderedItems: readonly T[],
): Array<{ id: string; order: number }> {
  return [...orderedItems]
    .reverse()
    .map((item, idx) => ({ id: item.id, order: idx + 1 }))
}

/**
 * 分页拉取全量独立页清单，避免 >50 条时遗漏后页及局部重排撞序号。
 */
export async function fetchAllPages<T extends { id: string }>(
  fetchPage: (
    page: number,
    size: number,
  ) => Promise<{
    data: T[]
    pagination?: { totalPage?: number }
  }>,
  pageSize = 50,
): Promise<T[]> {
  const first = await fetchPage(1, pageSize)
  const items: T[] = [...(first.data ?? [])]
  const totalPage = Math.max(1, first.pagination?.totalPage ?? 1)
  const seen = new Set(items.map((item) => item.id))
  for (let page = 2; page <= totalPage; page += 1) {
    const next = await fetchPage(page, pageSize)
    for (const item of next.data ?? []) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
      }
    }
  }
  return items
}
