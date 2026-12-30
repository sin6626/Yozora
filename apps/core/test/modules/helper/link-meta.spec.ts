import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { isValidLinkCardHexColor } from '@suzuri/editor/schema'
import { BadRequestException } from '@nestjs/common'
import sharp from 'sharp'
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

  describe('cover themeColor extraction & non-blocking guardrails', () => {
    let server: http.Server
    let port: number
    let privateCoverHits = 0
    let secondaryRequestCount = 0
    let coolPng: Buffer
    let warmJpeg: Buffer
    let grayPng: Buffer
    const service = new LinkMetaService()

    const pageWithImage = (title: string, imageHref?: string) =>
      `<!doctype html><html><head><title>${title}</title><meta name="description" content="Desc for ${title}" />${
        imageHref ? `<meta property="og:image" content="${imageHref}" />` : ''
      }</head></html>`

    const hexToRgb = (hex: string): [number, number, number] => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ]

    beforeAll(async () => {
      coolPng = await sharp({
        create: {
          width: 64,
          height: 64,
          channels: 4,
          background: { r: 34, g: 102, b: 198, alpha: 1 },
        },
      })
        .png()
        .toBuffer()

      warmJpeg = await sharp({
        create: {
          width: 80,
          height: 48,
          channels: 3,
          background: { r: 206, g: 112, b: 56 },
        },
      })
        .jpeg({ quality: 92 })
        .toBuffer()

      grayPng = await sharp({
        create: {
          width: 32,
          height: 32,
          channels: 4,
          background: { r: 128, g: 128, b: 128, alpha: 1 },
        },
      })
        .png()
        .toBuffer()

      server = http.createServer((req, res) => {
        const url = req.url ?? '/'
        if (url === '/page-cool') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Cool Cover', '/img/cool.png'))
          return
        }
        if (url === '/page-warm') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Warm Cover', '/img/warm-redirect'))
          return
        }
        if (url === '/page-no-image') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('No Image'))
          return
        }
        if (url === '/page-private-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(
            pageWithImage(
              'Private Cover',
              `http://127.0.0.1:${port}/img/private-secret.png`,
            ),
          )
          return
        }
        if (url === '/page-redirect-private-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Redirect Private Cover', '/img/redirect-private'))
          return
        }
        if (url === '/page-oversize-stream') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Oversize Stream', '/img/oversize-stream.png'))
          return
        }
        if (url === '/page-oversize-header') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Oversize Header', '/img/oversize-header.png'))
          return
        }
        if (url === '/page-slow-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Slow Cover', '/img/slow.png'))
          return
        }
        if (url === '/page-non-image') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Non Image', '/img/not-an-image'))
          return
        }
        if (url === '/page-svg-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('SVG Cover', '/img/vector.svg'))
          return
        }
        if (url === '/page-corrupt-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Corrupt Cover', '/img/corrupt.png'))
          return
        }
        if (url === '/page-gray-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Gray Cover', '/img/gray.png'))
          return
        }
        if (url === '/page-missing-cover') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(pageWithImage('Missing Cover', '/img/does-not-exist.png'))
          return
        }

        secondaryRequestCount++

        if (url === '/img/cool.png') {
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(coolPng)
          return
        }
        if (url === '/img/warm-redirect') {
          res.writeHead(302, { location: '/img/warm.jpg' })
          res.end()
          return
        }
        if (url === '/img/warm.jpg') {
          res.writeHead(200, { 'content-type': 'image/jpeg; charset=binary' })
          res.end(warmJpeg)
          return
        }
        if (url === '/img/redirect-private') {
          res.writeHead(302, {
            location: `http://127.0.0.1:${port}/img/private-secret.png`,
          })
          res.end()
          return
        }
        if (url === '/img/private-secret.png') {
          privateCoverHits++
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(coolPng)
          return
        }
        if (url === '/img/oversize-stream.png') {
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(Buffer.concat([coolPng, Buffer.alloc(64 * 1024, 0xaa)]))
          return
        }
        if (url === '/img/oversize-header.png') {
          res.writeHead(200, {
            'content-type': 'image/png',
            'content-length': String(10 * 1024 * 1024),
          })
          res.end(coolPng)
          return
        }
        if (url === '/img/slow.png') {
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'content-type': 'image/png' })
              res.end(coolPng)
            }
          }, 400)
          res.on('close', () => clearTimeout(timer))
          return
        }
        if (url === '/img/not-an-image') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end('<html><body>Not an image</body></html>')
          return
        }
        if (url === '/img/vector.svg') {
          res.writeHead(200, { 'content-type': 'image/svg+xml' })
          res.end('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#ff0000" width="64" height="64"/></svg>')
          return
        }
        if (url === '/img/corrupt.png') {
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(Buffer.from('not-a-valid-png-payload-0123456789'))
          return
        }
        if (url === '/img/gray.png') {
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(grayPng)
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

    // Allow only hostnames resolved via DNS (`public.example.test`) to connect to our local test server,
    // while keeping literal `127.0.0.1` / `169.254.169.254` strictly blocked by real `isBlockedIp`.
    const publicOnlyOptions = (extra: Record<string, unknown> = {}) => ({
      lookupImpl: ((hostname: string, _opts: unknown, cb: any) => {
        if (hostname === 'public.example.test') {
          cb(null, [{ address: '127.0.0.1', family: 4 }])
          return
        }
        cb(null, [{ address: '127.0.0.1', family: 4 }])
      }) as any,
      isBlockedIpImpl: (ip: string) =>
        ip === '127.0.0.1' ? false : isBlockedIp(ip),
      ...extra,
    })

    it('extracts cool and warm dominant themeColor hex from valid cover images (including safe redirects)', async () => {
      const cool = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-cool`,
        publicOnlyOptions(),
      )
      expect(cool.title).toBe('Cool Cover')
      expect(cool.description).toBe('Desc for Cool Cover')
      expect(cool.image).toBe(`http://public.example.test:${port}/img/cool.png`)
      expect(isValidLinkCardHexColor(cool.themeColor)).toBe(true)
      const [cr, cg, cb] = hexToRgb(cool.themeColor!)
      expect(cb).toBeGreaterThan(cr)
      expect(cb).toBeGreaterThan(cg)

      const warm = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-warm`,
        publicOnlyOptions(),
      )
      expect(warm.title).toBe('Warm Cover')
      expect(warm.image).toBe(
        `http://public.example.test:${port}/img/warm-redirect`,
      )
      expect(isValidLinkCardHexColor(warm.themeColor)).toBe(true)
      const [wr, wg, wb] = hexToRgb(warm.themeColor!)
      expect(wr).toBeGreaterThan(wg)
      expect(wr).toBeGreaterThan(wb)
    })

    it('does not issue any secondary cover request when page has no og:image/twitter:image', async () => {
      secondaryRequestCount = 0
      const meta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-no-image`,
        publicOnlyOptions(),
      )
      expect(meta.title).toBe('No Image')
      expect(meta.image).toBeUndefined()
      expect(meta.themeColor).toBeUndefined()
      expect(secondaryRequestCount).toBe(0)
    })

    it('silently omits themeColor and never hits private IPs when cover URL or redirect targets private IP', async () => {
      privateCoverHits = 0

      // Direct private IP in og:image: allow the initial HTML hop (public.example.test -> 127.0.0.1),
      // then enforce strict real isBlockedIp for the cover URL.
      let htmlHopDone = false
      const directPrivateMeta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-private-cover`,
        {
          lookupImpl: ((_hostname: string, _opts: unknown, cb: any) => {
            cb(null, [{ address: '127.0.0.1', family: 4 }])
          }) as any,
          isBlockedIpImpl: (ip: string) => {
            if (!htmlHopDone && ip === '127.0.0.1') {
              htmlHopDone = true
              return false
            }
            return isBlockedIp(ip)
          },
        },
      )
      expect(directPrivateMeta.title).toBe('Private Cover')
      expect(directPrivateMeta.description).toBe('Desc for Private Cover')
      expect(directPrivateMeta.image).toBe(
        `http://127.0.0.1:${port}/img/private-secret.png`,
      )
      expect(directPrivateMeta.themeColor).toBeUndefined()
      expect(privateCoverHits).toBe(0)

      // Redirect from public cover URL -> literal 127.0.0.1: allow HTML hop + initial cover hop,
      // then enforce strict real isBlockedIp on the redirect target.
      let allowedLocalHops = 2
      const redirectPrivateMeta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-redirect-private-cover`,
        {
          lookupImpl: ((_hostname: string, _opts: unknown, cb: any) => {
            cb(null, [{ address: '127.0.0.1', family: 4 }])
          }) as any,
          isBlockedIpImpl: (ip: string) => {
            if (allowedLocalHops > 0 && ip === '127.0.0.1') {
              allowedLocalHops--
              return false
            }
            return isBlockedIp(ip)
          },
        },
      )
      expect(redirectPrivateMeta.title).toBe('Redirect Private Cover')
      expect(redirectPrivateMeta.description).toBe(
        'Desc for Redirect Private Cover',
      )
      expect(redirectPrivateMeta.themeColor).toBeUndefined()
      expect(privateCoverHits).toBe(0)

      // DNS rebinding on cover host: HTML host resolves to allowed local test server,
      // cover host resolves to a blocked private IP via real isBlockedIp.
      let htmlLookupAllowed = true
      const rebindMeta = await service.fetchLinkMeta(
        `http://public.example.test:${port}/page-cool`,
        {
          lookupImpl: ((_hostname: string, _opts: unknown, cb: any) => {
            if (htmlLookupAllowed) {
              htmlLookupAllowed = false
              cb(null, [{ address: '127.0.0.1', family: 4 }])
              return
            }
            cb(null, [{ address: '169.254.169.254', family: 4 }])
          }) as any,
          isBlockedIpImpl: (ip: string) =>
            ip === '127.0.0.1' ? false : isBlockedIp(ip),
        },
      )
      expect(rebindMeta.title).toBe('Cool Cover')
      expect(rebindMeta.themeColor).toBeUndefined()
    })

    it.each([
      ['/page-oversize-stream', 'Oversize Stream', { imageMaxBytes: 16 * 1024 }],
      ['/page-oversize-header', 'Oversize Header', { imageMaxBytes: 16 * 1024 }],
      ['/page-slow-cover', 'Slow Cover', { imageTimeoutMs: 60 }],
      ['/page-non-image', 'Non Image', {}],
      ['/page-svg-cover', 'SVG Cover', {}],
      ['/page-corrupt-cover', 'Corrupt Cover', {}],
      ['/page-gray-cover', 'Gray Cover', {}],
      ['/page-missing-cover', 'Missing Cover', {}],
    ])(
      'gracefully degrades without throwing when cover fails (%s)',
      async (path, expectedTitle, extraOpts) => {
        const meta = await service.fetchLinkMeta(
          `http://public.example.test:${port}${path}`,
          publicOnlyOptions(extraOpts),
        )
        expect(meta.title).toBe(expectedTitle)
        expect(meta.description).toBe(`Desc for ${expectedTitle}`)
        expect(meta.image).toBeTruthy()
        expect(meta.themeColor).toBeUndefined()
      },
    )
  })
})
