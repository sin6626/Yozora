import Markdown, { type Components } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { safeNotebookLinkHref } from "../lib/notebook";
import Link from "./locale-provider";

const ALLOWED_ELEMENTS = ["p", "a", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "blockquote", "br", "hr"] as const;

const components: Components = {
  a: ({ href, children }) => {
    const resolved = safeNotebookLinkHref(href);
    if (!resolved) return <>{children}</>;
    if (resolved.external) {
      return (
        <a href={resolved.href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    }
    return <Link href={resolved.href}>{children}</Link>;
  },
};

// 小本子正文：安全白名单 Markdown 渲染（不放行正文 img，原始 HTML 按纯文本转义），固定标注中文供外文路由门禁识别
export default function NotebookBody({ content }: { content: string }) {
  if (!content.trim()) return null;
  return (
    <div className="notebook-body" lang="zh-CN">
      <Markdown
        remarkPlugins={[remarkGfm, remarkCjkFriendly]}
        components={components}
        allowedElements={[...ALLOWED_ELEMENTS]}
        unwrapDisallowed
      >
        {content}
      </Markdown>
    </div>
  );
}
