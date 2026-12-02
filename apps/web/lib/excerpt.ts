// 匹配引号感知的 HTML/MDX 属性，避免属性值里出现 >（如 content="a > b secret"）时提前截断标签
const ATTR = `(?:[^>"']|"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*')*`;
const AUTHOR_NOTE_PAIR_RE = new RegExp(`<authorNote\\b${ATTR}>[\\s\\S]*?<\\/authorNote>`, "gi");
const AUTHOR_NOTE_SELF_RE = new RegExp(`<authorNote\\b${ATTR}\\/?>`, "gi");
const SPOILER_PAIR_RE = new RegExp(`<spoiler\\b${ATTR}>[\\s\\S]*?<\\/spoiler>`, "gi");
const RT_PAIR_RE = new RegExp(`<rt\\b${ATTR}>[\\s\\S]*?<\\/rt>`, "gi");
const TAG_VALUE_RE = new RegExp(`<tag\\b${ATTR}\\bvalue=(["'])((?:\\\\.|(?!\\1)[^\\\\])*)\\1${ATTR}\\/?>`, "gi");
const DATE_VALUE_RE = new RegExp(`<date\\b${ATTR}\\bvalue=(["'])((?:\\\\.|(?!\\1)[^\\\\])*)\\1${ATTR}\\/?>`, "gi");
const VOID_MDX_RE = new RegExp(`<(?:toc|tag|date|linkCard|gallery|livePhoto|excalidraw|mention)\\b${ATTR}\\/?>`, "gi");
const BLOCK_MDX_RE = new RegExp(`<\\/?(?:callout|columnGroup|column|details|summary|tabs|tabItem|tab|video|audio|mediaEmbed|embed)\\b${ATTR}>`, "gi");
const INLINE_MDX_RE = new RegExp(`<\\/?(?:ruby|span|mark|kbd|sub|sup|u|del|ins)\\b${ATTR}>`, "gi");

// 把 Markdown / Suzuri 投影正文压成一行纯文本：去掉代码块、私密作者注记、剧透内容、残余 MDX/HTML 容器标签、
// 图片、链接地址、标题/引用/列表符号和强调符号，不追求完整解析。
export function plainText(markdown: string | null | undefined) {
  return (markdown ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    // 私密作者注记绝不出现在摘录、OG 与阅读时长中（引号感知，防止属性值内的 > 提前结束标签）
    .replace(AUTHOR_NOTE_PAIR_RE, " ")
    .replace(AUTHOR_NOTE_SELF_RE, " ")
    .replace(/<authorNote\b[\s\S]*$/gi, " ")
    // 剧透内容屏蔽为占位符，避免摘要/OG 泄露剧透文本或源码标签
    .replace(SPOILER_PAIR_RE, "■■■")
    .replace(/<spoiler\b[\s\S]*$/gi, "■■■")
    // Suzuri 自闭合/注音/内联/块级 MDX 与 HTML 标签（保留正文里作为示例提到的 <head>、a > b）
    .replace(RT_PAIR_RE, "")
    .replace(TAG_VALUE_RE, " #$2 ")
    .replace(DATE_VALUE_RE, " $2 ")
    .replace(VOID_MDX_RE, " ")
    .replace(BLOCK_MDX_RE, " ")
    .replace(INLINE_MDX_RE, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/&#?\w+;/g, " ")
    // 引用符号只在行首去掉（可能嵌套），正文里提到的 <head>、a > b 保留
    .replace(/^\s{0,3}(?:(?:>\s*)+|(?:#{1,6}|[-*+]|\d+\.)\s+)/gm, "")
    // 删除线只去掉成对的 ~~，句尾单独的 ~~ 是语气，保留
    .replace(/~~(\S(?:.*?\S)?)~~/g, "$1")
    // 下划线（Haklex 的 ++文字++）同样只去掉成对的，C++、a++ 保留
    .replace(/\+\+(\S(?:.*?\S)?)\+\+/g, "$1")
    .replace(/[*_`|#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 正文开头的摘录：用于列表没有摘要时兜底、首页碎碎念预览
export function excerpt(markdown: string | null | undefined, length = 90) {
  const text = plainText(markdown);
  return text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;
}

// 阅读时长（分钟）：中文、日文按字数（每分钟约 400 字），英文等按词数（每分钟约 230 词），至少 1 分钟。
// 外文页面的列表用的是译文，只按字符数算会把英文估成中文的 3 倍长
export function readingMinutes(markdown: string | null | undefined) {
  const text = plainText(markdown);
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0;
  const words = text.match(/[\p{L}\p{N}]+/gu)?.filter((word) => !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)).length ?? 0;
  return Math.max(1, Math.round(cjk / 400 + words / 230));
}
