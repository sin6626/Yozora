// 浏览器回归测试：Plate（@suzuri/editor）正文（Phase 1b ReaderPane parity）。
// 直接往隔离库 Mongo 插几篇临时内容（不经 Core 接口，不发订阅邮件、不触发 AI），跑完删掉：
// 一篇全节点 Plate 文章、一篇 Plate 手记、一篇坏信封的 Plate 文章，以及 Markdown、Lexical 文章各一篇做回归。
// 只在隔离环境跑（scripts/lib/e2e-guard.mjs）：node scripts/dev.mjs --test 后运行 pnpm e2e:plate。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { isolatedTarget } from "../lib/e2e-guard.mjs";

const target = isolatedTarget();

const { MongoClient } = createRequire(new URL("../../apps/core/package.json", import.meta.url))("mongodb");
const { createEnvelope, SUZURI_SAMPLE_DOCUMENT, toMarkdown } = await import(
  new URL("../../apps/web/node_modules/@suzuri/editor/dist/schema/index.js", import.meta.url),
);
const base = target.webUrl.replace(/\/$/, "");
const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const shots = new URL("../../.local/previews/plate-content/", import.meta.url);
mkdirSync(shots, { recursive: true });

const cover = "/sample-media/live-cover.jpg";
const clip = "/sample-media/live-clip.mp4";
const sampleChildren = SUZURI_SAMPLE_DOCUMENT.children.map((node) => {
  if (node.type === "livePhoto") return { ...node, url: cover, videoUrl: clip };
  if (node.type === "image") return { ...node, url: cover };
  if (node.type === "video" || node.type === "audio") return { ...node, url: clip };
  if (node.type === "gallery" && Array.isArray(node.items)) {
    return { ...node, items: node.items.map((item) => ({ ...item, url: cover })) };
  }
  return node;
});

const document = {
  children: [
    ...sampleChildren,
    { type: "heading", level: 2, children: [{ text: "中文标题" }] },
    {
      type: "paragraph",
      children: [
        { text: "中文段落，" },
        { text: "加粗", bold: true },
        { text: "，" },
        { type: "link", url: "#折叠里的标题", children: [{ text: "跳到折叠标题" }] },
        { text: "。" },
      ],
    },
    {
      type: "details",
      children: [
        { type: "summary", children: [{ text: "折叠章节" }] },
        { type: "heading", level: 3, children: [{ text: "折叠里的标题" }] },
        { type: "paragraph", children: [{ text: "折叠展开后可见的内容。" }] },
      ],
    },
    {
      type: "gallery",
      layout: "carousel",
      columns: 3,
      items: [
        { url: cover, alt: "轮播图一", caption: "第一张" },
        { url: cover, alt: "轮播图二", caption: "第二张" },
        { url: cover, alt: "轮播图三", caption: "第三张" },
      ],
      children: [{ text: "" }],
    },
    { type: "callout", variant: "warning", icon: "⚠️", children: [{ type: "paragraph", children: [{ text: "注意事项" }] }] },
    { type: "callout", variant: "tip", icon: "💡", children: [{ type: "paragraph", children: [{ text: "小技巧" }] }] },
  ],
};
const envelope = createEnvelope(document);
const content = JSON.stringify(envelope);
const text = toMarkdown(envelope).markdown;
const broken = JSON.stringify({ ...envelope, document: { children: [{ type: "banner", children: [{ text: "x" }] }] } });
const lexical = JSON.stringify({
  root: {
    type: "root",
    version: 1,
    format: "",
    indent: 0,
    direction: null,
    children: [
      {
        type: "heading",
        tag: "h2",
        version: 1,
        format: "",
        indent: 0,
        direction: null,
        children: [{ type: "text", version: 1, text: "Lexical 标题", format: 0, detail: 0, mode: "normal", style: "" }],
      },
    ],
  },
});

