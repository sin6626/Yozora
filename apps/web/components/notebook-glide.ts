"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

export type GlideRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// 一块指示器的状态：rect 记住最后一次落点（隐藏时原地淡出，不甩回原点）；
// shown 控制透明度；gliding 为真时才对位移/尺寸做过渡（首次出现、缩放重排都瞬时落位）
export type GlideTrack = {
  rect: GlideRect | null;
  shown: boolean;
  gliding: boolean;
};

const HIDDEN: GlideTrack = { rect: null, shown: false, gliding: false };

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function measureInContainer(container: HTMLElement, item: HTMLElement): GlideRect {
  const cRect = container.getBoundingClientRect();
  const iRect = item.getBoundingClientRect();
  return {
    x: round2(iRect.left - cRect.left - container.clientLeft + container.scrollLeft),
    y: round2(iRect.top - cRect.top - container.clientTop + container.scrollTop),
    width: round2(iRect.width),
    height: round2(iRect.height),
  };
}

function sameRect(a: GlideRect | null, b: GlideRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function nextTrack(prev: GlideTrack, rect: GlideRect | null, animate: boolean): GlideTrack {
  // 目标消失：保留旧落点与过渡开关，只把透明度降下去（原地淡出）
  if (!rect) return prev.shown ? { ...prev, shown: false } : prev;
  // 从隐藏到出现：瞬时落位后仅淡入；已显示时才在项与项之间滑动
  const gliding = animate && prev.shown;
  if (prev.shown && prev.gliding === gliding && sameRect(prev.rect, rect)) return prev;
  return { rect, shown: true, gliding };
}

const armTrack = (prev: GlideTrack): GlideTrack => (prev.shown && !prev.gliding ? { ...prev, gliding: true } : prev);

// 普通左键无修饰键点击判定：拦截走 history.pushState 无刷新切换，保留中键/⌘+点击新开标签页
export function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

// 指示器的行内样式与数据属性。box：与目标项同位同尺寸；dot：只把圆心移到目标项中心（尺寸由 CSS 定）
export function glideProps(track: GlideTrack, shape: "box" | "dot" = "box") {
  const rect = track.rect;
  let style: CSSProperties | undefined;
  if (rect && shape === "box") {
    style = { transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`, width: `${rect.width}px`, height: `${rect.height}px` };
  } else if (rect) {
    style = { transform: `translate3d(${round2(rect.x + rect.width / 2)}px, ${round2(rect.y + rect.height / 2)}px, 0)` };
  }
  return {
    "aria-hidden": true as const,
    "data-shown": track.shown ? "" : undefined,
    "data-gliding": track.gliding ? "true" : undefined,
    style,
  };
}

// 一组可选项共用的两块指示器：active（当前选中，切换时滑过去）与 hover（鼠标或键盘焦点所在项）。
// 两块都常驻 DOM，靠 data-shown 淡入淡出，所以首次悬停只会原地淡入，绝不会从 (0,0) 或旧坐标飞进来。
export function useGlidingIndicator<T extends HTMLElement = HTMLElement>({
  activeKey,
  layoutDeps = "",
}: {
  activeKey: string | null;
  layoutDeps?: string;
}) {
  const containerRef = useRef<T | null>(null);
  const itemsRef = useRef(new Map<string, HTMLElement>());
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [active, setActive] = useState<GlideTrack>(HIDDEN);
  const [hover, setHover] = useState<GlideTrack>(HIDDEN);
  const rafRef = useRef<number | null>(null);

  const sync = useCallback(
    (animate: boolean) => {
      const container = containerRef.current;
      if (!container) return;
      const measure = (key: string | null) => {
        const el = key === null ? undefined : itemsRef.current.get(key);
        return el ? measureInContainer(container, el) : null;
      };
      const activeRect = measure(activeKey);
      const hoverRect = measure(hoveredKey);
      setActive((prev) => nextTrack(prev, activeRect, animate));
      setHover((prev) => nextTrack(prev, hoverRect, animate));
      // 瞬时落位那一帧之后再打开滑动过渡
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        setActive(armTrack);
        setHover(armTrack);
      });
    },
    [activeKey, hoveredKey],
  );

  const syncRef = useRef(sync);
  useLayoutEffect(() => {
    syncRef.current = sync;
    sync(true);
  }, [sync, layoutDeps]);

  // 窗口缩放、容器尺寸变化、网络字体加载完成后重新测量（不做动画，避免漂移）。
  // 只在挂载时订阅一次：若随每次悬停重建 ResizeObserver，它订阅时的首次回调会打断正在进行的滑动
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const remeasure = () => syncRef.current(false);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(remeasure) : null;
    observer?.observe(container);
    window.addEventListener("resize", remeasure);
    document.fonts?.addEventListener("loadingdone", remeasure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", remeasure);
      document.fonts?.removeEventListener("loadingdone", remeasure);
    };
  }, []);

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const setItemRef = useCallback((key: string) => {
    return (node: HTMLElement | null) => {
      if (node) itemsRef.current.set(key, node);
      else itemsRef.current.delete(key);
    };
  }, []);

  const bindItem = useCallback(
    (key: string) => ({
      ref: setItemRef(key),
      // 触屏点按不算悬停，否则手指离开后背板会一直停在点过的那一项上
      onPointerEnter: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType !== "touch") setHoveredKey(key);
      },
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if ((event.target as HTMLElement).matches?.(":focus-visible")) setHoveredKey(key);
      },
    }),
    [setItemRef],
  );

  const bindContainer = useCallback(
    () => ({
      ref: containerRef,
      onPointerLeave: () => setHoveredKey(null),
      onBlur: (event: FocusEvent<T>) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !containerRef.current?.contains(next)) setHoveredKey(null);
      },
    }),
    [],
  );

  return {
    hoveredKey,
    active,
    hover,
    ready: active.shown,
    bindItem,
    bindContainer,
  };
}
