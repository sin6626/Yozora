"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { layoutNotebook, notebookHref, notebookSpreadKey, NOTEBOOK_CONTENTS_ROWS, type NotebookPage, type NotebookProfile, type NotebookTextFit } from "../lib/notebook";
import { rich } from "../lib/i18n/rich";
import ImageLightbox from "./image-lightbox";
import Link, { useT } from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookPrint, { type NotebookPrintImage } from "./notebook-print";
import { PageTurner, type InAir } from "./notebook-turner";
import { peelPaper, type Peel } from "./notebook-peel";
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

// since：第一条是哪天写的（按页面语言写好的日期）
type BookProps = { entries: NotebookBookEntry[]; profile?: NotebookProfile; since?: string; openId?: string };

type GoTo = (id: string) => (event: MouseEvent) => void;

// 整个网页打开期间只演一次“合着的本子自己翻开”，站内走开再回来直接摊着
let openedBefore = false;

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// 每写一条贴一颗小星星：一行 11 颗，贴得不太齐。画成一条路径，翻页时这页要抄几十份，节点越少越好
// ponytail: 最多画三行（33 颗），再多只有旁边的数字接着涨；记录多到要换画法时再说
const STAR_ROW = 11;
function stars(count: number) {
  return Array.from({ length: Math.min(count, STAR_ROW * 3) }, (_, i) => {
    const wobble = (n: number) => Math.sin(i * 12.9898 + n * 78.233) * 43758.5453 % 1; // -1..1，同一颗每次都一样
    const [cx, cy, turn] = [(i % STAR_ROW) * 24 + 12 + wobble(1) * 2, Math.floor(i / STAR_ROW) * 24 + 12 + wobble(2) * 2, wobble(3) * 0.5];
    // 取一位小数：服务端和浏览器算出来的末位可能不一样
    return `M${Array.from({ length: 10 }, (_, k) => [cx + Math.sin(turn + k * Math.PI / 5) * (k % 2 ? 4.2 : 9.5), cy - Math.cos(turn + k * Math.PI / 5) * (k % 2 ? 4.2 : 9.5)].map((v) => v.toFixed(1)).join(" ")).join("L")}Z`;
  }).join("");
}

