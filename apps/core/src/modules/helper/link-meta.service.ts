import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { extractDominantHexFromRgba } from '@suzuri/editor/schema'
import { BadRequestException, Injectable } from '@nestjs/common'
import sharp from 'sharp'
import type { LookupAddress } from 'node:dns'
import type { LookupFunction } from 'node:net'

export interface LinkMetaResult {
  title?: string
  description?: string
  image?: string
  favicon?: string
  siteName?: string
  themeColor?: string
}

export interface FetchLinkMetaOptions {
  maxBytes?: number
  timeoutMs?: number
  maxRedirects?: number
  imageMaxBytes?: number
  imageTimeoutMs?: number
  lookupImpl?: typeof dns.lookup
  /** Test-only override; production callers always use isBlockedIp. */
  isBlockedIpImpl?: (ip: string) => boolean
}

const DEFAULT_MAX_BYTES = 512 * 1024
const DEFAULT_TIMEOUT_MS = 8_000
const DEFAULT_MAX_REDIRECTS = 3
const DEFAULT_IMAGE_MAX_BYTES = 2 * 1024 * 1024
const DEFAULT_IMAGE_TIMEOUT_MS = 2_500
const COVER_SAMPLE_SIZE = 48
const MAX_IMAGE_INPUT_PIXELS = 16_777_216
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const USER_AGENT =
  'Mozilla/5.0 (compatible; SinPersonalSpaceLinkMeta/1.0; +https://sin6626.me)'

function normalizeIpLiteral(raw: string): string {
  let value = raw.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1)
  }
  const zoneIdx = value.indexOf('%')
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx)
  }
  return value
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((part) => {
    if (!/^\d+$/.test(part)) return Number.NaN
    const n = Number(part)
    return n >= 0 && n <= 255 ? n : Number.NaN
  })
  if (nums.some((n) => Number.isNaN(n))) return null
  return nums as [number, number, number, number]
}

function isBlockedIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false
}

function expandIpv6(ip: string): number[] | null {
  let addr = ip
  // Handle embedded IPv4 tail such as ::ffff:127.0.0.1 or 64:ff9b::10.0.0.1
  const lastColon = addr.lastIndexOf(':')
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Octets(addr.slice(lastColon + 1))
    if (!v4) return null
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return []
    const items = segment.split(':')
    const out: number[] = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return null
      out.push(Number.parseInt(item, 16))
    }
    return out
  }

  const left = parseGroups(halves[0])
  const right = halves.length === 2 ? parseGroups(halves[1]) : []
  if (!left || !right) return null

  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...Array.from({ length: missing }, () => 0), ...right]
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = normalizeIpLiteral(rawIp)
  const family = net.isIP(ip)
  if (family === 4) {
    const octets = parseIpv4Octets(ip)
    return !octets || isBlockedIpv4Octets(octets)
  }
  if (family === 6) {
    const groups = expandIpv6(ip)
    if (!groups) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
    // :: (unspecified) and ::1 (loopback)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
      if (g7 === 0 || g7 === 1) return true
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isBlockedIpv4Octets([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff])
    }
    // ::/96 (deprecated IPv4-compatible IPv6)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true
    }
    // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (local-use NAT64)
    if (g0 === 0x0064 && g1 === 0xff9b) {
      if (g2 === 1) return true
      if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
        return isBlockedIpv4Octets([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff])
      }
    }
    if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 (unique local)
    if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 (link-local)
    if ((g0 & 0xffc0) === 0xfec0) return true // fec0::/10 (deprecated site-local)
    if ((g0 & 0xff00) === 0xff00) return true // ff00::/8 (multicast)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true // 100::/64 (discard)
    if (g0 === 0x2001 && g1 === 0x0db8) return true // 2001:db8::/32 (documentation)
    return false
  }
  return true
}

export function parseAndValidateTargetUrl(
  rawUrl: string,
  checkBlockedIp: (ip: string) => boolean = isBlockedIp,
): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new BadRequestException('Invalid URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException('Only http and https URLs are allowed')
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('URLs with embedded credentials are not allowed')
  }
  const host = normalizeIpLiteral(parsed.hostname)
  if (!host) {
    throw new BadRequestException('URL hostname is required')
  }
  if (net.isIP(host) !== 0 && checkBlockedIp(host)) {
    throw new BadRequestException('Target IP address is blocked')
  }
  return parsed
}

