// 浏览器回归测试：真的小本子（/notebook、/notebook/feed.xml、/api/notebook/media 与 ImageLightbox 长竖图滑读）。
// 用法（严格基于可复现夹具，任何必需元素缺失均直接断言失败，绝不静默跳过）：
//   node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e-fixture
//   KUONSHIN_LOCAL_DIR=/tmp/notebook-e2e-fixture pnpm dev
//   node scripts/e2e/notebook.mjs
// 默认 WEB_URL=http://127.0.0.1:2323（可用环境变量覆盖）。
import assert from "node:assert/strict";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { FIXTURE_LONG_TAG, FIXTURE_ORPHAN_DRAFT_RELPATH } from "./notebook-fixture.mjs";

const base = process.env.WEB_URL ?? "http://127.0.0.1:2323";

// 1. 真实 HTTP 404 与安全响应头实测（发流前拦截，绝不是 200 + 404 UI）
for (const path of [
  "/notebook?id=INVALID!",
  "/notebook?id=nonexistent-entry-999",
  "/notebook?page=abc",
  "/notebook?page=0",
  "/notebook?page=99",
]) {
  const res = await fetch(`${base}${path}`, { redirect: "manual" });
  assert.equal(res.status, 404, `${path} 应返回真实 HTTP 404，实际 ${res.status}`);
}

const draftRes = await fetch(`${base}/api/notebook/media/${FIXTURE_ORPHAN_DRAFT_RELPATH}`);
assert.equal(draftRes.status, 404, "真实落盘但未收录的草稿图应返回 404");
assert.equal(draftRes.headers.get("cache-control"), "no-store");

const svgRes = await fetch(`${base}/api/notebook/media/comic/bad.svg`);
assert.equal(svgRes.status, 400, ".svg 应返回 400");
assert.equal(svgRes.headers.get("cache-control"), "no-store");

// 2. /notebook/feed.xml HEAD 与 GET 校验（含绝对地址媒体链接与 ?v=<hash>）
const feedHeadRes = await fetch(`${base}/notebook/feed.xml`, { method: "HEAD" });
assert.equal(feedHeadRes.status, 200, "HEAD /notebook/feed.xml 应返回 200");
assert.ok((feedHeadRes.headers.get("content-type") ?? "").includes("xml"), "HEAD RSS Content-Type 应包含 xml");

