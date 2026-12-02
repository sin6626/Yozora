"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent } from "react";

export type GlideRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type GlideState = {
  rect: GlideRect;
  gliding: boolean;
  mode: "hover" | "active";
};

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

// 共享 GPU 焦点悬浮与激活指示器测量 Hook（基于 ResizeObserver，首帧落位无飞入，窗口缩放零错位）
export function useGlidingIndicator<T extends HTMLElement = HTMLElement>({
  activeKey,
  returnToActive = false,
  layoutDeps = "",
}: {
  activeKey: string | null;
  returnToActive?: boolean;
  layoutDeps?: string;
}) {
  const containerRef = useRef<T | null>(null);
  const itemsRef = useRef(new Map<string, HTMLElement>());
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [activeRect, setActiveRect] = useState<GlideRect | null>(null);
  const [activeGliding, setActiveGliding] = useState(false);
  const [focusRect, setFocusRect] = useState<GlideRect | null>(null);
  const [focusGliding, setFocusGliding] = useState(false);

  const hadActiveRef = useRef(false);
  const hadFocusRef = useRef(false);
  const rafActiveRef = useRef<number | null>(null);
  const rafFocusRef = useRef<number | null>(null);

  const focusKey = hoveredKey ?? (returnToActive ? activeKey : null);
  const focusMode: "hover" | "active" = hoveredKey !== null ? "hover" : "active";

  const remeasure = useCallback(
    (animate: boolean) => {
      const container = containerRef.current;
      if (!container) return;

      const activeEl = activeKey !== null ? itemsRef.current.get(activeKey) ?? null : null;
      const nextActive = activeEl ? measureInContainer(container, activeEl) : null;
      if (!nextActive) {
        hadActiveRef.current = false;
        setActiveGliding(false);
        setActiveRect(null);
      } else {
        const shouldGlide = animate && hadActiveRef.current;
        setActiveGliding(shouldGlide);
        setActiveRect((prev) => (sameRect(prev, nextActive) ? prev : nextActive));
        if (!hadActiveRef.current) {
          hadActiveRef.current = true;
          if (rafActiveRef.current !== null) cancelAnimationFrame(rafActiveRef.current);
          rafActiveRef.current = requestAnimationFrame(() => setActiveGliding(true));
        }
      }

      const focusEl = focusKey !== null ? itemsRef.current.get(focusKey) ?? null : null;
      const nextFocus = focusEl ? measureInContainer(container, focusEl) : null;
      if (!nextFocus) {
        hadFocusRef.current = false;
        setFocusGliding(false);
        setFocusRect(null);
      } else {
        const shouldGlide = animate && hadFocusRef.current;
        setFocusGliding(shouldGlide);
        setFocusRect((prev) => (sameRect(prev, nextFocus) ? prev : nextFocus));
        if (!hadFocusRef.current) {
          hadFocusRef.current = true;
          if (rafFocusRef.current !== null) cancelAnimationFrame(rafFocusRef.current);
          rafFocusRef.current = requestAnimationFrame(() => setFocusGliding(true));
        }
      }
    },
    [activeKey, focusKey],
  );

  useLayoutEffect(() => {
    remeasure(true);
  }, [remeasure, layoutDeps]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleResize = () => remeasure(false);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(handleResize);
      observer.observe(container);
    }
    window.addEventListener("resize", handleResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", handleResize);
      if (rafActiveRef.current !== null) cancelAnimationFrame(rafActiveRef.current);
      if (rafFocusRef.current !== null) cancelAnimationFrame(rafFocusRef.current);
    };
  }, [remeasure]);

  const setItemRef = useCallback((key: string) => {
    return (node: HTMLElement | null) => {
      if (node) itemsRef.current.set(key, node);
      else itemsRef.current.delete(key);
    };
  }, []);

  const bindItem = useCallback(
    (key: string) => ({
      ref: setItemRef(key),
      onPointerEnter: () => setHoveredKey(key),
      onFocus: () => setHoveredKey(key),
    }),
    [setItemRef],
  );

  const bindContainer = useCallback(
    () => ({
      ref: containerRef,
      onPointerLeave: () => setHoveredKey(null),
      onBlur: (event: FocusEvent<T>) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !containerRef.current?.contains(next)) {
          setHoveredKey(null);
        }
      },
    }),
    [],
  );

  return {
    hoveredKey,
    active: activeRect ? { rect: activeRect, gliding: activeGliding } : null,
    focus: focusRect ? ({ rect: focusRect, gliding: focusGliding, mode: focusMode } satisfies GlideState) : null,
    bindItem,
    bindContainer,
  };
}
