"use client";

import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import Companion, { type CompanionLabels, type CompanionSheets } from "./companion";
import { useLocale, useLocales, useT } from "./locale-provider";
import { splitLocale } from "@/lib/i18n/config";
import { zh } from "@/lib/i18n/messages";
import { computeCompanionPlacement, type CompanionPlacementInput, type NotebookTabsGeometry, type RectBox } from "@/lib/companion-layout";
import {
  ANNOUNCE_DURATION_MS,
  COMPANION_DISPLAY_KEYS,
  companionTextLang,
  resolveCompanionState,
  shouldAnnounceCompanionChange,
  type CompanionDisplayKey,
} from "@/lib/companion-states";
import { presenceStore, usePresenceStore, type PresenceStoreState } from "@/lib/presence-store";
import "./companion-host.css";

// 全站右下角的状态伴侣宿主（companion.tsx 是纯视图，这里做它不做的事）：
// 读共享 Presence 状态、按路由和页面几何算摆放（统一交给 lib/companion-layout.ts 的 computeCompanionPlacement）、
// 记住访客的收起偏好、跟系统“减少动态效果”和标签页可见性、限流播报文案。
// 桌面端她一直完整坐在右下角（只有访客点小夜灯才收起）：人物和文案不接鼠标，点击穿透到身后的链接、目录、按钮；
// 鼠标移到她身上时她淡开让路（yielding），移开或移到小夜灯上就回来。
// 只有后台 theme/yozora.companion 配好了才会被根布局挂上（layout.tsx 的 CompanionSlot）；调试页有自己的预览实例，这里不出现。

const PREF_KEY = "yozora.companion.collapsed";
const PREF_EVENT = "yozora-companion-pref";
const RESTRICTED = /^\/(?:notebook|says)(?:\/|$)/; // 手机上这两页展开只算临时探头，不写偏好（D3）
const clock = () => Date.now(); // 读状态的时刻：只在渲染和订阅回调里用，状态层按到期时刻自己触发重算

// 收起偏好：读写 localStorage，服务端快照恒为 null（没存过），水合后才换成访客的值
function readPref(): boolean | null {
  try {
    const value = localStorage.getItem(PREF_KEY);
    return value === "1" ? true : value === "0" ? false : null;
  } catch {
    return null;
  }
}
function writePref(collapsed: boolean) {
  try {
    localStorage.setItem(PREF_KEY, collapsed ? "1" : "0");
  } catch {}
  window.dispatchEvent(new Event(PREF_EVENT));
}
const watchPref = (onChange: () => void) => {
  window.addEventListener("storage", onChange);
  window.addEventListener(PREF_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(PREF_EVENT, onChange);
  };
};

const reduceQuery = "(prefers-reduced-motion: reduce)";
const watchReduce = (onChange: () => void) => {
  const query = matchMedia(reduceQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const watchHidden = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};

type Geometry = Omit<CompanionPlacementInput, "restrictedMobileRoute" | "collapsedPref" | "peeking">;

const box = (el: Element): RectBox => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
};
// 不算 transform 的位置（布局位置）：阅读工具条上浮 / 下沉、一言卡片出现时都有 translate、scale 过渡，
// 过渡第一帧量 getBoundingClientRect 会量到起点（屏幕底边、缩小的卡片），伴侣就停错位置。
// offsetTop 本身不含 transform；fixed 的元素没有 offsetParent，直接是相对视口的位置
const layoutBox = (el: HTMLElement): RectBox => {
  const parent = el.offsetParent as HTMLElement | null;
  const origin = parent?.getBoundingClientRect();
  const left = (origin && parent ? origin.left + parent.clientLeft : 0) + el.offsetLeft;
  const top = (origin && parent ? origin.top + parent.clientTop : 0) + el.offsetTop;
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight, width: el.offsetWidth, height: el.offsetHeight };
};
// 只量看得见的那份：Next 用 <Activity> 把上一页藏起来（display: none）留在 DOM 里，checkVisibility 会排除它们（D2）
const shown = (el: Element) => el.checkVisibility();
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(shown);

