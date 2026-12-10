import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const ts = require('typescript')
const clock = { now: 1_000_000 }
const load = (path) => {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, Date: { now: () => clock.now } })
  return module.exports
}
const handler = load('./functions/ps-update.ts').default

const store = new Map()
const ops = { get: new Map(), set: new Map(), del: new Map() }
const countOp = (bucket, key) => bucket.set(key, (bucket.get(key) ?? 0) + 1)
const resetOps = () => {
  ops.get.clear()
  ops.set.clear()
  ops.del.clear()
}
const opCount = (kind, key) => ops[kind].get(key) ?? 0

let events = []
const call = (method, body, { auth = false, secret = { key: 'secret-key' } } = {}) =>
  handler({
    req: { method, body },
    isAuthenticated: auth,
    secret,
    storage: {
      cache: {
        get: async (key) => {
          countOp(ops.get, key)
          const entry = store.get(key)
          if (!entry) return null
          if (clock.now >= entry.expiresAt) {
            store.delete(key)
            return null
          }
          return JSON.parse(entry.value)
        },
        set: async (key, value, ttl) => {
          countOp(ops.set, key)
          store.set(key, { value: JSON.stringify(value), ttl, expiresAt: clock.now + ttl * 1000 })
        },
        del: async (key) => {
          countOp(ops.del, key)
          store.delete(key)
        },
      },
    },
    broadcast: (type, data) => events.push({ type, data: JSON.parse(JSON.stringify(data)) }),
    throws: (status, message) => { throw Object.assign(new Error(message), { status }) },
  })
const plain = (value) => JSON.parse(JSON.stringify(value))
const take = () => {
  const list = events.map(({ type, data }) => [type, type === 'ps-update' ? data.processInfo : data])
  events = []
  return list
}
const get = async () => plain(await call('GET'))
const post = (process, media) => call('POST', { key: 'secret-key', process, media })
const postTyping = (typing) => call('POST', { key: 'secret-key', typing })
const later = (seconds) => { clock.now += seconds * 1000 }
const t0 = clock.now
const vscode = { name: 'Code', iconUrl: 'https://s3.example.com/icons/code.png', description: '正在编辑\nsecret-plan.md', iconBase64: 'AAAA' }
const song = (elapsedTime) => ({ title: ' 夜に駆ける ', artist: 'YOASOBI', processName: 'Music', duration: 261, elapsedTime })

assert.deepEqual(await get(), { processName: null, processInfo: null, mediaInfo: null, typingInfo: null }, '没有数据时 GET 返回空状态')
await assert.rejects(call('POST', { process: vscode }), { status: 401 }, '没带密钥要 401')
await assert.rejects(call('POST', { key: 'wrong', process: vscode }), { status: 401 }, '密钥不对要 401')
await assert.rejects(call('POST', { key: '', process: vscode }, { secret: {} }), { status: 401 }, '后台没设密钥时谁都不能写')
await assert.rejects(call('PUT', { key: 'secret-key' }), { status: 405 })
assert.deepEqual(take(), [], '被拒绝的请求不广播')

resetOps()
assert.equal((await post(vscode, song(30))).ok, 1, '第一次写入（缓存还是空的）不报错')
assert.equal(opCount('get', 'typing') + opCount('set', 'typing') + opCount('del', 'typing'), 0, '仅发 process/media 不读写也不删 typing')
const app = { name: 'Code', iconUrl: 'https://s3.example.com/icons/code.png' }
const media = { title: '夜に駆ける', artist: 'YOASOBI', player: 'Music', duration: 261, elapsed: 30, at: t0 }
assert.deepEqual(await get(), { processName: 'Code', processInfo: app, mediaInfo: media, typingInfo: null }, '只留 App 名、https 图标，歌名、歌手、播放器、时长、进度；窗口标题、iconBase64、开始用的时间都不存')
assert.equal(store.get('ps').ttl, 120, 'App 两分钟没续上就过期')
assert.deepEqual(take(), [['ps-update', app], ['media-update', media]], '第一次两样都广播，广播里同样没有窗口标题')

later(10)
await post(vscode, song(40))
assert.deepEqual(take(), [], '心跳（同一个 App、同一首歌按时往前走）不广播')
const beat = await get()
assert.deepEqual([beat.mediaInfo.elapsed, beat.mediaInfo.at], [40, t0 + 10_000], '进度和采样时间跟着心跳更新')

