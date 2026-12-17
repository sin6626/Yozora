// 全链路浏览器回归测试：Yozora 友人帐（B · 观星台 /yuujinchou 与 /yuujinchou/[slug]）。
// 离线零外网、零日常库污染、零真实 SMTP 邮件：
// - 自动复制 shin-friends 到临时目录，用真实 CLI 生成公开静态立绘、加密锁定（含 lockHint）与草稿夹具；
// - 独立运行时自动起隔离的内存 Mock Core + 临时 Next dev（带 SHIN_FRIENDS_LOCAL_DIR / Webhook Secret）；
// - 若外部 WEB_URL 已运行且挂载夹具，可直接通过 YUUJINCHOU_EXTERNAL_WEB=1 复用外部栈。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { openBrowser, sleep } from "../headless-browser.mjs";
import { fakeSocket } from "./helpers.mjs";

const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const SOURCE_FRIENDS_DIR = process.env.SHIN_FRIENDS_SOURCE_DIR || path.resolve(ROOT, "../shin-friends");
const WEBHOOK_SECRET = process.env.YUUJINCHOU_WEBHOOK_SECRET || "yuu-e2e-webhook-secret-0123456789abcdef";
const COOKIE_SECRET = process.env.YUUJINCHOU_COOKIE_SECRET || "yuu-e2e-cookie-secret-0123456789abcdef";
const INTERNAL_KEY = "yuu-e2e-internal-key-0123456789abcdef";
const LOCK_PASS_1 = "night-pass-2026";
const LOCK_PASS_2 = "rotated-pass-2026";
const EN_MESSAGES = {
  "yuujinchou.tabProfile": "Profile",
  "yuujinchou.tabMemories": "Memories",
  "yuujinchou.tabReplies": "Replies",
  "yuujinchou.expressions.calm_truth.short": "Calm",
  "yuujinchou.expressions.calm_truth.label": "Calm, seeking truth",
  "yuujinchou.expressions.curious.short": "Curious",
  "yuujinchou.expressions.curious.label": "Curious, asking on",
  "yuujinchou.expressions.focused.short": "Focused",
  "yuujinchou.expressions.focused.label": "Focused",
  "yuujinchou.expressions.startled.short": "Startled",
  "yuujinchou.expressions.startled.label": "Startled",
};

const AGENT_ENV_KEYS = [
  "AI_AGENT",
  "ANTIGRAVITY_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CLAUDE_CODE_IS_COWORK",
  "CODEX_SANDBOX",
  "CODEX_CI",
  "CODEX_THREAD_ID",
  "GEMINI_CLI",
  "CURSOR_TRACE_ID",
  "CURSOR_AGENT",
  "CURSOR_EXTENSION_HOST_ROLE",
  "AUGMENT_AGENT",
  "OPENCODE_CLIENT",
  "REPL_ID",
  "COPILOT_MODEL",
  "COPILOT_ALLOW_ALL",
  "COPILOT_GITHUB_TOKEN",
  "__NEXT_AGENT_UPGRADE",
];

function resolveNextBin() {
  const pkgPath = createRequire(path.join(ROOT, "apps/web/package.json")).resolve("next/package.json");
  const { bin } = JSON.parse(readFileSync(pkgPath, "utf8"));
  return path.resolve(path.dirname(pkgPath), typeof bin === "string" ? bin : bin.next);
}

function buildIsolatedWebEnv(fixtureDir, mockCoreUrl) {
  const env = { ...process.env };
  for (const key of AGENT_ENV_KEYS) delete env[key];
  return {
    ...env,
    CI: "1",
    SHIN_FRIENDS_LOCAL_DIR: fixtureDir,
    YUUJINCHOU_WEBHOOK_SECRET: WEBHOOK_SECRET,
    YUUJINCHOU_COOKIE_SECRET: COOKIE_SECRET,
    MIX_SPACE_API_URL: mockCoreUrl,
    MIX_SPACE_INTERNAL_API_URL: mockCoreUrl,
    YOZORA_INTERNAL_KEY: INTERNAL_KEY,
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

const VIEWPORTS = [
  [1920, 991],
  [1440, 900],
  [1280, 800],
  [1024, 768],
  [768, 1024],
  [390, 844],
  [360, 780],
];

async function pickFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function createSamplePng(filePath, width, height, color) {
  await sharp({
    create: { width, height, channels: 4, background: color },
  })
    .png()
    .toFile(filePath);
}

function runCli(fixtureDir, args, input) {
  return execFileSync(process.execPath, ["scripts/friends.mjs", ...args], {
    cwd: fixtureDir,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
}

async function buildFixtureRepo() {
  assert.equal(existsSync(SOURCE_FRIENDS_DIR), true, `找不到本地 shin-friends 源仓库: ${SOURCE_FRIENDS_DIR}`);
  const fixtureDir = mkdtempSync(path.join(tmpdir(), "yuujinchou-e2e-"));
  for (const sub of ["scripts", "friends", ".local-live2d"]) {
    const src = path.join(SOURCE_FRIENDS_DIR, sub);
    if (existsSync(src)) cpSync(src, path.join(fixtureDir, sub), { recursive: true });
  }
  const imgDir = path.join(fixtureDir, ".tmp-inputs");
  mkdirSync(imgDir, { recursive: true });
  const starAvatar = path.join(imgDir, "star-avatar.png");
  const starPortrait = path.join(imgDir, "star-portrait.png");
  const starPhoto = path.join(imgDir, "star-photo.png");
  const moonAvatar = path.join(imgDir, "moon-avatar.png");
  const moonPortrait = path.join(imgDir, "moon-portrait.png");
  const draftAvatar = path.join(imgDir, "draft-avatar.png");
  await Promise.all([
    createSamplePng(starAvatar, 320, 320, { r: 120, g: 168, b: 196, alpha: 1 }),
    createSamplePng(starPortrait, 720, 960, { r: 96, g: 132, b: 170, alpha: 1 }),
    createSamplePng(starPhoto, 800, 500, { r: 74, g: 102, b: 148, alpha: 1 }),
    createSamplePng(moonAvatar, 320, 320, { r: 140, g: 112, b: 176, alpha: 1 }),
    createSamplePng(moonPortrait, 720, 960, { r: 90, g: 76, b: 128, alpha: 1 }),
    createSamplePng(draftAvatar, 320, 320, { r: 110, g: 110, b: 110, alpha: 1 }),
  ]);

  // 1) 公开静态立绘角色 B: star-friend（含带图记忆与评论开关）
  runCli(fixtureDir, [
    "character", "new", "star-friend",
    "--no", "002", "--name", "星野巡", "--role", "观测员", "--seal", "星",
    "--color", "#7ba7bc", "--origin", "friend", "--met-at", "2025-10-01",
    "--avatar", starAvatar, "--portrait", starPortrait, "--publish",
  ]);
  runCli(fixtureDir, [
    "character", "edit", "star-friend",
    "--summary", "陪着一起看星图的朋友。",
    "--first-met", "在屋顶借了一支望远镜，看到[安全链接](https://sin6626.me)和<b>原始标签</b>。",
    "--add-title", "路过的星", "--since", "2025-10",
    "--add-title", "共同观星人", "--since", "现在",
    "--add-quote", "今晚风很轻。", "--context", "天台",
    "--allow-comment", "true",
  ]);
  runCli(fixtureDir, [
    "memory", "add", "star-friend",
    "--content", "带着**星图**来访，附一张夜色草图。",
    "--date", "2026-12-10T21:30:00+08:00",
    "--image", starPhoto, "--alt", "观星笔记配图",
  ]);

  // 2) 加密锁定角色 A: moon-sealed（含 lockHint，不进星座排/sitemap/OG）
  runCli(fixtureDir, [
    "character", "new", "moon-sealed",
    "--no", "003", "--name", "暗面来客", "--role", "秘密见证", "--seal", "秘",
    "--color", "#8a7ca8", "--origin", "owner", "--met-at", "2025-05-01",
    "--avatar", moonAvatar, "--portrait", moonPortrait,
  ]);
  runCli(fixtureDir, [
    "character", "edit", "moon-sealed",
    "--summary", "绝密简介_MOON_SECRET_DESC",
    "--first-met", "在旧车站留下的秘密约定。",
    "--allow-comment", "false",
  ]);
  runCli(fixtureDir, [
    "memory", "add", "moon-sealed",
    "--content", "绝密记忆内容_SECRET_991。",
    "--date", "2026-12-08T20:00:00+08:00",
  ]);
  runCli(
    fixtureDir,
    ["character", "lock", "moon-sealed", "--password-stdin", "--hint", "旧车站的暗号"],
    `${LOCK_PASS_1}\n`,
  );

  // 3) 草稿角色: hidden-draft（绝不进 index.json）
  runCli(fixtureDir, [
    "character", "new", "hidden-draft",
    "--no", "004", "--name", "未公开草稿", "--role", "草稿占位", "--seal", "草",
    "--color", "#888888", "--origin", "owner",
    "--avatar", draftAvatar, "--portrait", draftAvatar,
  ]);

  runCli(fixtureDir, ["build"]);
  const index = JSON.parse(readFileSync(path.join(fixtureDir, "friends/index.json"), "utf8"));
  return { fixtureDir, index };
}

function startMockCore(webUrl) {
  const pageviews = [];
  const commentPosts = [];
  const commentsByRef = new Map();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname.replace(/^\/api\/v2/, "");
    const method = (req.method ?? "GET").toUpperCase();
    const origin = req.headers.origin;
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      ...(origin ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true" } : {}),
      "Access-Control-Allow-Headers": "content-type, authorization, x-api-key, x-yozora-internal-key, x-forwarded-for, x-real-ip",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    };

    if (method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const send = (body, status = 200) => {
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    };

    if (method === "GET" && pathname === "/pageview") {
      pageviews.push(url.searchParams.get("path") ?? "");
      return send({ ok: 1 });
    }
    if (method === "GET" && pathname === "/aggregate") {
      return send({
        url: { webUrl },
        seo: { title: "Sin Personal Space", description: "Night sky", keywords: ["yozora"] },
        user: { name: "Sin", username: "sin", avatar: "", introduce: "fixture", socialIds: {} },
        commentOptions: { disableComment: false, allowGuestComment: true },
        categories: [{ id: "cat1", name: "随笔", slug: "essay" }],
        pageMeta: [{ id: "pg1", title: "关于我", slug: "about", order: 1 }],
        siteInfo: { words: 1200, posts: 1, notes: 1 },
      });
    }
    if (method === "GET" && pathname === "/aggregate/stat") {
      return send({ allComments: 0, categories: 1, notes: 1, posts: 1, pages: 1, words: 1200 });
    }
    if (method === "GET" && pathname === "/pages") {
      return send({ data: [{ id: "pg1", title: "关于我", slug: "about", subtitle: "关于站长", order: 1 }], pagination: { total: 1, currentPage: 1, totalPage: 1, size: 50, hasNextPage: false, hasPrevPage: false } });
    }
    if (method === "GET" && pathname === "/aggregate/timeline") {
      return send({ data: { posts: [], notes: [] } });
    }
    if (method === "GET" && pathname === "/snippets/theme/yozora") {
      return send({
        companion: {
          enabled: true,
          typing: "/api/yuujinchou/media/kuon-shin/avatar.webp",
          idle: "/api/yuujinchou/media/kuon-shin/avatar.webp",
          thinking: "/api/yuujinchou/media/kuon-shin/avatar.webp",
          sleep: "/api/yuujinchou/media/kuon-shin/avatar.webp",
        },
      });
    }
    if (method === "GET" && pathname === "/i18n/languages") return send({ enabled: false, languages: [] });
    // 后台 AI i18n：开着英文，五档内置表情只给四档译文（困倦 sleepy 故意缺，测外文页面回落中文 + lang="zh-CN"）
    if (method === "GET" && pathname === "/ai/i18n") return send({ enabled: true, languages: ["en"] });
    if (method === "GET" && pathname === "/ai/i18n/en") return send({ messages: EN_MESSAGES, site: {}, projects: {} });
    if (method === "GET" && pathname.startsWith("/i18n/bundle/")) return send({ messages: {}, site: {}, projects: {} });
    if (method === "GET" && pathname === "/auth/providers") return send({ data: [] });
    if (method === "GET" && pathname === "/auth/session") return send({ user: null });
    if (method === "GET" && pathname === "/subscribe/status") return send({ enable: false, allowTypes: [] });
    if (method === "GET" && (pathname === "/fn/ps/status" || pathname === "/fn/ps/update")) {
      return send({ ok: true, app: { name: "Code", since: Date.now() }, media: null, typing: null });
    }
    if (method === "GET" && pathname === "/categories") return send({ data: [] });
    if (method === "GET" && (pathname === "/posts" || pathname === "/notes" || pathname === "/murmurs" || pathname === "/recently" || pathname === "/says" || pathname === "/links" || pathname === "/projects" || pathname === "/topics")) {
      return send({ data: [], pagination: { total: 0, currentPage: 1, totalPage: 1, size: 10, hasNextPage: false, hasPrevPage: false } });
    }

    const refMatch = /^\/comments\/ref\/([a-f0-9]{24})$/i.exec(pathname);
    if (method === "GET" && refMatch) {
      const list = commentsByRef.get(refMatch[1]) ?? [];
      return send({
        data: list,
        pagination: { total: list.length, currentPage: 1, totalPage: 1, size: 50, hasNextPage: false, hasPrevPage: false },
        readers: {},
      });
    }

    const postMatch = /^\/comments\/guest\/([a-f0-9]{24})$/i.exec(pathname);
    if (method === "POST" && postMatch) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const refId = postMatch[1];
      const refType = url.searchParams.get("ref") ?? "";
      commentPosts.push({ refId, refType, body });
      const item = {
        id: `c${Date.now().toString(16).padStart(23, "0")}`.slice(0, 24),
        author: body.author || "访客",
        avatar: "",
        url: body.url || "",
        text: body.text || "",
        created: new Date().toISOString(),
        location: "星海",
        pin: false,
        isDeleted: false,
        parentCommentId: null,
        replies: [],
      };
      const prev = commentsByRef.get(refId) ?? [];
      commentsByRef.set(refId, [item, ...prev]);
      return send(item, 201);
    }

    return send({ message: "Not Found" }, 404);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        pageviews,
        commentPosts,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function waitForUrl(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return res.status;
    } catch {}
    await sleep(300);
  }
  throw new Error(`等待服务就绪超时: ${url}`);
}

async function waitForCondition(browser, expr, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await browser.evaluate(expr)) return;
    } catch {}
    await sleep(120);
  }
  throw new Error(`等待条件超时: ${label}`);
}

