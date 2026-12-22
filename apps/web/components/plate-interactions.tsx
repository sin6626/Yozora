"use client";

import { bindAiDialogue } from "@suzuri/editor/ai-dialogue";
import type { SuzuriStaticGalleryContext } from "@suzuri/editor/static";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import ImageLightbox from "./image-lightbox";
import { useT } from "./locale-provider";
import { useResolvedTheme } from "./use-resolved-theme";

function placeholderBgStyle(placeholderUrl: string | undefined): CSSProperties | undefined {
  if (!placeholderUrl) return undefined;
  return {
    backgroundImage: `url(${placeholderUrl})`,
    backgroundPosition: "center",
    backgroundSize: "cover",
  };
}

function toggleSpoilerElement(spoiler: HTMLElement): void {
  const isRevealed = spoiler.getAttribute("data-revealed") === "true";
  if (isRevealed) {
    spoiler.removeAttribute("data-revealed");
    spoiler.blur();
  } else {
    spoiler.setAttribute("data-revealed", "true");
  }
}

function getGalleryTrackClass(
  layout: SuzuriStaticGalleryContext["layout"],
  columns: SuzuriStaticGalleryContext["columns"],
): string {
  if (layout === "carousel") {
    return "suzuri-gallery-carousel flex gap-3 overflow-x-auto pb-2 snap-x snap-proximity scroll-smooth";
  }
  if (layout === "masonry") {
    const cols =
      columns === 2
        ? "columns-1 sm:columns-2"
        : columns === 4
          ? "columns-2 md:columns-4"
          : "columns-1 sm:columns-2 md:columns-3";
    return `suzuri-gallery-masonry gap-3 space-y-3 ${cols}`;
  }
  const cols =
    columns === 2
      ? "grid-cols-1 sm:grid-cols-2"
      : columns === 4
        ? "grid-cols-2 md:grid-cols-4"
        : "grid-cols-1 sm:grid-cols-2 md:grid-cols-3";
  return `suzuri-gallery-grid grid gap-3 ${cols}`;
}

