import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = path.resolve(import.meta.dirname, "../..");
const serverEntry = path.join(rootDir, "apps/web/.next/standalone/apps/web/server.js");
if (!existsSync(serverEntry)) {
  throw new Error(`找不到 standalone 产物：${serverEntry}，请先执行 pnpm build`);
}

const apiUrl = (process.env.MIX_SPACE_API_URL?.trim() || "http://127.0.0.1:2333").replace(/\/$/, "");
const webhookSecret = "standalone-notebook-e2e-secret";
const mixSpaceWebhookSecret = "standalone-mix-space-e2e-secret";
const failureHeader = "x-yozora-notebook-proxy-token";

const docV1 = JSON.stringify({
  version: 1,
  generatedAt: "2026-12-02T10:00:00+08:00",
  profile: { name: "Standalone Test", handle: "@standalone_test", bio: "Remote standalone verification" },
  entries: [
    {
      id: "entry-v1",
      publishedAt: "2026-12-02T09:00:00+08:00",
      tags: ["复盘"],
      content: "Standalone V1 entry content",
      images: [],
    },
  ],
});

const docV2 = JSON.stringify({
  version: 1,
  generatedAt: "2026-12-02T11:00:00+08:00",
  profile: { name: "Standalone Test", handle: "@standalone_test", bio: "Remote standalone verification" },
  entries: [
    {
      id: "entry-v2",
      publishedAt: "2026-12-02T10:30:00+08:00",
      tags: ["复盘"],
      content: "Standalone V2 published entry content",
      images: [],
    },
  ],
});

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function signWebhook(body) {
  return `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`;
}

async function waitForReady(baseUrl, child, logs) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`standalone server 提前退出 (code=${child.exitCode}):\n${logs.join("")}`);
    }
    try {
      const res = await fetch(`${baseUrl}/robots.txt`, { signal: AbortSignal.timeout(1500) });
      if (res.status >= 200 && res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`standalone server 启动超时:\n${logs.join("")}`);
}

let mode = "hang";
let indexRequests = 0;
let enI18nDelayApplied = 0;

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/__control/en-i18n-delayed") {
    enI18nDelayApplied++;
    res.writeHead(204);
    res.end();
    return;
  }
  if (!url.pathname.endsWith("/contents/notebook/index.json")) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  indexRequests++;
  if (mode === "hang") {
    req.on("close", () => {
      if (!res.writableEnded) res.destroy();
    });
    return;
  }
  const payload = mode === "v1" ? docV1 : docV2;
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(payload);
});

const preloadDir = mkdtempSync(path.join(tmpdir(), "notebook-standalone-preload-"));
const preloadPath = path.join(preloadDir, "mock-github-fetch.mjs");
writeFileSync(
  preloadPath,
  `const mockOrigin = process.env.NOTEBOOK_MOCK_GITHUB_ORIGIN;
const enDelayMs = Number(process.env.NOTEBOOK_MOCK_EN_I18N_DELAY_MS || "0");
let enDelayedOnce = false;
const origFetch = globalThis.fetch;
if (mockOrigin && typeof origFetch === "function") {
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (rawUrl.startsWith("https://api.github.com/repos/")) {
      const parsed = new URL(rawUrl);
      const redirected = new URL(parsed.pathname + parsed.search, mockOrigin);
      if (input instanceof Request) {
        return origFetch(new Request(redirected, input), init);
      }
      return origFetch(redirected, init);
    }
    if (rawUrl.startsWith("https://leetcode.cn/")) {
      return new Response('{"data":{"userCalendar":{"activeYears":[2026],"submissionCalendar":"{}"}}}', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (rawUrl.startsWith("https://github.com/users/")) {
      return new Response("", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (enDelayMs > 0 && !enDelayedOnce) {
      let pathname = "";
      try { pathname = new URL(rawUrl).pathname; } catch {}
      if (pathname.endsWith("/ai/i18n/en")) {
        enDelayedOnce = true;
        await new Promise((resolve) => setTimeout(resolve, enDelayMs));
        await origFetch(new URL("/__control/en-i18n-delayed", mockOrigin)).catch(() => {});
      }
    }
    return origFetch(input, init);
  };
}
`,
);

let child = null;
const serverLogs = [];

