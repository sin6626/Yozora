import { of } from 'rxjs'
import { vi } from 'vitest'
import { AnalyzeInterceptor } from '~/common/interceptors/analyze.interceptor'
import { parseRequestUA } from '~/common/interceptors/analyze-ua.util'
import { scheduleManager } from '~/utils/schedule.util'

describe('AnalyzeInterceptor missing user-agent isolation', () => {
  it('does not leak the previous visitor UA when the next request omits user-agent completely', async () => {
    const inserted: any[] = []
    const analyzeModel = {
      insertMany: vi.fn(async (rows: any[]) => {
        inserted.push(...rows)
      }),
    } as any
    const optionModel = {
      updateOne: vi.fn(async () => ({})),
    } as any
    const redisService = {
      getClient: () => ({ sadd: vi.fn(async () => 0) }),
    } as any
    const reflector = { get: vi.fn(() => false) } as any

    const scheduled: Array<Promise<void>> = []
    const scheduleSpy = vi
      .spyOn(scheduleManager, 'schedule')
      .mockImplementation((cb: () => any) => {
        scheduled.push(Promise.resolve(cb()))
      })

    const interceptor = new AnalyzeInterceptor(
      analyzeModel,
      optionModel,
      redisService,
      reflector,
    )

    const makeCtx = (headers: Record<string, string>, ip: string) =>
      ({
        getHandler: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'GET',
            url: '/api/v2/pageview?path=%2Fposts%2Fisolation',
            headers: { 'x-forwarded-for': ip, ...headers },
            socket: { remoteAddress: ip },
            raw: { socket: { remoteAddress: ip } },
          }),
        }),
      }) as any

    try {
      await interceptor.intercept(
        makeCtx(
          {
            'user-agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
          },
          '203.0.113.60',
        ),
        { handle: () => of(null) },
      )
      await interceptor.intercept(makeCtx({}, '203.0.113.61'), {
        handle: () => of(null),
      })

      await Promise.all(scheduled)
      await new Promise((resolve) => setTimeout(resolve, 1200))

      const second = inserted.find((row) => row.ip === '203.0.113.61')
      expect(second).toBeDefined()
      expect(second.ua.ua).toBe('')
      expect(second.ua.browser?.name).toBeUndefined()
      expect(second.ua.os?.name).toBeUndefined()
    } finally {
      scheduleSpy.mockRestore()
    }
  })
})

