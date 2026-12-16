"use client";

import { useEffect, useRef, useState } from "react";
import {
  createLive2DEngine,
  type CameraPreset,
  type EngineLoadState,
  type ExpressionId,
  type Live2DEngine,
} from "@/lib/live2d";

export type YuujinchouStageLoadState = "idle" | "loading" | "ready" | "fallback";

export interface YuujinchouLive2DStageProps {
  rigUrl: string;
  assetBaseUrl: string;
  posterUrl: string;
  posterAlt: string;
  expression?: ExpressionId;
  glasses?: boolean;
  cameraPreset?: CameraPreset;
  fetchTimeoutMs?: number;
  forceFallback?: boolean;
  showPoster?: boolean;
  className?: string;
  ariaLabel?: string;
  onLoadStateChange?: (state: YuujinchouStageLoadState) => void;
}

function mapEngineState(state: EngineLoadState): YuujinchouStageLoadState {
  if (state.status === "ready") return "ready";
  if (state.status === "loading") return "loading";
  return "fallback";
}

export default function YuujinchouLive2DStage({
  rigUrl,
  assetBaseUrl,
  posterUrl,
  posterAlt,
  expression,
  glasses = false,
  cameraPreset = "bust",
  fetchTimeoutMs = 8000,
  forceFallback = false,
  showPoster = true,
  className,
  ariaLabel,
  onLoadStateChange,
}: YuujinchouLive2DStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<Live2DEngine | null>(null);
  const onLoadStateChangeRef = useRef(onLoadStateChange);
  const initialPropsRef = useRef({ expression, glasses, cameraPreset });
  const [enteredViewport, setEnteredViewport] = useState(false);
  const [stageState, setStageState] = useState<YuujinchouStageLoadState>(
    forceFallback ? "fallback" : "idle",
  );

  useEffect(() => {
    onLoadStateChangeRef.current = onLoadStateChange;
  }, [onLoadStateChange]);

  useEffect(() => {
    initialPropsRef.current = { expression, glasses, cameraPreset };
  }, [expression, glasses, cameraPreset]);

  // 进入视口后再触发引擎与 42 件 WebP 贴图加载，首屏先稳定展示 poster 不阻塞 LCP
  useEffect(() => {
    if (forceFallback || enteredViewport) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setEnteredViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setEnteredViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [forceFallback, enteredViewport]);

  // 引擎生命周期：仅依赖资产源与降级开关；切换表情/眼镜/镜头绝不重建 <canvas> 或引擎
  useEffect(() => {
    const updateState = (next: YuujinchouStageLoadState) => {
      setStageState(next);
      onLoadStateChangeRef.current?.(next);
    };

    if (forceFallback) {
      engineRef.current?.destroy();
      engineRef.current = null;
      updateState("fallback");
      return;
    }

    if (!enteredViewport) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let cancelled = false;
    updateState("loading");

    const engine = createLive2DEngine({
      rigUrl,
      assetBaseUrl,
      fetchTimeoutMs,
      pointerContainer: container,
      enableWheelZoom: false,
      onLoadStateChange: (load) => {
        if (cancelled) return;
        updateState(mapEngineState(load));
      },
    });

    const { expression: initExpr, glasses: initGlasses, cameraPreset: initPreset } =
      initialPropsRef.current;
    if (initExpr !== undefined) engine.setExpression(initExpr);
    engine.setGlasses(initGlasses);
    engine.setCameraPreset(initPreset);
    engineRef.current = engine;
    engine.attach(canvas);

    return () => {
      cancelled = true;
      engine.destroy();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [rigUrl, assetBaseUrl, fetchTimeoutMs, forceFallback, enteredViewport]);

  useEffect(() => {
    if (expression !== undefined) {
      engineRef.current?.setExpression(expression);
    }
  }, [expression]);

  useEffect(() => {
    engineRef.current?.setGlasses(glasses);
  }, [glasses]);

  useEffect(() => {
    engineRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset]);

  const isCanvasReady = !forceFallback && stageState === "ready";

  return (
    <div
      ref={containerRef}
      className={className}
      data-yuujinchou-stage="live2d"
      data-stage-state={forceFallback ? "fallback" : stageState}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
      }}
    >
      {showPoster && (
        /* eslint-disable-next-line @next/next/no-img-element -- 友人帐代理/图床立绘，不走 Next 图片优化 */
        <img
          src={posterUrl}
          alt={posterAlt}
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            objectPosition: "center bottom",
            opacity: isCanvasReady ? 0 : 1,
            transition: "opacity 320ms ease",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />
      )}
      {!forceFallback && (
        <canvas
          key={`${rigUrl}::${assetBaseUrl}`}
          ref={canvasRef}
          aria-label={ariaLabel ?? posterAlt}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
            opacity: isCanvasReady ? 1 : 0,
            transition: "opacity 320ms ease",
          }}
        />
      )}
    </div>
  );
}