function measure(): Geometry {
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight;

  // 窄屏的阅读工具条（< 90rem 是 fixed 的胶囊）；往下读沉下去时不算，伴侣落回原位（D2 / D5）。
  // 沉下去的条件和 article-actions.css 一致：有浮层开着或键盘聚焦在里面时，带着 data-tucked 也不沉
  let readingToolsRect: RectBox | null = null;
  if (document.documentElement.hasAttribute("data-reading-tools")) {
    const bar = all(".article-actions").find(
      (el) => !el.matches("[data-tucked]:not(:has([data-popup-open], :focus-visible))") && getComputedStyle(el).position === "fixed",
    );
    if (bar) readingToolsRect = layoutBox(bar);
  }

  // 手机小本子的索引贴：量真实的那一排和最右一张看得见的贴（D4）
  let notebookTabs: NotebookTabsGeometry | null = null;
  const tabs = all(".notebook-phone-tabs")[0];
  if (tabs) {
    const rights = [...tabs.querySelectorAll(".notebook-phone-tab")]
      .filter((tab) => tab.checkVisibility({ visibilityProperty: true }))
      .map((tab) => tab.getBoundingClientRect().right);
    notebookTabs = {
      barRect: box(tabs),
      rightmostTabRight: rights.length ? Math.max(...rights) : box(tabs).left,
      fixed: getComputedStyle(tabs).position === "fixed",
    };
  }

  // 压在右下角、伴侣要让开的东西，取最高的那个：手机一言选中星星时底部浮出的卡片（正在收起的那张不算），
  // 手机小本子书页右下角的页码（伴侣收进索引贴空档时在它下面，不受影响；退回索引贴上沿或探头展开时要在它上面）
  const overlays = [
    ...all('.say-sky[data-shape="tall"] .say-sky-card:not([data-leaving])').map(layoutBox),
    ...all(".notebook-phone .notebook-number")
      .map(box)
      .filter((r) => r.bottom > 0 && r.top < viewportHeight && r.right > viewportWidth - 96),
  ];
  const bottomOverlayRect = overlays.reduce<RectBox | null>((top, r) => (top && top.top <= r.top ? top : r), null);
  return { viewportWidth, viewportHeight, readingToolsRect, notebookTabs, bottomOverlayRect };
}

const sameGeometry = (a: Geometry | null, b: Geometry) => a !== null && JSON.stringify(a) === JSON.stringify(b);

