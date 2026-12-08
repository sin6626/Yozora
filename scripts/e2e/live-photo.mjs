// 浏览器回归测试：/debug/suzuri 静态渲染里的实况照片长按播放、松手恢复封面（无写库、无网络依赖）。
// 完整 Plate 实况图（含静音/下载/灯光）回归见 scripts/e2e/plate-content.mjs。
import assert from "node:assert/strict";
import { openBrowser, sleep } from "../headless-browser.mjs";

const web = process.env.WEB_URL ?? "http://127.0.0.1:2323";
const browser = await openBrowser({
  port: 9479,
  args: ["--renderer-process-limit=2"],
});
const { evaluate, send } = browser;

async function wait(js, description) {
  for (let i = 0; i < 160; i++) {
    if (await evaluate(`Boolean(${js})`).catch(() => false)) return;
    await sleep(125);
  }
  throw Error(`${description}: ${await evaluate("document.body.innerText.slice(-400)")}`);
}

try {
  await browser.setViewport(1360, 900);
  await browser.goto(`${web}/debug/suzuri`, 300);
  await wait("document.querySelector('.suzuri-live img')?.complete && document.querySelector('.suzuri-live img')?.naturalWidth > 0", "live photo cover loaded");
  await evaluate("document.querySelector('.suzuri-live').scrollIntoView({block:'center',behavior:'instant'})");
  const { x, y } = await evaluate("(()=>{const r=document.querySelector('.suzuri-live img').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x, y });
  await wait("Array.from(document.querySelectorAll('.suzuri-live video')).some(v=>!v.paused && v.currentTime>0)", "hold did not play live photo video");
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x, y });
  await wait("Array.from(document.querySelectorAll('.suzuri-live video')).every(v=>v.paused)", "release did not pause live photo video");
  assert.deepEqual(browser.errors, [], `页面报错：${browser.errors.join("\n")}`);
  console.log("PASS: /debug/suzuri live photo hold/release playback");
} finally {
  await browser.close();
}
