// Markdown → Plate（Suzuri @921d360）标准信封，供 `pnpm draft` 默认模式使用。
// 基于 @suzuri/editor/schema 的 fromMarkdown 解析标准 Markdown / GFM，再补充：
// - ::: note/tip/important/warning/caution 容器 → callout（带对应 icon）
// - ::: details 标题 → details + summary
// - > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION] → callout
// - 行内 ++下划线++ / ==高亮== / ||剧透|| → Plate leaf marks
// - 段落里单个裸网址 → linkCard（附标题、描述、封面、站点名与图标）
// - 图片回填图床 URL、naturalWidth/naturalHeight/thumbhash；同段连续多图合并为 gallery
// 输出经严格 validateDocument(..., { requireEnvelope: true }) 校验，保证与当前 Suzuri fingerprint 一致。
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import {
  createEnvelope,
  fromMarkdown,
  getLinkCardHostname,
  getSchemaIdentity,
  toMarkdown,
  validateDocument,
} from "../../apps/web/node_modules/@suzuri/editor/dist/schema/index.js";

const CALLOUT_ICONS = {
  note: "📝",
  tip: "💡",
  important: "✨",
  warning: "⚠️",
  caution: "🔥",
};
const CALLOUT_VARIANTS = new Set(Object.keys(CALLOUT_ICONS));
const CONTAINER_OPEN = /^:::\s*(note|tip|important|warning|caution|details)\b(.*)$/;
const CONTAINER_CLOSE = /^ {0,3}:::[ \t]*$/;
const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;
const INLINE_MARK_RE = /(\+\+|==|\|\|)/;
const INLINE_MARK_PROP = { "++": "underline", "==": "highlight", "||": "spoiler" };
const SPOILER_MASK = "■■■";
const META_TAG_RE = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi;

const remarkCodeParser = unified().use(remarkParse);
const gfmParser = unified().use(remarkParse).use(remarkGfm);
const plainAstText = (node) => node.value ?? node.children?.map(plainAstText).join("") ?? "";

function collect(markdown, pick) {
  const found = new Set();
  const walk = (node) => {
    const value = pick(node);
    if (value) found.add(value);
    node.children?.forEach(walk);
  };
  walk(gfmParser.runSync(gfmParser.parse(markdown)));
  return [...found];
}

function cardUrl(paragraphNode) {
  const [only] = paragraphNode.children;
  return paragraphNode.children.length === 1 && only.type === "link" && plainAstText(only) === only.url ? only.url : null;
}

// 正文里出现的全部图片地址（本机路径或网址），供上传与算元数据
export const collectImageUrls = (markdown) => collect(markdown, (node) => node.type === "image" && node.url);

// 会变成链接卡片的网址（段落里只有一个裸网址），供预先抓标题与描述
export const collectLinkCardUrls = (markdown) => collect(markdown, (node) => node.type === "paragraph" && cardUrl(node));

// 用 CommonMark AST（unified + remark-parse）计算所有代码块覆盖的 0-based 行号集合。
// 解析前把容器边界行（::: <kind> / :::）临时替换成保留原缩进的 "#" 避免影响块结构（同时不破坏列表内缩进围栏），行号 1:1 保持不变；
// 自动覆盖列表内缩进围栏、引用内围栏、4 反引号围栏、波浪线围栏与缩进代码块。
function collectCodeLineIndices(lines) {
  const masked = lines
    .map((line) =>
      CONTAINER_OPEN.test(line) || CONTAINER_CLOSE.test(line)
        ? line.replace(/^([ \t]*):::.*$/, "$1#")
        : line,
    )
    .join("\n");
  const tree = remarkCodeParser.parse(masked);
  const codeLines = new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "code" && node.position?.start?.line && node.position?.end?.line) {
      for (let line = node.position.start.line - 1; line <= node.position.end.line - 1; line++) {
        codeLines.add(line);
      }
      return;
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(tree);
  return codeLines;
}

