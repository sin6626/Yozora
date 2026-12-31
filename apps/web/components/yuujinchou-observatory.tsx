"use client";

import { Check, Glasses, Link2, ScanFace } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, type AnimationEvent } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { realHref } from "../lib/address-typing";
import { defaultLocale, htmlLang, localizeHref, splitLocale } from "../lib/i18n/config";
import { zh as source } from "../lib/i18n/messages";
import { rich } from "../lib/i18n/rich";
import { useIsland } from "../lib/island-store";
import type { YuujinchouCharacterView, YuujinchouFallbackField, YuujinchouRosterEntry } from "../lib/yuujinchou";
import {
  createSwitchTokenLock,
  resolveLive2dEngine,
  resolveObservatoryVisualPhase,
  stageSupportsGlasses,
  type ObservatorySwitchPhase,
} from "../lib/yuujinchou-switch";
import ImageLightbox from "./image-lightbox";
import Link, { useLocale, useLocales, useT } from "./locale-provider";
import { keepPage } from "./page-transition";
import { loadPublicYuujinchouCharacterAction } from "./yuujinchou-character-action";
import type { YuujinchouLive2DStageProps, YuujinchouStageLoadState } from "./yuujinchou-live2d-stage";
import YuujinchouPortraitStage from "./yuujinchou-portrait-stage";
import YuujinchouReplies from "./yuujinchou-replies";
import { ObservatoryRing } from "./yuujinchou-seal";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./yuujinchou.css";

// 42 件贴图和 WebGL2 引擎只在友人帐页面、舞台进入视野后才下载
const YuujinchouLive2DStage = dynamic(() => import("./yuujinchou-live2d-stage"), { ssr: false });

export type YuujinchouEntry = { view: YuujinchouCharacterView; commentsCount: number; comments: ReactNode };
type Tab = "profile" | "memories" | "replies";
// 引擎的类型从舞台组件的 Props 里取：lib/live2d 只许舞台组件引用（scripts/verify-live2d-engine.mjs）
type ExpressionId = NonNullable<YuujinchouLive2DStageProps["expression"]>;
type CameraPreset = NonNullable<YuujinchouLive2DStageProps["cameraPreset"]>;
type Controls = { slug: string; expression?: ExpressionId; glasses: boolean; camera: CameraPreset };

const DAY = 86_400_000;
const UTC8_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})T.+\+08:00$/;
const dateFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai" });
const dotted = (value: string) => {
  const m = UTC8_DATE_PREFIX_RE.exec(value);
  if (m) return `${m[1]}.${m[2]}.${m[3]}`;
  return dateFormat.format(new Date(value)).replaceAll("/", ".");
};

const defaultsFor = (view: YuujinchouCharacterView): Controls =>
  view.stage.kind === "live2d"
    ? { slug: view.slug, expression: view.stage.defaultExpression ?? view.stage.expressions[0]?.id, glasses: Boolean(view.stage.defaultGlasses), camera: view.stage.defaultCamera ?? "bust" }
    : { slug: view.slug, glasses: false, camera: "bust" };

