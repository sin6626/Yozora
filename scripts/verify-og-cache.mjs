// 检查 apps/web/lib/og-cache.ts：分享图规范化缓存键、有界 LRU（条数+字节）、TTL 过期、singleflight 并发去重与异常不污染缓存。
// 用法：node scripts/verify-og-cache.mjs（已并入 pnpm verify）
import assert from 'node:assert/strict'
import { runTs } from './lib/i18n-source.mjs'

const { ogCacheKey, ogRenderKey, createOgCache } = runTs('apps/web/lib/og-cache.ts', {})

// 1. 规范化缓存键：只消费白名单参数，忽略垃圾参数与顺序差异；非法参数返回 null
assert.equal(
  ogCacheKey(new URLSearchParams('v=2&utm_source=x&fbclid=123'), 'zh'),
  ogCacheKey(new URLSearchParams('foo=bar'), 'zh'),
  '首页分享图应忽略无关 query 参数',
)
assert.notEqual(
  ogCacheKey(new URLSearchParams('v=2'), 'zh'),
  ogCacheKey(new URLSearchParams('v=2'), 'en'),
  '不同语言不能共享同一个缓存键',
)
assert.equal(
  ogCacheKey(new URLSearchParams('v=2&type=note&nid=13&utm_medium=social'), 'zh'),
  ogCacheKey(new URLSearchParams('nid=13&type=note'), 'zh'),
  '手记分享图应忽略参数顺序与垃圾参数',
)
assert.equal(
  ogCacheKey(new URLSearchParams('type=post&slug=hello&category=tech&v=99'), 'zh'),
  ogCacheKey(new URLSearchParams('category=tech&type=post&slug=hello'), 'zh'),
  '文章分享图应按规范化参数生成相同键',
)
assert.equal(
  ogCacheKey(new URLSearchParams('type=page&slug=about&ref=x'), 'ja'),
  ogCacheKey(new URLSearchParams('slug=about&type=page'), 'ja'),
  '页面分享图应忽略无关参数',
)
for (const bad of ['type=note&nid=abc', 'type=note&nid=0', 'type=post&category=tech', 'type=page', 'type=unknown']) {
  assert.equal(ogCacheKey(new URLSearchParams(bad), 'zh'), null, `非法参数 ${bad} 不应生成缓存键`)
}

// 2. LRU 条数淘汰：命中旧条目刷新活跃度，超过 maxEntries 淘汰最久未用
{
  let clock = 1000
  const cache = createOgCache({ maxEntries: 2, maxBytes: 1024, ttlMs: 60_000, now: () => clock })
  let calls = 0
  const load = (byte) => async () => {
    calls++
    return new Uint8Array([byte, byte])
  }

  await cache.getOrLoad('a', load(1))
  await cache.getOrLoad('b', load(2))
  assert.equal(calls, 2)

  // 再次访问 a，使 b 成为最久未用
  const hitA = await cache.getOrLoad('a', load(9))
  assert.deepEqual([...hitA], [1, 1], '命中缓存应返回已有字节')
  assert.equal(calls, 2)

  // 写入 c，应淘汰 b、保留 a 和 c
  await cache.getOrLoad('c', load(3))
  assert.equal(cache.stats().size, 2)
  assert.equal(cache.stats().bytes, 4)

  await cache.getOrLoad('a', load(9))
  assert.equal(calls, 3, 'a 仍在缓存中，不应重算')
  await cache.getOrLoad('b', load(2))
  assert.equal(calls, 4, 'b 已被淘汰，应重新加载')
}

// 3. 字节上限淘汰 & 超大单条不污染缓存
{
  const cache = createOgCache({ maxEntries: 10, maxBytes: 10, ttlMs: 60_000 })
  await cache.getOrLoad('k1', async () => new Uint8Array(6))
  await cache.getOrLoad('k2', async () => new Uint8Array(6))
  assert.equal(cache.stats().size, 1, '超过 maxBytes 应淘汰旧条目')
  assert.equal(cache.stats().bytes, 6)

  let oversizedLoads = 0
  const big = await cache.getOrLoad('huge', async () => {
    oversizedLoads++
    return new Uint8Array(20)
  })
  assert.equal(big.byteLength, 20, '超过 maxBytes 的单张图仍应正常返回')
  assert.equal(cache.stats().size, 1, '超限单条不应写入缓存也不应清空既有条目')
  assert.equal(cache.stats().bytes, 6)
  assert.equal(oversizedLoads, 1)
}