// 封面内侧（手机上是目录页的页头）：这本子是谁的、捡到还给谁、里面记什么、主人的照片，从哪天写起、写了几条。缺哪样就不写哪样
function Owner({ profile, entries, since }: { profile?: NotebookProfile; entries: NotebookBookEntry[]; since?: string }) {
  const t = useT().notebook;
  const rows = Math.ceil(Math.min(entries.length, STAR_ROW * 3) / STAR_ROW);
  return (
    <div className="notebook-owner">
      <div className="notebook-owner-words">
        <p className="notebook-owner-name">
          {profile ? rich(t.owner, {
            name: (
              <b lang="zh-CN">
                {profile.name}
                <svg viewBox="0 0 200 12" preserveAspectRatio="none" aria-hidden="true"><path d="M3 8c30-5 62-6 96-4 34 2 66 1 98-3" /></svg>
              </b>
            ),
          }, (part) => <small>{part}</small>) : <b>{t.title}</b>}
        </p>
        {profile?.handle && <p className="notebook-owner-found">{rich(t.found, { handle: <span>{profile.handle}</span> })}</p>}
        {profile?.bio && <p className="notebook-owner-bio" lang="zh-CN">{profile.bio}</p>}
      </div>
      {profile?.avatar && <span className="notebook-owner-photo"><NotebookAvatar avatar={profile.avatar} name="" className="notebook-owner-avatar" /></span>}
      {since && (
        <p className="notebook-owner-since">
          <svg viewBox={`0 0 ${Math.min(entries.length, STAR_ROW) * 24} ${rows * 24}`} style={{ "--rows": rows } as CSSProperties} aria-hidden="true"><path d={stars(entries.length)} /></svg>
          {t.since(since, entries.length)}
        </p>
      )}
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

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// 捏纸的地方（两边的页边空白）：鼠标靠近，纸边先翘起来；按住拖，纸边跟着手走。键盘和读屏用翻页按钮，这里不念
function Grip({ turner, spread, forward, onTurn }: { turner: RefObject<PageTurner | null>; spread: number; forward: boolean; onTurn: () => void }) {
  const fromFold = (event: PointerEvent) => {
    const { left, width } = event.currentTarget.parentElement!.getBoundingClientRect();
    return event.clientX - left - width / 2;
  };
  const peek = (event: PointerEvent) => event.pointerType !== "touch" && !calm() && turner.current?.peek(spread, forward);
  return (
    <div
      className="notebook-grip"
      data-side={forward ? "right" : "left"}
      aria-hidden="true"
      onPointerEnter={peek}
      onPointerLeave={() => turner.current?.rest()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // 上一张还在空中、或者不要动画：捏不住纸，就当按了翻页按钮
        if (calm() || !turner.current?.grab(spread, forward, fromFold(event), event.timeStamp)) return onTurn();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        peek(event); // 翻过去以后鼠标还停在页边：一动，下一张的纸边也翘起来
        turner.current?.move(fromFold(event), event.timeStamp);
      }}
      onPointerUp={() => turner.current?.drop()}
      onPointerCancel={() => turner.current?.drop()}
      // 拖着时切到别的窗口再松手，这边收不到松开；回来一动鼠标浏览器就收走指针，这时把纸放下，不然它一直悬在半空
      onLostPointerCapture={() => turner.current?.drop()}
    />
  );
}

// 摊开的一本（宽屏）。左右两页是两个普通元素；翻动的纸由 notebook-turner.ts 从这些页面克隆出来画
function Spreads({ entries, profile, since, openId }: BookProps) {
  const { notebook: t } = useT();
  const [fits, setFits] = useState<Record<string, NotebookTextFit>>({});
  const pages = layoutNotebook(entries, fits);
  const lastId = openId ?? entries.at(-1)?.id;
  const startKey = lastId ? `text:${lastId}:0` : "inside";
  const [opening, setOpening] = useState(!openedBefore);
  // 记住的是停在哪张纸上，不是页码：字体到了重新分页、有了新的一条、第一张图贴到字下面时还停在原处。
  // 翻到某一条时记那一条的第一页（它可能在右页：前面贴了图少一页，左右就换了）；一张张翻时记左页
  const [leftKey, setLeftKey] = useState(opening ? "inside" : startKey);
  const [air, setAir] = useState<InAir>(null);
  const book = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const turner = useRef<PageTurner>(null);

  // 第一张图贴到字下面以后没有自己那页了：原来停在那页的，停到贴着它的那页
  const spreadOf = (key: string) => Math.max(0, Math.floor(pages.findIndex((page) => page.key === key || (page.kind === "text" && page.image === 0 && key === `image:${entries[page.entry].id}:0`)) / 2));
  const spread = spreadOf(leftKey);
  const lastSpread = pages.length / 2 - 1;

  const turn = (to: number, key?: string) => {
    if (to === spread || to < 0 || to > lastSpread) return;
    // 点的目录条目会跟着旧页一起消失，先把焦点交给本子，键盘还能接着翻
    const active = document.activeElement;
    if (active?.closest(".notebook-page")) book.current?.focus({ preventScroll: true });
    setLeftKey(key ?? notebookSpreadKey(pages, to));
    if (!calm()) turner.current?.turn(spread, to);
    // 跟着纸走的索引贴这会儿藏着，焦点也交给本子
    if (active?.matches(".notebook-tab") && !active.checkVisibility({ visibilityProperty: true })) book.current?.focus({ preventScroll: true });
  };
  const goTo: GoTo = (id) => (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    turn(spreadOf(`text:${id}:0`), `text:${id}:0`);
  };
  // 给只建一次的翻页器和计时器用：总是调到最新的那一份
  const latestRef = useRef({ land: (to: number) => setLeftKey(notebookSpreadKey(pages, to)), open: () => {} });
  useEffect(() => {
    latestRef.current = { land: (to) => setLeftKey(notebookSpreadKey(pages, to)), open: () => turn(spreadOf(startKey), startKey) };
  });
  // 量完字重新分页了（字体到了、第一张图贴过去）：空中的纸是按旧的面数拿起来的，直接放下，露出新排的这两页。
  // 放下要 flushSync，effect 里不能同步调，挪到微任务
  const layout = pages.map((page) => page.key).join();
  useEffect(() => queueMicrotask(() => turner.current?.clear()), [layout]);

  useEffect(() => {
    const root = scene.current!;
    const made = new PageTurner(root.querySelector<HTMLElement>(".notebook-air")!, {
      page: (at, side) => root.querySelector<HTMLElement>(`:scope > [data-page="${at * 2 + (side === "left" ? 0 : 1)}"]`),
      tabs: (a, b) => [...root.querySelectorAll<HTMLElement>(":scope > nav > .notebook-tab")].filter((tab) => Number(tab.dataset.to) >= a && Number(tab.dataset.to) < b),
      sync: (next) => flushSync(() => setAir(next)),
      land: (to) => latestRef.current.land(to),
    });
    turner.current = made;
    const stop = () => made.clear();
    window.addEventListener("resize", stop);
    return () => {
      window.removeEventListener("resize", stop);
      made.destroy();
      setAir(null);
      turner.current = null;
    };
  }, []);

  // 量每条的字：隐藏的一份按同样的纸排成多栏，有几栏就是几页；最后一栏写到第几行，下面空着的地方够大就把第一张图贴过来
  useEffect(() => {
    const root = measure.current;
    if (!root) return;
    const range = document.createRange();
    const count = () => {
      if (!root.clientWidth) return;
      const next: Record<string, NotebookTextFit> = Object.fromEntries([...root.children].map((sheet) => {
        const flow = sheet.firstElementChild as HTMLElement;
        const style = getComputedStyle(flow);
        const line = parseFloat(style.lineHeight);
        const gap = parseFloat(style.columnGap);
        // 栏宽取不取整的那个：长文字有好几栏时，取整的栏宽一栏差零点几像素，攒到最后一栏会认错栏
        const box = flow.getBoundingClientRect();
        const step = box.width + gap;
        const parts = Math.max(1, Math.round((flow.scrollWidth + gap) / step));
        // 多栏时 scrollHeight 总是一页高，只能一行一行看字落在哪一栏、下沿多低
        const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
        let bottom = 0;
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          range.selectNodeContents(text);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0 && rect.left - box.left > (parts - 1) * step - gap / 2) bottom = Math.max(bottom, rect.bottom - box.top);
          }
        }
        // 每行字都坐在一格横线里（字比行矮，下沿在格子里偏下）：下沿落在第几格，就是写了几行
        const lines = Math.max(0, Math.ceil(bottom / line - 0.25));
        return [(sheet as HTMLElement).dataset.id!, { parts, lines, rows: Math.floor(flow.clientHeight / line), line }];
      }));
      setFits((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    const observer = new ResizeObserver(count);
    observer.observe(root);
    document.fonts.addEventListener("loadingdone", count);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", count);
    };
  }, [entries]);

  // 进来时：封面自己翻开（纯 CSS，脚本没到也会开），开到一半时里面的纸跟着翻到最新一页。
  // 水合可能比封面晚，所以按封面动画走到哪儿来算还要等多久
  useEffect(() => {
    if (!opening) return;
    const cover = scene.current!.querySelector(".notebook-cover")!.getAnimations()[0];
    const { delay = 0, duration = 0 } = (cover?.effect?.getTiming() ?? {}) as { delay?: number; duration?: number };
    const passed = Number(cover?.currentTime ?? 0);
    const riffle = setTimeout(() => latestRef.current.open(), Math.max(0, delay + duration * 0.42 - passed));
    const done = setTimeout(() => {
      openedBefore = true;
      setOpening(false);
    }, Math.max(0, delay + duration - passed));
    return () => {
      clearTimeout(riffle);
      clearTimeout(done);
    };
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

  const firstPage = pages.findIndex((page) => page.kind === "text" || page.kind === "unwritten");
  const latest = entries.length ? spreadOf(`text:${entries.at(-1)!.id}:0`) : 0;
  const comic = entries.findLast((entry) => entry.comic);
  const comicSpread = comic ? spreadOf(`text:${comic.id}:0`) : latest;
  const tabs = [
    { label: t.contents, to: 0, key: "inside" },
    ...(comicSpread === latest ? [] : [{ label: t.comic, to: comicSpread, key: `text:${comic!.id}:0` }]),
    ...(latest > 0 ? [{ label: t.latest, to: latest, key: `text:${entries.at(-1)!.id}:0` }] : []),
  ];
  // 看得见的是这两页；前后各一面、索引贴指的那几面、正在翻的也放进页面（藏着），图先读好，翻过去不会空一下
  const [leftAt, rightAt] = [air?.left ?? spread, air?.right ?? spread];
  const mounted = new Set([spread - 1, spread, spread + 1, leftAt, rightAt, ...(air?.spreads ?? []), ...tabs.map((tab) => tab.to), spreadOf(startKey)]);

  const content = (page: NotebookPage): ReactNode => {
    switch (page.kind) {
      case "inside":
        return <Owner profile={profile} entries={entries} since={since} />;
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
          // ponytail: 续页是同一段文字挪到下一栏，读屏只念第一页那份；续页里的链接键盘也能到。
          // 贴在字下面的图不在这一栏里：读屏念得到、键盘点得到
          <>
            <div className="notebook-sheet" aria-hidden={page.part > 0 || undefined}>
              <div className="notebook-flow" style={{ "--part": page.part } as CSSProperties}><Writing entry={entry} /></div>
            </div>
            {page.image === 0 && (
              <div className="notebook-inline" style={{ "--lines": fits[entry.id]?.lines ?? 0 } as CSSProperties}>
                <NotebookPrint image={entry.images[0]} loose={entry.images.length === 1} />
              </div>
            )}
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

  return (
    <div className="notebook-book-stage" data-opening={opening ? "" : undefined}>
      <ImageLightbox itemSelector=".notebook-print" groupSelector=".notebook-page" lift>
        <div className="notebook-book" ref={book} tabIndex={-1} role="group" aria-label={t.title} data-no-well>
          <div className="notebook-scene" ref={scene}>
            <div className="notebook-board" data-side="left" />
            <div className="notebook-board" data-side="right" />
            <nav aria-label={t.tabs}>
              {tabs.map((tab, index) => (
                <button
                  key={tab.label}
                  type="button"
                  className="notebook-tab"
                  data-to={tab.to}
                  data-tone={index}
                  data-side={tab.to < leftAt ? "left" : "right"}
                  aria-current={tab.to === spread || undefined}
                  // 粘在空中那张纸上的，这会儿跟着纸走
                  style={{ "--row": index, visibility: tab.to >= leftAt && tab.to < rightAt ? "hidden" : undefined } as CSSProperties}
                  onClick={() => turn(tab.to, tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
            {pages.map((page, index) => {
              const at = Math.floor(index / 2);
              return mounted.has(at) && (
                <section
                  key={page.key}
                  className="notebook-page"
                  data-page={index}
                  data-side={index % 2 === 0 ? "left" : "right"}
                  data-kind={page.kind}
                  data-motion={at === (index % 2 === 0 ? leftAt : rightAt) ? undefined : "hidden"}
                  data-first={opening && at === spreadOf(startKey) ? "" : undefined}
                >
                  {content(page)}
                  {index >= firstPage && <span className="notebook-number">{number(index)}</span>}
                </section>
              );
            })}
            {spread > 0 && !opening && <Grip turner={turner} spread={spread} forward={false} onTurn={() => turn(spread - 1)} />}
            {spread < lastSpread && !opening && <Grip turner={turner} spread={spread} forward onTurn={() => turn(spread + 1)} />}
            <div className="notebook-air" />
            {opening && (
              <div className="notebook-cover" aria-hidden="true">
                <svg viewBox="0 0 100 96"><path d="M50 5 62.5 34.5 94.5 37.3 70.2 58.3 77.5 89.6 50 73 22.5 89.6 29.8 58.3 5.5 37.3 37.5 34.5Z" /></svg>
              </div>
            )}
          </div>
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

// 手机和窄屏：一条记录就是一张长页，横着划就翻
function Paper({ entries, profile, since, openId }: BookProps) {
  const { notebook: t } = useT();
  const [id, setId] = useState(openId ?? entries.at(-1)?.id);
  const paper = useRef<HTMLDivElement>(null);
  const peel = useRef<Peel>(null);
  const swipe = useRef<{ x: number; y: number; on: boolean } | null>(null);
  const index = entries.findIndex((entry) => entry.id === id); // -1 是目录
  const entry = entries[index];

  // 换成第 next 条（-1 是目录），返回盖在上面的那张正在翻的纸
  const start = useCallback((next: number) => {
    if (next === index || next < -1 || next >= entries.length || (peel.current && !peel.current.skip())) return null;
    const show = (to: number) => flushSync(() => setId(entries[to]?.id));
    if (calm()) {
      show(next);
      paper.current!.scrollIntoView({ block: "start" });
      return null;
    }
    peel.current = peelPaper(paper.current!, next > index, (back) => show(back ? index : next), () => { peel.current = null; });
    return peel.current;
  }, [entries, index]);
  const show = (next: number) => start(next)?.finish(true);
  const goTo: GoTo = (next) => (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    show(entries.findIndex((item) => item.id === next));
  };
  useEffect(() => () => peel.current?.remove(), []);

  const end = () => {
    if (swipe.current?.on) peel.current?.release();
    swipe.current = null;
  };

  return (
    <>
    <div
      className="notebook-paper"
      ref={paper}
      onPointerDown={(event) => { swipe.current = event.pointerType === "mouse" || peel.current ? null : { x: event.clientX, y: event.clientY, on: false }; }}
      onPointerMove={(event) => {
        const from = swipe.current;
        if (!from) return;
        const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
        if (!from.on) {
          if (Math.hypot(dx, dy) < 10) return;
          if (Math.abs(dy) > Math.abs(dx) || !start(index + (dx < 0 ? 1 : -1))) {
            swipe.current = null;
            return;
          }
          from.on = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        peel.current?.follow(event.clientX, from.x, event.timeStamp);
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <ImageLightbox itemSelector=".notebook-print" groupSelector=".notebook-paper" lift>
        <article className="notebook-leaf" data-no-well>
          {entry ? (
            <>
              <Writing entry={entry} />
              {entry.images.map((image) => <NotebookPrint key={image.src} image={image} loose={entry.images.length === 1} lazy />)}
              <p className="notebook-foot"><NotebookCopyLink id={entry.id} /><Tags tags={entry.tags} /></p>
            </>
          ) : (
            <>
              <Owner profile={profile} entries={entries} since={since} />
              <Contents entries={entries} goTo={goTo} />
              <p className="notebook-foot"><a href="/notebook/feed.xml">{t.rss}</a></p>
            </>
          )}
        </article>
      </ImageLightbox>
    </div>
    {/* 固定在屏幕底部：页面长短、滚到哪儿，按钮都在同一个位置 */}
    <nav className="notebook-bar" aria-label={t.title}>
      <button type="button" disabled={index < 0} onClick={() => show(index - 1)}>{t.older}</button>
      <button type="button" aria-current={index < 0 ? "page" : undefined} onClick={() => show(-1)}>{t.contents}</button>
      <button type="button" disabled={index === entries.length - 1} onClick={() => show(index + 1)}>{t.newer}</button>
    </nav>
    </>
  );
}

export default function NotebookBook(props: BookProps) {
  return (
    <div className="notebook">
      <Spreads {...props} />
      <Paper {...props} />
    </div>
  );
}