function splitContainers(markdown) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const codeLines = collectCodeLineIndices(lines);
  const segments = [];
  let plainLines = [];
  for (let i = 0; i < lines.length; i++) {
    const open = codeLines.has(i) ? null : lines[i].match(CONTAINER_OPEN);
    if (!open) {
      plainLines.push(lines[i]);
      continue;
    }
    let depth = 1;
    let end = i + 1;
    for (; end < lines.length; end++) {
      if (codeLines.has(end)) continue;
      if (CONTAINER_OPEN.test(lines[end])) depth++;
      if (CONTAINER_CLOSE.test(lines[end]) && --depth === 0) break;
    }
    if (end >= lines.length) {
      throw new Error(`::: ${open[1]} 没有用单独一行的 ::: 结束（第 ${i + 1} 行）`);
    }
    segments.push({ markdown: plainLines.join("\n") });
    plainLines = [];
    segments.push({
      kind: open[1],
      rest: open[2].trim(),
      markdown: lines.slice(i + 1, end).join("\n"),
    });
    i = end;
  }
  segments.push({ markdown: plainLines.join("\n") });
  return segments;
}

function applyActiveMarks(node, active) {
  if (!node || typeof node !== "object") return node;
  if (typeof node.text === "string") {
    const next = { ...node };
    if (active.underline) next.underline = true;
    if (active.highlight) next.highlight = true;
    if (active.spoiler) next.spoiler = true;
    return next;
  }
  if (Array.isArray(node.children)) {
    return {
      ...node,
      children: node.children.map((child) => applyActiveMarks(child, active)),
    };
  }
  return node;
}

function expandInlineMarks(children) {
  const items = [];
  for (const child of children) {
    if (typeof child?.text === "string" && !child.code && INLINE_MARK_RE.test(child.text)) {
      const parts = child.text.split(INLINE_MARK_RE).filter(Boolean);
      for (const part of parts) {
        if (INLINE_MARK_PROP[part]) {
          items.push({ mark: part, template: child });
        } else {
          items.push({ node: { ...child, text: part } });
        }
      }
    } else if (child && typeof child === "object" && Array.isArray(child.children)) {
      items.push({ node: { ...child, children: expandInlineMarks(child.children) } });
    } else {
      items.push({ node: child });
    }
  }

  items.forEach((item, i) => {
    if (!item.mark || item.opener || item.closer) return;
    const close = items.findIndex((other, j) => j > i && other.mark === item.mark && !other.closer);
    if (close < 0) {
      items[i] = { node: { ...item.template, text: item.mark } };
    } else {
      item.opener = true;
      items[close].closer = true;
    }
  });

  const active = { underline: false, highlight: false, spoiler: false };
  const out = [];
  for (const item of items) {
    if (item.mark) {
      const prop = INLINE_MARK_PROP[item.mark];
      active[prop] = !active[prop];
      continue;
    }
    const hasActive = active.underline || active.highlight || active.spoiler;
    out.push(hasActive ? applyActiveMarks(item.node, active) : item.node);
  }
  return out.length > 0 ? out : [{ text: "" }];
}

function plainTextOf(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.children)) return node.children.map(plainTextOf).join("");
  return "";
}

function extractBareLinkUrl(paragraph) {
  if (paragraph?.type !== "paragraph" || !Array.isArray(paragraph.children)) return null;
  const meaningful = paragraph.children.filter(
    (child) => !(typeof child?.text === "string" && child.text === ""),
  );
  if (meaningful.length !== 1) return null;
  const only = meaningful[0];
  if (only?.type !== "link" || typeof only.url !== "string") return null;
  return plainTextOf(only).trim() === only.url ? only.url : null;
}

function enrichImageNode(node, images) {
  const meta = images.get(node.url);
  if (!meta) return node;
  return {
    type: "image",
    url: meta.src,
    ...(node.alt ? { alt: node.alt } : {}),
    ...(node.caption ? { caption: node.caption } : {}),
    ...(meta.width ? { naturalWidth: meta.width } : {}),
    ...(meta.height ? { naturalHeight: meta.height } : {}),
    ...(meta.thumbhash ? { thumbhash: meta.thumbhash } : {}),
    children: [{ text: "" }],
  };
}

