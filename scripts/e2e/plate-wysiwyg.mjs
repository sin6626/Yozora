// 浏览器回归测试：后台怎么编辑，前台读者就读到什么。同一份 Plate 文档，后台编辑器（Vite + PostCSS）和前台正文
// （隔离库临时文章页的 .article-plate）每个块、每段行内代码的字体、行高、间距、颜色必须一样，浅色深色各一遍。
// 仅在隔离环境运行（scripts/lib/e2e-guard.mjs），跑完自动删除临时文章。先开 node scripts/dev.mjs --test --with-admin。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { isolatedTarget } from "../lib/e2e-guard.mjs";

const target = isolatedTarget();
const { MongoClient } = createRequire(new URL("../../apps/core/package.json", import.meta.url))("mongodb");
const { createEnvelope, toMarkdown } = await import(
  new URL("../../apps/web/node_modules/@suzuri/editor/dist/schema/index.js", import.meta.url),
);

const web = target.webUrl.replace(/\/$/, "");
const admin = process.env.ADMIN_URL ?? "http://127.0.0.1:9529";
const cover = "/sample-media/live-cover.jpg";

const envelope = createEnvelope({
  children: [
    {
      type: "paragraph",
      children: [
        { text: "一张实况照片包含" },
        { type: "link", url: cover, children: [{ text: "静态封面" }] },
        { text: "和一段短片。按原比例展示时，宽高比为 " },
        { type: "inlineEquation", latex: "r = w / h", children: [{ text: "" }] },
        { text: "，也包含行内代码 " },
        { text: "cover.jpg", code: true },
        { text: "。" },
      ],
    },
    { type: "callout", variant: "note", icon: "ℹ️", children: [{ type: "paragraph", children: [{ text: "封面可以独立显示，读者打开文章时先看到这张照片。" }] }] },
    { type: "callout", variant: "tip", icon: "💡", children: [{ type: "paragraph", children: [{ text: "长按下方的实况照片，就能观看对应的短片。" }] }] },
    { type: "callout", variant: "warning", icon: "⚠️", children: [{ type: "paragraph", children: [{ text: "只保存封面会丢失动态画面。归档时要保留两份文件。" }] }] },
    {
      type: "table",
      children: [
        {
          type: "tableRow",
          children: [
            { type: "tableCell", header: true, children: [{ type: "paragraph", children: [{ text: "文件" }] }] },
            { type: "tableCell", header: true, children: [{ type: "paragraph", children: [{ text: "用途" }] }] },
          ],
        },
        {
          type: "tableRow",
          children: [
            { type: "tableCell", children: [{ type: "paragraph", children: [{ text: "JPEG" }] }] },
            { type: "tableCell", children: [{ type: "paragraph", children: [{ text: "静态封面" }] }] },
          ],
        },
        {
          type: "tableRow",
          children: [
            { type: "tableCell", children: [{ type: "paragraph", children: [{ text: "MP4" }] }] },
            { type: "tableCell", children: [{ type: "paragraph", children: [{ text: "动态画面" }] }] },
          ],
        },
      ],
    },
    { type: "codeBlock", language: "js", children: [{ text: 'const cover = "/sample-media/live-cover.jpg";' }] },
    { type: "image", url: cover, width: 320, alt: "实况照片封面", children: [{ text: "" }] },
    { type: "livePhoto", url: cover, videoUrl: "/sample-media/live-clip.mp4", alt: "实况照片", children: [{ text: "" }] },
  ],
});