async function clickSelector(browser, selector) {
  const [x, y] = await browser.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ visibilityProperty: true }));
    if (!el) throw new Error('element not visible: ' + ${JSON.stringify(selector)});
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

// 点一下，同时在页面里逐帧记下某个读数（不在 Node 里 sleep 抽样：开发模式下一次 CDP 往返就可能错过整段过渡）
async function sampleWhileClicking(browser, clickSel, readExpr, ms = 700) {
  return browser.evaluate(`(async () => {
    const read = () => (${readExpr});
    const samples = [read()];
    document.querySelector(${JSON.stringify(clickSel)}).click();
    const t0 = performance.now();
    while (performance.now() - t0 < ${ms}) {
      await new Promise((r) => requestAnimationFrame(r));
      samples.push(read());
    }
    return samples;
  })()`);
}

// 选中头像的光晕不能被裁出方框：星座排 ol 是 overflow-x: auto，overflow-y 跟着变成 auto，
// 光晕（box-shadow）会被它的边界一刀切平（2026-12-17 线上实拍顶边切平）。
// 光晕外扩按 偏移 + spread + 1.25×blur 算（Chrome 实测 16px blur + 2px spread 在 ~20px 处才淡到 0），
// 每个会裁切的祖先：竖直看可见区，水平看滚动内容的两头；顺带量地平线是否仍穿过头像圆心。
// solo：把其他人藏起来，模拟只有一个人时居中的样子。
async function rosterGlowRoom(browser, label, { solo = false } = {}) {
  // 刚换人时头像还在放大、光晕还在亮起（400ms 过渡），等它停稳再量
  await waitForCondition(
    browser,
    `(() => { const f = document.querySelector('.yuujinchou-roster a[aria-current] .yuujinchou-face'); return Boolean(f) && f.getAnimations().length === 0 && getComputedStyle(f).scale === '1'; })()`,
    `${label}: 选中头像过渡停稳`,
  );
  const room = await browser.evaluate(`(() => {
    const face = document.querySelector('.yuujinchou-roster a[aria-current] .yuujinchou-face');
    if (!face) return { error: 'no current face' };
    const current = face.closest('li');
    const hidden = ${solo} ? [...current.parentElement.children].filter((li) => li !== current) : [];
    for (const li of hidden) li.style.display = 'none';
    const f = face.getBoundingClientRect();
    const scale = f.width / face.offsetWidth;
    let reach = 0;
    for (const part of getComputedStyle(face).boxShadow.split(/,(?![^(]*\\))/)) {
      const [x = 0, y = 0, blur = 0, spread = 0] = (part.match(/-?[\\d.]+px/g) ?? []).map(parseFloat);
      reach = Math.max(reach, Math.max(Math.abs(x), Math.abs(y)) + spread + blur * 1.25);
    }
    const clips = [];
    for (let el = face.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (s.overflowX === 'visible' && s.overflowY === 'visible' && s.maskImage === 'none') continue;
      const r = el.getBoundingClientRect();
      const top = r.top + el.clientTop;
      const left = r.left + el.clientLeft - el.scrollLeft;
      clips.push({
        el: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : ''),
        top: f.top - top,
        bottom: top + el.clientHeight - f.bottom,
        left: f.left - left,
        right: left + el.scrollWidth - f.right,
      });
    }
    const roster = document.querySelector('.yuujinchou-roster');
    const line = roster.getBoundingClientRect().top + parseFloat(getComputedStyle(roster, '::before').top) + 0.5;
    const horizon = line - (f.top + f.height / 2);
    for (const li of hidden) li.style.display = '';
    return { reach: reach * scale, clips, horizon };
  })()`);
  assert.ok(!room.error && room.reach > 10, `${label}: 读不到选中头像的光晕 ${JSON.stringify(room)}`);
  for (const clip of room.clips) {
    for (const side of ["top", "bottom", "left", "right"]) {
      assert.ok(clip[side] >= room.reach, `${label}: 选中头像光晕在 ${clip.el} 的${side}边只有 ${clip[side].toFixed(1)}px，需要 ≥ ${room.reach.toFixed(1)}px，会被裁出方框`);
    }
  }
  assert.ok(Math.abs(room.horizon) <= 1, `${label}: 地平线没穿过选中头像圆心，偏了 ${room.horizon.toFixed(1)}px`);
}

async function pressKey(browser, key, code = key) {
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key, code });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code });
}

const { fixtureDir, index } = await buildFixtureRepo();
const lockedChar = index.characters.find((c) => c.slug === "moon-sealed");
const starChar = index.characters.find((c) => c.slug === "star-friend");
assert.ok(lockedChar && starChar, "夹具必须包含 moon-sealed 与 star-friend");

let mockCore = null;
let webProc = null;
let getWebLogs = () => "";
let browser = null;
let noGlBrowser = null;
let base = "";
let cleanupPromise = null;

function killProcessGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    if (noGlBrowser) {
      await noGlBrowser.close().catch(() => {});
      noGlBrowser = null;
    }
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
    if (webProc && webProc.exitCode === null) {
      const proc = webProc;
      const pid = proc.pid;
      killProcessGroup(pid, "SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          killProcessGroup(pid, "SIGKILL");
          resolve();
        }, 4000);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      webProc = null;
    }
    if (mockCore) {
      await mockCore.close().catch(() => {});
      mockCore = null;
    }
    rmSync(fixtureDir, { recursive: true, force: true });
  })();
  return cleanupPromise;
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    void cleanup().finally(() => process.exit(sig === "SIGINT" ? 130 : 143));
  });
}

