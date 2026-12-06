// 浏览器回归测试：真的小本子（components/notebook-book.tsx）。期望值都从正在用的索引读，真实记录和夹具都能跑：
//   KUONSHIN_LOCAL_DIR=../KuonShin pnpm dev    （或先 node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e，再指向它）
//   KUONSHIN_LOCAL_DIR=../KuonShin node scripts/e2e/notebook.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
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
  const pages = [...book.querySelectorAll(".notebook-scene > .notebook-page:not([data-motion=hidden])")];
  const read = (side) => {
    const page = pages.find((p) => p.dataset.side === side);
    const img = page?.querySelector("img");
    return { text: page?.innerText ?? "", img: img && { ok: img.complete && img.naturalWidth > 0, cropped: Math.abs(img.clientWidth / img.clientHeight - img.naturalWidth / img.naturalHeight) > 0.02 && getComputedStyle(img).objectFit !== "contain" } };
  };
  return { left: read("left"), right: read("right"), flying: book.querySelectorAll(".notebook-turning").length, label: document.querySelector(".notebook-turner [aria-live]").textContent, cover: Boolean(document.querySelector(".notebook-cover")) };
})()`);
const click = async (selector) => {
  const [x, y] = await browser.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ visibilityProperty: true })); el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
};
const key = (name) => browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name });
const enter = () => browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
const calm = (on) => browser.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "prefers-reduced-motion", value: "reduce" }] : [] });
const center = (selector) => browser.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ visibilityProperty: true })); el.scrollIntoView({ block: "nearest", behavior: "instant" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
const press = async (x, y) => {
  await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
};
// 记下看大图那张图每一帧在哪儿，直到 stop
const trackPhoto = `window.__photo = []; window.__tracking = true; (function tick() { const r = document.querySelector(".lightbox-image")?.getBoundingClientRect(); if (r) window.__photo.push([r.x, r.y, r.width]); if (window.__tracking) requestAnimationFrame(tick); })()`;

// 封面内侧（手机上是目录页的页头）：哪几样超出了纸、哪两样压在一起。日期和星星写在纸袋正面，照片下半截插在袋里，这两样不算压着
const owner = (root) => browser.evaluate(`(() => {
  const owner = [...document.querySelectorAll(${JSON.stringify(root)} + " .notebook-owner")].find((el) => el.checkVisibility({ visibilityProperty: true }));
  const sheet = owner.closest(".notebook-page, .notebook-phone-page").getBoundingClientRect();
  const parts = [...owner.querySelectorAll(".notebook-owner-name, .notebook-owner-found, .notebook-owner-bio, .notebook-owner-photo, .notebook-owner-since")].map((el) => {
    const r = el.getBoundingClientRect();
    return { name: el.className.split("-").at(-1), x: r.x, y: r.y, right: r.right, bottom: r.bottom, clipped: el.scrollWidth > el.clientWidth + 1 };
  });
  const outside = parts.filter((p) => p.x < sheet.x - 0.5 || p.right > sheet.right + 0.5 || p.y < sheet.y - 0.5 || p.bottom > sheet.bottom + 0.5 || p.clipped).map((p) => p.name);
  const overlap = parts.flatMap((a, i) => parts.slice(i + 1).filter((b) => a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5).map((b) => a.name + "×" + b.name)).filter((pair) => pair !== "photo×since");
  return { parts: parts.map((p) => p.name).join(), outside, overlap, height: owner.getBoundingClientRect().height, bottom: owner.getBoundingClientRect().bottom };
})()`);
// 资料里只有名字时的样子：在页面上把账号、介绍、照片拿掉
const bare = (root) => browser.evaluate(`document.querySelectorAll(${JSON.stringify(root)} + " :is(.notebook-owner-found, .notebook-owner-bio, .notebook-owner-photo)").forEach((el) => el.remove())`);

try {
  // 2. 进来时本子合着，自己翻开到最新一条；整本在一屏里
  await browser.setViewport(1920, 991);
  // 不等 load 事件：它要等外站的头像，头像慢的时候封面已经翻开了
  await browser.send("Page.navigate", { url: `${base}/notebook` });
  let cover = false;
  for (let i = 0; i < 200 && !cover; i++) {
    await sleep(25);
    cover = await browser.evaluate(`Boolean(document.querySelector(".notebook-cover"))`).catch(() => false);
  }
  assert.equal(cover, true, "一开始合着，看得到封面");
  // 连翻几张时，叠在右边的纸上面的压着下面的，而且隔开够远：两条贴得不到 0.1px 时浏览器当成同一个面，
  // 后画的那张会盖上来（2026-12-04 开本子时目录上闪出一条漫画）
  await browser.evaluate(`window.__stack = { pairs: 0, wrong: 0 }; (function tick() {
    const leaves = [...document.querySelectorAll(".notebook-turning")].map((leaf) => {
      const strip = leaf.firstElementChild;
      const [, z, angle] = /,\\s*([-\\d.]+)px\\)\\s*rotateY\\(([-\\d.]+)rad/.exec(strip.style.transform);
      return { at: Number(strip.querySelector(".notebook-page").dataset.page), z: Number(z) + Number(/translateZ\\(([-\\d.]+)px/.exec(leaf.style.transform)?.[1] ?? 0), flat: Number(angle) === 0 };
    }).sort((a, b) => a.at - b.at);
    leaves.forEach((leaf, i) => { const under = leaves[i + 1]; if (!under?.flat || !leaf.flat) return; window.__stack.pairs++; if (leaf.z - under.z < 0.2) window.__stack.wrong++; });
    if (document.querySelector(".notebook-cover, .notebook-turning")) requestAnimationFrame(tick);
  })()`);
  // 封面内侧那页跟着硬皮一起转进来，不是硬皮转完了它才突然冒出来：转到一半时已经看得到上面浅色笔写的名字
  const [cx, cy] = await browser.evaluate(`new Promise((done) => (function wait() {
    const page = document.querySelector('.notebook-scene > .notebook-page[data-page="0"]');
    if (new DOMMatrix(getComputedStyle(page).transform).m11 < 0.6) return requestAnimationFrame(wait);
    const r = page.querySelector(".notebook-owner-name b").getBoundingClientRect();
    done([r.x + r.width / 2, r.y + r.height / 2]);
  })())`);
  const inside = await sharp(Buffer.from((await browser.send("Page.captureScreenshot", { format: "png", clip: { x: cx - 30, y: cy - 20, width: 60, height: 40, scale: 1 } })).result.data, "base64")).stats();
  assert.ok(inside.channels[0].max > 180, `封面翻开时内侧那页跟着转进来：名字处最亮 ${inside.channels[0].max}`);
  await sleep(4500);
  const stack = await browser.evaluate("window.__stack");
  assert.ok(stack.pairs > 0 && stack.wrong === 0, `连翻时上面的纸压着下面的：${JSON.stringify(stack)}`);
  let now = await open();
  assert.equal(now.cover, false, "翻开后封面拿掉");
  assert.ok(now.left.text.includes(firstWords(latest)), `停在最新一条：${now.left.text.slice(0, 40)}`);
  const box = await browser.evaluate(`(() => { const r = document.querySelector(".notebook-turner").getBoundingClientRect(); return { bottom: r.bottom, height: innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
  assert.ok(box.bottom <= box.height && box.overflow <= 0, `整本在一屏里：${JSON.stringify(box)}`);
  assert.match(await browser.evaluate(`document.fonts.check('20px "Xiaolai SC"', "小本子") ? getComputedStyle(document.querySelector(".notebook-body")).fontFamily : "没有读到"`), /Xiaolai SC/, "用小赖手写");

  // 点“复制这页的链接”：结果的字短一些，这 2 秒里按钮和旁边的标签都不挪地方
  const foot = () => browser.evaluate(`(() => { const [copy, tags] = [".notebook-copy", ".notebook-tags"].map((part) => document.querySelector(".notebook-scene > .notebook-page:not([data-motion]) " + part)); return [copy.textContent, ...[copy.getBoundingClientRect().x, copy.getBoundingClientRect().width, tags.getBoundingClientRect().x].map(Math.round)]; })()`);
  const idle = await foot();
  await click(".notebook-scene > .notebook-page:not([data-motion]) .notebook-copy");
  await sleep(300);
  const copied = await foot();
  assert.ok(copied[0] !== idle[0] && String(copied.slice(1)) === String(idle.slice(1)), `复制后按钮和标签不挪地方：${JSON.stringify({ idle, copied })}`);

  // 横线在每行字的脚下：正文行高等于横线间距
  const grid = await browser.evaluate(`(() => { const page = document.querySelector(".notebook-scene > .notebook-page:not([data-motion]) .notebook-body p"); return { line: parseFloat(getComputedStyle(page).lineHeight), u: document.querySelector(".notebook-page").clientHeight / 776 }; })()`);
  assert.ok(Number.isInteger(grid.line) && Math.abs(grid.line - 36 * grid.u) < 0.6, `行高是整像素、跟着本子缩放：${JSON.stringify(grid)}`);

  // 3. 往前翻：空中有一张弯着的纸，索引贴跟着纸走、样子和平时一样；翻完纸拿掉
  const before = now.label;
  await click(".notebook-book-stage .notebook-turner button:first-child");
  await sleep(250);
  const curl = await browser.evaluate(`[...document.querySelectorAll(".notebook-strip")].map((strip) => getComputedStyle(strip).transform)`);
  assert.ok(new Set(curl).size > 10, "纸是弯的：每条转的角度不一样");
  await sleep(1300);
  now = await open();
  assert.ok(now.flying === 0 && now.label !== before, `翻完纸拿掉：${JSON.stringify(now.label)}`);

  await key("ArrowRight");
  await sleep(1500);
  assert.equal((await open()).label, before, "右方向键翻回来");

  // 捏着页边：靠近时纸边翘起来，索引贴和躺着时一样大、一样圆角（2026-12-04 站长截图：贴纸变成直角大方块）；拖过中缝松手就翻过去
  const mouse = (type, x, y, down) => browser.send("Input.dispatchMouseEvent", { type, x, y, button: down ? "left" : "none", buttons: down ? 1 : 0, clickCount: 1 });
  const look = (root) => browser.evaluate(`(() => { const tab = [...document.querySelectorAll(${JSON.stringify(root)})].find((e) => e.checkVisibility({ visibilityProperty: true })); const s = getComputedStyle(tab); return [tab.offsetWidth, tab.offsetHeight, s.borderRadius, s.padding, s.backgroundColor]; })()`);
  await browser.evaluate(`document.querySelector(".notebook-tab").click()`);
  await sleep(2200);
  const lying = await look('.notebook-scene > nav > .notebook-tab[data-to="0"]');
  const [gx, gy] = await browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="right"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.8]; })()`);
  await mouse("mouseMoved", gx, gy);
  await sleep(700);
  assert.equal((await open()).flying, 1, "鼠标靠近页边，纸边翘起来");
  // 拿起来的纸和躺着的页一个像素不差：整本和切成的每一条都落在整像素上（不然鼠标一靠近页边整页字糊一下），外侧两个角也一样圆
  const fit = await browser.evaluate(`(() => {
    const page = document.querySelector(".notebook-scene > .notebook-page[data-side=right]:not([data-motion])");
    const box = page.getBoundingClientRect();
    const strips = [...document.querySelectorAll(".notebook-strip")];
    return { whole: [box.x, box.y, box.width, box.height, ...strips.map((strip) => parseFloat(strip.style.width))].every(Number.isInteger), corners: [getComputedStyle(strips.at(-1).querySelector("[data-side=right] > .notebook-clip")).borderTopRightRadius, getComputedStyle(page).borderTopRightRadius] };
  })()`);
  assert.ok(fit.whole && fit.corners[0] === fit.corners[1] && parseFloat(fit.corners[0]) > 0, `拿起来的纸和躺着的页对得上：${JSON.stringify(fit)}`);
  assert.deepEqual(await look('.notebook-face[data-side="right"] > .notebook-tab'), lying, "索引贴跟着纸走时样子不变");
  await mouse("mousePressed", gx, gy, true);
  // 按在本子上不是按夜空：背景夜空不挖“星井”（原来按住页边时，本子边上露出半圈井）。无头浏览器里安静夜空是静止的，挖了井才会重画
  const skyDraws = await browser.evaluate(`(async () => {
    let count = 0;
    const proto = WebGLRenderingContext.prototype, original = proto.drawArrays;
    proto.drawArrays = function (...args) { count++; return original.apply(this, args); };
    await new Promise((done) => setTimeout(done, 300));
    proto.drawArrays = original;
    return count;
  })()`);
  assert.equal(skyDraws, 0, "按住页边时夜空不挖井");
  for (let i = 1; i <= 10; i++) { await mouse("mouseMoved", gx - i * 110, gy, true); await sleep(16); }
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: gx - 1100, y: gy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(1600);
  now = await open();
  assert.ok(now.left.text.includes(firstWords(entries[0])), `拖过中缝松手就翻过去：${now.label}`);
  // 快快拖一段、停住再松手，纸落回原处（原来停之前的速度还算“甩”，就翻过去了；手机和电脑共用这段判断）
  const [hx, hy] = await browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="right"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.8]; })()`);
  const stillAt = (await open()).label;
  await mouse("mouseMoved", hx, hy);
  await sleep(700);
  await mouse("mousePressed", hx, hy, true);
  for (let i = 1; i <= 3; i++) await mouse("mouseMoved", hx - i * 40, hy, true);
  await sleep(300);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hx - 120, y: hy, button: "left", buttons: 0, clickCount: 1 });
  await mouse("mouseMoved", hx - 400, hy);
  await sleep(1600);
  assert.equal((await open()).label, stillAt, "拖一点停住再松手，纸落回原处");
  // 连着快按再反悔，最后停在该停的地方
  await browser.evaluate(`(() => { const [older, newer] = [...document.querySelectorAll(".notebook-book-stage .notebook-turner button")]; newer.click(); newer.click(); older.click(); })()`);
  await sleep(2400);
  assert.deepEqual([(await open()).flying, (await open()).label !== now.label], [0, true], "连着快翻不会卡住");
  // 靠近页边 → 挪开 → 马上回来点一下：纸刚放下还没落稳，也翻得过去（原来这一下点了没反应）
  const [lx, ly] = await browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="left"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.8]; })()`);
  now = await open();
  await mouse("mouseMoved", lx, ly);
  await sleep(600);
  await mouse("mouseMoved", lx + 150, ly);
  await sleep(100);
  await mouse("mouseMoved", lx, ly);
  await sleep(30);
  await press(lx, ly);
  await sleep(1500);
  assert.deepEqual([(await open()).flying, (await open()).label !== now.label], [0, true], "纸还没落稳时回来点一下也翻过去");
  // 翻过去以后鼠标还停在页边：一动，这一面的纸边也翘起来
  await mouse("mouseMoved", lx + 3, ly + 3);
  await sleep(600);
  assert.equal((await open()).flying, 1, "翻过去以后在页边动一下，纸边又翘起来");
  // 拖着时切到别的窗口松了手，这边收不到松开：回来一动鼠标（没按着键）纸就放下，不会粘在鼠标上
  await mouse("mousePressed", lx + 3, ly + 3, true);
  for (let i = 1; i <= 5; i++) { await mouse("mouseMoved", lx + 3 + i * 6, ly + 3, true); await sleep(30); }
  await mouse("mouseMoved", lx + 160, ly + 3);
  await sleep(1200);
  assert.equal((await open()).flying, 0, "没收到松手时，鼠标一动纸就放下");
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: lx + 160, y: ly + 3, button: "left", buttons: 0, clickCount: 1 });
  await mouse("mouseMoved", lx + 300, ly);
  await sleep(700);

  // 连着点页边，每一下都翻（2026-12-05 站长：上一张还在空中时再点，这一下没反应），和连点“往前翻”停在同一页
  const toNewest = async () => { for (let i = 0; i < 8; i++) await key("ArrowRight"); await sleep(2500); };
  const leftGrip = () => browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="left"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.6]; })()`);
  await toNewest();
  const newest = (await open()).label;
  await browser.evaluate(`(async () => { const older = document.querySelector(".notebook-book-stage .notebook-turner button"); older.click(); await new Promise((r) => setTimeout(r, 400)); older.click(); })()`);
  await sleep(2500);
  const byButtons = (await open()).label;
  assert.notEqual(byButtons, newest, "最新一页往前还有两页可翻");
  await toNewest();
  const [ex, ey] = await leftGrip();
  await press(ex, ey);
  await sleep(400);
  await press(ex, ey);
  await sleep(2500);
  assert.equal((await open()).label, byButtons, "连着点两下左页边，翻两页");
  // 减少动态效果时点页边：没有翻页动画，直接换页
  await calm(true);
  const still = (await open()).label;
  await press(...(await leftGrip()));
  await sleep(600);
  assert.notEqual((await open()).label, still, "减少动态效果时点页边也翻");
  await calm(false);

  // 3b. 捏着一张纸时重新分页、少了一面（字体晚到、第一张图贴过去都会这样）：空中的纸直接放下，松手不报错，摊着的两页都在。
  //     原来松手时按旧面数落到已经不存在的那一面，pages[to * 2].key 读到 undefined 报错
  await toNewest();
  await key("ArrowLeft");
  await sleep(1600);
  const latestTab = () => browser.evaluate(`Number([...document.querySelectorAll(".notebook-scene > nav > .notebook-tab")].at(-1).dataset.to)`);
  const tabBefore = await latestTab();
  const [rx, ry] = await browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="right"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.6]; })()`);
  await mouse("mouseMoved", rx, ry);
  await sleep(500);
  await mouse("mousePressed", rx, ry, true);
  await sleep(100);
  assert.equal((await open()).flying, 1, "捏住了右页边");
  // 把较早几条量字那份的字改短：有图的那几条第一张都贴到字下面，前面少了几页
  await browser.evaluate(`(() => {
    const sheets = [...document.querySelectorAll(".notebook-measure > [data-id]")];
    for (const sheet of sheets.slice(0, -1)) sheet.querySelector(".notebook-body")?.replaceChildren("短。");
    document.fonts.dispatchEvent(new Event("loadingdone"));
  })()`);
  await sleep(300);
  const shrank = (await latestTab()) < tabBefore;
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rx, y: ry, button: "left", buttons: 0, clickCount: 1 });
  await sleep(1200);
  const settled = await browser.evaluate(`[...document.querySelectorAll(".notebook-scene > .notebook-page:not([data-motion=hidden])")].map((page) => page.dataset.side).join()`);
  assert.deepEqual([(await open()).flying, settled, browser.errors], [0, "left,right", []], `重新分页时手里的纸放下，松手不报错（${shrank ? "少了一面" : "这份记录没少面"}）`);
  if (dir.includes("KuonShin")) assert.ok(shrank, "真实记录里把字改短以后前面少了一面");
  await browser.goto(`${base}/notebook`, 4500);

  // 4. 目录：点一条翻到那一条；四格每页贴一张，不裁边。这回用键盘：索引贴的焦点圈是站里那种（原来是浏览器自带的蓝圈），
  //    回车后索引贴跟着纸走、藏起来了，焦点交给本子，不是丢掉
  await browser.evaluate(`document.querySelector(".notebook-book").focus()`);
  await key("Tab");
  await sleep(100);
  assert.deepEqual(await browser.evaluate(`[document.activeElement.textContent, getComputedStyle(document.activeElement).outlineStyle]`), [await browser.evaluate(`document.querySelector(".notebook-tab").textContent`), "solid"], "Tab 到第一张索引贴，焦点圈是实线");
  await enter();
  await sleep(300);
  assert.equal(await browser.evaluate(`document.activeElement.className`), "notebook-book", "索引贴跟着纸走时焦点交给本子");
  await sleep(1900);
  if (index.profile) assert.ok((await open()).left.text.includes(index.profile.name), "封面内侧写着这本子是谁的");
  await click(`.notebook-scene > .notebook-page:not([data-motion]) .notebook-contents a[href$="id=${comic.id}"]`);
  await sleep(2200);
  now = await open();
  assert.ok(now.left.text.includes(firstWords(comic)), "翻到目录里点的那一条");
  // 字多的那条（如《七百块》）右页先接着写，第一张漫画贴在续页的字下面（或者另起一页）
  for (let i = 0; i < 3 && !now.right.img; i++) {
    await key("ArrowRight");
    await sleep(1600);
    now = await open();
  }
  assert.deepEqual(now.right.img, { ok: true, cropped: false }, "右页贴着漫画，没有裁边");
  assert.equal(await browser.evaluate("location.search"), "", "翻页不改地址");
  await click(".notebook-scene > .notebook-page[data-side=right]:not([data-motion]) .notebook-print");
  await sleep(500);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector(".lightbox-image"))`), true, "点图放大");
  await key("ArrowRight");
  await key("Escape");
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
  await sleep(600);
  assert.equal((await open()).label, now.label, "看大图时按方向键不翻页");
  // 鼠标还停在图上时按键翻页：空中那张纸上的图和眼下一样是抬起来的，不会先掉回去一下
  await mouse("mouseMoved", ...(await center(".notebook-scene > .notebook-page[data-side=right]:not([data-motion]) .notebook-print")));
  await sleep(500);
  const lifted = await browser.evaluate(`getComputedStyle(document.querySelector(".notebook-scene > .notebook-page[data-side=right]:not([data-motion]) .notebook-print")).translate`);
  await key("ArrowRight");
  await sleep(60);
  assert.deepEqual([lifted === "none", await browser.evaluate(`document.querySelector(".notebook-turning .notebook-print").style.translate`)], [false, lifted], "空中那张纸上的图保持悬停的样子");

  // 4b. 字写完的那页下面空着一大半：第一张图贴在字下面（2026-12-05 站长：《七百块》第 10 页只有两行字，下面整片空着）。
  //     从头翻到尾，按眼前真的那一页量：最后一行字写到第几格、贴的图压没压着字和页码、读屏和键盘到不到得了。
  //     一段话配一张图不贴（左文右图）；空得明显过半页的必须贴，明显不到半页的不能贴（正好在门槛附近的不管，阈值见 lib/notebook.ts）
  await calm(true);
  await browser.goto(`${base}/notebook`, 1500);
  await browser.evaluate(`document.querySelector(".notebook-tab").click()`);
  await sleep(300);
  const sheets = [];
  for (let i = 0; i < 60; i++) {
    sheets.push(...await browser.evaluate(`[...document.querySelectorAll(".notebook-scene > .notebook-page:not([data-motion=hidden])")].map((page) => {
      const box = page.getBoundingClientRect();
      const flow = page.querySelector(".notebook-flow");
      const print = page.querySelector(".notebook-inline .notebook-print");
      if (!flow) return { kind: page.dataset.kind, images: page.querySelectorAll(".notebook-print").length };
      const sheet = flow.parentElement.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(flow).lineHeight);
      const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let bottom = 0;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        range.selectNodeContents(text);
        for (const r of range.getClientRects()) if (r.width > 0 && r.left >= box.left && r.right <= box.right) bottom = Math.max(bottom, r.bottom);
      }
      const p = print?.getBoundingClientRect();
      const img = print?.querySelector("img");
      const marks = [...page.querySelectorAll(".notebook-foot, .notebook-number")].map((el) => el.getBoundingClientRect().top);
      return {
        kind: "text",
        at: flow.querySelector("time").getAttribute("datetime"),
        rows: Math.floor(sheet.height / line),
        lines: Math.ceil((bottom - sheet.top) / line - 0.25),
        inline: print && {
          gap: p.top - bottom, // 字的最后一行到贴的图（连胶带）之间
          tape: p.top - 13 * line / 36 - bottom,
          inPage: p.left >= box.left && p.right <= box.right && p.bottom <= Math.min(...marks),
          ok: img.complete && img.naturalWidth > 0 && Math.abs(img.clientWidth / img.clientHeight - img.naturalWidth / img.naturalHeight) < 0.02,
          reachable: !print.closest("[aria-hidden=true], [inert]") && print.tabIndex === 0,
        },
      };
    })`));
    if (await browser.evaluate(`document.querySelector(".notebook-book-stage .notebook-turner button:last-child").disabled`)) break;
    await browser.evaluate(`document.querySelector(".notebook-book-stage .notebook-turner button:last-child").click()`);
    await sleep(120);
  }
  let checked = 0;
  for (const entry of entries.filter((item) => item.images.length > 0)) {
    const from = sheets.findIndex((sheet) => sheet.at === entry.publishedAt);
    let end = from;
    while (sheets[end]?.at === entry.publishedAt) end++;
    const texts = sheets.slice(from, end);
    const last = texts.at(-1);
    const after = sheets.slice(end, end + entry.images.length).filter((sheet) => sheet.kind === "image").length;
    const spare = (last.rows - last.lines) / last.rows;
    if (last.inline) {
      assert.ok(last.inline.ok && last.inline.inPage && last.inline.reachable && last.inline.tape > 0, `${entry.id}：贴在字下面的图完整、不出纸、不压页码、读屏键盘到得了、胶带不压字：${JSON.stringify(last)}`);
      assert.equal(after, entry.images.length - 1, `${entry.id}：第一张贴在字下面，后面的图从第二张起各占一页`);
      checked++;
    } else {
      assert.equal(after, entry.images.length, `${entry.id}：没贴的话每张图各占一页`);
    }
    assert.ok(texts.slice(0, -1).every((sheet) => !sheet.inline), `${entry.id}：只贴在字的最后一页`);
    if (entry.images.length === 1 && texts.length === 1) assert.ok(!last.inline, `${entry.id}：一段话配一张图，左页写字、右页贴图`);
    else if (spare >= 0.6) assert.ok(last.inline, `${entry.id}：最后一页空着 ${Math.round(spare * 100)}%，第一张图该贴过来`);
    else if (spare <= 0.4) assert.ok(!last.inline, `${entry.id}：最后一页只空 ${Math.round(spare * 100)}%，不该贴`);
  }
  if (dir.includes("KuonShin")) assert.ok(checked > 0, "真实记录里《七百块》的第一张漫画贴在续页的字下面");
  await calm(false);

  // 5. 单条链接直接打开那一条；减少动态效果时不演开本子、翻页直接换
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.goto(`${base}/notebook?id=${comic.id}`, 1500);
  now = await open();
  assert.ok(!now.cover && now.left.text.includes(firstWords(comic)), "单条链接打开那一条，没有封面动画");
  await key("ArrowRight");
  await sleep(150);
  assert.equal((await open()).flying, 0, "减少动态效果时直接换页");

  // 5b. 封面内侧：名字、账号、介绍、照片、从哪天写起都在这一页里，互不压着；常见的两种屏幕都一样。
  //     资料里只有名字时，下面的不留空行（字那一块只剩名字那么高）
  const insidePage = ".notebook-scene > .notebook-page[data-kind=inside]";
  for (const [width, height] of [[1920, 991], [1366, 768]]) {
    await browser.setViewport(width, height);
    await browser.goto(`${base}/notebook`, 1500);
    await browser.evaluate(`document.querySelector(".notebook-tab").click()`);
    await sleep(300);
    const cover = await owner(insidePage);
    assert.ok(cover.parts.includes("name") && cover.parts.includes("since"), `${width} 宽：封面内侧写着是谁的、从哪天写起：${cover.parts}`);
    if (index.profile?.avatar) assert.ok(cover.parts.includes("photo"), "封面内侧有照片");
    assert.deepEqual([cover.outside, cover.overlap], [[], []], `${width} 宽：封面内侧的东西都在纸里、互不压着：${JSON.stringify(cover)}`);
  }
  await bare(insidePage);
  assert.deepEqual(await browser.evaluate(`(() => { const words = document.querySelector(${JSON.stringify(insidePage)} + " .notebook-owner-words"); return Math.round(words.getBoundingClientRect().height - words.firstElementChild.getBoundingClientRect().height); })()`), 0, "只有名字时，名字下面不留空行");
  assert.deepEqual((await owner(insidePage)).overlap, [], "只有名字时也不压着");
  await browser.setViewport(1920, 991);
  await browser.send("Emulation.setEmulatedMedia", { features: [] });

  // 6. 写不下一页的长文字接到下一页（调试页示例）：两页的字不一样，都不超出纸
  await browser.goto(`${base}/debug`, 5000);
  const written = () => browser.evaluate(`[...document.querySelectorAll("#debug-notebook .notebook-scene > .notebook-page:not([data-motion=hidden])")].map((page) => {
    const box = page.getBoundingClientRect();
    return [...page.querySelectorAll(".notebook-body p")].filter((p) => [...p.getClientRects()].some((r) => r.left >= box.left && r.right <= box.right + 1)).map((p) => p.textContent.slice(0, 5)).join();
  }).join("|")`);
  // 续页可能就在对面（前面一条的第一张图贴到字下面，少了一页，这条就从左页开始），也可能要翻过去
  const start = await written();
  await browser.evaluate(`document.querySelector("#debug-notebook .notebook-turner button:last-child").click()`);
  await sleep(1600);
  const sides = [...start.split("|"), ...(await written()).split("|")];
  const first = sides.findIndex((side) => side.includes("第 1 段"));
  assert.ok(first >= 0 && !sides[first].includes("第 6 段") && sides[first + 1].includes("第 6 段") && !sides[first + 1].includes("第 1 段"), `长文字接到下一页：${sides.join(" | ")}`);

  // 6b. 贴歪的单张照片（调试页示例的第一面）
  const photo = "#debug-notebook .notebook-scene > .notebook-page[data-side=right]:not([data-motion]) .notebook-print[data-loose]";
  await calm(true);
  for (const button of [".notebook-tab", ".notebook-book-stage .notebook-turner button:last-child"]) {
    await browser.evaluate(`document.querySelector("#debug-notebook ${button}").click()`);
    await sleep(200);
  }
  await calm(false);
  await center(photo); // 滚到这儿以后上面有内容才读好、会把本子往下顶，等它停了再量
  await sleep(500);
  const [px, py] = await center(photo);
  // 歪出纸上那一栏的两个角没有被切平（原来用的 overflow-clip-margin 在 Chrome 里算成 0）
  assert.equal(await browser.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(photo)}).getBoundingClientRect(); return Array.from({ length: 40 }, (_, i) => document.elementFromPoint(r.right - 0.6, r.top + i)).some((el) => el?.closest(".notebook-print")); })()`), true, "歪着的照片右上角没被裁掉");
  // 点开再关：飞回去时歪成和原处一样，落下才对得上
  await mouse("mouseMoved", px, py);
  await sleep(400);
  await press(px, py);
  await sleep(800);
  const tilt = await browser.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(photo)})).rotate`);
  const home = await browser.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(photo)} + " img").getBoundingClientRect(); return [r.x, r.y, r.width]; })()`);
  await press(px, py);
  await sleep(60);
  const landing = await browser.evaluate(`document.querySelector(".lightbox-image").getAnimations()[0].effect.getKeyframes().at(-1).transform`);
  assert.ok(tilt.endsWith("deg") && landing.includes(`rotate(${tilt})`), `大图飞回去时和原处一样歪：${tilt} / ${landing}`);
  await sleep(700);
  // 双击（还在飞过来就关）：从半路飞回原处，不是落偏了再跳回去
  await browser.evaluate(trackPhoto);
  await press(px, py);
  await sleep(140);
  await press(px, py);
  await sleep(800);
  const last = await browser.evaluate(`(() => { window.__tracking = false; return window.__photo.at(-1); })()`);
  assert.ok(last.every((value, i) => Math.abs(value - home[i]) < 12), `双击后大图落回原处：${JSON.stringify({ last, home })}`);
  // 减少动态效果：图不飞，关上就没了，不会遮罩先没、大图还在半空停一会儿
  await calm(true);
  await press(px, py);
  await sleep(500);
  await key("Escape");
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
  await sleep(120);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector(".lightbox-image"))`), false, "减少动态效果时大图关上就没了");
  await calm(false);

  // 6c. 索引里没写宽高的图（调试页示例 debug-no-size，一张 1:3 竖图、一张横图）：读出来以后按真实比例贴。
  //     原来没写宽高就按 1:1 算，贴在字下面的竖图外面多一圈白相纸（方框），横图缩成一小条悬在中间
  await calm(true);
  await browser.evaluate(`document.querySelector("#debug-notebook .notebook-tab").click()`);
  await sleep(200);
  await browser.evaluate(`document.querySelector('#debug-notebook .notebook-scene > .notebook-page:not([data-motion]) .notebook-contents a[href$="id=debug-no-size"]').click()`);
  const unsized = [];
  for (let i = 0; i < 2; i++) {
    await sleep(800);
    unsized.push(...await browser.evaluate(`[...document.querySelectorAll("#debug-notebook .notebook-scene > .notebook-page:not([data-motion=hidden]) .notebook-print")].filter((print) => print.querySelector("img").alt.startsWith("没写宽高")).map((print) => {
      const [p, img, page] = [print.getBoundingClientRect(), print.querySelector("img"), print.closest(".notebook-page").getBoundingClientRect()];
      return { alt: img.alt, inline: Boolean(print.closest(".notebook-inline")), loaded: img.complete && img.naturalWidth > 0, ratio: [img.clientWidth / img.clientHeight, img.naturalWidth / img.naturalHeight], frame: [p.width - img.clientWidth, p.height - img.clientHeight], inPage: p.left >= page.left && p.right <= page.right && p.bottom <= page.bottom };
    })`));
    await browser.evaluate(`document.querySelector("#debug-notebook .notebook-turner button:last-child").click()`);
  }
  const tall = unsized.find((print) => print.alt.includes("竖图"));
  const wide = unsized.find((print) => print.alt.includes("横图"));
  assert.ok(tall?.inline && wide && !wide.inline, `没写宽高的竖图贴在字下面、横图另起一页：${JSON.stringify(unsized)}`);
  for (const print of [tall, wide]) {
    assert.ok(print.loaded && Math.abs(print.ratio[0] - print.ratio[1]) < 0.02 && print.frame.every((d) => Math.abs(d) < 1.5) && print.inPage, `没写宽高的图按真实比例贴、没有多出的白框：${JSON.stringify(print)}`);
  }
  await calm(false);

  // 7. 手机：一屏一页，横着划翻页，索引贴长在本子底边，往下滚还是页脚（2026-12-05 站长定的设计稿 html/notebook-phone-turn）
  {
  await browser.setViewport(390, 844, 2);
  await browser.goto(`${base}/notebook`, 2500);
  await sleep(800);
  const view = () => browser.evaluate(`(() => {
    const page = document.querySelector(".notebook-phone-page[data-page]:not([data-motion])");
    const stage = document.querySelector(".notebook-phone-stage").getBoundingClientRect();
    const tabs = [...document.querySelectorAll(".notebook-phone-tab")].map((tab) => { const box = tab.getBoundingClientRect(); return { text: tab.textContent.trim(), hidden: !tab.checkVisibility({ visibilityProperty: true }), current: tab.hasAttribute("aria-current"), box: [box.top, box.bottom].map(Math.round), across: [box.left, box.right].map(Math.round) }; });
    return { gap: Math.round(innerHeight - document.querySelector(".notebook-phone-tabs").getBoundingClientRect().bottom), book: document.querySelector(".notebook-book").checkVisibility(), index: Number(page.dataset.page), kind: page.dataset.kind, text: page.innerText, page: [page.getBoundingClientRect().top, page.getBoundingClientRect().height].map(Math.round), stage: Math.round(stage.bottom), tabs, flying: document.querySelectorAll(".notebook-phone .notebook-turning").length, overflow: document.documentElement.scrollWidth - innerWidth, scroll: scrollY };
  })()`);
  const tab = (n) => browser.evaluate(`document.querySelector(".notebook-phone-tab:nth-child(${n})").click()`); // 左下角的 Next 开发标志盖着左边那张，真实点击会点到它
  let phone = await view();
  assert.ok(!phone.book && phone.overflow <= 0 && phone.text.includes(firstWords(latest)), `手机上打开是最新一条的第一页：${JSON.stringify(phone).slice(0, 200)}`);
  // 一屏一页：纸和底下的索引贴都在第一屏里，索引贴挂在本子底边下面
  assert.ok(phone.page[0] + phone.page[1] <= 844 && Math.max(...phone.tabs.map((t) => t.box[1])) <= 844 && phone.tabs.every((t) => t.box[0] < phone.stage + 1 && t.box[1] > phone.stage), `纸和索引贴都在第一屏、索引贴从底边伸出来：${JSON.stringify(phone)}`);
  // 索引贴钉在屏幕底边（2026-12-06 站长真机：底部的翻页按钮总是乱动）。原来长在本子底边：页面一滚就跟着走，
  // 本子又按 100dvh 定高，地址栏一收一放它跟着跳。往下滚、滚到底、手指快速划、地址栏式的高度变化，它都贴着屏幕底边、左右不挪
  const slots = phone.tabs.map((t) => t.across);
  const pinned = async (when) => {
    const now = await view();
    assert.ok(Math.abs(now.gap) <= 1 && JSON.stringify(now.tabs.map((t) => t.across)) === JSON.stringify(slots), `${when}索引贴贴着屏幕底边、左右不挪：${JSON.stringify({ gap: now.gap, scroll: now.scroll, tabs: now.tabs.map((t) => t.across), slots })}`);
  };
  for (const top of [150, 1e6, 0]) {
    await browser.evaluate(`scrollTo({ top: ${top}, behavior: "instant" })`);
    await sleep(300);
    await pinned(`滚到 ${top} 时`);
  }
  await browser.evaluate(`(() => { const nav = document.querySelector(".notebook-phone-tabs"); window.__gaps = new Set(); (function tick() { window.__gaps?.add(Math.round(innerHeight - nav.getBoundingClientRect().bottom)); if (window.__gaps) requestAnimationFrame(tick); })(); })()`);
  await browser.send("Input.synthesizeScrollGesture", { x: 195, y: 600, yDistance: -400, speed: 4000, gestureSourceType: "touch" });
  const fling = await browser.evaluate(`(() => { const gaps = [...window.__gaps]; window.__gaps = null; return { gaps, scrolled: scrollY }; })()`);
  assert.ok(fling.scrolled > 100 && fling.gaps.every((gap) => Math.abs(gap) <= 1), `手指快速往下划的每一帧，索引贴都贴着屏幕底边：${JSON.stringify(fling)}`);
  await browser.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
  for (const height of [760, 844]) {
    await browser.setViewport(390, height, 2);
    await sleep(600);
    await pinned(`视口高 ${height} 时`);
  }
  // 从头翻到尾：每页一样高，贴的图、页脚都不出纸，续页顶上写着“续”；三张索引贴的格子不变（到头那一边藏起来、格子留着，“目录”总在正中）
  await tab(2);
  await sleep(1600);
  phone = await view();
  assert.deepEqual([phone.kind, phone.tabs.map((t) => [t.hidden, t.current])], ["contents", [[true, false], [false, true], [false, false]]], "目录页：左边那张藏起来，“目录”那张伸长");
  assert.match(phone.tabs[2].text, /^\d+\/\d+$/, "目录往后是第一条，索引贴上写着那天的日期");
  const sizes = new Set();
  const middles = new Set();
  const seen = [];
  for (let guard = 0; guard < 60; guard++) {
    phone = await view();
    sizes.add(phone.page.join());
    middles.add([phone.tabs[0].across[1], ...phone.tabs[1].across, phone.tabs[2].across[0]].join());
    seen.push(phone.kind);
    const out = await browser.evaluate(`(() => {
      const page = document.querySelector(".notebook-phone-page[data-page]:not([data-motion])"), box = page.getBoundingClientRect();
      return [...page.querySelectorAll(".notebook-print, .notebook-foot, .notebook-number, .notebook-phone-run")].filter((el) => { const r = el.getBoundingClientRect(); return r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.right > box.right + 1; }).map((el) => el.className);
    })()`);
    assert.deepEqual(out, [], `第 ${phone.index} 页的东西都在纸里`);
    if (phone.kind === "image") assert.ok(phone.text.includes("·"), `图那页顶上写着是哪天的续页：${phone.text.slice(0, 40)}`);
    if (phone.tabs[2].hidden) break;
    await tab(3);
    await sleep(1300);
  }
  assert.equal(sizes.size, 1, `每页一样高：${[...sizes]}`);
  assert.equal(middles.size, 1, `翻到哪一页，“目录”那张和两边贴纸靠里的边都不挪：${[...middles].join(" | ")}`);
  assert.ok(seen.includes("image") && seen.includes("text"), `翻过字和图：${seen}`);
  // 点纸不翻页（只用手势和索引贴）
  const resting = (await view()).index;
  for (const x of [40, 350]) { await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y: 400, button: "left", clickCount: 1 }); await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y: 400, button: "left", clickCount: 1 }); }
  await sleep(1200);
  assert.equal((await view()).index, resting, "点纸的左右两边不翻页");
  // 连着翻和电脑上一样：连点三下，几张纸接连在空中翻过去，最后停在往前三页
  await browser.evaluate(`(() => { const older = document.querySelector(".notebook-phone-tab:first-child"); older.click(); older.click(); older.click(); })()`);
  await sleep(250);
  const inAir = (await view()).flying;
  await sleep(2200);
  phone = await view();
  assert.ok(inAir >= 2 && phone.index === resting - 3 && phone.flying === 0, `连点三下：空中同时有 ${inAir} 张，停在第 ${phone.index} 页（应为 ${resting - 3}）`);
  // 手机地址栏一收一放会来一个 resize 事件，本子并没有变大小：正翻着的纸不能因此被直接放下
  await tab(3);
  await sleep(200);
  const flying = await browser.evaluate(`(() => { const flying = () => document.querySelectorAll(".notebook-phone .notebook-turning").length; const before = flying(); window.dispatchEvent(new Event("resize")); return [before, flying()]; })()`);
  assert.deepEqual(flying, [1, 1], "只来一个 resize 事件、本子大小没变，空中的纸接着翻");
  await sleep(1300);
  await tab(1);
  await sleep(1300);
  // 横着划：往左划翻到下一页；拖一点停住再松手落回原处；往右划翻回来；连着快划两下翻两页
  await browser.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type, x, y = 420) => browser.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const swipe = async (from, to, { steps = 8, wait = 16, hold = 0 } = {}) => {
    await touch("touchStart", from);
    for (let i = 1; i <= steps; i++) { await touch("touchMove", from + ((to - from) * i) / steps); await sleep(wait); }
    if (hold) await sleep(hold);
    await touch("touchEnd");
  };
  let here = (await view()).index;
  await touch("touchStart", 330);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", 330 - i * 25); await sleep(16); }
  const spine = await browser.evaluate(`(() => { const air = document.querySelector(".notebook-phone .notebook-air"), stage = document.querySelector(".notebook-phone-stage"); return { clip: getComputedStyle(air).clipPath, turning: document.querySelectorAll(".notebook-phone .notebook-turning").length, spine: Math.round(air.getBoundingClientRect().left + air.getBoundingClientRect().width / 2), paper: Math.round(stage.getBoundingClientRect().left + stage.clientLeft) }; })()`);
  assert.ok(spine.turning === 1 && /50%\)$/.test(spine.clip) && Math.abs(spine.spine - spine.paper) <= 1, `划的时候纸跟着手，翻过书脊的半边裁掉：${JSON.stringify(spine)}`);
  await touch("touchEnd");
  await sleep(1300);
  assert.equal((await view()).index, here + 1, "往左划翻到下一页");
  here += 1;
  await swipe(330, 230, { steps: 4, wait: 0, hold: 300 }); // 快快拖 100px（不到半页）再停住：原来停之前的速度还算数，就翻过去了
  await sleep(1300);
  assert.equal((await view()).index, here, "拖一点停住再松手，落回原处");
  await swipe(60, 330, { steps: 8 });
  await sleep(1300);
  assert.equal((await view()).index, here - 1, "往右划翻回上一页");
  here -= 1;
  await swipe(330, 80, { steps: 5 }); await sleep(60); await swipe(330, 80, { steps: 5 });
  await sleep(2000);
  assert.equal((await view()).index, here + 2, "连着快划两下翻两页");
  // 竖着划不翻页，照常往下滚；滚到底是原来的页脚，最后一行字在钉着的索引贴上面，没被压住
  here = (await view()).index;
  await browser.evaluate("scrollTo({ top: 1e6, behavior: 'instant' })");
  await sleep(400);
  const foot = await browser.evaluate(`(() => {
    const footer = document.querySelector(".site-footer"), tabs = Math.min(...[...document.querySelectorAll(".notebook-phone-tab")].map((t) => t.getBoundingClientRect().top));
    const words = Math.max(...[...footer.querySelectorAll("a, p, span, small")].filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.textContent.trim()).map((el) => el.getBoundingClientRect().bottom));
    return { footer: Math.round(footer.getBoundingClientRect().top), words: Math.round(words), tabs: Math.round(tabs), stage: Math.round(document.querySelector(".notebook-phone-stage").getBoundingClientRect().bottom) };
  })()`);
  assert.ok(foot.footer >= foot.stage && foot.footer < foot.tabs && foot.words <= foot.tabs, `本子下面还是页脚，最后一行字没被索引贴压住：${JSON.stringify(foot)}`);
  assert.equal((await view()).index, here, "滚动不翻页");
  await browser.evaluate("scrollTo({ top: 0, behavior: 'instant' })");
  // 触屏上没有悬停：点过的按钮会一直算“悬停着”，所以悬停色只给有鼠标的设备（这里直接让“复制这页的链接”进入悬停状态）
  while ((await view()).tabs[2].hidden === false && !(await browser.evaluate(`!!document.querySelector(".notebook-phone-page[data-page]:not([data-motion]) .notebook-copy")`))) { await tab(3); await sleep(1300); }
  await browser.send("DOM.enable");
  await browser.send("CSS.enable");
  const { root } = (await browser.send("DOM.getDocument")).result;
  const copyButton = ".notebook-phone-page[data-page]:not([data-motion]) .notebook-copy";
  const { nodeId } = (await browser.send("DOM.querySelector", { nodeId: root.nodeId, selector: copyButton })).result;
  const color = () => browser.evaluate(`getComputedStyle(document.querySelector("${copyButton}")).color`);
  const plain = await color();
  await browser.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
  const hovered = await color();
  await browser.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
  assert.equal(hovered, plain, "触屏上点过的按钮不留悬停色");
  await browser.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  // 减少动态效果：不演翻纸，直接换页
  await calm(true);
  here = (await view()).index;
  await tab(1);
  await sleep(150);
  phone = await view();
  assert.ok(phone.index === here - 1 && phone.flying === 0, `减少动态效果时直接换页：${here} → ${phone.index}`);
  await calm(false);
  // 目录页的页头（和封面内侧是同一份）：不超出纸、互不压着，而且不用滚就看得到目录的第一条；只有名字时不留空
  await tab(2);
  await sleep(1600);
  const pageRoot = ".notebook-phone-page[data-page]:not([data-motion])";
  const head = await owner(pageRoot);
  assert.deepEqual([head.outside, head.overlap, (await view()).overflow <= 0], [[], [], true], `手机目录页的页头都在纸里、互不压着：${JSON.stringify(head)}`);
  const firstRow = await browser.evaluate(`(() => { const row = document.querySelector("${pageRoot} .notebook-contents a").getBoundingClientRect(); return { top: Math.round(row.top), bottom: Math.round(row.bottom), scroll: scrollY }; })()`);
  assert.ok(firstRow.scroll === 0 && firstRow.top > head.bottom && firstRow.bottom <= 844, `手机上不用滚就看得到目录第一条：${JSON.stringify(firstRow)}`);
  await bare(pageRoot);
  const nameOnly = await owner(pageRoot);
  assert.ok(nameOnly.overlap.length === 0 && nameOnly.height < head.height && nameOnly.height <= 72, `手机上只有名字时页头不留空：${JSON.stringify(nameOnly)}`);
  }

  // 7a. 快翻时图还没到，纸上不能先悬着一条胶带（2026-12-06 站长真机）：图读出来之前整张相纸连胶带都先不贴，读好了一起出来；
  //     眼前这一条的图一进来就都先读着，四格连着快翻时下一张已经在纸上了
  {
  const tab = (n) => browser.evaluate(`document.querySelector(".notebook-phone-tab:nth-child(${n})").click()`);
  // 眼前这页贴的图：读好没有、相纸看不看得见、是不是这一条的最后一页
  const shown = () => browser.evaluate(`(() => {
    const page = document.querySelector(".notebook-phone-page[data-page]:not([data-motion])"), print = page.querySelector(".notebook-print"), img = print?.querySelector("img");
    return { kind: page.dataset.kind, last: Boolean(page.querySelector(".notebook-copy")), print: Boolean(print), loaded: Boolean(img?.complete && img.naturalWidth > 0), seen: Boolean(print?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) && Number(getComputedStyle(print).opacity) === 1, tape: print ? getComputedStyle(print, "::before").content !== "none" : false };
  })()`);
  let held = null; // null：每张图晚 700 毫秒到；数组：先扣着，等放行
  await browser.send("Network.enable");
  await browser.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/notebook/media/*" }] });
  browser.listeners.push((m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const pass = () => browser.send("Fetch.continueRequest", { requestId: m.params.requestId });
    if (held) held.push(pass);
    else setTimeout(pass, 700);
  });
  // 清掉缓存重新打开四格那一条。不等 load 事件（图扣着它就不来），等到索引贴出来
  const fresh = async () => {
    await browser.send("Network.clearBrowserCache");
    await browser.send("Page.navigate", { url: `${base}/notebook?id=${comic.id}` });
    for (let i = 0; i < 100 && !(await browser.evaluate(`Boolean(document.querySelector(".notebook-phone-tab"))`).catch(() => false)); i++) await sleep(100);
    await sleep(1500);
  };
  // 图一直不来：翻到这一条的一张图那页，纸上什么都不先贴；放行以后相纸、胶带和图一起出来
  held = [];
  await fresh();
  for (let i = 0; i < 40 && (await shown()).kind !== "image"; i++) { await tab(3); await sleep(400); }
  await sleep(1200);
  const waiting = await shown();
  assert.ok(waiting.kind === "image" && waiting.print && !waiting.loaded && !waiting.seen, `图还没到时，相纸和胶带不先贴上去：${JSON.stringify(waiting)}`);
  const release = held;
  held = null;
  for (const pass of release) pass();
  await sleep(1500);
  const arrived = await shown();
  assert.ok(arrived.loaded && arrived.seen && arrived.tape, `图到了，相纸连胶带一起出来：${JSON.stringify(arrived)}`);
  // 在这一条的第一页停一会儿再连着快翻：每翻到一页，图都已经在纸上
  await fresh();
  await sleep(2500);
  await browser.evaluate(`(() => { window.__late = { frames: 0, prints: new Set() }; (function tick() {
    if (!window.__late) return;
    const page = document.querySelector(".notebook-phone-page[data-page]:not([data-motion])"), img = page?.querySelector(".notebook-print img");
    if (img) { window.__late.prints.add(page.dataset.page); if (!(img.complete && img.naturalWidth > 0)) window.__late.frames++; }
    requestAnimationFrame(tick);
  })(); })()`);
  for (let i = 0; i < 20 && !(await shown()).last; i++) { await tab(3); await sleep(220); }
  await sleep(600);
  const late = await browser.evaluate(`(() => { const { frames, prints } = window.__late; window.__late = null; return { frames, prints: prints.size }; })()`);
  assert.ok(late.prints >= 3 && late.frames === 0, `连着快翻四格，每一页的图都已经读好：${JSON.stringify(late)}`);
  await browser.send("Fetch.disable");
  }

  // 7b. 横着拿的手机放不下一整本：索引贴钉在屏幕底边会盖住纸，这时还是长在本子底边、跟着本子走
  await browser.setViewport(844, 390, 2);
  await sleep(800);
  const short = await browser.evaluate(`(() => { const stage = document.querySelector(".notebook-phone-stage").getBoundingClientRect(), tabs = [...document.querySelectorAll(".notebook-phone-tab")].map((t) => Math.round(t.getBoundingClientRect().top)); return { stage: Math.round(stage.bottom), tabs, screen: innerHeight }; })()`);
  assert.ok(short.stage > short.screen && short.tabs.every((top) => top >= short.stage - 6), `屏幕放不下一整本时索引贴不盖在纸上：${JSON.stringify(short)}`);

  // 7c. 翻页时，底下那页的胶带不画到空中那张纸上面（2026-12-06 站长真机录屏：第 9 页的字还盖在上面，第 10 页漫画的胶带已经压在字上；
  //     往回翻也一样）。胶带的 z-index 原来没圈在自己那页里：手机上书页和空中的纸是平着叠的，谁在上面只看 z-index，它就排到了后画的纸前面。
  //     量法：纸拖到一半停住，把底下那页的胶带藏掉，纸盖着的那一块不该跟着变。摊开的本子按远近分上下，本来不透，一并守住。
  //     纸弯着的地方条和条之间有一像素宽、很淡的缝（抗锯齿），底下的东西会透出一点，这不算：胶带真画在上面时那一块有一半以上的颜色都变了
  {
  const pixels = async (clip) => sharp(Buffer.from((await browser.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } })).result.data, "base64")).raw().toBuffer();
  // under：底下那页贴的图。返回空中有几张纸、图读好没有、胶带是不是整条在纸下面、藏掉胶带前后那一块有百分之几的颜色变了
  const through = async (under) => {
    const held = await browser.evaluate(`(() => {
      const print = document.querySelector(${JSON.stringify(under)}), box = print.getBoundingClientRect(), tape = getComputedStyle(print, "::before"), img = print.querySelector("img");
      const strips = [...document.querySelectorAll(".notebook-strip")].filter((strip) => strip.checkVisibility()).map((strip) => strip.getBoundingClientRect());
      const clip = { x: Math.round(box.x + parseFloat(tape.left)), y: Math.round(box.y + parseFloat(tape.top)), width: Math.round(parseFloat(tape.width)), height: Math.round(parseFloat(tape.height)) };
      return { clip, flying: document.querySelectorAll(".notebook-turning").length, ready: img.complete && img.naturalWidth > 0 && getComputedStyle(print).opacity === "1" && print.checkVisibility({ visibilityProperty: true }), covered: Math.min(...strips.map((r) => r.left)) < clip.x - 8 && Math.max(...strips.map((r) => r.right)) > clip.x + clip.width + 8 };
    })()`);
    const seen = await pixels(held.clip);
    await browser.evaluate(`document.head.append(Object.assign(document.createElement("style"), { id: "no-tape", textContent: ${JSON.stringify(`${under}::before { visibility: hidden }`)} }))`);
    const without = await pixels(held.clip);
    await browser.evaluate(`document.getElementById("no-tape").remove()`);
    return { flying: held.flying, ready: held.ready, covered: held.covered, changed: Math.round((1000 * seen.reduce((count, value, i) => count + (Math.abs(value - without[i]) > 8 ? 1 : 0), 0)) / seen.length) / 10 };
  };
  const hidden = (state) => state.flying === 1 && state.ready && state.covered && state.changed < 2;

  // 手机：停在贴着图那页的前一页，往后拖一点（前一页还盖着它）；翻过去再往回拖（前一页从书脊出来盖住它）
  await browser.setViewport(390, 844, 2);
  await browser.goto(`${base}/notebook?id=${comic.id}`, 2500);
  await sleep(800);
  const at = () => browser.evaluate(`Number(document.querySelector(".notebook-phone-page[data-page]:not([data-motion])").dataset.page)`);
  const next = () => browser.evaluate(`document.querySelector(".notebook-phone-tab:nth-child(3)").click()`);
  const taped = await browser.evaluate(`Math.min(...[...document.querySelectorAll(".notebook-phone-stage > .notebook-phone-page[data-page]")].filter((page) => Number(page.dataset.page) > ${await at()} && page.querySelector(".notebook-print")).map((page) => Number(page.dataset.page)))`);
  const phonePrint = `.notebook-phone-stage > .notebook-phone-page[data-page="${taped}"] .notebook-print`;
  while ((await at()) < taped - 1) { await next(); await sleep(1300); }
  await browser.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type, x) => browser.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: 620 }] });
  const drag = async (from, to) => {
    await touch("touchStart", from);
    for (let i = 1; i <= 8; i++) { await touch("touchMove", from + ((to - from) * i) / 8); await sleep(16); }
    await sleep(200);
  };
  await drag(330, 290);
  let leaf = await through(phonePrint);
  assert.ok(hidden(leaf), `手机往后翻：第 ${taped - 1} 页还盖着，第 ${taped} 页的胶带不透上来：${JSON.stringify(leaf)}`);
  await touch("touchEnd");
  await sleep(1300);
  await next();
  await sleep(1300);
  await drag(60, 330);
  leaf = await through(phonePrint);
  assert.ok(hidden(leaf), `手机往回翻：第 ${taped - 1} 页盖回来，第 ${taped} 页的胶带不透上来：${JSON.stringify(leaf)}`);
  await touch("touchEnd");
  await sleep(1300);
  await browser.send("Emulation.setTouchEmulationEnabled", { enabled: false });

  // 摊开的本子：翻到下一面右页贴着图的那一面，捏住右页边往里拖一点
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/notebook?id=${comic.id}`, 4500);
  const bookPrint = () => browser.evaluate(`(() => { const left = document.querySelector(".notebook-scene > .notebook-page[data-side=left]:not([data-motion])"), under = '.notebook-scene > .notebook-page[data-page="' + (Number(left.dataset.page) + 3) + '"] .notebook-print'; return document.querySelector(under) ? under : null; })()`);
  let under = await bookPrint();
  for (let i = 0; i < 6 && !under; i++) { await key("ArrowRight"); await sleep(1600); under = await bookPrint(); }
  assert.ok(under, "摊开的本子里有一面，它下一面的右页贴着图");
  const [px, py] = await browser.evaluate(`(() => { const r = document.querySelector('.notebook-grip[data-side="right"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * 0.8]; })()`);
  const pointer = (type, x, down) => browser.send("Input.dispatchMouseEvent", { type, x, y: py, button: down ? "left" : "none", buttons: down ? 1 : 0, clickCount: 1 });
  await pointer("mouseMoved", px);
  await sleep(700);
  await pointer("mousePressed", px, true);
  for (let i = 1; i <= 8; i++) { await pointer("mouseMoved", px - i * 15, true); await sleep(16); }
  await sleep(250);
  leaf = await through(under);
  assert.ok(hidden(leaf), `摊开的本子往后翻：右页还盖着，下一面右页的胶带不透上来：${JSON.stringify(leaf)}`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px - 120, y: py, button: "left", buttons: 0, clickCount: 1 });
  await pointer("mouseMoved", px - 500);
  await sleep(1600);
  }

  // 8. 外文页面：中文内容都标了语言
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/en/notebook`, 4000);
  assert.equal(await browser.evaluate(`[...document.querySelectorAll(".notebook-body, .notebook-tags, .notebook-contents span, .notebook-owner b")].every((el) => el.lang === "zh-CN")`), true, "中文内容标了 lang=zh-CN");
  // 英文的索引贴竖着也写得下：Contents 原来超出贴纸被下一张盖住，4-panel 折成两行跑到贴纸外
  const labels = await browser.evaluate(`[...document.querySelectorAll(".notebook-scene > nav > .notebook-tab")].map((tab) => {
    const range = document.createRange();
    range.selectNodeContents(tab);
    const [text, box] = [range.getBoundingClientRect(), tab.getBoundingClientRect()];
    return [tab.textContent, text.top >= box.top && text.bottom <= box.bottom && text.left >= box.left && text.right <= box.right];
  })`);
  assert.ok(labels.length > 1 && labels.every(([, fits]) => fits), `英文索引贴的字都在贴纸里：${JSON.stringify(labels)}`);

  assert.deepEqual(browser.errors, [], `页面报错：${browser.errors.join("\n")}`);
  console.log(`PASS 真的小本子：${entries.length} 条，自己翻开、翻页、目录、封面内侧、单条链接、四格不裁边、末页贴第一张图、长文字分页、手机一屏一页与手势翻页、减少动态效果、真实 404`);
} finally {
  await browser.close();
}
