import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import { bundledLanguages, codeToHtml } from "shiki";
import CodeCopy from "./code-copy";
import "./post-detail.css";

// 服务端用 Shiki 高亮，结果按代码与语言缓存；浅色/深色两套颜色由 post-detail.css / plate-content.css 的 light-dark() 切换。
export async function highlight(code: string, lang: string) {
  "use cache";
  cacheLife("max");
  const safeLang = Object.hasOwn(bundledLanguages, lang) ? lang : "text";
  return codeToHtml(code, { lang: safeLang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
}

async function HighlightedCode({ code, lang, className = "code-block" }: { code: string; lang: string; className?: string }) {
  const html = await highlight(code, lang);
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

export const canHighlight = (lang?: string): lang is string => !!lang && Object.hasOwn(bundledLanguages, lang);

const CODE_LANGUAGE_LABELS: Record<string, string> = {
  astro: "Astro",
  bash: "Bash",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  diff: "Diff",
  dockerfile: "Dockerfile",
  go: "Go",
  graphql: "GraphQL",
  html: "HTML",
  java: "Java",
  javascript: "JavaScript",
  js: "JavaScript",
  json: "JSON",
  jsx: "JSX",
  kotlin: "Kotlin",
  latex: "LaTeX",
  lua: "Lua",
  markdown: "Markdown",
  md: "Markdown",
  mermaid: "Mermaid",
  objc: "Objective-C",
  php: "PHP",
  plain: "Plain Text",
  plaintext: "Plain Text",
  powershell: "PowerShell",
  py: "Python",
  python: "Python",
  ruby: "Ruby",
  rust: "Rust",
  scss: "SCSS",
  sh: "Shell",
  shell: "Shell",
  sql: "SQL",
  svelte: "Svelte",
  swift: "Swift",
  text: "Plain Text",
  toml: "TOML",
  ts: "TypeScript",
  tsx: "TSX",
  typescript: "TypeScript",
  vue: "Vue",
  xml: "XML",
  yaml: "YAML",
  yml: "YAML",
};

export function formatCodeLanguage(language?: string): string {
  const normalized = language?.trim().toLowerCase();
  if (!normalized) return "Plain Text";
  return Object.hasOwn(CODE_LANGUAGE_LABELS, normalized) ? CODE_LANGUAGE_LABELS[normalized] : language!.trim();
}

// Markdown 正文的代码框：零 Haklex 依赖，支持预先高亮好的 html 同步输出。
export default function CodeFrame({ code, lang, html, children }: { code: string; lang?: string; html?: string; children?: ReactNode }) {
  const normalized = lang?.trim().toLowerCase();
  return (
    <div className="code-frame">
      {html !== undefined ? (
        <div className="code-block" dangerouslySetInnerHTML={{ __html: html }} />
      ) : canHighlight(normalized) ? (
        <HighlightedCode code={code} lang={normalized} />
      ) : (
        <pre>{children ?? <code>{code}</code>}</pre>
      )}
      <CodeCopy code={code} />
      {normalized && normalized !== "text" && normalized !== "plaintext" && (
        <div className="code-lang" aria-hidden="true" data-lang={normalized}>
          <span className="code-lang-label">{formatCodeLanguage(lang)}</span>
        </div>
      )}
    </div>
  );
}

// Plate（Suzuri）正文的代码框：紧凑顶栏 + 复制按钮 + 预先计算好的 Shiki 同步 HTML（不挂起 RSC Suspense）。
export function PlateCodeBlock({
  code,
  language,
  html,
  body,
}: {
  code: string;
  language?: string;
  html?: string;
  body?: ReactNode;
}) {
  const lang = language?.trim().toLowerCase();
  const label = formatCodeLanguage(language);
  return (
    <div className="plate-code-frame" dir="ltr" data-language={lang || "plaintext"}>
      <div className="plate-code-header" data-suzuri-code-header="true">
        <span className="plate-code-lang">{label}</span>
        <CodeCopy code={code} className="plate-code-copy" />
      </div>
      {body !== undefined ? (
        <div className="plate-mermaid-body">{body}</div>
      ) : html !== undefined ? (
        <div className="plate-code-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : canHighlight(lang) ? (
        <HighlightedCode code={code} lang={lang} className="plate-code-body" />
      ) : (
        <div className="plate-code-body">
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      )}
    </div>
  );
}
