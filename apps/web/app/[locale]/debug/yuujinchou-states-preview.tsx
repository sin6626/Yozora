"use client";

import dynamic from "next/dynamic";
import { useT } from "@/components/locale-provider";
import { ObservatoryRing } from "@/components/yuujinchou-seal";

const YuujinchouLive2DStage = dynamic(() => import("@/components/yuujinchou-live2d-stage"), { ssr: false });

// 友人帐观测环里 WebGL2 用不了时的样子：同一个 Live2D 舞台组件强制降级，只剩静态立绘（不建引擎、不拉 42 件贴图）
export default function YuujinchouFallbackPreview() {
  const t = useT().yuujinchou;
  return (
    <div className="yuujinchou" data-testid="yuu-fallback-stage">
      <section className="yuujinchou-stage" aria-label={t.stageLabel("久遠 真")}>
        <ObservatoryRing />
        <div className="yuujinchou-figure">
          <YuujinchouLive2DStage
            rigUrl="/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json"
            assetBaseUrl="/api/yuujinchou/local-live2d/kuon-shin/v2/"
            posterUrl="/api/yuujinchou/media/kuon-shin/poster.webp"
            posterAlt="久遠真静态立绘"
            forceFallback
          />
        </div>
      </section>
      <p className="post-meta">{t.live2dFallback}</p>
    </div>
  );
}