export default function CompanionHost({ sheets }: { sheets: CompanionSheets }) {
  const pathname = usePathname();
  const locales = useLocales();
  const locale = useLocale();
  const t = useT().companion;
  const path = splitLocale(pathname, locales).path;
  // 调试页有自己的预览实例；友人帐观星台里站着 Live2D 的久遠真，右下角不再放第二个她，也不和舞台抢帧
  const hidden = ["/debug", "/yuujinchou"].some((base) => path === base || path.startsWith(`${base}/`));

  const presence = usePresenceStore((state) => state);
  const collapsedPref = useSyncExternalStore(watchPref, readPref, () => null);
  const reducedMotion = useSyncExternalStore(watchReduce, () => matchMedia(reduceQuery).matches, () => false);
  const paused = useSyncExternalStore(watchHidden, () => document.hidden, () => false);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [peeking, setPeeking] = useState(false);
  const [announce, setAnnounce] = useState(false);
  const [yielding, setYielding] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 量页面几何：换页、窗口变化、正文尺寸变化、阅读工具条出现 / 沉下去时重算，平时合到下一帧只量一次。
  // 一言卡片弹出 / 收起、阅读工具条沉浮这两类要同帧让位：当场量、当场提交（flushSync）。
  // 但换页视图过渡还在准备时绝不 flushSync，否则 React 会整段跳过换页过渡（旧页失焦淡出、新页浮上变成一帧硬切）；
  // 换页带来的变化（正文尺寸、阅读工具条挂上、导航高亮）本来就走下一帧
  useEffect(() => {
    if (hidden) return;
    let frame = 0;
    const update = (sync: boolean) => {
      cancelAnimationFrame(frame);
      frame = 0;
      watchFields();
      const next = measure();
      const apply = () => setGeometry((current) => (sameGeometry(current, next) ? current : next));
      if (sync && !(document as Document & { activeViewTransition?: ViewTransition | null }).activeViewTransition) flushSync(apply);
      else apply();
    };
    const now = () => update(true);
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => update(false));
    };
    const resize = new ResizeObserver(schedule);
    const main = document.querySelector("main.site-content");
    if (main) resize.observe(main);
    const attributes = new MutationObserver(schedule);
    attributes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-reading-tools"] });
    attributes.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-popup-open", "disabled", "aria-current"] });
    const urgent = new MutationObserver(now);
    urgent.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-tucked", "data-leaving"] });
    // 一言的卡片是点星星时插进星空里的：只盯星空这一块的增删（页面晚一点才流式到，量的时候顺手挂上）
    const cards = new MutationObserver(now);
    const watched = new WeakSet<Element>();
    const watchFields = () => {
      for (const field of document.querySelectorAll(".say-field")) {
        if (watched.has(field)) continue;
        watched.add(field);
        cards.observe(field, { childList: true, subtree: true });
      }
    };
    window.addEventListener("resize", schedule);
    // 键盘聚焦进出工具条会改变它沉不沉
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    // 流式内容会晚一点到，换页后再补量两次
    const late = [setTimeout(schedule, 300), setTimeout(schedule, 1200)];
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      late.forEach(clearTimeout);
      resize.disconnect();
      attributes.disconnect();
      urgent.disconnect();
      cards.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
    };
  }, [hidden, pathname]);

  // 换页时收回临时探头
  const [peekPath, setPeekPath] = useState(pathname);
  if (peekPath !== pathname) {
    setPeekPath(pathname);
    setPeeking(false);
  }

  // 探头打开时：点伴侣以外的任何地方、按 Esc 都收回（不拦截事件，弹层自己的 Esc 照常生效，D3 / D11）
  useEffect(() => {
    if (!peeking) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setPeeking(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPeeking(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [peeking]);

  // 播报文案（B6）：订阅状态层，首次出现不播、typing ↔ thinking 不播、30 秒内只播一次，播 4 秒
  useEffect(() => {
    let previous: CompanionDisplayKey | null = null;
    let lastAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (state: PresenceStoreState) => {
      if (!state.ready) return;
      const now = clock();
      const key = resolve(state, now).displayKey;
      if (key === previous) return;
      const show = shouldAnnounceCompanionChange({ prevKey: previous, nextKey: key, lastAnnouncedAt: lastAt, now });
      previous = key;
      if (!show) return;
      lastAt = now;
      setAnnounce(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAnnounce(false), ANNOUNCE_DURATION_MS);
    };
    check(presenceStore.getState());
    const unsubscribe = presenceStore.subscribe(check);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);

  const labels = useMemo<CompanionLabels>(() => {
    const statusLang: Partial<Record<CompanionDisplayKey, "zh-CN">> = {};
    for (const key of COMPANION_DISPLAY_KEYS) {
      const lang = companionTextLang(locale, t.status[key], zh.companion.status[key]);
      if (lang) statusLang[key] = lang;
    }
    return { region: t.regionLabel, collapse: t.collapse, expand: t.expand, status: t.status, statusLang };
  }, [locale, t]);

  const placement = geometry
    ? computeCompanionPlacement({ ...geometry, restrictedMobileRoute: RESTRICTED.test(path), collapsedPref, peeking })
    : null;
  // 桌面端展开着才需要让路（手机上没有悬停，收起时只剩小夜灯）
  const yieldable = !hidden && presence.ready && placement !== null && placement.sizeClass !== "phone" && !placement.collapsed;

  // 鼠标移到她身上（人物那一块，不含小夜灯）时淡开，好看清、点到身后的东西；只在布尔值翻转时更新一次，鼠标不动就没有开销
  useEffect(() => {
    if (!yieldable) return;
    let under = false;
    const set = (next: boolean) => {
      if (next === under) return;
      under = next;
      setYielding(next);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const scene = rootRef.current?.querySelector(".companion-scene")?.getBoundingClientRect();
      set(!!scene && event.clientX >= scene.left && event.clientX < scene.right && event.clientY >= scene.top && event.clientY < scene.bottom);
    };
    const away = () => set(false);
    document.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", away);
      window.removeEventListener("blur", away);
      setYielding(false);
    };
  }, [yieldable]);

  // 首次读到状态前不出角色（不先闪一下“休息中”，B4）；页面几何量好之前也不出
  if (hidden || !presence.ready || !placement) return null;

  const resolution = resolve(presence, clock());
  const toggle = () => {
    if (placement.peekOnly) setPeeking((value) => !value);
    else writePref(!placement.collapsed);
  };

  return (
    <div ref={rootRef} className="companion-host" data-swarm-ignore="" data-no-well="">
      <Companion
        sheets={sheets}
        state={resolution.state}
        listening={resolution.listening}
        cps={resolution.cps}
        collapsed={placement.collapsed}
        peek={placement.peek}
        nest={placement.nest}
        spriteSize={placement.spriteSize}
        lampSize={placement.lampSize}
        lift={placement.lift}
        dx={placement.dx}
        announce={announce}
        yielding={yieldable && yielding}
        reducedMotion={reducedMotion}
        paused={paused}
        labels={labels}
        onToggle={toggle}
      />
    </div>
  );
}

function resolve(state: PresenceStoreState, now: number) {
  return resolveCompanionState({
    app: state.presence.app,
    media: state.presence.media,
    typing: state.presence.typing,
    typingExpiresAt: state.typingExpiresAt,
    lastTypingEndedAt: state.lastTypingEndedAt,
    now,
  });
}
