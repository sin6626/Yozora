// 浏览器回归测试：全站右下角状态伴侣（方向 C 小夜灯，components/companion.tsx + companion-host.tsx）。
// 覆盖 Advisor E3 全部防假绿断言：
// ① 开源默认关闭（无论日常库原本是否存在或已配 theme/yozora.companion，均实测无配置态零渲染、零图集请求）；
// ② 临时写入本地 theme/yozora.companion（指向 /api/debug/companion/<hash>.webp），支持原 snippet 存在/不存在双分支，
//    finally 最先独立还原日常库并校验 SHA-256（或删净临时新建），同时注册 SIGINT/SIGTERM 幂等兜底；
// ③ 拦截 /fn/ps/update + fakeSocket 隔离本机实时上报；肯定前置断言、HTTP 200 与像素非空、TreeWalker 全文本与全属性隐私零泄露（含 cps 数字）、B7 听歌仅叠 idle；
// ④ /debug 无全局宿主，12 cps / 1 cps 2 秒步进比 >= 2，idle 5 秒内伴侣 rAF 为 0（先有 typing rAF 肯定断言防假绿）；
// ⑤ 摆放与避让（站长 2026-12-11 定：桌面端 >= 640px 一直完整坐在右下角，只有访客点小夜灯才收起；人物和文案点击穿透，
//    鼠标移到她身上时淡开让路；手机仍默认收起成小夜灯）：
//    首页 1920/1440/1280 首屏不压内容、滚到两栏和页脚仍展开，390 默认收起；
//    文章 1920(⌘K 层级)/1440(鼠标移上淡开、移到小夜灯清晰)/1280(工具条 12±1px 滚收滚放)/1024/768/390、
//    /notebook 1920/1440/1280 展开且点击穿透、390(滑进空档不压页码 + 临时探头)/360 与 /en/notebook 390(退回页码上沿 + lang="zh-CN")、
//    /says 1920/1440 展开、390 深浅双主题（手机点星弹卡抬升 12±1px + Esc 回落）、
//    手机 390 默认收起零图集请求与滚底不压页脚、prefers-reduced-motion、/?swarm 隐藏；
// ⑥ View Transition 换页中途亮度 >= 85%；pre-ready 阶段 hold 503 不闪 sleep 且落定后稳态 sleep 无未捕获异常；GET 1→2 次。
// 需先开本地 dev（建议 KUONSHIN_LOCAL_DIR="$(cd ../KuonShin && pwd)" node scripts/dev.mjs）。用法：pnpm e2e:companion
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { coreUrl } from "../lib/core-url.mjs";
import { fakeSocket } from "./helpers.mjs";

const base = (process.env.WEB_URL ?? "http://127.0.0.1:2323").replace(/\/$/, "");
const manifestPath = path.resolve(".local/companion-assets/manifest.json");
assert.ok(existsSync(manifestPath), "缺少 .local/companion-assets/manifest.json，请先跑 node scripts/prepare-companion-assets.mjs");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const testCompanion = Object.fromEntries(
  ["typing", "idle", "thinking", "sleep"].map((id) => {
    const file = manifest?.states?.[id]?.file;
    assert.ok(typeof file === "string" && file.endsWith(".webp"), `manifest 缺少 ${id} 图集`);
    return [id, `/api/debug/companion/${file}`];
  }),
);

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const local = JSON.parse(readFileSync(".local/publish.json", "utf8")).local;
const coreRequest = async (pathname, init = {}) => {
  const response = await fetch(coreUrl(local.api, pathname), {
    ...init,
    headers: { "x-api-key": local.token, "content-type": "application/json", ...init.headers },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${pathname}：HTTP ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

const snippetIdOf = (item) => item?.id ?? item?._id ?? null;
const readSnippet = async () => ((await coreRequest("/snippets/group/theme")).data ?? []).find((item) => item.name === "yozora") ?? null;

const originalSnippet = await readSnippet();
const hadOriginalSnippet = Boolean(originalSnippet);
const originalRaw = originalSnippet?.raw ?? null;
const originalSha = originalRaw !== null ? sha256(originalRaw) : null;
const originalJson = originalRaw !== null ? JSON.parse(originalRaw) : {};

let activeSnippetId = snippetIdOf(originalSnippet);
let snippetMutated = false;

const writeSnippetRaw = async (raw) => {
  const current = await readSnippet();
  const currentId = snippetIdOf(current);
  if (current && currentId) {
    await coreRequest(`/snippets/${currentId}`, {
      method: "PUT",
      body: JSON.stringify({
        type: current.type ?? "json",
        reference: current.reference ?? "theme",
        name: current.name ?? "yozora",
        private: current.private ?? false,
        comment: current.comment ?? "",
        raw,
        baseRaw: current.raw,
      }),
    });
    activeSnippetId = currentId;
  } else {
    const created = await coreRequest("/snippets", {
      method: "POST",
      body: JSON.stringify({
        type: "json",
        reference: "theme",
        name: "yozora",
        private: false,
        comment: "e2e companion temporary snippet",
        raw,
      }),
    });
    activeSnippetId = snippetIdOf(created?.data ?? created) ?? snippetIdOf(await readSnippet());
  }
  snippetMutated = true;
};

let browser = null;
let cleanupPromise = null;

const restoreSnippet = async () => {
  if (!snippetMutated) return;
  if (hadOriginalSnippet) {
    const current = await readSnippet();
    const currentId = snippetIdOf(current) ?? activeSnippetId;
    if (current && current.raw !== originalRaw) {
      await coreRequest(`/snippets/${currentId}`, {
        method: "PUT",
        body: JSON.stringify({
          type: originalSnippet.type,
          reference: originalSnippet.reference,
          name: originalSnippet.name,
          private: originalSnippet.private,
          comment: originalSnippet.comment,
          raw: originalRaw,
          baseRaw: current.raw,
        }),
      });
    } else if (!current) {
      await coreRequest("/snippets", {
        method: "POST",
        body: JSON.stringify({
          type: originalSnippet.type,
          reference: originalSnippet.reference,
          name: originalSnippet.name,
          private: originalSnippet.private,
          comment: originalSnippet.comment,
          raw: originalRaw,
        }),
      });
    }
    const verified = await readSnippet();
    if (!verified || sha256(verified.raw) !== originalSha) {
      throw new Error(`theme/yozora 还原后 SHA-256 校验不一致（期望 ${originalSha}，实际 ${verified ? sha256(verified.raw) : "missing"}）`);
    }
  } else {
    const current = await readSnippet();
    const currentId = snippetIdOf(current) ?? activeSnippetId;
    if (current && currentId) {
      await coreRequest(`/snippets/${currentId}`, { method: "DELETE" });
    }
    const verified = await readSnippet();
    if (verified) {
      throw new Error("theme/yozora 原本不存在，清理删除后仍残留");
    }
  }
  snippetMutated = false;
};

// finally 与信号钩子共用幂等清理：必须最先独立还原日常库，绝不被 browser.close() 异常阻断
const cleanup = () => {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    let restoreError = null;
    try {
      await restoreSnippet();
    } catch (error) {
      restoreError = error;
    }
    try {
      await browser?.close();
    } catch {}
    if (restoreError) throw restoreError;
  })();
  return cleanupPromise;
};

const onSignal = (signal) => {
  const code = signal === "SIGINT" ? 130 : 143;
  void cleanup()
    .catch((error) => {
      console.error(error);
    })
    .finally(() => {
      process.exit(code);
    });
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);

const rafProbe = `{
  const origRaf = window.requestAnimationFrame.bind(window);
  window.__companionRaf = 0;
  window.requestAnimationFrame = function (cb) {
    const src = typeof cb === "function" ? Function.prototype.toString.call(cb) : "";
    const stack = new Error().stack || "";
    if (/cpsToFrameMs|STOP_TAIL_MS|dataset\\.flick|companion\\.tsx|SpritePlayer/.test(src + "\\n" + stack)) {
      window.__companionRaf += 1;
    }
    return origRaf(cb);
  };
}`;

const rectOverlap = (a, b, pad = 0) =>
  !(a.right <= b.left + pad || b.right <= a.left + pad || a.bottom <= b.top + pad || b.bottom <= a.top + pad);

const exceptions = [];
// React 的 flushSync 打断视图过渡时只给 console.warn（“A flushSync update cancelled a View Transition…”），收 error 收不到
const transitionWarnings = [];
const sheetResponses = [];
let psGetCount = 0;
let psStatus = 200;
let psHoldPromise = null;
let psPausedHit = false;
let psPayload = {
  processInfo: { name: "Google Chrome" },
  mediaInfo: { title: "SecretSongTitle", artist: "SecretArtist" },
  typingInfo: null,
};

const waitFor = async (expression, message, timeout = 9000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await browser.evaluate(expression)) return;
    await sleep(100);
  }
  assert.fail(message);
};

