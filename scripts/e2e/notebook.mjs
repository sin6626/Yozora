// 浏览器回归测试：真的小本子 v2（方向 C 双栏 × 方向 B 头像微流、14 日星点、视图切换、多图/长图灯箱、双主题 × 4 视口含 1920×991、无 profile 降级与真实 HTTP 404）。
// 严格基于可复现动态相对日期夹具，任何必需元素缺失均直接断言失败，绝不静默跳过：
//   node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e-v2
//   KUONSHIN_LOCAL_DIR=/tmp/notebook-e2e-v2 pnpm dev
//   NOTEBOOK_FIXTURE_DIR=/tmp/notebook-e2e-v2 node scripts/e2e/notebook.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openBrowser, sleep } from "../headless-browser.mjs";
import {
  FIXTURE_LONG_TAG,
  FIXTURE_ORPHAN_DRAFT_RELPATH,
  FIXTURE_PROFILE_HANDLE,
  FIXTURE_PROFILE_NAME,
} from "./notebook-fixture.mjs";

const base = process.env.WEB_URL ?? "http://127.0.0.1:2323";
const fixtureDir = path.resolve(process.env.NOTEBOOK_FIXTURE_DIR ?? process.env.KUONSHIN_LOCAL_DIR ?? "/tmp/notebook-e2e-v2");
const fixtureIndexPath = path.join(fixtureDir, "notebook", "index.json");
assert.ok(existsSync(fixtureIndexPath), `找不到夹具索引 ${fixtureIndexPath}，请先运行 node scripts/e2e/notebook-fixture.mjs ${fixtureDir}`);

const originalIndexRaw = readFileSync(fixtureIndexPath, "utf8");
const fixtureIndex = JSON.parse(originalIndexRaw);
const entryDateById = (id) => {
  const entry = fixtureIndex.entries.find((e) => e.id === id);
  assert.ok(entry, `夹具缺少条目 ${id}`);
  return entry.publishedAt.slice(0, 10);
};
const dayComic = entryDateById("fixture-comic-4");
const dayFiveImgs = entryDateById("fixture-five-imgs");
const prevYear = entryDateById("fixture-pure-image").slice(0, 4);

async function dispatchClick(browser, x, y) {
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function waitForUrl(browser, predicateJs, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await browser.evaluate(`(${predicateJs})()`)) return;
    await sleep(100);
  }
  const actual = await browser.evaluate("location.href");
  throw new Error(`等待路由跳转超时，当前地址：${actual}`);
}

async function waitAndInspectViewport(browser, viewportWidth) {
  return browser.evaluate(`(async () => {
    const imgs = [...document.querySelectorAll(".notebook-shell img")];
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth === 0) {
        img.scrollIntoView({ block: "center" });
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    await Promise.all(imgs.map((img) => img.complete && img.naturalWidth > 0 ? Promise.resolve() : new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 4000);
    })));
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 150));
    const aside = document.querySelector(".notebook-aside")?.getBoundingClientRect();
    const main = document.querySelector(".notebook-main")?.getBoundingClientRect();
    const entries = [...document.querySelectorAll(".notebook-entry")];
    const firstEntry = entries[0];
    const firstRect = firstEntry?.getBoundingClientRect();
    const firstStyle = firstEntry ? getComputedStyle(firstEntry) : null;
    const currentImgs = [...document.querySelectorAll(".notebook-shell img")];
    const scrollWidth = document.documentElement.scrollWidth;
    const clientWidth = document.documentElement.clientWidth;
    return {
      theme: document.documentElement.dataset.theme,
      scrollWidth,
      clientWidth,
      overflow: scrollWidth > ${viewportWidth} || clientWidth > ${viewportWidth},
      twoCol: Boolean(aside && main && aside.right < main.left),
      bg: getComputedStyle(document.body).backgroundColor,
      fg: getComputedStyle(document.body).color,
      entryCount: entries.length,
      firstEntryVisible: Boolean(
        firstRect &&
        firstStyle &&
        firstRect.width > 0 &&
        firstRect.height > 0 &&
        firstRect.right > 0 &&
        firstRect.left < ${viewportWidth} &&
        firstStyle.display !== "none" &&
        firstStyle.visibility !== "hidden" &&
        Number.parseFloat(firstStyle.opacity) > 0
      ),
      imgCount: currentImgs.length,
      loadedImgCount: currentImgs.filter((img) => img.complete && img.naturalWidth > 0).length,
      brokenImgCount: currentImgs.filter((img) => img.complete && img.naturalWidth === 0).length,
      errorPlaceholders: document.querySelectorAll(".notebook-media-error, .notebook-avatar-fallback").length,
    };
  })()`);
}

