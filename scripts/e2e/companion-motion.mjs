// 浏览器回归测试：状态伴侣的过程帧（Sweep Round 1 的 BUG-01～07），全在调试页的单个预览实例上测，不读写 Core、不改日常库。
// ① BUG-01/02：往上让（抬高）260ms 内到位，落回原位仍慢慢跟着走；一下子挪很远时熄灯换位，挪动那一下看不见；
// ② BUG-02/06：文案垫底后，三套配色 × 深浅主题落在米色纸、纯白、纯黑上对比度都 ≥ 4.5；
// ③ BUG-03：鼠标点过小夜灯再移开，文案淡掉（键盘聚焦时仍显示）；
// ④ BUG-04：收起 / 展开时文案看得见的每一帧都不跳位置；
// ⑤ BUG-05：停手收尾时 data-state、文案、屏幕光跟着画面还是打字，换图那一刻才一起换；
// ⑥ BUG-07：英文页面读屏标签用半角冒号加空格，调试面板的读屏回显也一样（NEW-BUG-02）；
// ⑦ NEW-BUG-01：悬停着连点小夜灯，文案半路不闪；
// ⑧ 桌面常驻展开：鼠标在她身上时人物淡开、人物和文案点击穿透，鼠标在小夜灯上时清晰并显示文案（宿主里的真实指针判断在 companion.mjs 测）。
// 需先开本地 dev，并已跑过 node scripts/prepare-companion-assets.mjs（调试页读本机图集）。用法：node scripts/e2e/companion-motion.mjs
import assert from "node:assert/strict";
import { openBrowser, sleep } from "../headless-browser.mjs";

const base = (process.env.WEB_URL ?? "http://127.0.0.1:2323").replace(/\/$/, "");
const browser = await openBrowser({ port: 9481 });

