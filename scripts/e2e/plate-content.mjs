// 浏览器回归测试：Plate（@suzuri/editor）正文（2026-11-27 Suzuri 迁移阶段 2）。
// 直接往 Mongo 插几篇临时内容（不经 Core 接口，不发订阅邮件、不触发 AI），跑完删掉：
// 一篇全节点 Plate 文章、一篇 Plate 手记、一篇坏信封的 Plate 文章，以及 Markdown、Lexical 文章各一篇做回归。
// 检查：服务端渲染出 Suzuri 正文且没有控制台报错；标题带 id、目录能跳；代码块是Suzuri 原生高亮 + 复制按钮；KaTeX 字体生效；
// 图片保留调过的宽度、点开放大；提示框沿用 Suzuri 中性底色；实况图按住和点 LIVE 都能播；深浅主题都使用 Suzuri 主题；
// 手记用衬线体；手机宽度不横向溢出；坏信封退回 Markdown、不报错；Markdown、Lexical 文章照旧。截图存 .local/previews/plate-content/。
// 只在隔离环境跑（scripts/lib/e2e-guard.mjs，三个地址都必须显式给出，连别处要另设 E2E_ALLOW_NON_ISOLATED=1）：node scripts/dev.mjs --test 后
//   pnpm e2e:plate（= WEB_URL=http://127.0.0.1:2523 MONGO_URL=mongodb://127.0.0.1:27029 MONGO_DB=sinpersonalspace-verify node scripts/e2e/plate-content.mjs）
// 每次用新的 slug 和 nid，跑完只删本次插入的 _id。加 PLATE_E2E_KEEP=1 跑完不删，留给人工在浏览器里看（之后要自己按 slug 前缀删掉）。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { isolatedTarget } from "../lib/e2e-guard.mjs";

const target = isolatedTarget();

const { MongoClient } = createRequire(new URL("../../apps/core/package.json", import.meta.url))("mongodb");
const { createEnvelope, SUZURI_SAMPLE_DOCUMENT, toMarkdown } = await import(new URL("../../apps/web/node_modules/@suzuri/editor/dist/schema/index.js", import.meta.url));
const base = target.webUrl.replace(/\/$/, "");
const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const shots = new URL("../../.local/previews/plate-content/", import.meta.url);
mkdirSync(shots, { recursive: true });

const cover = "/sample-media/live-cover.jpg";
const clip = "/sample-media/live-clip.mp4";
const document = {
  children: [
    ...SUZURI_SAMPLE_DOCUMENT.children.map((node) => {
      if (node.type === "livePhoto") return { ...node, url: cover, videoUrl: clip };
      if (node.type === "image") return { ...node, url: cover };
      if (node.type === "video" || node.type === "audio") return { ...node, url: clip };
      if (node.type === "gallery" && Array.isArray(node.items)) {
        return {
          ...node,
          items: node.items.map((item) => (item.url === "/demo/live-photo-cover.jpg" ? { ...item, url: cover } : item)),
        };
      }
      return node;
    }),
    { type: "heading", level: 2, children: [{ text: "中文标题" }] },
    { type: "paragraph", children: [{ text: "中文段落，" }, { text: "加粗", bold: true }, { text: "。" }] },
    { type: "callout", variant: "warning", icon: "⚠️", children: [{ text: "注意事项" }] },
    { type: "callout", variant: "tip", icon: "💡", children: [{ text: "小技巧" }] },
  ],
};
const envelope = createEnvelope(document);
const content = JSON.stringify(envelope);
const text = toMarkdown(envelope).markdown;
const broken = JSON.stringify({ ...envelope, document: { children: [{ type: "banner", children: [{ text: "x" }] }] } });
const lexical = JSON.stringify({ root: { type: "root", version: 1, format: "", indent: 0, direction: null, children: [{ type: "heading", tag: "h2", version: 1, format: "", indent: 0, direction: null, children: [{ type: "text", version: 1, text: "Lexical 标题", format: 0, detail: 0, mode: "normal", style: "" }] }] } });

