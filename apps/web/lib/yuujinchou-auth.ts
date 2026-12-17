import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { SCRYPT_RE, SLUG_RE } from "./yuujinchou";

export const YUUJINCHOU_COOKIE_PREFIX = "yuujinchou-unlock-";
export const YUUJINCHOU_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 10;
const RATE_LIMIT_MAX_ENTRIES = 4096;
const MAX_CONCURRENT_SCRYPT = 2;
export const MAX_SCRYPT_QUEUE = 16;
const AUTH_STORE_KEY = Symbol.for("yozora.yuujinchou.auth");

export class ScryptQueueFullError extends Error {
  constructor() {
    super("scrypt verification queue is full");
    this.name = "ScryptQueueFullError";
  }
}
const HASH_FP_RE = /^[a-f0-9]{8}$/;
const EXPIRES_RE = /^\d{1,12}$/;
const HMAC_HEX_RE = /^[a-f0-9]{64}$/;

type AuthGlobalStore = {
  rateLimitMap: Map<string, number[]>;
  devFallbackSecret?: Buffer;
  activeScrypt: number;
  peakConcurrentScrypt: number;
  scryptQueue: Array<() => void>;
};

function getAuthStore(): AuthGlobalStore {
  const g = globalThis as Record<PropertyKey, unknown>;
  let store = g[AUTH_STORE_KEY] as Partial<AuthGlobalStore> | undefined;
  if (!store) {
    store = {
      rateLimitMap: new Map<string, number[]>(),
      activeScrypt: 0,
      peakConcurrentScrypt: 0,
      scryptQueue: [],
    };
    g[AUTH_STORE_KEY] = store;
  } else {
    store.rateLimitMap ??= new Map<string, number[]>();
    store.activeScrypt ??= 0;
    store.peakConcurrentScrypt ??= 0;
    store.scryptQueue ??= [];
  }
  return store as AuthGlobalStore;
}

export function yuujinchouCookieName(slug: string): string {
  return `${YUUJINCHOU_COOKIE_PREFIX}${slug}`;
}

/**
 * 生产环境双密钥硬门禁：
 * 优先使用 YUUJINCHOU_COOKIE_SECRET，其次回落 YOZORA_INTERNAL_KEY（均要求长度 >= 16）。
 * 生产环境两者同时缺失时返回 null 拒绝解锁，绝不回退进程随机密钥；仅非生产环境允许回退随机密钥。
 */
export function resolveCookieSecret(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const dedicated = env.YUUJINCHOU_COOKIE_SECRET?.trim();
  if (dedicated && dedicated.length >= 16) {
    return createHash("sha256").update(`yuujinchou-cookie:${dedicated}`).digest();
  }
  const internal = env.YOZORA_INTERNAL_KEY?.trim();
  if (internal && internal.length >= 16) {
    return createHash("sha256").update(`yuujinchou-cookie-fallback:${internal}`).digest();
  }
  if (env.NODE_ENV === "production") {
    return null;
  }
  const store = getAuthStore();
  if (!store.devFallbackSecret) {
    store.devFallbackSecret = randomBytes(32);
  }
  return store.devFallbackSecret;
}

export function passwordHashFingerprint(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 8);
}

async function withScryptSlot<T>(task: () => Promise<T>): Promise<T> {
  const store = getAuthStore();
  if (store.activeScrypt < MAX_CONCURRENT_SCRYPT) {
    store.activeScrypt += 1;
    if (store.activeScrypt > store.peakConcurrentScrypt) {
      store.peakConcurrentScrypt = store.activeScrypt;
    }
  } else {
    if (store.scryptQueue.length >= MAX_SCRYPT_QUEUE) {
      throw new ScryptQueueFullError();
    }
    // Direct Handoff：排队者被唤醒时直接继承前任移交的槽位，不再递增 activeScrypt
    await new Promise<void>((resolve) => {
      store.scryptQueue.push(resolve);
    });
  }
  try {
    return await task();
  } finally {
    const next = store.scryptQueue.shift();
    if (next) {
      next();
    } else {
      store.activeScrypt -= 1;
    }
  }
}

export async function verifyScryptPassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof password !== "string" || !password || password.length > 256) return false;
  if (typeof storedHash !== "string" || !SCRYPT_RE.test(storedHash)) return false;

  const parts = storedHash.split("$");
  const salt = Buffer.from(parts[2], "hex");
  const expected = Buffer.from(parts[3], "hex");

  return withScryptSlot(
    () =>
      new Promise<boolean>((resolve) => {
        scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (err, derived) => {
          if (err || derived.length !== expected.length) {
            resolve(false);
            return;
          }
          resolve(timingSafeEqual(derived, expected));
        });
      }),
  );
}

