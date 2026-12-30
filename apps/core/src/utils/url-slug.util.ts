import slugify from 'slugify'

const RTL_LANG_CODES = new Set(['ar', 'he', 'fa', 'ur'])

/**
 * 站点一级系统路由、基础设施路径与静态端点（均按小写比较）。
 * 独立页 slug 严禁与这些保留字冲突，避免抢占或被系统路由遮蔽。
 */
export const RESERVED_PAGE_SLUGS = new Set([
  // Web 一级静态路由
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
  // 系统与接口前缀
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
  // 静态与订阅端点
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
  // 常见聚合/筛选保留词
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

export function normalizeNoteSlug(slug?: string | null): string | undefined {
  if (typeof slug !== 'string') {
    return undefined
  }
  const normalized = slugify(slug, { lower: true, strict: true, trim: true })
  return normalized || undefined
}

export function isValidUtcDateParts(
  year: number,
  month: number,
  day: number,
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return false
  }
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function buildNoteSeoPath(note: {
  created?: string | Date | null
  slug?: string | null
  locked?: boolean
}): string | null {
  if (note.locked) {
    return null
  }
  const normalizedSlug = normalizeNoteSlug(note.slug)
  if (!normalizedSlug || !note.created) {
    return null
  }
  const date = new Date(note.created)
  if (!Number.isFinite(date.getTime())) {
    return null
  }
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  return `/notes/${year}/${month}/${day}/${encodeURIComponent(normalizedSlug)}`
}

export function buildNotePublicPath(note: {
  nid: number
  created?: string | Date | null
  slug?: string | null
  locked?: boolean
}): string {
  return buildNoteSeoPath(note) ?? `/notes/${note.nid}`
}

export function buildPostPublicPath(
  categorySlug: string,
  postSlug: string,
): string {
  return `/posts/${encodeURIComponent(categorySlug)}/${encodeURIComponent(postSlug)}`
}
