"use server";

import { cookies } from "next/headers";
import { getLiveApiClient } from "../lib/api";
import { noteDateUnlockCookie, noteUnlockCookie } from "../lib/blog-data";
import { isValidUtcDateParts } from "../lib/content-urls";

function httpStatus(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
}

export type UnlockNoteTarget =
  | { nid: number }
  | { year: number; month: number; day: number; slug: string };

// 加密手记：访客输入密码后，服务端先带密码问 Core 对不对（现取客户端转发读者 IP，试密码按读者限流），
// 对了就把密码存进这篇的会话 Cookie。Next 在服务端函数改了 Cookie 后会重新渲染当前页面，页面带着 Cookie 读到全文、整页换成正常的手记。
// 密码不进地址栏、不落日志（next.config 关了服务端函数日志）；失败只返回原因，文案由页面按当前语言显示。
export async function unlockNote(target: number | UnlockNoteTarget, password: string) {
  if (!password || password.length > 100) {
    return { ok: false as const, reason: "needPassword" as const };
  }
  const cookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

  if (typeof target === "number" || "nid" in target) {
    const nid = typeof target === "number" ? target : target.nid;
    if (!Number.isSafeInteger(nid) || nid < 1) {
      return { ok: false as const, reason: "needPassword" as const };
    }
    try {
      await (await getLiveApiClient()).note.getNoteByNid(nid, { password, single: true });
    } catch (error) {
      if (httpStatus(error) === 403) return { ok: false as const, reason: "wrongPassword" as const };
      return { ok: false as const, reason: "failed" as const };
    }
    (await cookies()).set(noteUnlockCookie(nid), password, cookieOpts);
    return { ok: true as const };
  }

  const { year, month, day, slug } = target;
  if (!isValidUtcDateParts(year, month, day) || !slug.trim()) {
    return { ok: false as const, reason: "needPassword" as const };
  }
  let resolvedNid: number | undefined;
  try {
    const res = await (await getLiveApiClient()).note.getNoteBySlugDate(year, month, day, slug, { password, single: true });
    resolvedNid = (res as { nid?: number; data?: { nid?: number } })?.nid ?? (res as { data?: { nid?: number } })?.data?.nid;
  } catch (error) {
    if (httpStatus(error) === 403) return { ok: false as const, reason: "wrongPassword" as const };
    return { ok: false as const, reason: "failed" as const };
  }
  const jar = await cookies();
  jar.set(noteDateUnlockCookie(year, month, day, slug), password, cookieOpts);
  if (typeof resolvedNid === "number" && Number.isSafeInteger(resolvedNid) && resolvedNid > 0) {
    jar.set(noteUnlockCookie(resolvedNid), password, cookieOpts);
  }
  return { ok: true as const };
}
