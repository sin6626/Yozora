import { UAParser } from 'ua-parser-js'

export interface ParsedUA {
  ua: string
  browser: {
    name?: string
    version?: string
    major?: string
    type?: string
  }
  cpu: {
    architecture?: string
  }
  device: {
    type?: string
    model?: string
    vendor?: string
  }
  engine: {
    name?: string
    version?: string
  }
  os: {
    name?: string
    version?: string
  }
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const PLATFORM_RE = /^[A-Za-z0-9 ._+-]{1,32}$/
const VERSION_RE = /^\d+(?:\.\d+){0,5}$/
const ALL_ZERO_VERSION_RE = /^0(?:\.0)*$/
const MODEL_RE = /^[A-Za-z0-9 ._+/()-]{1,64}$/
const BRAND_RE = /^[A-Za-z0-9 ._+-]{1,48}$/
const GREASE_BRAND_RE = /not.?a.?brand/i
const ARCH_RE = /^[A-Za-z0-9_-]{1,16}$/

const MAX_PLATFORM_LEN = 32
const MAX_VERSION_LEN = 32
const MAX_MODEL_LEN = 64
const MAX_QUERY_BRAND_LIST_LEN = 256
const MAX_HEADER_BRAND_LIST_LEN = 512
const MAX_BRAND_ITEMS = 8

type HeaderRecord = Record<string, string | string[] | undefined>

function readHeader(
  headers: HeaderRecord | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined
  const direct = headers[name]
  if (typeof direct === 'string') return direct
  if (Array.isArray(direct) && typeof direct[0] === 'string') return direct[0]

  const lower = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== lower) continue
    const value = headers[key]
    if (typeof value === 'string') return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  }
  return undefined
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function sanitizePlatform(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = stripOuterQuotes(raw)
  if (!value || value.length > MAX_PLATFORM_LEN || !PLATFORM_RE.test(value)) {
    return undefined
  }
  if (value.toLowerCase() === 'unknown') return undefined
  return value
}

function sanitizeVersion(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = stripOuterQuotes(raw)
  if (!value || value.length > MAX_VERSION_LEN || !VERSION_RE.test(value)) {
    return undefined
  }
  return value
}

function sanitizePlatformVersion(
  raw: string | null | undefined,
): string | undefined {
  const value = sanitizeVersion(raw)
  if (!value || ALL_ZERO_VERSION_RE.test(value)) return undefined
  return value
}

function sanitizeModel(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = stripOuterQuotes(raw)
  if (!value || value.length > MAX_MODEL_LEN || !MODEL_RE.test(value)) {
    return undefined
  }
  return value
}

function sanitizeBrandList(
  raw: string | null | undefined,
  maxLength: number,
): string | undefined {
  if (!raw || raw.length > maxLength || CONTROL_CHARS.test(raw)) {
    return undefined
  }
  const items = raw.split(',').slice(0, MAX_BRAND_ITEMS)
  const sanitized: string[] = []
  for (const item of items) {
    const parts = item.split(';v=')
    if (parts.length !== 2) continue
    const brand = stripOuterQuotes(parts[0])
    const version = stripOuterQuotes(parts[1])
    if (!brand || GREASE_BRAND_RE.test(brand) || !BRAND_RE.test(brand)) {
      continue
    }
    if (!version || version.length > MAX_VERSION_LEN || !VERSION_RE.test(version)) {
      continue
    }
    sanitized.push(`"${brand}";v="${version}"`)
  }
  return sanitized.length > 0 ? sanitized.join(', ') : undefined
}

function sanitizeMobile(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = raw.trim()
  return value === '?0' || value === '?1' ? value : undefined
}

function sanitizeArch(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = stripOuterQuotes(raw)
  return value && ARCH_RE.test(value) ? value : undefined
}

function sanitizeBitness(raw: string | null | undefined): string | undefined {
  if (!raw || CONTROL_CHARS.test(raw)) return undefined
  const value = stripOuterQuotes(raw)
  return value === '32' || value === '64' ? value : undefined
}

export async function parseRequestUA(
  headers: HeaderRecord | undefined,
  searchParams?: URLSearchParams,
): Promise<ParsedUA> {
  const userAgent = readHeader(headers, 'user-agent') ?? ''

  const platform =
    sanitizePlatform(readHeader(headers, 'sec-ch-ua-platform')) ??
    sanitizePlatform(searchParams?.get('chPlatform'))
  const platformVersion =
    sanitizePlatformVersion(readHeader(headers, 'sec-ch-ua-platform-version')) ??
    sanitizePlatformVersion(searchParams?.get('chPlatformVersion'))
  const model =
    sanitizeModel(readHeader(headers, 'sec-ch-ua-model')) ??
    sanitizeModel(searchParams?.get('chModel'))
  const fullVersionList =
    sanitizeBrandList(
      readHeader(headers, 'sec-ch-ua-full-version-list'),
      MAX_HEADER_BRAND_LIST_LEN,
    ) ??
    sanitizeBrandList(
      searchParams?.get('chFullVersionList'),
      MAX_QUERY_BRAND_LIST_LEN,
    )
  const mobile = sanitizeMobile(readHeader(headers, 'sec-ch-ua-mobile'))
  const arch = sanitizeArch(readHeader(headers, 'sec-ch-ua-arch'))
  const bitness = sanitizeBitness(readHeader(headers, 'sec-ch-ua-bitness'))

  const mergedHeaders: Record<string, string> = {
    'user-agent': userAgent,
  }

  // Only pass sec-ch-ua-platform when a validated platformVersion is also available;
  // otherwise ua-parser-js clears UA-derived os.version (e.g. macOS 10.15.7 -> undefined)
  // or misclassifies older Windows (e.g. Windows 7 -> Windows 10).
  if (platform && platformVersion) {
    mergedHeaders['sec-ch-ua-platform'] = `"${platform}"`
    mergedHeaders['sec-ch-ua-platform-version'] = `"${platformVersion}"`
  }
  if (model) {
    mergedHeaders['sec-ch-ua-model'] = `"${model}"`
  }
  // Only pass high-entropy fullVersionList for browser overrides; bare low-entropy
  // sec-ch-ua only carries major versions and would downgrade non-frozen UA versions.
  if (fullVersionList) {
    mergedHeaders['sec-ch-ua-full-version-list'] = fullVersionList
  }
  if (mobile) {
    mergedHeaders['sec-ch-ua-mobile'] = mobile
  }
  if (arch) {
    mergedHeaders['sec-ch-ua-arch'] = `"${arch}"`
  }
  if (bitness) {
    mergedHeaders['sec-ch-ua-bitness'] = `"${bitness}"`
  }

  const parser = new UAParser(userAgent, mergedHeaders)
  const result = await parser.getResult().withClientHints()

  const os: ParsedUA['os'] = { ...result.os }
  if (!os.name && platform) {
    os.name = platform
  }

  return {
    ua: result.ua,
    browser: { ...result.browser },
    cpu: { ...result.cpu },
    device: { ...result.device },
    engine: { ...result.engine },
    os,
  }
}