export function createSafeLookup(
  rawLookup: typeof dns.lookup = dns.lookup,
  checkBlockedIp: (ip: string) => boolean = isBlockedIp,
): LookupFunction {
  return (hostname, options, callback) => {
    const bareHost = normalizeIpLiteral(hostname)
    if (net.isIP(bareHost) !== 0) {
      if (checkBlockedIp(bareHost)) {
        callback(new BadRequestException('Target IP address is blocked'), '', 4)
        return
      }
      const family = net.isIP(bareHost)
      if (options.all) {
        callback(null, [{ address: bareHost, family }])
      } else {
        callback(null, bareHost, family)
      }
      return
    }

    rawLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        callback(err, '', 4)
        return
      }
      const list: LookupAddress[] = Array.isArray(addresses) ? addresses : []
      if (list.length === 0) {
        callback(new BadRequestException('Failed to resolve target host'), '', 4)
        return
      }
      for (const entry of list) {
        if (checkBlockedIp(entry.address)) {
          callback(
            new BadRequestException('Target host resolves to a blocked IP address'),
            '',
            4,
          )
          return
        }
      }
      const requestedFamily =
        options.family === 4 || options.family === 6 ? options.family : 0
      const filtered = requestedFamily
        ? list.filter((entry) => entry.family === requestedFamily)
        : list
      const selected = filtered.length > 0 ? filtered : list
      if (options.all) {
        callback(null, selected)
      } else {
        callback(null, selected[0].address, selected[0].family)
      }
    })
  }
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : ''
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : ''
    })
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  for (const match of tag.matchAll(re)) {
    const key = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[key] = decodeHtmlEntities(value).trim()
  }
  return attrs
}

function resolveHttpAssetUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined
  try {
    const resolved = new URL(raw.trim(), base)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return undefined
    }
    return resolved.href
  } catch {
    return undefined
  }
}

function cleanText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined
  const compact = value.replace(/\s+/g, ' ').trim()
  if (!compact) return undefined
  return compact.length > maxLength ? compact.slice(0, maxLength).trim() : compact
}

const META_TAG_RE = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi
const LINK_TAG_RE = /<link\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi

export function extractLinkMeta(html: string, finalUrl: string): LinkMetaResult {
  const metas = new Map<string, string>()
  for (const match of html.matchAll(META_TAG_RE)) {
    const attrs = parseAttributes(match[0])
    const key = (attrs.property || attrs.name || '').toLowerCase()
    if (key && attrs.content && !metas.has(key)) {
      metas.set(key, attrs.content)
    }
  }

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const rawTitle =
    metas.get('og:title') ||
    metas.get('twitter:title') ||
    (titleMatch ? decodeHtmlEntities(titleMatch[1]) : undefined)

  const rawDescription =
    metas.get('og:description') ||
    metas.get('twitter:description') ||
    metas.get('description')

  const rawSiteName = metas.get('og:site_name')
  const rawImage = metas.get('og:image') || metas.get('twitter:image')

  let rawFavicon: string | undefined
  for (const match of html.matchAll(LINK_TAG_RE)) {
    const attrs = parseAttributes(match[0])
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/)
    if (
      attrs.href &&
      (rel.includes('icon') ||
        rel.includes('shortcut') ||
        rel.includes('apple-touch-icon'))
    ) {
      rawFavicon = attrs.href
      if (rel.includes('icon')) break
    }
  }

  let fallbackFavicon: string | undefined
  try {
    fallbackFavicon = `${new URL(finalUrl).origin}/favicon.ico`
  } catch {
    fallbackFavicon = undefined
  }

  const title = cleanText(rawTitle, 300)
  const description = cleanText(rawDescription, 500)
  const siteName = cleanText(rawSiteName, 120)
  const image = resolveHttpAssetUrl(rawImage, finalUrl)
  const favicon = resolveHttpAssetUrl(rawFavicon, finalUrl) ?? fallbackFavicon

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(favicon ? { favicon } : {}),
    ...(siteName ? { siteName } : {}),
  }
}

interface HopResult {
  statusCode: number
  location?: string
  html: string
  truncated: boolean
  receivedBytes: number
}

