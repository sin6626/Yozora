"use server";

import { getCommentsPage } from "../lib/blog-data";
import type { Thread } from "./comment-items";

export type LoadMoreCommentsResult =
  | {
      ok: true;
      data: Thread[];
      total: number;
      page: number;
      totalPage: number;
      hasMore: boolean;
      nextPage: number | null;
    }
  | { ok: false };

const objectIdRe = /^[a-f\d]{24}$/i;

/**
 * 评论区超过首屏上限后的分页续载动作：
 * 走 getCommentsPage（内部使用转发读者 IP 的 getLiveApiClient），按页取回后续主楼与楼中楼回复。
 */
export async function loadMoreCommentsAction(refId: string, page: number): Promise<LoadMoreCommentsResult> {
  if (typeof refId !== "string" || !objectIdRe.test(refId)) return { ok: false };
  const safePage = Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : null;
  if (!safePage) return { ok: false };
  try {
    const result = await getCommentsPage(refId, safePage, 50);
    return { ok: true, ...result };
  } catch {
    return { ok: false };
  }
}