// 档案里的初见、记忆正文：站长写的受控 Markdown，只放行段落级元素；原始 HTML 只当文字显示，链接只认 http(s)
const proseElements = ["p", "br", "strong", "em", "del", "code", "a", "blockquote", "ul", "ol", "li"];
const proseUrl = (url: string) => (/^https?:\/\//i.test(url) ? url : "");
function Prose({ text, lang, className }: { text: string; lang?: string; className?: string }) {
  return (
    <div className={className} lang={lang}>
      <Markdown
        remarkPlugins={[remarkGfm, remarkCjkFriendly]}
        allowedElements={proseElements}
        unwrapDisallowed
        urlTransform={proseUrl}
        components={{ a: ({ href, children }) => (href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>) }}
      >
        {text}
      </Markdown>
    </div>
  );
}

// 滑行指示器：量出选中那一项的位置，写进容器的 CSS 变量（--glide-x 左边、--glide-w 宽、--glide-c 内容中线），不走 React state、不重渲染。
// 第一次直接就位（data-glide="placed" 不带过渡，不会从最左边飞过来），下一帧才换成 "ready" 打开过渡；
// 容器或任何一项变宽变窄（角标数字变了、换语言、字体加载完）由 ResizeObserver 重新校准。key 变了（选中项、角标）就重量一次
function useGlide(host: RefObject<HTMLElement | null>, selected: string, key: string) {
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    let frame = 0;
    const place = () => {
      const on = el.querySelector<HTMLElement>(selected);
      if (!on) {
        el.removeAttribute("data-glide");
        return;
      }
      const style = getComputedStyle(on);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      el.style.setProperty("--glide-x", `${on.offsetLeft}px`);
      el.style.setProperty("--glide-w", `${on.offsetWidth}px`);
      el.style.setProperty("--glide-c", `${on.offsetLeft + padLeft + (on.offsetWidth - padLeft - padRight) / 2}px`);
      // 还没 ready（第一次，或开发模式严格模式把这次 effect 清理掉过）：先就位，下一帧再打开过渡
      if (el.getAttribute("data-glide") !== "ready") {
        el.setAttribute("data-glide", "placed");
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => el.setAttribute("data-glide", "ready"));
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [host, selected, key]);
}

// 表情拨盘沿观测环右半圈 -40° 到 +40° 排开：第 index 档在哪个角度（发光游标转到这个角度就落在那一档的刻位上）
const dialAngle = (index: number, count: number) => (count > 1 ? -40 + (index * 80) / (count - 1) : 0);

// B · 观星台：一次只认真看一个人。点地平线上的头像（或在头像排里按左右方向键）换人，地址栏跟着换成这位的直链，
// 但不走 Next 的路由：pushState 带上原来的 history.state（Next 的 __NA 标记还在，它不当成路由更新，也就没有地址栏打字动画和多一次 /pageview），
// 再 keepPage() 让整页过渡跳过这次内容变化；新一位的档案由 Server Action 现取（服务端只放行公开的），回应区是它带回来的服务端 <Comments>。
export default function YuujinchouObservatory({ initial, roster, now }: { initial: YuujinchouEntry; roster: YuujinchouRosterEntry[]; now: number }) {
  const id = useId();
  const locale = useLocale();
  const locales = useLocales();
  const tAll = useT();
  const t = tAll.yuujinchou;
  const push = useIsland((state) => state.push);

  const [entries, setEntries] = useState<Record<string, YuujinchouEntry>>(() => ({ [initial.view.slug]: initial }));
  const [shown, setShown] = useState(initial.view.slug);
  const [target, setTarget] = useState(initial.view.slug);
  const [pending, setPending] = useState(false);
  const [arrived, setArrived] = useState(false);
  const [switchPhase, setSwitchPhase] = useState<ObservatorySwitchPhase>("initial");
  const [tab, setTab] = useState<Tab>("profile");
  // 刚换到的那个标签从哪边进来：往右的标签从右边轻轻滑进，往左的从左边。第一次打开、换人重挂档案时没有，不播；播完就清掉
  const [enter, setEnter] = useState<{ tab: Tab; dir: "next" | "prev"; slug: string } | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const exprRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  // 表情、眼镜、镜头跟着当前这位走：换人后回到这位的默认值（slug 对不上就用默认）
  const [controlsState, setControls] = useState<Controls>(() => defaultsFor(initial.view));
  const [load, setLoad] = useState<{ slug: string; state: YuujinchouStageLoadState }>({ slug: initial.view.slug, state: "idle" });

  // router.refresh()（例如在页头退出登录）会带来新的首屏数据：更新缓存里这位的档案和评论
  const [lastInitial, setLastInitial] = useState(initial);
  if (lastInitial !== initial) {
    setLastInitial(initial);
    setEntries((current) => ({ ...current, [initial.view.slug]: initial }));
  }

  const entry = entries[shown] ?? initial;
  const view = entry.view;
  const controls = controlsState.slug === view.slug ? controlsState : defaultsFor(view);
  const loadState = load.slug === view.slug ? load.state : "idle";

  // 回调里要读最新的值（popstate、连点换人）
  const live = useRef({ entries, shown, target, switchPhase });
  useEffect(() => {
    live.current = { entries, shown, target, switchPhase };
  });
  const switchLock = useRef(createSwitchTokenLock());
  const leaveTimer = useRef<number | null>(null);
  const leaveFrame = useRef<number | null>(null);
  const leaveResolve = useRef<(() => void) | null>(null);
  const titleSuffix = useRef<string | null>(null);

  const cancelPendingLeave = useCallback(() => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    if (leaveFrame.current !== null) {
      window.cancelAnimationFrame(leaveFrame.current);
      leaveFrame.current = null;
    }
    if (leaveResolve.current) {
      const done = leaveResolve.current;
      leaveResolve.current = null;
      done();
    }
  }, []);

  const waitLeave = useCallback((ms: number) => {
    cancelPendingLeave();
    if (ms <= 0) {
      return new Promise<void>((resolve) => {
        leaveResolve.current = resolve;
        leaveFrame.current = window.requestAnimationFrame(() => {
          leaveFrame.current = null;
          leaveResolve.current = null;
          resolve();
        });
      });
    }
    return new Promise<void>((resolve) => {
      leaveResolve.current = resolve;
      leaveTimer.current = window.setTimeout(() => {
        leaveTimer.current = null;
        leaveResolve.current = null;
        resolve();
      }, ms);
    });
  }, [cancelPendingLeave]);

  useEffect(() => () => cancelPendingLeave(), [cancelPendingLeave]);

  // 宽屏的标签内容在定高面板里滚：只有下面还有没看到的内容时，下沿才渐隐（data-overflow-bottom）。
  // 发完评论刷新回来，新的那条在表单下面看不到时，把它滚进面板里（reveal 记着刷新前已有的评论）
  const reveal = useRef<{ before: Set<string>; until: number } | null>(null);
  const watchPanel = useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    const update = () => {
      panel.toggleAttribute("data-overflow-bottom", panel.scrollHeight - panel.scrollTop - panel.clientHeight > 1);
      const pending = reveal.current;
      if (!pending || !panel.classList.contains("yuujinchou-replies")) return;
      if (performance.now() > pending.until) {
        reveal.current = null;
        return;
      }
      const added = [...panel.querySelectorAll<HTMLElement>(".comment-list .comment")].find((node) => !pending.before.has(node.id));
      if (!added) return;
      reveal.current = null;
      const top = added.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
      // 整条放得下就露出到它的末尾（多留 40px，让开下沿 32px 的渐隐），太长就从它的开头读起
      const to = Math.min(top - 16, top + added.offsetHeight + 40 - panel.clientHeight);
      if (to > panel.scrollTop) panel.scrollTo({ top: to, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    };
    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.observe(panel);
      for (const child of panel.children) resize.observe(child);
    };
    const mutation = new MutationObserver(() => {
      watch();
      update();
    });
    watch();
    mutation.observe(panel, { childList: true });
    panel.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
      panel.removeEventListener("scroll", update);
    };
  }, []);

  const hrefOf = useCallback((slug: string) => localizeHref(`/yuujinchou/${encodeURIComponent(slug)}`, locale), [locale]);
  // 地址 → 这一页看的是谁：/yuujinchou 是名册第一位，/yuujinchou/<slug> 是那一位；别的地址不归观星台管（undefined）
  const slugAt = useCallback((href: string): string | undefined => {
    const { path } = splitLocale(new URL(href).pathname.replace(/\/$/, "") || "/", locales);
    if (path === "/yuujinchou") return roster[0]?.slug ?? initial.view.slug;
    const match = /^\/yuujinchou\/([^/]+)$/.exec(path);
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return undefined;
    }
  }, [locales, roster, initial.view.slug]);

  // 浏览器标题：直链是“名字 - 站名”，入口页和加密的那位是“友人帐 - 站名”（和服务端 metadata 一样）
  const titleFor = useCallback((href: string, slug: string) => {
    const known = live.current.entries[slug]?.view ?? null;
    const name = roster.find((item) => item.slug === slug)?.name ?? known?.name;
    const anonymous = splitLocale(new URL(href).pathname, locales).path.replace(/\/$/, "") === "/yuujinchou" || (known && known.visibility !== "public");
    return `${anonymous || !name ? tAll.nav.moreLinks.yuujinchou.label : name}${titleSuffix.current ?? ""}`;
  }, [locales, roster, tAll]);

  const show = useCallback(async (slug: string, pushHref: boolean) => {
    const ticket = switchLock.current.next();
    cancelPendingLeave();
    const before = live.current.shown;
    const cached = Boolean(live.current.entries[slug]);
    setTarget(slug);
    if (pushHref) {
      window.history.pushState(window.history.state, "", hrefOf(slug));
      keepPage();
    }
    document.title = titleFor(realHref(), slug);

    // 未缓存时与旧角色离场并行拉取新角色档案，缩短切换空白时间
    const fetchPromise = cached
      ? null
      : loadPublicYuujinchouCharacterAction(slug, locale).catch(() => null);
    if (!cached) {
      setPending(true);
    }

    // 严格顺序清场：先让旧角色淡出到透明，再彻底卸载旧舞台与引擎，最后挂载新角色（任意时刻至多 1 位可见）
    if (live.current.switchPhase !== "clearing") {
      const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      setSwitchPhase("leaving");
      await waitLeave(reduced ? 0 : 90);
      if (!switchLock.current.isCurrent(ticket)) return;
    }

    setSwitchPhase("clearing");
    // 等待一帧确保 React 提交清场（卸载旧引擎并释放 WebGL2 资源），绝不同屏叠出两位角色
    await waitLeave(0);
    if (!switchLock.current.isCurrent(ticket)) return;

    if (cached) {
      setPending(false);
      setLoad({ slug, state: "idle" });
      setArrived(true);
      setShown(slug);
      setSwitchPhase("switched");
      return;
    }

    const result = await fetchPromise;
    // 连点了好几位：只认最后一次，早先的结果丢掉
    if (!switchLock.current.isCurrent(ticket)) return;
    if (result && !result.ok) {
      // 这位已经不公开或不在了：整页重新打开这个地址，由服务端决定是 404 还是封印页
      window.location.reload();
      return;
    }
    if (!result) {
      setPending(false);
      setTarget(before);
      if (pushHref) {
        window.history.replaceState(window.history.state, "", hrefOf(before));
        keepPage();
        document.title = titleFor(realHref(), before);
      }
      setLoad({ slug: before, state: "idle" });
      setSwitchPhase("switched");
      push({ icon: "info", title: t.switchFailed, duration: 3200 });
      return;
    }
    const loaded = result;
    setEntries((current) => ({ ...current, [slug]: { view: loaded.view, commentsCount: loaded.commentsCount, comments: loaded.commentsNode } }));
    setPending(false);
    setLoad({ slug, state: "idle" });
    setArrived(true);
    setShown(slug);
    setSwitchPhase("switched");
  }, [cancelPendingLeave, hrefOf, locale, push, t.switchFailed, titleFor, waitLeave]);

  // 挂上时：记下站名后缀、让整页过渡认得当前地址；地址和画面对不上（router.refresh 把地址写回切人前，或从别的页面后退回来）时以地址为准
  useEffect(() => {
    if (titleSuffix.current === null) {
      const prefix = titleFor(realHref(), initial.view.slug);
      titleSuffix.current = document.title.startsWith(prefix) ? document.title.slice(prefix.length) : "";
    }
    keepPage();
    const slug = slugAt(realHref());
    if (!slug || slug === live.current.target) return;
    if (live.current.entries[slug] || roster.some((item) => item.slug === slug)) void show(slug, false);
    else window.location.reload();
  }, [initial, roster, show, slugAt, titleFor]);

  // 前进、后退：同步读 location.href（这时地址已经是目标），先 keepPage() 再换人；名册外又没有数据的那位整页重开，交给服务端重新校验解锁
  useEffect(() => {
    const onPop = () => {
      const slug = slugAt(window.location.href);
      if (slug === undefined) return;
      keepPage();
      if (slug === live.current.target) {
        document.title = titleFor(window.location.href, slug);
        return;
      }
      if (!live.current.entries[slug] && !roster.some((item) => item.slug === slug)) {
        window.location.reload();
        return;
      }
      void show(slug, false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [roster, show, slugAt, titleFor]);

  const at = roster.findIndex((item) => item.slug === target);

  const onRosterClick = (event: MouseEvent<HTMLAnchorElement>, slug: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (slug !== live.current.target) void show(slug, true);
  };
  // 左右方向键只在焦点落在头像排里时换人，不抢标签、表情拨盘、灯箱和评论框的按键
  const onRosterKey = (event: KeyboardEvent<HTMLOListElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (roster.length < 2) return;
    event.preventDefault();
    const from = Math.max(0, at);
    const next = Math.min(roster.length - 1, Math.max(0, from + (event.key === "ArrowRight" ? 1 : -1)));
    if (next === from && at >= 0) return;
    event.currentTarget.querySelectorAll("a")[next]?.focus();
    void show(roster[next].slug, true);
  };

  const refreshReplies = useCallback(async () => {
    const current = live.current.entries[live.current.shown]?.view;
    if (!current) return;
    // 加密的那位只能走直链：整页重开，由服务端带着解锁 Cookie 重新渲染评论
    if (current.visibility !== "public") {
      window.location.reload();
      return;
    }
    const before = new Set([...(document.getElementById(`${id}-panel-replies`)?.querySelectorAll(".comment-list .comment") ?? [])].map((node) => node.id));
    const result = await loadPublicYuujinchouCharacterAction(current.slug, locale).catch(() => null);
    if (!result?.ok) return;
    reveal.current = { before, until: performance.now() + 8000 };
    setEntries((all) => ({ ...all, [current.slug]: { view: result.view, commentsCount: result.commentsCount, comments: result.commentsNode } }));
  }, [id, locale]);

  const copyLink = async () => {
    const url = new URL(hrefOf(view.slug), window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      push({ icon: "link", title: t.copied, detail: view.name, duration: 2600 });
    } catch {
      push({ icon: "info", title: t.copyFailed, duration: 3200 });
    }
  };

  const tabs: [Tab, string, number | null][] = [
    ["profile", t.tabProfile, null],
    ["memories", t.tabMemories, view.memories.length],
    ["replies", t.tabReplies, entry.commentsCount],
  ];
  const tabIndex = (key: Tab) => tabs.findIndex(([item]) => item === key);
  const selectTab = (next: Tab) => {
    if (next === tab) return;
    setEnter({ tab: next, dir: tabIndex(next) > tabIndex(tab) ? "next" : "prev", slug: view.slug });
    setTab(next);
  };
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabIndex(tab);
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length][0];
    selectTab(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };
  const enterOf = (key: Tab) => (enter?.tab === key && enter.slug === view.slug ? enter.dir : undefined);
  const entered = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && event.animationName === "yuujinchou-panel-in") setEnter(null);
  };

  const zh = (field: YuujinchouFallbackField) => (view.fallbackFields.includes(field) ? "zh-CN" : undefined);
  const exact = view.metAt && /^\d{4}-\d{2}-\d{2}$/.test(view.metAt) ? Date.parse(`${view.metAt}T00:00:00+08:00`) : NaN;
  const nights = Number.isFinite(exact) ? Math.max(1, Math.floor((now - exact) / DAY) + 1) : null;
  const origin = { owner: t.createdByOwner, friend: t.createdByFriend, "co-created": t.createdByCo }[view.origin];
  const memories = [...view.memories].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const stage = view.stage;
  const live2dEngine = resolveLive2dEngine(stage);
  const supportsGlasses = stageSupportsGlasses(stage);
  const visualPhase = resolveObservatoryVisualPhase(switchPhase, stage.kind, loadState);
  // 五档内置表情走界面词典（外文页面有 Core 的译文）；自定义的、或外文页面还没有译文时显示中文原文并标 zh-CN
  const expressions = (stage.kind === "live2d" ? stage.expressions : []).map((item) => {
    const key = item.id as keyof typeof t.expressions;
    const builtin = Object.hasOwn(t.expressions, key) ? t.expressions[key] : undefined;
    const translated = builtin !== undefined && locale !== defaultLocale && builtin.short !== source.yuujinchou.expressions[key].short;
    return { id: item.id, short: builtin?.short ?? item.short ?? item.label, label: builtin?.label ?? item.label, lang: locale === defaultLocale || translated ? undefined : "zh-CN" };
  });
  const setExpression = (expression: ExpressionId) => setControls({ ...controls, expression });
  const pressedAt = expressions.findIndex((item) => item.id === controls.expression);
  // 换表情时观测环按档位微偏几度（-5° 到 +5°），和换人时按位次的整格转角加在同一个 rotate 上、一起阻尼过去
  const nudge = pressedAt >= 0 && expressions.length > 1 ? (pressedAt - (expressions.length - 1) / 2) * (10 / (expressions.length - 1)) : 0;
  const toggleGlasses = () => setControls({ ...controls, glasses: !controls.glasses });
  const toggleCamera = () => setControls({ ...controls, camera: controls.camera === "bust" ? "full" : "bust" });
  const showControls = stage.kind === "live2d" && loadState !== "fallback";
  const tools = (
    <>
      {supportsGlasses ? (
        <button type="button" className="yuujinchou-tool" aria-pressed={controls.glasses} onClick={toggleGlasses} title={controls.glasses ? t.glassesOff : t.glassesOn} aria-label={controls.glasses ? t.glassesOff : t.glassesOn}>
          <Glasses size={16} aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className="yuujinchou-tool" aria-pressed={controls.camera === "full"} onClick={toggleCamera} title={controls.camera === "bust" ? t.cameraFull : t.cameraBust} aria-label={controls.camera === "bust" ? t.cameraFull : t.cameraBust}>
        <ScanFace size={16} aria-hidden="true" />
      </button>
    </>
  );

  useGlide(tabsRef, '[role="tab"][aria-selected="true"]', `${view.slug}|${tab}|${view.memories.length}|${entry.commentsCount}`);
  useGlide(exprRef, 'button[aria-pressed="true"]', `${view.slug}|${showControls}|${controls.expression}|${expressions.length}`);

  return (
    <div className="yuujinchou yuujinchou-observatory" data-pending={pending ? "" : undefined} data-controls={showControls ? "" : undefined}>
      <section className="yuujinchou-stage" aria-label={t.stageLabel(view.name)} aria-busy={pending}>
        <ObservatoryRing turn={Math.max(0, at)} nudge={nudge} />
        <div
          className="yuujinchou-figure"
          key={switchPhase === "clearing" ? "__clearing__" : view.slug}
          data-engine={live2dEngine ?? undefined}
          data-stage-phase={visualPhase}
          data-arrived={arrived && visualPhase === "initial" ? "" : undefined}
        >
          {switchPhase === "clearing" ? null : stage.kind === "live2d" ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- 友人帐媒体代理的静态立绘：首屏先画出来，降级时回退展示 */}
              <img src={stage.poster.url} alt={stage.poster.alt ?? view.name} width={stage.poster.width} height={stage.poster.height} draggable={false} />
              <div className="yuujinchou-live2d">
                <YuujinchouLive2DStage
                  engine={live2dEngine ?? "kuon-shin"}
                  rigUrl={stage.rigUrl}
                  assetBaseUrl={stage.assetBaseUrl}
                  posterUrl={stage.poster.url}
                  posterAlt={stage.poster.alt ?? view.name}
                  showPoster={false}
                  ariaLabel={t.stageLabel(view.name)}
                  expression={controls.expression}
                  glasses={supportsGlasses ? controls.glasses : false}
                  cameraPreset={controls.camera}
                  onLoadStateChange={(state) => setLoad({ slug: view.slug, state })}
                />
              </div>
            </>
          ) : (
            <YuujinchouPortraitStage imageUrl={stage.image.url} alt={stage.image.alt ?? view.name} focalPoint={stage.focalPoint} motion={stage.motion} />
          )}
        </div>
        {stage.kind === "live2d" && (visualPhase === "loading" || loadState === "loading" || loadState === "fallback") ? (
          <p className="yuujinchou-stage-badge" data-state={loadState === "fallback" ? "fallback" : "loading"} role="status">{loadState === "fallback" ? t.live2dFallback : t.live2dLoading}</p>
        ) : null}
        {showControls ? (
          <>
            {/* 表情拨盘：沿观测环右半圈 -40° 到 +40° 排开，每档一颗暗点；当前那档由一颗发光游标标出，换档时它绕观测环圆心转过去、沿圆弧滑到新刻位 */}
            <ol className="yuujinchou-dial" aria-label={t.expressionsLabel}>
              {expressions.map((item, index) => (
                <li key={item.id} style={{ "--a": `${dialAngle(index, expressions.length)}deg` } as CSSProperties}>
                  <button type="button" aria-pressed={controls.expression === item.id} title={item.label} lang={item.lang} onClick={() => setExpression(item.id)}>{item.short}</button>
                </li>
              ))}
            </ol>
            {pressedAt >= 0 ? <span className="yuujinchou-dial-cursor" aria-hidden="true" style={{ "--dial-angle": `${dialAngle(pressedAt, expressions.length)}deg` } as CSSProperties} /> : null}
            <div className="yuujinchou-stage-tools">{tools}</div>
          </>
        ) : null}
      </section>

      {/* 手机：表情收成舞台下面一排互斥的按钮 */}
      {showControls ? (
        <div className="yuujinchou-expr-row">
          <div className="yuujinchou-expr-group" role="group" aria-label={t.expressionsLabel} ref={exprRef}>
            {/* 选中那一档的底片：量好位置后沿这一排滑过去（useGlide） */}
            <span className="yuujinchou-expr-glide" aria-hidden="true" />
            {expressions.map((item) => (
              <button key={item.id} type="button" aria-pressed={controls.expression === item.id} title={item.label} lang={item.lang} onClick={() => setExpression(item.id)}>{item.short}</button>
            ))}
          </div>
          <div className="yuujinchou-expr-tools">{tools}</div>
        </div>
      ) : null}

      {roster.length > 0 ? (
        <nav className="yuujinchou-roster" aria-label={t.rosterLabel}>
          <ol onKeyDown={onRosterKey} aria-describedby={roster.length > 1 ? `${id}-roster-hint` : undefined}>
            {roster.map((item) => (
              <li key={item.slug}>
                <Link href={`/yuujinchou/${encodeURIComponent(item.slug)}`} aria-current={item.slug === target ? "page" : undefined} onClick={(event) => onRosterClick(event, item.slug)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- 友人帐媒体代理的头像 */}
                  <span className="yuujinchou-face"><img src={item.avatarUrl} alt="" width={48} height={48} /></span>
                  <span className="yuujinchou-roster-name" lang={item.fallbackLang}>{item.name}</span>
                </Link>
              </li>
            ))}
          </ol>
          {roster.length > 1 ? <p className="sr-only" id={`${id}-roster-hint`}>{t.rosterHint}</p> : null}
        </nav>
      ) : null}

      <article className="yuujinchou-dossier" key={view.slug} data-arrived={arrived ? "" : undefined} aria-busy={pending}>
        <div className="yuujinchou-kicker-row">
          <p className="yuujinchou-kicker">
            {view.no ? <span className="yuujinchou-no">No.{view.no}</span> : null}
            <span lang={zh("worldRole")}>{view.worldRole}</span>
          </p>
          <button type="button" className="yuujinchou-copy" onClick={copyLink} title={t.copyLink} aria-label={t.copyLink} data-copied={copied ? "" : undefined}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
          </button>
        </div>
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
        {view.titles.length > 0 ? (
          <ol className="yuujinchou-titles" aria-label={t.titlesLabel} lang={zh("titles")}>
            {view.titles.map((title, index) => (
              <li key={`${title.label}-${index}`} aria-current={index === view.titles.length - 1 ? "true" : undefined} title={title.note}>
                <span>{title.label}</span>
                {title.since ? <time>{title.since}</time> : null}
              </li>
            ))}
          </ol>
        ) : null}

        <div className="yuujinchou-tabs" role="tablist" aria-label={view.name} onKeyDown={onTabKey} ref={tabsRef}>
          {tabs.map(([key, label, count]) => (
            <button key={key} type="button" role="tab" id={`${id}-tab-${key}`} aria-selected={tab === key} aria-controls={`${id}-panel-${key}`} tabIndex={tab === key ? 0 : -1} onClick={() => selectTab(key)}>
              {label}
              {count !== null ? <small>{count}</small> : null}
            </button>
          ))}
          {/* 底线上唯一一颗亮星：量出选中标签文字的中线，沿星轨滑过去（useGlide）；放在最后，nth-child 还是对着三个标签 */}
          <span className="yuujinchou-tabs-star" aria-hidden="true" />
        </div>

        <div className="yuujinchou-panel" ref={watchPanel} role="tabpanel" id={`${id}-panel-profile`} aria-labelledby={`${id}-tab-profile`} hidden={tab !== "profile"} data-enter={enterOf("profile")} onAnimationEnd={entered}>
          <h2 className="yuujinchou-label">{t.firstMetHeading}</h2>
          <Prose className="yuujinchou-first" text={view.firstMet} lang={zh("firstMet")} />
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

        <div className="yuujinchou-panel" ref={watchPanel} role="tabpanel" id={`${id}-panel-memories`} aria-labelledby={`${id}-tab-memories`} hidden={tab !== "memories"} data-enter={enterOf("memories")} onAnimationEnd={entered}>
          {memories.length > 0 ? (
            <ImageLightbox itemSelector=".yuujinchou-memory-zoom" groupSelector=".yuujinchou-memory">
              <ol className="yuujinchou-memories">
                {memories.map((memory) => (
                  <li key={memory.id} className="yuujinchou-memory">
                    <time dateTime={memory.date}>{dotted(memory.date)}</time>
                    <div>
                      <Prose className="yuujinchou-memory-text" text={memory.content} lang={memory.fallbackLang} />
                      {memory.images.length > 0 ? (
                        <div className="yuujinchou-memory-images">
                          {memory.images.map((image) => (
                            <button key={image.url} type="button" className="yuujinchou-memory-zoom" aria-label={image.alt ? t.zoomImageOf(image.alt) : t.zoomImage}>
                              {/* eslint-disable-next-line @next/next/no-img-element -- 友人帐媒体代理的记忆配图 */}
                              <img src={image.url} alt={image.alt ?? ""} width={image.width} height={image.height} loading="lazy" decoding="async" />
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </ImageLightbox>
          ) : (
            <p className="yuujinchou-empty-note">{t.memoriesEmpty}</p>
          )}
        </div>

        <div className="yuujinchou-panel yuujinchou-replies" ref={watchPanel} role="tabpanel" id={`${id}-panel-replies`} aria-labelledby={`${id}-tab-replies`} hidden={tab !== "replies"} data-enter={enterOf("replies")} onAnimationEnd={entered}>
          <YuujinchouReplies key={view.slug} comments={entry.comments} onRefresh={refreshReplies} />
        </div>
      </article>
    </div>
  );
}
