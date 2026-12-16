"use client";

import { ArrowRight, LoaderCircle } from "lucide-react";
import { useActionState, useId, type CSSProperties } from "react";
import { useT } from "./locale-provider";
import { unlockYuujinchouAction, type UnlockYuujinchouResult } from "./yuujinchou-unlock-action";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./yuujinchou.css";

type Failure = Extract<UnlockYuujinchouResult, { ok: false }>["code"] | "network";
// attempt：每输错一次加一，横线换 key 重新挂上去，晃一下的动画重播
export type YuujinchouSealState =
  | { ok: true }
  | { ok: false; code: Failure; retryAfterSeconds?: number; attempt: number }
  | null;

// 观测环：两道圆 + 60 道刻度（每 6° 一道，每 30° 一道长的）。刻度用 rotate 摆，不在组件里现算三角函数，免得服务端和浏览器末位不同水合报错。
// turn：第几位同行者，整圈按 9° 一格转过去（观星台换人时转一点）
export function ObservatoryRing({ turn = 0 }: { turn?: number }) {
  return (
    <svg className="yuujinchou-ring" viewBox="0 0 600 600" aria-hidden="true" style={{ "--turn": `${turn * 9}deg` } as CSSProperties}>
      <circle className="yuujinchou-ring-outer" cx="300" cy="300" r="299.5" />
      <circle className="yuujinchou-ring-inner" cx="300" cy="300" r="262" />
      <g className="yuujinchou-ring-ticks">
        {Array.from({ length: 60 }, (_, i) => (
          <line key={i} className={i % 5 === 0 ? "is-major" : undefined} x1="300" y1="0.5" x2="300" y2={i % 5 === 0 ? 12.5 : 6.5} transform={`rotate(${i * 6} 300 300)`} />
        ))}
      </g>
    </svg>
  );
}

// b-sealed：加密同行者的直链没解锁时，观测环里只站着一个谁都一样的剪影（不请求任何真实立绘），
// 右边一行匿名眉标、占位标题、信纸横线写口令。对了就整页重新打开，服务端带着解锁 Cookie 换成完整观星台。
// initialState 只给 /debug 陈列“输错”“限流”用；初始的错误不抢焦点，只有真的提交输错后才把光标放回横线
export default function YuujinchouSeal({ slug, lockHint, initialState = null }: { slug: string; lockHint?: string; initialState?: YuujinchouSealState }) {
  const id = useId();
  const t = useT().yuujinchou;
  const [state, action, pending] = useActionState<YuujinchouSealState, FormData>(async (previous, data) => {
    const attempt = (previous && !previous.ok ? previous.attempt : 0) + 1;
    let result: UnlockYuujinchouResult;
    try {
      result = await unlockYuujinchouAction(slug, String(data.get("password") ?? ""));
    } catch {
      return { ok: false, code: "network", attempt };
    }
    if (!result.ok) return { ...result, attempt };
    // 解锁 Cookie 已写好：整页重新打开当前直链，由服务端校验 Cookie 后渲染完整观星台（媒体代理也认这枚 Cookie）
    window.location.reload();
    return result;
  }, initialState);
  const failed = state && !state.ok ? state : null;
  const busy = pending || Boolean(state?.ok);
  const error = failed && messageOf(failed, t);
  return (
    <section className="yuujinchou yuujinchou-sealed" aria-labelledby={`${id}-title`}>
      <div className="yuujinchou-stage">
        <ObservatoryRing />
        <svg className="yuujinchou-figure yuujinchou-silhouette" viewBox="0 0 400 500" aria-hidden="true">
          <defs>
            <linearGradient id={`${id}-body`} gradientUnits="userSpaceOnUse" x1="0" y1="102" x2="0" y2="500">
              <stop offset="0" className="yuujinchou-silhouette-top" />
              <stop offset="1" className="yuujinchou-silhouette-bottom" />
            </linearGradient>
          </defs>
          {/* 头、颈、肩是一笔画完的一个形状：描边只有外轮廓一圈，不会在头和脖子交界处多一道线 */}
          <path className="yuujinchou-silhouette-shape" fill={`url(#${id}-body)`} d="M170 235.2 A70 70 0 1 1 230 235.2 L232 258 C236 276 256 286 282 294 C330 310 360 352 368 420 L372 500 L28 500 L32 420 C40 352 70 310 118 294 C144 286 164 276 168 258 Z" />
          {/* 胸口一枚四角的“星印”：封着的那一页 */}
          <path className="yuujinchou-silhouette-seal" d="M200 372 L205 393 L226 398 L205 403 L200 424 L195 403 L174 398 L195 393 Z" />
        </svg>
      </div>
      <div className="yuujinchou-dossier">
        <p className="yuujinchou-kicker">{t.sealEyebrow}</p>
        <h1 className="yuujinchou-name" id={`${id}-title`}>
          <span aria-hidden="true">· · ·</span>
          <span className="sr-only">{t.sealHeading}</span>
        </h1>
        <p className="yuujinchou-seal-body">{t.sealBody}</p>
        <form className="yuujinchou-seal-form" action={action}>
          <div className="yuujinchou-seal-line" key={failed?.attempt ?? 0} data-error={error ? "" : undefined}>
            <label className="sr-only" htmlFor={`${id}-password`}>{t.sealPlaceholder}</label>
            <input
              className="yuujinchou-seal-input"
              id={`${id}-password`}
              name="password"
              type="password"
              required
              maxLength={256}
              autoComplete="off"
              autoFocus={Boolean(failed) && state !== initialState}
              placeholder={t.sealPlaceholder}
              disabled={busy}
              aria-invalid={Boolean(error)}
              aria-describedby={[lockHint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined}
            />
            <button className="yuujinchou-seal-send" type="submit" disabled={busy} aria-label={busy ? t.sealUnlocking : t.sealSubmit} title={t.sealSubmit}>
              {busy ? <LoaderCircle className="yuujinchou-spin" size={18} aria-hidden="true" /> : <ArrowRight size={18} aria-hidden="true" />}
            </button>
          </div>
          {lockHint ? <p className="yuujinchou-seal-hint" id={`${id}-hint`}>{t.sealHint(lockHint)}</p> : null}
          <p className="yuujinchou-seal-error" id={`${id}-error`} role="alert">{error}</p>
        </form>
      </div>
    </section>
  );
}

function messageOf(failed: Extract<YuujinchouSealState, { ok: false }>, t: ReturnType<typeof useT>["yuujinchou"]) {
  switch (failed.code) {
    case "rate_limited":
      return t.sealRateLimited(Math.max(1, Math.ceil((failed.retryAfterSeconds ?? 900) / 60)));
    case "unlock_unavailable":
    case "error":
      return t.sealUnavailable;
    case "network":
      return t.sealNetworkError;
    default:
      return t.sealWrong;
  }
}
