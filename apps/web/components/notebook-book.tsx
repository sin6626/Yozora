"use client";

import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { layoutNotebook, layoutNotebookPhone, notebookHref, notebookSpreadKey, NOTEBOOK_CONTENTS_ROWS, NOTEBOOK_PHONE_CONTENTS, type NotebookPage, type NotebookProfile, type NotebookTextFit } from "../lib/notebook";
import { rich } from "../lib/i18n/rich";
import ImageLightbox from "./image-lightbox";
import Link, { useT } from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookPrint, { type NotebookPrintImage } from "./notebook-print";
import { PageTurner, type InAir } from "./notebook-turner";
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
      onPointerUp={(event) => turner.current?.drop(event.timeStamp)}
      onPointerCancel={(event) => turner.current?.drop(event.timeStamp)}
      // 拖着时切到别的窗口再松手，这边收不到松开；回来一动鼠标浏览器就收走指针，这时把纸放下，不然它一直悬在半空
      onLostPointerCapture={(event) => turner.current?.drop(event.timeStamp)}
    />
  );
}

// 量每条的字：隐藏的一份按同样的纸排成多栏，有几栏就是几页；最后一栏写到第几行，下面空着的地方够大就把第一张图贴过来。
// root 下每个带 data-id 的孩子是一张纸，里面的 .notebook-flow 就是要量的字（摊开的本子和手机各量各的）
function useTextFits(measure: RefObject<HTMLDivElement | null>, entries: readonly NotebookBookEntry[]) {
  const [fits, setFits] = useState<Record<string, NotebookTextFit>>({});
  useEffect(() => {
    const root = measure.current;
    if (!root) return;
    const range = document.createRange();
    const count = () => {
      if (!root.clientWidth) return;
      const next: Record<string, NotebookTextFit> = Object.fromEntries([...root.children].flatMap((sheet) => {
        const flow = sheet.querySelector<HTMLElement>(".notebook-flow");
        if (!flow) return [];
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
        return [[(sheet as HTMLElement).dataset.id!, { parts, lines, rows: Math.floor(flow.clientHeight / line), line }]];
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
  }, [measure, entries]);
  return fits;
}

// 摊开的一本（宽屏）。左右两页是两个普通元素；翻动的纸由 notebook-turner.ts 从这些页面克隆出来画
function Spreads({ entries, profile, since, openId }: BookProps) {
  const { notebook: t } = useT();
  const measure = useRef<HTMLDivElement>(null);
  const fits = useTextFits(measure, entries);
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
    // 本子变了大小，空中的纸是按旧尺寸抄的，放下。只盯本子自己：手机地址栏一收一放也会来 resize 事件，本子并没有变
    const resized = new ResizeObserver(() => made.clear());
    resized.observe(root);
    return () => {
      resized.disconnect();
      made.destroy();
      setAir(null);
      turner.current = null;
    };
  }, []);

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

// 手机和窄屏：一屏一页，横着划翻页。翻页器和摊开的本子是同一个，连着翻时几张纸接连翻过去；
// 每页只有一面，书脊在纸的左边，翻过书脊的部分裁掉。索引贴长在本子底边，往下滚还是页脚
function Pages({ entries, profile, since, openId }: BookProps) {
  const { notebook: t } = useT();
  const measure = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const turner = useRef<PageTurner>(null);
  const swipe = useRef<{ id: number; x: number; y: number; time: number; on: boolean } | null>(null);
  const fits = useTextFits(measure, entries);
  const pages = layoutNotebookPhone(entries, fits);
  const startId = openId ?? entries.at(-1)?.id;
  // 记停在哪张纸上，不是页码：量完字重新分页、第一张图贴到字下面以后还停在原处
  const [key, setKey] = useState(startId ? `text:${startId}:0` : "contents:0");
  const [air, setAir] = useState<InAir>(null);
  const indexOf = (target: string) => Math.max(0, pages.findIndex((page) => page.key === target || (page.kind === "text" && page.image === 0 && target === `image:${entries[page.entry].id}:0`)));
  const at = indexOf(key);
  const last = pages.length - 1;
  const shown = air?.right ?? at;
  const entryOf = (page: NotebookPage | undefined) => (page?.kind === "text" || page?.kind === "image" ? page.entry : -1);

  const turn = (to: number) => {
    if (to === at || to < 0 || to > last) return;
    setKey(pages[to].key);
    if (!calm()) turner.current?.turn(at, to);
  };
  const goTo: GoTo = (id) => (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    turn(indexOf(`text:${id}:0`));
  };
  const latestRef = useRef({ land: (to: number) => setKey(pages[Math.min(Math.max(to, 0), last)].key) });
  useEffect(() => {
    latestRef.current = { land: (to) => setKey(pages[Math.min(Math.max(to, 0), last)].key) };
  });
  const layout = pages.map((page) => page.key).join();
  useEffect(() => queueMicrotask(() => turner.current?.clear()), [layout]);

  useEffect(() => {
    const root = stage.current!;
    const made = new PageTurner(root.querySelector<HTMLElement>(".notebook-air")!, {
      page: (index, side) => (side === "right" ? root.querySelector<HTMLElement>(`:scope > [data-page="${index}"]`) : null),
      tabs: () => [],
      sync: (next) => flushSync(() => setAir(next)),
      land: (to) => latestRef.current.land(to),
    });
    turner.current = made;
    // 本子变了大小，空中的纸是按旧尺寸抄的，放下。只盯本子自己：手机地址栏一收一放也会来 resize 事件，本子并没有变
    const resized = new ResizeObserver(() => made.clear());
    resized.observe(root);
    return () => {
      resized.disconnect();
      made.destroy();
      setAir(null);
      turner.current = null;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step || event.altKey || event.metaKey || event.ctrlKey || !stage.current?.offsetParent) return;
      if ((event.target as Element).closest?.("[role=dialog], [role=menu], input, textarea")) return;
      turn(at + step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // 横着划：纸跟着手指走；竖着划照常滚页面。上一张还在空中接不住时，就当划了一下，直接翻
  const fromSpine = (x: number) => x - stage.current!.getBoundingClientRect().left - stage.current!.clientLeft;
  const release = (time: number) => {
    if (swipe.current?.on) turner.current?.drop(time, stage.current!.clientWidth / 2);
    swipe.current = null;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = swipe.current;
    if (!from || event.pointerId !== from.id) return;
    if (!from.on) {
      const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
      if (Math.hypot(dx, dy) < 10) return;
      const forward = dx < 0;
      if (Math.abs(dy) > Math.abs(dx) || (forward ? at === last : at === 0)) {
        swipe.current = null;
        return;
      }
      const x = fromSpine(from.x);
      if (calm() || !turner.current?.grab(at, forward, x, from.time, forward ? undefined : -x)) {
        swipe.current = null;
        turn(at + (forward ? 1 : -1));
        return;
      }
      from.on = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    turner.current?.move(fromSpine(event.clientX), event.timeStamp);
  };

  const label = (index: number) => {
    const page = pages[index];
    if (!page) return "";
    if (entryOf(page) >= 0 && entryOf(page) !== entryOf(pages[at])) return entries[entryOf(page)].shortDate;
    return index < at ? t.prevPage : t.nextPage;
  };
  const firstPage = pages.findIndex((page) => page.kind !== "contents");
  const contentsParts = pages.filter((page) => page.kind === "contents").length;
  // 眼前这一条的每一页也都放进页面（藏着）：四格的图一进来就先读着，连着快翻时下一张已经在纸上了
  const reading = entryOf(pages[at]);
  const mounted = new Set([at - 1, at, at + 1, shown, ...(air?.spreads ?? []), ...pages.flatMap((page, index) => (reading >= 0 && entryOf(page) === reading ? [index] : []))]);

  const content = (page: NotebookPage, index: number): ReactNode => {
    if (page.kind === "contents") {
      return (
        <>
          <div className="notebook-sheet" aria-hidden={page.from > 0 || undefined}>
            <div className="notebook-flow" style={{ "--part": page.from } as CSSProperties}>
              <Owner profile={profile} entries={entries} since={since} />
              <Contents entries={entries} goTo={goTo} />
            </div>
          </div>
          {page.from === contentsParts - 1 && <p className="notebook-foot"><a href="/notebook/feed.xml">{t.rss}</a></p>}
        </>
      );
    }
    if (page.kind !== "text" && page.kind !== "image") return null;
    const entry = entries[page.entry];
    const end = entryOf(pages[index + 1]) !== page.entry;
    return (
      <>
        {!(page.kind === "text" && page.part === 0) && <p className="notebook-phone-run" aria-hidden="true">{t.continued(entry.date)}</p>}
        {page.kind === "text" ? (
          <>
            <div className="notebook-sheet" aria-hidden={page.part > 0 || undefined}>
              <div className="notebook-flow" style={{ "--part": page.part } as CSSProperties}><Writing entry={entry} /></div>
            </div>
            {page.image === 0 && (
              <div className="notebook-inline" style={{ "--lines": fits[entry.id]?.lines ?? 0 } as CSSProperties}>
                <NotebookPrint image={entry.images[0]} loose={entry.images.length === 1} />
              </div>
            )}
          </>
        ) : (
          <div className="notebook-sheet" data-image="">
            <NotebookPrint image={entry.images[page.image]} loose={entry.images.length === 1} />
          </div>
        )}
        {end && <p className="notebook-foot"><NotebookCopyLink id={entry.id} /><Tags tags={entry.tags} /></p>}
        <span className="notebook-number">{index - firstPage + 1}</span>
      </>
    );
  };

  return (
    <div className="notebook-phone">
      <div className="notebook-phone-book" data-no-well>
        <ImageLightbox itemSelector=".notebook-print" groupSelector=".notebook-phone-page" lift>
          <div
            className="notebook-phone-stage"
            ref={stage}
            role="group"
            aria-label={t.title}
            onPointerDown={(event) => {
              swipe.current = event.pointerType === "mouse" || event.button > 0 ? null : { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, on: false };
            }}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => release(event.timeStamp)}
            onPointerCancel={(event) => release(event.timeStamp)}
            // 触屏按下时手指先绑在按到的元素上（比如图），纸一拿起来改绑到本子上，那个元素会收到一次“失去指针”并冒泡上来：只认本子自己的
            onLostPointerCapture={(event) => event.target === event.currentTarget && release(event.timeStamp)}
          >
            {pages.map((page, index) => mounted.has(index) && (
              <section key={page.key} className="notebook-phone-page" data-page={index} data-kind={page.kind} data-motion={index === shown ? undefined : "hidden"}>
                {content(page, index)}
              </section>
            ))}
            <div className="notebook-air" />
            {/* 量字的那份：和真的纸一样大，看不见 */}
            <div className="notebook-measure" ref={measure} aria-hidden="true" inert>
              <section className="notebook-phone-page" data-id={NOTEBOOK_PHONE_CONTENTS}>
                <div className="notebook-sheet"><div className="notebook-flow"><Owner profile={profile} entries={entries} since={since} /><Contents entries={entries} goTo={goTo} /></div></div>
              </section>
              {entries.map((entry) => (
                <section key={entry.id} className="notebook-phone-page" data-id={entry.id}>
                  <div className="notebook-sheet"><div className="notebook-flow"><Writing entry={entry} /></div></div>
                </section>
              ))}
            </div>
          </div>
        </ImageLightbox>
        {/* 三张索引贴：跨到另一条时写那天的日期，同一条里写上一页 / 下一页；到头那一边藏起来（disabled），格子留着 */}
        <nav className="notebook-phone-tabs" aria-label={t.tabs}>
          <button type="button" className="notebook-phone-tab" data-tone={0} disabled={at === 0} aria-label={t.olderTo(label(at - 1))} onClick={() => turn(at - 1)}>
            <ChevronLeft aria-hidden="true" />{label(at - 1)}
          </button>
          <button type="button" className="notebook-phone-tab" data-tone={1} aria-current={pages[at]?.kind === "contents" ? "page" : undefined} onClick={() => turn(0)}>
            {t.contents}
          </button>
          <button type="button" className="notebook-phone-tab" data-tone={2} disabled={at === last} aria-label={t.newerTo(label(at + 1))} onClick={() => turn(at + 1)}>
            {label(at + 1)}<ChevronRight aria-hidden="true" />
          </button>
        </nav>
      </div>
    </div>
  );
}

export default function NotebookBook(props: BookProps) {
  return (
    <div className="notebook">
      <Spreads {...props} />
      <Pages {...props} />
    </div>
  );
}