// 颜色画到画布上读回来比：后台构建会把 oklch() 换成 rgb()，超出 sRGB 的颜色会差几个单位（按透明度折算后差 6 以内算同色）。表格左边 16px 是编辑器的行手柄
const collect = (root) => `(async () => {
  await document.fonts.ready;
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const color = (value) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = value; pen.fillRect(0, 0, 1, 1); return [...pen.getImageData(0, 0, 1, 1).data]; };
  const keys = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "padding", "margin", "borderWidth", "borderRadius"];
  const read = (el) => {
    const style = getComputedStyle(el);
    return { ...Object.fromEntries(keys.map((key) => [key, style[key]])), color: color(style.color), background: color(style.backgroundColor) };
  };
  const out = {};
  for (const el of document.querySelector('${root}').querySelectorAll('[data-editor-path][data-editor-node="element"]')) {
    const id = el.dataset.editorPath + " " + [...el.classList].find((name) => name.startsWith("editor-"));
    out[id] = read(el);
    if (el.matches(".editor-table")) delete out[id].margin;
    const code = el.querySelector(":scope .editor-code");
    if (code) out[id + " code"] = read(code);
  }
  return out;
})()`;
const same = (a, b) => (Array.isArray(a) ? a.every((value, i) => Math.abs(value - b[i]) * (i < 3 ? a[3] / 255 : 1) <= 6) : a === b);

const mongo = new MongoClient(target.mongoUrl, { directConnection: true });
let insertedId = null;
let browser;
try {
  await mongo.connect();
  const db = mongo.db(target.db);
  const category = await db.collection("categories").findOne({}, { sort: { _id: 1 } });
  assert.ok(category, "库里要有分类");
  const slug = `e2e-wysiwyg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const { insertedId: id } = await db.collection("posts").insertOne({
    slug,
    title: "e2e Plate WYSIWYG（测试会自动删除）",
    categoryId: category._id,
    isPublished: true,
    copyright: false,
    allowComment: false,
    commentsIndex: 0,
    tags: [],
    images: [],
    meta: null,
    count: { read: 0, like: 0 },
    related: [],
    created: new Date(),
    modified: null,
    summary: null,
    contentFormat: "plate",
    content: JSON.stringify(envelope),
    text: toMarkdown(envelope).markdown,
  });
  insertedId = id;
  const postUrl = `${web}/posts/${encodeURIComponent(category.slug)}/${encodeURIComponent(slug)}`;

  browser = await openBrowser({ port: 9488 });
  await browser.setViewport(1920, 991);
  for (const theme of ["light", "dark"]) {
    await browser.goto(postUrl, 5000);
    await browser.evaluate(`document.documentElement.dataset.theme = "${theme}"`);
    await sleep(800); // 表格单元格的颜色有过渡
    const reader = await browser.evaluate(collect(".article-plate"));
    await browser.goto(`${admin}/test/plate-parity.html`, 5000);
    await browser.evaluate(`document.documentElement.classList.toggle("dark", ${theme === "dark"}), window.mountEditor(${JSON.stringify(envelope)}, "article"), 0`);
    await sleep(2500);
    const editor = await browser.evaluate(collect(".plate-editor"));
    const blocks = Object.keys(editor);
    assert.ok(blocks.length >= 15, `后台应渲染出整篇示例，只有 ${blocks.length} 块`);
    assert.deepEqual(Object.keys(reader).sort(), blocks.sort(), "前后台应有同样的块");
    const differences = blocks.flatMap((keyId) =>
      Object.keys(editor[keyId])
        .filter((key) => !same(editor[keyId][key], reader[keyId][key]))
        .map((key) => ({ theme, id: keyId, key, editor: editor[keyId][key], reader: reader[keyId][key] })),
    );
    assert.deepEqual(differences, [], JSON.stringify(differences.slice(0, 5), null, 1));
    const prose = editor[blocks.find((keyId) => keyId.endsWith("editor-paragraph"))];
    assert.deepEqual([prose.fontSize, prose.lineHeight], ["16px", "28px"], "正文 16px / 28px");
  }
  console.log("PASS Admin 编辑器和前台正文逐块样式一致（浅色、深色）");
} finally {
  await browser?.close();
  if (insertedId) {
    await mongo.db(target.db).collection("posts").deleteOne({ _id: insertedId });
  }
  await mongo.close();
}