try {
  const i18nRes = await fetch(`${apiUrl}/ai/i18n`, { signal: AbortSignal.timeout(3000) });
  assert.ok(i18nRes.ok, `Core ${apiUrl}/ai/i18n 不可达 (status=${i18nRes.status})`);

  await new Promise((resolve, reject) => {
    mockServer.listen(0, "127.0.0.1", resolve);
    mockServer.once("error", reject);
  });
  const mockAddr = mockServer.address();
  assert.ok(mockAddr && typeof mockAddr === "object");
  const mockOrigin = `http://127.0.0.1:${mockAddr.port}`;
  const standalonePort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${standalonePort}`;

  const childEnv = { ...process.env };
  delete childEnv.KUONSHIN_LOCAL_DIR;
  childEnv.HOSTNAME = "127.0.0.1";
  childEnv.PORT = String(standalonePort);
  childEnv.NODE_ENV = "production";
  childEnv.MIX_SPACE_API_URL = apiUrl;
  childEnv.KUONSHIN_GITHUB_REPO = "sin6626/KuonShin";
  childEnv.KUONSHIN_GITHUB_REF = "main";
  childEnv.KUONSHIN_GITHUB_TOKEN = "ghp_standalone_test_token";
  childEnv.NOTEBOOK_WEBHOOK_SECRET = webhookSecret;
  childEnv.MIX_SPACE_WEBHOOK_SECRET = mixSpaceWebhookSecret;
  childEnv.NOTEBOOK_MOCK_GITHUB_ORIGIN = mockOrigin;
  childEnv.NOTEBOOK_MOCK_EN_I18N_DELAY_MS = "4200";
  childEnv.NODE_OPTIONS = `${process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : ""}--import ${pathToFileURL(preloadPath).href}`;

  child = spawn(process.execPath, [serverEntry], {
    cwd: path.dirname(serverEntry),
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => serverLogs.push(String(chunk)));
  child.stderr.on("data", (chunk) => serverLogs.push(String(chunk)));

  await waitForReady(baseUrl, child, serverLogs);

  const sendPushWebhook = async () => {
    const body = '{"ref":"refs/heads/main"}';
    const res = await fetch(`${baseUrl}/api/webhooks/notebook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-hub-signature-256": signWebhook(body),
      },
      body,
    });
    assert.equal(res.status, 200, "signed webhook must return 200");
    assert.deepEqual(await res.json(), { event: "push", revalidated: true });
  };

  // 1. Round 3 regression: cold /en/notebook?id=entry-v2 with hung remote + 4.2s Core /ai/i18n/en delay (>3s cooldown)
  assert.equal(indexRequests, 0, "ready probe must not trigger notebook fetch");

  // Invalidate build-time cached i18n bundle via real signed I18N_UPDATE webhook so /ai/i18n/en actually fetches Core
  const i18nBody = '{"langs":["en"]}';
  const i18nSig = createHmac("sha256", mixSpaceWebhookSecret).update(i18nBody).digest("hex");
  const i18nInvalidateRes = await fetch(`${baseUrl}/api/webhooks/mix-space`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-webhook-event": "I18N_UPDATE",
      "x-webhook-signature256": i18nSig,
    },
    body: i18nBody,
  });
  assert.equal(i18nInvalidateRes.status, 200, "I18N_UPDATE webhook must return 200");
  assert.deepEqual(await i18nInvalidateRes.json(), { event: "I18N_UPDATE", revalidated: true });

  // Must hit remote index.json ONLY ONCE (never twice), degrade to 200 LoadError, and stay well under double-timeout (<11s)
  const tSlowStart = Date.now();
  const slowEnRes = await fetch(`${baseUrl}/en/notebook?id=entry-v2`, { redirect: "manual" });
  const slowEnElapsedMs = Date.now() - tSlowStart;
  assert.equal(slowEnRes.status, 200, "cold hung /en/notebook?id=entry-v2 must return 200 LoadError");
  const slowEnHtml = await slowEnRes.text();
  assert.ok(slowEnHtml.includes('role="alert"'), "cold hung /en/notebook must render LoadError alert");
  assert.equal(enI18nDelayApplied, 1, "Core /ai/i18n/en 4.2s delay must have actually executed");
  assert.equal(indexRequests, 1, `same-request 4.2s i18n delay must still hit remote index.json only once, got ${indexRequests}`);
  assert.ok(
    slowEnElapsedMs >= 8500 && slowEnElapsedMs < 11_000,
    `expected ~9.2s (5s timeout + 4.2s i18n, <11s), got ${slowEnElapsedMs}ms`,
  );
  const logsAfterSlow = serverLogs.join("");
  assert.ok(!logsAfterSlow.includes("unstable value `Date.now()`"), `must not log Next.js Date.now() prerender error:\n${logsAfterSlow}`);
  assert.ok(
    logsAfterSlow.includes("[notebook] failed to load index (code=remote_fetch_failed)"),
    `must log sanitized remote_fetch_failed (not code=unknown):\n${logsAfterSlow}`,
  );

  // 2. Post-cooldown (>3s already elapsed during the 4.2s i18n wait) auto-recovery WITHOUT Webhook + forged header defense
  mode = "v1";
  const v1EnForged = await fetch(`${baseUrl}/en/notebook?id=entry-v1`, {
    redirect: "manual",
    headers: { [failureHeader]: "forged-external-token-en" },
  });
  assert.equal(v1EnForged.status, 200, "after 3s cooldown, new request with forged header must recover to 200");
  const v1EnHtml = await v1EnForged.text();
  assert.ok(v1EnHtml.includes("entry-v1") && !v1EnHtml.includes('role="alert"'), "forged header must not trigger LoadError");

  const v1ZhForged = await fetch(`${baseUrl}/notebook?id=entry-v1`, {
    redirect: "manual",
    headers: { [failureHeader]: "forged-external-token-zh" },
  });
  assert.equal(v1ZhForged.status, 200, "/notebook?id=entry-v1 with forged header must return 200");
  const v1ZhHtml = await v1ZhForged.text();
  assert.ok(v1ZhHtml.includes("entry-v1") && !v1ZhHtml.includes('role="alert"'), "default-locale route must strip forged header");

  const v1Ja = await fetch(`${baseUrl}/ja/notebook?id=entry-v1`, { redirect: "manual" });
  assert.equal(v1Ja.status, 200, "/ja/notebook?id=entry-v1 must return 200");

  const v2Before = await fetch(`${baseUrl}/notebook?id=entry-v2`, { redirect: "manual" });
  assert.equal(v2Before.status, 404, "unpublished entry-v2 must return real HTTP 404");
  assert.equal(indexRequests, 2, `auto-recovery across zh/en/ja must hit upstream once (total 2), got ${indexRequests}`);

  // 3. Remote publish + signed Webhook -> instant sync across Proxy + RSC + all locales
  mode = "v2";
  await sendPushWebhook();

  const listV2 = await fetch(`${baseUrl}/notebook`, { redirect: "manual" });
  assert.equal(listV2.status, 200);
  const listV2Html = await listV2.text();
  assert.ok(listV2Html.includes("entry-v2") && !listV2Html.includes("entry-v1"), "list HTML must switch to V2 immediately after webhook");

  for (const prefix of ["", "/en", "/ja"]) {
    const okRes = await fetch(`${baseUrl}${prefix}/notebook?id=entry-v2`, { redirect: "manual" });
    assert.equal(okRes.status, 200, `${prefix}/notebook?id=entry-v2 must return 200 immediately after webhook`);
    const goneRes = await fetch(`${baseUrl}${prefix}/notebook?id=entry-v1`, { redirect: "manual" });
    assert.equal(goneRes.status, 404, `${prefix}/notebook?id=entry-v1 must return real HTTP 404 immediately after webhook`);
  }
  assert.equal(indexRequests, 3, `post-webhook sync across list + 3 locales must hit upstream once (total 3), got ${indexRequests}`);

  // 4. Standard cold timeout (no i18n delay): single ~5s timeout (<7.5s), 1 fetch, 200 LoadError
  mode = "hang";
  await sendPushWebhook();
  const reqsBeforeHang = indexRequests;
  const tStart = Date.now();
  const timeoutRes = await fetch(`${baseUrl}/notebook?id=entry-v2`, { redirect: "manual" });
  const elapsedMs = Date.now() - tStart;
  assert.equal(timeoutRes.status, 200, "remote timeout must fail-open to 200 LoadError instead of false 404");
  const timeoutHtml = await timeoutRes.text();
  assert.ok(timeoutHtml.includes('role="alert"'), "remote timeout page must render LoadError alert UI");
  assert.equal(indexRequests - reqsBeforeHang, 1, `cold timeout must hit upstream exactly once, got ${indexRequests - reqsBeforeHang}`);
  assert.ok(elapsedMs < 7500, `cold timeout must finish within single 5s budget (<7500ms), got ${elapsedMs}ms`);

  // 5. Recovery via Webhook + 33x invalid query real HTTP 404 across zh/en/ja
  mode = "v2";
  await sendPushWebhook();
  const recovered = await fetch(`${baseUrl}/notebook?id=entry-v2`, { redirect: "manual" });
  assert.equal(recovered.status, 200, "webhook after timeout must immediately recover to 200");

  const invalidQueries = [
    "id=INVALID!",
    "id=nonexistent-entry-999",
    "page=abc",
    "page=0",
    "page=99",
    "tag=",
    "tag=a&tag=b",
    "day=2026-02-30",
    "day=bad",
    "view=bad",
    "view=",
  ];
  let checked404 = 0;
  for (const prefix of ["", "/en", "/ja"]) {
    for (const q of invalidQueries) {
      const res = await fetch(`${baseUrl}${prefix}/notebook?${q}`, { redirect: "manual" });
      assert.equal(res.status, 404, `${prefix}/notebook?${q} must return real HTTP 404, got ${res.status}`);
      checked404++;
    }
  }
  assert.equal(checked404, 33);

  console.log(
    `PASS notebook remote standalone E2E (4.2s-i18n+hang=${slowEnElapsedMs}ms/1 fetch, post-cooldown auto-recover+forged-header=2 fetches, webhook instant sync=3 fetches, cold timeout=${elapsedMs}ms/1 fetch, 33x real HTTP 404)`,
  );
} catch (error) {
  if (serverLogs.length) console.error("=== standalone server logs ===\n" + serverLogs.join(""));
  throw error;
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  mockServer.closeAllConnections?.();
  await new Promise((resolve) => mockServer.close(() => resolve()));
  try { unlinkSync(preloadPath); } catch {}
  try { rmdirSync(preloadDir); } catch {}
}