function transformBlockquote(node, ctx) {
  const first = node.children?.[0];
  if (first?.type === "paragraph" && Array.isArray(first.children) && typeof first.children[0]?.text === "string") {
    const match = first.children[0].text.match(ALERT_RE);
    if (match) {
      const variant = match[1].toLowerCase();
      const restText = first.children[0].text.slice(match[0].length);
      const nextFirstChildren = restText
        ? [{ ...first.children[0], text: restText }, ...first.children.slice(1)]
        : first.children.slice(1);
      const nextChildren = [
        ...(nextFirstChildren.length > 0 ? [{ ...first, children: nextFirstChildren }] : []),
        ...node.children.slice(1),
      ];
      return {
        type: "callout",
        variant,
        icon: CALLOUT_ICONS[variant],
        children: transformNodes(nextChildren.length > 0 ? nextChildren : [{ type: "paragraph", children: [{ text: "" }] }], ctx),
      };
    }
  }
  return { ...node, children: transformNodes(node.children ?? [], ctx) };
}

function isEmptyParagraph(node) {
  return (
    node?.type === "paragraph" &&
    Array.isArray(node.children) &&
    node.children.every((child) => typeof child?.text === "string" && !child.text.trim())
  );
}

function transformNodes(nodes, ctx) {
  const transformed = [];
  for (const raw of nodes) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw.text === "string") {
      transformed.push(raw);
      continue;
    }

    if (raw.type === "image") {
      transformed.push(enrichImageNode(raw, ctx.images));
      continue;
    }

    if (raw.type === "paragraph") {
      const bareUrl = extractBareLinkUrl(raw);
      if (bareUrl && /^https?:\/\//i.test(bareUrl)) {
        const meta = ctx.links.get(bareUrl) ?? {};
        const fallbackTitle = getLinkCardHostname(bareUrl) || bareUrl;
        const resolvedTitle = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : fallbackTitle;
        transformed.push({
          type: "linkCard",
          url: bareUrl,
          title: resolvedTitle,
          ...(meta.description ? { description: meta.description } : {}),
          ...(meta.image ? { image: meta.image } : {}),
          ...(meta.favicon ? { favicon: meta.favicon } : {}),
          ...(meta.siteName ? { siteName: meta.siteName } : {}),
          children: [{ text: "" }],
        });
        continue;
      }
      transformed.push({
        ...raw,
        children: expandInlineMarks(transformNodes(raw.children ?? [], ctx)),
      });
      continue;
    }

    if (raw.type === "blockquote") {
      transformed.push(transformBlockquote(raw, ctx));
      continue;
    }

    if (Array.isArray(raw.children)) {
      const nextChildren = transformNodes(raw.children, ctx);
      transformed.push({
        ...raw,
        children:
          raw.type === "heading" || raw.type === "summary"
            ? expandInlineMarks(nextChildren)
            : nextChildren,
      });
      continue;
    }

    transformed.push(raw);
  }

  // 把连续紧邻的多张图片合并为 gallery（单张保持为 image）
  const out = [];
  let imageRun = [];
  const flushImages = () => {
    if (imageRun.length === 1) {
      out.push(imageRun[0]);
    } else if (imageRun.length > 1) {
      out.push({
        type: "gallery",
        layout: ctx.galleryLayout,
        columns: Math.min(3, Math.max(2, imageRun.length)),
        items: imageRun.map((img) => ({
          url: img.url,
          ...(img.alt ? { alt: img.alt } : {}),
          ...(img.naturalWidth ? { width: img.naturalWidth } : {}),
          ...(img.naturalHeight ? { height: img.naturalHeight } : {}),
          ...(img.thumbhash ? { thumbhash: img.thumbhash } : {}),
        })),
        children: [{ text: "" }],
      });
    }
    imageRun = [];
  };

  for (const node of transformed) {
    if (node.type === "image") {
      imageRun.push(node);
    } else {
      flushImages();
      out.push(node);
    }
  }
  flushImages();
  return out;
}

