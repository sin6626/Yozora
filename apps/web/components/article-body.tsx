import type { ReactNode } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { getApiUrl } from "../lib/config";
import CodeFrame, { canHighlight, highlight } from "./code-frame";
import PlateContent from "./plate-content";
import RichContent from "./rich-content";
import "./post-detail.css";

type HastNode = NonNullable<ExtraProps["node"]>["children"][number];
type MdastNode = {
  type?: string;
  value?: unknown;
  lang?: unknown;
  children?: unknown[];
};
const textOf = (node: HastNode): string => node.type === "text" ? node.value : "children" in node ? node.children.map(textOf).join("") : "";
const codeKey = (code: string, lang?: string) => `${lang ?? ""}\u0000${code}`;

// 用与 react-markdown 相同的 Remark 插件链解析 AST，提取全部可由 Shiki 高亮的 code 节点，
// 供顶层并行预计算 Shiki HTML，避免 CodeFrame 在 Markdown 渲染树里挂起产生 Suspense 闪烁。
function collectMarkdownCodeBlocks(markdown: string): { code: string; lang: string }[] {
  const processor = unified().use(remarkParse).use([remarkGfm, remarkCjkFriendly]);
  const tree = processor.runSync(processor.parse(markdown)) as MdastNode;
  const blocks: { code: string; lang: string }[] = [];
  const seen = new Set<string>();

  const walk = (node: MdastNode) => {
    if (node.type === "code" && typeof node.value === "string") {
      // 与 mdast-util-to-hast/lib/handlers/code.js 完全一致：不做 .trim()，直接按 /\s+/ 取首段语言名
      const lang = typeof node.lang === "string" ? (node.lang.split(/\s+/)[0]?.toLowerCase() ?? "") : "";
      if (canHighlight(lang)) {
        const key = codeKey(node.value, lang);
        if (!seen.has(key)) {
          seen.add(key);
          blocks.push({ code: node.value, lang });
        }
      }
      return;
    }
    if (!Array.isArray(node.children)) return;
    for (const child of node.children) {
      if (child && typeof child === "object") walk(child as MdastNode);
    }
  };

  walk(tree);
  return blocks;
}

// 标题锚点：给 Markdown 标题生成与 GitHub 类似的 slug（保留中文，去标点，空格变 -），同一篇里重名依次加 -1、-2。
// 右栏目录（article-toc.tsx）读取渲染后的标题 id；Lexical 标题的 id 由同版 Haklex 渲染器生成。
export function createSlugger() {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s+/g, "-") || "section";
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}-${count}` : base;
  };
}

// 每次渲染新建计数器，保证同一篇文章内唯一且不同文章互不影响。
function createComponents(highlighted?: Map<string, string>): Components {
  const slug = createSlugger();
  const heading = (Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") =>
    function Heading({ node, children }: { children?: ReactNode } & ExtraProps) {
      return <Tag id={node ? slug(textOf(node)) : undefined}>{children}</Tag>;
    };
  function CodeBlock({ node, children }: { children?: ReactNode } & ExtraProps) {
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
    const text = textOf(code).replace(/\n$/, "");
    const className = code.properties.className;
    const lang = (Array.isArray(className) ? className : []).map(String).find((name) => name.startsWith("language-"))?.slice("language-".length).toLowerCase();
    return <CodeFrame code={text} lang={lang} html={highlighted?.get(codeKey(text, lang))}>{children}</CodeFrame>;
  }
  return { pre: CodeBlock, h1: heading("h1"), h2: heading("h2"), h3: heading("h3"), h4: heading("h4"), h5: heading("h5"), h6: heading("h6") };
}

async function PrehighlightedMarkdown({
  text,
  blocks,
  variant,
}: {
  text: string;
  blocks: { code: string; lang: string }[];
  variant: "article" | "note";
}) {
  const entries = await Promise.all(
    blocks.map(async ({ code, lang }) => [codeKey(code, lang), await highlight(code, lang)] as const),
  );
  const highlighted = new Map(entries);
  return (
    <div className={variant === "note" ? "article-body article-body-note" : "article-body"}>
      <Markdown remarkPlugins={[remarkGfm, remarkCjkFriendly]} components={createComponents(highlighted)} skipHtml>{text}</Markdown>
    </div>
  );
}

// 文章、手记、页面共用的正文：Plate 用 Suzuri 在服务端渲染，Lexical 用同版 Haklex 富文本渲染器，Markdown（以及富文本的兜底）用 react-markdown。
export default function ArticleBody({ text, contentFormat, content, emptyText, variant = "article" }: {
  text?: string;
  contentFormat?: string;
  content?: string;
  emptyText: string;
  variant?: "article" | "note";
}) {
  let markdown: ReactNode;
  if (typeof text === "string") {
    const blocks = collectMarkdownCodeBlocks(text);
    markdown = blocks.length > 0 ? (
      <PrehighlightedMarkdown text={text} blocks={blocks} variant={variant} />
    ) : (
      <div className={variant === "note" ? "article-body article-body-note" : "article-body"}>
        <Markdown remarkPlugins={[remarkGfm, remarkCjkFriendly]} components={createComponents()} skipHtml>{text}</Markdown>
      </div>
    );
  } else {
    markdown = <p role="status">{emptyText}</p>;
  }
  if (contentFormat === "plate" && content) return <PlateContent content={content} variant={variant}>{markdown}</PlateContent>;
  if (contentFormat !== "lexical" || !content) return markdown;
  return <RichContent content={content} apiUrl={getApiUrl()} variant={variant}>{markdown}</RichContent>;
}