const screenshot = async () => (await browser.send("Page.captureScreenshot", { format: "png" })).result.data;

const analyzeRect = (png, rect) =>
  browser.evaluate(`(async () => {
    const image = new Image();
    image.src = "data:image/png;base64,${png}";
    await image.decode();
    const w = Math.max(1, Math.ceil(${rect.width}));
    const h = Math.max(1, Math.ceil(${rect.height}));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, ${rect.x}, ${rect.y}, ${rect.width}, ${rect.height}, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const r0 = data[0], g0 = data[1], b0 = data[2];
    let maxLum = 0;
    let nonBg = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (lum > maxLum) maxLum = lum;
      if (Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0) > 18) nonBg++;
    }
    return { maxLum: Math.round(maxLum), nonBg };
  })()`);

const companionSnapshot = () =>
  browser.evaluate(`(() => {
    const host = document.querySelector(".companion-host");
    const root = host?.querySelector(".companion");
    if (!host || !root) return null;
    const lamp = root.querySelector(".companion-lamp");
    const scene = root.querySelector(".companion-scene");
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.x, y: r.y };
    };
    const textNodes = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node.nodeValue || "").trim();
      if (value) textNodes.push(value);
    }
    const visibleAttrs = [];
    const allAttrs = [];
    for (const el of [host, ...host.querySelectorAll("*")]) {
      for (const a of el.attributes) {
        allAttrs.push(a.name + "=" + a.value);
        if (a.name === "aria-label" || a.name === "title" || a.name.startsWith("data-")) {
          visibleAttrs.push(a.name + "=" + a.value);
        }
      }
      const bg = getComputedStyle(el).backgroundImage;
      if (bg && bg !== "none") allAttrs.push("bg=" + bg);
    }
    return {
      visible: root.checkVisibility(),
      hostVisibility: getComputedStyle(host).visibility,
      swarmIgnore: host.hasAttribute("data-swarm-ignore"),
      noWell: host.hasAttribute("data-no-well") && root.hasAttribute("data-no-well"),
      state: root.dataset.state,
      key: root.dataset.key,
      collapsed: root.hasAttribute("data-collapsed"),
      peek: root.hasAttribute("data-peek"),
      nest: root.hasAttribute("data-nest"),
      reduced: root.hasAttribute("data-reduced"),
      viewport: { width: document.documentElement.clientWidth, height: window.innerHeight },
      lamp: box(lamp),
      scene: box(scene),
      textNodes,
      visibleAttrs,
      dump: textNodes.join(" ") + " " + allAttrs.join(" "),
    };
  })()`);

const pressKey = async (key, code = key, keyCode = 0, modifiers = 0) => {
  for (const type of ["keyDown", "keyUp"]) {
    await browser.send("Input.dispatchKeyEvent", { type, modifiers, key, code, windowsVirtualKeyCode: keyCode });
  }
  await sleep(300);
};

const clickPoint = async (x, y) => {
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await sleep(450);
};

// 桌面端（>= 640px）一直完整坐在右下角：灯 32px、画出角色；人物不接鼠标，她身后那一点点到的是页面而不是伴侣
const checkDesktopPresent = async (label) => {
  const snap = await companionSnapshot();
  assert.ok(snap.visible && !snap.collapsed, `${label} 桌面端应完整展开（实测 collapsed=${snap.collapsed}）`);
  assert.ok(Math.abs(snap.lamp.width - 32) <= 1, `${label} 灯宽应为 32±1px（实测 ${snap.lamp.width.toFixed(1)}）`);
  assert.ok(snap.scene.width >= 100, `防假绿：${label} 应画出角色（实测宽 ${snap.scene.width.toFixed(1)}）`);
  const through = await browser.evaluate(`(() => { const r = document.querySelector(".companion-host .companion-scene").getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !el?.closest(".companion-host"); })()`);
  assert.equal(through, true, `${label} 人物不接鼠标，点击应穿透到她身后`);
  return snap;
};

