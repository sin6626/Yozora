"use client";

import { ImageOff, Images } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { notebookImageLayout, notebookMediaUrl, type NotebookImage } from "../lib/notebook";
import { normalizeLightboxSrc, notifyLightboxImageError, subscribeLightboxImageError } from "./image-lightbox";
import { useT } from "./locale-provider";

const STRIP_RATIO = 2;
const LIGHTBOX_TALL_RATIO = 2.2;

type EntryMediaState = {
  failed: Readonly<Record<number, boolean>>;
  markFailed: (index: number) => void;
};

const EntryMediaContext = createContext<EntryMediaState | null>(null);

// 单条卡片媒体可用状态协调层：同步 NotebookMedia 的加载失败项与底行「N 张图」打开灯箱按钮
export function NotebookEntryMediaScope({ children }: { children: ReactNode }) {
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const markFailed = useCallback((index: number) => {
    setFailed((current) => (current[index] ? current : { ...current, [index]: true }));
  }, []);
  const value = useMemo(() => ({ failed, markFailed }), [failed, markFailed]);
  return <EntryMediaContext.Provider value={value}>{children}</EntryMediaContext.Provider>;
}

// 底行「N 张图」按钮：仅统计实际可用图片数量，全部加载失败时自动隐藏避免出现无响应按钮
export function NotebookGalleryButton({ total }: { total: number }) {
  const t = useT().notebook;
  const ctx = useContext(EntryMediaContext);
  const failedCount = ctx ? Object.keys(ctx.failed).length : 0;
  const available = Math.max(0, total - failedCount);
  if (available === 0) return null;

  return (
    <button
      type="button"
      className="notebook-act-btn"
      data-lightbox-open="0"
      aria-label={t.openGallery(available)}
    >
      <span className="notebook-act-icon" aria-hidden="true">
        <Images size={15} strokeWidth={1.5} />
      </span>
      <span className="notebook-tnum">{t.imageCount(available)}</span>
    </button>
  );
}

// 按图片张数与自然宽高比自动排版（零手动枚举）：长竖条限宽不限高，2/3/4 张自适应网格；省略宽高时挂载/加载后按自然尺寸切换长竖条
export default function NotebookMedia({
  images,
  overrideSrcs,
}: {
  images: readonly NotebookImage[];
  overrideSrcs?: readonly string[];
}) {
  const shared = useContext(EntryMediaContext);
  const [localFailed, setLocalFailed] = useState<Record<number, boolean>>({});
  const [measured, setMeasured] = useState<{ src: string; strip: boolean; tall: boolean } | null>(null);
  const t = useT().notebook;

  const failed = shared ? shared.failed : localFailed;
  const markFailed = useCallback(
    (index: number) => {
      if (shared) {
        shared.markFailed(index);
        return;
      }
      setLocalFailed((current) => (current[index] ? current : { ...current, [index]: true }));
    },
    [shared],
  );

  const resolvedSrcs = useMemo(
    () => images.map((image, index) => overrideSrcs?.[index] ?? notebookMediaUrl(image)),
    [images, overrideSrcs],
  );

  // 灯箱大图先失败时同步回写卡片失败状态与底行「N 张图」按钮计数
  useEffect(() => {
    if (!resolvedSrcs.length) return;
    return subscribeLightboxImageError((failedSrc) => {
      resolvedSrcs.forEach((src, index) => {
        if (normalizeLightboxSrc(src) === failedSrc) markFailed(index);
      });
    });
  }, [resolvedSrcs, markFailed]);

  const singleSrc = images.length === 1 ? resolvedSrcs[0] : null;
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
        const src = resolvedSrcs[index];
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
              ref={(img) => {
                if (!img) return;
                if (img.complete && img.naturalWidth === 0) {
                  markFailed(index);
                  notifyLightboxImageError(img.currentSrc || img.src || src);
                  return;
                }
                if (images.length === 1 && !hasDims) measureSingle(img);
              }}
              className="notebook-image"
              src={src}
              alt={image.alt ?? ""}
              width={image.width}
              height={image.height}
              loading="lazy"
              decoding="async"
              data-tall={isTall ? "" : undefined}
              onLoad={images.length === 1 && !hasDims ? (event) => measureSingle(event.currentTarget) : undefined}
              onError={(event) => {
                markFailed(index);
                notifyLightboxImageError(event.currentTarget.currentSrc || event.currentTarget.src || src);
              }}
            />
          </button>
        );
      })}
    </div>
  );
}
