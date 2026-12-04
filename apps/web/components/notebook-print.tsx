"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { normalizeLightboxSrc, notifyLightboxImageError, subscribeLightboxImageError } from "./image-lightbox";
import { useT } from "./locale-provider";

export type NotebookPrintImage = { src: string; alt: string; width?: number; height?: number };

// 用胶带贴在纸上的一张图，点了放大（灯箱在外层）。loose：单张照片留白边、贴得歪一点；漫画贴正，台词好读
export default function NotebookPrint({ image, loose, lazy }: { image: NotebookPrintImage; loose: boolean; lazy?: boolean }) {
  const t = useT().notebook;
  const [failed, setFailed] = useState(false);
  const { src, alt, width, height } = image;

  // 同一张图在灯箱里先读取失败时，纸上也换成提示
  useEffect(() => subscribeLightboxImageError((broken) => broken === normalizeLightboxSrc(src) && setFailed(true)), [src]);

  const fail = () => {
    setFailed(true);
    notifyLightboxImageError(src);
  };

  if (failed) return <p className="notebook-print-failed">{t.imageFailed}{alt && <span lang="zh-CN">{alt}</span>}</p>;
  return (
    <button
      type="button"
      className="notebook-print"
      data-loose={loose ? "" : undefined}
      aria-label={alt ? t.zoomOf(alt) : t.zoom}
      style={width && height ? ({ "--ratio": width / height } as CSSProperties) : undefined}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 走站点私有仓白名单流式代理 /api/notebook/media */}
      <img
        ref={(img) => { if (img?.complete && img.naturalWidth === 0) fail(); }} // 水合前就读取失败的
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading={lazy ? "lazy" : undefined}
        onError={fail}
      />
    </button>
  );
}