export function signUnlockCookie(
  slug: string,
  passwordHash: string,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv },
): string | null {
  if (!SLUG_RE.test(slug) || !SCRYPT_RE.test(passwordHash)) return null;
  const secret = resolveCookieSecret(options?.env);
  if (!secret) return null;

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + YUUJINCHOU_COOKIE_MAX_AGE_SECONDS;
  const fp8 = passwordHashFingerprint(passwordHash);
  const payload = `${slug}:${fp8}:${expiresAt}`;
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}:${sig}`;
}

export function verifyUnlockCookie(
  cookieValue: string | undefined,
  expectedSlug: string,
  expectedPasswordHash: string,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv },
): boolean {
  if (!cookieValue || cookieValue.length > 180) return false;
  if (!SLUG_RE.test(expectedSlug) || !SCRYPT_RE.test(expectedPasswordHash)) return false;
  const secret = resolveCookieSecret(options?.env);
  if (!secret) return false;

  const parts = cookieValue.split(":");
  if (parts.length !== 4) return false;
  const [slug, fp8, expRaw, sigHex] = parts;
  if (slug !== expectedSlug) return false;
  if (!HASH_FP_RE.test(fp8) || !EXPIRES_RE.test(expRaw) || !HMAC_HEX_RE.test(sigHex)) return false;

  const expectedFp8 = passwordHashFingerprint(expectedPasswordHash);
  if (fp8 !== expectedFp8) return false;

  const expiresAt = Number(expRaw);
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiresAt) || nowSec > expiresAt) return false;

  const expectedSig = createHmac("sha256", secret).update(`${slug}:${fp8}:${expRaw}`).digest();
  const actualSig = Buffer.from(sigHex, "hex");
  return expectedSig.length === actualSig.length && timingSafeEqual(expectedSig, actualSig);
}

function rateLimitKey(ip: string, slug: string): string {
  return `${ip.trim().slice(0, 64)}::${slug.trim().slice(0, 64)}`;
}

function pruneWindow(timestamps: number[], now: number): number[] {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function pruneExpiredKeys(map: Map<string, number[]>, now: number): void {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  for (const [k, list] of map.entries()) {
    const active = list.filter((ts) => ts > cutoff);
    if (active.length === 0) map.delete(k);
    else if (active.length !== list.length) map.set(k, active);
  }
}

export function checkUnlockRateLimit(
  ip: string,
  slug: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const store = getAuthStore();
  const key = rateLimitKey(ip, slug);
  const existing = store.rateLimitMap.get(key);
  if (!existing) return { allowed: true, retryAfterSeconds: 0 };

  const active = pruneWindow(existing, now);
  if (active.length === 0) {
    store.rateLimitMap.delete(key);
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (active.length !== existing.length) {
    store.rateLimitMap.set(key, active);
  }
  if (active.length >= RATE_LIMIT_MAX_FAILURES) {
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordUnlockFailure(ip: string, slug: string, now = Date.now()): void {
  const store = getAuthStore();
  const key = rateLimitKey(ip, slug);
  const existing = store.rateLimitMap.get(key);
  const active = existing ? pruneWindow(existing, now) : [];
  active.push(now);

  if (!store.rateLimitMap.has(key) && store.rateLimitMap.size >= RATE_LIMIT_MAX_ENTRIES) {
    pruneExpiredKeys(store.rateLimitMap, now);
    while (store.rateLimitMap.size >= RATE_LIMIT_MAX_ENTRIES) {
      const oldestKey = store.rateLimitMap.keys().next().value;
      if (oldestKey === undefined) break;
      store.rateLimitMap.delete(oldestKey);
    }
  }
  store.rateLimitMap.delete(key);
  store.rateLimitMap.set(key, active);
}

export function reserveUnlockAttempt(
  ip: string,
  slug: string,
  now = Date.now(),
): { allowed: true; token: number } | { allowed: false; retryAfterSeconds: number } {
  const store = getAuthStore();
  const key = rateLimitKey(ip, slug);
  const existing = store.rateLimitMap.get(key);
  const active = existing ? pruneWindow(existing, now) : [];

  if (active.length >= RATE_LIMIT_MAX_FAILURES) {
    if (existing && active.length !== existing.length) {
      store.rateLimitMap.set(key, active);
    }
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  active.push(now);
  if (!store.rateLimitMap.has(key) && store.rateLimitMap.size >= RATE_LIMIT_MAX_ENTRIES) {
    pruneExpiredKeys(store.rateLimitMap, now);
    while (store.rateLimitMap.size >= RATE_LIMIT_MAX_ENTRIES) {
      const oldestKey = store.rateLimitMap.keys().next().value;
      if (oldestKey === undefined) break;
      store.rateLimitMap.delete(oldestKey);
    }
  }
  store.rateLimitMap.delete(key);
  store.rateLimitMap.set(key, active);
  return { allowed: true, token: now };
}

export function releaseUnlockAttempt(ip: string, slug: string, token: number): void {
  const store = getAuthStore();
  const key = rateLimitKey(ip, slug);
  const existing = store.rateLimitMap.get(key);
  if (!existing) return;
  const idx = existing.lastIndexOf(token);
  if (idx < 0) return;
  existing.splice(idx, 1);
  if (existing.length === 0) {
    store.rateLimitMap.delete(key);
  }
}

export function clearUnlockFailures(ip: string, slug: string): void {
  getAuthStore().rateLimitMap.delete(rateLimitKey(ip, slug));
}

export function resetYuujinchouAuthForTests(): void {
  const store = getAuthStore();
  store.rateLimitMap.clear();
  store.activeScrypt = 0;
  store.peakConcurrentScrypt = 0;
  store.scryptQueue.length = 0;
}

export function getYuujinchouAuthStatsForTests(): {
  rateLimitSize: number;
  activeScrypt: number;
  peakConcurrentScrypt: number;
} {
  const store = getAuthStore();
  return {
    rateLimitSize: store.rateLimitMap.size,
    activeScrypt: store.activeScrypt,
    peakConcurrentScrypt: store.peakConcurrentScrypt,
  };
}
