import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import { LanguageIcon } from "@haklex/rich-renderer-codeblock/icons";
import { bundledLanguages, codeToHtml } from "shiki";
import CodeCopy from "./code-copy";
import "./post-detail.css";

// 服务端用 Shiki 高亮，结果按代码与语言缓存；浅色/深色两套颜色由 post-detail.css / plate-content.css 的 light-dark() 切换。
async function highlight(code: string, lang: string) {
  "use cache";
  cacheLife("max");
  return codeToHtml(code, { lang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
}

async function HighlightedCode({ code, lang, className = "code-block" }: { code: string; lang: string; className?: string }) {
  const html = await highlight(code, lang);
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

const canHighlight = (lang?: string): lang is string => !!lang && lang in bundledLanguages;

const CODE_LANGUAGE_LABELS: Record<string, string> = {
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
  objc: "Objective-C",
  php: "PHP",
  plain: "Plain Text",
  plaintext: "Plain Text",
  py: "Python",
  python: "Python",
  ruby: "Ruby",
  rust: "Rust",
  scss: "SCSS",
  sh: "Shell",
  shell: "Shell",
  sql: "SQL",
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

function formatCodeLanguage(language?: string): string {
  const normalized = language?.trim().toLowerCase();
  if (!normalized) return "Plain Text";
  return CODE_LANGUAGE_LABELS[normalized] ?? language!.trim();
}

// Markdown 正文的代码框。
export default function CodeFrame({ code, lang, children }: { code: string; lang?: string; children?: ReactNode }) {
  return (
    <div className="code-frame">
      {canHighlight(lang) ? <HighlightedCode code={code} lang={lang} /> : <pre>{children ?? <code>{code}</code>}</pre>}
      <CodeCopy code={code} />
      {lang && lang !== "text" && (
        <div className="code-lang" aria-hidden="true">
          <LanguageIcon language={lang} size={14} className="code-lang-icon" />
        </div>
      )}
    </div>
  );
}

// Plate（Suzuri）正文的代码框：Shiki 服务端高亮 + 与 Suzuri Phase A 编辑态一致的紧凑顶栏与复制按钮。
export function PlateCodeBlock({ code, language }: { code: string; language?: string }) {
  const lang = language?.trim().toLowerCase();
  const label = formatCodeLanguage(language);
  return (
    <div className="plate-code-frame" dir="ltr" data-language={lang || "plaintext"}>
      <div className="plate-code-header">
        <span className="plate-code-lang">{label}</span>
        <CodeCopy code={code} className="plate-code-copy" />
      </div>
      {canHighlight(lang) ? (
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
