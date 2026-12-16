import type { ReactNode } from "react";
import Link from "./locale-provider";
import { ObservatoryRing } from "./yuujinchou-seal";
import YuujinchouPortraitStage from "./yuujinchou-portrait-stage";
import { htmlLang } from "../lib/i18n/config";
import { getLocale, getT, localize } from "../lib/i18n/server";
import { rich } from "../lib/i18n/rich";
import type { YuujinchouCharacterView, YuujinchouFallbackField, YuujinchouRosterEntry } from "../lib/yuujinchou";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./yuujinchou.css";

// 友人帐的三种“没有星可看”：没接仓库（unconfigured）、仓库里没有公开的同行者（empty）、这次没读到（error）。
// 一圈空着的观测环 + 一句话。类名必须是 yuujinchou-state：.empty-state 是站内 404（e2e navigation-panels 按它判断链接坏没坏），日常没接友人帐仓库时不能被当成 404。
export async function YuujinchouState({ kind, retryHref }: { kind: "unconfigured" | "empty" | "error"; retryHref?: string }) {
  const { yuujinchou: t } = await getT();
  const copy = {
    unconfigured: [t.unconfiguredHeading, t.unconfiguredBody],
    empty: [t.emptyHeading, t.emptyBody],
    error: [t.errorHeading, t.errorBody],
  }[kind];
  // 重试用普通 <a> 整页重新打开，确保重新读一次数据源
  const retry = kind === "error" ? await localize(retryHref ?? "/yuujinchou") : null;
  return (
    <section className="yuujinchou yuujinchou-state" data-kind={kind}>
      <div className="yuujinchou-state-sky" aria-hidden="true">
        <ObservatoryRing />
        <span className="yuujinchou-state-star" />
      </div>
      <h1>{copy[0]}</h1>
      <p>{copy[1]}</p>
      <div className="yuujinchou-state-actions">
        {retry ? <a className="btn btn-primary" href={retry}>{t.retry}</a> : null}
        <Link className="btn" href="/">{t.backHome}</Link>
      </div>
    </section>
  );
}

const nightOf = (metAt: string) => Date.parse(`${metAt}T00:00:00+08:00`);

