"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { notebookPrintRatio } from "../lib/notebook";
import { normalizeLightboxSrc, notifyLightboxImageError, subscribeLightboxImageError } from "./image-lightbox";
import { useT } from "./locale-provider";

export type NotebookPrintImage = { src: string; alt: string; width?: number; height?: number };

// 用胶带贴在纸上的一张图，点了放大（灯箱在外层）。loose：单张照片留白边、贴得歪一点；漫画贴正，台词好读
export default function NotebookPrint({ image, loose }: { image: NotebookPrintImage; loose: boolean }) {
  const t = useT().notebook;
  const [failed, setFailed] = useState(false);
  // 图读好没有（脚本刚接手、还不知道时不写）：没读好之前整张相纸连胶带都先不贴，读好了一起出来（notebook.css）
  const [ready, setReady] = useState<boolean>();
  // 图读出来的真实比例：索引里没写宽高、或者写的和图对不上时，相纸按它贴，不硬压成方的
  const [natural, setNatural] = useState<number>();
  const { src, alt, width, height } = image;
  const ratio = notebookPrintRatio(width, height, natural);

  // 同一张图在灯箱里先读取失败时，纸上也换成提示
  useEffect(() => subscribeLightboxImageError((broken) => broken === normalizeLightboxSrc(src) && setFailed(true)), [src]);

  const fail = () => {
    setFailed(true);
    notifyLightboxImageError(src);
  };
  const loaded = (img: HTMLImageElement) => {
    if (img.naturalWidth === 0) return fail();
    setNatural(img.naturalWidth / img.naturalHeight);
    setReady(true);
  };

  if (failed) return <p className="notebook-print-failed">{t.imageFailed}{alt && <span lang="zh-CN">{alt}</span>}</p>;
  return (
    <button
      type="button"
      className="notebook-print"
      data-loose={loose ? "" : undefined}
      data-ready={ready}
      aria-label={alt ? t.zoomOf(alt) : t.zoom}
      style={ratio ? ({ "--ratio": ratio } as CSSProperties) : undefined}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 走站点私有仓白名单流式代理 /api/notebook/media */}
      <img
        // 放进页面时：水合前、或者先前就读好（或读取失败）的直接算数，没读好的先藏着等
        ref={(img) => {
          if (img?.complete) loaded(img);
          else if (img) setReady(false);
        }}
        src={src}
        alt={alt}
        width={width}
        height={height}
        onLoad={(event) => {
          loaded(event.currentTarget);
          // 等了一会儿才到的：相纸淡着出来，不是啪地贴上去
          if (ready === false && !matchMedia("(prefers-reduced-motion: reduce)").matches) event.currentTarget.parentElement?.animate({ opacity: [0, 1] }, 200);
        }}
        onError={fail}
      />
    </button>
  );
}