// 4. TTL 过期失效
{
  let clock = 10_000
  const cache = createOgCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 5000, now: () => clock })
  let version = 0
  const loader = async () => new Uint8Array([++version])

  assert.deepEqual([...(await cache.getOrLoad('n1', loader))], [1])
  clock += 4999
  assert.deepEqual([...(await cache.getOrLoad('n1', loader))], [1], '未过期前应命中缓存')
  clock += 2
  assert.deepEqual([...(await cache.getOrLoad('n1', loader))], [2], '超过 TTL 后应重新加载')
  assert.equal(cache.stats().bytes, 1, '覆盖过期条目后总字节数不应泄漏')
}

// 5. Singleflight 并发去重：同一 key 并发多次只跑 1 次 loader
{
  const cache = createOgCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 60_000 })
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const loader = async () => {
    calls++
    await gate
    return new Uint8Array([7, 8, 9])
  }

  const pending = Promise.all([
    cache.getOrLoad('same', loader),
    cache.getOrLoad('same', loader),
    cache.getOrLoad('same', loader),
    cache.getOrLoad('same', loader),
    cache.getOrLoad('same', loader),
  ])
  assert.equal(cache.stats().inflight, 1, '并发请求应合并为 1 条 in-flight')
  release()
  const results = await pending
  assert.equal(calls, 1, 'singleflight 期间底层渲染器只能被调用 1 次')
  assert.equal(cache.stats().inflight, 0, '完成后必须清理 in-flight')
  for (const r of results) assert.deepEqual([...r], [7, 8, 9])
}

// 6. 异常与 null（404）不写入缓存
{
  const cache = createOgCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 60_000 })
  let nullCalls = 0
  assert.equal(await cache.getOrLoad('missing', async () => { nullCalls++; return null }), null)
  assert.equal(await cache.getOrLoad('missing', async () => { nullCalls++; return null }), null)
  assert.equal(nullCalls, 2, 'null（404）不应被缓存')
  assert.equal(cache.stats().size, 0)

  let errCalls = 0
  await assert.rejects(
    cache.getOrLoad('boom', async () => { errCalls++; throw new Error('satori boom') }),
    /satori boom/,
  )
  assert.equal(cache.stats().inflight, 0, '异常后也必须清理 in-flight')
  assert.equal(cache.stats().size, 0, '异常不应写入缓存')
  const recovered = await cache.getOrLoad('boom', async () => { errCalls++; return new Uint8Array([42]) })
  assert.equal(errCalls, 2, '异常后再次请求应重新执行 loader')
  assert.deepEqual([...recovered], [42])
}

// 7. 同步抛错不能导致 inflight 永久卡死，后续重试必须再次调用 loader 并恢复
{
  const cache = createOgCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 60_000 })
  let syncCalls = 0
  await assert.rejects(
    cache.getOrLoad('sync-boom', () => {
      syncCalls++
      throw new Error('sync boom')
    }),
    /sync boom/,
  )
  assert.equal(syncCalls, 1)
  assert.equal(cache.stats().inflight, 0, '同步抛错后绝不能残留 inflight 条目')
  assert.equal(cache.stats().size, 0, '同步抛错不应写入缓存')

  const recovered = await cache.getOrLoad('sync-boom', async () => {
    syncCalls++
    return new Uint8Array([99])
  })
  assert.equal(syncCalls, 2, '同步抛错后再次请求必须重新执行 loader')
  assert.deepEqual([...recovered], [99])
}