// 观星台的静态骨架（Y06a）：观测环 + 立绘、地平线上的星座头像排、右边档案和三个标签。
// 换人、表情拨盘、Live2D、记忆碎片与回应的切换在 Y06b 的 yuujinchou-observatory.tsx 里接上，这里先把排版和两种主题定下来。
export async function YuujinchouObservatoryStatic({ view, roster }: { view: YuujinchouCharacterView; roster: YuujinchouRosterEntry[] }) {
  const [{ yuujinchou: t }, locale] = await Promise.all([getT(), getLocale()]);
  const zh = (field: YuujinchouFallbackField) => (view.fallbackFields.includes(field) ? "zh-CN" : undefined);
  const at = Math.max(0, roster.findIndex((entry) => entry.slug === view.slug));
  const exact = view.metAt && /^\d{4}-\d{2}-\d{2}$/.test(view.metAt) ? nightOf(view.metAt) : NaN;
  // 第一夜就是第 1 夜。服务端组件每次请求只渲染一次，数据层已经 await connection()，这里按请求时间算，不进任何缓存（Y06b 换成客户端观星台后在浏览器里算）
  // eslint-disable-next-line react-hooks/purity
  const nights = Number.isFinite(exact) ? Math.max(1, Math.floor((Date.now() - exact) / 86_400_000) + 1) : null;
  const origin = { owner: t.createdByOwner, friend: t.createdByFriend, "co-created": t.createdByCo }[view.origin];
  const titles = view.titles;
  const tabs: [string, string, ReactNode][] = [
    ["profile", t.tabProfile, null],
    ["memories", t.tabMemories, view.memories.length],
    ["replies", t.tabReplies, null],
  ];
  return (
    <div className="yuujinchou yuujinchou-observatory">
      <section className="yuujinchou-stage" aria-label={t.stageLabel(view.name)}>
        <ObservatoryRing turn={at} />
        <div className="yuujinchou-figure">
          {view.stage.kind === "live2d" ? (
            // eslint-disable-next-line @next/next/no-img-element -- 友人帐媒体代理的静态立绘，Y06b 在它上面淡入 Live2D
            <img src={view.stage.poster.url} alt={view.stage.poster.alt ?? view.name} width={view.stage.poster.width} height={view.stage.poster.height} draggable={false} />
          ) : (
            <YuujinchouPortraitStage imageUrl={view.stage.image.url} alt={view.stage.image.alt ?? view.name} focalPoint={view.stage.focalPoint} motion={view.stage.motion} />
          )}
        </div>
      </section>

      {roster.length > 0 ? (
        <nav className="yuujinchou-roster" aria-label={t.rosterLabel}>
          <ol>
            {roster.map((entry) => (
              <li key={entry.slug}>
                <Link href={`/yuujinchou/${encodeURIComponent(entry.slug)}`} aria-current={entry.slug === view.slug ? "page" : undefined}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- 友人帐媒体代理的头像 */}
                  <span className="yuujinchou-face"><img src={entry.avatarUrl} alt="" width={48} height={48} /></span>
                  <span className="yuujinchou-roster-name" lang={entry.fallbackLang}>{entry.name}</span>
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      <article className="yuujinchou-dossier">
        <p className="yuujinchou-kicker">
          {view.no ? <span className="yuujinchou-no">No.{view.no}</span> : null}
          <span lang={zh("worldRole")}>{view.worldRole}</span>
        </p>
        <h1 className="yuujinchou-name">
          <span lang={zh("name")}>{view.name}</span>
          {view.ruby ? <small lang="ja">{view.ruby}</small> : null}
        </h1>
        {view.aliases.length > 0 ? <p className="yuujinchou-aliases" lang={zh("aliases")}>{view.aliases.join(" · ")}</p> : null}
        <div className="yuujinchou-meta">
          <span className="yuujinchou-mark" data-origin={view.origin}>
            {view.origin === "co-created" ? (
              <svg viewBox="0 0 20 12" aria-hidden="true"><path d="M4 8 L16 4" /><circle cx="4" cy="8" r="2" /><circle cx="16" cy="4" r="2" /></svg>
            ) : (
              <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 0.5 L7.2 4.8 L11.5 6 L7.2 7.2 L6 11.5 L4.8 7.2 L0.5 6 L4.8 4.8 Z" /></svg>
            )}
            {origin}
          </span>
          {nights !== null ? (
            <span className="yuujinchou-nights">{rich(t.metNights.template, { nights: <b>{nights.toLocaleString(htmlLang(locale))}</b> })}</span>
          ) : view.metAt ? (
            <span className="yuujinchou-nights">{t.metSince(view.metAt)}</span>
          ) : null}
        </div>
        {titles.length > 0 ? (
          <ol className="yuujinchou-titles" aria-label={t.titlesLabel} lang={zh("titles")}>
            {titles.map((title, index) => (
              <li key={`${title.label}-${index}`} aria-current={index === titles.length - 1 ? "true" : undefined} title={title.note}>
                <span>{title.label}</span>
                {title.since ? <time>{title.since}</time> : null}
              </li>
            ))}
          </ol>
        ) : null}

        {/* 三个标签：静态骨架只摊开“档案”，Y06b 接上切换、记忆碎片和回应 */}
        <div className="yuujinchou-tabs" role="tablist" aria-label={view.name}>
          {tabs.map(([key, label, count]) => (
            <button key={key} type="button" role="tab" id={`yuujinchou-tab-${key}`} aria-selected={key === "profile"} aria-controls="yuujinchou-panel" tabIndex={key === "profile" ? 0 : -1}>
              {label}
              {count !== null ? <small>{count}</small> : null}
            </button>
          ))}
        </div>
        <div className="yuujinchou-panel" role="tabpanel" id="yuujinchou-panel" aria-labelledby="yuujinchou-tab-profile">
          <h2 className="yuujinchou-label">{t.firstMetHeading}</h2>
          <div className="yuujinchou-first" lang={zh("firstMet")}>
            {view.firstMet.split(/\n\s*\n/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          </div>
          {view.quotes.length > 0 ? (
            <>
              <h2 className="yuujinchou-label">{t.quotesHeading}</h2>
              <ul className="yuujinchou-quotes" lang={zh("quotes")}>
                {view.quotes.map((quote) => (
                  <li key={quote.id}>
                    <q>{quote.text}</q>
                    {quote.context ? <small>{quote.context}</small> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      </article>
    </div>
  );
}