// @suzuri/editor/schema 的 fromMarkdown 在遇到“列表项以代码块开头”
// （例如 `- \`\`\`js ...`、`1. \`\`\`ts ...` 或 `-\n  \`\`\`md ...`）时会把 code 节点压扁成普通列表文字。
// 这里在交给 fromMarkdown 前，按 CommonMark AST 精确偏移把此类 code 节点暂换成无 Markdown 语法字符的占位符，
// 转换后再原地还原为真正的 Plate codeBlock 节点。
function extractLeadingListCodeBlocks(markdown) {
  const tree = remarkCodeParser.parse(markdown);
  const targets = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "listItem" && Array.isArray(node.children)) {
      const first = node.children[0];
      if (
        first?.type === "code" &&
        typeof first.position?.start?.offset === "number" &&
        typeof first.position?.end?.offset === "number"
      ) {
        targets.push(first);
      }
      for (let i = 1; i < node.children.length; i++) walk(node.children[i]);
      return;
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(tree);
  if (targets.length === 0) return { markdown, placeholders: null };

  let prefix = "SUZURILISTCODEBLOCK";
  while (markdown.includes(prefix)) prefix += "X";

  const placeholders = new Map();
  let rewritten = markdown;
  const indexed = targets.map((node, index) => ({ node, token: `${prefix}${index}END` }));
  indexed.sort((a, b) => b.node.position.start.offset - a.node.position.start.offset);
  for (const { node, token } of indexed) {
    const lang = typeof node.lang === "string" ? node.lang.split(/\s+/)[0] : "";
    placeholders.set(token, {
      type: "codeBlock",
      ...(lang ? { language: lang } : {}),
      children: [{ text: typeof node.value === "string" ? node.value : "" }],
    });
    const after = rewritten.slice(node.position.end.offset);
    rewritten =
      rewritten.slice(0, node.position.start.offset) +
      token +
      after;
  }
  return { markdown: rewritten, placeholders, prefix };
}

function trimEdgeLinebreaks(children, { leading = false, trailing = false }) {
  const next = children.map((child) => (child && typeof child === "object" ? { ...child } : child));
  if (leading) {
    while (next.length > 0 && typeof next[0]?.text === "string") {
      next[0].text = next[0].text.replace(/^(?:\r?\n)+/, "");
      if (next[0].text === "" && next.length > 1) next.shift();
      else break;
    }
  }
  if (trailing) {
    while (next.length > 0 && typeof next[next.length - 1]?.text === "string") {
      const last = next[next.length - 1];
      last.text = last.text.replace(/(?:\r?\n)+$/, "");
      if (last.text === "" && next.length > 1) next.pop();
      else break;
    }
  }
  return next;
}

function splitParagraphByPlaceholders(paragraph, placeholders, tokenRe) {
  const fullText = plainTextOf(paragraph);
  if (!tokenRe.test(fullText)) return [paragraph];
  tokenRe.lastIndex = 0;

  const exact = placeholders.get(fullText.trim());
  if (exact) return [exact];

  const blocks = [];
  let run = [];
  const flushRun = (trimLeading, trimTrailing) => {
    const cleaned = trimEdgeLinebreaks(run, { leading: trimLeading, trailing: trimTrailing });
    const hasContent = cleaned.some((n) => (typeof n?.text === "string" ? n.text.trim() !== "" : true));
    if (hasContent) {
      blocks.push({ ...paragraph, children: cleaned });
    }
    run = [];
  };

  let afterPlaceholder = false;
  for (const child of paragraph.children ?? []) {
    if (typeof child?.text !== "string" || !tokenRe.test(child.text)) {
      tokenRe.lastIndex = 0;
      run.push(child);
      continue;
    }
    tokenRe.lastIndex = 0;
    let lastIdx = 0;
    for (const match of child.text.matchAll(tokenRe)) {
      const idx = match.index ?? 0;
      const beforeText = child.text.slice(lastIdx, idx);
      if (beforeText) run.push({ ...child, text: beforeText });
      flushRun(afterPlaceholder, true);
      const restored = placeholders.get(match[0]);
      if (restored) blocks.push(restored);
      afterPlaceholder = true;
      lastIdx = idx + match[0].length;
    }
    const tailText = child.text.slice(lastIdx);
    if (tailText) run.push({ ...child, text: tailText });
  }
  flushRun(afterPlaceholder, false);
  return blocks;
}