const waitFor = async (browser, expression, ms = 20000) => {
  for (let t = 0; t < ms; t += 200) { if (await browser.evaluate(expression)) return true; await sleep(200); }
  return false;
};
const shot = async (browser, name) => {
  const { result } = await browser.send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
  writeFileSync(new URL(`${name}.jpg`, shots), Buffer.from(result.data, "base64"));
};
const center = (selector) => `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
const mouse = (browser, type, { x, y }) => browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "mouse" });

const mongo = new MongoClient(target.mongoUrl, { directConnection: true });
const inserted = { posts: [], notes: [] };
let browser;
try {
  await mongo.connect();
  const db = mongo.db(target.db);
  const category = await db.collection("categories").findOne({}, { sort: { _id: 1 } });
  assert.ok(category, "库里要有分类");
  const posts = db.collection("posts");
  const notes = db.collection("notes");
  const slugs = ["plate", "plate-broken", "markdown", "lexical"].map((kind) => `e2e-${kind}-${run}`);
  const nid = 900_000_000 + Math.floor(Math.random() * 90_000_000);
  const now = new Date();
  const post = (slug, title, extra) => ({
    slug, title, categoryId: category._id, isPublished: true, copyright: false, allowComment: true, commentsIndex: 0,
    tags: [], images: [], meta: null, count: { read: 0, like: 0 }, related: [], created: now, modified: null, summary: null, ...extra,
  });
  const postDocs = [
    post(slugs[0], "e2e Plate 全节点（测试会自动删除）", { contentFormat: "plate", content, text }),
    post(slugs[1], "e2e Plate 坏信封（测试会自动删除）", { contentFormat: "plate", content: broken, text: "## 兜底标题\n\n兜底正文。" }),
    post(slugs[2], "e2e Markdown（测试会自动删除）", { contentFormat: "markdown", text: "## Markdown 标题\n\n正文。" }),
    post(slugs[3], "e2e Lexical（测试会自动删除）", { contentFormat: "lexical", content: lexical, text: "## Lexical 标题" }),
  ];
  // 一篇一篇插，插成功一篇记一篇：中途失败也只删本次真的插进去的
  for (const doc of postDocs) inserted.posts.push((await posts.insertOne(doc)).insertedId);
  inserted.notes.push((await notes.insertOne({
    nid, title: "e2e Plate 手记（测试会自动删除）", isPublished: true, allowComment: true, commentsIndex: 0, contentFormat: "plate", content, text,
    images: [], meta: null, mood: "平静", weather: "晴", topicId: null, count: { read: 0, like: 0 }, created: now, modified: null, publicAt: null, bookmark: false,
  })).insertedId);
  const postUrl = (slug) => `${base}/posts/${category.slug}/${slug}`;

  // 正文不能先闪一下 Markdown 兜底再换成 Plate：服务端直接给出的 HTML 里只有 Plate 正文，没有单独的 Markdown 正文块
  const firstHtml = await (await fetch(postUrl(slugs[0]))).text();
  assert.ok(firstHtml.includes('class="article-plate"'), "服务端 HTML 里有 Plate 正文");
  assert.equal(firstHtml.includes('class="article-body"'), false, "服务端 HTML 里不能先出 Markdown 兜底（会闪一下）");

  browser = await openBrowser({ port: 9493 });
  await browser.setViewport(1920, 991);
  await browser.goto(postUrl(slugs[0]), 4000);
  assert.ok(await waitFor(browser, `document.querySelector(".article-plate .suzuri-root")?.checkVisibility() === true`, 60000), "Plate 文章渲染出 Suzuri 正文");
  const page = await browser.evaluate(`(() => {
    const root = document.querySelector(".article-plate .suzuri-root");
    const title = document.querySelector(".post-detail-title");
    const style = (el) => el && getComputedStyle(el);
    const tones = Object.fromEntries([...document.querySelectorAll(".editor-callout")].map((el) => [el.dataset.variant, style(el).backgroundColor]));
    const img = document.querySelector(".editor-image img");
    const link = root.querySelector(".editor-paragraph a.editor-link, .editor-paragraph a[data-external-link]");
    const toRgba = (cssColor) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    return {
      headings: [...root.querySelectorAll("h1[id], h2[id], h3[id]")].map((h) => h.id),
      toc: [...document.querySelectorAll(".article-toc a")].map((a) => decodeURIComponent(a.getAttribute("href") ?? "")),
      highlight: Boolean(root.querySelector(".plate-code-body .shiki span")),
      copy: Boolean(document.querySelector(".article-plate .plate-code-copy")),
      katex: document.querySelectorAll(".article-plate .katex").length,
      katexFont: style(document.querySelector(".article-plate .katex"))?.fontFamily,
      tones,
      labels: [...root.querySelectorAll(".editor-callout")].map((el) => [el.dataset.variant, el.querySelector("strong[data-editor-prevent-deserialization]")?.innerText]),
      inline: [...root.querySelectorAll(".editor-paragraph")].filter((el) => el.querySelector("a, .katex")).map((el) => el.innerText),
      hasLink: Boolean(link),
      linkRgba: link ? toRgba(style(link).color) : null,
      hasInlineMath: Boolean(root.querySelector(".editor-paragraph .katex")),
      imageWidth: img?.closest("figure")?.style.width,
      live: Boolean(document.querySelector("[data-suzuri-live-photo] video")),
      tableHeight: document.querySelector(".article-plate .editor-table table")?.getBoundingClientRect().height ?? 0,
      tableScroll: (() => { const box = document.querySelector(".article-plate .editor-table"); return [box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight]; })(),
      rootColor: style(root).color, rootBg: style(root).backgroundColor,
      primaryRgba: toRgba(style(root).getPropertyValue("--suzuri-primary").trim()),
      quoteBorderRgba: toRgba(style(root).getPropertyValue("--suzuri-quote-border").trim()),
      codeBgRgba: toRgba(style(root).getPropertyValue("--suzuri-code-bg").trim()),
      rootLeft: Math.round(root.getBoundingClientRect().left),
      titleLeft: Math.round(title.getBoundingClientRect().left),
      column: root.clientWidth, h1: style(root.querySelector("h1")).fontSize,
      paragraphSpacing: style(root.querySelector(".editor-paragraph")).letterSpacing,
      codePadding: style(root.querySelector(".plate-code-body pre")).padding,
      bodyFont: style(root.querySelector(".editor-paragraph")).fontFamily,
    };
  })()`);
  assert.ok(page.headings.includes("中文标题") && page.headings.length >= 5, `标题带 id：${page.headings}`);
  assert.ok(page.toc.includes("#中文标题"), `目录收了正文标题：${page.toc}`);
  assert.ok(page.highlight && page.copy, "代码块用 Shiki 高亮且带顶栏复制按钮");
  assert.ok(page.katex >= 2 && page.katexFont.includes("KaTeX"), "行内与块级公式用 KaTeX 字体");
  assert.ok(page.tones.warning && page.tones.tip && page.tones.warning !== page.tones.tip, `提示框按语义区分底色（warning=${page.tones.warning}, tip=${page.tones.tip}）`);
  assert.ok(page.hasLink && page.hasInlineMath, "检查正文中的行内链接与行内公式");
  assert.ok(page.inline.every((text) => !text.includes("\uFEFF")), "链接/公式所在段落的 innerText 不含 U+FEFF");
  for (const [tone, label] of page.labels) assert.equal(label, (tone || "note").toUpperCase());
  assert.equal(page.imageWidth, "78%", "图片保留调过的宽度");
  assert.ok(page.live, "实况图有短片");
  assert.ok(page.tableHeight > 100, `表格要撑开、看得见（现在 ${page.tableHeight}px 高）`);
  assert.deepEqual(page.tableScroll, [0, 0], "宽屏下表格放得下，不出滚动条");
  assert.ok(Math.abs(page.rootLeft - page.titleLeft) <= 2, `正文左缘与文章标题对齐（rootLeft=${page.rootLeft}, titleLeft=${page.titleLeft}）`);
  assert.deepEqual([page.h1, page.paragraphSpacing, page.codePadding],
    ["36px", "normal", "14px 16px"], "1920px 桌面视口匹配 Suzuri Phase A 排版与紧凑代码框");
  assert.ok(page.column >= 760, `正文铺满 --article-max-width（当前 ${page.column}px）`);
  assert.ok(page.bodyFont.startsWith("ui-sans-serif"), "文章正文使用 Suzuri 无衬线字体");
  const isNeutral = ([r, g, b], maxSpread = 12) => Math.max(r, g, b) - Math.min(r, g, b) <= maxSpread;
  const isRestrainedBlue = ([r, g, b]) => b > r + 40 && b > g + 10;
  assert.equal(page.rootBg, "rgba(0, 0, 0, 0)", "正文背景透明融入星空");
  assert.ok(isNeutral(page.primaryRgba, 6) && page.primaryRgba[0] >= 210, `深色模式保留 Suzuri 原生中性浅灰 --suzuri-primary（rgba=${page.primaryRgba}）`);
  assert.ok(isRestrainedBlue(page.linkRgba), `深色模式链接保持 Suzuri 原生克制蓝色，非紫色（rgba=${page.linkRgba}）`);
  assert.ok(isNeutral(page.quoteBorderRgba) && isNeutral(page.codeBgRgba), `深色模式引用/代码块保持中性灰（quote=${page.quoteBorderRgba}, code=${page.codeBgRgba}）`);
  await shot(browser, "post-1920-dark");

  // 目录跳转
  await browser.evaluate(`document.querySelector('.article-toc a[href="#${encodeURIComponent("中文标题")}"], .article-toc a[href="#中文标题"]').click()`);
  assert.ok(await waitFor(browser, `Math.abs(document.getElementById("中文标题").getBoundingClientRect().top) < 200`, 5000), "点目录滚到这个标题");

  // 图片放大
  await browser.evaluate(`document.querySelector(".plate-zoom").scrollIntoView({ block: "center" })`);
  await sleep(600);
  await browser.evaluate(`document.querySelector(".plate-zoom").click()`);
  assert.ok(await waitFor(browser, `Boolean(document.querySelector('[role="dialog"] img')?.checkVisibility())`, 5000), "点图片弹出灯箱");
  await shot(browser, "post-lightbox");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.ok(await waitFor(browser, `!document.querySelector('[role="dialog"] img')`, 5000), "Esc 关闭灯箱");

  // 实况图：按住画面 250ms 播放、松开停止；点 LIVE 播放整段
  await browser.evaluate(`document.querySelector("[data-suzuri-live-photo]").scrollIntoView({ block: "center" })`);
  await sleep(600);
  const frame = await browser.evaluate(center("[data-suzuri-live-photo] > img"));
  await mouse(browser, "mouseMoved", frame);
  await mouse(browser, "mousePressed", frame);
  assert.ok(await waitFor(browser, `document.querySelector(".plate-live-clip").hasAttribute("data-playing")`, 4000), "按住实况图会播放");
  await shot(browser, "post-live-playing");
  await mouse(browser, "mouseReleased", frame);
  assert.ok(await waitFor(browser, `!document.querySelector(".plate-live-clip").hasAttribute("data-playing")`, 3000), "松开停止");
  const badge = await browser.evaluate(center(".plate-live-trigger"));
  await mouse(browser, "mouseMoved", badge);
  await mouse(browser, "mousePressed", badge);
  await mouse(browser, "mouseReleased", badge);
  assert.ok(await waitFor(browser, `document.querySelector(".plate-live-clip").hasAttribute("data-playing")`, 4000), "点 LIVE 播放");

  // 浅色主题：使用 Suzuri 原生浅色中性色板
  await browser.evaluate(`document.documentElement.dataset.theme = "light"`);
  await sleep(500);
  const light = await browser.evaluate(`(() => {
    const root = document.querySelector(".article-plate .suzuri-root");
    const link = root.querySelector(".editor-paragraph a.editor-link, .editor-paragraph a[data-external-link]");
    const s = getComputedStyle(root);
    const toRgba = (cssColor) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    return {
      root: s.color,
      body: getComputedStyle(document.body).color,
      border: s.getPropertyValue("--suzuri-border").trim(),
      primaryRgba: toRgba(s.getPropertyValue("--suzuri-primary").trim()),
      linkRgba: link ? toRgba(getComputedStyle(link).color) : null,
      codeBgRgba: toRgba(s.getPropertyValue("--suzuri-code-bg").trim()),
    };
  })()`);
  assert.notEqual(light.root, page.rootColor, "Suzuri 正文跟随浅色主题");
  assert.ok(light.border.length > 0, "Suzuri 边框变量存在");
  assert.ok(isNeutral(light.primaryRgba, 6) && light.primaryRgba[0] <= 50, `浅色模式保留 Suzuri 原生中性深灰 --suzuri-primary（rgba=${light.primaryRgba}）`);
  assert.ok(isRestrainedBlue(light.linkRgba), `浅色模式链接保持 Suzuri 原生克制蓝色，非紫色（rgba=${light.linkRgba}）`);
  assert.ok(isNeutral(light.codeBgRgba), `浅色模式代码块保持中性灰（rgba=${light.codeBgRgba}）`);
  await browser.evaluate(`window.scrollTo(0, 0)`);
  await sleep(400);
  await shot(browser, "post-1920-light");
  await browser.evaluate(`document.documentElement.dataset.theme = "dark"`);

  // 手机宽度不横向溢出
  // Resize between documents so Chromium does not abort an in-flight page transition.
  await browser.goto("about:blank", 0);
  await browser.setViewport(390, 844, 2);
  await browser.goto(postUrl(slugs[0]), 3000);
  assert.ok(await waitFor(browser, `document.querySelector(".article-plate .suzuri-root")?.checkVisibility() === true`, 30000));
  const overflow = await browser.evaluate(`document.scrollingElement.scrollWidth - innerWidth`);
  assert.ok(overflow <= 1, `手机上不横向溢出（多出 ${overflow}px）`);
  await shot(browser, "post-390");

  // 手记：衬线体，加粗用无衬线
  await browser.goto("about:blank", 0);
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/notes/${nid}`, 4000);
  assert.ok(await waitFor(browser, `document.querySelector(".note-detail .article-plate .suzuri-root")?.checkVisibility() === true`, 60000), "Plate 手记渲染出 Suzuri 正文");
  const note = await browser.evaluate(`(() => {
    const p = document.querySelector(".note-detail .article-plate .editor-paragraph");
    const strong = [...document.querySelectorAll(".note-detail .article-plate strong")].pop();
    return { body: getComputedStyle(p).fontFamily, serif: getComputedStyle(document.querySelector(".note-detail .post-detail-title")).fontFamily, bold: getComputedStyle(strong).fontFamily };
  })()`);
  assert.equal(note.body, note.serif, `手记正文用和标题一样的衬线体：${note.body}`);
  assert.notEqual(note.bold, note.serif, "手记加粗换成无衬线");
  await shot(browser, "note-1920");

  // 坏信封退回 Markdown
  await browser.goto(postUrl(slugs[1]), 4000);
  assert.ok(await waitFor(browser, `document.getElementById("兜底标题")?.checkVisibility() === true`, 60000), "坏信封退回 Markdown 正文");
  assert.equal(await browser.evaluate(`Boolean(document.querySelector(".article-plate"))`), false);

  // 回归：Markdown 和 Lexical 文章照旧
  await browser.goto(postUrl(slugs[2]), 4000);
  assert.ok(await waitFor(browser, `document.getElementById("markdown-标题")?.checkVisibility() === true`, 60000), "Markdown 文章照旧");
  await browser.goto(postUrl(slugs[3]), 4000);
  assert.ok(await waitFor(browser, `Boolean(document.querySelector(".article-rich .rich-content h2")?.checkVisibility())`, 60000), "Lexical 文章照旧走 Haklex");

  await browser.goto(base + "/debug/plate-migration?sample=1");
  assert.ok(await waitFor(browser, `document.querySelector('[data-side="lexical"] .rich-content')
    && document.querySelector('[data-side="plate"] .editor-callout strong[data-editor-prevent-deserialization]')?.innerText === "NOTE"`),
    "示例应从同一份 Lexical 原稿渲染出新旧两栏");
  const preview = await browser.evaluate(`(() => {
    const root = document.querySelector('[data-side="plate"] .suzuri-root');
    return { labels: [...root.querySelectorAll(".editor-callout strong[data-editor-prevent-deserialization]")].map((el) => el.innerText),
      complete: ["a", ".katex", ".editor-image img", "table", ".plate-code-copy", "[data-suzuri-live-photo] video"].every((s) => root.querySelector(s)),
      text: root.innerText };
  })()`);
  assert.deepEqual(preview.labels, ["NOTE", "TIP", "WARNING"]);
  assert.ok(preview.complete && !preview.text.includes("\uFEFF"));

  const errors = browser.errors.filter((e) => !/fn\/ps\/update|security vulnerability|Download the React DevTools/.test(e));
  assert.deepEqual(errors, [], "控制台没有报错和水合警告");
  console.log("PASS Plate article/note render natively (TOC, native code highlighting, KaTeX, lightbox, native callouts, live photo, themes, serif notes, mobile), broken envelopes fall back to Markdown, Markdown and Lexical unchanged");
} finally {
  await browser?.close();
  if (process.env.PLATE_E2E_KEEP !== "1") {
    const db = mongo.db(target.db);
    if (inserted.posts.length) await db.collection("posts").deleteMany({ _id: { $in: inserted.posts } });
    if (inserted.notes.length) await db.collection("notes").deleteMany({ _id: { $in: inserted.notes } });
  }
  await mongo.close();
}
