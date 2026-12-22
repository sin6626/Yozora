import { createElement } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import {
  DEFAULT_AI_DIALOGUE_PARTICIPANTS,
  type AiDialogueParticipants,
} from "../../../shared/ai-dialogue-participants";

// RSS 全文：把文章/手记的正文转成 HTML 放进 content:encoded。
// Markdown 走 react-markdown（不开 rehype-raw，并剥离残余 authorNote/遮罩 spoiler）；
// Plate 走 @suzuri/editor/static 的 renderSuzuriHtml（仅在 Node 路由中动态引入，绝不进入 RSC 组件树），
// 并二次剥离 authorNote、屏蔽 spoiler、补全相对地址；缺失或损坏的 Plate JSON 失败关闭为原文链接，不回退渲染 item.text。
// react-dom/server 与 @suzuri/editor/static 都动态引入，避免静态 import 触发 Next RSC 限制。

// XML 1.0 不允许的控制字符（保留 \t \n \r），留着会让整份 feed 解析失败
const invalidXml = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const SPOILER_MASK = "■■■";
const ATTR = `(?:[^>"']|"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*')*`;
const AUTHOR_NOTE_PAIR_RE = new RegExp(`<authorNote\\b${ATTR}>[\\s\\S]*?<\\/authorNote>`, "gi");
const AUTHOR_NOTE_SELF_RE = new RegExp(`<authorNote\\b${ATTR}\\/?>`, "gi");
const SPOILER_PAIR_RE = new RegExp(`<spoiler\\b${ATTR}>[\\s\\S]*?<\\/spoiler>`, "gi");
const FENCED_CODE_BLOCK_RE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm;

type PlateNode = Record<string, unknown>;

