import { createHash } from "node:crypto";
import { validateDocument, type SuzuriAiDialogueParticipants } from "@suzuri/editor/schema";
import { SuzuriContent } from "@suzuri/editor/static";
import "@suzuri/editor/style.css";
import "katex/dist/katex.min.css";
import type { ReactNode } from "react";
import { getAiDialogueParticipants, serializeAiDialogueParticipants } from "../lib/ai-dialogue";
import { getT } from "../lib/i18n/server";
import { PlateCodeBlock, canHighlight, highlight } from "./code-frame";
import { PlateEmbed } from "./plate-embed";
import PlateInteractions, { PlateGallery } from "./plate-interactions";
import PlateLivePhoto from "./plate-live-photo";
import PlateMermaid from "./plate-mermaid";
import RenderFallback from "./render-fallback";
import "./plate-content.css";

// 和 Suzuri 编辑器里的图片同一串类名（它的 mediaImageClass）：没拖过宽度就按原图大小，加载失败显示同一个灰底占位框
const imageClass =
  "suzuri-image block h-auto max-w-full max-h-[min(70vh,42rem)] rounded-lg border border-border/60 object-contain px-0";

const size = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined);

type PlateNode = { type?: string; text?: string; language?: string; children?: PlateNode[] };

function codeTextOf(node: PlateNode): string {
  if (typeof node.text === "string") return node.text;
  const children = node.children ?? [];
  if (children.length > 0 && children.every((child) => child.type === "code_line" || child.type === "codeLine")) {
    return children.map(codeTextOf).join("\n");
  }
  return children.map(codeTextOf).join("");
}

const codeKey = (code: string, lang?: string) => `${lang ?? ""}\u0000${code}`;

// 正文里所有代码块先一起高亮好（"use cache"），渲染时同步取用：正文里不再有要等待的子组件，
// 外层 RenderFallback 的 Suspense 不会挂起，页面不会先露出 Markdown 兜底再换成 Plate。
async function highlightCodeBlocks(nodes: PlateNode[]) {
  const blocks: { code: string; lang: string }[] = [];
  const walk = (list: PlateNode[]) => {
    for (const node of list) {
      const lang = node.language?.trim().toLowerCase();
      if (node.type === "codeBlock" && lang !== "mermaid" && canHighlight(lang)) {
        blocks.push({ code: codeTextOf(node), lang });
      } else if (Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  const entries = await Promise.all(
    blocks.map(async ({ code, lang }) => [codeKey(code, lang), await highlight(code, lang)] as const),
  );
  return new Map(entries);
}

// Plate 正文（@suzuri/editor 信封）：服务端 RSC 同步渲染 <SuzuriContent />。
// 保留 Suzuri 原生中性视觉语言与节点结构，仅接入站点级交互钩子：
// 预计算 Shiki 代码块、懒加载 Mermaid 图表、单图/画廊灯箱与轮播、实况图静音与下载、推文/白名单嵌入、剧透点击与锚点展开。
// 信封不合法或渲染出错时退回 children（服务端渲染好的 Markdown text）。
export default async function PlateContent({
  content,
  variant = "article",
  aiDialogueParticipants,
  children,
}: {
  content: string;
  variant?: "article" | "note";
  aiDialogueParticipants?: SuzuriAiDialogueParticipants;
  children: ReactNode;
}) {
  const checked = validateDocument(content, { requireEnvelope: true, fingerprintPolicy: "restamp" });
  if (!checked.ok) return children;
  const [t, highlighted, participants] = await Promise.all([
    getT().then((all) => all.lightbox),
    highlightCodeBlocks(checked.envelope.document.children as PlateNode[]),
    aiDialogueParticipants ? Promise.resolve(aiDialogueParticipants) : getAiDialogueParticipants(),
  ]);
  const aiDialogueKey = createHash("sha256")
    .update(content)
    .update("\u0000")
    .update(serializeAiDialogueParticipants(participants))
    .digest("base64url")
    .slice(0, 16);
  return (
    <RenderFallback fallback={children}>
      <PlateInteractions variant={variant} aiDialogueKey={aiDialogueKey}>
        <SuzuriContent
          document={checked.envelope}
          font={variant === "note" ? "serif" : "sans"}
          aiDialogueParticipants={participants}
          renderCodeBlock={({ code, language }) => {
            const lang = language?.trim().toLowerCase();
            if (lang === "mermaid") {
              return <PlateCodeBlock code={code} language="mermaid" body={<PlateMermaid code={code} />} />;
            }
            return <PlateCodeBlock code={code} language={language} html={highlighted.get(codeKey(code, lang))} />;
          }}
          renderMermaid={({ code }) => <PlateMermaid code={code} />}
          renderImage={({ url, alt, width, naturalWidth, naturalHeight, placeholderUrl }) => (
            <button type="button" className="plate-zoom plate-image-btn" aria-label={alt || t.view}>
              <div
                className="rounded-lg"
                style={
                  placeholderUrl
                    ? { backgroundImage: `url(${placeholderUrl})`, backgroundPosition: "center", backgroundSize: "cover" }
                    : undefined
                }
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className={`${imageClass} ${width ? "w-full" : "w-auto"}`}
                  src={url}
                  alt={alt ?? ""}
                  width={size(naturalWidth)}
                  height={size(naturalHeight)}
                  loading="lazy"
                  decoding="async"
                />
              </div>
            </button>
          )}
          renderGallery={(ctx) => <PlateGallery {...ctx} />}
          renderLivePhoto={({ url, videoUrl, alt, naturalWidth, naturalHeight, placeholderUrl }) => (
            <PlateLivePhoto
              url={url}
              videoUrl={videoUrl}
              alt={alt}
              width={size(naturalWidth)}
              height={size(naturalHeight)}
              placeholderUrl={placeholderUrl}
            />
          )}
          renderEmbed={(ctx) => <PlateEmbed {...ctx} />}
        />
      </PlateInteractions>
    </RenderFallback>
  );
}
