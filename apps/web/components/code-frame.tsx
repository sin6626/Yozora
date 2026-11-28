import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import { LanguageIcon } from "@haklex/rich-renderer-codeblock/icons";
import { bundledLanguages, codeToHtml } from "shiki";
import CodeCopy from "./code-copy";
import "./post-detail.css";

// 服务端用 Shiki 高亮，结果按代码与语言缓存；浅色/深色两套颜色由 post-detail.css 的 light-dark() 切换。
async function highlight(code: string, lang: string) {
  "use cache";
  cacheLife("max");
  return codeToHtml(code, { lang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
}

async function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  const html = await highlight(code, lang);
  return <div className="code-block" dangerouslySetInnerHTML={{ __html: html }} />;
}

const canHighlight = (lang?: string): lang is string => !!lang && lang in bundledLanguages;

// Markdown 正文的代码框。Plate 使用 Suzuri 内置语法高亮。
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