// 8. 多不同 key 并发冷渲染受 maxConcurrentLoads 上限约束（含异常不阻塞队列）
{
  const cache = createOgCache({ maxEntries: 10, maxBytes: 1024, ttlMs: 60_000, maxConcurrentLoads: 2 })
  let active = 0
  let peak = 0
  const makeTask = (id, fail = false) =>
    cache.getOrLoad(`k-${id}`, async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      active--
      if (fail) throw new Error(`fail-${id}`)
      return new Uint8Array([id])
    })

  const settled = await Promise.allSettled([
    makeTask(1),
    makeTask(2),
    makeTask(3, true),
    makeTask(4),
    makeTask(5),
    makeTask(6),
  ])
  assert.equal(peak, 2, `最大并发冷渲染数必须严格受限于 maxConcurrentLoads=2，实际峰值 ${peak}`)
  assert.equal(settled.filter((item) => item.status === 'fulfilled').length, 5)
  assert.equal(settled.filter((item) => item.status === 'rejected').length, 1)
  assert.equal(cache.stats().inflight, 0)
  assert.equal(cache.stats().activeLoads, 0)
  assert.equal(cache.stats().queuedLoads, 0)
}

// 9. 公开卡片渲染指纹 ogRenderKey：内容变化必须产生不同键
{
  const baseCover = { kind: 'note', title: '本篇写人', caption: '手记 · 平静 · 晴', date: '2026-12-14', seed: 'note-13' }
  const k1 = ogRenderKey({ cover: baseCover, byline: 'Sin’s Yozora', avatarUrl: 'https://img.test/a.png' })
  const k2 = ogRenderKey({ cover: { ...baseCover }, byline: 'Sin’s Yozora', avatarUrl: 'https://img.test/a.png' })
  const kTitle = ogRenderKey({ cover: { ...baseCover, title: '改了标题' }, byline: 'Sin’s Yozora', avatarUrl: 'https://img.test/a.png' })
  const kAvatar = ogRenderKey({ cover: baseCover, byline: 'Sin’s Yozora', avatarUrl: 'https://img.test/b.png' })
  assert.equal(k1, k2, '相同公开卡片内容应生成相同指纹')
  assert.notEqual(k1, kTitle, '标题变更必须切换渲染指纹')
  assert.notEqual(k1, kAvatar, '头像变更必须切换渲染指纹')
}

// 10. 槽位直接移交（direct handoff）：2 运行 + 1 排队，T1 释放后立刻发起 T4，并发绝不越界且严格 FIFO
{
  const cache = createOgCache({ maxEntries: 10, maxBytes: 1024, ttlMs: 60_000, maxConcurrentLoads: 2 })
  let running = 0
  let peak = 0
  const started = []
  const gates = {}
  const gatedLoader = (name) => () =>
    new Promise((resolve) => {
      started.push(name)
      running++
      peak = Math.max(peak, running)
      gates[name] = () => {
        running--
        resolve(new Uint8Array([started.length]))
      }
    })

  const p1 = cache.getOrLoad('t1', gatedLoader('t1'))
  const p2 = cache.getOrLoad('t2', gatedLoader('t2'))
  const p3 = cache.getOrLoad('t3', gatedLoader('t3'))
  // 等微任务把 t1、t2 启动，t3 进入等待队列
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(started, ['t1', 't2'])
  assert.equal(cache.stats().queuedLoads, 1)

  // 释放 t1 后等待 1 拍微任务，精准命中 t1 释放槽位但 t3 尚未恢复执行的窗口再发起 t4（复现抢槽竞态）
  gates.t1()
  await Promise.resolve()
  const p4 = cache.getOrLoad('t4', gatedLoader('t4'))
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.ok(peak <= 2, `直接移交后并发峰值必须 <= 2，实际峰值 ${peak}（启动顺序: ${started.join(',')}）`)
  assert.deepEqual(started, ['t1', 't2', 't3'], `排队中的 t3 必须严格先于新进入的 t4 启动，实际: ${started.join(',')}`)

  gates.t2()
  gates.t3()
  await new Promise((resolve) => setTimeout(resolve, 10))
  gates.t4()
  await Promise.all([p1, p2, p3, p4])

  assert.equal(peak, 2)
  assert.deepEqual(started, ['t1', 't2', 't3', 't4'])
  assert.equal(cache.stats().activeLoads, 0)
  assert.equal(cache.stats().queuedLoads, 0)
}

console.log('PASS og-cache: canonical keys, render fingerprint, LRU entry/byte caps, TTL expiry, singleflight, sync-throw recovery, direct-handoff concurrency cap')
