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
    `Boolean([...document.querySelectorAll('.navigation-List .navigation-Trigger')].find((t) => t.textContent?.trim().startsWith('更多')))`,
    "等待顶部导航渲染出「更多」触发器",
  );
  const [mx, my] = await browser.evaluate(`(() => {
    const trigger = [...document.querySelectorAll('.navigation-List .navigation-Trigger')].find((t) => t.textContent?.trim().startsWith('更多'));
    const r = trigger.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  })()`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my + 80 });
  await sleep(300);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my });
  await waitForCondition(browser, `Boolean(document.querySelector('.navigation-Popup .nav-panel.is-more .nav-category'))`, "展开更多面板看到友人帐入口");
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
  for (const type of ["keyDown", "keyUp"]) {
    await browser.send("Input.dispatchKeyEvent", { type, modifiers: 4, key: "k", code: "KeyK", windowsVirtualKeyCode: 75 });
  }
  await waitForCondition(browser, `Boolean(document.querySelector('.search-dialog .search-item[href="/yuujinchou"]'))`, "⌘K 去处显示友人帐");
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
      hasDial: Boolean(document.querySelector('.yuujinchou-dial')),
    };
  })()`);
  assert.equal(fallbackCheck.posterOk, true, "降级时必须展示静态 poster");
  assert.equal(fallbackCheck.hasDial, false, "降级时必须隐藏表情拨盘");
  assert.deepEqual(noGlBrowser.errors, [], `禁用 WebGL2 降级不得有控制台错误: ${noGlBrowser.errors.join(" | ")}`);
  await noGlBrowser.close();
  noGlBrowser = null;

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
  console.log("PASS yuujinchou full-path E2E: 7 viewports, Live2D 42 WebP + fallback, companion hide/restore, R2 click/back/forward switch, keyboard scope, lightbox, isolated comment loop, locked seal/rate-limit/rotate-invalidate & webhook");
} catch (err) {
  if (getWebLogs()) console.error("--- yuujinchou web logs ---\n" + getWebLogs());
  throw err;
} finally {
  await cleanup();
}