function restoreLeadingListCodeBlocks(nodes, placeholders, prefix) {
  if (!placeholders || placeholders.size === 0) return nodes;
  const tokenRe = new RegExp(`${prefix}\\d+END`, "g");
  const walk = (list) => {
    // 预先按 (listId, indent) 追踪原始有序列表序号；若某有序列表项被完全替换为独立 codeBlock，
    // 给后续同组列表项换新 listId 并在首项设 listStart 为原始序号，确保 Markdown 与 HTML 都不丢号。
    const origOrdinal = new Map();
    const splitState = new Map();
    const out = [];

    for (const node of list) {
      if (!node || typeof node !== "object") {
        out.push(node);
        continue;
      }

      const isNumbered =
        node.type === "paragraph" &&
        node.listType === "numbered" &&
        typeof node.listId === "string";
      const listKey = isNumbered ? `${node.listId}\u0000${node.indent ?? 1}` : null;
      let currentOrdinal = null;
      if (listKey) {
        const start = typeof node.listStart === "number" ? node.listStart : null;
        currentOrdinal = start ?? (origOrdinal.get(listKey) ?? 0) + 1;
        origOrdinal.set(listKey, currentOrdinal);
      }

      if (node.type === "paragraph") {
        const pieces = splitParagraphByPlaceholders(node, placeholders, tokenRe);
        if (listKey) {
          const retainedListItem = pieces.some(
            (p) => p?.type === "paragraph" && p.listType === "numbered",
          );
          if (!retainedListItem) {
            const prev = splitState.get(listKey) ?? { seg: 0, needsStart: false };
            splitState.set(listKey, { seg: prev.seg + 1, needsStart: true });
            out.push(...pieces);
            continue;
          }
          const state = splitState.get(listKey);
          if (state && state.seg > 0) {
            const newListId = `${node.listId}-s${state.seg}`;
            let appliedStart = false;
            out.push(
              ...pieces.map((p) => {
                if (p?.type !== "paragraph" || p.listType !== "numbered") return p;
                const updated = { ...p, listId: newListId };
                if (state.needsStart && !appliedStart) {
                  updated.listStart = currentOrdinal;
                  appliedStart = true;
                  state.needsStart = false;
                }
                return updated;
              }),
            );
            continue;
          }
        }
        out.push(...pieces);
        continue;
      }

      if (Array.isArray(node.children)) {
        out.push({ ...node, children: walk(node.children) });
        continue;
      }
      out.push(node);
    }

    return out;
  };
  const restored = walk(nodes);
  if (JSON.stringify(restored).includes(prefix)) {
    throw new Error("内部列表代码块占位符未完全还原");
  }
  return restored;
}

function parsePlainSegment(markdown, ctx) {
  if (!markdown.trim()) return [];
  const { markdown: prepared, placeholders, prefix } = extractLeadingListCodeBlocks(markdown);
  const parsed = fromMarkdown(prepared);
  if (!parsed.ok || !parsed.document) {
    throw new Error(`Markdown 转 Plate 失败：${parsed.error ?? "未知错误"}`);
  }
  const restored = restoreLeadingListCodeBlocks(parsed.document.children, placeholders, prefix);
  const nodes = transformNodes(restored, ctx);
  return nodes.filter((node, idx, all) => !(all.length === 1 && isEmptyParagraph(node) && !markdown.trim()));
}

function convertSegments(markdown, ctx) {
  const children = [];
  for (const segment of splitContainers(markdown)) {
    if (!segment.kind) {
      children.push(...parsePlainSegment(segment.markdown, ctx));
      continue;
    }
    const inner = convertSegments(segment.markdown, ctx);
    const safeInner = inner.length > 0 ? inner : [{ type: "paragraph", children: [{ text: "" }] }];
    if (CALLOUT_VARIANTS.has(segment.kind)) {
      children.push({
        type: "callout",
        variant: segment.kind,
        icon: CALLOUT_ICONS[segment.kind],
        children: safeInner,
      });
      continue;
    }
    const summary =
      segment.rest.match(/summary="([^"]*)"/)?.[1] ??
      segment.rest.replace(/\bopen\b/, "").replace(/[{}]/g, "").trim();
    children.push({
      type: "details",
      children: [
        { type: "summary", children: [{ text: summary || "详情" }] },
        ...safeInner,
      ],
    });
  }
  return children;
}

