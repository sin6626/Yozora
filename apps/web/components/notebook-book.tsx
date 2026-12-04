"use client";

import { useEffect, useRef, useState, type AnimationEvent, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { layoutNotebook, notebookHref, NOTEBOOK_CONTENTS_ROWS, type NotebookPage, type NotebookProfile } from "../lib/notebook";
import { rich } from "../lib/i18n/rich";
import ImageLightbox from "./image-lightbox";
import Link, { useT } from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookPrint, { type NotebookPrintImage } from "./notebook-print";
import "@chinese-fonts/xiaolai/dist/Xiaolai/result.css";
import "./notebook.css";

export type NotebookBookEntry = {
  id: string;
  title: string;
  publishedAt: string;
  date: string;
  shortDate: string;
  time: string;
  tags: string[];
  comic: boolean;
  images: NotebookPrintImage[];
  body: ReactNode;
};

type GoTo = (id: string) => (event: MouseEvent) => void;

// 整个网页打开期间只演一次“合着的本子自己翻开”，站内走开再回来直接摊着
let openedBefore = false;

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function Owner({ profile }: { profile?: NotebookProfile }) {
  const t = useT().notebook;
  return (
    <div className="notebook-owner">
      {profile?.avatar && <NotebookAvatar avatar={profile.avatar} name="" className="notebook-owner-avatar" />}
      <p>{profile ? rich(t.owner, { name: <b lang="zh-CN">{profile.name}</b> }) : <b>{t.title}</b>}</p>
    </div>
  );
}

function Contents({ entries, goTo }: { entries: NotebookBookEntry[]; goTo: GoTo }) {
  const t = useT().notebook;
  return (
    <>
      <h2 className="notebook-date">{t.contents}</h2>
      {entries.length === 0 && <p>{t.empty}</p>}
      <ol className="notebook-contents">
        {entries.map((entry) => (
          <li key={entry.id}>
            <Link href={notebookHref(entry.id)} onClick={goTo(entry.id)}>
              <time dateTime={entry.publishedAt}>{entry.shortDate}</time>
              <span lang="zh-CN">{entry.title}</span>
            </Link>
          </li>
        ))}
      </ol>
    </>
  );
}

function Writing({ entry }: { entry: NotebookBookEntry }) {
  return (
    <>
      <h2 className="notebook-date">
        <time dateTime={entry.publishedAt}>{entry.date} <small>{entry.time}</small></time>
      </h2>
      {entry.body}
    </>
  );
}

const Tags = ({ tags }: { tags: string[] }) => <span className="notebook-tags" lang="zh-CN">{tags.map((tag) => `#${tag}`).join(" ")}</span>;

// 摊开的一本（宽屏）。左右两页是两个普通元素；翻页时旧页和新页各自绕中缝转半圈，转过 90 度就看不见旧页、看见新页（样式见 notebook.css）
function Spreads({ entries, profile, openId }: { entries: NotebookBookEntry[]; profile?: NotebookProfile; openId?: string }) {
  const { notebook: t } = useT();
  const [textParts, setTextParts] = useState<Record<string, number>>({});
  const pages = layoutNotebook(entries, textParts);
  const lastId = openId ?? entries.at(-1)?.id;
  // 记住的是左页那张纸，不是页码：字体到了重新分页、有了新的一条时还停在原处
  const [leftKey, setLeftKey] = useState(lastId ? `text:${lastId}:0` : "inside");
  const [turningFrom, setTurningFrom] = useState<number | null>(null);
  const [opening, setOpening] = useState(!openedBefore);
  const book = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);

  const spreadOf = (key: string) => Math.max(0, Math.floor(pages.findIndex((page) => page.key === key) / 2));
  const spread = spreadOf(leftKey);
  const lastSpread = pages.length / 2 - 1;

  const turn = (to: number) => {
    if (to === spread || to < 0 || to > lastSpread || opening) return;
    // 点的目录条目会跟着旧页一起消失，先把焦点交给本子，键盘还能接着翻
    if (document.activeElement?.closest(".notebook-page")) book.current?.focus({ preventScroll: true });
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setTurningFrom(spread);
    setLeftKey(pages[to * 2].key);
  };
  const goTo: GoTo = (id) => (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    turn(spreadOf(`text:${id}:0`));
  };

  // 量每条的字要占几页：隐藏的一份按同样的纸排成多栏，有几栏就是几页
  useEffect(() => {
    const root = measure.current;
    if (!root) return;
    const count = () => {
      if (!root.clientWidth) return;
      setTextParts((current) => {
        const next = Object.fromEntries([...root.children].map((sheet) => {
          const flow = sheet.firstElementChild!;
          const gap = parseFloat(getComputedStyle(flow).columnGap);
          return [(sheet as HTMLElement).dataset.id!, Math.max(1, Math.round((flow.scrollWidth + gap) / (flow.clientWidth + gap)))];
        }));
        return Object.keys(next).every((id) => next[id] === (current[id] ?? 1)) ? current : next;
      });
    };
    const observer = new ResizeObserver(count);
    observer.observe(root);
    document.fonts.addEventListener("loadingdone", count);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", count);
    };
  }, [entries]);

  // 打开动画是纯 CSS，可能在水合之前就播完了，所以等动画对象而不是等事件
  useEffect(() => {
    if (!opening) return;
    let left = false;
    const cover = book.current?.querySelector(".notebook-cover");
    Promise.all(cover?.getAnimations().map((animation) => animation.finished) ?? []).then(
      () => { if (!left) { openedBefore = true; setOpening(false); } },
      () => {}, // 没播完就走开了：下次再播
    );
    return () => { left = true; };
  }, [opening]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step || event.altKey || event.metaKey || event.ctrlKey || !book.current?.offsetParent) return;
      if ((event.target as Element).closest?.("[role=dialog], [role=menu], input, textarea")) return;
      turn(spread + step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const forward = turningFrom !== null && spread > turningFrom;
  // 前后各一面提前放进页面（藏着），图先读好，翻过去不会空一下
  const mounted = new Set([spread - 1, spread, spread + 1, ...(turningFrom === null ? [] : [turningFrom])]);
  const firstPage = pages.findIndex((page) => page.kind === "text" || page.kind === "unwritten");
  const motion = (index: number) => {
    const at = Math.floor(index / 2);
    if (at === spread) return turningFrom !== null && (index % 2 === 0) === forward ? "in" : undefined;
    if (at === turningFrom) return (index % 2 === 1) === forward ? "out" : undefined;
    return "hidden";
  };

  const content = (page: NotebookPage): ReactNode => {
    switch (page.kind) {
      case "inside":
        return <Owner profile={profile} />;
      case "contents":
        return (
          <>
            <div className="notebook-sheet"><Contents entries={entries.slice(page.from, page.from + NOTEBOOK_CONTENTS_ROWS)} goTo={goTo} /></div>
            <p className="notebook-foot"><a href="/notebook/feed.xml">{t.rss}</a></p>
          </>
        );
      case "text": {
        const entry = entries[page.entry];
        return (
          // ponytail: 续页是同一段文字挪到下一栏，读屏只念第一页那份；续页里的链接键盘也能到
          <>
            <div className="notebook-sheet" aria-hidden={page.part > 0 || undefined}>
              <div className="notebook-flow" style={{ "--part": page.part } as CSSProperties}><Writing entry={entry} /></div>
            </div>
            {page.part === 0 && <p className="notebook-foot"><NotebookCopyLink id={entry.id} /><Tags tags={entry.tags} /></p>}
          </>
        );
      }
      case "image": {
        const { images } = entries[page.entry];
        return <div className="notebook-sheet"><NotebookPrint image={images[page.image]} loose={images.length === 1} /></div>;
      }
      case "unwritten":
        return <p className="notebook-unwritten">{entries.length > 0 && t.unwritten}</p>;
      case "blank":
        return null;
      default:
        return page satisfies never;
    }
  };

  const number = (index: number) => index - firstPage + 1;
  const latest = lastId ? spreadOf(`text:${entries.at(-1)!.id}:0`) : 0;
  const comic = entries.findLast((entry) => entry.comic);
  const comicSpread = comic ? spreadOf(`text:${comic.id}:0`) : latest;
  const tabs = [
    { label: t.contents, to: 0 },
    ...(comicSpread === latest ? [] : [{ label: t.comic, to: comicSpread }]),
    ...(latest > 0 ? [{ label: t.latest, to: latest }] : []),
  ];

  return (
    <div className="notebook-book-stage" data-opening={opening ? "" : undefined}>
      <ImageLightbox itemSelector=".notebook-print" groupSelector=".notebook-page">
        <div className="notebook-book" ref={book} tabIndex={-1} role="group" aria-label={t.title}>
          <div className="notebook-board" data-side="left" />
          <div className="notebook-board" data-side="right" />
          <div className="notebook-edge" data-side="left" style={{ "--sheets": spread + 1 } as CSSProperties} />
          <div className="notebook-edge" data-side="right" style={{ "--sheets": lastSpread - spread + 1 } as CSSProperties} />
          <nav aria-label={t.tabs}>
            {tabs.map((tab, index) => (
              <button key={tab.label} type="button" className="notebook-tab" data-side={tab.to < spread ? "left" : "right"} aria-current={tab.to === spread || undefined} style={{ "--row": index } as CSSProperties} onClick={() => turn(tab.to)}>
                {tab.label}
              </button>
            ))}
          </nav>
          {pages.map((page, index) => mounted.has(Math.floor(index / 2)) && (
            <section
              key={page.key}
              className="notebook-page"
              data-side={index % 2 === 0 ? "left" : "right"}
              data-kind={page.kind}
              data-motion={motion(index)}
              onAnimationEnd={(event: AnimationEvent) => event.target === event.currentTarget && event.animationName.startsWith("notebook-turn") && setTurningFrom(null)}
            >
              {content(page)}
              {index >= firstPage && <span className="notebook-number">{number(index)}</span>}
            </section>
          ))}
          {opening && (
            <div className="notebook-cover" aria-hidden="true">
              <svg viewBox="0 0 100 96"><path d="M50 5 62.5 34.5 94.5 37.3 70.2 58.3 77.5 89.6 50 73 22.5 89.6 29.8 58.3 5.5 37.3 37.5 34.5Z" /></svg>
            </div>
          )}
        </div>
      </ImageLightbox>
      <div className="notebook-turner">
        <button type="button" disabled={spread === 0} onClick={() => turn(spread - 1)}>{t.older}</button>
        <span aria-live="polite">{spread * 2 < firstPage ? t.contents : t.pages(number(spread * 2), number(spread * 2 + 1))}</span>
        <button type="button" disabled={spread === lastSpread} onClick={() => turn(spread + 1)}>{t.newer}</button>
      </div>
      <div className="notebook-measure" ref={measure} aria-hidden="true" inert>
        {entries.map((entry) => (
          <div key={entry.id} data-id={entry.id} className="notebook-sheet"><div className="notebook-flow"><Writing entry={entry} /></div></div>
        ))}
      </div>
    </div>
  );
}