const waitFor = async (expression, message, timeout = 15000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await browser.evaluate(`Boolean(${expression})`).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`等待超时：${message}`);
};
const mouse = (type, x, y) => browser.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
const click = async (x, y) => {
  await mouse("mouseMoved", x, y);
  await mouse("mousePressed", x, y);
  await mouse("mouseReleased", x, y);
};
const press = (selector, text) =>
  browser.evaluate(`[...document.querySelectorAll('#debug-companion ${selector} button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
const setPressed = async (text, on) => {
  const pressed = await browser.evaluate(`[...document.querySelectorAll("#debug-companion button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).getAttribute("aria-pressed") === "true"`);
  if (pressed !== on) await press("", text);
};
const lampCenter = () =>
  browser.evaluate(`(() => { const r = document.querySelector("#debug-companion .companion-lamp").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const sayOpacity = () => browser.evaluate(`Number(getComputedStyle(document.querySelector("#debug-companion .companion-say")).opacity)`);
// translate 属性不进 transform，按 getComputedStyle(el).translate 读第二个长度
const readTranslateY = `(() => { const t = getComputedStyle(document.querySelector("#debug-companion .companion")).translate; const parts = t === "none" ? [] : t.split(" "); return parts.length > 1 ? parseFloat(parts[1]) : 0; })()`;
// 每个 BUG 一段，失败了记下来接着测下一段，最后一起报（改回旧代码跑一次能看到每段各自抓到问题）
const failures = [];
const section = async (name, fn) => {
  try {
    await fn();
  } catch (error) {
    failures.push(`${name}：${error.message}`);
  }
};
const summary = {};

try {
  await browser.setViewport(1440, 900);

  // ⑥ BUG-07：英文页面
  await browser.goto(`${base}/en/debug#debug-companion`, 3000);
  await waitFor(`document.querySelector("#debug-companion .companion")?.checkVisibility()`, "/en/debug 应渲染伴侣");
  await section("BUG-07", async () => {
    const enLabel = await browser.evaluate(`document.querySelector("#debug-companion .companion").getAttribute("aria-label")`);
    assert.ok(enLabel.length > 0, "防假绿：/en 伴侣应有 aria-label");
    if (/^[A-Za-z]/.test(enLabel)) assert.match(enLabel, /^[^：]+: \S/, `英文读屏标签应为半角冒号加空格（实测 ${enLabel}）`);
    else assert.ok(enLabel.includes("："), `区域名退回中文时应保留全角冒号（实测 ${enLabel}）`);
    // NEW-BUG-02：调试面板“读屏”一行回显的就是这串标签
    const readout = await browser.evaluate(`document.querySelector("#debug-companion .companion-preview-readout dd").textContent`);
    assert.equal(readout, enLabel, `调试面板读屏回显应与 aria-label 一致（实测 ${readout}）`);
  });
  await browser.goto(`${base}/debug#debug-companion`, 3000);
  await waitFor(`document.querySelector("#debug-companion .companion")?.checkVisibility()`, "/debug 应渲染伴侣");
  await section("BUG-07 中文", async () => {
    const zhLabel = await browser.evaluate(`document.querySelector("#debug-companion .companion").getAttribute("aria-label")`);
    assert.match(zhLabel, /^站长状态伴侣：/, `中文读屏标签保留全角冒号（实测 ${zhLabel}）`);
  });
  await waitFor(`getComputedStyle(document.querySelector("#debug-companion .companion-layer.is-front")).backgroundImage.includes("url(")`, "调试页应读到本机图集（先跑 prepare-companion-assets）");
  await browser.evaluate(`document.querySelector("#debug-companion").scrollIntoView({ block: "start" })`);
  await sleep(300);

  // ⑤ BUG-05：打字中点 thinking，收尾期间画面、data-state、屏幕光一致
  await section("BUG-05", async () => {
    await setPressed("文案常显", true);
    await press('[aria-label="状态"]', "typing");
    await browser.evaluate(`(() => { const input = document.querySelector('#debug-companion input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "6"); input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(1200);
    const tail = await browser.evaluate(`(async () => {
      const root = document.querySelector("#debug-companion .companion");
      const sheetOf = () => getComputedStyle(root.querySelector(".companion-layer.is-front")).getPropertyValue("--companion-sheet");
      [...document.querySelectorAll('#debug-companion [aria-label="状态"] button')].find((b) => b.textContent.trim() === "thinking").click();
      const samples = [];
      const start = performance.now();
      while (performance.now() - start < 700) {
        await new Promise((r) => requestAnimationFrame(r));
        samples.push({ state: root.dataset.state, key: root.dataset.key, sheet: sheetOf(), label: root.getAttribute("aria-label"), lit: Number(root.style.getPropertyValue("--companion-lit")) });
      }
      return samples;
    })()`);
    const inTail = tail.filter((s) => s.label.includes("思索中") && s.state === "typing");
    assert.ok(inTail.length >= 2, `防假绿：点 thinking 后应先有停手收尾（画面仍是 typing），实测收尾帧 ${inTail.length}`);
    summary.tailFrames = inTail.length;
    for (const s of tail) {
      assert.ok(s.sheet.includes(s.state), `收尾期间 data-state 必须和画面上的图集一致（${s.state} vs ${s.sheet}）`);
      assert.equal(s.key, s.state, "typing / thinking 的 data-key 与 data-state 相同");
    }
    assert.ok(inTail.every((s) => s.lit >= 0.4), `收尾期间屏幕光应保持打字亮度（实测 ${inTail.map((s) => s.lit).join(",")}）`);
    assert.equal(tail.at(-1).state, "thinking", "收尾结束后切到 thinking");
    assert.ok(Math.abs(tail.at(-1).lit - 0.22) < 0.01, `切到 thinking 后屏幕光为 0.22（实测 ${tail.at(-1).lit}）`);
  });

  // ③ BUG-03：鼠标点过小夜灯再移开，文案淡掉；键盘聚焦仍显示
  await section("BUG-03", async () => {
    await setPressed("文案常显", false);
    await press('[aria-label="形态"]', "展开");
    await sleep(700);
    const lamp = await lampCenter();
    await click(lamp.x, lamp.y);
    await sleep(150);
    await mouse("mouseMoved", 20, 20);
    await sleep(700);
    assert.equal(await browser.evaluate(`document.activeElement === document.querySelector("#debug-companion .companion-lamp")`), true, "防假绿：鼠标点过后焦点留在小夜灯上");
    assert.equal(await sayOpacity(), 0, "鼠标点过小夜灯并移开后，文案必须淡掉");
    await browser.evaluate(`document.querySelector("#debug-companion .companion-lamp").blur()`);
    await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await browser.evaluate(`document.querySelector("#debug-companion .companion-lamp").focus({ focusVisible: true })`);
    await sleep(500);
    assert.equal(await sayOpacity(), 1, "键盘聚焦小夜灯时文案应显示");
    await browser.evaluate(`document.activeElement.blur()`);
    await press('[aria-label="形态"]', "展开");
    await sleep(700);
  });

  // ④ BUG-04：悬停在小夜灯上点收起、再点展开，看得见的帧里文案不跳
  await section("BUG-04", async () => {
    for (const step of ["收起", "展开"]) {
      const lamp = await lampCenter();
      await mouse("mouseMoved", lamp.x, lamp.y);
      await sleep(400);
      assert.equal(await sayOpacity(), 1, `防假绿：${step}前悬停时文案可见`);
      const frames = await browser.evaluate(`(async () => {
        const say = document.querySelector("#debug-companion .companion-say");
        const out = [];
        const start = performance.now();
        const sample = () => { const r = say.getBoundingClientRect(); out.push({ t: performance.now() - start, bottom: r.bottom, opacity: Number(getComputedStyle(say).opacity) }); };
        sample();
        document.querySelector("#debug-companion .companion-lamp").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        while (performance.now() - start < 600) { await new Promise((r) => requestAnimationFrame(r)); sample(); }
        return out;
      })()`);
      const moved = Math.abs(frames.at(-1).bottom - frames[0].bottom);
      assert.ok(moved > 40, `防假绿：${step}后文案应换到新位置（实测挪了 ${moved.toFixed(1)}px）`);
      for (let i = 1; i < frames.length; i++) {
        const [a, b] = [frames[i - 1], frames[i]];
        if (Math.min(a.opacity, b.opacity) < 0.05) continue;
        assert.ok(Math.abs(b.bottom - a.bottom) <= 2, `${step}时文案在看得见的时候跳了 ${(b.bottom - a.bottom).toFixed(1)}px（t=${b.t.toFixed(0)}ms，透明度 ${b.opacity.toFixed(2)}）`);
      }
      assert.equal(frames.at(-1).opacity, 1, `${step}后仍在悬停，文案应在新位置重新出现`);
    }
    await mouse("mouseMoved", 20, 20);
  });

  // NEW-BUG-01：悬停着 150ms 一下连点三次小夜灯，最后一下之后 300ms 内文案一直是熄的，半路不闪
  await section("NEW-BUG-01", async () => {
    const lamp = await lampCenter();
    await mouse("mouseMoved", lamp.x, lamp.y);
    await sleep(400);
    assert.equal(await sayOpacity(), 1, "防假绿：连点前悬停时文案可见");
    const peak = await browser.evaluate(`(async () => {
      const say = document.querySelector("#debug-companion .companion-say");
      const button = document.querySelector("#debug-companion .companion-lamp");
      let max = 0;
      const start = performance.now();
      let clicks = 0;
      let last = Infinity;
      while (performance.now() < last + 300) {
        if (clicks < 3 && performance.now() - start >= clicks * 150) {
          button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          clicks += 1;
          if (clicks === 3) last = performance.now();
        }
        await new Promise((r) => requestAnimationFrame(r));
        max = Math.max(max, Number(getComputedStyle(say).opacity));
      }
      return { max, clicks };
    })()`);
    assert.equal(peak.clicks, 3, "防假绿：应连点三次");
    assert.ok(peak.max < 0.05, `连点小夜灯时文案半路闪现（最大透明度 ${peak.max.toFixed(2)}）`);
    await sleep(600);
    assert.equal(await sayOpacity(), 1, "连点停下后仍在悬停，文案应重新出现");
    await mouse("mouseMoved", 20, 20);
    await press('[aria-label="形态"]', "展开");
    await sleep(700);
  });

  // ① BUG-01/02：抬高快、落回慢（调试页“模拟阅读工具条”抬升 62px：滑上去让开，收起来时慢慢跟着落回）
  await section("BUG-01", async () => {
    const tools = `[...document.querySelectorAll("#debug-companion button")].find((b) => b.textContent.trim().startsWith("模拟阅读工具条")).click()`;
    const travel = async () => {
      await browser.evaluate(tools);
      return browser.evaluate(`(async () => {
        const read = () => ${readTranslateY};
        const out = [];
        const start = performance.now();
        while (performance.now() - start < 800) { await new Promise((r) => requestAnimationFrame(r)); out.push({ t: performance.now() - start, y: read() }); }
        return out;
      })()`);
    };
    const up = await travel();
    const upEnd = up.at(-1).y;
    const upDone = up.find((f) => Math.abs(f.y - upEnd) < 0.5).t;
    assert.ok(up[0].y - upEnd > 40, `防假绿：工具条出现时应往上抬 62px（实测 ${up[0].y} → ${upEnd}）`);
    assert.ok(upDone <= 260, `往上让应在 260ms 内到位（实测 ${upDone.toFixed(0)}ms）`);
    const down = await travel();
    const downEnd = down.at(-1).y;
    const downDone = down.find((f) => Math.abs(f.y - downEnd) < 0.5).t;
    assert.ok(downDone > 300, `落回原位应慢慢跟着走，不要和往上让一样快（实测 ${downDone.toFixed(0)}ms）`);
    Object.assign(summary, { riseMs: Math.round(upDone), fallMs: Math.round(downDone) });
    await sleep(500);
  });

  // ⑧ 桌面常驻展开时，鼠标在她身上会淡开让路（180ms），人物和文案都不接鼠标；鼠标在小夜灯上时清晰、显示文案
  await section("让路", async () => {
    const yieldToggle = `[...document.querySelectorAll("#debug-companion button")].find((b) => b.textContent.trim().startsWith("模拟鼠标在她身上")).click()`;
    const figureOpacity = `Number(getComputedStyle(document.querySelector("#debug-companion .companion-figure")).opacity)`;
    assert.equal(await browser.evaluate(figureOpacity), 1, "防假绿：平时人物不透明");
    await browser.evaluate(yieldToggle);
    await sleep(400);
    const faded = await browser.evaluate(figureOpacity);
    assert.ok(faded >= 0.15 && faded <= 0.25, `鼠标在她身上时人物应淡到 0.2 左右（实测 ${faded}）`);
    const events = await browser.evaluate(`["companion-scene", "companion-figure", "companion-say"].map((c) => getComputedStyle(document.querySelector("#debug-companion ." + c)).pointerEvents)`);
    assert.deepEqual(events, ["none", "none", "none"], `人物和文案都不接鼠标（点击穿透），实测 ${events}`);
    await browser.evaluate(yieldToggle);
    await sleep(400);
    assert.equal(await browser.evaluate(figureOpacity), 1, "移开后人物恢复");
    const lamp = await lampCenter();
    await mouse("mouseMoved", lamp.x, lamp.y);
    await sleep(400);
    assert.equal(await sayOpacity(), 1, "鼠标在小夜灯上时文案显示");
    assert.equal(await browser.evaluate(figureOpacity), 1, "鼠标在小夜灯上时人物保持清晰");
    await mouse("mouseMoved", 20, 20);
    await sleep(300);
  });

  // ① BUG-01：一下子抬很高（模拟手机一言底部弹卡 160px）时熄灯换位：挪动的那一下看不见，弹出、收起都一样
  await section("BUG-01 熄灯换位", async () => {
    await press('[aria-label="形态"]', "收起小夜灯");
    await sleep(700);
    const hops = [];
    for (const step of ["弹卡", "收卡"]) {
      const frames = await browser.evaluate(`(async () => {
        const root = document.querySelector("#debug-companion .companion");
        const read = () => ${readTranslateY};
        const out = [{ t: 0, y: read(), opacity: 1 }];
        [...document.querySelectorAll("#debug-companion button")].find((b) => b.textContent.trim().startsWith("模拟底部弹卡")).click();
        const start = performance.now();
        while (performance.now() - start < 600) { await new Promise((r) => requestAnimationFrame(r)); out.push({ t: performance.now() - start, y: read(), opacity: Number(getComputedStyle(root).opacity) }); }
        return out;
      })()`);
      const [from, to] = [frames[0].y, frames.at(-1).y];
      assert.ok(Math.abs(to - from) > 120, `防假绿：${step}应挪 160px（实测 ${from} → ${to}）`);
      const away = frames.filter((f) => Math.abs(f.y - from) > 1);
      assert.ok(away.length > 0 && away.every((f) => Math.abs(f.y - to) <= 1), `${step}不应滑过去（中途有位置 ${away.map((f) => f.y.toFixed(0)).join(",")}）`);
      assert.ok(away[0].opacity < 0.05, `${step}跳过去的那一帧小夜灯应是熄的（实测透明度 ${away[0].opacity.toFixed(2)}）`);
      assert.equal(frames.at(-1).opacity, 1, `${step}后小夜灯重新亮起`);
      hops.push(Math.round(frames.find((f) => f.opacity === 1 && f.t > away[0].t)?.t ?? -1));
    }
    summary.hopRelitMs = hops;
  });

  // ② BUG-02/06：文案垫底的对比度（三套配色 × 深浅主题 × 米色纸 / 纯白 / 纯黑）
  await section("BUG-02/06", async () => {
    const contrast = await browser.evaluate(`(() => {
      const say = document.querySelector("#debug-companion .companion-say");
      const html = document.documentElement;
      const parse = (value) => {
        const srgb = value.match(/color\\(srgb ([\\d.e-]+) ([\\d.e-]+) ([\\d.e-]+)(?: \\/ ([\\d.e-]+))?\\)/);
        if (srgb) return { r: +srgb[1] * 255, g: +srgb[2] * 255, b: +srgb[3] * 255, a: srgb[4] === undefined ? 1 : +srgb[4] };
        const rgb = value.match(/rgba?\\(([\\d.]+),? ([\\d.]+),? ([\\d.]+)(?:,? \\/? ?([\\d.]+))?\\)/);
        if (rgb) return { r: +rgb[1], g: +rgb[2], b: +rgb[3], a: rgb[4] === undefined ? 1 : +rgb[4] };
        throw new Error("看不懂的颜色：" + value);
      };
      const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a) });
      const lum = ({ r, g, b }) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const backdrops = { paper: { r: 232, g: 223, b: 208 }, white: { r: 255, g: 255, b: 255 }, black: { r: 0, g: 0, b: 0 } };
      const before = { theme: html.dataset.theme, palette: html.dataset.palette };
      const out = [];
      for (const palette of ["night", "galaxy", "ink"]) for (const theme of ["dark", "light"]) {
        html.dataset.theme = theme;
        if (palette === "night") delete html.dataset.palette; else html.dataset.palette = palette;
        const style = getComputedStyle(say);
        const pill = parse(style.backgroundColor);
        const text = parse(style.color);
        for (const [name, under] of Object.entries(backdrops)) out.push({ palette, theme, under: name, pillAlpha: pill.a, ratio: ratio(over(text, over(pill, under)), over(pill, under)) });
      }
      html.dataset.theme = before.theme;
      if (before.palette) html.dataset.palette = before.palette; else delete html.dataset.palette;
      return out;
    })()`);
    summary.minContrast = +Math.min(...contrast.map((c) => c.ratio)).toFixed(2);
  for (const c of contrast) {
      assert.ok(c.pillAlpha > 0.5, `${c.palette} ${c.theme} 文案应有垫底（实测透明度 ${c.pillAlpha}）`);
      assert.ok(c.ratio >= 4.5, `${c.palette} ${c.theme} 文案落在${c.under}上对比度 ${c.ratio.toFixed(2)} < 4.5`);
    }
  });

  if (browser.errors.length) failures.push(`页面报错：${browser.errors.join("\n")}`);
  assert.deepEqual(failures, [], `伴侣过程帧回归失败 ${failures.length} 项：\n${failures.join("\n")}`);
  console.log(`PASS companion motion: ${JSON.stringify(summary)}`);
} finally {
  await browser.close();
}