function isFullySpoilerInline(node) {
  if (!node || typeof node !== "object") return false;
  if (typeof node.text === "string") {
    return node.text.trim() === "" ? true : Boolean(node.spoiler);
  }
  if (!Array.isArray(node.children) || node.children.length === 0) return false;
  let hasNonEmptyLeaf = false;
  const check = (n) => {
    if (!n || typeof n !== "object") return true;
    if (typeof n.text === "string") {
      if (n.text.trim() !== "") {
        hasNonEmptyLeaf = true;
        return Boolean(n.spoiler);
      }
      return true;
    }
    return Array.isArray(n.children) ? n.children.every(check) : false;
  };
  return node.children.every(check) && hasNonEmptyLeaf;
}

function sanitizePublicPlateNodes(nodes) {
  const out = [];
  let prevMasked = false;
  for (const raw of nodes) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.type === "authorNote") continue;
    if (raw.type === "link" && isFullySpoilerInline(raw)) {
      if (!prevMasked) {
        out.push({ text: SPOILER_MASK });
        prevMasked = true;
      }
      continue;
    }
    if (typeof raw.text === "string") {
      if (raw.spoiler) {
        if (!prevMasked) {
          out.push({ text: SPOILER_MASK });
          prevMasked = true;
        }
        continue;
      }
      prevMasked = false;
      const copy = { ...raw };
      delete copy.spoiler;
      out.push(copy);
      continue;
    }
    prevMasked = false;
    const copy = { ...raw };
    if (Array.isArray(raw.children)) {
      const cleaned = sanitizePublicPlateNodes(raw.children);
      copy.children = cleaned.length > 0 ? cleaned : [{ text: "" }];
    }
    out.push(copy);
  }
  return out;
}

export function plateToPublicMarkdown(envelope) {
  const sanitized = createEnvelope({
    children: sanitizePublicPlateNodes(envelope.document.children),
  });
  const result = toMarkdown(sanitized);
  if (!result.ok) {
    throw new Error(`Plate 导出 Markdown 失败：${result.error ?? "未知错误"}`);
  }
  return result.markdown.trim();
}

export function markdownToPlate(
  markdown,
  { images = new Map(), links = new Map(), galleryLayout = "grid" } = {},
) {
  const ctx = { images, links, galleryLayout };
  const children = convertSegments(markdown, ctx);
  const envelope = createEnvelope({
    children: children.length > 0 ? children : [{ type: "paragraph", children: [{ text: "" }] }],
  });
  const checked = validateDocument(envelope, { requireEnvelope: true });
  if (!checked.ok) {
    throw new Error(`生成的 Plate 信封未通过严格校验：${checked.error ?? "未知错误"}`);
  }
  const identity = getSchemaIdentity();
  if (checked.envelope.schema.fingerprint !== identity.fingerprint) {
    throw new Error(
      `Plate schema fingerprint 不匹配：期望 ${identity.fingerprint}，实际 ${checked.envelope.schema.fingerprint}`,
    );
  }
  return checked.envelope;
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseHtmlAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of tag.matchAll(re)) {
    const key = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(value).trim();
  }
  return attrs;
}

function resolveHttpAssetUrl(raw, base) {
  if (!raw) return undefined;
  try {
    const resolved = new URL(raw.trim(), base);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.href : undefined;
  } catch {
    return undefined;
  }
}

// 与 Core link-meta.service.ts 保持一致：支持 \s*=\s*、引号内 '>' 与严格 OG 优先级（与标签在 HTML 中的顺序无关）。
export function extractHtmlLinkMeta(html, baseUrl) {
  const metas = new Map();
  for (const match of html.matchAll(META_TAG_RE)) {
    const attrs = parseHtmlAttributes(match[0]);
    const key = (attrs.property || attrs.name || "").toLowerCase();
    if (key && attrs.content && !metas.has(key)) {
      metas.set(key, attrs.content);
    }
  }
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title =
    metas.get("og:title") ||
    metas.get("twitter:title") ||
    (titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : "");
  const description =
    metas.get("og:description") ||
    metas.get("twitter:description") ||
    metas.get("description") ||
    "";
  const image = resolveHttpAssetUrl(metas.get("og:image") || metas.get("twitter:image"), baseUrl);
  const siteName = metas.get("og:site_name") || "";
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(siteName ? { siteName } : {}),
  };
}
