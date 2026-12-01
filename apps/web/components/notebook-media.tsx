"use client";

import { ImageOff } from "lucide-react";
import { useCallback, useState, type CSSProperties } from "react";
import { notebookImageLayout, notebookMediaUrl, type NotebookImage } from "../lib/notebook";
import { useT } from "./locale-provider";

const STRIP_RATIO = 2;
const LIGHTBOX_TALL_RATIO = 2.2;

// 按图片张数与自然宽高比自动排版（零手动枚举）：长竖条限宽不限高，2/3/4 张自适应网格；省略宽高时挂载/加载后按自然尺寸切换长竖条
export default function NotebookMedia({
  images,
  overrideSrcs,
}: {
  images: readonly NotebookImage[];
  overrideSrcs?: readonly string[];
}) {
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const [measured, setMeasured] = useState<{ src: string; strip: boolean; tall: boolean } | null>(null);
  const t = useT().notebook;

  const singleSrc = images.length === 1 ? (overrideSrcs?.[0] ?? notebookMediaUrl(images[0])) : null;
  const measureSingle = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || !singleSrc || !img.complete || img.naturalWidth <= 0) return;
      const ratio = img.naturalHeight / img.naturalWidth;
      const strip = ratio > STRIP_RATIO;
      const tall = ratio > LIGHTBOX_TALL_RATIO;
      setMeasured((prev) =>
        prev && prev.src === singleSrc && prev.strip === strip && prev.tall === tall
          ? prev
          : { src: singleSrc, strip, tall },
      );
    },
    [singleSrc],
  );

  if (!images.length) return null;
  const singleMeasured = singleSrc !== null && measured?.src === singleSrc ? measured : null;
  const baseLayout = notebookImageLayout(images);
  const layout =
    baseLayout === "single" && !(images[0].width && images[0].height) && singleMeasured?.strip ? "strip" : baseLayout;
  const preserveNaturalRatio = layout === "strip" || layout === "single";

  return (
    <div className="notebook-media" data-layout={layout} role="group" aria-label={t.mediaGroup}>
      {images.map((image, index) => {
        const src = overrideSrcs?.[index] ?? notebookMediaUrl(image);
        const hasDims = Boolean(image.width && image.height);
        const isTall = hasDims
          ? image.height! / image.width! > LIGHTBOX_TALL_RATIO
          : index === 0 && Boolean(singleMeasured?.tall);
        const aspectStyle: CSSProperties | undefined =
          preserveNaturalRatio && image.width && image.height
            ? { aspectRatio: `${image.width} / ${image.height}` }
            : undefined;

        if (failed[index]) {
          return (
            <figure
              key={`${image.path}:${image.hash}:${index}`}
              className="notebook-media-error"
              role="img"
              aria-label={image.alt ? t.imageFailedOf(image.alt) : t.imageFailed}
            >
              <span className="notebook-icon-box" aria-hidden="true">
                <ImageOff size={18} strokeWidth={1.5} />
              </span>
              <span className="notebook-media-error-title">{t.imageFailed}</span>
              {image.alt && (
                <span className="notebook-media-error-alt" lang="zh-CN">
                  {image.alt}
                </span>
              )}
            </figure>
          );
        }

        return (
          <button
            key={`${image.path}:${image.hash}:${index}`}
            type="button"
            className="notebook-zoom"
            data-tall={isTall ? "" : undefined}
            aria-label={image.alt ? t.zoomOf(image.alt) : t.zoom}
            style={aspectStyle}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- 走站点私有仓白名单流式代理 /api/notebook/media */}
            <img
              ref={images.length === 1 && !hasDims ? measureSingle : undefined}
              className="notebook-image"
              src={src}
              alt={image.alt ?? ""}
              width={image.width}
              height={image.height}
              loading="lazy"
              decoding="async"
              data-tall={isTall ? "" : undefined}
              onLoad={images.length === 1 && !hasDims ? (event) => measureSingle(event.currentTarget) : undefined}
              onError={() => setFailed((current) => (current[index] ? current : { ...current, [index]: true }))}
            />
          </button>
        );
      })}
    </div>
  );
}
