"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useT } from "./locale-provider";
import "./image-lightbox.css";

const TALL_IMAGE_RATIO = 2.2;

export type LightboxImageItem = { id: string; src: string; alt: string; explicitTall: boolean; tall: boolean };
export type LightboxState<T extends { src: string } = LightboxImageItem> = { images: T[]; index: number };

const imageErrorListeners = new Set<(normalizedSrc: string) => void>();

export function normalizeLightboxSrc(src: string): string {
  const trimmed = src.trim();
  if (!trimmed) return "";
  try {
    if (typeof window !== "undefined" && window.location?.href) {
      return new URL(trimmed, window.location.href).href;
    }
  } catch {}
  return trimmed;
}

export function subscribeLightboxImageError(listener: (normalizedSrc: string) => void): () => void {
  imageErrorListeners.add(listener);
  return () => {
    imageErrorListeners.delete(listener);
  };
}

export function notifyLightboxImageError(src: string): void {
  const normalized = normalizeLightboxSrc(src);
  if (!normalized) return;
  for (const listener of imageErrorListeners) listener(normalized);
}

// 从已打开灯箱的图片列表中移除异步加载失败项，保持当前图不跳图或在当前图失败时切到相邻有效图
export function pruneLightboxImage<T extends { src: string }>(
  shown: LightboxState<T> | null,
  failedSrc: string,
): LightboxState<T> | null {
  if (!shown || !failedSrc) return shown;
  const target = normalizeLightboxSrc(failedSrc);
  if (!target) return shown;

  const nextImages: T[] = [];
  let nextIndex = -1;
  let removedBeforeCurrent = 0;

  for (let i = 0; i < shown.images.length; i++) {
    const item = shown.images[i];
    if (normalizeLightboxSrc(item.src) === target) {
      if (i < shown.index) removedBeforeCurrent += 1;
      continue;
    }
    if (i === shown.index) nextIndex = nextImages.length;
    nextImages.push(item);
  }

  if (nextImages.length === shown.images.length) return shown;
  if (nextImages.length === 0) return null;
  if (nextIndex === -1) {
    const shifted = Math.max(0, shown.index - removedBeforeCurrent);
    nextIndex = Math.min(shifted, nextImages.length - 1);
  }
  return { images: nextImages, index: nextIndex };
}

function detectTall(element: Element, img: HTMLImageElement | null): { explicitTall: boolean; tall: boolean } {
  const explicitTall = element.hasAttribute("data-tall") || Boolean(img?.hasAttribute("data-tall"));
  if (explicitTall) return { explicitTall: true, tall: true };
  if (img && img.naturalWidth > 0) {
    return { explicitTall: false, tall: img.naturalHeight / img.naturalWidth > TALL_IMAGE_RATIO };
  }
  const attrW = Number(img?.getAttribute("width"));
  const attrH = Number(img?.getAttribute("height"));
  const attrTall = attrW > 0 && attrH > 0 && attrH / attrW > TALL_IMAGE_RATIO;
  return { explicitTall: false, tall: attrTall };
}

