"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { CameraPreset, ExpressionId } from "@/lib/live2d/types";
import type { YuujinchouStageLoadState } from "@/components/yuujinchou-live2d-stage";
import YuujinchouPortraitStage from "@/components/yuujinchou-portrait-stage";

const YuujinchouLive2DStage = dynamic(
  () => import("@/components/yuujinchou-live2d-stage"),
  { ssr: false },
);

const EXPRESSIONS: readonly { id: ExpressionId; label: string }[] = [
  { id: "calm_truth", label: "平静" },
  { id: "curious", label: "好奇" },
  { id: "focused", label: "专注" },
  { id: "startled", label: "惊讶" },
  { id: "sleepy", label: "犯困" },
];

export default function YuujinchouLive2DPreview() {
  const [expression, setExpression] = useState<ExpressionId>("calm_truth");
  const [glasses, setGlasses] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("bust");
  const [forceFallback, setForceFallback] = useState(false);
  const [loadState, setLoadState] = useState<YuujinchouStageLoadState>("idle");

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.5rem",
          alignItems: "center",
        }}
      >
        {EXPRESSIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`yuu-expr-${item.id}`}
            aria-pressed={expression === item.id}
            onClick={() => setExpression(item.id)}
            style={{
              padding: "0.35rem 0.7rem",
              border: "1px solid var(--border)",
              background: expression === item.id ? "var(--foreground)" : "transparent",
              color: expression === item.id ? "var(--background)" : "inherit",
              cursor: "pointer",
            }}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          data-testid="yuu-glasses-toggle"
          aria-pressed={glasses}
          onClick={() => setGlasses((v) => !v)}
          style={{
            padding: "0.35rem 0.7rem",
            border: "1px solid var(--border)",
            background: glasses ? "var(--foreground)" : "transparent",
            color: glasses ? "var(--background)" : "inherit",
            cursor: "pointer",
          }}
        >
          {glasses ? "摘下眼镜" : "戴上眼镜"}
        </button>
        <button
          type="button"
          data-testid="yuu-camera-toggle"
          onClick={() => setCameraPreset((p) => (p === "bust" ? "full" : "bust"))}
          style={{
            padding: "0.35rem 0.7rem",
            border: "1px solid var(--border)",
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
          }}
        >
          镜头：{cameraPreset === "bust" ? "半身" : "全身"}
        </button>
        <button
          type="button"
          data-testid="yuu-fallback-toggle"
          aria-pressed={forceFallback}
          onClick={() => setForceFallback((v) => !v)}
          style={{
            padding: "0.35rem 0.7rem",
            border: "1px solid var(--border)",
            background: forceFallback ? "var(--foreground)" : "transparent",
            color: forceFallback ? "var(--background)" : "inherit",
            cursor: "pointer",
          }}
        >
          {forceFallback ? "退出降级" : "模拟降级"}
        </button>
        <span data-testid="yuu-stage-status" className="post-meta">
          状态：{loadState}
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 360px))",
          gap: "1rem",
        }}
      >
        <div
          data-testid="yuu-live2d-box"
          style={{
            aspectRatio: "3 / 4",
            border: "1px solid var(--border)",
            position: "relative",
          }}
        >
          <YuujinchouLive2DStage
            rigUrl="/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json"
            assetBaseUrl="/api/yuujinchou/local-live2d/kuon-shin/v2/"
            posterUrl="/api/yuujinchou/media/kuon-shin/poster.webp"
            posterAlt="久遠真静态立绘"
            ariaLabel="久遠真 2.5D Live2D 舞台"
            expression={expression}
            glasses={glasses}
            cameraPreset={cameraPreset}
            forceFallback={forceFallback}
            onLoadStateChange={setLoadState}
          />
        </div>
        <div
          data-testid="yuu-portrait-box"
          style={{
            aspectRatio: "3 / 4",
            border: "1px solid var(--border)",
            position: "relative",
          }}
        >
          <YuujinchouPortraitStage
            imageUrl="/api/yuujinchou/media/kuon-shin/poster.webp"
            alt="久遠真静态立绘对照"
            motion="breathe"
          />
        </div>
      </div>
    </div>
  );
}
