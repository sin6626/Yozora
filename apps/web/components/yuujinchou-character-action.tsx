"use server";

import type { ReactNode } from "react";
import { getComments } from "../lib/blog-data";
import { defaultLocale, isLocale, type Locale } from "../lib/i18n/config";
import { getSiteLocales } from "../lib/i18n/data";
import { SLUG_RE, type YuujinchouCharacterView } from "../lib/yuujinchou";
import { getPublicYuujinchouCharacter } from "../lib/yuujinchou-data";
import Comments from "./comments";

export type LoadPublicYuujinchouCharacterResult =
  | {
      ok: true;
      view: YuujinchouCharacterView;
      commentsCount: number;
      commentsNode: ReactNode;
    }
  | {
      ok: false;
      code: "invalid_slug" | "not_found";
    };

/**
 * 观星台切人 & 评论提交后的无刷新局部读取 Server Action：
 * - 入参仅接受 (slug, locale)，严禁接收客户端 commentRefId；
 * - Action 函数体内严禁依赖路由语言钩子，语言完全以入参经站点开启列表校验后为准；
 * - 服务端重新校验可见性，仅放行 public 角色（locked 角色始终只能走直链 SSR 解锁）。
 */
export async function loadPublicYuujinchouCharacterAction(
  slug: string,
  locale: string,
): Promise<LoadPublicYuujinchouCharacterResult> {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
    return { ok: false, code: "invalid_slug" };
  }

  const enabledLocales = await getSiteLocales();
  const safeLocale: Locale = isLocale(locale, enabledLocales) ? locale : defaultLocale;

  const view = await getPublicYuujinchouCharacter(slug, safeLocale);
  if (!view) {
    return { ok: false, code: "not_found" };
  }

  let commentsCount = 0;
  try {
    const res = await getComments(view.commentRefId);
    commentsCount = res.total;
  } catch {
    commentsCount = 0;
  }

  return {
    ok: true,
    view,
    commentsCount,
    commentsNode: (
      <Comments
        refId={view.commentRefId}
        refType="Yuujinchou"
        allowComment={view.allowComment}
      />
    ),
  };
}