const waitFor = async (browser, expression, ms = 20000) => {
  for (let t = 0; t < ms; t += 200) {
    if (await browser.evaluate(expression)) return true;
    await sleep(200);
  }
  return false;
};
const shot = async (browser, name) => {
  const { result } = await browser.send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
  writeFileSync(new URL(`${name}.jpg`, shots), Buffer.from(result.data, "base64"));
};
const center = (selector) =>
  `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
const mouse = (browser, type, { x, y }) =>
  browser.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount: 1,
    pointerType: "mouse",
  });
const isNeutral = (rgba, tolerance = 8) =>
  Array.isArray(rgba) &&
  rgba.length >= 3 &&
  Math.max(rgba[0], rgba[1], rgba[2]) - Math.min(rgba[0], rgba[1], rgba[2]) <= tolerance;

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
    slug,
    title,
    categoryId: category._id,
    isPublished: true,
    copyright: false,
    allowComment: true,
    commentsIndex: 0,
    tags: [],
    images: [],
    meta: null,
    count: { read: 0, like: 0 },
    related: [],
    created: now,
    modified: null,
    summary: null,
    ...extra,
  });
  const postDocs = [
    post(slugs[0], "e2e Plate 全节点（测试会自动删除）", { contentFormat: "plate", content, text }),
    post(slugs[1], "e2e Plate 坏信封（测试会自动删除）", { contentFormat: "plate", content: broken, text: "## 兜底标题\n\n兜底正文。" }),
    post(slugs[2], "e2e Markdown（测试会自动删除）", { contentFormat: "markdown", text: "## Markdown 标题\n\n正文。" }),
    post(slugs[3], "e2e Lexical（测试会自动删除）", { contentFormat: "lexical", content: lexical, text: "## Lexical 标题" }),
  ];
  for (const doc of postDocs) inserted.posts.push((await posts.insertOne(doc)).insertedId);
  inserted.notes.push(
    (
      await notes.insertOne({
        nid,
        title: "e2e Plate 手记（测试会自动删除）",
        isPublished: true,
        allowComment: true,
        commentsIndex: 0,
        contentFormat: "plate",
        content,
        text,
        images: [],
        meta: null,
        mood: "平静",
        weather: "晴",
        topicId: null,
        count: { read: 0, like: 0 },
        created: now,
        modified: null,
        publicAt: null,
        bookmark: false,
      })
    ).insertedId,
  );
  const postUrl = (slug) => `${base}/posts/${category.slug}/${slug}`;

  // 正文不能先闪一下 Markdown 兜底再换成 Plate：服务端直接给出的 HTML 里只有 .article-plate，没有 .article-body
  const firstHtml = await (await fetch(postUrl(slugs[0]))).text();
  assert.ok(firstHtml.includes('class="article-plate"'), "服务端 HTML 里有 Plate 正文");
  assert.equal(firstHtml.includes('class="article-body"'), false, "服务端 HTML 里不能先出 Markdown 兜底");
  assert.equal(firstHtml.includes("Verify dark-mode contrast before publishing"), false, "服务端 HTML 不得泄露 authorNote");

  browser = await openBrowser({ port: 9493 });
  await browser.setViewport(1920, 991);
  await browser.goto(postUrl(slugs[0]), 4000);
  assert.ok(await waitFor(browser, `document.querySelector(".article-plate .suzuri-root")?.checkVisibility() === true`, 60000), "Plate 文章渲染出 Suzuri 正文");
  assert.ok(await waitFor(browser, `Boolean(document.querySelector('[data-plate-mermaid="rendered"] svg'))`, 25000), "Mermaid 图表懒加载并渲染出 SVG");

  const page = await browser.evaluate(`(() => {
    const root = document.querySelector(".article-plate .suzuri-root");
    const style = (el) => el && getComputedStyle(el);
    const parseColor = (raw) => {
      const probe = document.createElement("span");
      probe.style.color = raw;
      root.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = resolved;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const img = document.querySelector(".plate-image-btn img");
    return {
      hasArticleBody: Boolean(document.querySelector(".article-plate.article-body, .article-body")),
      headings: [...root.querySelectorAll("h1[id], h2[id], h3[id]")].map((h) => h.id),
      toc: [...document.querySelectorAll(".article-toc a")].map((a) => decodeURIComponent(a.getAttribute("href") ?? "")),
      shiki: Boolean(document.querySelector(".article-plate .plate-code-frame .shiki")),
      copy: Boolean(document.querySelector(".article-plate .plate-code-frame .plate-code-copy")),
      mermaidSvg: Boolean(document.querySelector('[data-plate-mermaid="rendered"] svg')),
      mermaidOrphans: document.querySelectorAll('body > [id^="plate-mermaid-"], body > [id^="dplate-mermaid-"], [data-plate-mermaid-sandbox]').length,
      katex: document.querySelectorAll(".article-plate .katex").length,
      katexFont: style(document.querySelector(".article-plate .katex"))?.fontFamily ?? "",
      callouts: root.querySelectorAll(".editor-callout").length,
      inline: [...root.querySelectorAll(".editor-paragraph")].filter((el) => el.querySelector("a, .katex")).map((el) => el.innerText),
      hasLink: Boolean(root.querySelector(".editor-paragraph a")),
      hasInlineMath: Boolean(root.querySelector(".editor-paragraph .katex")),
      imageWidth: img?.closest("figure")?.querySelector(":scope > div")?.style.width,
      galleryCount: root.querySelectorAll(".plate-gallery .plate-zoom").length,
      carouselNext: Boolean(root.querySelector(".plate-gallery-next")),
      live: Boolean(document.querySelector(".plate-live video")),
      spoilerCount: root.querySelectorAll('[data-spoiler="true"]').length,
      authorNoteLeaked: root.innerText.includes("Verify dark-mode contrast before publishing"),
      tableHeight: document.querySelector(".article-plate .editor-table table")?.getBoundingClientRect().height ?? 0,
      rootColor: style(root).color,
      rootBg: style(root).backgroundColor,
      codeBgRgba: parseColor("var(--suzuri-code-bg)"),
      primaryRgba: parseColor("var(--suzuri-primary)"),
    };
  })()`);
  assert.equal(page.hasArticleBody, false, "Plate 正文不挂载 .article-body");
  assert.ok(page.headings.includes("中文标题") && page.headings.length >= 5, `标题带 id：${page.headings}`);
  assert.ok(page.toc.includes("#中文标题"), `目录收了正文标题：${page.toc}`);
  assert.ok(page.shiki && page.copy, "代码块是预计算 Shiki 高亮加复制按钮");
  assert.ok(page.mermaidSvg && page.mermaidOrphans === 0, "Mermaid 渲染出 SVG 且无孤儿 DOM");
  assert.ok(page.katex >= 2 && page.katexFont.includes("KaTeX"), "行内与块级公式用 KaTeX 字体");
  assert.ok(page.callouts >= 2, "原生提示框已渲染");
  assert.ok(page.hasLink && page.hasInlineMath, "行内链接与行内公式已渲染");
  assert.ok(page.inline.every((t) => !t.includes("\uFEFF")), "链接/公式段落不含 U+FEFF");
  assert.equal(page.imageWidth, "78%", "图片保留调过的宽度");
  assert.ok(page.galleryCount >= 3 && page.carouselNext, "画廊及轮播翻页按钮已渲染");
  assert.ok(page.live, "实况图有短片");
  assert.ok(page.spoilerCount >= 1, "剧透节点已渲染");
  assert.equal(page.authorNoteLeaked, false, "页面不泄露 authorNote");
  assert.ok(page.tableHeight > 80, `表格高度正常（${page.tableHeight}px）`);
  assert.equal(page.rootBg, "rgba(0, 0, 0, 0)", "正文保持透明底");
  assert.ok(isNeutral(page.codeBgRgba), `深色代码块保持中性灰（rgba=${page.codeBgRgba}）`);
  await shot(browser, "post-1920-dark");

  // Spoiler 点击展开与再点收起
  await browser.evaluate(`document.querySelector('[data-spoiler="true"]').scrollIntoView({ block: "center" })`);
  await sleep(300);
  await browser.evaluate(`document.querySelector('[data-spoiler="true"]').click()`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-spoiler="true"]').getAttribute("data-revealed")`), "true", "点击剧透展开");
  await browser.evaluate(`document.querySelector('[data-spoiler="true"]').click()`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-spoiler="true"]').getAttribute("data-revealed")`), null, "再点剧透收起");

  // #anchor 跳转自动展开闭合的 <details> 且用 replaceState 更新 hash
  await browser.evaluate(`document.querySelector('a[href="#折叠里的标题"], a[href="#${encodeURIComponent("折叠里的标题")}"]').click()`);
  assert.ok(await waitFor(browser, `document.getElementById("折叠里的标题")?.closest("details")?.open === true`, 5000), "锚点跳转自动展开闭合的 <details>");

  // 脚注双向跳转
  const hasFootnoteRef = await browser.evaluate(`Boolean(document.querySelector('a[href^="#suzuri--fn-"]'))`);
  if (hasFootnoteRef) {
    await browser.evaluate(`document.querySelector('a[href^="#suzuri--fn-"]').click()`);
    assert.ok(await waitFor(browser, `decodeURIComponent(location.hash).startsWith("#suzuri--fn-")`, 3000), "脚注锚点更新 hash");
  }

  // 目录跳转
  await browser.evaluate(`document.querySelector('.article-toc a[href="#${encodeURIComponent("中文标题")}"], .article-toc a[href="#中文标题"]').click()`);
  assert.ok(await waitFor(browser, `Math.abs(document.getElementById("中文标题").getBoundingClientRect().top) < 220`, 5000), "点目录滚到这个标题");

  // 单图与画廊灯箱放大
  await browser.evaluate(`document.querySelector(".plate-zoom").scrollIntoView({ block: "center" })`);
  await sleep(400);
  await browser.evaluate(`document.querySelector(".plate-zoom").click()`);
  assert.ok(await waitFor(browser, `Boolean(document.querySelector('[role="dialog"] img')?.checkVisibility())`, 5000), "点图片弹出灯箱");
  await shot(browser, "post-lightbox");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.ok(await waitFor(browser, `!document.querySelector('[role="dialog"] img')`, 5000), "Esc 关闭灯箱");

  // 实况图：按住播放、点 LIVE 播放、静音切换
  await browser.evaluate(`document.querySelector(".plate-live").scrollIntoView({ block: "center" })`);
  await sleep(500);
  const frame = await browser.evaluate(center(".plate-live > img"));
  await mouse(browser, "mouseMoved", frame);
  await mouse(browser, "mousePressed", frame);
  assert.ok(await waitFor(browser, `document.querySelector(".plate-live").getAttribute("data-playing") === "true"`, 4000), "按住实况图会播放");
  await shot(browser, "post-live-playing");
  await mouse(browser, "mouseReleased", frame);
  assert.ok(await waitFor(browser, `!document.querySelector(".plate-live").hasAttribute("data-playing")`, 3000), "松开停止");
  const badge = await browser.evaluate(center(".plate-live .plate-live-badge"));
  await mouse(browser, "mouseMoved", badge);
  await mouse(browser, "mousePressed", badge);
  await mouse(browser, "mouseReleased", badge);
  assert.ok(await waitFor(browser, `document.querySelector(".plate-live").getAttribute("data-playing") === "true"`, 4000), "点 LIVE 播放");
  const muteBefore = await browser.evaluate(`document.querySelector(".plate-live-mute").getAttribute("data-muted")`);
  await browser.evaluate(`document.querySelector(".plate-live-mute").click()`);
  const muteAfter = await browser.evaluate(`document.querySelector(".plate-live-mute").getAttribute("data-muted")`);
  assert.notEqual(muteBefore, muteAfter, "静音切换生效");

  // 浅色主题：保持 Suzuri 原生中性灰配色
  await browser.evaluate(`document.documentElement.dataset.theme = "light"`);
  await sleep(500);
  const light = await browser.evaluate(`(() => {
    const root = document.querySelector(".article-plate .suzuri-root");
    const parseColor = (raw) => {
      const probe = document.createElement("span");
      probe.style.color = raw;
      root.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = resolved;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    return {
      root: getComputedStyle(root).color,
      border: getComputedStyle(root).getPropertyValue("--suzuri-border").trim(),
      codeBgRgba: parseColor("var(--suzuri-code-bg)"),
      primaryRgba: parseColor("var(--suzuri-primary)"),
    };
  })()`);
  assert.notEqual(light.root, page.rootColor, "Suzuri 正文跟随浅色主题");
  assert.ok(light.border.length > 0, "Suzuri 边框变量存在");
  assert.ok(isNeutral(light.codeBgRgba), `浅色代码块保持中性灰（rgba=${light.codeBgRgba}）`);
  assert.ok(isNeutral(light.primaryRgba), `浅色 --suzuri-primary 保持中性灰（rgba=${light.primaryRgba}）`);
  await browser.evaluate(`window.scrollTo(0, 0)`);
  await sleep(400);
  await shot(browser, "post-1920-light");
  await browser.evaluate(`document.documentElement.dataset.theme = "dark"`);

  // 手机宽度不横向溢出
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
  // 正文的字体串前后台共用（shared/suzuri-theme.css），和标题的写法不同，但都落在前台加载的思源宋体上
  for (const family of [note.body, note.serif]) assert.ok(family.includes('"Noto Serif SC"'), `手记正文和标题都用思源宋体：${family}`);
  assert.ok(!note.bold.includes("Serif"), `手记加粗换成无衬线：${note.bold}`);
  await shot(browser, "note-1920");

  // 坏信封：Core 访客层安全关闭（剥离非法 Plate 信封与未验证 legacy text），前端无报错退回 .article-body 且不出 .article-plate
  await browser.goto(postUrl(slugs[1]), 4000);
  assert.ok(await waitFor(browser, `Boolean(document.querySelector(".article-body")) && !document.querySelector(".article-plate")`, 60000), "坏信封安全退回 .article-body 且不出 .article-plate");
  assert.equal(await browser.evaluate(`Boolean(document.querySelector(".article-plate"))`), false);

  // 回归：Markdown 和 Lexical 文章照旧
  await browser.goto(postUrl(slugs[2]), 4000);
  assert.ok(await waitFor(browser, `document.getElementById("markdown-标题")?.checkVisibility() === true`, 60000), "Markdown 文章照旧");
  await browser.goto(postUrl(slugs[3]), 4000);
  assert.ok(await waitFor(browser, `Boolean(document.querySelector(".article-rich .rich-content h2")?.checkVisibility())`, 60000), "Lexical 文章照旧走 Haklex");

  // 迁移预演对比页正常渲染
  await browser.goto(base + "/debug/plate-migration?sample=1");
  assert.ok(
    await waitFor(
      browser,
      `Boolean(document.querySelector('[data-side="lexical"] .rich-content') && document.querySelector('[data-side="plate"] .suzuri-root'))`,
      60000,
    ),
    "示例应从同一份 Lexical 原稿渲染出新旧两栏",
  );
  const preview = await browser.evaluate(`(() => {
    const root = document.querySelector('[data-side="plate"] .suzuri-root');
    return {
      complete: ["a", ".katex", ".plate-zoom img", "table", ".plate-code-copy", "[data-suzuri-live-photo] video"].every((s) => root.querySelector(s)),
      text: root.innerText,
    };
  })()`);
  assert.ok(preview.complete && !preview.text.includes("\uFEFF"));

  const errors = browser.errors.filter((e) => !/fn\/ps\/update|security vulnerability|Download the React DevTools/.test(e));
  assert.deepEqual(errors, [], `控制台没有报错和水合警告：${JSON.stringify(errors)}`);
  console.log("PASS Plate article/note render with full ReaderPane parity (neutral theme, TOC, Shiki, Mermaid, Gallery, Lightbox, LivePhoto mute/play, Spoiler, Details anchor, KaTeX, serif notes, mobile), broken envelopes fall back to Markdown, Markdown and Lexical unchanged");
} finally {
  await browser?.close();
  if (process.env.PLATE_E2E_KEEP !== "1") {
    const db = mongo.db(target.db);
    if (inserted.posts.length) await db.collection("posts").deleteMany({ _id: { $in: inserted.posts } });
    if (inserted.notes.length) await db.collection("notes").deleteMany({ _id: { $in: inserted.notes } });
  }
  await mongo.close();
}
