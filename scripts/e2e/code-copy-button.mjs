// 浏览器回归测试：Markdown 代码块的复制按钮与语言图标（2026-11-09 / 2026-11-10）。
// ① Markdown 文章的代码块有复制按钮，悬停后可见，深浅两种主题下各代码块样式一致，
//    点击后把代码写入剪贴板、按钮读屏文字变成“已复制”。用本地 Markdown 文章 zod（一段 TypeScript、一段没写语言）。
// ② 写了语言的 Markdown 代码块右下角显示语言图标（.code-lang）。
// 需要先运行 pnpm dev（默认 http://127.0.0.1:2323，可用 WEB_URL 覆盖）。
import assert from "node:assert/strict";
import { openBrowser, sleep } from "../headless-browser.mjs";

const base = process.env.WEB_URL ?? "http://127.0.0.1:2323";
const browser = await openBrowser({ port: 9481 });

async function looksOf(card, button) {
  const pick = `[...document.querySelectorAll(${JSON.stringify(card)})].filter((card) => card.checkVisibility() && getComputedStyle(card).pointerEvents !== "none")`;
  const count = await browser.evaluate(`${pick}.length`);
  const looks = [];
  for (let i = 0; i < count; i++) {
    const [x, y] = await browser.evaluate(`(() => {
      const card = ${pick}[${i}];
      card.scrollIntoView({ block: "center" });
      const r = card.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    })()`);
    await sleep(200);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(400);
    looks.push(await browser.evaluate(`(() => {
      const card = ${pick}[${i}];
      const button = card.querySelector(${JSON.stringify(button)});
      if (!button) return null;
      const style = getComputedStyle(button);
      const c = card.getBoundingClientRect(), b = button.getBoundingClientRect();
      return {
        look: [style.backgroundColor, style.borderColor, style.color].join(" | "),
        box: [Math.round(c.right - b.right), Math.round(b.top - c.top), Math.round(b.width), Math.round(b.height)].join(" "),
        opacity: style.opacity,
      };
    })()`));
  }
  return looks;
}

const settle = (selector) => browser.evaluate(`new Promise((done) => { const wait = () => document.querySelector(${JSON.stringify(selector)}) ? done() : setTimeout(wait, 100); wait(); })`);

try {
  await browser.setViewport(1920, 991);
  await browser.send("Browser.grantPermissions", { origin: new URL(base).origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });

  await browser.goto(`${base}/posts/study%26think/zod`);
  await settle(".article-body pre");
  await sleep(2000);
  for (const theme of ["dark", "light"]) {
    await browser.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    const looks = await looksOf(".article-body .code-frame", ".code-copy");
    assert.ok(looks.length >= 2, `Markdown 文章的代码块要包在带复制按钮的框里（找到 ${looks.length} 个）`);
    assert.ok(looks.every(Boolean), "每个 Markdown 代码块都有复制按钮（没写语言的也要有）");
    assert.ok(looks.every((l) => Number(l.opacity) > 0.9), `悬停后 Markdown 代码块的复制按钮要显示出来（${theme}）`);
    assert.equal(new Set(looks.map((l) => l.look)).size, 1, `同主题下各 Markdown 代码块复制按钮样式一致（${theme}）`);
  }

  const mdLangs = await browser.evaluate(`[...document.querySelectorAll(".article-body .code-frame")].filter((f) => f.checkVisibility()).map((f) => {
    const mark = f.querySelector(".code-lang");
    if (!mark) return { code: f.querySelector("pre")?.textContent.slice(0, 30), mark: null };
    const svg = mark.querySelector("svg");
    return { mark: svg?.innerHTML ?? mark.textContent };
  })`);
  const labelled = mdLangs.filter((l) => l.mark);
  assert.ok(labelled.length >= 1, `写了语言的 Markdown 代码块要在右下角显示语言（${JSON.stringify(mdLangs.map((l) => l.code))}）`);

  // 点第一个代码块的按钮：剪贴板里是这段代码，读屏文字变成“已复制”
  const target = await browser.evaluate(`(() => {
    const frame = [...document.querySelectorAll(".article-body .code-frame")].find((f) => f.checkVisibility());
    frame.scrollIntoView({ block: "center" });
    const b = frame.querySelector(".code-copy").getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, code: frame.querySelector("pre").textContent };
  })()`);
  await sleep(200);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x: target.x, y: target.y, button: "left", clickCount: 1 });
  await sleep(300);
  const after = await browser.evaluate(`(async () => ({ clipboard: await navigator.clipboard.readText(), label: [...document.querySelectorAll(".article-body .code-copy")].find((b) => b.checkVisibility()).getAttribute("aria-label") }))()`);
  assert.equal(after.clipboard, target.code.replace(/\n$/, ""), "复制到剪贴板的是这段代码");
  assert.equal(after.label, "已复制", "复制后按钮读屏文字变成“已复制”");

  console.log("PASS Markdown 代码块有复制按钮、点了复制成功，写了语言的代码块右下角显示语言图标");
} finally {
  browser.close();
}