const feedRes = await fetch(`${base}/notebook/feed.xml`);
assert.equal(feedRes.status, 200, "GET /notebook/feed.xml 应返回 200");
assert.ok((feedRes.headers.get("content-type") ?? "").includes("xml"), "GET RSS Content-Type 应包含 xml");
const feedXml = await feedRes.text();
assert.ok(feedXml.includes('<rss version="2.0"'), "应为合法 RSS 2.0");
assert.ok(feedXml.includes("/notebook?id=fixture-comic-4"), "RSS 条目链接应为永久直链 /notebook?id=");
assert.match(
  feedXml,
  /https?:\/\/[^"'\s]+\/api\/notebook\/media\/[^"'\s]+\?v=[a-f0-9]{8,16}/,
  "RSS content:encoded 应包含完整绝对地址代理媒体链接与 ?v=<hash>",
);

const browser = await openBrowser({ port: 9391 });
try {
  // 3. 桌面 1920×991 主页面、分组、Markdown、四格、显式/省略宽高长竖条与灯箱滑读
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/notebook`, 3500);

  const pageInfo = await browser.evaluate(`(async () => {
    const imgs = [...document.querySelectorAll(".notebook-image")];
    await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 4000);
    })));
    await new Promise((r) => setTimeout(r, 150));
    const entries = [...document.querySelectorAll(".notebook-entry")];
    const mediaGroups = [...document.querySelectorAll(".notebook-media")];
    const navLink = document.querySelector('.navigation-List a[href="/notebook"]');
    return {
      title: document.querySelector(".page-heading h1")?.textContent?.trim(),
      navCurrent: navLink?.getAttribute("aria-current") === "page",
      days: document.querySelectorAll(".notebook-day").length,
      years: [...document.querySelectorAll(".notebook-year")].map((el) => el.textContent.trim()),
      entryIds: entries.map((el) => el.id.replace(/^entry-/, "")),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      loadedImgs: imgs.map((img) => ({
        entryId: img.closest(".notebook-entry")?.id.replace(/^entry-/, ""),
        src: img.getAttribute("src"),
        ok: img.complete && img.naturalWidth > 0,
        nw: img.naturalWidth,
        nh: img.naturalHeight,
        w: Math.round(img.getBoundingClientRect().width),
        h: Math.round(img.getBoundingClientRect().height),
        tall: img.hasAttribute("data-tall"),
        layout: img.closest(".notebook-media")?.getAttribute("data-layout"),
      })),
      layouts: mediaGroups.map((g) => ({
        entryId: g.closest(".notebook-entry")?.id.replace(/^entry-/, ""),
        layout: g.getAttribute("data-layout"),
        count: g.querySelectorAll(".notebook-zoom").length,
        cols: getComputedStyle(g).gridTemplateColumns.split(" ").length,
        width: Math.round(g.getBoundingClientRect().width),
      })),
      inlineBodyImgs: document.querySelectorAll(".notebook-body img").length,
      bodyScripts: document.querySelectorAll(".notebook-body script").length,
      hasRelativePostsLink: [...document.querySelectorAll(".notebook-body a")].some((a) => a.getAttribute("href") === "/posts"),
      tags: [...document.querySelectorAll(".notebook-tags .notebook-tag-chip")].map((a) => ({
        href: a.getAttribute("href"),
        text: a.querySelector("span[lang]")?.textContent ?? a.textContent.trim(),
      })),
      bodiesWithoutContent: [...document.querySelectorAll(".notebook-body")].filter((el) => !el.textContent.trim()).length,
    };
  })()`);

  assert.equal(pageInfo.title, "真的小本子");
  assert.equal(pageInfo.navCurrent, true, "导航栏“小本子”应标为当前页");
  assert.equal(pageInfo.days, 3, `应按东八区日期分为 3 天：实际 ${pageInfo.days}`);
  assert.ok(pageInfo.years.includes("2026") && pageInfo.years.includes("2025"), `应展示跨年年份：${JSON.stringify(pageInfo.years)}`);
  assert.deepEqual(
    pageInfo.entryIds,
    ["fixture-comic-4", "fixture-strip-explicit", "fixture-strip-nodims", "fixture-pure-image"],
    `条目顺序不符：${JSON.stringify(pageInfo.entryIds)}`,
  );
  assert.equal(pageInfo.overflow, false, "1920px 桌面不应横向溢出");
  assert.equal(pageInfo.inlineBodyImgs, 0, "正文 Markdown 与原始 HTML 不应渲染内联 <img>");
  assert.equal(pageInfo.bodyScripts, 0, "正文原始 HTML 不应执行或渲染 <script>");
  assert.equal(pageInfo.hasRelativePostsLink, true, "正文 ./posts 相对站内链接应保留为 /posts");
  assert.equal(pageInfo.bodiesWithoutContent, 0, "纯图条目不应留下空 .notebook-body");
  assert.equal(pageInfo.loadedImgs.length, 7, `夹具 7 张已发布图片应全部渲染，实际 ${pageInfo.loadedImgs.length}`);
  assert.ok(pageInfo.loadedImgs.every((img) => img.ok), `所有已发布配图应成功加载：${JSON.stringify(pageInfo.loadedImgs)}`);

  // 验证合法代理图片的 GET / HEAD immutable 响应头
  const firstImgSrc = pageInfo.loadedImgs[0].src;
  assert.match(firstImgSrc, /^\/api\/notebook\/media\/.+\?v=[a-f0-9]{8,16}$/);
  for (const method of ["GET", "HEAD"]) {
    const imgRes = await fetch(`${base}${firstImgSrc}`, { method });
    assert.equal(imgRes.status, 200, `${method} ${firstImgSrc} 应为 200`);
    assert.equal(imgRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(imgRes.headers.get("accept-ranges"), "none");
    assert.equal(imgRes.headers.get("x-content-type-options"), "nosniff");
    if (method === "GET") await imgRes.arrayBuffer();
  }

  // 强制断言 2×2 四格与显式/省略宽高长竖条漫（零静默跳过）
  const grid4 = pageInfo.layouts.find((l) => l.entryId === "fixture-comic-4");
  assert.ok(grid4 && grid4.layout === "grid-4" && grid4.cols === 2 && grid4.count === 4, `四格漫画排版不符：${JSON.stringify(grid4)}`);

  const stripExplicit = pageInfo.layouts.find((l) => l.entryId === "fixture-strip-explicit");
  const stripNoDims = pageInfo.layouts.find((l) => l.entryId === "fixture-strip-nodims");
  assert.ok(stripExplicit && stripExplicit.layout === "strip" && stripExplicit.width <= 420, `显式宽高长竖条不符：${JSON.stringify(stripExplicit)}`);
  assert.ok(stripNoDims && stripNoDims.layout === "strip" && stripNoDims.width <= 420, `省略宽高长竖条加载后未自动切为 strip：${JSON.stringify(stripNoDims)}`);

  // 4. ImageLightbox 长竖图纵向滑读 + 点击图面不误关 + Escape 关闭（强制验证省略宽高长竖条也能触发灯箱纵向滑读）
  for (const entryId of ["fixture-strip-explicit", "fixture-strip-nodims"]) {
    await browser.evaluate(`document.querySelector('#entry-${entryId} .notebook-zoom').click()`);
    await sleep(450);
    const lb = await browser.evaluate(`(() => {
      const popup = document.querySelector(".lightbox");
      const img = popup?.querySelector(".lightbox-image");
      if (!popup || !img) return null;
      popup.scrollTop = 200;
      return {
        tall: popup.hasAttribute("data-tall"),
        overflowY: getComputedStyle(popup).overflowY,
        scrollHeight: popup.scrollHeight,
        clientHeight: popup.clientHeight,
        scrolled: popup.scrollTop,
      };
    })()`);
    assert.ok(lb && lb.tall, `${entryId} 长竖图灯箱应带 data-tall：${JSON.stringify(lb)}`);
    assert.equal(lb.overflowY, "auto", `${entryId} 长竖图灯箱应启用 overflow-y: auto`);
    assert.ok(lb.scrollHeight > lb.clientHeight && lb.scrolled > 0, `${entryId} 长竖图灯箱应支持纵向滚动：${JSON.stringify(lb)}`);
    await browser.evaluate(`document.querySelector(".lightbox .lightbox-image").click()`);
    await sleep(250);
    assert.equal(await browser.evaluate(`!!document.querySelector(".lightbox")`), true, `${entryId} 长竖图灯箱点击图面不应误关闭`);
    await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
    await sleep(300);
    assert.equal(await browser.evaluate(`!!document.querySelector(".lightbox")`), false, `${entryId} 按 Esc 应关闭灯箱`);
  }

  // 5. 四格多图灯箱键盘左右切换与页码计数
  await browser.evaluate(`document.querySelector('#entry-fixture-comic-4 .notebook-zoom').click()`);
  await sleep(400);
  assert.equal(await browser.evaluate(`document.querySelector(".lightbox-count")?.textContent?.trim()`), "1 / 4");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight" });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight" });
  await sleep(250);
  assert.equal(await browser.evaluate(`document.querySelector(".lightbox-count")?.textContent?.trim()`), "2 / 4");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  await sleep(250);

  // 6. 普通标签、101 字长标签筛选与 ?id= 单条永久直链
  const normalTagChip = pageInfo.tags.find((t) => t.text === "竖条漫");
  const longTagChip = pageInfo.tags.find((t) => t.text === FIXTURE_LONG_TAG);
  assert.ok(normalTagChip && normalTagChip.href?.includes("?tag="), "应渲染普通标签筛选链接");
  assert.ok(longTagChip && longTagChip.href?.includes("?tag="), "应渲染 101 字长标签筛选链接");

  await browser.goto(`${base}${normalTagChip.href}`, 2500);
  const normalFiltered = await browser.evaluate(`({
    hasActiveFilter: !!document.querySelector(".active-filter"),
    clearHref: document.querySelector(".active-filter a")?.getAttribute("href"),
    count: document.querySelectorAll(".notebook-entry").length,
  })`);
  assert.deepEqual(normalFiltered, { hasActiveFilter: true, clearHref: "/notebook", count: 2 });

  await browser.goto(`${base}${longTagChip.href}`, 2500);
  const longFiltered = await browser.evaluate(`({
    hasActiveFilter: !!document.querySelector(".active-filter"),
    clearHref: document.querySelector(".active-filter a")?.getAttribute("href"),
    count: document.querySelectorAll(".notebook-entry").length,
    id: document.querySelector(".notebook-entry")?.id,
  })`);
  assert.deepEqual(longFiltered, { hasActiveFilter: true, clearHref: "/notebook", count: 1, id: "entry-fixture-comic-4" });

  await browser.goto(`${base}/notebook?id=fixture-comic-4`, 2500);
  const single = await browser.evaluate(`({
    count: document.querySelectorAll(".notebook-entry").length,
    id: document.querySelector(".notebook-entry")?.id,
    clearHref: document.querySelector(".active-filter a")?.getAttribute("href"),
  })`);
  assert.deepEqual(single, { count: 1, id: "entry-fixture-comic-4", clearHref: "/notebook" });

  // 7. 窄桌面 1024×768、移动 375×812 与三套配色暗色零溢出
  for (const [w, h, query] of [
    [1024, 768, "?palette=galaxy"],
    [375, 812, "?palette=ink"],
    [1280, 800, "?palette=night"],
  ]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}/notebook${query}`, 2500);
    assert.equal(await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`), false, `${w}×${h} (${query}) 不应有横向溢出`);
  }

  // 8. 真实浅色主题加载验收（页面加载前写入 localStorage theme="light"，验证真实首屏浅色渲染、无溢出、零报错）
  const lightScriptReply = await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("theme", "light"); } catch {}`,
  });
  const lightScriptId = (lightScriptReply.result ?? lightScriptReply).identifier;
  try {
    for (const [w, h] of [[1280, 800], [375, 812]]) {
      await browser.setViewport(w, h);
      await browser.goto(`${base}/notebook`, 2500);
      const light = await browser.evaluate(`({
        theme: document.documentElement.dataset.theme,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        bg: getComputedStyle(document.body).backgroundColor,
        fg: getComputedStyle(document.body).color,
      })`);
      assert.equal(light.theme, "light", `${w}×${h} 应真实以浅色主题加载`);
      assert.equal(light.overflow, false, `${w}×${h} 浅色主题不应有横向溢出`);
      assert.notEqual(light.bg, light.fg, "浅色主题背景与前景文字应有清晰区分");
    }
  } finally {
    if (lightScriptId) {
      await browser.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: lightScriptId });
    }
  }

  // 9. 英文路由 /en/notebook：UI 壳译文 + 中文正文与标签全部带 lang="zh-CN"
  await browser.setViewport(1280, 800);
  await browser.goto(`${base}/en/notebook`, 3000);
  const enCheck = await browser.evaluate(`({
    heading: document.querySelector(".page-heading h1")?.textContent?.trim(),
    bodiesCount: document.querySelectorAll(".notebook-body").length,
    bodiesMarked: [...document.querySelectorAll(".notebook-body")].every((el) => el.getAttribute("lang") === "zh-CN"),
    tagsCount: document.querySelectorAll(".notebook-entry-tag").length,
    tagsMarked: [...document.querySelectorAll(".notebook-entry-tag")].every((el) => el.getAttribute("lang") === "zh-CN"),
  })`);
  assert.ok(enCheck.heading && !/\p{Script=Han}/u.test(enCheck.heading), `/en/notebook 标题应为英文译文：${enCheck.heading}`);
  assert.ok(enCheck.bodiesCount === 3 && enCheck.bodiesMarked, "/en/notebook 3 条正文应全部标 lang=zh-CN");
  assert.ok(enCheck.tagsCount >= 5 && enCheck.tagsMarked, "/en/notebook 条目标签应全部标 lang=zh-CN");

  assert.deepEqual(browser.errors, [], `页面控制台报错：${browser.errors.join("\n")}`);
  console.log("PASS /notebook E2E（真实 HTTP 404 ×5、草稿图 404/no-store、HEAD/GET RSS 2.0 含绝对地址媒体、2×2 四格与显式/省略宽高长竖条灯箱滑读、101 字标签与 ?id= 直链、浅色/深色与多端零溢出、/en/notebook i18n）");
} finally {
  await browser.close();
}