export const escapeXml = (value: string) =>
  value.replace(invalidXml, "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);

// CDATA 里不能出现 ]]>：拆成两段 CDATA 拼接
export const cdata = (value: string) => `<![CDATA[${value.replace(invalidXml, "").replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

function unescapeHtmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function stripLegacyTagsOutsideCode(segment: string): string {
  return segment
    .replace(AUTHOR_NOTE_PAIR_RE, "")
    .replace(AUTHOR_NOTE_SELF_RE, "")
    .replace(/<authorNote\b[\s\S]*$/gi, "")
    .replace(SPOILER_PAIR_RE, SPOILER_MASK)
    .replace(/<spoiler\b[\s\S]*$/gi, SPOILER_MASK);
}

function sanitizeLegacyPlateTagsForFeed(markdown: string): string {
  if (!/<(?:authorNote|spoiler)\b/i.test(markdown)) return markdown;
  let out = "";
  let lastIndex = 0;
  for (const match of markdown.matchAll(FENCED_CODE_BLOCK_RE)) {
    const start = match.index ?? 0;
    out += stripLegacyTagsOutsideCode(markdown.slice(lastIndex, start));
    out += match[0];
    lastIndex = start + match[0].length;
  }
  out += stripLegacyTagsOutsideCode(markdown.slice(lastIndex));
  return out;
}

function resolveFeedUrl(raw: unknown, base: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const safe = defaultUrlTransform(trimmed);
  if (!safe) return "";
  try {
    const resolved = new URL(safe, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return "";
    return resolved.href;
  } catch {
    return "";
  }
}

function isFullySpoilerLink(node: PlateNode): boolean {
  if (node.type !== "link" || !Array.isArray(node.children)) return false;
  let hasNonBlankLeaf = false;
  const check = (item: unknown): boolean => {
    if (!item || typeof item !== "object") return true;
    const child = item as PlateNode;
    if (typeof child.text === "string") {
      if (child.text.trim() !== "") {
        hasNonBlankLeaf = true;
        return Boolean(child.spoiler);
      }
      return true;
    }
    return Array.isArray(child.children) ? child.children.every(check) : false;
  };
  return node.children.every(check) && hasNonBlankLeaf;
}

function sanitizePlateNodesForFeed(nodes: unknown[], base: string): PlateNode[] {
  const out: PlateNode[] = [];
  let prevMaskedSpoiler = false;

  for (const raw of nodes) {
    if (!raw || typeof raw !== "object") continue;
    const node = raw as PlateNode;
    if (node.type === "authorNote") continue;

    if (typeof node.text === "string") {
      if (node.spoiler) {
        if (!prevMaskedSpoiler) {
          out.push({ text: SPOILER_MASK });
          prevMaskedSpoiler = true;
        }
        continue;
      }
      prevMaskedSpoiler = false;
      const cleanLeaf: PlateNode = { ...node };
      delete cleanLeaf.spoiler;
      delete cleanLeaf.color;
      delete cleanLeaf.backgroundColor;
      out.push(cleanLeaf);
      continue;
    }

    if (isFullySpoilerLink(node)) {
      if (!prevMaskedSpoiler) {
        out.push({ text: SPOILER_MASK });
        prevMaskedSpoiler = true;
      }
      continue;
    }

    prevMaskedSpoiler = false;
    // RSS 阅读器没有加载 katex.min.css，把公式转成行内/块级代码，既可读又避免输出大量内联 <span style="...">
    if (node.type === "inlineEquation" && typeof node.latex === "string") {
      out.push({ text: node.latex, code: true });
      continue;
    }
    if (node.type === "equation" && typeof node.latex === "string") {
      out.push({ type: "codeBlock", language: "latex", children: [{ text: node.latex }] });
      continue;
    }

    const copy: PlateNode = { ...node };

    for (const key of ["url", "videoUrl", "sourceUrl", "poster", "image", "favicon"] as const) {
      if (typeof copy[key] === "string") {
        const resolved = resolveFeedUrl(copy[key], base);
        if (resolved) copy[key] = resolved;
        else delete copy[key];
      }
    }

    if (copy.type === "gallery" && Array.isArray(copy.items)) {
      copy.items = copy.items
        .filter((item): item is PlateNode => Boolean(item && typeof item === "object"))
        .map((item) => {
          const resolved = resolveFeedUrl(item.url, base);
          return resolved ? { ...item, url: resolved } : null;
        })
        .filter((item): item is PlateNode & { url: string } => item !== null);
    }

    if (copy.type === "aiDialogue") {
      for (const avatarKey of ["userAvatar", "assistantAvatar"] as const) {
        if (typeof copy[avatarKey] === "string") {
          const resolved = resolveFeedUrl(copy[avatarKey], base);
          if (resolved) copy[avatarKey] = resolved;
          else delete copy[avatarKey];
        }
      }
      if (Array.isArray(copy.messages)) {
        copy.messages = copy.messages
          .filter((msg): msg is PlateNode => Boolean(msg && typeof msg === "object"))
          .map((msg) => {
            if (typeof msg.avatar !== "string") return msg;
            const resolved = resolveFeedUrl(msg.avatar, base);
            const nextMsg: PlateNode = { ...msg };
            if (resolved) nextMsg.avatar = resolved;
            else delete nextMsg.avatar;
            return nextMsg;
          });
      }
    }

    if (Array.isArray(node.children)) {
      const cleaned = sanitizePlateNodesForFeed(node.children, base);
      copy.children = cleaned.length > 0 ? cleaned : [{ text: "" }];
    }
    if (Array.isArray(node.caption)) {
      const cleaned = sanitizePlateNodesForFeed(node.caption, base);
      copy.caption = cleaned.length > 0 ? cleaned : [{ text: "" }];
    }

    out.push(copy);
  }

  return out;
}

function resolveHtmlAttributes(html: string, link: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\b(href|src)="([^"]*)"/gi, (_match, attr: string, value: string) => {
      // renderSuzuriHtml 已对属性做过一次 HTML 转义（如 &amp;）；先解码再补全 URL，最后只转义一次
      const decoded = unescapeHtmlEntities(value).trim();
      if (!decoded) return `${attr}=""`;
      const resolved = resolveFeedUrl(decoded, link);
      return `${attr}="${escapeXml(resolved)}"`;
    });
}

export async function markdownToFeedHtml(markdown: string, link: string) {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const safeMarkdown = sanitizeLegacyPlateTagsForFeed(markdown);
  return renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm, remarkCjkFriendly],
    urlTransform: (url) => resolveFeedUrl(url, link),
  }, safeMarkdown));
}

function plateFailClosedHtml(link: string): string {
  const href = resolveFeedUrl(link, link);
  return href ? `<p><a href="${escapeXml(href)}">${escapeXml(href)}</a></p>` : "";
}

export async function plateToFeedHtml(
  content: string | undefined,
  link: string,
  aiDialogueParticipants: AiDialogueParticipants = DEFAULT_AI_DIALOGUE_PARTICIPANTS,
) {
  if (typeof content !== "string" || !content.trim()) {
    return plateFailClosedHtml(link);
  }
  const [{ resolveAssistantIdentity, resolveUserIdentity, validateDocument }, { renderSuzuriHtml }] = await Promise.all([
    import("@suzuri/editor/schema"),
    import("@suzuri/editor/static"),
  ]);
  const checked = validateDocument(content, { requireEnvelope: true, fingerprintPolicy: "restamp" });
  if (!checked.ok) return plateFailClosedHtml(link);

  const sanitizedChildren = sanitizePlateNodesForFeed(
    Array.isArray(checked.envelope.document.children) ? checked.envelope.document.children : [],
    link,
  );
  const sanitizedEnvelope = {
    ...checked.envelope,
    document: {
      ...checked.envelope.document,
      children: sanitizedChildren.length > 0 ? sanitizedChildren : [{ type: "paragraph", children: [{ text: "" }] }],
    },
  };

  const html = await renderSuzuriHtml(sanitizedEnvelope as unknown as Parameters<typeof renderSuzuriHtml>[0], {
    aiDialogueParticipants,
    renderAiDialogue: (ctx) =>
      createElement(
        "div",
        null,
        ctx.messages.map((message) => {
          const speaker =
            message.role === "user"
              ? resolveUserIdentity(ctx, message, ctx.participants).label
              : resolveAssistantIdentity(ctx, message, ctx.participants).displayName;
          return createElement(
            "blockquote",
            { key: message.id },
            createElement("p", null, createElement("strong", null, speaker)),
            ctx.renderedBodies[message.id] ?? null,
          );
        }),
      ),
    renderCodeBlock: ({ code, language }) =>
      createElement("pre", null, createElement("code", language ? { className: `language-${language}` } : null, code)),
    renderMermaid: ({ code }) =>
      createElement("pre", null, createElement("code", { className: "language-mermaid" }, code)),
    renderImage: ({ url, alt, naturalWidth, naturalHeight }) =>
      createElement("img", { src: resolveFeedUrl(url, link), alt: alt ?? "", width: naturalWidth, height: naturalHeight }),
    renderGallery: ({ items }) =>
      createElement(
        "div",
        null,
        items.map((item, idx) =>
          createElement(
            "figure",
            { key: `${item.url}-${idx}` },
            createElement("img", { src: resolveFeedUrl(item.url, link), alt: item.alt ?? "", width: item.width, height: item.height }),
            item.caption ? createElement("figcaption", null, item.caption) : null,
          ),
        ),
      ),
    renderLivePhoto: ({ url, videoUrl, alt, naturalWidth, naturalHeight }) => {
      const cover = resolveFeedUrl(url, link);
      const clip = resolveFeedUrl(videoUrl, link);
      return createElement(
        "figure",
        null,
        cover ? createElement("img", { src: cover, alt: alt ?? "", width: naturalWidth, height: naturalHeight }) : null,
        clip ? createElement("p", null, createElement("a", { href: clip }, alt ? `Live Photo: ${alt}` : "Live Photo")) : null,
      );
    },
    renderEmbed: ({ sourceUrl, url }) => {
      const href = resolveFeedUrl(sourceUrl ?? url, link);
      return href ? createElement("p", null, createElement("a", { href }, href)) : null;
    },
  });

  return resolveHtmlAttributes(html, link);
}

export async function feedItemToHtml(
  item: { text: string; contentFormat?: string; content?: string },
  link: string,
  aiDialogueParticipants?: AiDialogueParticipants,
) {
  if (item.contentFormat === "plate") {
    return plateToFeedHtml(item.content, link, aiDialogueParticipants);
  }
  return markdownToFeedHtml(item.text, link);
}
