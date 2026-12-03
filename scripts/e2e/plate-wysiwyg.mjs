// 浏览器回归测试：后台怎么编辑，前台读者就读到什么。同一份 Plate 文档，后台编辑器（Vite + PostCSS）和前台正文
// （调试页示例的 Plate 一栏）每个块、每段行内代码的字体、行高、间距、颜色必须一样，浅色深色各一遍。
// 只读，不登录不写库。先开 node scripts/dev.mjs --test --with-admin；WEB_URL、ADMIN_URL 可改地址。
import assert from "node:assert/strict";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { lexicalToPlate } from "../lib/lexical-to-plate.mjs";

const web = process.env.WEB_URL ?? "http://127.0.0.1:2523";
const admin = process.env.ADMIN_URL ?? "http://127.0.0.1:9529";
const { sample } = await import(new URL("../../apps/web/app/[locale]/debug/plate-migration/sample.ts", import.meta.url));
const { envelope } = lexicalToPlate(sample.content);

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

const browser = await openBrowser({ port: 9488 });
try {
  await browser.setViewport(1920, 991);
  for (const theme of ["light", "dark"]) {
    await browser.goto(`${web}/debug/plate-migration?sample=1`, 5000);
    await browser.evaluate(`document.documentElement.dataset.theme = "${theme}"`);
    await sleep(800); // 表格单元格的颜色有过渡
    const reader = await browser.evaluate(collect('[data-side="plate"]'));
    await browser.goto(`${admin}/test/plate-parity.html`, 5000);
    await browser.evaluate(`document.documentElement.classList.toggle("dark", ${theme === "dark"}), window.mountEditor(${JSON.stringify(envelope)}, "article"), 0`);
    await sleep(2500);
    const editor = await browser.evaluate(collect(".plate-editor"));
    const blocks = Object.keys(editor);
    assert.ok(blocks.length >= 15, `后台应渲染出整篇示例，只有 ${blocks.length} 块`);
    assert.deepEqual(Object.keys(reader).sort(), blocks.sort(), "前后台应有同样的块");
    const differences = blocks.flatMap((id) => Object.keys(editor[id]).filter((key) => !same(editor[id][key], reader[id][key])).map((key) => ({ theme, id, key, editor: editor[id][key], reader: reader[id][key] })));
    assert.deepEqual(differences, [], JSON.stringify(differences.slice(0, 5), null, 1));
    const prose = editor[blocks.find((id) => id.endsWith("editor-paragraph"))];
    assert.deepEqual([prose.fontSize, prose.lineHeight], ["16px", "28px"], "正文 16px / 28px");
  }
  console.log("PASS Admin 编辑器和前台正文逐块样式一致（浅色、深色）");
} finally {
  await browser.close();
}