// 点图片放大：包住一段服务端渲染的内容，点到 itemSelector（包着 <img> 的按钮）或 [data-lightbox-open] 触发器时弹出全屏查看。
// 同一个 groupSelector 里的几张图可以左右切换（按钮或方向键）；点遮罩空白处或关闭按钮立刻关闭，长竖图（高宽比 > 2.2）纵向滑读且点击图片本身不误关。
export default function ImageLightbox({
  itemSelector,
  groupSelector,
  lift = false,
  children,
}: {
  itemSelector: string;
  groupSelector: string;
  lift?: boolean; // 图从原来的位置飞到眼前，关上时飞回去；原处那张标 data-lifted，由用它的地方决定藏不藏
  children: ReactNode;
}) {
  const [session, setSession] = useState<{ open: boolean; shown: LightboxState | null }>({ open: false, shown: null });
  const popupRef = useRef<HTMLDivElement>(null);
  const sources = useRef(new Map<string, Element>());
  const flown = useRef(false);
  const t = useT().lightbox;
  const { open, shown } = session;
  const image = shown?.images[shown.index];
  const activeImageId = open ? (image?.id ?? null) : null;

  // 仅当实际切换到了另一张不同稳定 id 的图片时才重置滚动位置，同组其他图异步失败不影响当前长图阅读进度
  useEffect(() => {
    if (activeImageId === null) return;
    popupRef.current?.scrollTo({ top: 0 });
  }, [activeImageId]);

  useEffect(() => {
    if (!open) return;
    return subscribeLightboxImageError((failedSrc) => {
      setSession((current) => {
        if (!current.open || !current.shown) return current;
        const next = pruneLightboxImage(current.shown, failedSrc);
        if (next === current.shown) return current;
        if (next === null) return { open: false, shown: null };
        return { open: true, shown: next };
      });
    });
  }, [open]);

  // 原处那张图现在的位置，换算成大图的起点（或终点）
  const fly = (img: HTMLImageElement, id: string, back: boolean) => {
    const item = sources.current.get(id);
    const source = item?.querySelector("img");
    const from = source?.getBoundingClientRect();
    if (!item || !source || !from?.width || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // 还在飞过来的路上就关（双击）：从眼下的位置往回飞，终点仍按落定后的位置算，不然会落偏了再跳回去
    const now = getComputedStyle(img).transform;
    for (const flight of img.getAnimations()) flight.cancel();
    const to = img.getBoundingClientRect();
    if (!to.width) return;
    // 原处那张贴歪了多少（rotate），飞的这张也歪多少，落回去才严丝合缝
    const tilt = getComputedStyle(item).rotate;
    const away = `translate(${from.x + from.width / 2 - to.x - to.width / 2}px, ${from.y + from.height / 2 - to.y - to.height / 2}px) rotate(${tilt.endsWith("deg") && !tilt.includes(" ") ? tilt : "0deg"}) scale(${parseFloat(getComputedStyle(source).width) / to.width})`;
    img.animate({ transform: back ? [now, away] : [away, "none"] }, { duration: back ? 300 : 420, easing: back ? "cubic-bezier(0.4, 0, 0.3, 1)" : "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: back ? "forwards" : "none" });
  };
  const markLifted = (id: string | null) => {
    for (const [key, element] of sources.current) element.toggleAttribute("data-lifted", key === id);
  };

  const setOpen = (nextOpen: boolean) => {
    const img = popupRef.current?.querySelector<HTMLImageElement>(".lightbox-image");
    if (lift && !nextOpen && open && img && image) fly(img, image.id, true);
    setSession((current) => (current.open === nextOpen ? current : { ...current, open: nextOpen }));
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target as Element;
    const item = target.closest(itemSelector);
    const trigger = item ? null : target.closest("[data-lightbox-open]");
    if (!item && !trigger) return;
    const anchor = item ?? trigger!;
    const group = anchor.closest(groupSelector) ?? anchor;
    const items = [...group.querySelectorAll(itemSelector)];
    const validEntries = items
      .map((element, origIndex) => {
        const img = element.querySelector("img");
        const src = img?.currentSrc || img?.src || "";
        const broken = Boolean(img && img.complete && img.naturalWidth === 0);
        if (!src || broken) return null;
        const { explicitTall, tall } = detectTall(element, img);
        return { element, item: { id: `${origIndex}:${src}`, src, alt: img?.alt ?? "", explicitTall, tall } };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (validEntries.length === 0) return;
    const images = validEntries.map((entry) => entry.item);
    sources.current = new Map(validEntries.map((entry) => [entry.item.id, entry.element]));
    flown.current = false;
    const requested = trigger
      ? Number(trigger.getAttribute("data-lightbox-open"))
      : validEntries.findIndex((entry) => entry.element === item);
    if (!trigger && requested < 0) return;
    const index = Number.isInteger(requested) && requested >= 0 && requested < images.length ? requested : 0;
    setSession({ open: true, shown: { images, index } });
  };

  const step = (delta: number) => {
    setSession((current) =>
      current.shown
        ? {
            ...current,
            shown: {
              ...current.shown,
              index: (current.shown.index + delta + current.shown.images.length) % current.shown.images.length,
            },
          }
        : current,
    );
  };

  const isTall = Boolean(image?.tall);
  const many = (shown?.images.length ?? 0) > 1;

  return (
    <div onClick={onClick}>
      {children}
      <Dialog.Root
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(isOpen) => {
          if (isOpen) return;
          if (lift) markLifted(null);
          setSession((current) => (current.open ? current : { open: false, shown: null }));
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="lightbox-backdrop" />
          <Dialog.Popup
            ref={popupRef}
            className="lightbox"
            data-tall={isTall ? "" : undefined}
            data-lift={lift ? "" : undefined}
            aria-label={t.view}
            onKeyDown={(event) => {
              if (!many) return;
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                step(-1);
              }
              if (event.key === "ArrowRight") {
                event.preventDefault();
                step(1);
              }
            }}
            onClick={(event) => {
              if ((event.target as Element).closest("button, .lightbox-count")) return;
              // 长竖图纵向阅读时点图片或拖滚动条不误关闭，仅点击背景留白区域关闭；普通图点遮罩空白或图片关闭
              if (isTall) {
                if (event.target === event.currentTarget && event.clientX < event.currentTarget.clientWidth) {
                  setOpen(false);
                }
                return;
              }
              setOpen(false);
            }}
          >
            <Dialog.Title className="sr-only">{t.view}</Dialog.Title>
            {image && (
              // eslint-disable-next-line @next/next/no-img-element -- 放大原图，地址来自正文
              <img
                key={image.id}
                className="lightbox-image"
                src={image.src}
                alt={image.alt}
                onError={() => notifyLightboxImageError(image.src)}
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (naturalWidth <= 0) return;
                  if (lift) {
                    event.currentTarget.dataset.ready = "";
                    if (!flown.current) fly(event.currentTarget, image.id, false);
                    flown.current = true;
                    markLifted(image.id);
                  }
                  const measuredTall = naturalHeight / naturalWidth > TALL_IMAGE_RATIO;
                  const loadedId = image.id;
                  setSession((current) => {
                    if (!current.shown) return current;
                    const idx = current.shown.images.findIndex((entry) => entry.id === loadedId);
                    if (idx < 0) return current;
                    const active = current.shown.images[idx];
                    const nextTall = active.explicitTall || measuredTall;
                    if (active.tall === nextTall) return current;
                    const nextImages = current.shown.images.slice();
                    nextImages[idx] = { ...active, tall: nextTall };
                    return { ...current, shown: { ...current.shown, images: nextImages } };
                  });
                }}
              />
            )}
            <Dialog.Close className="lightbox-button lightbox-close" aria-label={t.close}>
              <X size={20} />
            </Dialog.Close>
            {many && shown && (
              <>
                <button
                  type="button"
                  className="lightbox-button lightbox-prev"
                  aria-label={t.prev}
                  onClick={(event) => {
                    event.stopPropagation();
                    step(-1);
                  }}
                >
                  <ChevronLeft size={22} />
                </button>
                <button
                  type="button"
                  className="lightbox-button lightbox-next"
                  aria-label={t.next}
                  onClick={(event) => {
                    event.stopPropagation();
                    step(1);
                  }}
                >
                  <ChevronRight size={22} />
                </button>
                <p className="lightbox-count" aria-live="polite">
                  {shown.index + 1} / {shown.images.length}
                </p>
              </>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
