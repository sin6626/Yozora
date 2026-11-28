import { validateDocument } from "@suzuri/editor/schema";
import { SuzuriContent } from "@suzuri/editor/static";
import "@suzuri/editor/style.css";
import "katex/dist/katex.min.css";
import type { ReactNode } from "react";
import { PlateCodeBlock } from "./code-frame";
import { PlateEmbed } from "./plate-embed";
import PlateInteractions from "./plate-interactions";
import RenderFallback from "./render-fallback";
import "./plate-content.css";

export default function PlateContent({ content, variant = "article", children }: { content: string; variant?: "article" | "note"; children: ReactNode }) {
  const checked = validateDocument(content, { requireEnvelope: true, fingerprintPolicy: "restamp" });
  if (!checked.ok) return children;
  return (
    <RenderFallback fallback={children}>
      <PlateInteractions variant={variant}>
        <SuzuriContent
          document={checked.envelope}
          font={variant === "note" ? "serif" : "sans"}
          renderCodeBlock={({ code, language }) => <PlateCodeBlock code={code} language={language} />}
          renderEmbed={(ctx) => <PlateEmbed {...ctx} />}
        />
      </PlateInteractions>
    </RenderFallback>
  );
}