// 手机和窄屏：一条记录就是一张长页
function Paper({ entries, profile, openId }: { entries: NotebookBookEntry[]; profile?: NotebookProfile; openId?: string }) {
  const { notebook: t } = useT();
  const indexOf = (id?: string) => entries.findIndex((entry) => entry.id === id);
  const [id, setId] = useState(openId ?? entries.at(-1)?.id);
  const top = useRef<HTMLDivElement>(null);
  const index = indexOf(id); // -1 是目录
  const entry = entries[index];
  const show = (next?: string) => {
    setId(next);
    top.current?.scrollIntoView({ block: "start" });
  };
  const goTo: GoTo = (next) => (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    show(next);
  };
  return (
    <div className="notebook-paper" ref={top}>
      <ImageLightbox itemSelector=".notebook-print" groupSelector=".notebook-paper">
        <article className="notebook-leaf">
          {entry ? (
            <>
              <Writing entry={entry} />
              {entry.images.map((image) => <NotebookPrint key={image.src} image={image} loose={entry.images.length === 1} lazy />)}
              <p className="notebook-foot"><NotebookCopyLink id={entry.id} /><Tags tags={entry.tags} /></p>
            </>
          ) : (
            <>
              <Owner profile={profile} />
              <Contents entries={entries} goTo={goTo} />
              <p className="notebook-foot"><a href="/notebook/feed.xml">{t.rss}</a></p>
            </>
          )}
        </article>
      </ImageLightbox>
      <div className="notebook-turner">
        <button type="button" disabled={index < 0} onClick={() => show(entries[index - 1]?.id)}>{t.older}</button>
        <button type="button" disabled={index < 0} onClick={() => show()}>{t.contents}</button>
        <button type="button" disabled={index === entries.length - 1} onClick={() => show(entries[index + 1].id)}>{t.newer}</button>
      </div>
    </div>
  );
}

export default function NotebookBook(props: { entries: NotebookBookEntry[]; profile?: NotebookProfile; openId?: string }) {
  return (
    <div className="notebook">
      <Spreads {...props} />
      <Paper {...props} />
    </div>
  );
}
