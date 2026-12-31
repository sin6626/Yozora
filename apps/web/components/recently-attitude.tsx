"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { useT } from "./locale-provider";

type Attitude = "up" | "down";
const noSubscribe = () => () => {};

export function readStoredAttitude(key: string): Attitude | null {
  try {
    const value = localStorage.getItem(key);
    return value === "up" || value === "down" ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredAttitude(key: string, mine: Attitude | null): void {
  try {
    if (mine) localStorage.setItem(key, mine);
    else localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export type AttitudeServerPayload = {
  code?: number;
  up?: number;
  down?: number;
  attitude?: Attitude | null;
};

export function applyAttitudeResponse(
  current: { mine: Attitude | null; up: number; down: number },
  requested: Attitude,
  body: AttitudeServerPayload,
): { mine: Attitude | null; up: number; down: number } {
  const hasAuthoritativeCounts = typeof body.up === "number" && typeof body.down === "number";
  const nextMine: Attitude | null =
    body.attitude === "up" || body.attitude === "down" || body.attitude === null
      ? body.attitude
      : body.code === -1
        ? null
        : requested;
  if (hasAuthoritativeCounts) {
    return {
      mine: nextMine,
      up: Math.max(0, body.up!),
      down: Math.max(0, body.down!),
    };
  }
  const next = { mine: current.mine, up: current.up, down: current.down };
  if (current.mine) next[current.mine] = Math.max(0, next[current.mine] - 1);
  next.mine = nextMine;
  if (next.mine) next[next.mine] += 1;
  return next;
}

// 思考（Core 的“动态”）的赞/踩：两个小图标，票数为 0 时只有图标。直接从浏览器请求 Core（按访客 IP 记录）：
// 再点同一个是取消，点另一个是改投；服务端原子迁移并返回权威 up / down / attitude，前端直接以服务端为准，失败则明确提示而不吞错。
export default function RecentlyAttitude({ apiUrl, id, up, down }: { apiUrl: string; id: string; up: number; down: number }) {
  const router = useRouter();
  const messages = useT();
  const t = messages.thinking;
  const key = `attitude:${id}`;
  const stored = useSyncExternalStore(noSubscribe, () => readStoredAttitude(key), () => null);
  const [local, setLocal] = useState<{ base: { up: number; down: number }; mine: Attitude | null; up: number; down: number } | null>(null);
  // 服务端票数变了（刷新后），说明本地推算已过时。
  if (local && (local.base.up !== up || local.base.down !== down)) setLocal(null);
  const current = local ?? { mine: stored, up, down };
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function vote(attitude: Attitude) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${apiUrl}/recently/attitude/${id}?attitude=${attitude === "up" ? 0 : 1}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        setError(t.voteFailed);
        return;
      }
      const body = await response.json().catch(() => null) as AttitudeServerPayload | null;
      if (!body || (typeof body.code !== "number" && typeof body.up !== "number")) {
        setError(t.voteFailed);
        return;
      }
      const resolved = applyAttitudeResponse(current, attitude, body);
      writeStoredAttitude(key, resolved.mine);
      setLocal({ base: { up, down }, ...resolved });
      router.refresh();
    } catch {
      setError(t.voteNetwork);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button className="thinking-action" type="button" aria-label={`${t.up} ${current.up}`} aria-pressed={current.mine === "up"} disabled={pending} onClick={() => vote("up")}>
        <ThumbsUp size={15} aria-hidden="true" />{current.up > 0 && current.up}
      </button>
      <button className="thinking-action" type="button" aria-label={`${t.down} ${current.down}`} aria-pressed={current.mine === "down"} disabled={pending} onClick={() => vote("down")}>
        <ThumbsDown size={15} aria-hidden="true" />{current.down > 0 && current.down}
      </button>
      {error && <span className="post-meta" role="alert">{error}</span>}
    </>
  );
}
