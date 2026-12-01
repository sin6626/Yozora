"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useT } from "./locale-provider";
import "./image-lightbox.css";

const TALL_IMAGE_RATIO = 2.2;

type LightboxItem = { src: string; alt: string; explicitTall: boolean; tall: boolean };
type Shown = { images: LightboxItem[]; index: number };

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

// 点图片放大：包住一段服务端渲染的内容，点到 itemSelector（包着 <img> 的按钮）时弹出全屏查看。
// 同一个 groupSelector 里的几张图可以左右切换（按钮或方向键）；普通图点空白处或图片关闭，长竖图（高宽比 > 2.2）切换为纵向滚动阅读模式。
export default function ImageLightbox({ itemSelector, groupSelector, children }: { itemSelector: string; groupSelector: string; children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const t = useT().lightbox;

  const onClick = (event: MouseEvent) => {
    const item = (event.target as Element).closest(itemSelector);
    if (!item) return;
    const group = item.closest(groupSelector) ?? item;
    const items = [...group.querySelectorAll(itemSelector)];
    const images = items.map((element) => {
      const img = element.querySelector("img");
      const { explicitTall, tall } = detectTall(element, img);
      return { src: img?.currentSrc || img?.src || "", alt: img?.alt ?? "", explicitTall, tall };
    });
    setShown({ images, index: Math.max(0, items.indexOf(item)) });
    setOpen(true);
  };

  const step = (delta: number) => {
    setShown((current) => current && { ...current, index: (current.index + delta + current.images.length) % current.images.length });
    popupRef.current?.scrollTo({ top: 0 });
  };

  const image = shown?.images[shown.index];
  const activeIndex = shown?.index ?? -1;
  const isTall = Boolean(image?.tall);
  const many = (shown?.images.length ?? 0) > 1;

  return (
    <div onClick={onClick}>
      {children}
      <Dialog.Root open={open} onOpenChange={setOpen} onOpenChangeComplete={(isOpen) => !isOpen && setShown(null)}>
        <Dialog.Portal>
          <Dialog.Backdrop className="lightbox-backdrop" />
          <Dialog.Popup
            ref={popupRef}
            className="lightbox"
            data-tall={isTall ? "" : undefined}
            aria-label={t.view}
            onKeyDown={(event) => {
              if (!many) return;
              if (event.key === "ArrowLeft") step(-1);
              if (event.key === "ArrowRight") step(1);
            }}
            onClick={(event) => {
              if ((event.target as Element).closest("button")) return;
              // 长竖图纵向阅读时点图片或拖滚动条不误关闭，仅点击背景留白区域关闭；普通图保持原点击即关行为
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
                key={`${activeIndex}:${image.src}`}
                className="lightbox-image"
                src={image.src}
                alt={image.alt}
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (naturalWidth <= 0) return;
                  const measuredTall = naturalHeight / naturalWidth > TALL_IMAGE_RATIO;
                  setShown((current) => {
                    if (!current || current.index !== activeIndex) return current;
                    const active = current.images[current.index];
                    if (!active) return current;
                    const nextTall = active.explicitTall || measuredTall;
                    if (active.tall === nextTall) return current;
                    const nextImages = current.images.slice();
                    nextImages[current.index] = { ...active, tall: nextTall };
                    return { ...current, images: nextImages };
                  });
                }}
              />
            )}
            <Dialog.Close className="lightbox-button lightbox-close" aria-label={t.close}>
              <X size={20} />
            </Dialog.Close>
            {many && shown && (
              <>
                <button type="button" className="lightbox-button lightbox-prev" aria-label={t.prev} onClick={() => step(-1)}>
                  <ChevronLeft size={22} />
                </button>
                <button type="button" className="lightbox-button lightbox-next" aria-label={t.next} onClick={() => step(1)}>
                  <ChevronRight size={22} />
                </button>
                <p className="lightbox-count" aria-live="polite">{shown.index + 1} / {shown.images.length}</p>
              </>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
