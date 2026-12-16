"use server";

import { isIP } from "node:net";
import { cookies, headers } from "next/headers";
import { SLUG_RE } from "../lib/yuujinchou";
import {
  checkUnlockRateLimit,
  clearUnlockFailures,
  recordUnlockFailure,
  resolveCookieSecret,
  signUnlockCookie,
  verifyScryptPassword,
  YUUJINCHOU_COOKIE_MAX_AGE_SECONDS,
  yuujinchouCookieName,
} from "../lib/yuujinchou-auth";
import { lookupYuujinchouLockedForUnlock } from "../lib/yuujinchou-data";

export type UnlockYuujinchouResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "invalid_input"
        | "rate_limited"
        | "wrong_password"
        | "unlock_unavailable"
        | "error";
      retryAfterSeconds?: number;
    };

// 与合法 scrypt 参数完全一致的固定占位哈希：用于目标不存在或非 locked 角色时消耗同等计算耗时，消除侧信道枚举
const DUMMY_SCRYPT_HASH =
  "scrypt$N=16384,r=8,p=1$0123456789abcdef0123456789abcdef$0000000000000000000000000000000000000000000000000000000000000000";

// 与 apps/web/lib/api.ts readerIp() 完全对齐：仅信任反代覆写的 x-real-ip / x-forwarded-for 首项并校验合法 IP
function extractClientIp(h: Headers): string {
  const value = h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return value && isIP(value) ? value : "unknown";
}

export async function unlockYuujinchouAction(
  slug: string,
  password: string,
): Promise<UnlockYuujinchouResult> {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
    return { ok: false, code: "invalid_input" };
  }
  if (typeof password !== "string" || !password.trim() || password.length > 256) {
    return { ok: false, code: "invalid_input" };
  }

  // 生产环境双密钥硬门禁：缺失时立即拒绝，不执行 scrypt
  if (!resolveCookieSecret()) {
    return { ok: false, code: "unlock_unavailable" };
  }

  const reqHeaders = await headers();
  const ip = extractClientIp(reqHeaders);

  // 先查限流再计算口令哈希，防止刷口令击穿 CPU/内存
  const rate = checkUnlockRateLimit(ip, slug);
  if (!rate.allowed) {
    return { ok: false, code: "rate_limited", retryAfterSeconds: rate.retryAfterSeconds };
  }

  const target = await lookupYuujinchouLockedForUnlock(slug);
  if (target.status === "error") {
    return { ok: false, code: "error" };
  }
  if (target.status === "not_found") {
    // 防枚举：不存在或非 locked 角色同样执行一次 dummy scrypt 并返回与口令错误完全一致的错误码
    await verifyScryptPassword(password, DUMMY_SCRYPT_HASH);
    recordUnlockFailure(ip, slug);
    return { ok: false, code: "wrong_password" };
  }

  const matched = await verifyScryptPassword(password, target.passwordHash);
  if (!matched) {
    recordUnlockFailure(ip, slug);
    return { ok: false, code: "wrong_password" };
  }

  const signed = signUnlockCookie(target.slug, target.passwordHash);
  if (!signed) {
    return { ok: false, code: "unlock_unavailable" };
  }

  clearUnlockFailures(ip, slug);
  const cookieStore = await cookies();
  cookieStore.set(yuujinchouCookieName(target.slug), signed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: YUUJINCHOU_COOKIE_MAX_AGE_SECONDS,
  });

  return { ok: true };
}
