import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { useLocale, useT } from "../components/locale-provider";

// 文章/手记的“喜欢”：文末的“喜欢这篇”和侧栏操作栏里的心形共用这一份状态与进行中锁，点了任意一个，另一个立刻跟着变且不会并发重发。
// 点赞直接从浏览器发到 Core（按访客 IP 去重，经 Next 转发会变成所有人共用服务器 IP）；是否点过记在本地 liked:<type>:<id>。
// 成功后本页的数字先就地 +1，再让这一篇的缓存失效并刷新，拿到服务端的新数字后就不再用本地 +1。
const listeners = new Set<() => void>();
const bumped = new Set<string>();
const inFlight = new Set<string>();
// 浏览器禁用 localStorage 时用内存集合兜底已赞状态，保证不抛错且当前会话内按钮立即变已赞
const memoryLiked = new Set<string>();
const notify = () => listeners.forEach((listener) => listener());

function resolveStorage(explicit?: Pick<Storage, "getItem" | "setItem">): Pick<Storage, "getItem" | "setItem"> | null {
  if (explicit) return explicit;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readArticleLiked(likedKey: string, explicit?: Pick<Storage, "getItem" | "setItem">): boolean {
  if (memoryLiked.has(likedKey)) return true;
  try {
    return resolveStorage(explicit)?.getItem(likedKey) === "1";
  } catch {
    return false;
  }
}

function writeArticleLiked(likedKey: string, explicit?: Pick<Storage, "getItem" | "setItem">) {
  memoryLiked.add(likedKey);
  try {
    resolveStorage(explicit)?.setItem(likedKey, "1");
  } catch {
    // ignore storage quota/privacy errors
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export type ArticleLikeSubmitResult =
  | { status: "skipped" }
  | { status: "liked"; alreadySupported: boolean }
  | { status: "error"; message: string };

export async function submitArticleLike(options: {
  apiUrl: string;
  id: string;
  type: "post" | "note";
  like: number;
  chinese: boolean;
  likeFailed: string;
  likeNetwork: string;
  storage?: Pick<Storage, "getItem" | "setItem">;
  fetcher?: typeof fetch;
}): Promise<ArticleLikeSubmitResult> {
  const likedKey = `liked:${options.type}:${options.id}`;
  const fetcher = options.fetcher ?? fetch;
  const alreadyLiked = readArticleLiked(likedKey, options.storage);
  if (alreadyLiked || inFlight.has(likedKey)) return { status: "skipped" };

  inFlight.add(likedKey);
  notify();
  try {
    const response = await fetcher(`${options.apiUrl}/activity/like`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: options.id, type: options.type }),
    });
    const body = response.ok ? null : await response.json().catch(() => null) as { code?: number; message?: string } | null;
    // 仅明确返回业务重复码 12003 才标记已赞；5xx 等系统故障绝不锁死重试。
    if (!response.ok && body?.code !== 12003) {
      return { status: "error", message: (options.chinese && response.status < 500 && body?.message) || options.likeFailed };
    }
    if (response.ok) bumped.add(`${likedKey}:${options.like}`);
    writeArticleLiked(likedKey, options.storage);
    return { status: "liked", alreadySupported: !response.ok };
  } catch {
    return { status: "error", message: options.likeNetwork };
  } finally {
    inFlight.delete(likedKey);
    notify();
  }
}

export function useArticleLike({ apiUrl, id, type, like }: { apiUrl: string; id: string; type: "post" | "note"; like: number }) {
  const router = useRouter();
  const t = useT().article;
  const chinese = useLocale() === "zh";
  const likedKey = `liked:${type}:${id}`;
  const liked = useSyncExternalStore(subscribe, () => readArticleLiked(likedKey), () => false);
  const pending = useSyncExternalStore(subscribe, () => inFlight.has(likedKey), () => false);
  // 本页刚点赞成功、服务端数字还没刷新回来时 +1；刷新后 like 变了就以服务端为准
  const bump = useSyncExternalStore(subscribe, () => bumped.has(`${likedKey}:${like}`), () => false);
  const [message, setMessage] = useState("");

  async function thumbsUp() {
    const result = await submitArticleLike({
      apiUrl,
      id,
      type,
      like,
      chinese,
      likeFailed: t.likeFailed,
      likeNetwork: t.likeNetwork,
    });
    if (result.status === "skipped") return;
    if (result.status === "error") {
      setMessage(result.message);
      return;
    }
    setMessage("");
    // 正文每次向 Core 现取，刷新就拿到新的喜欢数
    if (!result.alreadySupported) router.refresh();
  }

  return { liked, pending, likes: like + (bump ? 1 : 0), message, thumbsUp };
}
