// 浏览器回归测试：真的小本子（components/notebook-book.tsx）。期望值都从正在用的索引读，真实记录和夹具都能跑：
//   KUONSHIN_LOCAL_DIR=../KuonShin pnpm dev    （或先 node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e，再指向它）
//   KUONSHIN_LOCAL_DIR=../KuonShin node scripts/e2e/notebook.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { openBrowser, sleep } from "../headless-browser.mjs";

const base = process.env.WEB_URL ?? "http://127.0.0.1:2323";
const dir = process.env.KUONSHIN_LOCAL_DIR ?? "/tmp/notebook-e2e-v2";
const index = JSON.parse(readFileSync(path.join(dir, "notebook/index.json"), "utf8"));
const entries = index.entries.toSorted((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
const latest = entries.at(-1);
const comic = entries.findLast((entry) => entry.images.length === 4);
assert.ok(entries.length > 1 && comic, "索引里至少要有两条记录，其中一条是四张图");
const firstWords = (entry) => entry.content.replace(/[*`_]/g, "").slice(0, 8);

// 1. 写错的链接是真 404，旧的筛选链接照样打开本子，图片代理和 RSS 正常
for (const [url, status] of [["?id=INVALID!", 404], ["?id=nonexistent-entry-999", 404], [`?id=${latest.id}&id=${latest.id}`, 404], ["?tag=x&page=9", 200], [`?id=${latest.id}`, 200]]) {
  assert.equal((await fetch(`${base}/notebook${url}`, { redirect: "manual" })).status, status, `/notebook${url}`);
}
assert.equal((await fetch(`${base}/api/notebook/media/comic/bad.svg`)).status, 400, ".svg 应返回 400");
const feed = await (await fetch(`${base}/notebook/feed.xml`)).text();
assert.ok(feed.includes(`/notebook?id=${latest.id}`) && /\/api\/notebook\/media\/[^"'\s]+\?v=[a-f0-9]{8,16}/.test(feed), "RSS 有单条链接和带 hash 的图片");

const browser = await openBrowser();
// 摊在眼前的两页：看得见的文字、图片有没有读好、有没有被裁
const open = () => browser.evaluate(`(() => {
  const book = document.querySelector(".notebook-book");
  const pages = [...book.querySelectorAll(".notebook-page:not([data-motion=hidden])")];
  const read = (side) => {
    const page = pages.find((p) => p.dataset.side === side && p.dataset.motion !== "out");
    const img = page?.querySelector("img");
    return { text: page?.innerText ?? "", img: img && { ok: img.complete && img.naturalWidth > 0, cropped: Math.abs(img.clientWidth / img.clientHeight - img.naturalWidth / img.naturalHeight) > 0.02 && getComputedStyle(img).objectFit !== "contain" } };
  };
  return { left: read("left"), right: read("right"), count: pages.length, label: document.querySelector(".notebook-turner [aria-live]").textContent, cover: Boolean(document.querySelector(".notebook-cover")) };
})()`);
const click = async (selector) => {
  const [x, y] = await browser.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ visibilityProperty: true })); el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
};
const key = (name) => browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name });

try {
  // 2. 进来时本子合着，自己翻开到最新一条；整本在一屏里
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/notebook`, 50);
  assert.equal((await open()).cover, true, "一开始合着，看得到封面");
  await sleep(3500);
  let now = await open();
  assert.equal(now.cover, false, "翻开后封面拿掉");
  assert.ok(now.left.text.includes(firstWords(latest)), `停在最新一条：${now.left.text.slice(0, 40)}`);
  const box = await browser.evaluate(`(() => { const r = document.querySelector(".notebook-turner").getBoundingClientRect(); return { bottom: r.bottom, height: innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
  assert.ok(box.bottom <= box.height && box.overflow <= 0, `整本在一屏里：${JSON.stringify(box)}`);
  assert.match(await browser.evaluate(`document.fonts.check('20px "Xiaolai SC"', "小本子") ? getComputedStyle(document.querySelector(".notebook-body")).fontFamily : "没有读到"`), /Xiaolai SC/, "用小赖手写");

  // 横线在每行字的脚下：正文行高等于横线间距
  const grid = await browser.evaluate(`(() => { const page = document.querySelector(".notebook-page:not([data-motion]) .notebook-body p"); return { line: parseFloat(getComputedStyle(page).lineHeight), u: document.querySelector(".notebook-page").clientHeight / 776 }; })()`);
  assert.ok(Number.isInteger(grid.line) && Math.abs(grid.line - 36 * grid.u) < 0.6, `行高是整像素、跟着本子缩放：${JSON.stringify(grid)}`);

  // 3. 往前翻：中途有两面纸在转，转完只剩两页
  const before = now.label;
  await click(".notebook-book-stage .notebook-turner button:first-child");
  await sleep(200);
  const turning = await browser.evaluate(`[...document.querySelectorAll(".notebook-page[data-motion=in], .notebook-page[data-motion=out]")].map((p) => getComputedStyle(p).transform.startsWith("matrix3d"))`);
  assert.deepEqual(turning, [true, true], "翻页时旧页和新页都在绕中缝转");
  await sleep(900);
  now = await open();
  assert.ok(now.count === 2 && now.label !== before, `翻完剩两页：${JSON.stringify(now.label)}`);
  await key("ArrowRight");
  await sleep(1000);
  assert.equal((await open()).label, before, "右方向键翻回来");

  // 4. 目录：点一条翻到那一条；四格每页贴一张，不裁边
  await click(".notebook-tab");
  await sleep(1000);
  if (index.profile) assert.ok((await open()).left.text.includes(index.profile.name), "封面内侧写着这本子是谁的");
  await click(`.notebook-contents a[href$="id=${comic.id}"]`);
  await sleep(1200);
  now = await open();
  assert.ok(now.left.text.includes(firstWords(comic)), "翻到目录里点的那一条");
  assert.deepEqual(now.right.img, { ok: true, cropped: false }, "右页贴着第一页漫画，没有裁边");
  assert.equal(await browser.evaluate("location.search"), "", "翻页不改地址");
  await click(".notebook-page[data-side=right]:not([data-motion]) .notebook-print");
  await sleep(500);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector(".lightbox-image"))`), true, "点图放大");
  await key("ArrowRight");
  await key("Escape");
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
  await sleep(600);
  assert.equal((await open()).label, now.label, "看大图时按方向键不翻页");

  // 5. 单条链接直接打开那一条；减少动态效果时不演开本子、翻页直接换
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.goto(`${base}/notebook?id=${comic.id}`, 1500);
  now = await open();
  assert.ok(!now.cover && now.left.text.includes(firstWords(comic)), "单条链接打开那一条，没有封面动画");
  await key("ArrowRight");
  await sleep(150);
  assert.equal((await open()).count, 2, "减少动态效果时直接换页");
  await browser.send("Emulation.setEmulatedMedia", { features: [] });

  // 6. 写不下一页的长文字接到下一页（调试页示例）：两页的字不一样，都不超出纸
  await browser.goto(`${base}/debug`, 5000);
  const written = () => browser.evaluate(`[...document.querySelectorAll("#debug-notebook .notebook-page:not([data-motion=hidden])")].map((page) => {
    const box = page.getBoundingClientRect();
    return [...page.querySelectorAll(".notebook-body p")].filter((p) => [...p.getClientRects()].some((r) => r.left >= box.left && r.right <= box.right + 1)).map((p) => p.textContent.slice(0, 5)).join();
  }).join("|")`);
  const start = await written();
  await browser.evaluate(`document.querySelector("#debug-notebook .notebook-turner button:last-child").click()`);
  await sleep(1000);
  const rest = await written();
  assert.ok(start.includes("第 1 段") && !start.includes("第 6 段") && rest.includes("第 6 段") && !rest.includes("第 1 段"), `长文字接到下一页：${start} → ${rest}`);

  // 7. 手机：一条一张长页，不横向溢出，能往前翻、能看目录
  await browser.setViewport(390, 844, 2);
  await browser.goto(`${base}/notebook`, 2500);
  const phone = () => browser.evaluate(`({ book: document.querySelector(".notebook-book").checkVisibility(), text: document.querySelector(".notebook-leaf").innerText, overflow: document.documentElement.scrollWidth - innerWidth })`);
  let paper = await phone();
  assert.ok(!paper.book && paper.overflow <= 0 && paper.text.includes(firstWords(latest)), `手机上是一张长页：${JSON.stringify(paper).slice(0, 160)}`);
  await click(".notebook-paper .notebook-turner button:first-child");
  await sleep(300);
  paper = await phone();
  assert.ok(!paper.text.includes(firstWords(latest)), "手机上往前翻");

  // 8. 外文页面：中文内容都标了语言
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/en/notebook`, 4000);
  assert.equal(await browser.evaluate(`[...document.querySelectorAll(".notebook-body, .notebook-tags, .notebook-contents span, .notebook-owner b")].every((el) => el.lang === "zh-CN")`), true, "中文内容标了 lang=zh-CN");

  assert.deepEqual(browser.errors, [], `页面报错：${browser.errors.join("\n")}`);
  console.log(`PASS 真的小本子：${entries.length} 条，自己翻开、翻页、目录、单条链接、四格不裁边、长文字分页、手机长页、减少动态效果、真实 404`);
} finally {
  await browser.close();
}
