import { isIP } from 'node:net'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { ForbiddenException, Injectable } from '@nestjs/common'
import { YOZORA_INTERNAL } from '~/app.config'
import { getNestExecutionContextRequest } from '~/transformers/get-req.transformer'
import { FORWARDED_IP_HEADERS, isInternalRequest } from './throttler.guard'

export const MIN_INTERNAL_KEY_LENGTH = 32

const ALL_FORWARDED_HEADERS = new Set<string>([
  ...FORWARDED_IP_HEADERS,
  'forwarded',
])

const HEX_MAPPED_IPV4_RE = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/

function isPrivateOrLoopbackIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false
  }
  const [a, b] = parts
  // 127.0.0.0/8 loopback
  if (a === 127) return true
  // 10.0.0.0/8 RFC1918
  if (a === 10) return true
  // 172.16.0.0/12 RFC1918 (Docker default bridges)
  if (a === 172 && b >= 16 && b <= 31) return true
  // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 168) return true
  return false
}

function parseIPv6Groups(ip: string): number[] | null {
  if (ip.includes('.')) return null
  const halves = ip.split('::')
  if (halves.length > 2) return null

  const parseHalf = (part: string): number[] | null => {
    if (!part) return []
    const items = part.split(':')
    const result: number[] = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null
      result.push(Number.parseInt(item, 16))
    }
    return result
  }

  const left = parseHalf(halves[0])
  if (!left) return null
  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parseHalf(halves[1])
  if (!right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

export function isPrivateOrLoopbackAddress(rawAddress: string | undefined): boolean {
  if (typeof rawAddress !== 'string') return false
  const addr = rawAddress.trim().toLowerCase()
  if (!addr || addr.includes('%')) return false

  if (addr.startsWith('::ffff:')) {
    const mapped = addr.slice(7)
    if (isIP(mapped) === 4) {
      return isPrivateOrLoopbackIPv4(mapped)
    }
    const hexMatch = HEX_MAPPED_IPV4_RE.exec(mapped)
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16)
      const lo = Number.parseInt(hexMatch[2], 16)
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      return isPrivateOrLoopbackIPv4(ipv4)
    }
    return false
  }

  const version = isIP(addr)
  if (version === 4) {
    return isPrivateOrLoopbackIPv4(addr)
  }
  if (version === 6) {
    const groups = parseIPv6Groups(addr)
    if (!groups) return false
    // ::1 loopback
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) {
      return true
    }
    // Uncompressed IPv4-mapped IPv6 (e.g. 0:0:0:0:0:ffff:7f00:1)
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      const hi = groups[6]
      const lo = groups[7]
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      return isPrivateOrLoopbackIPv4(ipv4)
    }
    // fc00::/7 Unique Local Address (fc00:: - fdff::)
    if ((groups[0] & 0xfe00) === 0xfc00) {
      return true
    }
    return false
  }

  return false
}

function normalizeHeaders(
  headers: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!headers || typeof headers !== 'object') return {}
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value
  }
  return normalized
}

/**
 * 四重隔离防线（任一不满足统一 403，不依赖 req.user，管理员 Cookie 无法越权）：
 * 1. YOZORA_INTERNAL.key 必须配置且长度 >= 32；
 * 2. 复用 isInternalRequest() 常量时间比对 x-yozora-internal-key 并拒绝既有转发头；
 * 3. 额外拒绝 RFC 7239 `forwarded` 头（兼容大小写）；
 * 4. 读取底层 socket `req.raw.socket.remoteAddress`（严禁读受 trustProxy 影响的 req.ip），
 *    仅放行回环与 RFC1918/ULA 私网地址（正确处理 ::ffff: IPv4-mapped IPv6）。
 */
@Injectable()
export class YozoraInternalGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = YOZORA_INTERNAL.key
    if (!expected || expected.length < MIN_INTERNAL_KEY_LENGTH) {
      throw new ForbiddenException('Forbidden')
    }

    const req = getNestExecutionContextRequest(context)
    const headers = normalizeHeaders(req?.headers as Record<string, unknown>)

    for (const headerName of ALL_FORWARDED_HEADERS) {
      if (headers[headerName] !== undefined) {
        throw new ForbiddenException('Forbidden')
      }
    }

    if (!isInternalRequest(headers)) {
      throw new ForbiddenException('Forbidden')
    }

    const remoteAddress = req?.raw?.socket?.remoteAddress
    if (!isPrivateOrLoopbackAddress(remoteAddress)) {
      throw new ForbiddenException('Forbidden')
    }

    return true
  }
}