export function PlateGallery({
  columns,
  items,
  layout,
  placeholderUrls,
}: SuzuriStaticGalleryContext) {
  const t = useT().lightbox;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [navState, setNavState] = useState({ canPrev: false, canNext: false });

  const syncScroll = useCallback(() => {
    const track = trackRef.current;
    if (!track || layout !== "carousel") {
      setNavState({ canPrev: false, canNext: false });
      return;
    }
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const canPrev = track.scrollLeft > 4;
    const canNext = maxScroll - track.scrollLeft > 4 || (maxScroll === 0 && items.length > 1);
    setNavState((prev) =>
      prev.canPrev === canPrev && prev.canNext === canNext ? prev : { canPrev, canNext },
    );
  }, [items.length, layout]);

  useEffect(() => {
    syncScroll();
    const track = trackRef.current;
    if (!track || layout !== "carousel" || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncScroll);
    observer.observe(track);
    return () => observer.disconnect();
  }, [layout, syncScroll]);

  const scrollByDirection = (direction: -1 | 1) => {
    const track = trackRef.current;
    if (!track) return;
    const step = Math.max(240, Math.round(track.clientWidth * 0.65));
    if (typeof track.scrollBy === "function") {
      track.scrollBy({ left: direction * step, behavior: "smooth" });
    } else {
      track.scrollLeft += direction * step;
    }
    syncScroll();
  };

  if (items.length === 0) return null;

  return (
    <div className="plate-gallery relative" data-gallery-layout={layout} data-gallery-columns={columns}>
      <div
        ref={layout === "carousel" ? trackRef : undefined}
        className={getGalleryTrackClass(layout, columns)}
        onScroll={layout === "carousel" ? syncScroll : undefined}
      >
        {items.map((item, idx) => (
          <figure
            key={`${item.url}-${idx}`}
            className={`suzuri-gallery-item group/gal relative m-0 overflow-hidden rounded-lg border border-border/70 bg-muted/25 ${
              layout === "masonry" ? "break-inside-avoid" : ""
            } ${layout === "carousel" ? "w-[78%] shrink-0 snap-start sm:w-[62%]" : ""}`}
          >
            <button
              type="button"
              className={`plate-zoom block w-full cursor-zoom-in overflow-hidden bg-muted/40 p-0 text-start border-0 ${
                layout === "grid"
                  ? "aspect-[4/3]"
                  : layout === "carousel"
                    ? "aspect-[16/10]"
                    : ""
              }`}
              style={placeholderBgStyle(placeholderUrls?.[idx])}
              aria-label={item.alt || t.view}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.url}
                alt={item.alt ?? ""}
                width={item.width}
                height={item.height}
                loading="lazy"
                decoding="async"
                className={`block w-full transition-transform duration-300 ease-out group-hover/gal:scale-[1.03] ${
                  layout === "masonry" ? "h-auto object-cover" : "size-full object-cover"
                }`}
              />
            </button>
            {item.caption && (
              <figcaption className="border-t border-border/50 px-2.5 py-1.5 text-xs text-muted-foreground">
                {item.caption}
              </figcaption>
            )}
          </figure>
        ))}
      </div>

      {layout === "carousel" && items.length > 1 && (
        <>
          {navState.canPrev && (
            <button
              type="button"
              aria-label={t.prev}
              className="plate-gallery-nav plate-gallery-prev"
              onClick={() => scrollByDirection(-1)}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
          )}
          {navState.canNext && (
            <button
              type="button"
              aria-label={t.next}
              className="plate-gallery-nav plate-gallery-next"
              onClick={() => scrollByDirection(1)}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </>
      )}
    </div>
  );
}

// Client enhancer for server-rendered Suzuri Plate content:
// 1) Wires single images & galleries (.plate-zoom) into Yozora's ImageLightbox;
// 2) Toggles inline [data-spoiler="true"] on click/keyboard while preserving links once revealed;
// 3) Handles in-article #anchor navigation (TOC & suzuri--fn-* footnotes), opening closed ancestor
//    <details> before scrolling and updating hash via history.replaceState without ViewTransition jitter;
// 4) Binds @suzuri/editor/ai-dialogue streaming player on mount, skips on rebind (document/participants/theme
//    changes) to prevent replaying, and disposes cleanly on unmount.
export default function PlateInteractions({
  children,
  variant,
  aiDialogueKey,
}: {
  children: ReactNode;
  variant: "article" | "note";
  aiDialogueKey?: string;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const aiDialogueBoundRef = useRef<readonly unknown[] | null>(null);
  const theme = useResolvedTheme();

  useEffect(() => {
    const container = rootRef.current;
    if (!container) return;
    const controller = bindAiDialogue(container);
    const bound = aiDialogueBoundRef.current;
    // StrictMode re-runs the effect with the same inputs; only changed inputs count as a rebind.
    const inputs = [aiDialogueKey, theme];
    if (bound && inputs.some((input, index) => input !== bound[index])) {
      controller.skip();
    }
    aiDialogueBoundRef.current = inputs;
    return () => controller.dispose();
  }, [aiDialogueKey, theme]);

  const handleClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    const container = rootRef.current;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (!container || !targetEl) return;

    // 1. Spoiler click-to-toggle reveal (preserving link/button interaction once already revealed).
    const spoiler = targetEl.closest<HTMLElement>('[data-spoiler="true"]');
    if (spoiler && container.contains(spoiler)) {
      const isRevealed = spoiler.getAttribute("data-revealed") === "true";
      const innerInteractive = targetEl.closest<HTMLElement>("a[href], button");
      const isInteractiveTarget =
        innerInteractive !== null &&
        innerInteractive !== spoiler &&
        container.contains(innerInteractive) &&
        (spoiler.contains(innerInteractive) || innerInteractive.contains(spoiler));

      if (!isRevealed) {
        if (isInteractiveTarget) {
          event.preventDefault();
          event.stopPropagation();
        }
        toggleSpoilerElement(spoiler);
        return;
      }
      if (!isInteractiveTarget) {
        toggleSpoilerElement(spoiler);
        return;
      }
    }

    // 2. Scoped in-article #anchor navigation (TOC + Footnote) with automatic <details> expansion.
    const anchor = targetEl.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor || !container.contains(anchor)) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const rawHref = anchor.getAttribute("href");
    if (!rawHref || rawHref.length <= 1) return;

    const rawId = rawHref.slice(1);
    let decodedId = rawId;
    try {
      decodedId = decodeURIComponent(rawId);
    } catch {
      decodedId = rawId;
    }

    const destination = Array.from(container.querySelectorAll<HTMLElement>("[id]")).find(
      (el) => el.id === decodedId || el.id === rawId,
    );
    if (!destination) return;

    event.preventDefault();

    let cursor: HTMLElement | null = destination.parentElement;
    while (cursor && container.contains(cursor)) {
      if (cursor.tagName === "DETAILS" && !(cursor as HTMLDetailsElement).open) {
        (cursor as HTMLDetailsElement).open = true;
      }
      cursor = cursor.parentElement;
    }

    for (const prev of container.querySelectorAll<HTMLElement>('[data-reader-anchor-target="true"]')) {
      prev.removeAttribute("data-reader-anchor-target");
    }
    destination.setAttribute("data-reader-anchor-target", "true");
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    destination.scrollIntoView({ behavior, block: "start" });
    history.replaceState(history.state, "", `#${encodeURIComponent(destination.id)}`);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const targetEl = event.target instanceof HTMLElement ? event.target : null;
    if (!targetEl || targetEl.getAttribute("data-spoiler") !== "true") return;
    event.preventDefault();
    toggleSpoilerElement(targetEl);
  };

  return (
    <ImageLightbox itemSelector=".plate-zoom" groupSelector=".article-plate">
      <div
        ref={rootRef}
        className="article-plate"
        data-variant={variant}
        onClickCapture={handleClickCapture}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </ImageLightbox>
  );
}