try {
  const externalWeb = process.env.YUUJINCHOU_EXTERNAL_WEB === "1" ? (process.env.WEB_URL ?? "http://127.0.0.1:2323").replace(/\/$/, "") : "";
  if (externalWeb) {
    base = externalWeb;
  } else {
    const devLock = path.join(ROOT, "apps/web/.next/dev/lock");
    if (existsSync(devLock)) {
      let livePid = 0;
      try {
        const info = JSON.parse(readFileSync(devLock, "utf8"));
        if (typeof info?.pid === "number" && info.pid > 0) {
          process.kill(info.pid, 0);
          livePid = info.pid;
        }
      } catch {}
      assert.equal(
        livePid,
        0,
        `检测到正在运行的 next dev (pid=${livePid}) 占用 apps/web/.next/dev/lock；请先停止外部 dev，或以 SHIN_FRIENDS_LOCAL_DIR 夹具启动后传 YUUJINCHOU_EXTERNAL_WEB=1`,
      );
    }
    const webPort = await pickFreePort();
    base = `http://127.0.0.1:${webPort}`;
    mockCore = await startMockCore(base);
    const launchWeb = () => {
      let logs = "";
      const nextBin = resolveNextBin();
      const proc = spawn(process.execPath, [nextBin, "dev", "-H", "127.0.0.1", "-p", String(webPort)], {
        cwd: path.join(ROOT, "apps/web"),
        env: buildIsolatedWebEnv(fixtureDir, mockCore.url),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      proc.stdout?.on("data", (d) => { logs = (logs + d.toString()).slice(-4000); });
      proc.stderr?.on("data", (d) => { logs = (logs + d.toString()).slice(-4000); });
      return { proc, getLogs: () => logs };
    };
    const launched = launchWeb();
    webProc = launched.proc;
    getWebLogs = launched.getLogs;
    try {
      await waitForUrl(`${base}/yuujinchou`, 60_000);
    } catch (err) {
      throw new Error(`${err.message}\nweb logs:\n${launched.getLogs()}`);
    }
    // 只起隔离环境（夹具仓 + 内存 Mock Core + next dev），不跑断言，留给人工在浏览器里看；Ctrl-C 收拾干净
    if (process.env.YUUJINCHOU_E2E_HOLD === "1") {
      console.log(`HOLD ${base} (fixture ${fixtureDir}, mock core ${mockCore.url}); Ctrl-C to stop`);
      await new Promise(() => {});
    }
  }

  // === 1. HTTP 路由、Sitemap、OG 与未解锁隐私零泄露基线 ===
  assert.equal((await fetch(`${base}/yuujinchou`)).status, 200);
  assert.equal((await fetch(`${base}/yuujinchou/kuon-shin`)).status, 200);
  assert.equal((await fetch(`${base}/yuujinchou/star-friend`)).status, 200);
  assert.equal((await fetch(`${base}/yuujinchou/hidden-draft`)).status, 404, "draft 角色必须返回真实 HTTP 404");
  assert.equal((await fetch(`${base}/yuujinchou/nonexistent-999`)).status, 404, "不存在角色必须返回真实 HTTP 404");
  assert.equal((await fetch(`${base}/yuujinchou/BAD_SLUG!`)).status, 404, "非法 slug 必须返回真实 HTTP 404");

  const sitemapXml = await (await fetch(`${base}/sitemap.xml`)).text();
  assert.ok(sitemapXml.includes("/yuujinchou</loc>"), "sitemap 必须收录 /yuujinchou");
  assert.ok(sitemapXml.includes("/yuujinchou/kuon-shin</loc>"), "sitemap 必须收录公开角色 kuon-shin");
  assert.ok(sitemapXml.includes("/yuujinchou/star-friend</loc>"), "sitemap 必须收录公开角色 star-friend");
  assert.equal(sitemapXml.includes("moon-sealed"), false, "sitemap 严禁收录 locked 角色");
  assert.equal(sitemapXml.includes("hidden-draft"), false, "sitemap 严禁收录 draft 角色");

  const ogPub = await fetch(`${base}/api/og?v=2&type=yuujinchou&slug=kuon-shin`);
  assert.equal(ogPub.status, 200);
  assert.match(ogPub.headers.get("content-type") ?? "", /^image\/png/i);
  const ogLock = await fetch(`${base}/api/og?v=2&type=yuujinchou&slug=moon-sealed`);
  assert.equal(ogLock.status, 404, "locked 角色 /api/og 必须返回 404");
  assert.equal(ogLock.headers.get("cache-control"), "no-store");

  const sealedHtml = await (await fetch(`${base}/yuujinchou/moon-sealed`)).text();
  for (const secret of ["暗面来客", "No.003", "秘密见证", "MOON_SECRET_DESC", "SECRET_991", lockedChar.commentRefId, "moon-sealed/portrait", "moon-sealed/avatar", "scrypt$"]) {
    assert.equal(sealedHtml.includes(secret), false, `未解锁 HTML/RSC 严禁泄露: ${secret}`);
  }
  assert.ok(sealedHtml.includes("旧车站的暗号"), "未解锁封印页应展示非敏感 lockHint");
  assert.match(sealedHtml, /noindex/i, "locked 页必须带 noindex");

  const deniedMedia = await fetch(`${base}/api/yuujinchou/media/moon-sealed/avatar.webp`);
  assert.equal(deniedMedia.status, 404, "未解锁 locked 媒体必须返回 404");
  assert.equal(deniedMedia.headers.get("cache-control"), "private, no-store");

  // === 2. 打开无头浏览器：首页零开销、伴侣显隐与入口导航 ===
  browser = await openBrowser({ port: 9388, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  await browser.setViewport(1440, 900);
  await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `${fakeSocket}
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (t) => { window.__copied.push(String(t)); } },
      });
    `,
  });

  // 2a) 首页零 Live2D 开销 + 伴侣可见
  await browser.goto(`${base}/`, 2500);
  if (mockCore) {
    await waitForCondition(
      browser,
      `Boolean(document.querySelector('.companion-host')?.checkVisibility({ visibilityProperty: true }))`,
      "等待隔离测试首页渲染状态伴侣",
    );
  }
  const homeCheck = await browser.evaluate(`(() => {
    const res = performance.getEntriesByType('resource').map((e) => e.name);
    const live2dLoaded = res.filter((u) => u.includes('local-live2d') || u.includes('rig.webp.json') || u.includes('yuujinchou-live2d'));
    const companion = document.querySelector('.companion-host');
    return {
      live2dCount: live2dLoaded.length,
      companionVisible: Boolean(companion && companion.checkVisibility({ visibilityProperty: true })),
    };
  })()`);
  assert.equal(homeCheck.live2dCount, 0, "首页绝不能加载 Live2D 资产或 chunk");
  if (mockCore) assert.equal(homeCheck.companionVisible, true, "隔离测试首页应显示状态伴侣");

  // 2b) /notebook 零 Live2D 开销
  await browser.goto(`${base}/notebook`, 1500);
  const nbLive2d = await browser.evaluate(`performance.getEntriesByType('resource').filter((e) => e.name.includes('local-live2d') || e.name.includes('rig.webp.json')).length`);
  assert.equal(nbLive2d, 0, "/notebook 绝不能加载 Live2D 资产");

  // 2c) 顶部导航「更多」首位进入 /yuujinchou + 伴侣隐藏 + ⌘K「去处」入口
  await browser.goto(`${base}/`, 2000);
  await waitForCondition(
    browser,
    // 要等水合完：页头水合后会多出语言菜单等按钮，「更多」会往右挪，先量的坐标就悬停不到
    `Object.keys([...document.querySelectorAll('.navigation-List .navigation-Trigger')].find((t) => t.textContent?.trim().startsWith('更多')) ?? {}).some((k) => k.startsWith('__reactProps'))`,
    "等待顶部导航渲染出「更多」触发器并完成水合",
  );
  // 水合后语言菜单等按钮还会再挂上来、把「更多」往右推：每次现量坐标再悬停，最多试三次
  for (let attempt = 1; ; attempt++) {
    const [mx, my] = await browser.evaluate(`(() => {
      const trigger = [...document.querySelectorAll('.navigation-List .navigation-Trigger')].find((t) => t.textContent?.trim().startsWith('更多'));
      const r = trigger.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my + 80 });
    await sleep(300);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my });
    try {
      await waitForCondition(browser, `Boolean(document.querySelector('.navigation-Popup .nav-panel.is-more .nav-category'))`, "展开更多面板看到友人帐入口", 4000);
      break;
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
  const firstMoreHref = await browser.evaluate(`document.querySelector('.navigation-Popup .nav-panel.is-more .nav-category')?.getAttribute('href')`);
  assert.equal(firstMoreHref, "/yuujinchou", "导航「更多」首位必须是 /yuujinchou");
  const [yx, yy] = await browser.evaluate(`(() => {
    const a = document.querySelector('.navigation-Popup .nav-panel.is-more .nav-category[href="/yuujinchou"]');
    const r = a.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", { type, x: yx, y: yy, button: "left", clickCount: 1 });
  }
  await waitForCondition(browser, `location.pathname === '/yuujinchou' && Boolean(document.querySelector('.yuujinchou-observatory'))`, "通过导航进入观星台");
  await sleep(400);
  assert.equal(
    await browser.evaluate(`Boolean(document.querySelector('.companion-host')?.checkVisibility({ visibilityProperty: true }))`),
    false,
    "进入 /yuujinchou 时右下角伴侣必须隐藏",
  );

  // 回首页验证伴侣恢复 + 通过 ⌘K 去处进入 /yuujinchou
  await browser.goto(`${base}/`, 2000);
  if (mockCore) {
    await waitForCondition(
      browser,
      `Boolean(document.querySelector('.companion-host')?.checkVisibility({ visibilityProperty: true }))`,
      "返回首页后状态伴侣必须恢复",
    );
  }
  // 快捷键要等页头水合后才接得住：没打开就再按，最多三次
  for (let attempt = 1; ; attempt++) {
    for (const type of ["keyDown", "keyUp"]) {
      await browser.send("Input.dispatchKeyEvent", { type, modifiers: 4, key: "k", code: "KeyK", windowsVirtualKeyCode: 75 });
    }
    try {
      await waitForCondition(browser, `Boolean(document.querySelector('.search-dialog .search-item[href="/yuujinchou"]'))`, "⌘K 去处显示友人帐", 5000);
      break;
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
  await browser.evaluate(`document.querySelector('.search-dialog .search-item[href="/yuujinchou"]').click()`);
  await waitForCondition(browser, `location.pathname === '/yuujinchou' && Boolean(document.querySelector('.yuujinchou-observatory'))`, "通过 ⌘K 进入观星台");

  // === 3. Live2D 活态：42 件 WebP 200 + canvas 非空 + 切表情/眼镜/全身不重建 canvas ===
  await waitForCondition(
    browser,
    `document.querySelector('[data-yuujinchou-stage="live2d"]')?.getAttribute('data-stage-state') === 'ready'`,
    "等待久遠真 Live2D 舞台就绪",
    20_000,
  );
  await sleep(400);
  const live2dStats = await browser.evaluate(`(async () => {
    const canvas = document.querySelector('[data-yuujinchou-stage="live2d"] canvas');
    window.__y07CanvasRef = canvas;
    const entries = performance.getEntriesByType('resource');
    const l2d = entries.filter((e) => e.name.includes('/api/yuujinchou/local-live2d/kuon-shin/v2/'));
    const webp = l2d.filter((e) => e.name.endsWith('.webp'));
    const external = entries.filter((e) => (e.name.includes('live2d') || e.name.includes('pages.dev') || e.name.includes('r2')) && !e.name.startsWith(location.origin));
    const nonZeroAlpha = await new Promise((resolve) => {
      requestAnimationFrame(() => {
        if (!canvas || canvas.width === 0) return resolve(0);
        const p = document.createElement('canvas');
        p.width = 80; p.height = 100;
        const ctx = p.getContext('2d');
        ctx.drawImage(canvas, 0, 0, 80, 100);
        const d = ctx.getImageData(0, 0, 80, 100).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++;
        resolve(n);
      });
    });
    return {
      rigOk: l2d.some((e) => e.name.endsWith('rig.webp.json') && e.responseStatus === 200),
      webpCount: webp.length,
      webpOk: webp.filter((e) => e.responseStatus === 200).length,
      externalCount: external.length,
      nonZeroAlpha,
      rosterSlugs: [...document.querySelectorAll('.yuujinchou-roster a')].map((a) => a.getAttribute('href')),
    };
  })()`);
  assert.equal(live2dStats.rigOk, true, "rig.webp.json 必须 HTTP 200");
  assert.equal(live2dStats.webpCount, 42, `应加载 42 件 WebP，实际 ${live2dStats.webpCount}`);
  assert.equal(live2dStats.webpOk, 42, "42 件 WebP 必须全部 HTTP 200");
  assert.equal(live2dStats.externalCount, 0, "严禁任何外部 Live2D 请求");
  assert.ok(live2dStats.nonZeroAlpha > 500, `Live2D canvas 像素非空 (${live2dStats.nonZeroAlpha})`);
  assert.equal(live2dStats.rosterSlugs.some((h) => h?.includes("moon-sealed") || h?.includes("hidden-draft")), false, "星座排严禁出现 locked 或 draft 角色");

  // Sweep R1 BUG-03：整个舞台只有一张立绘；就绪后立绘等画布淡入完（320ms）才撤，中间帧不会两层半透明叠出重影
  const posterCheck = await browser.evaluate(`(() => {
    const imgs = [...document.querySelectorAll('.yuujinchou-figure img')];
    const style = imgs[0] && getComputedStyle(imgs[0]);
    return { count: imgs.length, inStage: document.querySelectorAll('[data-yuujinchou-stage] img').length, opacity: style?.opacity, delay: style?.transitionDelay };
  })()`);
  assert.equal(posterCheck.count, 1, `舞台 DOM 只能有 1 张 poster，实际 ${posterCheck.count}`);
  assert.equal(posterCheck.inStage, 0, "Live2D 舞台组件内不得再渲染自己的 poster");
  assert.equal(posterCheck.opacity, "0", "Live2D 就绪后 poster 应撤下");
  assert.equal(posterCheck.delay, "0.32s", "poster 要等画布淡入完 320ms 才撤（立即撤或交叉淡化会露出半透明/重影）");

  // Sweep R1 BUG-04：中文页面拨盘是词典里的中文，不额外标 lang
  const zhDial = await browser.evaluate(`[...document.querySelectorAll('.yuujinchou-dial button')].map((b) => [b.textContent, b.getAttribute('lang')])`);
  assert.deepEqual(zhDial, [["沉静", null], ["好奇", null], ["专注", null], ["微愣", null], ["困倦", null]], `中文拨盘: ${JSON.stringify(zhDial)}`);

  // 5 档表情拨盘全档位校验 + 眼镜/镜头切换 + 三标签切换，验证 aria-pressed 真实切换且 canvas 节点全程未重建
  const dialCount = await browser.evaluate(`document.querySelectorAll('.yuujinchou-dial li button').length`);
  assert.equal(dialCount, 5, `表情拨盘应渲染满 5 档，实际 ${dialCount}`);
  for (let i = 1; i <= 5; i++) {
    await clickSelector(browser, `.yuujinchou-dial li:nth-child(${i}) button`);
    await sleep(80);
    const dialState = await browser.evaluate(`(() => {
      const btns = [...document.querySelectorAll('.yuujinchou-dial li button')];
      return {
        targetPressed: btns[${i - 1}]?.getAttribute('aria-pressed'),
        pressedCount: btns.filter((b) => b.getAttribute('aria-pressed') === 'true').length,
      };
    })()`);
    assert.equal(dialState.targetPressed, "true", `第 ${i} 档表情按钮点击后 aria-pressed 必须为 true`);
    assert.equal(dialState.pressedCount, 1, `第 ${i} 档表情激活时应仅 1 档处于 pressed 状态`);
  }
  // 表情拨盘的发光游标：挂在观测环圆心上转到当前档的角度（-40°..+40°），换档时沿圆弧滑过去而不是原地硬切；
  // 观测环按档位微偏（5 档共 10°），和换人的整格转角加在同一个 rotate 上
  const dialRead = `parseFloat(getComputedStyle(document.querySelector('.yuujinchou-dial-cursor')).rotate) || 0`;
  const ringRead = `parseFloat(getComputedStyle(document.querySelector('.yuujinchou-ring')).rotate) || 0`;
  await sleep(900);
  assert.equal(await browser.evaluate(`document.querySelectorAll('.yuujinchou-dial-cursor').length`), 1, "表情拨盘只能有一颗共享的发光游标");
  assert.ok(Math.abs((await browser.evaluate(dialRead)) - 40) < 0.5, "第 5 档时游标应转到 +40°");
  const ringAt5 = await browser.evaluate(ringRead);
  await clickSelector(browser, ".yuujinchou-dial li:nth-child(1) button");
  await sleep(900);
  assert.ok(Math.abs((await browser.evaluate(dialRead)) + 40) < 0.5, "第 1 档时游标应转到 -40°");
  const ringAt1 = await browser.evaluate(ringRead);
  assert.ok(Math.abs(ringAt5 - ringAt1 - 10) < 0.5, `观测环按表情档位微偏：第 5 档比第 1 档多转 10°，实际 ${ringAt5 - ringAt1}°`);
  const dialGlide = await sampleWhileClicking(browser, ".yuujinchou-dial li:nth-child(5) button", dialRead, 700);
  assert.ok(Math.abs(dialGlide[0] + 40) < 0.5 && Math.abs(dialGlide.at(-1) - 40) < 0.5, `游标应从 -40° 滑到 +40°: ${dialGlide[0]} → ${dialGlide.at(-1)}`);
  assert.ok(dialGlide.some((a) => a > -30 && a < 30), `游标要沿圆弧经过中间角度（不能硬切）: ${JSON.stringify(dialGlide.map((a) => Math.round(a)))}`);
  assert.ok(dialGlide.every((a, i) => i === 0 || a >= dialGlide[i - 1] - 0.01), "游标滑行方向应单调（不回弹乱跳）");
  // 减少动态效果：游标不过渡，点下去下一帧就在新刻位
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const calmDial = await sampleWhileClicking(browser, ".yuujinchou-dial li:nth-child(1) button", dialRead, 200);
  assert.ok(calmDial.slice(1).every((a) => Math.abs(a + 40) < 0.5), `减少动态效果时拨盘游标应瞬间到位: ${JSON.stringify(calmDial)}`);
  assert.equal(await browser.evaluate(`getComputedStyle(document.querySelector('.yuujinchou-dial-cursor')).transitionDuration`), "0s", "减少动态效果时拨盘游标不过渡");
  await browser.send("Emulation.setEmulatedMedia", { features: [] });
  const glassesBefore = await browser.evaluate(`document.querySelector('.yuujinchou-stage-tools button:first-child')?.getAttribute('aria-pressed')`);
  await clickSelector(browser, ".yuujinchou-stage-tools button:first-child");
  await sleep(80);
  const glassesAfter = await browser.evaluate(`document.querySelector('.yuujinchou-stage-tools button:first-child')?.getAttribute('aria-pressed')`);
  assert.notEqual(glassesAfter, glassesBefore, "眼镜切换按钮点击后 aria-pressed 必须切换");

  const cameraBefore = await browser.evaluate(`document.querySelector('.yuujinchou-stage-tools button:nth-child(2)')?.getAttribute('aria-pressed')`);
  await clickSelector(browser, ".yuujinchou-stage-tools button:nth-child(2)");
  await sleep(80);
  const cameraAfter = await browser.evaluate(`document.querySelector('.yuujinchou-stage-tools button:nth-child(2)')?.getAttribute('aria-pressed')`);
  assert.notEqual(cameraAfter, cameraBefore, "全身/半身切换按钮点击后 aria-pressed 必须切换");

  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(2)');
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(3)');
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(1)');
  await sleep(300);
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-yuujinchou-stage="live2d"] canvas') === window.__y07CanvasRef`),
    true,
    "切换全部 5 档表情/眼镜/镜头与三标签期间 Live2D <canvas> DOM 节点不得被重建",
  );

  // === 4. 7 档必验视口检查（1920..360）：零横向溢出、核心元素可见、0 控制台错误 ===
  browser.errors.length = 0;
  for (const [w, h] of VIEWPORTS) {
    await browser.setViewport(w, h);
    await sleep(250);
    const vp = await browser.evaluate(`(() => {
      const stage = document.querySelector('.yuujinchou-stage')?.getBoundingClientRect();
      const dossier = document.querySelector('.yuujinchou-dossier')?.getBoundingClientRect();
      const roster = document.querySelector('.yuujinchou-roster')?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        stageOk: Boolean(stage && stage.width > 120 && stage.height > 120),
        dossierOk: Boolean(dossier && dossier.width > 200 && dossier.height > 120),
        rosterOk: Boolean(roster && roster.width > 100 && roster.height > 40),
        overlapStageDossier: Boolean(stage && dossier && stage.left < dossier.right - 2 && dossier.left < stage.right - 2 && stage.top < dossier.bottom - 2 && dossier.top < stage.bottom - 2),
      };
    })()`);
    assert.ok(vp.overflow <= 1, `视口 ${w}x${h} 出现横向溢出: ${vp.overflow}`);
    assert.equal(vp.stageOk && vp.dossierOk && vp.rosterOk, true, `视口 ${w}x${h} 核心元素不可见: ${JSON.stringify(vp)}`);
    assert.equal(vp.overlapStageDossier, false, `视口 ${w}x${h} 舞台与档案重叠`);
    await rosterGlowRoom(browser, `视口 ${w}x${h} 多人首位选中`);
    await rosterGlowRoom(browser, `视口 ${w}x${h} 单人居中`, { solo: true });
  }
  assert.deepEqual(browser.errors, [], `7 档视口巡检出现控制台错误: ${browser.errors.join(" | ")}`);
  await browser.setViewport(1440, 900);
  await sleep(250);

  // === 5. Advisor R2 分组切人与前进后退断言 + 键盘作用域 ===
  await browser.evaluate(`(() => {
    window.__histLog = [];
    window.__transitionAnims = [];
    const origPush = history.pushState.bind(history);
    const origReplace = history.replaceState.bind(history);
    history.pushState = function(state, title, url) {
      window.__histLog.push({ op: 'push', hasNA: Boolean(state && state.__NA), url: String(url) });
      return origPush(state, title, url);
    };
    history.replaceState = function(state, title, url) {
      window.__histLog.push({ op: 'replace', url: String(url) });
      return origReplace(state, title, url);
    };
    window.__animWatcher = setInterval(() => {
      for (const a of document.getAnimations()) {
        const name = a.animationName ?? '';
        if (/page-leave|page-enter/.test(name)) window.__transitionAnims.push(name);
      }
    }, 16);
  })()`);
  const pvBeforeClick = mockCore ? mockCore.pageviews.length : 0;

  // 5a) 点击切人（久遠真 -> star-friend）
  await clickSelector(browser, '.yuujinchou-roster a[href="/yuujinchou/star-friend"]');
  await waitForCondition(browser, `document.querySelector('.yuujinchou-name')?.textContent?.includes('星野巡')`, "点击星座排切换到星野巡");
  await sleep(300);
  const clickMetrics = await browser.evaluate(`(() => ({
    pathname: location.pathname,
    title: document.title,
    histLog: window.__histLog.slice(),
    transitionAnims: window.__transitionAnims.slice(),
    stageKind: document.querySelector('[data-yuujinchou-stage]')?.getAttribute('data-yuujinchou-stage'),
  }))()`);
  assert.equal(clickMetrics.pathname, "/yuujinchou/star-friend");
  assert.ok(clickMetrics.title.includes("星野巡"), `切人后 document.title 应含星野巡，实际: ${clickMetrics.title}`);
  assert.equal(clickMetrics.stageKind, "portrait", "star-friend 舞台应为静态立绘 portrait");
  assert.deepEqual(clickMetrics.transitionAnims, [], "点击切人不得触发 page-leave/page-enter 整页过渡");
  assert.equal(clickMetrics.histLog.filter((e) => e.op === "push").length, 1, "点击切人应只调用 1 次 pushState");
  assert.equal(clickMetrics.histLog.find((e) => e.op === "push")?.hasNA, true, "pushState 必须保留 Next __NA state");
  assert.equal(clickMetrics.histLog.filter((e) => e.op === "replace").length, 0, "点击切人不得有地址栏打字中间帧 replaceState");
  if (mockCore) assert.equal(mockCore.pageviews.length, pvBeforeClick, "点击切人不得新增 /pageview 上报");

  // 5b) 键盘作用域：焦点在星座排按 ArrowLeft 切回久遠真；焦点在 tablist 按 ArrowRight 只切标签不切人
  await browser.evaluate(`document.querySelector('.yuujinchou-roster a[href="/yuujinchou/star-friend"]')?.focus()`);
  await pressKey(browser, "ArrowLeft");
  await waitForCondition(browser, `document.querySelector('.yuujinchou-name')?.textContent?.includes('久遠')`, "星座排 ArrowLeft 切回久遠真");
  await pressKey(browser, "ArrowRight");
  await waitForCondition(browser, `document.querySelector('.yuujinchou-name')?.textContent?.includes('星野巡')`, "星座排 ArrowRight 切回星野巡");

  await browser.evaluate(`document.querySelector('.yuujinchou-tabs [role="tab"][aria-selected="true"]')?.focus()`);
  await pressKey(browser, "ArrowRight");
  await sleep(200);
  const tabKeyCheck = await browser.evaluate(`(() => ({
    name: document.querySelector('.yuujinchou-name')?.textContent ?? '',
    selectedTab: document.querySelector('.yuujinchou-tabs [role="tab"][aria-selected="true"]')?.textContent ?? '',
  }))()`);
  assert.ok(tabKeyCheck.name.includes("星野巡"), "tablist 内按方向键不得误切角色");
  assert.ok(tabKeyCheck.selectedTab.includes("记忆碎片"), "tablist 内按 ArrowRight 应切换到记忆碎片");

  // 5c) 前进与后退断言（遵循 Advisor R2：不断言地址栏打字动画与 /pageview 次数，严格断言无整页失焦过渡 + 最终地址/舞台/档案一致）
  await browser.evaluate(`window.__transitionAnims = []`);
  await browser.evaluate(`history.back()`);
  await waitForCondition(browser, `location.pathname === '/yuujinchou/kuon-shin' && document.querySelector('.yuujinchou-name')?.textContent?.includes('久遠')`, "后退回久遠真");
  await sleep(450);
  await browser.evaluate(`history.forward()`);
  await waitForCondition(browser, `location.pathname === '/yuujinchou/star-friend' && document.querySelector('.yuujinchou-name')?.textContent?.includes('星野巡')`, "前进回星野巡");
  await sleep(450);
  const popCheck = await browser.evaluate(`({
    pathname: location.pathname,
    stageKind: document.querySelector('[data-yuujinchou-stage]')?.getAttribute('data-yuujinchou-stage'),
    transitionAnims: window.__transitionAnims.slice(),
  })`);
  assert.equal(popCheck.pathname, "/yuujinchou/star-friend");
  assert.equal(popCheck.stageKind, "portrait");
  assert.deepEqual(popCheck.transitionAnims, [], "前进后退不得触发 page-leave/page-enter 整页过渡");
  await browser.evaluate(`clearInterval(window.__animWatcher)`);

  // === 5d. Sweep R1 BUG-01 / BUG-02 / BUG-06：右栏锚定、面板按溢出渐隐、浅色日期对比度（1440×900，星野巡与久遠真） ===
  const dossierTops = `(() => Object.fromEntries(['.yuujinchou-kicker', '.yuujinchou-name', '.yuujinchou-tabs'].map((sel) => [sel, document.querySelector(sel).getBoundingClientRect().top + scrollY])))()`;
  const topsByTab = [];
  for (const i of [1, 2, 3, 1]) {
    await clickSelector(browser, `.yuujinchou-tabs [role="tab"]:nth-child(${i})`);
    await sleep(120);
    topsByTab.push(await browser.evaluate(dossierTops));
  }
  for (const tops of topsByTab.slice(1)) {
    for (const [sel, top] of Object.entries(tops)) {
      assert.ok(Math.abs(top - topsByTab[0][sel]) <= 1, `切标签时 ${sel} 上下跳了 ${top - topsByTab[0][sel]}px`);
    }
  }
  // 标签栏底线上唯一一颗亮星：量出选中标签文字的中线，沿星轨滑过去；新面板从所在一侧横着淡入。逐帧量，全程右栏 |Δtop| ≤ 1
  const starRead = `(() => { const s = document.querySelector('.yuujinchou-tabs-star'); const t = document.querySelector('.yuujinchou-tabs'); return s.getBoundingClientRect().left + s.offsetWidth / 2 - t.getBoundingClientRect().left; })()`;
  const tabCenter = `(() => { const b = document.querySelector('.yuujinchou-tabs [role="tab"][aria-selected="true"]'); const cs = getComputedStyle(b); const pl = parseFloat(cs.paddingLeft); const pr = parseFloat(cs.paddingRight); return b.offsetLeft + pl + (b.offsetWidth - pl - pr) / 2; })()`;
  const panelRead = `(() => { const p = document.querySelector('.yuujinchou-panel:not([hidden])'); return { enter: p?.dataset.enter ?? null, anims: p ? p.getAnimations().map((a) => a.animationName) : [] }; })()`;
  await sleep(400);
  assert.equal(await browser.evaluate(`document.querySelectorAll('.yuujinchou-tabs-star').length`), 1, "标签栏只能有一颗共享亮星");
  const center1 = await browser.evaluate(tabCenter);
  assert.ok(Math.abs((await browser.evaluate(starRead)) - center1) <= 1.5, "亮星应停在当前标签文字的中线上");
  for (const [to, dir] of [[3, "next"], [1, "prev"]]) {
    const frames = await sampleWhileClicking(browser, `.yuujinchou-tabs [role="tab"]:nth-child(${to})`, `({ x: ${starRead}, tops: ${dossierTops}, panel: ${panelRead} })`, 700);
    const end = await browser.evaluate(tabCenter);
    const start = frames[0].x;
    assert.ok(Math.abs(frames.at(-1).x - end) <= 1.5, `切到第 ${to} 个标签后亮星应落在它的中线上: ${frames.at(-1).x} vs ${end}`);
    const lo = Math.min(start, end) + 4;
    const hi = Math.max(start, end) - 4;
    assert.ok(frames.some((f) => f.x > lo && f.x < hi), `亮星要沿底线滑过去（中途帧应在两端之间）: ${JSON.stringify(frames.map((f) => Math.round(f.x)))}`);
    assert.ok(frames.some((f) => f.panel.enter === dir && f.panel.anims.includes("yuujinchou-panel-in")), `新面板应带 data-enter="${dir}" 播放横移淡入`);
    for (const f of frames) {
      for (const [sel, top] of Object.entries(f.tops)) {
        assert.ok(Math.abs(top - frames[0].tops[sel]) <= 1, `切标签过渡中 ${sel} 上下跳了 ${top - frames[0].tops[sel]}px`);
      }
    }
  }
  // 减少动态效果：亮星、拨盘游标不过渡，面板不横移，下一帧就到位
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const calmFrames = await sampleWhileClicking(browser, '.yuujinchou-tabs [role="tab"]:nth-child(2)', `({ x: ${starRead}, panel: ${panelRead} })`, 300);
  const center2 = await browser.evaluate(tabCenter);
  assert.ok(calmFrames.slice(1).every((f) => Math.abs(f.x - center2) <= 1.5 && f.panel.anims.length === 0), `减少动态效果时亮星应瞬间到位、面板不播动画: ${JSON.stringify(calmFrames.slice(0, 4))}`);
  await browser.send("Emulation.setEmulatedMedia", { features: [] });
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(1)');
  await sleep(400);
  // 记忆碎片两条带图，面板里放不下：下面还有内容时才渐隐，滚到底撤掉
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(2)');
  await sleep(150);
  const memFade = await browser.evaluate(`(async () => {
    const panel = document.querySelector('.yuujinchou-panel:not([hidden])');
    const overflowing = panel.scrollHeight > panel.clientHeight + 1;
    const before = panel.hasAttribute('data-overflow-bottom');
    const maskBefore = getComputedStyle(panel).maskImage;
    panel.scrollTop = panel.scrollHeight;
    await new Promise((r) => setTimeout(r, 120));
    const after = panel.hasAttribute('data-overflow-bottom');
    const maskAfter = getComputedStyle(panel).maskImage;
    panel.scrollTop = 0;
    return { overflowing, before, maskBefore, after, maskAfter };
  })()`);
  assert.equal(memFade.before, memFade.overflowing, `记忆面板渐隐标记应与是否溢出一致: ${JSON.stringify(memFade)}`);
  if (memFade.overflowing) assert.notEqual(memFade.maskBefore, "none", "溢出且没滚到底时下沿应渐隐");
  assert.equal(memFade.after, false, "滚到底后渐隐标记应撤掉");
  assert.equal(memFade.maskAfter, "none", "滚到底后不得再有遮罩");

  // 浅色黄昏：称号日期完整用 --muted-foreground，对比度达 WCAG AA
  await browser.evaluate(`document.documentElement.dataset.theme = 'light'`);
  await sleep(200);
  const timeContrast = await browser.evaluate(`(() => {
    const probe = document.createElement('canvas').getContext('2d');
    const rgba = (css) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data]; };
    const lum = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const bg = rgba(getComputedStyle(document.body).backgroundColor);
    const fg = rgba(getComputedStyle(document.querySelector('.yuujinchou-titles time')).color);
    const a = fg[3] / 255;
    const mixed = fg.slice(0, 3).map((c, i) => c * a + bg[i] * (1 - a));
    const [l1, l2] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
    return { ratio: (l1 + 0.05) / (l2 + 0.05), alpha: fg[3] };
  })()`);
  assert.equal(timeContrast.alpha, 255, "称号日期颜色不得再混透明");
  assert.ok(timeContrast.ratio >= 4.5, `浅色主题称号日期对比度 ${timeContrast.ratio.toFixed(2)} < 4.5`);
  await rosterGlowRoom(browser, "浅色 多人末位选中");

  // 「档案」面板：先量没滚时的渐隐标记、遮罩和最后一条留声出处是否完整可见，再滚到底重量一遍，最后滚回顶
  const profileFade = `(async () => {
    const panel = document.querySelector('.yuujinchou-panel:not([hidden])');
    const read = () => {
      const small = [...panel.querySelectorAll('.yuujinchou-quotes small')].at(-1);
      const p = panel.getBoundingClientRect();
      const r = small?.getBoundingClientRect();
      return { faded: panel.hasAttribute('data-overflow-bottom'), mask: getComputedStyle(panel).maskImage, tailInside: Boolean(r && r.bottom <= p.bottom && r.top >= p.top), tail: small?.textContent };
    };
    const overflowing = panel.scrollHeight > panel.clientHeight + 1;
    const before = read();
    panel.scrollTop = panel.scrollHeight;
    for (let i = 0; i < 20 && panel.hasAttribute('data-overflow-bottom'); i++) await new Promise((r) => setTimeout(r, 50));
    const after = read();
    panel.scrollTop = 0;
    return { overflowing, before, after };
  })()`;
  const settlePanel = `(() => { const p = document.querySelector('.yuujinchou-panel:not([hidden])'); return Boolean(p) && p.getAnimations().length === 0; })()`;

  // 星野巡（短文案）「档案」：内容放得下，不渐隐、没有遮罩，留声最后一条出处不用滚就完整在面板里
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(1)');
  await waitForCondition(browser, settlePanel, "星野巡档案面板入场停稳");
  const starProfile = await browser.evaluate(profileFade);
  assert.equal(starProfile.overflowing, false, `星野巡短档案在 1440×900 面板里应放得下: ${JSON.stringify(starProfile)}`);
  assert.equal(starProfile.before.faded, false, `档案放得下时不得渐隐: ${JSON.stringify(starProfile)}`);
  assert.equal(starProfile.before.mask, "none", "档案放得下时不得有遮罩");
  assert.equal(starProfile.before.tailInside, true, `放得下时留声最后一条出处应不用滚就完整在面板里: ${JSON.stringify(starProfile)}`);

  // 久遠真（第一人称定稿长文案）「档案」：放不下时下沿渐隐，滚到底撤掉渐隐，最后一条留声出处完整露出来
  await clickSelector(browser, '.yuujinchou-roster a[href="/yuujinchou/kuon-shin"]');
  await waitForCondition(browser, `document.querySelector('.yuujinchou-name')?.textContent?.includes('久遠')`, "切回久遠真看档案底部");
  await sleep(400);
  await rosterGlowRoom(browser, "浅色 多人首位选中");
  await rosterGlowRoom(browser, "浅色 单人居中", { solo: true });
  const kuonTops = await browser.evaluate(dossierTops);
  for (const [sel, top] of Object.entries(kuonTops)) {
    if (sel !== '.yuujinchou-tabs') assert.ok(Math.abs(top - topsByTab[0][sel]) <= 1, `换人时 ${sel} 上下跳了 ${top - topsByTab[0][sel]}px`);
  }
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(1)');
  await waitForCondition(browser, settlePanel, "久遠真档案面板入场停稳");
  const kuonProfile = await browser.evaluate(profileFade);
  assert.equal(kuonProfile.before.faded, kuonProfile.overflowing, `久遠真档案渐隐标记应与是否溢出一致: ${JSON.stringify(kuonProfile)}`);
  if (kuonProfile.overflowing) assert.notEqual(kuonProfile.before.mask, "none", "久遠真档案溢出且没滚到底时下沿应渐隐");
  assert.equal(kuonProfile.after.faded, false, `久遠真档案滚到底后渐隐标记应撤掉: ${JSON.stringify(kuonProfile)}`);
  assert.equal(kuonProfile.after.mask, "none", "久遠真档案滚到底后不得再有遮罩");
  assert.equal(kuonProfile.after.tailInside, true, `滚到底后留声最后一条出处应完整在面板里: ${JSON.stringify(kuonProfile)}`);
  // 渐隐那条路径不能两处都空过：记忆碎片或久遠真档案至少有一处真的放不下
  assert.ok(memFade.overflowing || kuonProfile.overflowing, `记忆碎片与久遠真档案都没溢出，渐隐路径没被测到: ${JSON.stringify({ mem: memFade.overflowing, kuon: kuonProfile.overflowing })}`);
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await clickSelector(browser, '.yuujinchou-roster a[href="/yuujinchou/star-friend"]');
  await waitForCondition(browser, `document.querySelector('.yuujinchou-name')?.textContent?.includes('星野巡')`, "回到星野巡继续三标签检查");
  await sleep(300);

  // === 6. 三标签（档案安全 Markdown + 记忆灯箱 + 回应发评刷新）与复制直链 ===
  // 6a) 档案标签：确认原始 <b> 不变成粗体元素、安全链接有 target=_blank
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(1)');
  await sleep(150);
  const mdSafe = await browser.evaluate(`(() => {
    const first = document.querySelector('.yuujinchou-first');
    const a = first?.querySelector('a');
    return {
      hasRawBTag: Boolean(first?.querySelector('b')),
      textHasLiteral: first?.textContent?.includes('原始标签'),
      linkHref: a?.getAttribute('href'),
      linkRel: a?.getAttribute('rel'),
    };
  })()`);
  assert.equal(mdSafe.hasRawBTag, false, "原始 HTML 标签不得作为 DOM 渲染");
  assert.equal(mdSafe.linkHref, "https://sin6626.me");
  assert.match(mdSafe.linkRel ?? "", /noopener/);

  // 6b) 复制直链
  await clickSelector(browser, ".yuujinchou-copy");
  await sleep(200);
  assert.equal(await browser.evaluate(`window.__copied.at(-1)`), `${base}/yuujinchou/star-friend`, "一键复制直链应准确写入完整角色 URL");

  // 6c) 记忆碎片配图灯箱打开与 Esc 关闭
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(2)');
  await waitForCondition(browser, `Boolean(document.querySelector('.yuujinchou-memory-zoom img')?.complete)`, "等待记忆配图加载");
  await clickSelector(browser, ".yuujinchou-memory-zoom");
  await waitForCondition(browser, `Boolean(document.querySelector('.lightbox-image, [role="dialog"] img'))`, "记忆配图灯箱应打开");
  await pressKey(browser, "Escape");
  await waitForCondition(browser, `!document.querySelector('.lightbox-image')`, "按 Esc 应关闭灯箱");

  // 6d) 回应标签：提交游客评论并在无整页刷新下自动刷新显示新评论（仅写入内存 Mock Core）
  await clickSelector(browser, '.yuujinchou-tabs [role="tab"]:nth-child(3)');
  await waitForCondition(browser, `Boolean(document.querySelector('.yuujinchou-replies form.comment-form'))`, "回应标签挂载真实 CommentForm");
  if (mockCore) {
    const commentText = "观星台 E2E 隔离评论测试 2026";
    await browser.evaluate(`(() => {
      const form = document.querySelector('.yuujinchou-replies form.comment-form');
      const setVal = (name, val) => {
        const el = form.querySelector('[name="' + name + '"]');
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('author', '观星访客');
      setVal('mail', 'guest@example.com');
      setVal('text', ${JSON.stringify(commentText)});
      form.requestSubmit();
    })()`);
    await waitForCondition(
      browser,
      `document.querySelector('.yuujinchou-replies')?.textContent?.includes(${JSON.stringify(commentText)})`,
      "评论提交后无刷新自动刷新回应列表",
    );
    assert.equal(mockCore.commentPosts.length, 1);
    assert.equal(mockCore.commentPosts[0].refType, "Yuujinchou");
    assert.equal(mockCore.commentPosts[0].refId, starChar.commentRefId);
    // Sweep R1 BUG-02：新评论（作者和正文）滚进面板里看得见，不被裁切或淡掉
    await sleep(900);
    const fresh = await browser.evaluate(`(() => {
      const panel = document.querySelector('.yuujinchou-replies');
      const comment = [...panel.querySelectorAll('.comment')].find((node) => node.textContent.includes(${JSON.stringify(commentText)}));
      const p = panel.getBoundingClientRect();
      const r = comment?.getBoundingClientRect();
      const fade = panel.hasAttribute('data-overflow-bottom') ? 32 : 0;
      return { found: Boolean(comment), top: r && r.top - p.top, bottom: r && p.bottom - fade - r.bottom };
    })()`);
    assert.equal(fresh.found, true);
    assert.ok(fresh.top >= 0 && fresh.bottom >= 0, `新评论应完整露在面板可见区（不在渐隐里）: ${JSON.stringify(fresh)}`);
  }

  // === 7. 禁用 WebGL2 平滑降级测试 ===
  noGlBrowser = await openBrowser({ port: 9389 });
  await noGlBrowser.setViewport(1280, 800);
  await noGlBrowser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        if (type === 'webgl2') return null;
        return origGetContext.call(this, type, ...args);
      };
    `,
  });
  await noGlBrowser.goto(`${base}/yuujinchou/kuon-shin`, 2500);
  await waitForCondition(
    noGlBrowser,
    `document.querySelector('[data-yuujinchou-stage="live2d"]')?.getAttribute('data-stage-state') === 'fallback'`,
    "禁用 WebGL2 时必须平滑降级为 fallback",
  );
  const fallbackCheck = await noGlBrowser.evaluate(`(() => {
    const img = document.querySelector('.yuujinchou-figure img');
    return {
      posterOk: Boolean(img && img.complete && img.naturalWidth > 0),
      posterCount: document.querySelectorAll('.yuujinchou-figure img').length,
      posterOpacity: img && getComputedStyle(img).opacity,
      hasDial: Boolean(document.querySelector('.yuujinchou-dial')),
    };
  })()`);
  assert.equal(fallbackCheck.posterOk, true, "降级时必须展示静态 poster");
  assert.equal(fallbackCheck.posterCount, 1, "降级时舞台也只能有 1 张 poster");
  assert.equal(fallbackCheck.posterOpacity, "1", "降级时 poster 完整不透明");
  assert.equal(fallbackCheck.hasDial, false, "降级时必须隐藏表情拨盘");
  assert.deepEqual(noGlBrowser.errors, [], `禁用 WebGL2 降级不得有控制台错误: ${noGlBrowser.errors.join(" | ")}`);
  await noGlBrowser.close();
  noGlBrowser = null;

  // === 7b. Sweep R1 BUG-04：/en 拨盘走界面词典；缺译文的那档显示中文并标 lang="zh-CN"（中日文字距跟着生效） ===
  await browser.setViewport(1440, 900);
  await browser.goto(`${base}/en/yuujinchou/kuon-shin`, 2500);
  await waitForCondition(browser, `document.querySelectorAll('.yuujinchou-dial button').length === 5`, "英文页面表情拨盘渲染");
  const enDial = await browser.evaluate(`[...document.querySelectorAll('.yuujinchou-dial button')].map((b) => ({ text: b.textContent, lang: b.getAttribute('lang'), title: b.title, spacing: (parseFloat(getComputedStyle(b).letterSpacing) || 0) / parseFloat(getComputedStyle(b).fontSize) }))`);
  assert.deepEqual(enDial.map((b) => [b.text, b.lang]), [["Calm", null], ["Curious", null], ["Focused", null], ["Startled", null], ["困倦", "zh-CN"]], `英文拨盘: ${JSON.stringify(enDial)}`);
  assert.equal(enDial[0].title, "Calm, seeking truth", "拨盘 title 用词典 label 的译文");
  assert.ok(enDial[0].spacing < 0.05, `英文表情不拉中日文字距: ${enDial[0].spacing}em`);
  assert.ok(Math.abs(enDial[4].spacing - 0.12) < 0.005, `回落中文的表情要有 0.12em 的中日文字距: ${enDial[4].spacing}em`);

  // === 7c. Sweep R1 BUG-05：手机上复制、表情、眼镜/镜头按钮的可点范围 ≥ 44px（看起来仍是 28/32px） ===
  for (const [w, h] of [[390, 844], [360, 780]]) {
    await browser.setViewport(w, h);
    await browser.goto(`${base}/yuujinchou/kuon-shin`, 2500);
    await waitForCondition(browser, `Boolean(document.querySelector('.yuujinchou-expr-group button'))`, `手机 ${w} 表情按钮`);
    const hits = await browser.evaluate(`(async () => {
      const results = [];
      for (const sel of ['.yuujinchou-copy', '.yuujinchou-expr-group > button', '.yuujinchou-expr-tools button']) {
        for (const button of document.querySelectorAll(sel)) {
          button.scrollIntoView({ block: 'center' });
          await new Promise((r) => requestAnimationFrame(() => r()));
          const r = button.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const reach = (dx, dy) => document.elementFromPoint(cx + dx, cy + dy)?.closest('button') === button;
          // 页面视图过渡播放时命中测试落在根元素上：等中心按得到再量
          for (let i = 0; i < 40 && !reach(0, 0); i++) await new Promise((done) => setTimeout(done, 50));
          // 以中心为准，左右、上下各 ±40px 逐点数还按得到它的点数，就是可点范围的宽和高
          let width = 0;
          let height = 0;
          for (let d = -40; d <= 40; d++) {
            if (reach(d, 0)) width++;
            if (reach(0, d)) height++;
          }
          results.push({ sel, visual: Math.round(r.width) + 'x' + Math.round(r.height), width, height });
        }
      }
      return results;
    })()`);
    for (const hit of hits) {
      assert.ok(hit.width >= 44 && hit.height >= 44, `手机 ${w}: ${hit.sel} 可点范围不足 44px: ${JSON.stringify(hit)}`);
    }
    // 手机表情栏：选中底片沿这一排滑到被按下的那颗按钮
    await clickSelector(browser, ".yuujinchou-expr-group > button:nth-of-type(1)");
    await sleep(500);
    const glideLeft = `document.querySelector('.yuujinchou-expr-glide').getBoundingClientRect().left`;
    const pillFrames = await sampleWhileClicking(browser, ".yuujinchou-expr-group > button:nth-of-type(5)", glideLeft, 600);
    const pill = await browser.evaluate(`(() => { const p = document.querySelector('.yuujinchou-expr-group > button[aria-pressed="true"]').getBoundingClientRect(); const g = document.querySelector('.yuujinchou-expr-glide').getBoundingClientRect(); return { p: [p.left, p.width], g: [g.left, g.width], pressed: [...document.querySelectorAll('.yuujinchou-expr-group > button')].findIndex((b) => b.getAttribute('aria-pressed') === 'true') }; })()`);
    assert.equal(pill.pressed, 4, `手机 ${w}: 第 5 档应被按下`);
    assert.ok(Math.abs(pill.g[0] - pill.p[0]) <= 1 && Math.abs(pill.g[1] - pill.p[1]) <= 1, `手机 ${w}: 底片应停在被按下的按钮上: ${JSON.stringify(pill)}`);
    assert.ok(pillFrames.some((x) => x > pillFrames[0] + 4 && x < pill.p[0] - 4), `手机 ${w}: 底片要滑过去（中途帧应在两端之间）: ${JSON.stringify(pillFrames.map(Math.round))}`);
    assert.ok(await browser.evaluate(`document.documentElement.scrollWidth - innerWidth <= 1`), `手机 ${w} 不得横向溢出`);

    // 封印页（S3）在手机上：赤道仪在上、档案在下，小眼睛和启封箭头都是实打实的 44×44、并排不重叠、按得到，不横向溢出
    await browser.goto(`${base}/yuujinchou/moon-sealed`, 2000);
    const sealPhone = await browser.evaluate(`(() => {
      const rect = (sel) => document.querySelector(sel).getBoundingClientRect();
      const peek = rect('.yuujinchou-seal-peek');
      const send = rect('.yuujinchou-seal-send');
      const hit = (r, sel) => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === document.querySelector(sel);
      return {
        peek: [peek.width, peek.height], send: [send.width, send.height], gap: send.left - peek.right,
        hits: hit(peek, '.yuujinchou-seal-peek') && hit(send, '.yuujinchou-seal-send'),
        stacked: rect('.yuujinchou-seal-instrument').bottom <= rect('.yuujinchou-seal-dossier').top + 1,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    assert.ok(sealPhone.peek[0] >= 44 && sealPhone.peek[1] >= 44 && sealPhone.send[0] >= 44 && sealPhone.send[1] >= 44, `手机 ${w}: 封印页按钮可点范围不足 44px: ${JSON.stringify(sealPhone)}`);
    assert.ok(sealPhone.gap >= -0.5 && sealPhone.hits && sealPhone.stacked && sealPhone.overflow <= 1, `手机 ${w}: 封印页排版: ${JSON.stringify(sealPhone)}`);
  }
  await browser.setViewport(1440, 900);

  // === 8. /debug 友人帐全态展示无报错 ===
  browser.errors.length = 0;
  await browser.goto(`${base}/debug#debug-yuujinchou-states`, 2500);
  const debugOk = await browser.evaluate(`Boolean(document.querySelector('#debug-yuujinchou-live2d')) && Boolean(document.querySelector('#debug-yuujinchou-states'))`);
  assert.equal(debugOk, true, "/debug 必须包含友人帐 Live2D 与全态预览块");
  assert.deepEqual(browser.errors, [], `/debug 友人帐预览块报错: ${browser.errors.join(" | ")}`);

  // === 9. locked 角色解锁、locked A -> public B -> 刷新 -> 后退、改密作废与限流 ===
  await browser.goto(`${base}/yuujinchou/moon-sealed`, 2000);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('.yuujinchou-sealed'))`), true, "未解锁应渲染封印页");
  assert.ok(await browser.evaluate(`document.querySelector('.yuujinchou-seal-hint')?.textContent?.includes('旧车站的暗号')`), "封印页应展示 lockHint");
  // S3 · 偏置天象仪：赤道仪替掉人形剪影，整页零图片、零友人帐媒体请求；标题、眉标只有匿名文案
  const sealShape = await browser.evaluate(`({
    armillary: Boolean(document.querySelector('.yuujinchou-sealed .yuujinchou-armillary')),
    silhouette: Boolean(document.querySelector('.yuujinchou-silhouette')),
    imgs: document.querySelectorAll('.yuujinchou-sealed img').length,
    media: performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/yuujinchou/media/')).length,
    ruler: document.querySelectorAll('.yuujinchou-seal-ruler span').length,
    phase: document.querySelector('.yuujinchou-sealed').dataset.seal,
    title: document.querySelector('.yuujinchou-seal-title')?.textContent,
    width: document.querySelector('.yuujinchou-sealed').getBoundingClientRect().width,
  })`);
  assert.equal(sealShape.armillary, true, "封印页应画赤道仪");
  assert.equal(sealShape.silhouette, false, "封印页不得再有人形剪影");
  assert.equal(sealShape.imgs, 0, "封印页不得有任何 <img>");
  assert.equal(sealShape.media, 0, "封印页不得请求任何友人帐媒体");
  assert.equal(sealShape.ruler, 5, "启封标尺应有 0/8/16/24/32 五个刻度数");
  assert.equal(sealShape.phase, "idle");
  assert.equal(sealShape.title, "此页已由星印封存");
  assert.ok(sealShape.width <= 896.5, `封印页整组应收在 56rem 版心内: ${sealShape.width}`);
  // 显示口令的小眼睛：默认 password，点一下变 text（中文输入法能用），aria-pressed / aria-label 跟着换，光标回到输入框；再点切回去
  const peekState = `(() => { const i = document.querySelector('.yuujinchou-seal-input'); const b = document.querySelector('.yuujinchou-seal-peek'); return [i.type, b.getAttribute('aria-pressed'), b.getAttribute('aria-label'), document.activeElement === i]; })()`;
  assert.deepEqual((await browser.evaluate(peekState)).slice(0, 3), ["password", "false", "显示口令"]);
  await clickSelector(browser, ".yuujinchou-seal-peek");
  await sleep(150);
  assert.deepEqual(await browser.evaluate(peekState), ["text", "true", "隐藏口令", true], "小眼睛点开后口令应以明文显示并聚焦输入框");
  await clickSelector(browser, ".yuujinchou-seal-peek");
  await sleep(150);
  assert.deepEqual((await browser.evaluate(peekState)).slice(0, 3), ["password", "false", "显示口令"], "再点一次应切回 password");
  const peekBox = await browser.evaluate(`[document.querySelector('.yuujinchou-seal-peek').offsetWidth, document.querySelector('.yuujinchou-seal-peek').offsetHeight]`);
  assert.ok(peekBox[0] >= 44 && peekBox[1] >= 44, `小眼睛可点范围应 ≥ 44×44: ${peekBox}`);
  // 启封标尺：打了几个字游标滑到第几格（32 格），清空回到 0
  const typeInto = (value) => browser.evaluate(`(() => {
    const input = document.querySelector('.yuujinchou-seal-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const cursorAt = `(() => { const c = document.querySelector('.yuujinchou-seal-cursor').getBoundingClientRect(); const r = document.querySelector('.yuujinchou-seal-ruler').getBoundingClientRect(); return { at: c.left + c.width / 2 - r.left, width: r.width }; })()`;
  await typeInto("abcdefg");
  await sleep(450);
  const cursor7 = await browser.evaluate(cursorAt);
  assert.ok(Math.abs(cursor7.at - (7 / 32) * cursor7.width) <= 1.5, `打 7 个字游标应在第 7 格: ${JSON.stringify(cursor7)}`);
  await typeInto("");
  await sleep(450);
  assert.ok(Math.abs((await browser.evaluate(cursorAt)).at) <= 1.5, "清空后游标应回到 0");

  const submitPass = async (pwd) => {
    await browser.evaluate(`(() => {
      const input = document.querySelector('.yuujinchou-seal-input');
      const form = document.querySelector('.yuujinchou-seal-form');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(pwd)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      form.requestSubmit();
    })()`);
  };

  // 先输错 1 次确认错误提示与错码抖动标记
  await submitPass("wrong-pass-01");
  await waitForCondition(browser, `Boolean(document.querySelector('.yuujinchou-seal-error')?.textContent?.trim())`, "输错口令应展示错误提示");
  assert.equal(
    await browser.evaluate(`Boolean(document.querySelector('.yuujinchou-seal-line[data-error]'))`),
    true,
    "输错口令后口令横线必须挂载 data-error 错码抖动标记",
  );
  assert.deepEqual(
    await browser.evaluate(`[document.querySelector('.yuujinchou-sealed').dataset.seal, Boolean(document.querySelector('.yuujinchou-seal-field[data-error] .yuujinchou-seal-ruler')), document.querySelector('.yuujinchou-seal-input').value]`),
    ["error", true, ""],
    "输错后整页进入 error 态（星印泛红、刻度圈轻颤），标尺跟着横线一起晃、输入框清空",
  );

  // 输对口令 -> 写入 httpOnly Cookie 并重载显示完整角色
  await submitPass(LOCK_PASS_1);
  await waitForCondition(browser, `Boolean(document.querySelector('.yuujinchou-observatory')) && document.querySelector('.yuujinchou-name')?.textContent?.includes('暗面来客')`, "输对口令后应展示暗面来客完整观星台");
  // 等待 location.reload() 后的页面完成 React 客户端水合
  await sleep(1800);
  const { result: cookieRes } = await browser.send("Network.getCookies", { urls: [base] });
  const unlockCookie = cookieRes.cookies.find((c) => c.name === "yuujinchou-unlock-moon-sealed");
  assert.ok(unlockCookie && unlockCookie.httpOnly, "解锁 Cookie 必须带 httpOnly 标志");

  // 带有效解锁 Cookie 请求 locked 媒体返回 200 + private, no-store
  const mediaOk = await browser.evaluate(`(async () => {
    const res = await fetch('/api/yuujinchou/media/moon-sealed/avatar.webp');
    return { status: res.status, cc: res.headers.get('cache-control') };
  })()`);
  assert.equal(mediaOk.status, 200);
  assert.equal(mediaOk.cc, "private, no-store");

  // locked A (moon-sealed) 已解锁 -> 切公开 B (star-friend) -> 刷新 B -> 后退到 A
  await clickSelector(browser, '.yuujinchou-roster a[href="/yuujinchou/star-friend"]');
  await waitForCondition(browser, `location.pathname === '/yuujinchou/star-friend' && document.querySelector('.yuujinchou-name')?.textContent?.includes('星野巡')`, "从已解锁 locked A 切到公开 B");
  const bSsrHtml = await (await fetch(`${base}/yuujinchou/star-friend`, { headers: { Cookie: `${unlockCookie.name}=${unlockCookie.value}` } })).text();
  assert.equal(bSsrHtml.includes("暗面来客") || bSsrHtml.includes("SECRET_991"), false, "公开 B 的 SSR HTML/RSC 严禁混入 locked A 任何字段");
  await browser.send("Page.reload");
  await sleep(3000);
  await browser.evaluate(`setTimeout(() => history.back(), 0); true`);
  await waitForCondition(browser, `location.pathname === '/yuujinchou/moon-sealed' && document.querySelector('.yuujinchou-name')?.textContent?.includes('暗面来客')`, "刷新 B 后退回 A 应完整重载回暗面来客且不残留 B");

  // CLI 改密重编 -> 旧 Cookie 立即作废退回封印页
  runCli(fixtureDir, ["character", "lock", "moon-sealed", "--password-stdin", "--hint", "旧车站的暗号"], `${LOCK_PASS_2}\n`);
  runCli(fixtureDir, ["build"]);
  await browser.goto(`${base}/yuujinchou/moon-sealed`, 2000);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('.yuujinchou-sealed'))`), true, "CLI 改密重编后旧 Cookie 必须立即作废");

  // 连续输错触发限流（等待每次 Server Action 返回解锁输入框后再提交下一次，直到触顶报限流）
  for (let i = 0; i < 10; i++) {
    await waitForCondition(browser, `document.querySelector('.yuujinchou-seal-input')?.disabled === false`, `等待输入框就绪 #${i}`);
    await submitPass(`wrong-burst-${i}`);
    await sleep(220);
    await waitForCondition(browser, `document.querySelector('.yuujinchou-seal-input')?.disabled === false`, `等待口令校验返回 #${i}`);
    if (await browser.evaluate(`Boolean(document.querySelector('.yuujinchou-seal-error')?.textContent?.includes('分钟'))`)) break;
  }
  await submitPass(LOCK_PASS_2);
  await waitForCondition(browser, `document.querySelector('.yuujinchou-seal-error')?.textContent?.includes('分钟')`, "超过 10 次失败后必须触发限流提示");
  assert.deepEqual(
    await browser.evaluate(`[document.querySelector('.yuujinchou-sealed').dataset.seal, document.querySelector('.yuujinchou-seal-input').disabled]`),
    ["limited", false],
    "限流时整页进入 limited 态（仪器变暗、横线变虚），输入框仍可再试（由服务端判定）",
  );

  // === 10. Webhook /api/webhooks/yuujinchou：非法签名 401 + 合法签名 200 刷新缓存 ===
  const pushBody = JSON.stringify({ ref: "refs/heads/main" });
  const badWh = await fetch(`${base}/api/webhooks/yuujinchou`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-github-event": "push", "x-hub-signature-256": `sha256=${"0".repeat(64)}` },
    body: pushBody,
  });
  assert.equal(badWh.status, 401, "非法 Webhook 签名必须返回 401");

  const updatedSummary = "Webhook 刷新后的星图摘要_UPDATED";
  runCli(fixtureDir, ["character", "edit", "star-friend", "--summary", updatedSummary]);
  runCli(fixtureDir, ["build"]);

  const validSig = `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(pushBody).digest("hex")}`;
  const okWh = await fetch(`${base}/api/webhooks/yuujinchou`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-github-event": "push", "x-hub-signature-256": validSig },
    body: pushBody,
  });
  assert.equal(okWh.status, 200, "合法 Webhook 签名必须返回 200");
  assert.deepEqual(await okWh.json(), { event: "push", revalidated: true });
  const refreshedHtml = await (await fetch(`${base}/yuujinchou/star-friend`)).text();
  assert.ok(refreshedHtml.includes(updatedSummary), "Webhook 触发后应立即刷新并返回最新角色摘要");

  assert.equal(/upgrade recommendation|security vulnerability/i.test(getWebLogs()), false, "隔离 next dev 日志中不得出现 Next agentUpgrade 升级自杀提示");
  console.log("PASS yuujinchou full-path E2E: 7 viewports, Live2D 42 WebP + fallback, companion hide/restore, R2 click/back/forward switch, keyboard scope, lightbox, isolated comment loop, locked seal/rate-limit/rotate-invalidate, webhook & Sweep R1 regressions (anchored dossier, overflow-only fade, new comment revealed, single poster handoff, /en dial i18n, 44px mobile hit areas, light title-date contrast) & S3 seal + motion (armillary zero-img seal, password peek, unlock ruler, error/limited phases, gliding tab star with |Δtop|≤1, directional panel enter, arc-gliding dial cursor + ring nudge, mobile glide pill, reduced motion)");
} catch (err) {
  if (getWebLogs()) console.error("--- yuujinchou web logs ---\n" + getWebLogs());
  throw err;
} finally {
  await cleanup();
}