// 真实鼠标：移到她身上淡开让路，移到小夜灯上清晰并显示文案，移开恢复
const checkYield = async (label) => {
  const pos = await browser.evaluate(`(() => { const c = document.querySelector(".companion-host .companion"); const s = c.querySelector(".companion-scene").getBoundingClientRect(); const l = c.querySelector(".companion-lamp").getBoundingClientRect(); return { scene: { x: s.left + s.width / 2, y: s.top + s.height / 2 }, lamp: { x: l.left + l.width / 2, y: l.top + l.height / 2 } }; })()`);
  const read = `(() => { const c = document.querySelector(".companion-host .companion"); return { yielding: c.hasAttribute("data-yield"), figure: Number(getComputedStyle(c.querySelector(".companion-figure")).opacity), say: Number(getComputedStyle(c.querySelector(".companion-say")).opacity) }; })()`;
  const moveTo = (x, y) => browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await moveTo(pos.scene.x, pos.scene.y);
  await sleep(400);
  const over = await browser.evaluate(read);
  assert.ok(over.yielding && over.figure <= 0.25, `${label} 鼠标在她身上应淡开让路：${JSON.stringify(over)}`);
  await moveTo(pos.lamp.x, pos.lamp.y);
  await sleep(400);
  const onLamp = await browser.evaluate(read);
  assert.ok(!onLamp.yielding && onLamp.figure === 1 && onLamp.say === 1, `${label} 鼠标在小夜灯上应清晰并显示文案：${JSON.stringify(onLamp)}`);
  await moveTo(5, 5);
  await sleep(400);
  const away = await browser.evaluate(read);
  assert.ok(!away.yielding && away.figure === 1, `${label} 鼠标移开应恢复：${JSON.stringify(away)}`);
};