// 桌面左栏会纵向滚动（overflow 同时裁切左右）：任何按钮、焦点环、悬停背板、星环都必须完整落在侧栏可视区内
async function assertAsideUnclipped(browser, label) {
  const asideBox = `(() => {
    const aside = document.querySelector(".notebook-aside");
    const r = aside.getBoundingClientRect();
    return { left: r.left + aside.clientLeft, right: r.left + aside.clientLeft + aside.clientWidth };
  })()`;
  const overflow = await browser.evaluate(`(() => {
    const aside = document.querySelector(".notebook-aside");
    aside.scrollLeft = 999;
    const result = { scrollWidth: aside.scrollWidth, clientWidth: aside.clientWidth, scrollLeft: aside.scrollLeft };
    aside.scrollLeft = 0;
    return result;
  })()`);
  assert.ok(overflow.scrollWidth <= overflow.clientWidth && overflow.scrollLeft === 0, `${label}：左栏不得横向溢出：${JSON.stringify(overflow)}`);

  const targets = [
    [".notebook-rss-link", 0, null],
    [".notebook-view-switch .notebook-view-btn", 0, ".notebook-view-hover"],
    [".notebook-view-switch .notebook-view-btn", -1, ".notebook-view-hover"],
    [".notebook-tags .notebook-tag-chip", 0, ".notebook-tag-hover"],
    [".notebook-tags .notebook-tag-chip", -1, ".notebook-tag-hover"],
    [".notebook-sky-cell[data-lit]", 0, ".notebook-sky-hover"],
    [".notebook-sky-cell[data-lit]", -1, ".notebook-sky-hover"],
  ];
  const pick = (sel, index) => `[...document.querySelectorAll(${JSON.stringify(sel)})].at(${index})`;
  const inside = (rect, box) => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5;

  // 悬停：背板（或按钮自身）完整在侧栏内
  for (const [sel, index, glideSel] of targets) {
    const point = await browser.evaluate(`(() => {
      const el = ${pick(sel, index)};
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await sleep(300);
    const hovered = await browser.evaluate(`(() => {
      const el = ${glideSel ? `document.querySelector(${JSON.stringify(glideSel)})` : pick(sel, index)};
      const r = el.getBoundingClientRect();
      return { box: ${asideBox}, rect: { left: r.left, right: r.right }, opacity: Number(getComputedStyle(el).opacity) };
    })()`);
    assert.ok(hovered.opacity === 1 && inside(hovered.rect, hovered.box), `${label}：悬停 ${sel}[${index}] 被侧栏裁切：${JSON.stringify(hovered)}`);
  }

  // 首尾两天的星环按 CSS 实际直径摆在第 1 / 第 14 格上，也必须完整（不管那天亮不亮灯）
  const skyEdge = await browser.evaluate(`(() => {
    const cells = [...document.querySelectorAll(".notebook-sky-cell")];
    const ring = parseFloat(getComputedStyle(document.querySelector(".notebook-sky-hover")).width);
    const ringAt = (cell) => { const r = cell.getBoundingClientRect(); const cx = r.left + r.width / 2; return { left: cx - ring / 2, right: cx + ring / 2 }; };
    return { box: ${asideBox}, first: ringAt(cells[0]), last: ringAt(cells.at(-1)), ring };
  })()`);
  assert.ok(inside(skyEdge.first, skyEdge.box) && inside(skyEdge.last, skyEdge.box), `${label}：第 1 / 第 14 天星环被侧栏裁切：${JSON.stringify(skyEdge)}`);

  // 键盘焦点：先按一次 Tab 进入键盘模式，再逐个聚焦，外扩的 outline 也要完整在侧栏内
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  for (const [sel, index] of targets) {
    const focused = await browser.evaluate(`(() => {
      const el = ${pick(sel, index)};
      el.focus();
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const grow = cs.outlineStyle === "none" ? 0 : Math.max(0, parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth));
      return { box: ${asideBox}, visible: el.matches(":focus-visible"), rect: { left: r.left - grow, right: r.right + grow } };
    })()`);
    assert.ok(focused.visible && inside(focused.rect, focused.box), `${label}：${sel}[${index}] 的焦点环被侧栏裁切：${JSON.stringify(focused)}`);
  }
  await browser.evaluate("document.activeElement?.blur()");
}

// 1. 真实 HTTP 404（重复/空/非法参数发流前拦截）与安全响应头
for (const p of [
  "/notebook?id=INVALID!",
  "/notebook?id=nonexistent-entry-999",
  "/notebook?page=abc",
  "/notebook?page=0",
  "/notebook?page=99",
  "/notebook?tag=",
  "/notebook?tag=a&tag=b",
  "/notebook?day=2026-02-30",
  "/notebook?day=bad",
  "/notebook?view=bad",
  "/notebook?view=",
]) {
  const res = await fetch(`${base}${p}`, { redirect: "manual" });
  assert.equal(res.status, 404, `${p} 应返回真实 HTTP 404，实际 ${res.status}`);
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
  // 3. 桌面 1920×991（TASKS 规定主视口）方向 C 双栏骨架 × 方向 B 微流卡片
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/notebook`, 3500);

  const info = await browser.evaluate(`(async () => {
    const imgs = [...document.querySelectorAll(".notebook-shell img")];
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth === 0) {
        img.scrollIntoView({ block: "center" });
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    await Promise.all(imgs.map((img) => img.complete && img.naturalWidth > 0 ? Promise.resolve() : new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 4000);
    })));
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 150));
    const header = document.querySelector(".site-header")?.getBoundingClientRect();
    const asideEl = document.querySelector(".notebook-aside");
    const aside = asideEl?.getBoundingClientRect();
    const main = document.querySelector(".notebook-main")?.getBoundingClientRect();
    const entries = [...document.querySelectorAll(".notebook-entry")];
    const firstEntry = entries[0];
    const firstRect = firstEntry?.getBoundingClientRect();
    const firstStyle = firstEntry ? getComputedStyle(firstEntry) : null;
    const mediaGroups = [...document.querySelectorAll(".notebook-media")];
    const navLink = document.querySelector('.navigation-List a[href="/notebook"]');
    const avatars = [...document.querySelectorAll(".notebook-aside-avatar, .notebook-row-avatar")];
    const postImgs = [...document.querySelectorAll(".notebook-image")];
    const scrollWidth = document.documentElement.scrollWidth;
    const clientWidth = document.documentElement.clientWidth;
    return {
      theme: document.documentElement.dataset.theme,
      h1Count: document.querySelectorAll("h1").length,
      title: document.querySelector(".notebook-title")?.textContent?.trim(),
      navCurrent: navLink?.getAttribute("aria-current") === "page",
      asidePosition: asideEl ? getComputedStyle(asideEl).position : null,
      twoColumn: Boolean(aside && main && aside.right < main.left),
      asideBelowHeader: Boolean(header && aside && aside.top >= header.bottom - 1),
      profileName: document.querySelector(".notebook-profile-name")?.textContent?.trim(),
      profileHandle: document.querySelector(".notebook-profile-handle")?.textContent?.trim(),
      avatarsOk: avatars.length === 7 && avatars.every((img) => img.complete && img.naturalWidth > 0),
      avatarSrc: avatars[0]?.getAttribute("src"),
      errorPlaceholders: document.querySelectorAll(".notebook-media-error, .notebook-avatar-fallback").length,
      stats: [...document.querySelectorAll(".notebook-view-count")].map((el) => el.textContent?.trim()),
      duplicateStats: document.querySelectorAll(".notebook-stats, .notebook-stat").length,
      skyCells: document.querySelectorAll(".notebook-sky-cell").length,
      litDays: [...document.querySelectorAll(".notebook-sky-cell[data-lit]")].map((a) => ({
        href: a.getAttribute("href"),
        comic: a.hasAttribute("data-comic"),
      })),
      entryIds: entries.map((el) => el.id.replace(/^entry-/, "")),
      times: entries.map((el) => el.querySelector(".notebook-time")?.textContent?.trim()),
      scrollWidth,
      clientWidth,
      overflow: scrollWidth > 1920 || clientWidth > 1920,
      firstEntryVisible: Boolean(
        firstRect &&
        firstStyle &&
        firstRect.width > 0 &&
        firstRect.height > 0 &&
        firstRect.right > 0 &&
        firstRect.left < 1920 &&
        firstStyle.display !== "none" &&
        firstStyle.visibility !== "hidden" &&
        Number.parseFloat(firstStyle.opacity) > 0
      ),
      loadedImgs: postImgs.map((img) => ({
        entryId: img.closest(".notebook-entry")?.id.replace(/^entry-/, ""),
        src: img.getAttribute("src"),
        ok: img.complete && img.naturalWidth > 0,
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
      bodiesWithoutContent: [...document.querySelectorAll(".notebook-body")].filter((el) => !el.textContent.trim()).length,
    };
  })()`);

  assert.equal(info.theme, "dark", "默认应以深色主题渲染");
  assert.equal(info.h1Count, 1, "页面必须仅有单一 <h1>");
  assert.equal(info.title, "真的小本子");
  assert.equal(info.navCurrent, true, "导航栏“小本子”应标为当前页");
  assert.equal(info.asidePosition, "sticky", "桌面左栏应为 sticky");
  assert.equal(info.twoColumn, true, "1920×991 桌面应呈现左栏+右列双栏");
  assert.equal(info.asideBelowHeader, true, "左栏吸顶不应遮挡顶栏");
  assert.equal(info.profileName, FIXTURE_PROFILE_NAME);
  assert.equal(info.profileHandle, FIXTURE_PROFILE_HANDLE);
  assert.equal(info.avatarsOk, true, "左栏与 6 张卡片头像应全部成功加载无裂图");
  assert.equal(info.errorPlaceholders, 0, "1920×991 首屏不应存在任何图片或头像失败占位");
  assert.match(info.avatarSrc, /^\/api\/notebook\/media\/profile\/avatar\.webp\?v=[a-f0-9]{8,16}$/);
  assert.equal(info.duplicateStats, 0, "左栏不得再在内容视图上方重复一行「N 记录 N 图文 N 四格」统计");
  assert.deepEqual(info.stats, ["6", "5", "2"], `内容视图计数应为 6/5/2（4 格 + 显式宽高长竖条共 2 条；5 图与省略宽高不计入服务端四格统计），实际 ${JSON.stringify(info.stats)}`);
  assert.equal(info.skyCells, 14, "14 日星图应固定渲染 14 格");
  assert.equal(info.litDays.length, 4, `14 日动态相对窗口应点亮 4 天：${JSON.stringify(info.litDays)}`);
  const fiveDayCell = info.litDays.find((d) => d.href?.includes(`day=${dayFiveImgs}`));
  const comicDayCell = info.litDays.find((d) => d.href?.includes(`day=${dayComic}`));
  assert.ok(fiveDayCell && !fiveDayCell.comic, `仅含 5 张普通配图的 ${dayFiveImgs} 不应标记 data-comic`);
  assert.ok(comicDayCell && comicDayCell.comic, `含四格/显式长竖条的 ${dayComic} 应标记 data-comic`);
  assert.deepEqual(info.entryIds, [
    "fixture-comic-4",
    "fixture-strip-explicit",
    "fixture-strip-nodims",
    "fixture-five-imgs",
    "fixture-text-only",
    "fixture-pure-image",
  ]);
  assert.ok(info.times.at(-1)?.includes(prevYear), `跨年条目应展示年份 ${prevYear}：${info.times.at(-1)}`);
  assert.equal(info.overflow, false, `1920×991 桌面不应横向溢出（scrollWidth=${info.scrollWidth}, clientWidth=${info.clientWidth}）`);
  assert.equal(info.firstEntryVisible, true, "1920×991 首条动态必须真实可见");
  assert.equal(info.inlineBodyImgs, 0);
  assert.equal(info.bodyScripts, 0);
  assert.equal(info.hasRelativePostsLink, true);
  assert.equal(info.bodiesWithoutContent, 0);
  assert.equal(info.loadedImgs.length, 12, `夹具 12 张已发布配图应全部渲染，实际 ${info.loadedImgs.length}`);
  assert.ok(info.loadedImgs.every((img) => img.ok), "所有配图应成功加载");

  // 验证头像与配图 GET/HEAD immutable 响应头
  for (const mediaPath of [info.avatarSrc, info.loadedImgs[0].src]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await fetch(`${base}${mediaPath}`, { method });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(res.headers.get("accept-ranges"), "none");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      if (method === "GET") await res.arrayBuffer();
    }
  }

  // 验证 2×2 四格与显式/省略宽高长竖条漫
  const grid4 = info.layouts.find((l) => l.entryId === "fixture-comic-4");
  assert.ok(grid4 && grid4.layout === "grid-4" && grid4.cols === 2 && grid4.count === 4);
  for (const stripId of ["fixture-strip-explicit", "fixture-strip-nodims"]) {
    const strip = info.layouts.find((l) => l.entryId === stripId);
    assert.ok(strip && strip.layout === "strip" && strip.width <= 420, `${stripId} 长竖条排版异常：${JSON.stringify(strip)}`);
  }

  // 4. 反 UI Slop 计算样式核查 + 焦点悬浮（Hover Gliding）实测 + 左稳右动无刷新切换与前进/后退
  const antiSlop = await browser.evaluate(`(() => {
    const viewSwitch = document.querySelector(".notebook-view-switch");
    const viewStyle = viewSwitch ? getComputedStyle(viewSwitch) : null;
    const skyCells = [...document.querySelectorAll(".notebook-sky-cell")];
    const litStars = [...document.querySelectorAll(".notebook-sky-cell[data-lit]")];
    return {
      constellationBoxes: document.querySelectorAll(".notebook-constellation-box").length,
      viewSwitchBg: viewStyle?.backgroundColor,
      viewSwitchTopBorder: viewStyle?.borderTopWidth,
      skyCellsBoxless: skyCells.every((el) => {
        const s = getComputedStyle(el);
        return s.borderTopWidth === "0px" && s.backgroundColor === "rgba(0, 0, 0, 0)";
      }),
      litStarBgs: [...new Set(litStars.map((el) => getComputedStyle(el, "::after").backgroundImage))],
    };
  })()`);
  assert.equal(antiSlop.constellationBoxes, 0, "14 日星图不得再包外层盒中盒 .notebook-constellation-box");
  assert.equal(antiSlop.viewSwitchBg, "rgba(0, 0, 0, 0)", "内容视图切换栏不得使用灰底大外框");
  assert.equal(antiSlop.viewSwitchTopBorder, "0px", "内容视图切换栏不得画四边大外框");
  assert.equal(antiSlop.skyCellsBoxless, true, "14 日星点格不得画小方格边框或底色");
  assert.equal(antiSlop.litStarBgs.length, 1, `同组件亮灯星点应保持统一星光色相，实际 ${JSON.stringify(antiSlop.litStarBgs)}`);

  // 实测 GPU 焦点悬浮背板随鼠标悬停真实移动（标签索引 / 内容视图 / 14 日星点）
  const hoverTargets = await browser.evaluate(`(() => {
    const center = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: r.top, left: r.left };
    };
    const tags = [...document.querySelectorAll(".notebook-tags .notebook-tag-chip")];
    const views = [...document.querySelectorAll(".notebook-view-switch .notebook-view-btn")];
    const stars = [...document.querySelectorAll(".notebook-sky-cell[data-lit]")];
    const main = document.querySelector(".notebook-main").getBoundingClientRect();
    return {
      tag0: center(tags[0]),
      tag1: center(tags[1]),
      tag3: center(tags[3]),
      view0: center(views[0]),
      view1: center(views[1]),
      view2: center(views[2]),
      star0: { ...center(stars[0]), day: stars[0].getAttribute("href")?.match(/day=(\\d{4}-\\d{2}-\\d{2})/)?.[1] },
      star1: { ...center(stars[1]), day: stars[1].getAttribute("href")?.match(/day=(\\d{4}-\\d{2}-\\d{2})/)?.[1] },
      neutral: { x: Math.round(main.left + 80), y: Math.round(main.top + 40) },
    };
  })()`);

  // 逐帧采样某块背板（从调用起 ms 毫秒内每帧记一次位置、尺寸、透明度），用来抓「飞入」「甩回原点」
  const startSampling = (selector, ms = 420) =>
    browser.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      window.__glideSamples = [];
      const t0 = performance.now();
      (function tick() {
        const r = el.getBoundingClientRect();
        window.__glideSamples.push({ left: r.left, top: r.top, width: r.width, height: r.height, opacity: Number(getComputedStyle(el).opacity) });
        if (performance.now() - t0 < ${ms}) requestAnimationFrame(tick);
      })();
      return true;
    })()`);
  const readSamples = () => browser.evaluate("window.__glideSamples");
  const moveTo = (point) => browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  // 背板与目标项同位同高，且背板竖直中心与项内文字的视觉中心误差 ≤ 2px
  const glideGeometry = (glideSel, itemSel, index) =>
    browser.evaluate(`(() => {
      const glide = document.querySelector(${JSON.stringify(glideSel)});
      const item = document.querySelectorAll(${JSON.stringify(itemSel)})[${index}];
      const g = glide.getBoundingClientRect();
      const b = item.getBoundingClientRect();
      const text = item.querySelector("span")?.getBoundingClientRect() ?? b;
      return {
        shown: glide.hasAttribute("data-shown"),
        opacity: Number(getComputedStyle(glide).opacity),
        dx: Math.abs(g.left - b.left),
        dw: Math.abs(g.width - b.width),
        dh: Math.abs(g.height - b.height),
        dCenter: Math.abs(g.top + g.height / 2 - (b.top + b.height / 2)),
        dText: Math.abs(g.top + g.height / 2 - (text.top + text.height / 2)),
      };
    })()`);
  const assertAligned = (geo, label) => {
    assert.ok(geo.shown && geo.opacity === 1, `${label}：悬停后背板应完全显示：${JSON.stringify(geo)}`);
    assert.ok(geo.dx <= 1 && geo.dw <= 1 && geo.dh <= 1, `${label}：背板必须与按钮同位同尺寸：${JSON.stringify(geo)}`);
    assert.ok(geo.dCenter <= 2 && geo.dText <= 2, `${label}：背板竖直中心必须与按钮及文字视觉中心对齐（≤2px）：${JSON.stringify(geo)}`);
  };

  // 内容视图：首次悬停只原地淡入，绝不从 (0,0) 或旧坐标飞进来
  assert.equal(await browser.evaluate(`document.querySelector(".notebook-view-hover").hasAttribute("data-shown")`), false, "未悬停时视图悬停背板不应显示");
  await startSampling(".notebook-view-hover");
  await moveTo(hoverTargets.view1);
  await sleep(480);
  const firstViewSamples = (await readSamples()).filter((p) => p.opacity > 0.02);
  assert.ok(firstViewSamples.length > 0, "首次悬停后视图背板应出现");
  assert.ok(
    firstViewSamples.every((p) => Math.abs(p.left - hoverTargets.view1.left) <= 1 && Math.abs(p.top - hoverTargets.view1.top) <= 1),
    `首次悬停视图背板必须原地淡入、不得飞入：${JSON.stringify(firstViewSamples.slice(0, 4))} vs ${JSON.stringify(hoverTargets.view1)}`,
  );
  assertAligned(await glideGeometry(".notebook-view-hover", ".notebook-view-switch .notebook-view-btn", 1), "悬停「图文」");

  // 组内从 A 滑向 B：中间帧应出现在两者之间（真的在滑），终点精确对齐
  await startSampling(".notebook-view-hover");
  await moveTo(hoverTargets.view2);
  await sleep(480);
  const slideSamples = await readSamples();
  assert.ok(
    slideSamples.some((p) => p.left > hoverTargets.view1.left + 2 && p.left < hoverTargets.view2.left - 2),
    `组内换项时视图背板应平滑滑动：${JSON.stringify(slideSamples.map((p) => Math.round(p.left)))}`,
  );
  assertAligned(await glideGeometry(".notebook-view-hover", ".notebook-view-switch .notebook-view-btn", 2), "悬停「四格」");

  // 移出整组：原地淡出，不带着位移甩回原点
  await startSampling(".notebook-view-hover");
  await moveTo(hoverTargets.neutral);
  await sleep(480);
  const leaveSamples = (await readSamples()).filter((p) => p.opacity > 0.02);
  assert.ok(
    leaveSamples.every((p) => Math.abs(p.left - hoverTargets.view2.left) <= 1),
    `移出后视图背板应原地淡出：${JSON.stringify(leaveSamples.map((p) => [Math.round(p.left), p.opacity]))}`,
  );
  assert.equal(await browser.evaluate(`Number(getComputedStyle(document.querySelector(".notebook-view-hover")).opacity)`), 0);

  // 「全部」上悬停与选中背板重合，且与按钮文字居中对齐（截图里那种偏下的大框不得再出现）
  await moveTo(hoverTargets.view0);
  await sleep(320);
  assertAligned(await glideGeometry(".notebook-view-hover", ".notebook-view-switch .notebook-view-btn", 0), "悬停「全部」");
  assertAligned(await glideGeometry(".notebook-view-active", ".notebook-view-switch .notebook-view-btn", 0), "「全部」选中背板");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-view-bar").length`), 0, "内容视图不得再混用底线 Tab");
  await moveTo(hoverTargets.neutral);
  await sleep(250);

  // 标签索引：首次悬停原地淡入，换行滑动，对齐行与文字；移出后只剩选中背板
  await startSampling(".notebook-tag-hover");
  await moveTo(hoverTargets.tag1);
  await sleep(480);
  const firstTagSamples = (await readSamples()).filter((p) => p.opacity > 0.02);
  assert.ok(
    firstTagSamples.length > 0 && firstTagSamples.every((p) => Math.abs(p.top - hoverTargets.tag1.top) <= 1 && Math.abs(p.left - hoverTargets.tag1.left) <= 1),
    `首次悬停标签背板必须原地淡入、不得飞入：${JSON.stringify(firstTagSamples.slice(0, 4))} vs ${JSON.stringify(hoverTargets.tag1)}`,
  );
  assertAligned(await glideGeometry(".notebook-tag-hover", ".notebook-tags .notebook-tag-chip", 1), "悬停第 2 个标签");
  await moveTo(hoverTargets.tag3);
  await sleep(320);
  assertAligned(await glideGeometry(".notebook-tag-hover", ".notebook-tags .notebook-tag-chip", 3), "悬停第 4 个标签");
  await moveTo(hoverTargets.neutral);
  await sleep(320);
  const tagRest = await browser.evaluate(`({
    hoverOpacity: Number(getComputedStyle(document.querySelector(".notebook-tag-hover")).opacity),
    activeTop: document.querySelector(".notebook-tag-active").getBoundingClientRect().top,
  })`);
  assert.equal(tagRest.hoverOpacity, 0, "移出标签栏后悬停背板应淡出");
  assert.ok(Math.abs(tagRest.activeTop - hoverTargets.tag0.top) <= 1, `选中背板应停在「全部记录」：${JSON.stringify(tagRest)}`);
  assertAligned(await glideGeometry(".notebook-tag-active", ".notebook-tags .notebook-tag-chip", 0), "「全部记录」选中背板");

  // 14 日星点：光环圆心落在星点上，标题右侧显示日期与条数
  await startSampling(".notebook-sky-hover");
  await moveTo(hoverTargets.star0);
  await sleep(480);
  const firstStarSamples = (await readSamples()).filter((p) => p.opacity > 0.02);
  assert.ok(
    firstStarSamples.length > 0 && firstStarSamples.every((p) => Math.abs(p.left + p.width / 2 - hoverTargets.star0.x) <= 2),
    `首次悬停星点光环必须原地淡入：${JSON.stringify(firstStarSamples.slice(0, 4))} vs ${JSON.stringify(hoverTargets.star0)}`,
  );
  const starGlide0 = await browser.evaluate(`(() => {
    const focus = document.querySelector(".notebook-sky-hover").getBoundingClientRect();
    const meta = document.querySelector(".notebook-section-meta[data-active]")?.textContent?.trim();
    return { cx: focus.left + focus.width / 2, cy: focus.top + focus.height / 2, meta };
  })()`);
  assert.ok(Math.abs(starGlide0.cx - hoverTargets.star0.x) <= 2 && Math.abs(starGlide0.cy - hoverTargets.star0.y) <= 2 && starGlide0.meta?.includes(hoverTargets.star0.day.slice(5)), `星点悬浮光环或日期提示异常：${JSON.stringify(starGlide0)} vs ${JSON.stringify(hoverTargets.star0)}`);
  await moveTo(hoverTargets.star1);
  await sleep(320);
  const starGlide1 = await browser.evaluate(`(() => {
    const focus = document.querySelector(".notebook-sky-hover").getBoundingClientRect();
    const meta = document.querySelector(".notebook-section-meta[data-active]")?.textContent?.trim();
    return { cx: focus.left + focus.width / 2, cy: focus.top + focus.height / 2, meta };
  })()`);
  assert.ok(Math.abs(starGlide1.cx - hoverTargets.star1.x) <= 2 && Math.abs(starGlide1.cy - hoverTargets.star1.y) <= 2 && starGlide1.meta?.includes(hoverTargets.star1.day.slice(5)), `星点悬浮光环未滑到另一亮灯日：${JSON.stringify(starGlide1)} vs ${JSON.stringify(hoverTargets.star1)}`);
  await moveTo(hoverTargets.neutral);
  await sleep(250);

  // 记录左侧栏 DOM 节点实例与整页过渡计数，验证后续所有切换均保持左稳右动、零重载、零整页 ViewTransition
  await browser.evaluate(`(() => {
    window.__asideRef = document.querySelector(".notebook-aside");
    window.__tagsRef = document.querySelector(".notebook-tags");
    window.__pageTransitions = 0;
    const seen = new WeakSet();
    (function watchTransitions() {
      for (const anim of document.getAnimations()) {
        if ((anim.animationName === "page-enter" || anim.animationName === "page-leave") && !seen.has(anim)) {
          seen.add(anim);
          window.__pageTransitions += 1;
        }
      }
      if (!window.__stopWatchTransitions) requestAnimationFrame(watchTransitions);
    })();
  })()`);

  const assertAsideStable = async (stepLabel) => {
    const state = await browser.evaluate(`({
      sameAside: document.querySelector(".notebook-aside") === window.__asideRef,
      sameTags: document.querySelector(".notebook-tags") === window.__tagsRef,
      stats: [...document.querySelectorAll(".notebook-view-count")].map((el) => el.textContent?.trim()),
      pageTransitions: window.__pageTransitions,
    })`);
    assert.equal(state.sameAside, true, `${stepLabel}：左侧栏 .notebook-aside DOM 节点不得重建`);
    assert.equal(state.sameTags, true, `${stepLabel}：左侧标签栏 .notebook-tags DOM 节点不得重建`);
    assert.deepEqual(state.stats, ["6", "5", "2"], `${stepLabel}：左侧栏全量统计数字不得跳变`);
    assert.equal(state.pageTransitions, 0, `${stepLabel}：站内小本子筛选切换不得触发整页 page-enter/page-leave 过渡`);
  };

  // 真实点击动态 14 日星点（dayFiveImgs）无刷新切换 ?day= 并清除返回全部
  await browser.evaluate(`document.querySelector('.notebook-sky-cell[href*="day=${dayFiveImgs}"]').click()`);
  await waitForUrl(browser, `() => location.search.includes("day=${dayFiveImgs}")`);
  await sleep(260);
  await assertAsideStable("点击 14 日星点");
  assert.deepEqual(
    await browser.evaluate(`({
      ids: [...document.querySelectorAll(".notebook-entry")].map((e) => e.id),
      hasFilter: !!document.querySelector(".active-filter"),
    })`),
    { ids: ["entry-fixture-five-imgs"], hasFilter: true },
  );
  await browser.evaluate(`document.querySelector(".active-filter a").click()`);
  await waitForUrl(browser, "() => !location.search.includes('day=')");
  await sleep(260);
  await assertAsideStable("清除日期筛选");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 6);

  // 5. 真实点击切换 全部 / 图文 / 四格（验证左稳右动 + 5 图不入四格）
  const switchAnims = await browser.evaluate(`(async () => {
    document.querySelector('.notebook-view-btn[href*="view=media"]').click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {
      stage: document.querySelector(".notebook-stage").getAnimations().map((a) => a.effect.getTiming().duration),
      aside: document.querySelector(".notebook-aside").getAnimations({ subtree: true }).filter((a) => a.animationName).length,
    };
  })()`);
  await waitForUrl(browser, "() => location.search.includes('view=media')");
  assert.ok(switchAnims.stage.length === 1 && switchAnims.stage[0] <= 200, `右侧应只播一段 ≤200ms 的落定动画：${JSON.stringify(switchAnims)}`);
  assert.equal(switchAnims.aside, 0, "切换筛选时左栏不得播放任何关键帧动画");
  await sleep(260);
  await assertAsideStable("切到图文视图");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 5);
  assert.equal(await browser.evaluate(`!!document.querySelector("#entry-fixture-text-only")`), false);

  await browser.evaluate(`document.querySelector('.notebook-view-btn[href*="view=comic"]').click()`);
  await waitForUrl(browser, "() => location.search.includes('view=comic')");
  await sleep(260);
  await assertAsideStable("切到四格视图");
  assert.deepEqual(
    await browser.evaluate(`[...document.querySelectorAll(".notebook-entry")].map((e) => e.id)`),
    ["entry-fixture-comic-4", "entry-fixture-strip-explicit"],
    "四格视图绝不可包含 5 张普通配图或纯文字条目",
  );

  // 浏览器后退 / 前进与左稳右动同步
  await browser.evaluate("history.back()");
  await waitForUrl(browser, "() => location.search.includes('view=media')");
  await sleep(260);
  await assertAsideStable("history.back() 返回图文视图");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 5);

  await browser.evaluate("history.forward()");
  await waitForUrl(browser, "() => location.search.includes('view=comic')");
  await sleep(260);
  await assertAsideStable("history.forward() 回到四格视图");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 2);

  await browser.evaluate(`document.querySelector('.notebook-view-btn[href="/notebook"]').click()`);
  await waitForUrl(browser, "() => location.search === ''");
  await sleep(260);
  await assertAsideStable("切回全部视图");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 6);

  // 6. 多图灯箱：底行「4 张图」按钮打开 → 按钮+键盘切图 → 真实点击空白遮罩关闭；长竖条漫纵向滑读 + 点图不误关 + 点空白与 Esc 关闭
  await browser.evaluate(`document.querySelector('#entry-fixture-comic-4 [data-lightbox-open="0"]').click()`);
  await sleep(350);
  assert.equal(await browser.evaluate(`document.querySelector(".lightbox-count")?.textContent?.trim()`), "1 / 4");
  await browser.evaluate(`document.querySelector(".lightbox-next").click()`);
  await sleep(200);
  assert.equal(await browser.evaluate(`document.querySelector(".lightbox-count")?.textContent?.trim()`), "2 / 4");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft" });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft" });
  await sleep(200);
  assert.equal(await browser.evaluate(`document.querySelector(".lightbox-count")?.textContent?.trim()`), "1 / 4");
  await dispatchClick(browser, 90, 90);
  await sleep(300);
  assert.equal(await browser.evaluate(`!!document.querySelector(".lightbox")`), false, "点击灯箱空白遮罩应立刻关闭");

  for (const [idx, stripId] of ["fixture-strip-explicit", "fixture-strip-nodims"].entries()) {
    await browser.evaluate(`document.querySelector('#entry-${stripId} .notebook-zoom').click()`);
    await sleep(450);
    const lb = await browser.evaluate(`(() => {
      const popup = document.querySelector(".lightbox");
      const img = popup?.querySelector(".lightbox-image");
      if (!popup || !img) return null;
      popup.scrollTop = 220;
      return {
        tall: popup.hasAttribute("data-tall"),
        overflowY: getComputedStyle(popup).overflowY,
        scrollHeight: popup.scrollHeight,
        clientHeight: popup.clientHeight,
        scrolled: popup.scrollTop,
      };
    })()`);
    assert.ok(lb && lb.tall && lb.overflowY === "auto" && lb.scrollHeight > lb.clientHeight && lb.scrolled > 0, `${stripId} 长竖图灯箱纵向滚动异常：${JSON.stringify(lb)}`);
    await browser.evaluate(`document.querySelector(".lightbox .lightbox-image").click()`);
    await sleep(250);
    assert.equal(await browser.evaluate(`!!document.querySelector(".lightbox")`), true, `${stripId} 长竖图点击图面不应误关闭`);
    if (idx === 0) {
      await dispatchClick(browser, 90, 90);
    } else {
      await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
      await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
    }
    await sleep(300);
    assert.equal(await browser.evaluate(`!!document.querySelector(".lightbox")`), false, `${stripId} 灯箱应正常关闭`);
  }

  // 7. 真实点击标签（含 101 字长标签）、单条直链与复制直链瞬态反馈
  await browser.evaluate(`(() => {
    window.__copiedNotebookUrl = null;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.__copiedNotebookUrl = text; } },
    });
    document.querySelector("#entry-fixture-comic-4 .notebook-copy-btn").click();
  })()`);
  await sleep(250);
  const copyState = await browser.evaluate(`({
    copiedUrl: window.__copiedNotebookUrl,
    status: document.querySelector("#entry-fixture-comic-4 .notebook-copy-btn")?.getAttribute("data-status"),
    text: document.querySelector("#entry-fixture-comic-4 .notebook-copy-text")?.textContent?.trim(),
  })`);
  assert.ok(copyState.copiedUrl?.endsWith("/notebook?id=fixture-comic-4"), `复制直链地址不符：${copyState.copiedUrl}`);
  assert.equal(copyState.status, "copied");
  assert.equal(copyState.text, "已复制");

  await browser.evaluate(`document.querySelector('#entry-fixture-comic-4 .notebook-entry-actions a[href*="id=fixture-comic-4"]').click()`);
  await waitForUrl(browser, "() => location.search === '?id=fixture-comic-4'");
  await sleep(260);
  await assertAsideStable("切入单条直链");
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 1);
  await browser.evaluate(`document.querySelector("#entry-fixture-comic-4 .notebook-single-toggle").click()`);
  await waitForUrl(browser, "() => location.search === ''");
  await sleep(260);
  await assertAsideStable("单条返回全部");

  await browser.evaluate(`(() => {
    const target = [...document.querySelectorAll(".notebook-tags .notebook-tag-chip")].find((a) => a.textContent.includes(${JSON.stringify(FIXTURE_LONG_TAG)}));
    target.click();
  })()`);
  await waitForUrl(browser, "() => location.search.includes('tag=')");
  await sleep(260);
  await assertAsideStable("点击 101 字长标签");
  assert.deepEqual(
    await browser.evaluate(`[...document.querySelectorAll(".notebook-entry")].map((e) => e.id)`),
    ["entry-fixture-comic-4"],
  );

  // 7b. Bug 5 回归：合法标签 "__all__" 与「全部记录」使用命名空间隔离键，指示器精准落到 #__all__ 行
  const allTagCoords = await browser.evaluate(`(() => {
    const chips = [...document.querySelectorAll(".notebook-tags .notebook-tag-chip")];
    const allChip = chips[0];
    const literalAll = chips.find((a) => a.querySelector(".notebook-tag-name")?.textContent?.trim() === "#__all__");
    const r0 = allChip.getBoundingClientRect();
    const r1 = literalAll.getBoundingClientRect();
    return {
      allTop: r0.top,
      targetTop: r1.top,
      x: Math.round(r1.left + r1.width / 2),
      y: Math.round(r1.top + r1.height / 2),
    };
  })()`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: allTagCoords.x, y: allTagCoords.y });
  await sleep(280);
  await dispatchClick(browser, allTagCoords.x, allTagCoords.y);
  await waitForUrl(browser, "() => location.search.includes('tag=__all__')");
  await sleep(280);
  await assertAsideStable("点击 #__all__ 标签");
  const allTagCheck = await browser.evaluate(`(() => {
    const barTop = document.querySelector(".notebook-tag-active")?.getBoundingClientRect().top ?? null;
    const ids = [...document.querySelectorAll(".notebook-entry")].map((e) => e.id);
    return { barTop, ids };
  })()`);
  assert.deepEqual(allTagCheck.ids, ["entry-fixture-text-only"]);
  assert.ok(
    allTagCheck.barTop !== null &&
      Math.abs(allTagCheck.barTop - allTagCoords.targetTop) <= 2 &&
      Math.abs(allTagCheck.barTop - allTagCoords.allTop) > 10,
    `#__all__ 激活指示条应落在 #__all__ 行而非「全部记录」：${JSON.stringify(allTagCheck)} vs ${JSON.stringify(allTagCoords)}`,
  );

  // 7c. Bug 2 回归：键盘 Enter 打开单条与关闭筛选，焦点绝不落回 document.body
  await browser.evaluate(`document.querySelector('.notebook-tags .notebook-tag-chip').click()`);
  await waitForUrl(browser, "() => location.search === ''");
  await sleep(220);
  await browser.evaluate(`document.querySelector("#entry-fixture-comic-4 .notebook-single-toggle").focus()`);
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitForUrl(browser, "() => location.search === '?id=fixture-comic-4'");
  await sleep(260);
  const kbSingleFocus = await browser.evaluate(`({
    tag: document.activeElement?.tagName,
    inBodyOnly: document.activeElement === document.body,
    inMain: Boolean(document.activeElement?.closest(".notebook-main")),
    text: document.activeElement?.textContent?.trim(),
  })`);
  assert.equal(kbSingleFocus.inBodyOnly, false, `键盘进入单条后焦点不得落回 body：${JSON.stringify(kbSingleFocus)}`);
  assert.equal(kbSingleFocus.inMain, true, `键盘进入单条后焦点应位于主内容内有效控件：${JSON.stringify(kbSingleFocus)}`);

  await browser.evaluate(`document.querySelector("#entry-fixture-comic-4 .notebook-single-toggle").focus()`);
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitForUrl(browser, "() => location.search === ''");
  await sleep(260);
  const kbClearFocus = await browser.evaluate(`({
    inBodyOnly: document.activeElement === document.body,
    inMain: Boolean(document.activeElement?.closest(".notebook-main")),
    className: document.activeElement?.className,
  })`);
  assert.equal(kbClearFocus.inBodyOnly, false, `键盘清空筛选后焦点不得落回 body：${JSON.stringify(kbClearFocus)}`);
  assert.equal(kbClearFocus.inMain, true, `键盘清空筛选后焦点应回到主内容锚点：${JSON.stringify(kbClearFocus)}`);

  // 7d. Bug 4 回归：prefers-reduced-motion: reduce 下所有滑动指示器 transitionDuration 严格为 0s
  await browser.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hoverTargets.view1.x, y: hoverTargets.view1.y });
    await sleep(120);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hoverTargets.tag1.x, y: hoverTargets.tag1.y });
    await sleep(120);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hoverTargets.star0.x, y: hoverTargets.star0.y });
    await sleep(120);
    const reducedDurations = await browser.evaluate(`(() => {
      const sels = [".notebook-view-active", ".notebook-view-hover", ".notebook-sky-active", ".notebook-sky-hover", ".notebook-tag-active", ".notebook-tag-hover", ".notebook-act-hover"];
      return sels.map((sel) => {
        const el = document.querySelector(sel);
        return { sel, duration: el ? getComputedStyle(el).transitionDuration : null };
      });
    })()`);
    for (const item of reducedDurations) {
      assert.equal(item.duration, "0s", `reduced-motion 下 ${item.sel} 的 transitionDuration 必须为 0s，实际 ${item.duration}`);
    }
    // 减少动态效果时右侧换内容也不播落定动画
    const reducedStageAnims = await browser.evaluate(`(async () => {
      document.querySelector('.notebook-view-btn[href*="view=comic"]').click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return document.querySelector(".notebook-stage").getAnimations().length;
    })()`);
    await waitForUrl(browser, "() => location.search.includes('view=comic')");
    assert.equal(reducedStageAnims, 0, "reduced-motion 下右侧切换不得播放动画");
    await browser.evaluate(`document.querySelector('.notebook-view-btn[href="/notebook"]').click()`);
    await waitForUrl(browser, "() => location.search === ''");
  } finally {
    await browser.send("Emulation.setEmulatedMedia", { features: [] });
  }

  // 7e. Bug 1 回归：从首页进入 /notebook → 切到四格 → 点击顶栏「小本子」链接，URL 与右侧流必须同步回全部且左栏不重建
  await browser.evaluate("window.__stopWatchTransitions = true");
  await browser.goto(`${base}/`, 2500);
  await browser.evaluate(`document.querySelector('.navigation-List a[href="/notebook"]').click()`);
  await waitForUrl(browser, "() => location.pathname === '/notebook' && location.search === '' && !!document.querySelector('.notebook-aside')");
  await sleep(350);
  await browser.evaluate(`(() => { window.__asideFromHome = document.querySelector(".notebook-aside"); })()`);
  await browser.evaluate(`document.querySelector('.notebook-view-btn[href*="view=comic"]').click()`);
  await waitForUrl(browser, "() => location.search.includes('view=comic')");
  await sleep(250);
  assert.equal(await browser.evaluate(`document.querySelectorAll(".notebook-entry").length`), 2);
  await browser.evaluate(`document.querySelector('.navigation-List a[href="/notebook"]').click()`);
  await waitForUrl(browser, "() => location.pathname === '/notebook' && location.search === ''");
  await sleep(300);
  const afterTopNav = await browser.evaluate(`({
    count: document.querySelectorAll(".notebook-entry").length,
    allCurrent: document.querySelector('.notebook-view-btn[href="/notebook"]')?.getAttribute("aria-current"),
    sameAside: document.querySelector(".notebook-aside") === window.__asideFromHome,
  })`);
  assert.equal(afterTopNav.count, 6, `从四格点顶栏「小本子」后右侧必须恢复全部 6 条，实际 ${afterTopNav.count}`);
  assert.equal(afterTopNav.allCurrent, "page", "点顶栏「小本子」后左侧「全部」应恢复激活态");
  assert.equal(afterTopNav.sameAside, true, "点顶栏「小本子」清空筛选时左侧栏 DOM 实例不应重建");

  // 8. 深色（显式校验 theme === "dark" + 三色板）与真实浅色重载 × 4 视口（1920×991 / 1024×768 / 402×874 / 375×812）
  const expectedWithProfileImgs = 19; // 1 左栏头像 + 6 卡片头像 + 12 配图
  for (const [w, h, query, expectTwoCol] of [
    [1920, 991, "?palette=night", true],
    [1024, 768, "?palette=galaxy", true],
    [402, 874, "?palette=ink", false],
    [375, 812, "?palette=night", false],
  ]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}/notebook${query}`, 2500);
    const vp = await waitAndInspectViewport(browser, w);
    assert.equal(vp.theme, "dark", `${w}×${h} (${query}) 应显式以暗色主题渲染`);
    assert.equal(vp.overflow, false, `${w}×${h} (${query}) 暗色不应横向溢出（scrollWidth=${vp.scrollWidth}, clientWidth=${vp.clientWidth}）`);
    assert.equal(vp.twoCol, expectTwoCol, `${w}×${h} 双栏/单列断点不符`);
    assert.equal(vp.entryCount, 6, `${w}×${h} 暗色必须真实渲染 6 条动态`);
    assert.equal(vp.firstEntryVisible, true, `${w}×${h} 暗色条目必须真实可见`);
    assert.equal(vp.errorPlaceholders, 0, `${w}×${h} 暗色不应存在图片/头像失败占位`);
    assert.equal(vp.loadedImgCount, expectedWithProfileImgs, `${w}×${h} 暗色应全部加载 ${expectedWithProfileImgs} 张图，实际 ${vp.loadedImgCount}`);
    assert.equal(vp.brokenImgCount, 0);
    if (expectTwoCol) await assertAsideUnclipped(browser, `${w}×${h}`);
  }

  const lightScriptReply = await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("theme", "light"); } catch {}`,
  });
  const lightScriptId = (lightScriptReply.result ?? lightScriptReply).identifier;
  try {
    for (const [w, h, expectTwoCol] of [[1920, 991, true], [1024, 768, true], [402, 874, false], [375, 812, false]]) {
      await browser.setViewport(w, h);
      await browser.goto(`${base}/notebook`, 2500);
      const light = await waitAndInspectViewport(browser, w);
      assert.equal(light.theme, "light", `${w}×${h} 应真实以浅色主题加载`);
      assert.equal(light.overflow, false, `${w}×${h} 浅色主题不应有横向溢出（scrollWidth=${light.scrollWidth}, clientWidth=${light.clientWidth}）`);
      assert.equal(light.twoCol, expectTwoCol, `${w}×${h} 浅色双栏/单列断点不符`);
      assert.equal(light.entryCount, 6, `${w}×${h} 浅色必须真实渲染 6 条动态`);
      assert.equal(light.firstEntryVisible, true, `${w}×${h} 浅色条目必须真实可见`);
      assert.equal(light.errorPlaceholders, 0, `${w}×${h} 浅色不应存在图片/头像失败占位`);
      assert.equal(light.loadedImgCount, expectedWithProfileImgs, `${w}×${h} 浅色应全部加载 ${expectedWithProfileImgs} 张图`);
      assert.equal(light.brokenImgCount, 0);
      assert.notEqual(light.bg, light.fg);
    }
  } finally {
    if (lightScriptId) {
      await browser.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: lightScriptId });
    }
  }

  // 9. 无 profile 真机优雅降级验证（临时移除夹具 index.json 的 profile 字段，验证零头像/无空占位/零硬编码人设，finally 还原）
  try {
    const noProfileDoc = { ...fixtureIndex };
    delete noProfileDoc.profile;
    writeFileSync(fixtureIndexPath, JSON.stringify(noProfileDoc, null, 2));

    for (const [w, h, expectTwoCol] of [[1920, 991, true], [375, 812, false]]) {
      await browser.setViewport(w, h);
      await browser.goto(`${base}/notebook`, 2500);
      const degraded = await browser.evaluate(`(async () => {
        const imgs = [...document.querySelectorAll(".notebook-shell img")];
        for (const img of imgs) {
          if (!img.complete || img.naturalWidth === 0) {
            img.scrollIntoView({ block: "center" });
            await new Promise((r) => setTimeout(r, 40));
          }
        }
        await Promise.all(imgs.map((img) => img.complete && img.naturalWidth > 0 ? Promise.resolve() : new Promise((resolve) => {
          img.addEventListener("load", resolve, { once: true });
          img.addEventListener("error", resolve, { once: true });
          setTimeout(resolve, 4000);
        })));
        window.scrollTo(0, 0);
        await new Promise((r) => setTimeout(r, 120));
        const aside = document.querySelector(".notebook-aside")?.getBoundingClientRect();
        const main = document.querySelector(".notebook-main")?.getBoundingClientRect();
        const entries = [...document.querySelectorAll(".notebook-entry")];
        const firstEntry = entries[0];
        const firstRect = firstEntry?.getBoundingClientRect();
        const firstStyle = firstEntry ? getComputedStyle(firstEntry) : null;
        const currentImgs = [...document.querySelectorAll(".notebook-shell img")];
        const scrollWidth = document.documentElement.scrollWidth;
        const clientWidth = document.documentElement.clientWidth;
        return {
          title: document.querySelector(".notebook-title")?.textContent?.trim(),
          scrollWidth,
          clientWidth,
          overflow: scrollWidth > ${w} || clientWidth > ${w},
          twoCol: Boolean(aside && main && aside.right < main.left),
          avatarEls: document.querySelectorAll(".notebook-aside-avatar, .notebook-row-avatar, .notebook-avatar-fallback").length,
          profileMetaEls: document.querySelectorAll(".notebook-profile-name, .notebook-profile-handle, .notebook-author, .notebook-handle").length,
          hasAvatarAttr: entries.filter((e) => e.hasAttribute("data-has-avatar")).length,
          entryCount: entries.length,
          firstEntryVisible: Boolean(
            firstRect &&
            firstStyle &&
            firstRect.width > 0 &&
            firstRect.height > 0 &&
            firstRect.right > 0 &&
            firstRect.left < ${w} &&
            firstStyle.display !== "none" &&
            firstStyle.visibility !== "hidden" &&
            Number.parseFloat(firstStyle.opacity) > 0
          ),
          loadedImgCount: currentImgs.filter((img) => img.complete && img.naturalWidth > 0).length,
          errorPlaceholders: document.querySelectorAll(".notebook-media-error, .notebook-avatar-fallback").length,
          bodyText: document.querySelector(".notebook-shell")?.textContent ?? "",
        };
      })()`);
      assert.equal(degraded.title, "真的小本子");
      assert.equal(degraded.overflow, false, `无 profile ${w}×${h} 不应横向溢出（scrollWidth=${degraded.scrollWidth}, clientWidth=${degraded.clientWidth}）`);
      assert.equal(degraded.twoCol, expectTwoCol, `无 profile ${w}×${h} 布局断点不符`);
      assert.equal(degraded.avatarEls, 0, "无 profile 时不得渲染任何头像或头像占位");
      assert.equal(degraded.profileMetaEls, 0, "无 profile 时不得渲染作者名或 handle");
      assert.equal(degraded.hasAvatarAttr, 0, "无 profile 时卡片不应保留左头像列");
      assert.equal(degraded.entryCount, 6);
      assert.equal(degraded.firstEntryVisible, true, `无 profile ${w}×${h} 首条动态必须真实可见`);
      assert.equal(degraded.loadedImgCount, 12, "无 profile 时 12 张配图应全部加载成功");
      assert.equal(degraded.errorPlaceholders, 0);
      assert.ok(!/久遠\s*真|@kuonshin/i.test(degraded.bodyText), "无 profile 时不得泄露任何硬编码角色名或 handle");
    }
  } finally {
    writeFileSync(fixtureIndexPath, originalIndexRaw);
  }

  // 10. 英文路由 /en/notebook：UI 壳英文零汉字 + 中文正文/作者/标签全标 lang="zh-CN"
  await browser.setViewport(1280, 800);
  await browser.goto(`${base}/en/notebook`, 3000);
  const enCheck = await browser.evaluate(`({
    heading: document.querySelector(".notebook-title")?.textContent?.trim(),
    bodiesCount: document.querySelectorAll(".notebook-body").length,
    bodiesMarked: [...document.querySelectorAll(".notebook-body")].every((el) => el.getAttribute("lang") === "zh-CN"),
    tagsCount: document.querySelectorAll(".notebook-entry-tag").length,
    tagsMarked: [...document.querySelectorAll(".notebook-entry-tag")].every((el) => el.getAttribute("lang") === "zh-CN"),
    authorsMarked: [...document.querySelectorAll(".notebook-author, .notebook-profile-name, .notebook-profile-bio")].every((el) => el.getAttribute("lang") === "zh-CN"),
  })`);
  assert.ok(enCheck.heading && !/\p{Script=Han}/u.test(enCheck.heading), `/en/notebook 标题应为英文译文：${enCheck.heading}`);
  assert.ok(enCheck.bodiesCount === 5 && enCheck.bodiesMarked, "/en/notebook 5 条正文应全部标 lang=zh-CN");
  assert.ok(enCheck.tagsCount >= 7 && enCheck.tagsMarked, "/en/notebook 条目标签应全部标 lang=zh-CN");
  assert.equal(enCheck.authorsMarked, true, "/en/notebook 作者名与简介应标 lang=zh-CN");

  assert.deepEqual(browser.errors, [], `页面控制台报错：${browser.errors.join("\n")}`);
  console.log("PASS /notebook v2 E2E（动态相对日期、1920×991/1024/402/375 双主题显式 dark/light、全图数量与零占位断言、无 profile 真机降级、真实 HTTP 404 ×11、灯箱与 /en/notebook i18n）");
} finally {
  await browser.close();
}
