// 分享图（app/api/og/route.tsx）的内存缓存、并发限流与并发去重。
// 线上容器内存上限 400MiB：
// - 按条数 + 总字节双上限（默认 24 条 / 8MiB / 1 小时）淘汰最久未用条目；
// - 同一渲染指纹并发请求经 inflight singleflight 合并为 1 次 Satori 渲染；
// - 不同渲染指纹的冷渲染经全局并发信号量（默认 maxConcurrentLoads=2）排队，防止并发打爆内存。
import { createHash } from "node:crypto";

export interface OgCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  ttlMs?: number;
  maxConcurrentLoads?: number;
  now?: () => number;
}

export interface OgRenderInput {
  cover: { kind: string; title: string; caption: string; date?: string; seed: string };
  byline: string;
  avatarUrl: string | null;
}

const DEFAULT_MAX_ENTRIES = 24;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TTL_MS = 3600 * 1000;
const DEFAULT_MAX_CONCURRENT_LOADS = 2;

export function ogCacheKey(query: URLSearchParams, lang: string): string | null {
  const type = query.get("type");
  if (!type) return JSON.stringify([lang, "home"]);
  if (type === "post") {
    const category = query.get("category");
    const slug = query.get("slug");
    return category && slug ? JSON.stringify([lang, "post", category, slug]) : null;
  }
  if (type === "note") {
    const nid = query.get("nid") ?? "";
    return /^[1-9]\d*$/.test(nid) && Number.isSafeInteger(Number(nid))
      ? JSON.stringify([lang, "note", nid])
      : null;
  }
  if (type === "page") {
    const slug = query.get("slug");
    return slug ? JSON.stringify([lang, "page", slug]) : null;
  }
  if (type === "yuujinchou") {
    const slug = query.get("slug");
    if (!slug) return JSON.stringify([lang, "yuujinchou"]);
    return /^[a-z0-9][a-z0-9-]{1,47}$/.test(slug) ? JSON.stringify([lang, "yuujinchou", slug]) : null;
  }
  return null;
}

// 用公开可见性校验后的卡片渲染输入计算内容指纹作为 PNG 缓存键：
// 内容改为私密/删除或标题/摘要变更时，绝不会命中旧 PNG 缓存。
export function ogRenderKey({ cover, byline, avatarUrl }: OgRenderInput): string {
  const payload = JSON.stringify([
    cover.kind,
    cover.title,
    cover.caption,
    cover.date ?? null,
    cover.seed,
    byline,
    avatarUrl,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

// 强 ETag 严格基于实际 PNG 字节计算（RFC 9110 Strong Validator），并通过 WeakMap 绑定到缓存字节引用：
// 同一缓存条目只计算一次 SHA-256，LRU 淘汰后自动 GC；PNG 实际字节任何变化必产出新 ETag。
const bytesEtagCache = new WeakMap<Uint8Array, string>();

export function ogEtag(bytes: Uint8Array): string {
  const cached = bytesEtagCache.get(bytes);
  if (cached) return cached;
  const etag = `"${createHash("sha256").update(bytes).digest("hex")}"`;
  bytesEtagCache.set(bytes, etag);
  return etag;
}

// 按 RFC 9110 §13.1.2 / §8.8.3 引号边界解析 If-None-Match：
// 仅独立 "*" 为通配符；entity-tag 列表按引号外逗号分隔，引号内的逗号与 "*" 不会被拆分或误判为通配符。
export function matchesIfNoneMatch(headerValue: string | null, currentEtag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;

  const targetOpaque = currentEtag.startsWith("W/") ? currentEtag.slice(2) : currentEtag;
  const len = trimmed.length;
  let i = 0;

  while (i < len) {
    while (i < len && (trimmed[i] === " " || trimmed[i] === "\t" || trimmed[i] === ",")) i++;
    if (i >= len) break;

    if (trimmed[i] === "W" && trimmed[i + 1] === "/" && trimmed[i + 2] === '"') {
      i += 2;
    }

    if (trimmed[i] !== '"') {
      // 畸形片段：安全跳到下一个引号外逗号，绝不把列表中的裸 "*" 当通配符
      while (i < len && trimmed[i] !== ",") i++;
      continue;
    }

    const start = i;
    i++; // skip opening quote
    while (i < len && trimmed[i] !== '"') i++;
    if (i >= len) break; // 未闭合引号，畸形终止
    const opaque = trimmed.slice(start, i + 1);
    i++; // skip closing quote

    while (i < len && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
    if (i < len && trimmed[i] !== ",") {
      // 引号后存在非法尾随字符：跳过此畸形项直至下一个逗号
      while (i < len && trimmed[i] !== ",") i++;
      continue;
    }

    if (opaque === targetOpaque) return true;
  }

  return false;
}

export function createOgCache(options: OgCacheOptions = {}) {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxConcurrentLoads = Math.max(1, options.maxConcurrentLoads ?? DEFAULT_MAX_CONCURRENT_LOADS);
  const now = options.now ?? Date.now;

  const entries = new Map<string, { value: Uint8Array<ArrayBuffer>; expiresAt: number }>();
  const inflight = new Map<string, Promise<Uint8Array<ArrayBuffer> | null>>();
  const waitQueue: Array<() => void> = [];
  let totalBytes = 0;
  let activeLoads = 0;

  function remove(key: string) {
    const existing = entries.get(key);
    if (!existing) return;
    entries.delete(key);
    totalBytes -= existing.value.byteLength;
  }

  function store(key: string, value: Uint8Array<ArrayBuffer>) {
    if (value.byteLength === 0 || maxEntries <= 0 || value.byteLength > maxBytes) return;
    remove(key);
    while (entries.size >= maxEntries || totalBytes + value.byteLength > maxBytes) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      remove(oldest);
    }
    if (entries.size >= maxEntries || totalBytes + value.byteLength > maxBytes) return;
    entries.set(key, { value, expiresAt: now() + ttlMs });
    totalBytes += value.byteLength;
  }

  async function runWithLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (activeLoads < maxConcurrentLoads) {
      activeLoads += 1;
    } else {
      await new Promise<void>((resolve) => {
        waitQueue.push(resolve);
      });
      // 直接继承释放者移交的槽位所有权，不再自增 activeLoads，杜绝抢槽越界与 FIFO 破坏。
    }
    try {
      return await fn();
    } finally {
      const next = waitQueue.shift();
      if (next) {
        next();
      } else {
        activeLoads -= 1;
      }
    }
  }

  function getOrLoad(
    key: string,
    loader: () => Promise<Uint8Array<ArrayBuffer> | null>,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const cached = entries.get(key);
    if (cached) {
      if (cached.expiresAt > now()) {
        entries.delete(key);
        entries.set(key, cached);
        return Promise.resolve(cached.value);
      }
      remove(key);
    }

    const pending = inflight.get(key);
    if (pending) return pending;

    // 通过 Promise.resolve().then(...) 确保先完成 inflight.set 再执行 loader，
    // 即使 loader 同步抛错也必定由 finally 精准清理，绝不留下僵尸 inflight。
    const task = Promise.resolve()
      .then(() => runWithLimit(loader))
      .then((result) => {
        if (result) store(key, result);
        return result;
      })
      .finally(() => {
        if (inflight.get(key) === task) inflight.delete(key);
      });

    inflight.set(key, task);
    return task;
  }

  return {
    getOrLoad,
    clear() {
      entries.clear();
      totalBytes = 0;
    },
    stats() {
      return {
        size: entries.size,
        bytes: totalBytes,
        inflight: inflight.size,
        activeLoads,
        queuedLoads: waitQueue.length,
      };
    },
  };
}