const checkFooterClearance = async (label) => {
  await browser.evaluate(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await sleep(500);
  const footerCheck = await browser.evaluate(`(() => {
    const lamp = document.querySelector(".companion-host .companion-lamp").getBoundingClientRect();
    const links = [...document.querySelectorAll(".site-footer a")].filter((a) => a.checkVisibility()).map((a) => a.getBoundingClientRect());
    const hitLink = links.some((r) => !(lamp.right <= r.left || r.right <= lamp.left || lamp.bottom <= r.top || r.bottom <= lamp.top));
    return { inViewport: lamp.bottom <= window.innerHeight + 1 && lamp.right <= window.innerWidth + 1, hitLink };
  })()`);
  assert.ok(footerCheck.inViewport && !footerCheck.hitLink, `${label} 滚底伴侣不应出屏或压住页脚链接：${JSON.stringify(footerCheck)}`);
};

const waitHostState = async (url, expectMounted) => {
  for (let i = 0; i < 8; i++) {
    await browser.goto(url, 2500);
    const hasHost = await browser.evaluate(`Boolean(document.querySelector(".companion-host"))`);
    if (hasHost === expectMounted) return true;
    await sleep(1500);
  }
  return false;
};

try {
  browser = await openBrowser({ port: 9496 });
  await browser.send("Network.enable");
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: fakeSocket });
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: rafProbe });
  await browser.send("Fetch.enable", { patterns: [{ urlPattern: "*/fn/ps/update*" }] });

  browser.listeners.push((m) => {
    if (m.method === "Runtime.exceptionThrown") {
      exceptions.push(m.params.exceptionDetails.exception?.description?.slice(0, 600) ?? m.params.exceptionDetails.text);
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "warning") {
      const text = m.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      if (/cancelled a View Transition|flushSync/i.test(text)) transitionWarnings.push(text.slice(0, 300));
    }
    if (m.method === "Network.responseReceived") {
      const { url, status } = m.params.response;
      if (url.includes("/api/debug/companion/")) sheetResponses.push({ url, status });
    }
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, request } = m.params;
    if (request.method === "GET") psGetCount += 1;
    const hold = psHoldPromise;
    if (hold) psPausedHit = true;
    void (async () => {
      if (hold) await hold;
      const status = psStatus;
      const payload = status === 200 ? psPayload : { ok: 0, message: "service unavailable" };
      await browser.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: status,
        responseHeaders: [
          { name: "Content-Type", value: "application/json" },
          { name: "Access-Control-Allow-Origin", value: "*" },
        ],
        body: Buffer.from(JSON.stringify(payload)).toString("base64"),
      });
    })();
  });

  // ① 开源默认关闭验证（绝不跳过：若日常库原已配置 companion，先临时去掉 companion 验完再开启测试图集）
  await browser.setViewport(1920, 991);
  if (originalJson.companion) {
    const withoutCompanion = { ...originalJson };
    delete withoutCompanion.companion;
    await writeSnippetRaw(JSON.stringify(withoutCompanion, null, 2));
    assert.equal(await waitHostState(`${base}/`, false), true, "临时关闭 theme/yozora.companion 后应卸载全局伴侣");
  }
  sheetResponses.length = 0;
  await browser.goto(`${base}/`, 2500);
  assert.equal(await browser.evaluate(`document.querySelectorAll(".companion-host").length`), 0, "未配置 theme/yozora.companion 时全站不应挂载伴侣");
  assert.equal(sheetResponses.length, 0, "未配置时不应请求伴侣图集");

  // ② 临时开启本地 theme/yozora.companion（支持原 snippet 存在/不存在），等待 Webhook 生效
  await writeSnippetRaw(JSON.stringify({ ...originalJson, companion: testCompanion }, null, 2));
  assert.equal(await waitHostState(`${base}/posts`, true), true, "写入 theme/yozora.companion 后全站应挂载伴侣");
  await browser.evaluate(`localStorage.removeItem("yozora.companion.collapsed"); localStorage.removeItem("theme");`);

  const articleHref = await browser.evaluate(
    `[...document.querySelectorAll('a[href*="/posts/"]')].map((a) => a.getAttribute("href")).find((h) => h && h.split("/").length >= 4)`,
  );
  assert.ok(articleHref, "本地库应有至少一篇公开文章");

  // ③ 1920x991 文章页：GET=1、肯定前置断言、图集 200 + 像素非空、4 态 + B7 听歌仅叠 idle、TreeWalker 文本与 cps 隐私硬扫描、⌘K 层级
  sheetResponses.length = 0;
  psGetCount = 0;
  await browser.goto(`${base}${articleHref}`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "1920 文章页伴侣应可见");
  assert.equal(psGetCount, 1, `单次页面加载对 /fn/ps/update 仅发 1 次 GET（实测 ${psGetCount}）`);

  const listeningSnap = await companionSnapshot();
  assert.ok(listeningSnap?.visible && !listeningSnap.collapsed, "1920 文章页应完整展开");
  assert.equal(listeningSnap.state, "idle");
  assert.equal(listeningSnap.key, "listening", "B7：idle + 放歌应为 listening");
  assert.ok(listeningSnap.swarmIgnore && listeningSnap.noWell, "伴侣应带 data-swarm-ignore 与 data-no-well");
  assert.ok(listeningSnap.textNodes.length > 0, "TreeWalker 肯定断言：伴侣子树应含可见文案文本节点");

  await sleep(600);
  assert.ok(
    sheetResponses.some((r) => r.status === 200 && r.url.includes("idle.")),
    `应成功加载 idle 图集（HTTP 200）：${JSON.stringify(sheetResponses)}`,
  );
  assert.ok(
    sheetResponses.every((r) => r.status === 200),
    `所有图集请求必须返回 200：${JSON.stringify(sheetResponses)}`,
  );
  const sceneShot = await screenshot();
  const scenePixels = await analyzeRect(sceneShot, listeningSnap.scene);
  assert.ok(scenePixels.nonBg > 200, `角色场景截图非空像素过少（${scenePixels.nonBg}），疑似裂图或空白`);

  const forbiddenNames = ["Google Chrome", "Visual Studio Code", "SecretSongTitle", "SecretArtist", "SUPER_SECRET_KEY", "SecretWindow"];
  const assertNoPrivacyLeak = (snap, label, injectedCps = []) => {
    assert.ok(snap.textNodes.length > 0, `${label} TreeWalker 文本节点非空肯定断言`);
    for (const secret of forbiddenNames) {
      assert.equal(snap.dump.includes(secret), false, `${label} 伴侣子树泄露隐私字段 ${secret}`);
    }
    const surface = snap.textNodes.join(" ") + " " + snap.visibleAttrs.join(" ");
    assert.equal(/\d+(?:\.\d+)?\s*(?:cps|键\/秒)/i.test(surface), false, `${label} 伴侣文本或可见属性泄露打字速率：${surface}`);
    for (const num of injectedCps) {
      const re = new RegExp(`(?<!\\d)${String(num).replace(".", "\\.")}(?!\\d)`);
      assert.equal(re.test(surface), false, `${label} 伴侣文本或可见属性泄露注入 cps 数字 ${num}：${surface}`);
    }
  };
  assertNoPrivacyLeak(listeningSnap, "listening");

  // 推 WS typing（6.5 与 12）-> 必须切为 typing、不叠听歌（B7）、且零 cps 数字与隐私泄露
  await browser.evaluate(`window.__emit({ type: "fn#typing-update", data: { active: true, cps: 6.5, at: Date.now(), keyChar: "SUPER_SECRET_KEY", windowTitle: "SecretWindow" } })`);
  await waitFor(`document.querySelector(".companion-host .companion")?.dataset.state === "typing"`, "WS typing 应切为 typing 态");
  const typingSnap = await companionSnapshot();
  assert.equal(typingSnap.key, "typing", "B7：typing 态不得叠听歌氛围");
  assertNoPrivacyLeak(typingSnap, "typing(6.5)", ["6.5", "12", "12.0"]);

  await browser.evaluate(`window.__emit({ type: "fn#typing-update", data: { active: true, cps: 12, at: Date.now(), keyChar: "SUPER_SECRET_KEY" } })`);
  await sleep(250);
  const typingFastSnap = await companionSnapshot();
  assertNoPrivacyLeak(typingFastSnap, "typing(12)", ["6.5", "12", "12.0"]);

  // 推 WS Visual Studio Code + typing 停止 -> 切为 thinking 且不叠听歌（B7）
  await browser.evaluate(`window.__emit({ type: "fn#ps-update", data: { processInfo: { name: "Visual Studio Code" } } }); window.__emit({ type: "fn#typing-update", data: null });`);
  await waitFor(`document.querySelector(".companion-host .companion")?.dataset.state === "thinking"`, "编码类 App 且停手应切为 thinking 态");
  const thinkingSnap = await companionSnapshot();
  assert.equal(thinkingSnap.key, "thinking", "B7：thinking 态不得叠听歌氛围");
  assertNoPrivacyLeak(thinkingSnap, "thinking", ["6.5", "12", "12.0"]);

  // ⌘K 模态打开时，伴侣中心点 elementFromPoint 不得是伴侣
  await pressKey("k", "KeyK", 75, 4);
  await waitFor(`Boolean(document.querySelector(".search-dialog"))`, "⌘K 应打开搜索弹窗");
  const modalTop = await browser.evaluate(`(() => {
    const r = document.querySelector(".companion-host .companion-lamp").getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { inCompanion: Boolean(hit?.closest(".companion-host")), tag: hit?.tagName ?? null };
  })()`);
  assert.equal(modalTop.inCompanion, false, `⌘K 遮罩开启时伴侣不得盖在模态之上：${JSON.stringify(modalTop)}`);
  await pressKey("Escape", "Escape", 27);

  // 离线（空快照无 30s 思索缓冲）-> 切为 sleep 且不消失
  const savedPayload = psPayload;
  psPayload = { processInfo: null, mediaInfo: null, typingInfo: null };
  await browser.goto(`${base}${articleHref}`, 2500);
  await waitFor(`document.querySelector(".companion-host .companion")?.dataset.state === "sleep"`, "离线应切为 sleep 态");
  const sleepSnap = await companionSnapshot();
  assert.ok(sleepSnap.visible && sleepSnap.key === "sleep", "离线时伴侣应留在原地呈 sleep");
  psPayload = savedPayload;

  // ④ /debug：无全局宿主；12 cps / 1 cps 2 秒步进比 >= 2；idle 5 秒内伴侣 rAF 为 0（双向防假绿）
  await browser.setViewport(1440, 900);
  await browser.goto(`${base}/debug`, 3000);
  assert.equal(await browser.evaluate(`document.querySelectorAll(".companion-host").length`), 0, "/debug 页不应挂载全局伴侣宿主");
  await waitFor(`document.querySelector("#debug-companion .companion")?.checkVisibility()`, "/debug 应渲染伴侣模拟面板");

  const setDebugCps = (value) =>
    browser.evaluate(`(() => {
      const input = document.querySelector('#debug-companion input[type="range"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, String(${value}));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);

  const countDebugFlicks = (durationMs) =>
    browser.evaluate(`(async () => {
      const el = document.querySelector("#debug-companion .companion");
      let changes = 0;
      const mo = new MutationObserver(() => { changes += 1; });
      mo.observe(el, { attributes: true, attributeFilter: ["data-flick"] });
      await new Promise((r) => setTimeout(r, ${durationMs}));
      mo.disconnect();
      return changes;
    })()`);

  await setDebugCps(6);
  await sleep(400);
  await browser.evaluate(`window.__companionRaf = 0`);
  await sleep(1000);
  const typingRaf = await browser.evaluate(`window.__companionRaf`);
  assert.ok(typingRaf >= 10, `防假绿肯定断言：typing 1 秒内伴侣 rAF 应 >= 10（实测 ${typingRaf}）`);

  await setDebugCps(1);
  await sleep(900);
  const steps1 = await countDebugFlicks(2000);
  await setDebugCps(12);
  await sleep(900);
  const steps12 = await countDebugFlicks(2000);
  assert.ok(steps1 >= 5, `1 cps 2 秒步进数过少（${steps1}）`);
  assert.ok(steps12 / steps1 >= 2, `12 cps / 1 cps 步进比应 >= 2（实测 ${steps12}/${steps1} = ${(steps12 / steps1).toFixed(2)}）`);

  await browser.evaluate(`[...document.querySelectorAll('#debug-companion [role="group"][aria-label="状态"] button')].find((b) => b.textContent.trim() === "idle").click()`);
  await waitFor(`document.querySelector("#debug-companion .companion")?.dataset.state === "idle"`, "/debug 应切到 idle");
  await sleep(800);
  await browser.evaluate(`window.__companionRaf = 0`);
  await sleep(5000);
  const idleRaf = await browser.evaluate(`window.__companionRaf`);
  assert.equal(idleRaf, 0, `idle 态 5 秒内伴侣 rAF 必须为 0（实测 ${idleRaf}）`);

  // ⑤ PRD 8.2 全矩阵避让与精确间距
  // 5a. 首页：1920x991、1440x900、1280x800、390x844
  for (const [w, h] of [[1920, 991], [1440, 900], [1280, 800]]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}/`, 2500);
    await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `首页 ${w}px 伴侣应可见`);
    // 桌面端一直完整坐在右下角（站长 2026-12-11 定）：首屏右下角本来就是空的夜空，她不压任何首屏内容
    const snap = await checkDesktopPresent(`首页 ${w}px 首屏`);
    const bottomGap = snap.viewport.height - snap.lamp.bottom;
    assert.ok(Math.abs(bottomGap - 16) <= 1, `首页 ${w}px 展开时距底应为 16±1px（实测 ${bottomGap.toFixed(1)}）`);
    const firstScreenBlocks = await browser.evaluate(`[...document.querySelectorAll(".home-hero-content, .home-portrait, .home-hero-socials, .site-actions, .home-hero-scroll")].filter((e) => e.checkVisibility()).map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })`);
    assert.ok(firstScreenBlocks.length >= 4, `防假绿：首页 ${w}px 应量到首屏各内容块（实测 ${firstScreenBlocks.length}）`);
    for (const blk of firstScreenBlocks) {
      for (const part of [snap.lamp, snap.scene]) assert.equal(rectOverlap(part, blk, 1), false, `首页 ${w}px 首屏伴侣不应压住首页内容块`);
    }
    // 往下滚到文章手记两栏、再到页脚：她一直在，不自动收起；压到的内容靠点击穿透
    for (const [where, y] of [["两栏", `document.querySelector(".home-side").getBoundingClientRect().top + scrollY - innerHeight * 0.5`], ["页脚", "document.documentElement.scrollHeight"]]) {
      await browser.evaluate(`window.scrollTo(0, ${y})`);
      await sleep(900);
      await checkDesktopPresent(`首页 ${w}px 滚到${where}`);
    }
    await browser.evaluate(`window.scrollTo(0, 0)`);
    await sleep(600);
  }
  await browser.setViewport(390, 844);
  await browser.goto(`${base}/`, 2500);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "首页 390px 伴侣应可见");
  const home390 = await companionSnapshot();
  assert.equal(home390.collapsed, true, "首页 390px 默认收起");
  await checkFooterClearance("首页 390px");

  // 5b. 文章页：1440x900（细带不压侧栏）、1280x800（工具条 12±1px 滚收滚放）、1024x768、768x1024、390x844
  const measureArticleTools = () =>
    browser.evaluate(`(() => {
      const bar = [...document.querySelectorAll(".article-actions")].find((el) => el.checkVisibility());
      const lamp = document.querySelector(".companion-host .companion-lamp");
      if (!bar || !lamp) return null;
      const b = bar.getBoundingClientRect();
      const l = lamp.getBoundingClientRect();
      return {
        tucked: bar.hasAttribute("data-tucked"),
        barPos: getComputedStyle(bar).position,
        barTop: b.top,
        lampBottom: l.bottom,
        gap: b.top - l.bottom,
        overlap: !(l.right <= b.left || b.right <= l.left || l.bottom <= b.top || b.bottom <= l.top),
      };
    })()`);

  await browser.setViewport(1440, 900);
  await browser.goto(`${base}${articleHref}`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "1440 文章页伴侣应可见");
  // 右侧栏贴着她也不收起：身后的目录和点赞 / 评论 / 分享靠点击穿透，鼠标移到她身上时她淡开让路
  const art1440 = await checkDesktopPresent("1440 文章页");
  const art1440Bottom = art1440.viewport.height - art1440.lamp.bottom;
  assert.ok(Math.abs(art1440Bottom - 16) <= 1, `1440 文章页距底应为 16±1px（实测 ${art1440Bottom.toFixed(1)}）`);
  await checkYield("1440 文章页");

  await browser.setViewport(1280, 800);
  await browser.goto(`${base}${articleHref}`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "1280 文章页伴侣应可见");
  const artTop = await measureArticleTools();
  assert.ok(artTop && artTop.barPos === "fixed" && !artTop.tucked, `1280 文章页工具条应固定可见：${JSON.stringify(artTop)}`);
  assert.equal(artTop.overlap, false, "1280 文章页伴侣不得与阅读工具条重叠");
  assert.ok(Math.abs(artTop.gap - 12) <= 1.5, `1280 文章页伴侣与工具条上沿间距应为 12±1px（实测 ${artTop.gap.toFixed(1)}）`);

  await browser.evaluate(`window.scrollTo(0, 900)`);
  await sleep(900);
  const artScrolled = await measureArticleTools();
  assert.ok(artScrolled.tucked && artScrolled.lampBottom > artTop.lampBottom + 20, `下滚收起工具条后伴侣应回落：${JSON.stringify({ artTop, artScrolled })}`);

  await browser.evaluate(`window.scrollTo(0, 0)`);
  await sleep(900);
  const artRestored = await measureArticleTools();
  assert.ok(!artRestored.tucked && !artRestored.overlap && Math.abs(artRestored.gap - 12) <= 1.5, `上滚恢复后间距应回到 12±1px：${JSON.stringify(artRestored)}`);

  for (const [w, h] of [[1024, 768], [768, 1024]]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}${articleHref}`, 3000);
    await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `${w}x${h} 文章页伴侣应可见`);
    await checkDesktopPresent(`${w}x${h} 文章页`);
    const tools = await measureArticleTools();
    assert.equal(tools.overlap, false, `${w}x${h} 文章页伴侣不得与工具条重叠`);
    assert.ok(Math.abs(tools.gap - 12) <= 1.5, `${w}x${h} 文章页工具条间距应为 12±1px（实测 ${tools.gap.toFixed(1)}）`);
  }

  await browser.setViewport(390, 844);
  await browser.goto(`${base}${articleHref}`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "390 文章页伴侣应可见");
  const art390Snap = await companionSnapshot();
  const art390Tools = await measureArticleTools();
  assert.equal(art390Snap.collapsed, true, "390 文章页默认收起");
  assert.ok(art390Tools && art390Tools.barPos === "fixed" && !art390Tools.tucked, "390 文章页工具条应固定可见");
  assert.equal(art390Tools.overlap, false, "390 文章页伴侣不得与阅读工具条重叠");
  assert.ok(Math.abs(art390Tools.gap - 12) <= 1.5, `390 文章页工具条间距应为 12±1px（实测 ${art390Tools.gap.toFixed(1)}）`);
  await checkFooterClearance("文章页 390px");

  // 5c. /notebook：1920x991、1440x900、1280x800、390x844（滑进空档 + 临时探头）、360x780 与 /en/notebook 390x844（+ lang="zh-CN"）
  for (const [w, h] of [[1920, 991], [1440, 900], [1280, 800]]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}/notebook`, 3000);
    await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `/notebook ${w}px 伴侣应可见`);
    const bookRect = await browser.evaluate(`(() => { const el = [...document.querySelectorAll(".notebook-book")].find((e) => e.checkVisibility()); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
    assert.ok(bookRect, `/notebook ${w}px 应渲染 .notebook-book`);
    // 桌面小本子也一直在；压到书页时点击穿透，翻页、拖页边照常
    await checkDesktopPresent(`/notebook ${w}px`);
  }

  await browser.setViewport(390, 844);
  await browser.goto(`${base}/notebook`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "手机 390 /notebook 伴侣应可见");
  const nb390 = await companionSnapshot();
  assert.ok(nb390.collapsed && nb390.nest, `手机 390 /notebook 应滑进索引贴空档：${JSON.stringify({ collapsed: nb390.collapsed, nest: nb390.nest })}`);
  const nb390Geom = await browser.evaluate(`(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const tabs = [...document.querySelectorAll(".notebook-phone-tab")].filter((e) => e.checkVisibility({ visibilityProperty: true })).map(box);
    const nums = [...document.querySelectorAll(".notebook-phone .notebook-number")].filter((e) => e.checkVisibility()).map(box);
    return { tabs, nums };
  })()`);
  assert.ok(nb390Geom.tabs.length > 0, "手机 390 /notebook 应有可见索引贴");
  for (const tab of nb390Geom.tabs) assert.equal(rectOverlap(nb390.lamp, tab, 1), false, "手机 390 /notebook 伴侣不得压住索引贴");
  for (const num of nb390Geom.nums) assert.equal(rectOverlap(nb390.lamp, num, 1), false, "手机 390 /notebook 伴侣不得压住页码");

  const prefBeforePeek = await browser.evaluate(`localStorage.getItem("yozora.companion.collapsed")`);
  await clickPoint(nb390.lamp.left + nb390.lamp.width / 2, nb390.lamp.top + nb390.lamp.height / 2);
  await waitFor(`document.querySelector(".companion-host .companion")?.hasAttribute("data-peek")`, "手机 /notebook 点击小灯应临时探头");
  assert.equal(await browser.evaluate(`localStorage.getItem("yozora.companion.collapsed")`), prefBeforePeek, "受限路由临时探头不得写 localStorage 偏好");
  await pressKey("Escape", "Escape", 27);
  await waitFor(`!document.querySelector(".companion-host .companion")?.hasAttribute("data-peek")`, "Esc 应收回临时探头");

  // 手机 360x780 中文 /notebook 与 390x844 /en/notebook（三贴同显时窄空档退出 nest、零相交 + lang="zh-CN"）
  for (const [vw, vh, route] of [[360, 780, "/notebook"], [390, 844, "/en/notebook"]]) {
    await browser.setViewport(vw, vh);
    await browser.goto(`${base}${route}`, 3000);
    await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `${route} ${vw}x${vh} 伴侣应可见`);
    await browser.evaluate(`document.querySelector('.notebook-phone-tab[data-tone="0"]')?.click()`);
    await sleep(900);
    const snap = await companionSnapshot();
    const obstacles = await browser.evaluate(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      return {
        tabs: [...document.querySelectorAll(".notebook-phone-tab")].filter((e) => e.checkVisibility({ visibilityProperty: true })).map(box),
        nums: [...document.querySelectorAll(".notebook-phone .notebook-number")].filter((e) => e.checkVisibility()).map(box),
      };
    })()`);
    assert.equal(snap.nest, false, `${route} ${vw}x${vh} 三贴同显空档不足时应退出 nest`);
    for (const tab of obstacles.tabs) assert.equal(rectOverlap(snap.lamp, tab, 1), false, `${route} ${vw}x${vh} 伴侣不得压住索引贴`);
    for (const num of obstacles.nums) assert.equal(rectOverlap(snap.lamp, num, 1), false, `${route} ${vw}x${vh} 伴侣不得压住页码`);
    if (route.startsWith("/en/")) {
      const langIssues = await browser.evaluate(`(() => {
        const spans = [...document.querySelectorAll(".companion-host .companion-say-stack > span")];
        return spans.filter((s) => /[\\u4e00-\\u9fff]/.test(s.textContent || "") && s.getAttribute("lang") !== "zh-CN").map((s) => s.textContent);
      })()`);
      assert.deepEqual(langIssues, [], `/en 页面缺译文退回中文必须标 lang="zh-CN"：${JSON.stringify(langIssues)}`);
    }
  }

  // 5d. /says：1920x991、1440x900、390x844 深浅双主题（浅色核验 .say-plate-title 零遮挡；390 点星弹卡抬升 12±1px + Esc 回落）
  for (const theme of ["dark", "light"]) {
    await browser.evaluate(`localStorage.setItem("theme", ${JSON.stringify(theme)})`);
    for (const [w, h] of [[1920, 991], [1440, 900]]) {
      await browser.setViewport(w, h);
      await browser.goto(`${base}/says`, 3000);
      await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `/says ${w}px ${theme} 伴侣应可见`);
      assert.equal(await browser.evaluate(`document.documentElement.dataset.theme`), theme, `/says ${w}px 主题应为 ${theme}`);
      const snap = await checkDesktopPresent(`/says ${w}px ${theme}`);
      assert.ok(Math.abs(snap.viewport.height - snap.lamp.bottom - 16) <= 1, `/says ${w}px ${theme} 距底应为 16±1px`);
      if (theme === "light") {
        const plateTitle = await browser.evaluate(`(() => {
          const el = [...document.querySelectorAll(".say-plate .say-plate-title")].find((e) => e.checkVisibility());
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        })()`);
        assert.ok(plateTitle, `/says ${w}px light 应可见 .say-plate-title`);
        assert.equal(rectOverlap(snap.lamp, plateTitle, 1), false, `/says ${w}px light 伴侣不应遮挡 .say-plate-title`);
      }
    }

    await browser.setViewport(390, 844);
    await browser.goto(`${base}/says`, 3000);
    await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, `/says 390 ${theme} 伴侣应可见`);
    const says390Init = await companionSnapshot();
    if (theme === "light") {
      const plateTitle = await browser.evaluate(`(() => {
        const el = [...document.querySelectorAll(".say-plate .say-plate-title")].find((e) => e.checkVisibility());
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      })()`);
      assert.ok(plateTitle, "/says 390 light 应可见 .say-plate-title");
      assert.equal(rectOverlap(says390Init.lamp, plateTitle, 1), false, "/says 390 light 伴侣不应遮挡 .say-plate-title");
    }
    const starPoint = await browser.evaluate(`(() => {
      const sky = [...document.querySelectorAll('.say-sky[data-shape="tall"]')].find((e) => e.checkVisibility());
      const star = sky?.querySelector(".say-star");
      if (!star) return null;
      const r = star.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert.ok(starPoint, `/says 390 ${theme} 应有可见星星`);
    await clickPoint(starPoint.x, starPoint.y);
    await waitFor(`Boolean(document.querySelector('.say-sky[data-shape="tall"] .say-sky-card:not([data-leaving])'))`, `/says 390 ${theme} 点星应弹出卡片`);
    await sleep(600);
    const saysCard = await browser.evaluate(`(() => {
      const card = document.querySelector('.say-sky[data-shape="tall"] .say-sky-card:not([data-leaving])');
      const lamp = document.querySelector(".companion-host .companion-lamp");
      const c = card.getBoundingClientRect();
      const l = lamp.getBoundingClientRect();
      return { gap: c.top - l.bottom, overlap: !(l.right <= c.left || c.right <= l.left || l.bottom <= c.top || c.bottom <= l.top) };
    })()`);
    assert.equal(saysCard.overlap, false, `/says 390 ${theme} 伴侣不得遮挡金句卡片`);
    assert.ok(Math.abs(saysCard.gap - 12) <= 1.5, `/says 390 ${theme} 伴侣应在卡片上沿 12±1px（实测 ${saysCard.gap.toFixed(1)}）`);
    await pressKey("Escape", "Escape", 27);
    await sleep(600);
    const saysAfterEsc = await companionSnapshot();
    assert.ok(Math.abs(saysAfterEsc.viewport.height - saysAfterEsc.lamp.bottom - 16) <= 1.5, `/says 390 ${theme} Esc 收卡后应回落至 16±1px`);
  }
  await browser.evaluate(`localStorage.removeItem("theme")`);

  // 5e. 手机 390 /posts 默认收起不加载图集（C5）+ 滚底不压页脚 + prefers-reduced-motion + /?swarm 隐藏
  await browser.setViewport(390, 844);
  await browser.evaluate(`localStorage.removeItem("yozora.companion.collapsed")`);
  sheetResponses.length = 0;
  await browser.goto(`${base}/posts`, 2500);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "手机 390 /posts 伴侣应可见");
  const phonePosts = await companionSnapshot();
  assert.equal(phonePosts.collapsed, true, "C5：手机默认收起");
  assert.equal(sheetResponses.length, 0, `C5：手机默认收起不应请求任何精灵图集（实测 ${JSON.stringify(sheetResponses)}）`);
  await checkFooterClearance("文章列表 390px");

  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await clickPoint(phonePosts.lamp.left + phonePosts.lamp.width / 2, phonePosts.lamp.top + phonePosts.lamp.height / 2);
  await sleep(400);
  const reducedSnap = await companionSnapshot();
  assert.ok(!reducedSnap.collapsed && reducedSnap.reduced, "prefers-reduced-motion 应设置 data-reduced");
  await browser.send("Emulation.setEmulatedMedia", { features: [] });
  await browser.evaluate(`localStorage.removeItem("yozora.companion.collapsed")`);

  // /?swarm 开场期间隐藏
  await browser.setViewport(1920, 991);
  const swarmHiddenObserved = await (async () => {
    await browser.send("Page.navigate", { url: `${base}/?swarm` });
    for (let i = 0; i < 40; i++) {
      const state = await browser.evaluate(`(() => {
        const intro = document.documentElement?.getAttribute("data-swarm-intro") ?? null;
        const host = document.querySelector(".companion-host");
        return { intro, hidden: !host || getComputedStyle(host).visibility === "hidden" };
      })()`);
      if (state.intro === "pending" || state.intro === "playing") return state.hidden;
      await sleep(100);
    }
    return false;
  })();
  assert.equal(swarmHiddenObserved, true, "/?swarm 开场期间应观测到 data-swarm-intro 且伴侣宿主保持隐藏");
  await sleep(1500);

  // ⑥ 换页 View Transition 中途伴侣亮度 >= 85%（D9）
  psPayload = {
    processInfo: { name: "Google Chrome" },
    mediaInfo: null,
    typingInfo: { active: true, cps: 8, at: Date.now() },
  };
  await browser.setViewport(1920, 991);
  await browser.goto(`${base}/timeline`, 2500);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "/timeline 1920 伴侣应可见");
  transitionWarnings.length = 0;
  const transitionStarted = await browser.evaluate(`(async () => {
    document.querySelector('.navigation-List a[href="/posts"]').click();
    for (let i = 0; i < 600; i++) {
      const enter = document.getAnimations().find((a) => a.animationName === "page-enter");
      if (enter && enter.currentTime >= 200) return true;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return false;
  })()`);
  assert.equal(transitionStarted, true, "/timeline -> /posts 应触发 View Transition");
  await sleep(300);
  const timelineWarnings = [...transitionWarnings];
  const midShot = await screenshot();
  await sleep(1500);
  const endShot = await screenshot();
  const afterNav = await companionSnapshot();
  const [midBright, endBright] = [
    await analyzeRect(midShot, afterNav.scene),
    await analyzeRect(endShot, afterNav.scene),
  ];
  assert.ok(
    endBright.maxLum > 40 && midBright.maxLum >= endBright.maxLum * 0.85,
    `换页中途伴侣被盖住：中途亮度 ${midBright.maxLum}，结束后 ${endBright.maxLum}`,
  );

  // ⑥b 1280 首页（距底 16px）→ 文章（阅读工具条浮上来，抬到工具条上方）：伴侣摆放变了也要有真的换页过渡（旧页失焦淡出、新页浮上），
  // 不是单帧硬切；换页时阅读工具条挂上触发宿主重量，宿主若在过渡准备期 flushSync，React 会跳过整段过渡并打 console.warn
  await browser.setViewport(1280, 800);
  await browser.goto(`${base}/`, 3000);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "首页 1280 伴侣应可见");
  const homeSnap = await companionSnapshot();
  const homeGap = homeSnap.viewport.height - homeSnap.lamp.bottom;
  assert.ok(Math.abs(homeGap - 16) <= 1, `防假绿：1280 首页伴侣距底 16px（实测 ${homeGap.toFixed(1)}）`);
  transitionWarnings.length = 0;
  const homeToArticle = await browser.evaluate(`(async () => {
    const link = [...document.querySelectorAll('a[href^="/posts/"]')].find((a) => a.checkVisibility() && a.getAttribute("href").split("/").length >= 4);
    if (!link) return { error: "首页没有看得见的文章链接" };
    link.click();
    let leave = false;
    for (let i = 0; i < 600; i++) {
      const names = document.getAnimations().map((a) => a.animationName);
      leave ||= names.includes("page-leave");
      const enter = document.getAnimations().find((a) => a.animationName === "page-enter");
      if (enter && enter.currentTime >= 200) return { leave, enter: true, href: link.getAttribute("href") };
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { leave, enter: false, href: link.getAttribute("href") };
  })()`);
  assert.equal(homeToArticle.error, undefined, homeToArticle.error);
  await sleep(1500);
  const articleSnap = await companionSnapshot();
  const articleGap = articleSnap.viewport.height - articleSnap.lamp.bottom;
  assert.ok(articleGap > homeGap + 40, `防假绿：进文章后伴侣应抬到阅读工具条上方（摆放确实变了，距底 ${homeGap.toFixed(1)} → ${articleGap.toFixed(1)}）`);
  console.log(`⑥ 视图过渡：/timeline -> /posts 警告 ${timelineWarnings.length} 条；首页 -> 文章 ${JSON.stringify(homeToArticle)}，警告 ${transitionWarnings.length} 条`);
  assert.deepEqual(timelineWarnings, [], `/timeline -> /posts 换页时伴侣不得用 flushSync 打断视图过渡：${timelineWarnings.join(" | ")}`);
  assert.deepEqual(transitionWarnings, [], `首页 -> 文章换页时伴侣不得用 flushSync 打断视图过渡：${transitionWarnings.join(" | ")}`);
  assert.equal(homeToArticle.enter && homeToArticle.leave, true, `首页 -> ${homeToArticle.href} 应有完整换页过渡（page-leave + page-enter），实测 ${JSON.stringify(homeToArticle)}`);

  // ⑦ pre-ready 阶段 hold 503：首屏未就绪前绝不提前闪 sleep，放行 503 落定后稳态 sleep 且无未捕获异常（B4）
  psStatus = 503;
  psPausedHit = false;
  let releaseHold;
  psHoldPromise = new Promise((resolve) => {
    releaseHold = resolve;
  });
  await browser.send("Page.navigate", { url: `${base}/posts` });
  for (let i = 0; i < 80 && !psPausedHit; i++) await sleep(50);
  assert.equal(psPausedHit, true, "pre-ready 肯定断言：页面应发出 /fn/ps/update 请求并被 hold 住");
  await sleep(300);
  const preReadyState = await browser.evaluate(`({
    hasMain: Boolean(document.querySelector("main.site-content")),
    hostCount: document.querySelectorAll(".companion-host").length,
  })`);
  assert.equal(preReadyState.hasMain, true, "pre-ready 阶段页面主体应已渲染");
  assert.equal(preReadyState.hostCount, 0, "B4：首次快照落定/超时前不得提前闪现 sleep");
  psHoldPromise = null;
  releaseHold();
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "503 接口落定后伴侣应稳态渲染");
  const failSnap = await companionSnapshot();
  assert.equal(failSnap.state, "sleep", "接口 503 应稳态降级为 sleep");
  assert.deepEqual(exceptions, [], `全流程不应有未捕获运行时异常：${JSON.stringify(exceptions)}`);

  // ⑧ 65 秒轮询间隔实证：单次加载 GET=1，65 秒内恰好 2 次
  psStatus = 200;
  psGetCount = 0;
  await browser.goto(`${base}/posts`, 2500);
  await waitFor(`document.querySelector(".companion-host .companion")?.checkVisibility()`, "轮询实证页伴侣应可见");
  assert.equal(psGetCount, 1, `页面加载后 GET 应为 1（实测 ${psGetCount}）`);
  await sleep(63_000);
  assert.equal(psGetCount, 2, `65 秒内对 /fn/ps/update 的 GET 应恰好为 2 次（实测 ${psGetCount}）`);

  console.log(
    `PASS 状态伴侣全量防假绿验证：开源默认关闭、日常库安全还原+信号兜底、图集 200/像素非空(${scenePixels.nonBg})、TreeWalker+cps 隐私零泄露、B7 听歌仅叠 idle、12/1 cps 步进比(${steps12}/${steps1})、idle 5s rAF=0(typing=${typingRaf})、PRD 8.2 全矩阵(桌面端首页首屏 / 两栏 / 页脚、文章 1440 / 1024 / 768、小本子、一言一直完整展开且点击穿透、1440 鼠标移上淡开让路，首页 390、文章 390、小本子 1920、/en/notebook 390、/says 1920/1440/390 深浅含 .say-plate-title)零相交、View Transition 亮度(${midBright.maxLum}/${endBright.maxLum})、pre-ready hold 503 不闪 sleep、GET 1→2 次`,
  );
} finally {
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  await cleanup();
}