describe('parseRequestUA', () => {
  const winFrozenUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36'
  const macFrozenUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36'
  const androidFrozenUa =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36'
  const safariUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15'
  const firefoxUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0'

  it('returns an empty result when user-agent is missing without retaining prior state', async () => {
    const first = await parseRequestUA({ 'user-agent': macFrozenUa })
    expect(first.browser.name).toBe('Chrome')

    const second = await parseRequestUA({})
    expect(second.ua).toBe('')
    expect(second.browser.name).toBeUndefined()
    expect(second.os.name).toBeUndefined()

    const third = await parseRequestUA({ 'user-agent': '' })
    expect(third.ua).toBe('')
    expect(third.browser.name).toBeUndefined()
    expect(third.os.name).toBeUndefined()
  })

  it('resolves Windows 11 and Windows 10 from Client Hints', async () => {
    const win11 = await parseRequestUA(
      { 'user-agent': winFrozenUa },
      new URLSearchParams({
        chPlatform: 'Windows',
        chPlatformVersion: '15.0.0',
        chFullVersionList: 'Chromium;v=135.0.7049.84,Google Chrome;v=135.0.7049.84',
      }),
    )
    expect(win11.os).toMatchObject({ name: 'Windows', version: '11' })
    expect(win11.browser).toMatchObject({
      name: 'Chrome',
      version: '135.0.7049.84',
      major: '135',
    })

    const win10 = await parseRequestUA(
      { 'user-agent': winFrozenUa },
      new URLSearchParams({
        chPlatform: 'Windows',
        chPlatformVersion: '10.0.0',
      }),
    )
    expect(win10.os).toMatchObject({ name: 'Windows', version: '10' })
  })

  it('resolves real macOS version and Android version + device model from Client Hints', async () => {
    const mac = await parseRequestUA(
      { 'user-agent': macFrozenUa },
      new URLSearchParams({
        chPlatform: 'macOS',
        chPlatformVersion: '15.4.0',
      }),
    )
    expect(mac.os).toMatchObject({ name: 'macOS', version: '15.4.0' })

    const android = await parseRequestUA(
      { 'user-agent': androidFrozenUa, 'sec-ch-ua-mobile': '?1' },
      new URLSearchParams({
        chPlatform: 'Android',
        chPlatformVersion: '15.0.0',
        chModel: 'Pixel 9',
        chFullVersionList: 'Google Chrome;v=135.0.7049.84',
      }),
    )
    expect(android.os).toMatchObject({ name: 'Android', version: '15.0.0' })
    expect(android.device).toMatchObject({
      type: 'mobile',
      model: 'Pixel 9',
      vendor: 'Google',
    })
    expect(android.browser).toMatchObject({
      name: 'Chrome',
      version: '135.0.7049.84',
    })
  })

  it('prefers native sec-ch-ua-* headers over query fallback and merges partial hints safely', async () => {
    const preferHeader = await parseRequestUA(
      {
        'user-agent': winFrozenUa,
        'sec-ch-ua-platform': '"Windows"',
        'sec-ch-ua-platform-version': '"10.0.0"',
      },
      new URLSearchParams({
        chPlatform: 'Windows',
        chPlatformVersion: '15.0.0',
      }),
    )
    expect(preferHeader.os).toMatchObject({ name: 'Windows', version: '10' })

    // Low-entropy platform header + high-entropy query version merge together
    const merged = await parseRequestUA(
      {
        'user-agent': macFrozenUa,
        'sec-ch-ua-platform': '"macOS"',
      },
      new URLSearchParams({
        chPlatformVersion: '15.4.0',
      }),
    )
    expect(merged.os).toMatchObject({ name: 'macOS', version: '15.4.0' })

    // Low-entropy platform header alone must not wipe out UA os.version
    const lowEntropyMac = await parseRequestUA({
      'user-agent': macFrozenUa,
      'sec-ch-ua-platform': '"macOS"',
    })
    expect(lowEntropyMac.os).toMatchObject({ name: 'macOS', version: '10.15.7' })

    const lowEntropyWin7 = await parseRequestUA({
      'user-agent':
        'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36',
      'sec-ch-ua-platform': '"Windows"',
    })
    expect(lowEntropyWin7.os).toMatchObject({ name: 'Windows', version: '7' })
  })

  it('rejects all-zero placeholder platformVersion (0.0.0 / 0.0 / 0) and falls back to UA OS', async () => {
    const win7Ua =
      'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36'
    const linuxUa =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36'

    for (const zeroVer of ['0.0.0', '0.0', '0']) {
      const win7Header = await parseRequestUA({
        'user-agent': win7Ua,
        'sec-ch-ua-platform': '"Windows"',
        'sec-ch-ua-platform-version': `"${zeroVer}"`,
      })
      expect(win7Header.os).toMatchObject({ name: 'Windows', version: '7' })

      const win7Query = await parseRequestUA(
        { 'user-agent': win7Ua },
        new URLSearchParams({ chPlatform: 'Windows', chPlatformVersion: zeroVer }),
      )
      expect(win7Query.os).toMatchObject({ name: 'Windows', version: '7' })

      const macZero = await parseRequestUA(
        { 'user-agent': macFrozenUa },
        new URLSearchParams({ chPlatform: 'macOS', chPlatformVersion: zeroVer }),
      )
      expect(macZero.os).toMatchObject({ name: 'macOS', version: '10.15.7' })

      const linuxZero = await parseRequestUA({
        'user-agent': linuxUa,
        'sec-ch-ua-platform': '"Linux"',
        'sec-ch-ua-platform-version': `"${zeroVer}"`,
      })
      expect(linuxZero.os.name).toBe('Linux')
      expect(linuxZero.os.version).toBeUndefined()
    }
  })

  it('does not downgrade full UA browser version via low-entropy sec-ch-ua when fullVersionList is absent', async () => {
    const operaUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 OPR/120.0.5543.161'
    const samsungUa =
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36'

    const operaLowOnly = await parseRequestUA({
      'user-agent': operaUa,
      'sec-ch-ua': '"Opera";v="120", "Chromium";v="135"',
    })
    expect(operaLowOnly.browser).toMatchObject({
      name: 'Opera',
      version: '120.0.5543.161',
      major: '120',
    })

    const samsungLowOnly = await parseRequestUA({
      'user-agent': samsungUa,
      'sec-ch-ua': '"Samsung Internet";v="27", "Chromium";v="125"',
    })
    expect(samsungLowOnly.browser).toMatchObject({
      name: 'Samsung Internet',
      version: '27.0',
      major: '27',
    })

    // With high-entropy fullVersionList, browser still upgrades to exact full version
    const chromeFull = await parseRequestUA({
      'user-agent': winFrozenUa,
      'sec-ch-ua': '"Google Chrome";v="135", "Chromium";v="135"',
      'sec-ch-ua-full-version-list': '"Chromium";v="135.0.7049.84", "Google Chrome";v="135.0.7049.84"',
    })
    expect(chromeFull.browser).toMatchObject({
      name: 'Chrome',
      version: '135.0.7049.84',
      major: '135',
    })
  })

  it('preserves traditional UA parsing for Safari and Firefox without Client Hints', async () => {
    const safari = await parseRequestUA({ 'user-agent': safariUa })
    expect(safari.browser).toMatchObject({ name: 'Safari', version: '18.4', major: '18' })
    expect(safari.os).toMatchObject({ name: 'macOS', version: '10.15.7' })

    const firefox = await parseRequestUA({ 'user-agent': firefoxUa })
    expect(firefox.browser).toMatchObject({ name: 'Firefox', version: '136.0', major: '136' })
    expect(firefox.os).toMatchObject({ name: 'macOS', version: '10.15' })
  })

  it('sanitizes and silently ignores invalid, control-char, or oversized Client Hints', async () => {
    const edgeUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0'

    const invalid = await parseRequestUA(
      { 'user-agent': edgeUa },
      new URLSearchParams({
        chPlatform: 'Windows"\r\nSec-CH-UA: evil',
        chPlatformVersion: '15.0.0.1.2.3.4.5',
        chModel: 'Pixel\n9;bad',
        chFullVersionList: '"Bad";v="1.0";evil,Not:A-Brand;v=99.0.0.0',
      }),
    )
    expect(invalid.os).toMatchObject({ name: 'Windows', version: '10' })
    expect(invalid.browser).toMatchObject({ name: 'Edge', version: '135.0.0.0' })
    expect(invalid.device.model).toBeUndefined()

    const oversized = await parseRequestUA(
      { 'user-agent': winFrozenUa },
      new URLSearchParams({
        chPlatform: 'W'.repeat(40),
        chPlatformVersion: '1'.repeat(40),
        chModel: 'M'.repeat(80),
        chFullVersionList: `Google Chrome;v=${'1'.repeat(260)}`,
      }),
    )
    expect(oversized.os).toMatchObject({ name: 'Windows', version: '10' })
    expect(oversized.browser).toMatchObject({ name: 'Chrome', version: '135.0.0.0' })
    expect(oversized.device.model).toBeUndefined()

    // Valid Edge fullVersionList with a GREASE brand mixed in keeps only real brands
    const edgeValid = await parseRequestUA(
      { 'user-agent': edgeUa },
      new URLSearchParams({
        chPlatform: 'Windows',
        chPlatformVersion: '19.0.0',
        chFullVersionList: 'Not:A-Brand;v=24.0.0.0,Chromium;v=135.0.7049.84,Microsoft Edge;v=135.0.3179.73',
      }),
    )
    expect(edgeValid.os).toMatchObject({ name: 'Windows', version: '11' })
    expect(edgeValid.browser).toMatchObject({
      name: 'Edge',
      version: '135.0.3179.73',
      major: '135',
    })
  })
})
