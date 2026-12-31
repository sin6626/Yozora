import { Fragment, createElement } from "react";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import Markdown, { type Components } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { getSiteSettings } from "@/lib/blog-data";
import { cdata, escapeXml as escape } from "@/lib/feed";
import { getNotebookErrorCode, notebookEntryTitle, notebookImagesFeedHtml, resolveFeedHttpUrl } from "@/lib/notebook";
import { loadNotebookIndex } from "@/lib/notebook-data";

const FEED_LIMIT = 20;
const FEED_ALLOWED_ELEMENTS = ["p", "a", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "blockquote", "br"];

// 相对链接按当前条目永久地址补全为绝对 HTTP(S) 链接，剥离不安全协议与正文外站/相对图片
async function notebookMarkdownToFeedHtml(markdown: string, baseUrl: string): Promise<string> {
  if (!markdown.trim()) return "";
  const { renderToStaticMarkup } = await import("react-dom/server");
  const components: Components = {
    a: ({ href, children }) => {
      const url = resolveFeedHttpUrl(href, baseUrl);
      return url ? createElement("a", { href: url }, children) : createElement(Fragment, null, children);
    },
  };
  return renderToStaticMarkup(
    createElement(
      Markdown,
      {
        remarkPlugins: [remarkGfm, remarkCjkFriendly],
        allowedElements: FEED_ALLOWED_ELEMENTS,
        unwrapDisallowed: true,
        urlTransform: (url) => resolveFeedHttpUrl(url, baseUrl) ?? "",
        components,
      },
      markdown,
    ),
  );
}

export async function GET() {
  // 跳过 cacheComponents 构建期静态执行，运行期仍命中内部缓存且故障可动态返回 503
  await connection();
  let site: string;
  let siteName: string;
  let entries: Awaited<ReturnType<typeof loadNotebookIndex>>["entries"];
  try {
    const [settings, index] = await Promise.all([getSiteSettings(), loadNotebookIndex()]);
    site = settings.siteUrl;
    siteName = settings.name;
    entries = index.entries.slice(0, FEED_LIMIT);
  } catch (error) {
    unstable_rethrow(error);
    if (getNotebookErrorCode(error) === "source_unconfigured") {
      return new Response("Notebook is not configured", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return new Response("Notebook feed unavailable", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const notebookUrl = `${site}/notebook`;
  const feedUrl = `${site}/notebook/feed.xml`;
  const itemUrl = (id: string) => `${notebookUrl}?id=${encodeURIComponent(id)}`;
  const bodies = await Promise.all(
    entries.map(async (entry) => {
      const html = await notebookMarkdownToFeedHtml(entry.content, itemUrl(entry.id));
      return `${html}${notebookImagesFeedHtml(entry.images, site)}`;
    }),
  );

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
<title>${escape(`真的小本子 - ${siteName}`)}</title>
<link>${escape(notebookUrl)}</link>
<description>${escape("久遠真的日常任务、复盘、AI 踩坑日记与四格漫画")}</description>
<language>zh-CN</language>
<atom:link href="${escape(feedUrl)}" rel="self" type="application/rss+xml"/>
${entries.length ? `<lastBuildDate>${new Date(entries[0].publishedAt).toUTCString()}</lastBuildDate>\n` : ""}${entries.map((entry, index) => {
    const url = itemUrl(entry.id);
    const categories = entry.tags.map((tag) => `<category>${escape(tag)}</category>`).join("\n");
    return `<item>
<title>${escape(notebookEntryTitle(entry))}</title>
<link>${escape(url)}</link>
<guid isPermaLink="true">${escape(url)}</guid>
<pubDate>${new Date(entry.publishedAt).toUTCString()}</pubDate>
${categories ? `${categories}\n` : ""}<content:encoded>${cdata(bodies[index])}</content:encoded>
</item>`;
  }).join("\n")}
</channel>
</rss>
`;
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
}
