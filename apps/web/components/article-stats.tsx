"use client";

import { Heart } from "lucide-react";
import { useEffect } from "react";
import { useArticleLike } from "../lib/use-article-like";
import { useT } from "./locale-provider";

type Props = { apiUrl: string; id: string; type: "post" | "note"; like: number };

// sessionStorage 不可用时用内存集合保证同页只上报一次阅读、不抛异常
const reportedReads = new Set<string>();

export function reportArticleReadOnce(options: {
  apiUrl: string;
  id: string;
  type: "post" | "note";
  storage?: Pick<Storage, "getItem" | "setItem">;
  fetcher?: typeof fetch;
}): boolean {
  const readKey = `read:${options.type}:${options.id}`;
  if (reportedReads.has(readKey)) return false;
  try {
    const store = options.storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (store?.getItem(readKey)) {
      reportedReads.add(readKey);
      return false;
    }
    store?.setItem(readKey, "1");
  } catch {
    // ignore SecurityError / storage disabled
  }
  reportedReads.add(readKey);
  const fetcher = options.fetcher ?? fetch;
  void fetcher(`${options.apiUrl}/ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "read", payload: { type: options.type, id: options.id } }),
  }).catch(() => {});
  return true;
}

// 文末的“喜欢”按钮（点赞逻辑在 lib/use-article-like.ts，和侧栏操作栏的心形共用），并在浏览器里上报阅读。
// 阅读上报直接发到 Core；Core 不去重，这里每个浏览器标签页只报一次。
export default function ArticleStats({ apiUrl, id, type, like }: Props) {
  const { liked, pending, likes, message, thumbsUp } = useArticleLike({ apiUrl, id, type, like });
  const t = useT().article;

  useEffect(() => {
    // 开发环境不上报，免得本地调试把日常库的阅读数刷高。
    if (process.env.NODE_ENV !== "production") return;
    reportArticleReadOnce({ apiUrl, id, type });
  }, [apiUrl, id, type]);

  return (
    <>
      <button className="like-button" type="button" onClick={thumbsUp} aria-pressed={liked} disabled={liked || pending}>
        <Heart size={18} aria-hidden="true" />
        <span>{liked ? t.thanks : t.likeThis}</span>
        <span className="like-count">{likes}</span>
      </button>
      {message && <span role="alert">{message}</span>}
    </>
  );
}
