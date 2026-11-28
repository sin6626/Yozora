"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import CodeCopy from "./code-copy";
import ImageLightbox from "./image-lightbox";
import { useT } from "./locale-provider";
import PlateLivePhoto from "./plate-live-photo";

const imageFrame = ".editor-image figure > div";

// Keep Suzuri's server-rendered captions, alignment, sizing and code tokens intact.
// Only interactive controls are mounted into the existing frames after hydration.
export default function PlateInteractions({ children, variant }: { children: ReactNode; variant: "article" | "note" }) {
  const root = useRef<HTMLDivElement>(null);
  const t = useT().lightbox;
  const [controls, setControls] = useState<ReactNode[]>([]);
  useEffect(() => {
    const body = root.current;
    if (!body) return;
    const portals: ReactNode[] = [];
    for (const frame of body.querySelectorAll(imageFrame)) {
      const image = frame.querySelector("img");
      if (image) portals.push(createPortal(<button type="button" className="plate-zoom" aria-label={image.alt || t.view} />, frame, String(portals.length)));
    }
    for (const code of body.querySelectorAll(".editor-codeBlock pre code")) {
      const frame = code.parentElement?.parentElement;
      if (frame) portals.push(createPortal(<CodeCopy code={code.textContent ?? ""} className="plate-code-copy" />, frame, String(portals.length)));
    }
    for (const frame of body.querySelectorAll<HTMLElement>("[data-suzuri-live-photo][data-video-url]")) {
      const cover = frame.querySelector("img");
      const badge = frame.querySelector("span");
      if (badge && cover && frame.dataset.videoUrl) portals.push(createPortal(
        <PlateLivePhoto frame={frame} badge={badge} url={cover.src} videoUrl={frame.dataset.videoUrl} />, frame, String(portals.length),
      ));
    }
    setControls(portals);
  }, [children, t.view]);

  return (
    <ImageLightbox itemSelector={imageFrame} groupSelector=".article-plate">
      <div ref={root} className="article-plate" data-variant={variant}>{children}{controls}</div>
    </ImageLightbox>
  );
}