function requestSingleHop(
  url: URL,
  safeLookup: LookupFunction,
  maxBytes: number,
  remainingMs: number,
): Promise<HopResult> {
  return new Promise((resolve, reject) => {
    if (remainingMs <= 0) {
      reject(new BadRequestException('Link metadata request timed out'))
      return
    }
    const transport = url.protocol === 'https:' ? https : http
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    const req = transport.request(
      url,
      {
        method: 'GET',
        agent: false,
        lookup: safeLookup,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        const locationHeader = res.headers.location
        const location = Array.isArray(locationHeader)
          ? locationHeader[0]
          : locationHeader

        if (REDIRECT_STATUSES.has(statusCode) && location) {
          res.resume()
          res.destroy()
          finish(() =>
            resolve({
              statusCode,
              location,
              html: '',
              truncated: false,
              receivedBytes: 0,
            }),
          )
          return
        }

        const contentType = String(res.headers['content-type'] ?? '').toLowerCase()
        if (
          contentType &&
          !contentType.includes('text/html') &&
          !contentType.includes('application/xhtml+xml') &&
          !contentType.includes('text/plain')
        ) {
          res.destroy()
          finish(() =>
            resolve({
              statusCode,
              html: '',
              truncated: false,
              receivedBytes: 0,
            }),
          )
          return
        }

        const chunks: Buffer[] = []
        let receivedBytes = 0
        let truncated = false

        res.on('data', (chunk: Buffer) => {
          if (settled) return
          const remaining = maxBytes - receivedBytes
          if (remaining <= 0) {
            truncated = true
            res.destroy()
            req.destroy()
            finish(() =>
              resolve({
                statusCode,
                html: Buffer.concat(chunks, receivedBytes).toString('utf8'),
                truncated: true,
                receivedBytes,
              }),
            )
            return
          }
          if (chunk.length > remaining) {
            chunks.push(chunk.subarray(0, remaining))
            receivedBytes += remaining
            truncated = true
            res.destroy()
            req.destroy()
            finish(() =>
              resolve({
                statusCode,
                html: Buffer.concat(chunks, receivedBytes).toString('utf8'),
                truncated: true,
                receivedBytes,
              }),
            )
            return
          }
          chunks.push(chunk)
          receivedBytes += chunk.length
        })

        res.on('end', () => {
          finish(() =>
            resolve({
              statusCode,
              html: Buffer.concat(chunks, receivedBytes).toString('utf8'),
              truncated,
              receivedBytes,
            }),
          )
        })

        res.on('error', (err) => {
          if (truncated) {
            finish(() =>
              resolve({
                statusCode,
                html: Buffer.concat(chunks, receivedBytes).toString('utf8'),
                truncated: true,
                receivedBytes,
              }),
            )
            return
          }
          finish(() => reject(err))
        })
      },
    )

    const timer = setTimeout(() => {
      req.destroy()
      finish(() => reject(new BadRequestException('Link metadata request timed out')))
    }, remainingMs)

    req.on('error', (err) => {
      if (err instanceof BadRequestException) {
        finish(() => reject(err))
        return
      }
      finish(() =>
        reject(new BadRequestException(`Failed to fetch URL metadata: ${err.message}`)),
      )
    })

    req.end()
  })
}

type ImageHopResult =
  | { kind: 'redirect'; location: string }
  | { kind: 'ok'; buffer: Buffer }
  | { kind: 'skip' }

function isAllowedCoverContentType(rawHeader: string | string[] | undefined): boolean {
  const raw = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  const mime = String(raw ?? '').split(';', 1)[0].trim().toLowerCase()
  return mime.startsWith('image/') && mime !== 'image/svg+xml'
}

