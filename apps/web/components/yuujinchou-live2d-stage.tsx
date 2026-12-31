"use client";

import { useEffect, useRef, useState } from "react";
import type { CameraPreset, EngineLoadState, ExpressionId } from "@/lib/live2d/types";
import type { YuujinchouLive2dEngine } from "@/lib/yuujinchou";

export type YuujinchouStageLoadState = "idle" | "loading" | "ready" | "fallback";

export interface YuujinchouLive2DStageProps {
  engine?: YuujinchouLive2dEngine;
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

interface ManagedLive2DEngine {
  attach(canvas: HTMLCanvasElement): void;
  destroy(): void;
  setExpression(expression: string): void;
  setGlasses(visible: boolean): void;
  setCameraPreset(preset: CameraPreset): void;
}

function mapEngineState(state: Pick<EngineLoadState, "status">): YuujinchouStageLoadState {
  if (state.status === "ready") return "ready";
  if (state.status === "loading") return "loading";
  return "fallback";
}

export default function YuujinchouLive2DStage({
  engine = "kuon-shin",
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
  const engineRef = useRef<ManagedLive2DEngine | null>(null);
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

  // 进入视口后再触发引擎与贴图加载，首屏先稳定展示 poster 不阻塞 LCP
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

  // 引擎生命周期：仅依赖引擎类型、资产源与降级开关；切换表情/眼镜/镜头绝不重建 <canvas> 或引擎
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
    let instance: ManagedLive2DEngine | null = null;
    updateState("loading");

    const pointerHost = container.closest<HTMLElement>(".yuujinchou-stage") ?? container;

    const loadEngineModule = async (): Promise<ManagedLive2DEngine> => {
      if (engine === "lumire") {
        const mod = await import("@/lib/live2d-lumire");
        return mod.createLumireLive2DEngine({
          rigUrl,
          assetBaseUrl,
          fetchTimeoutMs,
          pointerContainer: pointerHost,
          backgroundMode: "transparent",
          onLoadStateChange: (load) => {
            if (cancelled) return;
            updateState(mapEngineState(load));
          },
        });
      }
      const mod = await import("@/lib/live2d");
      return mod.createLive2DEngine({
        rigUrl,
        assetBaseUrl,
        fetchTimeoutMs,
        pointerContainer: pointerHost,
        enableWheelZoom: false,
        onLoadStateChange: (load) => {
          if (cancelled) return;
          updateState(mapEngineState(load));
        },
      });
    };

    void loadEngineModule()
      .then((created) => {
        if (cancelled) {
          created.destroy();
          return;
        }
        instance = created;
        const { expression: initExpr, glasses: initGlasses, cameraPreset: initPreset } =
          initialPropsRef.current;
        if (initExpr !== undefined) created.setExpression(initExpr);
        created.setGlasses(initGlasses);
        created.setCameraPreset(initPreset);
        engineRef.current = created;
        created.attach(canvas);
      })
      .catch(() => {
        if (!cancelled) {
          updateState("fallback");
        }
      });

    return () => {
      cancelled = true;
      if (instance) {
        instance.destroy();
        if (engineRef.current === instance) {
          engineRef.current = null;
        }
      }
    };
  }, [engine, rigUrl, assetBaseUrl, fetchTimeoutMs, forceFallback, enteredViewport]);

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
      data-live2d-engine={engine}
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
          key={`${engine}::${rigUrl}::${assetBaseUrl}`}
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