later(10)
await post(vscode, song(120))
assert.deepEqual(take().map(([type]) => type), ['media-update'], '进度比推算的多出 5 秒以上（拖动了进度）时广播校准')

later(10)
await post({ name: 'Safari', iconUrl: 'javascript:alert(1)' }, song(130))
assert.deepEqual(take(), [['ps-update', { name: 'Safari' }]], '换 App 只广播 App，非 https 图标丢掉')

// Companion 每次心跳原样重发切歌时采到的进度；同一首歌进度数字没变时沿用第一次收到时间
take()
later(10)
await post({ name: 'Safari' }, { title: '苦茶子', processName: 'NetEaseMusic', duration: 170.86, elapsedTime: 0.708 })
take()
const stale = clock.now
for (let i = 0; i < 3; i++) {
  later(10)
  await post({ name: 'Safari' }, { title: '苦茶子', processName: 'NetEaseMusic', duration: 170.86, elapsedTime: 0.708 })
}
assert.deepEqual(take(), [], '原样重发的进度不算拖动，不广播')
const { mediaPosition: positionAt } = load('../apps/web/lib/presence.ts')
assert.equal((await get()).mediaInfo.at, stale, '沿用第一次收到这个进度的时间')
assert.equal(Math.round(positionAt((await get()).mediaInfo, clock.now)), 31, '30 秒后显示 0:31，不再停在前几秒')
later(5)
await post({ name: 'Safari' }, { title: '苦茶子', processName: 'NetEaseMusic', duration: 170.86, elapsedTime: 120 })
assert.deepEqual(take().map(([type]) => type), ['media-update'], '进度数字变了（拖动了进度条）时重新校准并广播')
assert.deepEqual([(await get()).mediaInfo.elapsed, (await get()).mediaInfo.at], [120, clock.now])

await post({ name: 'Safari' }, { artist: 'YOASOBI', title: null })
assert.deepEqual(take(), [['media-update', null]], '没在放歌（没有标题）时广播 null')
assert.equal((await get()).mediaInfo, null, '并清掉缓存里的歌')

await post({ name: 'Safari' }, { title: '晴る', duration: -1, elapsedTime: Number.NaN })
assert.deepEqual((await get()).mediaInfo, { title: '晴る' }, '不合法的时长和进度丢掉')
await post({ name: 'Safari' }, { title: '晴る', duration: 200, elapsedTime: 300 })
assert.deepEqual((await get()).mediaInfo, { title: '晴る', duration: 200 }, '进度超过时长时丢掉进度')

await post('Ghostty', undefined)
assert.equal((await get()).processName, 'Ghostty', '旧版 ProcessReporterMac 把 process 发成字符串也认')
await post({ name: 'x'.repeat(200) }, undefined)
assert.equal((await get()).processName.length, 64, 'App 名最长 64 字')
take()

await post({ name: '  ' }, song(10))
assert.deepEqual(take().map(([type, data]) => [type, data && data.title]), [['ps-update', null], ['media-update', '夜に駆ける']], '被 Companion 隐藏的 App（没有名字）当作不在用')

await call('POST', { process: { name: 'Admin' } }, { auth: true })
assert.equal((await get()).processName, 'Admin', '已登录后台时不用密钥')
take()

// 旧 Companion 4 种形态之空体 { key }：清空 ps/media，不动 typing
await postTyping({ active: true, cps: 4.1 })
take()
resetOps()
await call('POST', { key: 'secret-key' })
assert.equal(opCount('get', 'typing') + opCount('set', 'typing') + opCount('del', 'typing'), 0, '空体 { key } 不碰 typing 键')
assert.deepEqual(take(), [['ps-update', null]], '空体 { key } 清空 ps/media 并仅对原非空通道广播')
assert.equal((await get()).typingInfo.cps, 4, '空体 { key } 保留既有 typing')

await call('DELETE', { key: 'secret-key' })
assert.deepEqual(await get(), { processName: null, processInfo: null, mediaInfo: null, typingInfo: null }, 'DELETE 清空全部三键')
assert.deepEqual(take(), [['typing-update', null]], 'DELETE 仅对原非空通道广播 null')

// typing 通道：独立 TTL=10、通道零越界、0.5 档取整、敏感字段剥离、非法形状不动
await post(vscode, song(30))
take()
const psExpiresBeforeTyping = store.get('ps').expiresAt
const mediaExpiresBeforeTyping = store.get('media').expiresAt