function requestSingleImageHop(
  url: URL,
  safeLookup: LookupFunction,
  maxBytes: number,
  remainingMs: number,
): Promise<ImageHopResult> {
  return new Promise((resolve) => {
    if (remainingMs <= 0) {
      resolve({ kind: 'skip' })
      return
    }
    const transport = url.protocol === 'https:' ? https : http
    let settled = false
    const finish = (result: ImageHopResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const req = transport.request(
      url,
      {
        method: 'GET',
        agent: false,
        lookup: safeLookup,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'image/*;q=0.9,*/*;q=0.1',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        const locationHeader = res.headers.location
        const location = Array.isArray(locationHeader)
          ? locationHeader[0]
          : locationHeader

        if (REDIRECT_STATUSES.has(statusCode) && location) {
          res.resume()
          res.destroy()
          finish({ kind: 'redirect', location })
          return
        }

        if (statusCode < 200 || statusCode >= 300) {
          res.destroy()
          req.destroy()
          finish({ kind: 'skip' })
          return
        }

        if (!isAllowedCoverContentType(res.headers['content-type'])) {
          res.destroy()
          req.destroy()
          finish({ kind: 'skip' })
          return
        }

        const rawLength = Array.isArray(res.headers['content-length'])
          ? res.headers['content-length'][0]
          : res.headers['content-length']
        if (rawLength !== undefined) {
          const declaredLength = Number(rawLength)
          if (
            Number.isFinite(declaredLength) &&
            (declaredLength <= 0 || declaredLength > maxBytes)
          ) {
            res.destroy()
            req.destroy()
            finish({ kind: 'skip' })
            return
          }
        }

        const chunks: Buffer[] = []
        let receivedBytes = 0

        res.on('data', (chunk: Buffer) => {
          if (settled) return
          receivedBytes += chunk.length
          if (receivedBytes > maxBytes) {
            res.destroy()
            req.destroy()
            finish({ kind: 'skip' })
            return
          }
          chunks.push(chunk)
        })

        res.on('end', () => {
          if (receivedBytes <= 0) {
            finish({ kind: 'skip' })
            return
          }
          finish({ kind: 'ok', buffer: Buffer.concat(chunks, receivedBytes) })
        })

        res.on('error', () => finish({ kind: 'skip' }))
        res.on('close', () => finish({ kind: 'skip' }))
      },
    )

    const timer = setTimeout(() => {
      req.destroy()
      finish({ kind: 'skip' })
    }, remainingMs)

    req.on('error', () => finish({ kind: 'skip' }))
    req.end()
  })
}

async function fetchSafeImageBuffer(
  rawImageUrl: string,
  safeLookup: LookupFunction,
  checkBlockedIp: (ip: string) => boolean,
  maxBytes: number,
  timeoutMs: number,
  maxRedirects: number,
): Promise<Buffer | undefined> {
  try {
    let currentUrl = parseAndValidateTargetUrl(rawImageUrl, checkBlockedIp)
    const deadline = Date.now() + timeoutMs

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) return undefined
      const res = await requestSingleImageHop(
        currentUrl,
        safeLookup,
        maxBytes,
        remainingMs,
      )
      if (res.kind === 'redirect') {
        if (hop >= maxRedirects) return undefined
        const nextUrl = new URL(res.location, currentUrl).href
        currentUrl = parseAndValidateTargetUrl(nextUrl, checkBlockedIp)
        continue
      }
      if (res.kind === 'ok') {
        return res.buffer
      }
      return undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

export async function extractDominantHexFromImageBuffer(
  buffer: Buffer,
): Promise<string | undefined> {
  try {
    const { data, info } = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_INPUT_PIXELS,
    })
      .rotate()
      .resize(COVER_SAMPLE_SIZE, COVER_SAMPLE_SIZE, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    return extractDominantHexFromRgba(data, info.width, info.height)
  } catch {
    return undefined
  }
}

@Injectable()
export class LinkMetaService {
  async fetchLinkMeta(
    rawUrl: string,
    options: FetchLinkMetaOptions = {},
  ): Promise<LinkMetaResult> {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
    const imageMaxBytes = options.imageMaxBytes ?? DEFAULT_IMAGE_MAX_BYTES
    const imageTimeoutMs = options.imageTimeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS
    const checkBlockedIp = options.isBlockedIpImpl ?? isBlockedIp
    const safeLookup = createSafeLookup(options.lookupImpl ?? dns.lookup, checkBlockedIp)

    let currentUrl = parseAndValidateTargetUrl(rawUrl, checkBlockedIp)
    const deadline = Date.now() + timeoutMs

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const remainingMs = deadline - Date.now()
      const res = await requestSingleHop(currentUrl, safeLookup, maxBytes, remainingMs)

      if (REDIRECT_STATUSES.has(res.statusCode) && res.location) {
        if (hop >= maxRedirects) {
          throw new BadRequestException('Too many redirects')
        }
        const nextUrl = new URL(res.location, currentUrl).href
        currentUrl = parseAndValidateTargetUrl(nextUrl, checkBlockedIp)
        continue
      }

      if (res.statusCode < 200 || res.statusCode >= 400) {
        throw new BadRequestException(`Upstream responded with HTTP ${res.statusCode}`)
      }

      const meta = extractLinkMeta(res.html, currentUrl.href)
      if (!meta.image) {
        return meta
      }

      const imageBuffer = await fetchSafeImageBuffer(
        meta.image,
        safeLookup,
        checkBlockedIp,
        imageMaxBytes,
        imageTimeoutMs,
        maxRedirects,
      )
      const themeColor = imageBuffer
        ? await extractDominantHexFromImageBuffer(imageBuffer)
        : undefined
      return themeColor ? { ...meta, themeColor } : meta
    }

    throw new BadRequestException('Too many redirects')
  }
}
