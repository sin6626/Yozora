"use client";

import { ArrowRight, Eye, EyeOff, Hourglass, LoaderCircle } from "lucide-react";
import { useActionState, useId, useRef, useState, type CSSProperties } from "react";
import { rich } from "../lib/i18n/rich";
import { useT } from "./locale-provider";
import { unlockYuujinchouAction, type UnlockYuujinchouResult } from "./yuujinchou-unlock-action";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./yuujinchou.css";

type Failure = Extract<UnlockYuujinchouResult, { ok: false }>["code"] | "network";
// attempt：每输错一次加一，口令横线和标尺换 key 重新挂上去，晃一下的动画重播、输入框清空
export type YuujinchouSealState =
  | { ok: true }
  | { ok: false; code: Failure; retryAfterSeconds?: number; attempt: number }
  | null;

// 观测环：两道圆 + 60 道刻度（每 6° 一道，每 30° 一道长的）。刻度用 rotate 摆，不在组件里现算三角函数，免得服务端和浏览器末位不同水合报错。
// turn：第几位同行者，整圈按 9° 一格转过去（观星台换人时转一点）；nudge：换表情时按档位再微偏几度，和 turn 加在同一个 rotate 上，一起阻尼过去
export function ObservatoryRing({ turn = 0, nudge = 0 }: { turn?: number; nudge?: number }) {
  return (
    <svg className="yuujinchou-ring" viewBox="0 0 600 600" aria-hidden="true" style={{ "--turn": `${turn * 9 + nudge}deg` } as CSSProperties}>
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

// —— 赤道仪（浑天仪）：子午圈双线夹刻度、地平圈、倾斜 23.5° 的赤道与两道回归线、两道绕极轴慢转的二分圈、一条没点亮的星座、正中一枚星印。
// 椭圆只画前后两个半圈（前半圈压在球前、后半圈更淡）；所有坐标都是写死的常量，不在渲染时算三角函数（水合一致）。
const half = (rx: number, ry: number, front: boolean) => `M${-rx} 0A${rx} ${ry} 0 0 ${front ? 0 : 1} ${rx} 0`;
const MERIDIAN_NUMS = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
// 星座的七颗星落在球面前方，先后顺序就是启封时点亮的顺序
const STARS: [number, number][] = [[-128, -40], [-84, -92], [-26, -64], [28, -116], [88, -70], [118, 4], [70, 66]];
const STAR_PATH = "M0 -4L1.12 -1.12L4 0L1.12 1.12L0 4L-1.12 1.12L-4 0L-1.12 -1.12Z";
const CORE_PATH = "M0 -9L2.16 -2.16L9 0L2.16 2.16L0 9L-2.16 2.16L-9 0L-2.16 -2.16Z";
const KICKER_STAR = "M0 -5.5L1.43 -1.43L5.5 0L1.43 1.43L0 5.5L-1.43 1.43L-5.5 0L-1.43 -1.43Z";
// 底座半圆刻度盘的 13 道刻度（按 cos/sin 预先算好、取一位小数）
const STAND_TICKS = "M-74 246L-66 246M-71.5 249.6L-63.8 249.2M-64.1 253L-57.2 252.3M-52.3 255.9L-46.7 254.8M-37 258.1L-33 256.8M-19.2 259.5L-17.1 258.1M0 260L0 258.5M19.2 259.5L17.1 258.1M37 258.1L33 256.8M52.3 255.9L46.7 254.8M64.1 253L57.2 252.3M71.5 249.6L63.8 249.2M74 246L66 246";

function Ellipse({ className, rx, ry, y = 0 }: { className: string; rx: number; ry: number; y?: number }) {
  return (
    <g className={className} transform={y ? `translate(0 ${y})` : undefined}>
      <path className="is-back" d={half(rx, ry, false)} />
      <path className="is-front" d={half(rx, ry, true)} />
    </g>
  );
}

// attempt 变了，刻度圈和星印换 key 重挂：输错时轻颤一下的动画能重播；二分圈不换 key，慢转不被打断
function Armillary({ halo, attempt }: { halo: string; attempt: number }) {
  return (
    <svg className="yuujinchou-armillary" viewBox="-232 -236 464 500" aria-hidden="true">
      <defs>
        <radialGradient id={halo}>
          <stop offset="0" className="yuujinchou-halo-in" />
          <stop offset="1" className="yuujinchou-halo-out" />
        </radialGradient>
      </defs>
      <g className="yuujinchou-arm-stand">
        <path d="M0 201V232" />
        <path className="is-front" d="M-74 246A74 14 0 0 0 74 246" />
        <path className="is-back" d="M-74 246A74 14 0 0 1 74 246" />
        <path d={STAND_TICKS} />
      </g>
      <circle className="yuujinchou-arm-ln is-strong" r="200" />
      <circle className="yuujinchou-arm-ln" r="174" />
      <g className="yuujinchou-arm-scale" key={`scale-${attempt}`}>
        <g className="yuujinchou-arm-ticks">
          {Array.from({ length: 72 }, (_, i) => (
            <line key={i} className={i % 6 === 0 ? "is-major" : undefined} x1="0" y1="-200" x2="0" y2={i % 6 === 0 ? -190 : -195} transform={`rotate(${i * 5})`} />
          ))}
        </g>
        <g className="yuujinchou-arm-nums">
          {MERIDIAN_NUMS.map((deg) => <text key={deg} transform={`rotate(${deg}) translate(0 -181)`}>{deg}</text>)}
        </g>
      </g>
      <Ellipse className="yuujinchou-arm-horizon" rx={214} ry={40} />
      <g transform="rotate(-23.5)">
        <path className="yuujinchou-arm-axis" d="M0 -224V224" />
        <circle className="yuujinchou-arm-knob" cy="-224" r="3" />
        <circle className="yuujinchou-arm-knob" cy="224" r="3" />
        <Ellipse className="yuujinchou-arm-equator" rx={160} ry={36} />
        <Ellipse className="yuujinchou-arm-tropic" rx={147} ry={33} y={-62} />
        <Ellipse className="yuujinchou-arm-tropic" rx={147} ry={33} y={62} />
        <circle className="yuujinchou-arm-colure" r="160" />
        <circle className="yuujinchou-arm-colure is-late" r="160" />
      </g>
      <g className="yuujinchou-arm-const">
        <path className="yuujinchou-arm-const-line" d={STARS.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("")} pathLength={1} />
        {STARS.map(([x, y], i) => (
          <g key={i} className="yuujinchou-arm-star" style={{ "--i": i } as CSSProperties} transform={`translate(${x} ${y})`}>
            <circle r="14" fill={`url(#${halo})`} />
            <path d={STAR_PATH} />
          </g>
        ))}
      </g>
      <g className="yuujinchou-arm-core" key={`core-${attempt}`}>
        <circle r="26" fill={`url(#${halo})`} />
        <path d={CORE_PATH} />
      </g>
    </svg>
  );
}

// b-sealed（S3 · 偏置天象仪）：加密同行者的直链没解锁时，左边一架赤道仪（不请求任何真实立绘），右边收紧的匿名档案：
// 眉标、占位编号、标题、信纸横线写口令（带“显示口令”的小眼睛：type=password 时 macOS 会关掉中文输入法），横线下一把启封标尺跟着打了几个字走。
// 对了就整页重新打开，服务端带着解锁 Cookie 换成完整观星台（星座点亮的 opened 态只在重开前的那一帧里，可能看不到）。
// initialState 只给 /debug 陈列“输错”“限流”用；初始的错误不抢焦点，只有真的提交输错后才把光标放回横线
export default function YuujinchouSeal({ slug, lockHint, initialState = null }: { slug: string; lockHint?: string; initialState?: YuujinchouSealState }) {
  const id = useId();
  const t = useT().yuujinchou;
  const input = useRef<HTMLInputElement>(null);
  const [reveal, setReveal] = useState(false);
  const [state, action, pending] = useActionState<YuujinchouSealState, FormData>(async (previous, data) => {
    const attempt = (previous && !previous.ok ? previous.attempt : 0) + 1;
    let result: UnlockYuujinchouResult;
    try {
      result = await unlockYuujinchouAction(slug, String(data.get("password") ?? ""));
    } catch {
      return { ok: false, code: "network", attempt };
    }
    if (!result.ok) return { ...result, attempt };
    // 解锁 Cookie 已写好：整页重新打开当前直链，由服务端校验 Cookie 后渲染完整观星台（媒体代理也认这枚 Cookie）。
    // 立刻重开、不再等一拍：Server Action 里改了 Cookie，Next 会在同一个响应里把当前路由重新渲染成观星台，
    // 封印页当场就被换掉，“星座点亮”根本来不及播；再晚 420ms 重开，读者会先看到观星台、再整页闪一次（e2e 也会在两次渲染之间点空）
    window.location.reload();
    return result;
  }, initialState);
  const failed = state && !state.ok ? state : null;
  const opened = state?.ok === true;
  const busy = pending || opened;
  const error = failed && messageOf(failed, t);
  const lineKey = failed?.attempt ?? 0;
  // 打了几个字：跟着横线的 key 走，输错换新横线（输入框清空）时自然回到 0
  const [typedState, setTyped] = useState({ key: 0, count: 0 });
  const typed = typedState.key === lineKey ? typedState.count : 0;
  const phase = opened ? "opened" : pending ? "checking" : failed?.code === "rate_limited" ? "limited" : failed ? "error" : "idle";
  const describedBy = [lockHint ? `${id}-hint` : "", `${id}-error`].filter(Boolean).join(" ");
  return (
    <section className="yuujinchou yuujinchou-sealed" aria-labelledby={`${id}-title`} data-seal={phase} style={{ "--typed": typed } as CSSProperties}>
      <div className="yuujinchou-seal-instrument">
        <Armillary halo={`${id}-halo`} attempt={lineKey} />
      </div>
      <div className="yuujinchou-seal-dossier">
        <p className="yuujinchou-seal-kicker">
          <svg viewBox="-6 -6 12 12" aria-hidden="true"><path d={KICKER_STAR} /></svg>
          <span>{t.sealEyebrow}</span>
          <span className="yuujinchou-seal-no" aria-hidden="true">No. · · ·</span>
        </p>
        <h1 className="yuujinchou-seal-title" id={`${id}-title`}>{t.sealHeading}</h1>
        <p className="yuujinchou-seal-body">{t.sealBody}</p>
        <form className="yuujinchou-seal-form" action={action}>
          <div className="yuujinchou-seal-field" key={lineKey} data-error={error ? "" : undefined}>
            <div className="yuujinchou-seal-line" data-error={error ? "" : undefined}>
              <label className="sr-only" htmlFor={`${id}-password`}>{t.sealPlaceholder}</label>
              <input
                ref={input}
                className="yuujinchou-seal-input"
                id={`${id}-password`}
                name="password"
                type={reveal ? "text" : "password"}
                required
                maxLength={256}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                autoFocus={Boolean(failed) && state !== initialState}
                placeholder={t.sealPlaceholder}
                disabled={busy}
                aria-invalid={Boolean(error)}
                aria-describedby={describedBy}
                onChange={(event) => setTyped({ key: lineKey, count: [...event.currentTarget.value].length })}
              />
              <button
                className="yuujinchou-seal-peek"
                type="button"
                aria-pressed={reveal}
                aria-controls={`${id}-password`}
                aria-label={reveal ? t.sealHidePassword : t.sealShowPassword}
                title={reveal ? t.sealHidePassword : t.sealShowPassword}
                disabled={busy}
                onClick={() => {
                  setReveal(!reveal);
                  input.current?.focus();
                }}
              >
                {reveal ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
              </button>
              <button className="yuujinchou-seal-send" type="submit" disabled={busy} aria-label={busy ? t.sealUnlocking : t.sealSubmit} title={t.sealSubmit}>
                {busy ? <LoaderCircle className="yuujinchou-spin" size={18} aria-hidden="true" /> : phase === "limited" ? <Hourglass size={17} aria-hidden="true" /> : <ArrowRight size={18} aria-hidden="true" />}
              </button>
            </div>
            {/* 启封标尺：32 格，每 8 格一个旧式数字；游标跟着打了几个字滑过去，只是给手一个回应，读屏不念 */}
            <div className="yuujinchou-seal-ruler" aria-hidden="true">
              {[0, 8, 16, 24, 32].map((n) => <span key={n} style={{ "--n": n } as CSSProperties}>{n}</span>)}
              <i className="yuujinchou-seal-cursor" />
            </div>
          </div>
          {lockHint ? <p className="yuujinchou-seal-hint" id={`${id}-hint`}>{rich(t.sealHint.template, { hint: <b>{lockHint}</b> })}</p> : null}
          <p className="yuujinchou-seal-error" id={`${id}-error`} role="alert" data-tone={opened ? "ok" : undefined}>{opened ? t.sealOpened : error}</p>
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