resetOps()
const typingAt = clock.now
const typingRes = await postTyping({
  active: true,
  cps: 5.3,
  keyChar: 'a',
  text: 'secret password',
  windowTitle: 'env.local',
  appName: 'VS Code',
})
assert.equal(typingRes.ok, 1)
assert.equal(opCount('get', 'ps') + opCount('set', 'ps') + opCount('del', 'ps'), 0, '仅发 typing 不读写删 ps')
assert.equal(opCount('get', 'media') + opCount('set', 'media') + opCount('del', 'media'), 0, '仅发 typing 不读写删 media')
assert.equal(store.get('typing').ttl, 10, 'typing 独立 TTL 为 10 秒')
assert.equal(store.get('ps').expiresAt, psExpiresBeforeTyping, 'typing 不续期 ps')
assert.equal(store.get('media').expiresAt, mediaExpiresBeforeTyping, 'typing 不续期 media')
assert.deepEqual(take(), [['typing-update', { active: true, cps: 5.5, at: typingAt }]], 'cps 取整到 0.5 档并剥离敏感字段')
assert.deepEqual(await get(), {
  processName: 'Code',
  processInfo: app,
  mediaInfo: { title: '夜に駆ける', artist: 'YOASOBI', player: 'Music', duration: 261, elapsed: 30, at: typingAt },
  typingInfo: { active: true, cps: 5.5, at: typingAt },
}, 'GET 聚合返回四字段且不含任何敏感字段')

// A4 边界：极慢打字 > 0 不被归零删除，超上限 20 钳制为 20
later(1)
await postTyping({ active: true, cps: 0.2 })
assert.deepEqual(take(), [['typing-update', { active: true, cps: 0.5, at: clock.now }]], '极慢打字 (0.2 cps) 归整到最低 0.5 档而非清空')
later(1)
await postTyping({ active: true, cps: 99.9 })
assert.deepEqual(take(), [['typing-update', { active: true, cps: 20, at: clock.now }]], '超限 cps 钳制到 20')

// A5：非法 typing 形状不动（零 set/del、零广播），显式 null / active: false / cps <= 0 才删键
const validBeforeInvalid = (await get()).typingInfo
for (const malformed of ['typing', 123, [], {}, { active: true }, { active: true, cps: 'fast' }, { active: true, cps: Number.NaN }, { cps: 5 }, { active: 'bogus', cps: 0 }]) {
  resetOps()
  await postTyping(malformed)
  assert.equal(opCount('set', 'typing') + opCount('del', 'typing'), 0, `非法 typing 形状不应读写删: ${JSON.stringify(malformed)}`)
  assert.equal(opCount('get', 'ps') + opCount('set', 'ps') + opCount('del', 'ps'), 0, '非法 typing 不碰 ps')
  assert.deepEqual(take(), [], '非法 typing 不广播')
  assert.deepEqual((await get()).typingInfo, validBeforeInvalid, '非法 typing 保持原值不变')
}

resetOps()
await postTyping({ active: false, cps: 8 })
assert.equal(opCount('del', 'typing'), 1)
assert.equal(opCount('get', 'ps') + opCount('set', 'ps') + opCount('del', 'ps'), 0)
assert.deepEqual(take(), [['typing-update', null]], 'active: false 显式删键并广播 null')
assert.equal((await get()).typingInfo, null)

await postTyping({ active: true, cps: 4 })
take()
await postTyping({ active: true, cps: 0 })
assert.deepEqual(take(), [['typing-update', null]], 'cps <= 0 显式删键并广播 null')
assert.equal((await get()).typingInfo, null)

await postTyping({ active: true, cps: 4 })
take()
await postTyping(null)
assert.deepEqual(take(), [['typing-update', null]], 'typing: null 显式删键并广播 null')
assert.equal((await get()).typingInfo, null)
await postTyping(null)
assert.deepEqual(take(), [], '本来就没有 typing 时再次清空不重复广播')

// A1：2 秒一报匀速打字连续 60 秒，广播间隔始终 <= 4s（且每 2s 续期 TTL 不断）
const steadyStart = clock.now
const steadyBroadcastTimes = []
for (let sec = 0; sec <= 60; sec += 2) {
  if (sec > 0) later(2)
  await postTyping({ active: true, cps: 4.0 })
  const emitted = take()
  assert.ok(store.has('typing') && store.get('typing').ttl === 10, `t=${sec}s 保持 10s TTL`)
  if (emitted.length > 0) {
    assert.deepEqual(emitted, [['typing-update', { active: true, cps: 4, at: clock.now }]])
    steadyBroadcastTimes.push(clock.now - steadyStart)
  }
}
assert.equal(steadyBroadcastTimes[0], 0, '首报立即广播')
assert.equal(steadyBroadcastTimes.at(-1), 60_000, '60 秒匀速打字持续续播')
for (let i = 1; i < steadyBroadcastTimes.length; i++) {
  const gap = steadyBroadcastTimes[i] - steadyBroadcastTimes[i - 1]
  assert.ok(gap <= 4000, `匀速打字广播间隔 ${gap}ms 超过 4000ms`)
}
assert.equal(steadyBroadcastTimes.length, 16, '60 秒内每 4 秒稳定广播 1 次（共 16 次）')

