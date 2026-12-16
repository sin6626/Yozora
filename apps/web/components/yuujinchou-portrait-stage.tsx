"use client";

export interface PortraitFocalPoint {
  readonly x: number;
  readonly y: number;
}

export interface YuujinchouPortraitStageProps {
  imageUrl: string;
  alt: string;
  focalPoint?: PortraitFocalPoint | string;
  motion?: "breathe" | "none";
  className?: string;
}

const DEFAULT_FOCAL_POINT = "50% 20%";

function clampUnit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function formatPercent(unit: number): string {
  return `${Math.round(unit * 10000) / 100}%`;
}

export function formatFocalPoint(focalPoint?: PortraitFocalPoint | string): string {
  if (focalPoint === undefined) return DEFAULT_FOCAL_POINT;
  if (typeof focalPoint === "string") {
    const trimmed = focalPoint.trim();
    return trimmed || DEFAULT_FOCAL_POINT;
  }
  const x = clampUnit(focalPoint.x, 0.5);
  const y = clampUnit(focalPoint.y, 0.2);
  return `${formatPercent(x)} ${formatPercent(y)}`;
}

export default function YuujinchouPortraitStage({
  imageUrl,
  alt,
  focalPoint,
  motion = "breathe",
  className,
}: YuujinchouPortraitStageProps) {
  const objectPosition = formatFocalPoint(focalPoint);

  return (
    <div
      className={className}
      data-yuujinchou-stage="portrait"
      data-stage-motion={motion}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
      }}
    >
      <style>{`
        @keyframes yuujinchou-portrait-breathe {
          0%, 100% { transform: translate3d(0, 0, 0) scale(1); }
          50% { transform: translate3d(0, -3px, 0) scale(1.012); }
        }
        [data-yuujinchou-stage="portrait"][data-stage-motion="breathe"] img {
          animation: yuujinchou-portrait-breathe 5.6s ease-in-out infinite;
          will-change: transform;
        }
        @media (prefers-reduced-motion: reduce) {
          [data-yuujinchou-stage="portrait"] img {
            animation: none !important;
            transform: none !important;
          }
        }
      `}</style>
      {/* eslint-disable-next-line @next/next/no-img-element -- 友人帐代理静态立绘 */}
      <img
        src={imageUrl}
        alt={alt}
        draggable={false}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          objectPosition,
          display: "block",
          userSelect: "none",
        }}
      />
    </div>
  );
}
