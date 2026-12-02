"use client";

import { useEffect, useId, useState } from "react";
import { useResolvedTheme } from "./use-resolved-theme";

let mermaidRenderSeq = 0;

function removeMermaidOrphans(renderId: string): void {
  document.getElementById(renderId)?.remove();
  document.getElementById(`d${renderId}`)?.remove();
}

type RenderState = {
  key: string;
  svg: string | null;
  error: string | null;
};

export default function PlateMermaid({ code }: { code: string }) {
  const theme = useResolvedTheme();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const trimmed = code.trim();
  const renderKey = `${theme}\u0000${trimmed}`;
  const [state, setState] = useState<RenderState | null>(null);

  useEffect(() => {
    if (!trimmed) return;
    let cancelled = false;
    const renderId = `plate-mermaid-${id}-${++mermaidRenderSeq}`;

    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: theme === "dark" ? "dark" : "neutral",
          fontFamily: "var(--suzuri-font-sans)",
        });

        const sandbox = document.createElement("div");
        sandbox.setAttribute("data-plate-mermaid-sandbox", renderId);
        sandbox.style.position = "fixed";
        sandbox.style.left = "-99999px";
        sandbox.style.top = "-99999px";
        sandbox.style.visibility = "hidden";
        sandbox.style.pointerEvents = "none";
        document.body.appendChild(sandbox);

        try {
          const result = await mermaid.render(renderId, code, sandbox);
          if (!cancelled) {
            setState({ key: renderKey, svg: result.svg, error: null });
          }
        } finally {
          sandbox.remove();
          removeMermaidOrphans(renderId);
        }
      })
      .catch((cause: unknown) => {
        removeMermaidOrphans(renderId);
        if (!cancelled) {
          setState({
            key: renderKey,
            svg: null,
            error: cause instanceof Error ? cause.message : "Invalid Mermaid syntax",
          });
        }
      });

    return () => {
      cancelled = true;
      removeMermaidOrphans(renderId);
    };
  }, [code, id, renderKey, theme, trimmed]);

  const current = trimmed && state?.key === renderKey ? state : null;

  if (current?.svg) {
    return (
      <div
        className="suzuri-mermaid-svg"
        data-plate-mermaid="rendered"
        dangerouslySetInnerHTML={{ __html: current.svg }}
      />
    );
  }

  return (
    <div className="plate-mermaid-fallback" data-plate-mermaid={current?.error ? "error" : "pending"}>
      {current?.error && <p className="plate-mermaid-error">{current.error}</p>}
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