// A1：每次 +0.4 缓慢爬升（每秒一次，避开 4 秒时间窗），累计跨过 0.5 档即刻广播
await postTyping(null)
take()
later(1)
await postTyping({ active: true, cps: 3.8 })
assert.deepEqual(take().map(([, d]) => d.cps), [4], '起点 3.8 归整 4.0 并广播')
later(1)
await postTyping({ active: true, cps: 4.2 })
assert.deepEqual(take(), [], '+0.4 后 4.2 仍落 4.0 档，不广播且不覆盖基准')
later(1)
await postTyping({ active: true, cps: 4.6 })
assert.deepEqual(take().map(([, d]) => d.cps), [4.5], '再 +0.4 后累计跨越 0.5 档（4.5），立即广播')
later(1)
await postTyping({ active: true, cps: 5.0 })
assert.deepEqual(take().map(([, d]) => d.cps), [5], '再 +0.4 落 5.0 档，立即广播')

// A3 真时钟过期隔离：持续发 process/media 12 秒不续期 typing，typing 10 秒后自然过期；反之亦然
await post(vscode, song(10))
await postTyping({ active: true, cps: 6 })
take()
later(6)
resetOps()
await post(vscode, song(16))
assert.equal(opCount('get', 'typing') + opCount('set', 'typing') + opCount('del', 'typing'), 0, 'Companion 心跳零触碰 typing')
later(5)
const afterTypingExpired = await get()
assert.equal(afterTypingExpired.processName, 'Code', 'ps 仍在 120s TTL 内')
assert.equal(afterTypingExpired.typingInfo, null, 'typing 经过 11s 未续期自然过期')

// 反向过期隔离：持续发 typing 125 秒不续期 ps/media，ps/media 120 秒后自然过期
await post(vscode, song(10))
take()
for (let i = 0; i < 25; i++) {
  later(5)
  resetOps()
  await postTyping({ active: true, cps: 5 })
  assert.equal(opCount('get', 'ps') + opCount('set', 'ps') + opCount('del', 'ps'), 0)
  assert.equal(opCount('get', 'media') + opCount('set', 'media') + opCount('del', 'media'), 0)
  take()
}
const afterPresenceExpired = await get()
assert.equal(afterPresenceExpired.processInfo, null, 'ps 经过 125s 未续期自然过期')
assert.equal(afterPresenceExpired.mediaInfo, null, 'media 经过 125s 未续期自然过期')
assert.equal(afterPresenceExpired.typingInfo.cps, 5, 'typing 仍在线')

// 同一次 POST 同时携带 process/media 与 typing：两通道各自独立生效
const bothAt = clock.now
const bothRes = await call('POST', { key: 'secret-key', process: vscode, media: song(20), typing: { active: true, cps: 7.4 } })
assert.equal(bothRes.ok, 1)
assert.equal(bothRes.processName, 'Code')
assert.equal(bothRes.typingInfo.cps, 7.5)
assert.deepEqual(take().map(([type]) => type).sort(), ['media-update', 'ps-update', 'typing-update'])
assert.equal((await get()).typingInfo.at, bothAt)

// DELETE 同时清空三通道并全部广播 null
await call('DELETE', { key: 'secret-key' })
assert.deepEqual(take().map(([type, data]) => [type, data]).sort(([a], [b]) => a.localeCompare(b)), [
  ['media-update', null],
  ['ps-update', null],
  ['typing-update', null],
])
assert.deepEqual(await get(), { processName: null, processInfo: null, mediaInfo: null, typingInfo: null })

