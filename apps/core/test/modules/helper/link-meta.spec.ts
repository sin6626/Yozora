import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { BadRequestException } from '@nestjs/common'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AuthGuard } from '~/common/guards/auth.guard'
import { HelperController } from '~/modules/helper/helper.controller'
import {
  createSafeLookup,
  extractLinkMeta,
  isBlockedIp,
  LinkMetaService,
  parseAndValidateTargetUrl,
} from '~/modules/helper/link-meta.service'

describe('LinkMetaService SSRF guard & metadata extraction', () => {
  it('guards POST /helper/link-meta with @Auth() (AuthGuard)', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      HelperController.prototype.linkMeta,
    ) as unknown[] | undefined
    expect(Array.isArray(guards)).toBe(true)
    expect(guards).toContain(AuthGuard)
  })

  it.each([
    '::',
    '::1',
    '0:0:0:0:0:0:0:0',
    '0:0:0:0:0:0:0:1',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:192.168.1.1',
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '198.18.0.1',
    '198.19.255.254',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    'not-an-ip',
  ])('blocks non-public IP %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true)
  })

  it.each([
    '93.184.216.34',
    '1.1.1.1',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
    '::ffff:93.184.216.34',
  ])('allows public IP %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false)
  })

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'data:text/html,<title>x</title>',
    'gopher://127.0.0.1:6379/',
    'http://user:pass@example.com/',
    'http://[::]/',
    'http://[::1]/',
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://[::ffff:127.0.0.1]/',
    'http://0x7f000001/',
    'http://2130706433/',
  ])('rejects disallowed URL %s before connecting', (url) => {
    expect(() => parseAndValidateTargetUrl(url)).toThrow(BadRequestException)
  })

  it('blocks DNS answers containing any private/loopback/IPv6-mapped IP inside socket lookup', async () => {
    const blockedDnsCases = [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '::', family: 6 }],
      [{ address: '::1', family: 6 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '10.0.0.1', family: 4 }],
      [{ address: '::ffff:127.0.0.1', family: 6 }],
      [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    ]

    for (const answers of blockedDnsCases) {
      const lookup = createSafeLookup(
        ((_host: string, _opts: unknown, cb: any) => {
          cb(null, answers)
        }) as any,
      )
      await new Promise<void>((resolve, reject) => {
        lookup('rebind.example.test', { all: true }, (err) => {
          try {
            expect(err).toBeInstanceOf(BadRequestException)
            resolve()
          } catch (assertionError) {
            reject(assertionError)
          }
        })
      })
    }
  })

  it('extracts og/twitter/title/description/image/favicon and resolves relative URLs', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Suzuri &amp; Yozora" />
          <meta name="description" content="Desc from meta" />
          <meta property="og:image" content="/assets/og.png?a=1&amp;b=2" />
          <meta property="og:site_name" content="Sin Space" />
          <link rel="icon" href="/icons/fav.svg" />
        </head>
        <body>Hello</body>
      </html>`

    const meta = extractLinkMeta(html, 'https://example.test/posts/hello')
    expect(meta).toEqual({
      title: 'Suzuri & Yozora',
      description: 'Desc from meta',
      image: 'https://example.test/assets/og.png?a=1&b=2',
      favicon: 'https://example.test/icons/fav.svg',
      siteName: 'Sin Space',
    })
  })

  it('handles quoted ">" and whitespace around "=" inside <meta>/<link> while preserving OG priority', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <meta name="description" content="Plain Desc" />
          <meta property = "og:title" content = "A > B" />
          <meta property="og:description" content='C > D' />
          <meta content = "E > F" property = "og:site_name" />
          <link title = "Site > Icon" rel = "icon" href = "/icons/a.ico" />
        </head>
      </html>`

    const meta = extractLinkMeta(html, 'https://example.test/page')
    expect(meta).toEqual({
      title: 'A > B',
      description: 'C > D',
      siteName: 'E > F',
      favicon: 'https://example.test/icons/a.ico',
    })
  })

  describe('live HTTP transport: redirects, SSRF hops, and 512KB streaming cap', () => {
    let server: http.Server
    let port: number
    let privateHits = 0
    const service = new LinkMetaService()

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/ok') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(
            '<html><head><title>Direct Page</title><meta name="description" content="Direct Desc"><meta property="og:image" content="/cover.jpg"></head></html>',
          )
          return
        }
        if (req.url === '/redirect-ok') {
          res.writeHead(302, { location: '/ok' })
          res.end()
          return
        }
        if (req.url === '/redirect-private') {
          res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` })
          res.end()
          return
        }
        if (req.url === '/redirect-metadata') {
          res.writeHead(302, {
            location: 'http://169.254.169.254/latest/meta-data/',
          })
          res.end()
          return
        }
        if (req.url === '/redirect-loop') {
          res.writeHead(302, { location: '/redirect-loop' })
          res.end()
          return
        }
        if (req.url === '/secret') {
          privateHits++
          res.writeHead(200, { 'content-type': 'text/html' })
          res.end('<title>SECRET</title>')
          return
        }
        if (req.url === '/huge') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.write('<html><head><title>Before Cap</title></head><body>')
          // Stream > 700KB so the 512KB cap triggers mid-stream
          const chunk = 'A'.repeat(64 * 1024)
          for (let i = 0; i < 12; i++) {
            res.write(chunk)
          }
          res.end(
            '<meta name="description" content="AFTER_512KB_MUST_NOT_APPEAR"></body></html>',
          )
          return
        }
        res.writeHead(404)
        res.end('not found')
      })

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = (server.address() as AddressInfo).port
          resolve()
        })
      })
    })

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })

    // Simulate a public domain whose DNS lookup points to our local test server,
    // while keeping real isBlockedIp active for every other address (127.0.0.1 in redirect, 169.254.169.254, etc.).
    const publicHostOptions = () => {
      const lookupImpl = ((hostname: string, _opts: unknown, cb: any) => {
        if (hostname === 'public.example.test') {
          cb(null, [{ address: '127.0.0.1', family: 4 }])
          return
        }
        cb(null, [{ address: '127.0.0.1', family: 4 }])
      }) as any
      return {
        lookupImpl,
        isBlockedIpImpl: (ip: string) => (ip === '127.0.0.1' ? false : isBlockedIp(ip)),
      }
    }

    it('follows valid redirects and extracts metadata', async () => {
      const meta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/redirect-ok`,
        publicHostOptions(),
      )
      expect(meta.title).toBe('Direct Page')
      expect(meta.description).toBe('Direct Desc')
      expect(meta.image).toBe(`http://public.example.test:${port}/cover.jpg`)
      expect(meta.favicon).toBe(`http://public.example.test:${port}/favicon.ico`)
    })

    it('blocks redirect hops targeting private/metadata IPs', async () => {
      privateHits = 0
      // Only allow initial hostname lookup to hit local test server; block literal 127.0.0.1 / 169.254.169.254 hops
      let firstHop = true
      const hopGuardedOptions = {
        lookupImpl: ((_hostname: string, _opts: unknown, cb: any) => {
          cb(null, [{ address: '127.0.0.1', family: 4 }])
        }) as any,
        isBlockedIpImpl: (ip: string) => {
          if (firstHop && ip === '127.0.0.1') {
            firstHop = false
            return false
          }
          return isBlockedIp(ip)
        },
      }

      await expect(
        service.fetchLinkMeta(
          `http://public.example.test:${port}/redirect-private`,
          hopGuardedOptions,
        ),
      ).rejects.toThrow(BadRequestException)
      expect(privateHits).toBe(0)

      await expect(
        service.fetchLinkMeta(
          `http://public.example.test:${port}/redirect-metadata`,
          publicHostOptions(),
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('rejects redirect loops beyond maxRedirects', async () => {
      await expect(
        service.fetchLinkMeta(
          `http://public.example.test:${port}/redirect-loop`,
          publicHostOptions(),
        ),
      ).rejects.toThrow(/Too many redirects/)
    })

    it('enforces 512KB streaming byte cap without reading trailing content', async () => {
      const meta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/huge`,
        publicHostOptions(),
      )
      expect(meta.title).toBe('Before Cap')
      expect(meta.description).toBeUndefined()
    })

    it('blocks socket connect when DNS resolves to private IP using real isBlockedIp', async () => {
      await expect(
        service.fetchLinkMeta(`http://rebind.example.test:${port}/ok`, {
          lookupImpl: ((_hostname: string, _opts: unknown, cb: any) => {
            cb(null, [{ address: '127.0.0.1', family: 4 }])
          }) as any,
        }),
      ).rejects.toThrow(BadRequestException)
    })
  })
})