// 前台（apps/web/lib/presence.ts）
const { presenceFromSnapshot, applyPresenceEvent, emptyPresence, mediaPosition, formatClock } = load('../apps/web/lib/presence.ts')
const parsed = plain(presenceFromSnapshot({ processInfo: app, mediaInfo: media }))
assert.deepEqual(parsed, { app: { name: 'Code', icon: 'https://s3.example.com/icons/code.png' }, media, typing: null }, '前台读 GET 响应（缺 typingInfo 时为 null）')
assert.deepEqual(
  plain(presenceFromSnapshot({ processInfo: app, mediaInfo: media, typingInfo: { active: true, cps: 6.5, at: t0, keyChar: 'x' } })),
  { app: { name: 'Code', icon: 'https://s3.example.com/icons/code.png' }, media, typing: { active: true, cps: 6.5, at: t0 } },
  '前台读 GET 响应解析 typingInfo 并剥离多余字段',
)
assert.deepEqual(plain(presenceFromSnapshot({ ok: 0, code: 11017, message: '函数不存在' })), { app: null, media: null, typing: null }, '云函数没装时是空状态')
assert.deepEqual(plain(presenceFromSnapshot(null)), { app: null, media: null, typing: null })
assert.equal(applyPresenceEvent(emptyPresence, { type: 'POST_CREATE', data: {} }), null, '别的消息不处理')
assert.deepEqual(
  plain(applyPresenceEvent(parsed, { type: 'fn#typing-update', data: { active: true, cps: 25, at: t0, text: 'secret' } })).typing,
  { active: true, cps: 20, at: t0 },
  '前台处理 fn#typing-update，钳制 cps 且剥离多余字段',
)
assert.equal(plain(applyPresenceEvent(parsed, { type: 'fn#typing-update', data: null })).typing, null, 'typing 清空')
assert.equal(plain(applyPresenceEvent(parsed, { type: 'fn#typing-update', data: { active: false, cps: 5 } })).typing, null, 'active: false 视为清空')
assert.deepEqual(plain(applyPresenceEvent(parsed, { type: 'fn#ps-update', data: { processInfo: { name: 'Safari', iconUrl: 'http://x/a.png', since: 5 } } })).app, { name: 'Safari' }, '换 App 只改 App，非 https 图标和多余字段丢掉')
assert.equal(plain(applyPresenceEvent(parsed, { type: 'fn#ps-update', data: { processInfo: null } })).app, null, 'App 清空')
assert.equal(plain(applyPresenceEvent(parsed, { type: 'fn#media-update', data: null })).media, null, '歌清空')
assert.deepEqual(plain(applyPresenceEvent(emptyPresence, { type: 'fn#media-update', data: { title: '晴る', duration: 'x' } })).media, { title: '晴る' }, '没有歌手、时长不是数字也行')
assert.equal(mediaPosition(media, t0 + 15_000), 45, '进度 = 采样时的进度 + 之后过去的秒数')
assert.equal(mediaPosition(media, t0 + 999_000), 261, '不超过时长')
assert.equal(mediaPosition({ title: 'x' }, t0), undefined, '没有进度时不推算')
assert.deepEqual([formatClock(7), formatClock(225.9), formatClock(3723)], ['0:07', '3:45', '1:02:03'])

const { appIcons, appIconSrc } = load('../apps/web/lib/app-icons.ts')
const iconSets = Object.fromEntries(['logos', 'simple-icons', 'mingcute', 'skill-icons'].map((set) => [set, require(`@iconify-json/${set}/icons.json`)]))
const seen = new Set()
for (const [key, { icon, names }] of Object.entries(appIcons)) {
  const [prefix, name] = icon.split(':')
  assert.ok(iconSets[prefix]?.icons[name] || iconSets[prefix]?.aliases?.[name], `${key} 的图标 ${icon} 应当在已装的图标集里`)
  for (const n of names) {
    assert.ok(!seen.has(n.toLowerCase()), `App 名 ${n} 重复`)
    seen.add(n.toLowerCase())
  }
}
assert.equal(appIconSrc(' google chrome '), '/api/app-icon/chrome?v=1', '查名字不分大小写、去掉首尾空格')
assert.equal(appIconSrc('微信'), '/api/app-icon/wechat?v=1', '中文名也认')
assert.equal(appIconSrc('UU远程'), undefined, '认不得的 App 没有矢量图标')
assert.equal(appIconSrc('NetEaseMusic'), '/api/app-icon/netease?v=1', 'Companion 报的播放器进程名也认')

console.log('PASS 站长“正在用 / 在听 / 打字”：分通道隔离、10s/120s 独立 TTL、0.5 档清洗与隐私剥离、4s 匀速续播与缓升节流、非法形状不动、DELETE 全清与前台兼容')
