import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true };

function loadTs(relPath, mocks = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(relPath, import.meta.url), "utf8"), {
    compilerOptions,
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    URL,
    URLSearchParams,
    Response,
    Request,
    Headers,
    ReadableStream,
    AbortController,
    AbortSignal,
    Buffer,
    process,
    console,
    performance,
    setTimeout,
    clearTimeout,
    fetch: (...args) => globalThis.fetch(...args),
    require: (id) => (id in mocks ? mocks[id] : require(id)),
    ...globals,
  });
  return mod.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const sha8 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);
const dateMod = loadTs("../apps/web/lib/date.ts");
const notebook = loadTs("../apps/web/lib/notebook.ts", { "./date": dateMod });
const webhookEvents = loadTs("../apps/web/lib/webhook-events.ts");

const envKeys = [
  "KUONSHIN_LOCAL_DIR",
  "KUONSHIN_GITHUB_REPO",
  "KUONSHIN_GITHUB_REF",
  "KUONSHIN_GITHUB_TOKEN",
  "NOTEBOOK_WEBHOOK_SECRET",
  "NOTEBOOK_MEDIA_CACHE_DIR",
  "NOTEBOOK_MEDIA_CACHE_MAX_BYTES",
  "MIX_SPACE_INTERNAL_API_URL",
  "MIX_SPACE_API_URL",
  "MIX_SPACE_WEBHOOK_SECRET",
  "YOZORA_INTERNAL_KEY",
];
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
const savedFetch = globalThis.fetch;
const savedWarn = console.warn;

const tmpRoot = mkdtempSync(path.join(tmpdir(), "verify-notebook-cfg-"));
const localRepo = path.join(tmpRoot, "repo");
const nbDir = path.join(localRepo, "notebook");
const indexFile = path.join(nbDir, "index.json");
const mediaCacheDir = path.join(tmpRoot, "media-cache");

const resetNotebookEnv = () => {
  for (const key of envKeys) delete process.env[key];
};

const makeDataMod = (sharedGlobal = {}, connectionImpl = async () => {}) =>
  loadTs(
    "../apps/web/lib/notebook-data.ts",
    { "next/server": { connection: connectionImpl }, "./notebook": notebook },
    { globalThis: sharedGlobal },
  );

try {
  mkdirSync(localRepo);
  mkdirSync(nbDir);
  mkdirSync(mediaCacheDir);
  writeFileSync(
    indexFile,
    JSON.stringify({
      version: 1,
      generatedAt: "2026-12-05T10:00:00+08:00",
      entries: [
        { id: "local-1", publishedAt: "2026-12-05T09:00:00+08:00", tags: [], content: "local", images: [] },
      ],
    }),
  );

  // 1. KUONSHIN_LOCAL_DIR has highest priority: zero Core requests, ref/webhookSecret from env only
  resetNotebookEnv();
  process.env.KUONSHIN_LOCAL_DIR = localRepo;
  process.env.KUONSHIN_GITHUB_REF = "local-dev";
  process.env.NOTEBOOK_WEBHOOK_SECRET = "local-env-webhook-secret-1234";
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  process.env.YOZORA_INTERNAL_KEY = "internal-key-should-not-be-sent-in-local";

  let localFetchCount = 0;
  globalThis.fetch = async () => {
    localFetchCount++;
    throw new Error("Core fetch must never run when KUONSHIN_LOCAL_DIR is set");
  };
  const localData = makeDataMod({});
  const localCfg = await localData.resolveNotebookRuntimeConfig();
  assert.deepEqual(plain(localCfg), {
    mode: "local",
    dir: path.resolve(localRepo),
    ref: "local-dev",
    webhookSecret: "local-env-webhook-secret-1234",
  });
  assert.deepEqual(plain((await localData.loadNotebookIndex()).entries.map((e) => e.id)), ["local-1"]);

  const localWebhook = loadTs("../apps/web/app/api/webhooks/notebook/route.ts", {
    "next/navigation": { unstable_rethrow: () => {} },
    "next/cache": { revalidateTag: () => {} },
    "@/lib/notebook-data": localData,
  });
  const localPushBody = '{"ref":"refs/heads/local-dev"}';
  const localPushSig = `sha256=${createHmac("sha256", process.env.NOTEBOOK_WEBHOOK_SECRET).update(localPushBody).digest("hex")}`;
  const localWhRes = await localWebhook.POST(
    new Request("http://localhost/api/webhooks/notebook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-hub-signature-256": localPushSig,
      },
      body: localPushBody,
    }),
  );
  assert.equal(localWhRes.status, 200);
  assert.deepEqual(await localWhRes.json(), { event: "push", revalidated: true });
  assert.equal(localFetchCount, 0, "local mode must issue zero Core/network requests");

  // 2. Field-level merge (Core > Env > Default "main") + explicit safe fetch options + concurrent dedupe & 60s TTL cache
  resetNotebookEnv();
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://mx-server:2333/api/v2/";
  process.env.YOZORA_INTERNAL_KEY = "super-internal-key-hex-64-padding-000001";
  process.env.KUONSHIN_GITHUB_REPO = "envOwner/envRepo";
  process.env.KUONSHIN_GITHUB_REF = "env-branch";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_env_fallback_token";
  process.env.NOTEBOOK_WEBHOOK_SECRET = "env-fallback-webhook-secret";

  let coreFetchCalls = [];
  let corePayload = {
    repo: "coreOwner/coreRepo",
    ref: "core-branch",
    token: "github_pat_core_override",
    webhookSecret: "core-webhook-secret-override",
    updatedAt: "2026-12-05T12:00:00.000Z",
  };
  globalThis.fetch = async (url, init) => {
    coreFetchCalls.push({ url: String(url), init });
    return new Response(JSON.stringify(corePayload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const mergeData = makeDataMod({});
  // 5 concurrent callers share 1 in-flight request
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, () => mergeData.resolveNotebookRuntimeConfig()),
  );
  assert.equal(coreFetchCalls.length, 1, "concurrent resolveNotebookRuntimeConfig calls must deduplicate");
  for (const res of concurrentResults) {
    assert.deepEqual(plain(res), {
      mode: "github",
      repo: "coreOwner/coreRepo",
      ref: "core-branch",
      token: "github_pat_core_override",
      webhookSecret: "core-webhook-secret-override",
    });
  }
  // Subsequent call within 60s TTL hits cache
  await mergeData.resolveNotebookRuntimeConfig();
  assert.equal(coreFetchCalls.length, 1, "subsequent call within 60s TTL must hit coreConfigCache");
  // Verify exact URL (trailing slash stripped), header, cache: no-store, redirect: error, timeout signal
  assert.equal(coreFetchCalls[0].url, "http://mx-server:2333/api/v2/internal/notebook-config");
  assert.equal(coreFetchCalls[0].init.headers["x-yozora-internal-key"], "super-internal-key-hex-64-padding-000001");
  assert.equal(coreFetchCalls[0].init.cache, "no-store");
  assert.equal(coreFetchCalls[0].init.redirect, "error");
  assert.ok(coreFetchCalls[0].init.signal instanceof AbortSignal);

  // Partial override: Core only provides token; repo/ref/webhookSecret fall back to env
  mergeData.invalidateNotebookConfigAndCache();
  corePayload = { repo: "", ref: "", token: "github_pat_only_token", webhookSecret: "", updatedAt: "" };
  assert.deepEqual(plain(await mergeData.resolveNotebookRuntimeConfig()), {
    mode: "github",
    repo: "envOwner/envRepo",
    ref: "env-branch",
    token: "github_pat_only_token",
    webhookSecret: "env-fallback-webhook-secret",
  });

  // Default ref = "main" when both Core and env ref are empty
  mergeData.invalidateNotebookConfigAndCache();
  delete process.env.KUONSHIN_GITHUB_REF;
  corePayload = { repo: "", ref: "", token: "", webhookSecret: "", updatedAt: "" };
  assert.deepEqual(plain(await mergeData.resolveNotebookRuntimeConfig()), {
    mode: "github",
    repo: "envOwner/envRepo",
    ref: "main",
    token: "ghp_env_fallback_token",
    webhookSecret: "env-fallback-webhook-secret",
  });

  // 3. SSRF / internal key leak guard: never send key to public MIX_SPACE_API_URL or invalid MIX_SPACE_INTERNAL_API_URL; allow loopback
  resetNotebookEnv();
  process.env.YOZORA_INTERNAL_KEY = "must-never-leak-to-public-padding-000001";
  process.env.KUONSHIN_GITHUB_REPO = "envOwner/envRepo";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_env_token";
  let guardFetches = [];
  globalThis.fetch = async (url, init) => {
    guardFetches.push({ url: String(url), init });
    return new Response(
      JSON.stringify({ repo: "loopback/repo", ref: "main", token: "ghp_loopback", webhookSecret: "", updatedAt: "" }),
      { status: 200 },
    );
  };

  // (a) Public MIX_SPACE_API_URL without MIX_SPACE_INTERNAL_API_URL -> zero requests
  process.env.MIX_SPACE_API_URL = "https://sin6626.me/api/v2";
  const guardDataA = makeDataMod({});
  assert.equal((await guardDataA.resolveNotebookRuntimeConfig()).repo, "envOwner/envRepo");
  assert.equal(guardFetches.length, 0, "must NEVER send x-yozora-internal-key to public MIX_SPACE_API_URL");

  // (b) Explicit invalid MIX_SPACE_INTERNAL_API_URL fails closed even if MIX_SPACE_API_URL is loopback
  process.env.MIX_SPACE_API_URL = "http://127.0.0.1:2533/api/v2";
  for (const badInternal of [
    "ftp://127.0.0.1:2533/api/v2",
    "http://user:pass@127.0.0.1:2533/api/v2",
    "http://127.0.0.1:2533/api/v2?token=1",
    "http://127.0.0.1:2533/api/v2#frag",
    "not-a-valid-url",
  ]) {
    process.env.MIX_SPACE_INTERNAL_API_URL = badInternal;
    const d = makeDataMod({});
    assert.equal((await d.resolveNotebookRuntimeConfig()).repo, "envOwner/envRepo");
  }
  assert.equal(guardFetches.length, 0, "invalid MIX_SPACE_INTERNAL_API_URL must fail closed");

  // (c) Loopback MIX_SPACE_API_URL (127.0.0.1, localhost, [::1]) without MIX_SPACE_INTERNAL_API_URL is allowed
  delete process.env.MIX_SPACE_INTERNAL_API_URL;
  for (const loopbackUrl of [
    "http://127.0.0.1:2533/api/v2",
    "http://localhost:2533/api/v2",
    "http://[::1]:2533/api/v2",
  ]) {
    process.env.MIX_SPACE_API_URL = loopbackUrl;
    const d = makeDataMod({});
    assert.equal((await d.resolveNotebookRuntimeConfig()).repo, "loopback/repo");
  }
  assert.equal(guardFetches.length, 3);

  // (d) Redirect blocked (fetch rejects when redirect: "error") degrades safely without throwing
  const warnLogs = [];
  console.warn = (...args) => warnLogs.push(args.join(" "));
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.redirect, "error");
    throw new TypeError("redirect mode is set to error");
  };
  const redirectData = makeDataMod({});
  assert.equal((await redirectData.resolveNotebookRuntimeConfig()).repo, "envOwner/envRepo");
  assert.ok(warnLogs.some((line) => line.includes("reason=fetch_failed")));

  // 4. RSC entrypoints MUST await connection() BEFORE any Core or GitHub fetch
  resetNotebookEnv();
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  process.env.YOZORA_INTERNAL_KEY = "key-for-connection-order-padding-0000001";
  const connDoc = JSON.stringify({
    version: 1,
    generatedAt: "2026-12-05T10:00:00+08:00",
    entries: [
      {
        id: "conn-1",
        publishedAt: "2026-12-05T09:00:00+08:00",
        tags: [],
        content: "conn",
        images: [{ path: "a/1.webp", hash: "1111aaaa" }],
      },
    ],
  });
  for (const [label, invoke] of [
    ["loadNotebookIndex", (mod) => mod.loadNotebookIndex()],
    ["loadPublishedMediaMap", (mod) => mod.loadPublishedMediaMap()],
    ["lookupPublishedMediaWithConfig", (mod) => mod.lookupPublishedMediaWithConfig("a/1.webp")],
  ]) {
    let releaseConn;
    let fetchesBeforeConn = 0;
    globalThis.fetch = async (url) => {
      fetchesBeforeConn++;
      if (String(url).includes("/internal/notebook-config")) {
        return new Response(
          JSON.stringify({ repo: "o/r", ref: "main", token: "ghp_conn", webhookSecret: "", updatedAt: "" }),
          { status: 200 },
        );
      }
      return new Response(connDoc, { status: 200 });
    };
    const gatedMod = makeDataMod(
      {},
      () => new Promise((resolve) => { releaseConn = resolve; }),
    );
    const pending = invoke(gatedMod);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fetchesBeforeConn, 0, `${label} must await connection() before issuing any Core/GitHub fetch`);
    releaseConn();
    await pending;
    assert.equal(fetchesBeforeConn, 2, `${label} should proceed to Core + GitHub fetch after connection()`);
  }

  // 5. HMR legacy globalThis store compatibility (no NaN on configGeneration += 1)
  resetNotebookEnv();
  const legacyGlobal = {
    [Symbol.for("yozora.notebook.store")]: {
      generation: 3,
      local: null,
      remote: null,
      remoteFailure: null,
      inFlight: null,
    },
  };
  const hmrData = makeDataMod(legacyGlobal);
  hmrData.invalidateNotebookConfigAndCache();
  const upgradedStore = legacyGlobal[Symbol.for("yozora.notebook.store")];
  assert.equal(upgradedStore.generation, 4);
  assert.equal(upgradedStore.configGeneration, 1, "legacy store without configGeneration must initialize to 0 before +1 (never NaN)");
  assert.equal(upgradedStore.coreConfigCache, null);
  assert.equal(upgradedStore.coreConfigFailure, null);
  assert.equal(upgradedStore.lastKnownCoreConfig, null);
  assert.equal(upgradedStore.inFlightCoreConfig, null);
  assert.equal(upgradedStore.tokenSecret, undefined, "tokenSecret must remain lazy during getStore() to avoid Next.js 16 sync random I/O");
  hmrData.verifyNotebookProxyFailureToken(`remote_fetch_failed:9999999999999:${"0".repeat(64)}`);
  assert.ok(Buffer.isBuffer(upgradedStore.tokenSecret), "tokenSecret initializes lazily when proxy token signing/verification runs");

  // 6. Core failure degradation: preserve lastKnownCoreConfig (no revert to stale env PAT), 5s cooldown, sanitized logs, cold-start env fallback & source_unconfigured
  resetNotebookEnv();
  warnLogs.length = 0;
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  process.env.YOZORA_INTERNAL_KEY = "secret-internal-key-never-log-pad-000001";
  process.env.KUONSHIN_GITHUB_REPO = "staleEnv/repo";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_stale_env_pat_never_revert";
  process.env.NOTEBOOK_WEBHOOK_SECRET = "stale-env-secret-never-log";

  const degradeGlobal = {};
  const degradeData = makeDataMod(degradeGlobal);
  let degradeFetchCount = 0;
  let coreMode = "v1";
  globalThis.fetch = async () => {
    degradeFetchCount++;
    if (coreMode === "v1") {
      return new Response(
        JSON.stringify({
          repo: "coreV1/repo",
          ref: "main",
          token: "github_pat_core_v1_secret",
          webhookSecret: "core-v1-wh-secret-never-log",
          updatedAt: "2026-12-05T12:00:00Z",
        }),
        { status: 200 },
      );
    }
    if (coreMode === "503") return new Response("Service Unavailable", { status: 503 });
    if (coreMode === "bad_json") return new Response(JSON.stringify({ repo: 123 }), { status: 200 });
    if (coreMode === "timeout") {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    return new Response(
      JSON.stringify({
        repo: "coreV2/repo",
        ref: "next",
        token: "github_pat_core_v2_secret",
        webhookSecret: "core-v2-wh-secret",
        updatedAt: "2026-12-05T12:05:00Z",
      }),
      { status: 200 },
    );
  };

  assert.equal((await degradeData.resolveNotebookRuntimeConfig()).token, "github_pat_core_v1_secret");
  assert.equal(degradeFetchCount, 1);

  // Expire 60s cache while Core returns 503 -> must preserve lastKnownCoreConfig (V1) and enter 5s cooldown
  const degStore = degradeGlobal[Symbol.for("yozora.notebook.store")];
  degStore.coreConfigCache.expiresAt = performance.now() - 1;
  coreMode = "503";
  const during503 = await degradeData.resolveNotebookRuntimeConfig();
  assert.equal(during503.repo, "coreV1/repo", "transient 503 must preserve lastKnownCoreConfig instead of reverting to stale env");
  assert.equal(during503.token, "github_pat_core_v1_secret");
  assert.equal(degradeFetchCount, 2);
  // Within 5s cooldown -> zero extra Core calls
  assert.equal((await degradeData.resolveNotebookRuntimeConfig()).token, "github_pat_core_v1_secret");
  assert.equal(degradeFetchCount, 2, "must reuse 5s failure cooldown without hammering Core");

  // Expire cooldown, test bad_json and timeout
  degStore.coreConfigFailure.expiresAt = performance.now() - 1;
  coreMode = "bad_json";
  assert.equal((await degradeData.resolveNotebookRuntimeConfig()).token, "github_pat_core_v1_secret");
  assert.equal(degradeFetchCount, 3);

  degStore.coreConfigFailure.expiresAt = performance.now() - 1;
  coreMode = "timeout";
  assert.equal((await degradeData.resolveNotebookRuntimeConfig()).token, "github_pat_core_v1_secret");
  assert.equal(degradeFetchCount, 4);

  // Check logs are sanitized (contain reasons, NEVER contain any secret)
  const allWarnText = warnLogs.join("\n");
  assert.ok(allWarnText.includes("reason=status_503"));
  assert.ok(allWarnText.includes("reason=invalid_payload"));
  assert.ok(allWarnText.includes("reason=timeout"));
  for (const leaked of [
    "secret-internal-key-never-log-pad-000001",
    "ghp_stale_env_pat_never_revert",
    "github_pat_core_v1_secret",
    "core-v1-wh-secret-never-log",
    "stale-env-secret-never-log",
  ]) {
    assert.ok(!allWarnText.includes(leaked), `warn log must never leak secret: ${leaked}`);
  }

  // Expire cooldown and recover to V2
  degStore.coreConfigFailure.expiresAt = performance.now() - 1;
  coreMode = "v2";
  const recovered = await degradeData.resolveNotebookRuntimeConfig();
  assert.equal(recovered.repo, "coreV2/repo");
  assert.equal(recovered.token, "github_pat_core_v2_secret");
  assert.equal(degradeFetchCount, 5);

  // Cold start with Core 503 and empty env -> source_unconfigured (no crash)
  resetNotebookEnv();
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  process.env.YOZORA_INTERNAL_KEY = "cold-start-key-padding-00000000000000001";
  globalThis.fetch = async () => new Response("down", { status: 503 });
  const coldFailData = makeDataMod({});
  await assert.rejects(
    () => coldFailData.loadNotebookIndex(),
    (err) => err?.code === "source_unconfigured",
    "cold start with Core down and empty env must throw source_unconfigured",
  );

  // 7. Cross-chunk end-to-end hot switch: Proxy + RSC + Media Proxy + GitHub Webhook + Mix Space Webhook
  resetNotebookEnv();
  process.env.MIX_SPACE_INTERNAL_API_URL = "http://127.0.0.1:2533/api/v2";
  process.env.YOZORA_INTERNAL_KEY = "cross-chunk-internal-key-padding-0000001";
  process.env.MIX_SPACE_WEBHOOK_SECRET = "mix-space-webhook-secret-xyz";
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = mediaCacheDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(16 * 1024 * 1024);

  const sharedGlobal = {};
  const proxyData = makeDataMod(sharedGlobal);
  const rscData = makeDataMod(sharedGlobal);
  const mediaData = makeDataMod(sharedGlobal);
  const ghWhData = makeDataMod(sharedGlobal);
  const mxWhData = makeDataMod(sharedGlobal);

  const mediaRoute = loadTs(
    "../apps/web/app/api/notebook/media/[...path]/route.ts",
    {
      "next/navigation": { unstable_rethrow: () => {} },
      "@/lib/notebook": notebook,
      "@/lib/notebook-data": mediaData,
    },
    { globalThis: sharedGlobal },
  );
  let ghRevalidates = 0;
  const ghWebhookRoute = loadTs(
    "../apps/web/app/api/webhooks/notebook/route.ts",
    {
      "next/navigation": { unstable_rethrow: () => {} },
      "next/cache": { revalidateTag: () => { ghRevalidates++; } },
      "@/lib/notebook-data": ghWhData,
    },
    { globalThis: sharedGlobal },
  );
  const mxRevalidateCalls = [];
  const mxWebhookRoute = loadTs(
    "../apps/web/app/api/webhooks/mix-space/route.ts",
    {
      "next/navigation": { unstable_rethrow: () => {} },
      "next/cache": { revalidateTag: (...args) => mxRevalidateCalls.push(args) },
      "../../../../lib/webhook-events": webhookEvents,
      "../../../../lib/i18n/config": { invalidateProxyLocalesCache: () => {} },
      "../../../../lib/notebook-data": mxWhData,
      "../../../../lib/yuujinchou-data": { invalidateYuujinchouConfigAndCache: () => {} },
    },
    { globalThis: sharedGlobal },
  );

  const imgABytes = Buffer.alloc(64, 0x61);
  const imgAHash = sha8(imgABytes);
  const imgBBytes = Buffer.alloc(64, 0x62);
  const imgBHash = sha8(imgBBytes);
  const docA = JSON.stringify({
    version: 1,
    generatedAt: "2026-12-05T10:00:00+08:00",
    entries: [{
      id: "entry-a1",
      publishedAt: "2026-12-05T09:00:00+08:00",
      tags: [],
      content: "from A",
      images: [{ path: "pic/a.webp", hash: imgAHash }],
    }],
  });
  const docB = JSON.stringify({
    version: 1,
    generatedAt: "2026-12-05T11:00:00+08:00",
    entries: [{
      id: "entry-b1",
      publishedAt: "2026-12-05T10:30:00+08:00",
      tags: [],
      content: "from B",
      images: [{ path: "pic/b.webp", hash: imgBHash }],
    }],
  });

  let activeCoreCfg = {
    repo: "ownerA/repoA",
    ref: "main",
    token: "github_pat_A_live",
    webhookSecret: "gh-secret-A-1234567890",
    updatedAt: "2026-12-05T10:00:00Z",
  };
  const githubAuthSeen = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href === "http://127.0.0.1:2533/api/v2/internal/notebook-config") {
      assert.equal(init.headers["x-yozora-internal-key"], "cross-chunk-internal-key-padding-0000001");
      return new Response(JSON.stringify(activeCoreCfg), { status: 200 });
    }
    githubAuthSeen.push({ url: href, auth: init.headers.Authorization });
    if (href === "https://api.github.com/repos/ownerA/repoA/contents/notebook/index.json?ref=main") {
      assert.equal(init.headers.Authorization, "Bearer github_pat_A_live");
      return new Response(docA, { status: 200 });
    }
    if (href === "https://api.github.com/repos/ownerA/repoA/contents/notebook/assets/pic/a.webp?ref=main") {
      assert.equal(init.headers.Authorization, "Bearer github_pat_A_live");
      return new Response(imgABytes, { status: 200 });
    }
    if (href === "https://api.github.com/repos/ownerB/repoB/contents/notebook/index.json?ref=release") {
      assert.equal(init.headers.Authorization, "Bearer github_pat_B_live");
      return new Response(docB, { status: 200 });
    }
    if (href === "https://api.github.com/repos/ownerB/repoB/contents/notebook/assets/pic/b.webp?ref=release") {
      assert.equal(init.headers.Authorization, "Bearer github_pat_B_live");
      return new Response(imgBBytes, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const mediaCtx = (segments) => ({ params: Promise.resolve({ path: segments }) });
  const callGhWebhook = (body, secret, event = "push") =>
    ghWebhookRoute.POST(
      new Request("http://localhost/api/webhooks/notebook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        },
        body,
      }),
    );

  // Stage 1 (Config A)
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=entry-a1")), false);
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=entry-b1")), true);
  assert.deepEqual(plain((await rscData.loadNotebookIndex()).entries.map((e) => e.id)), ["entry-a1"]);
  const mediaA = await mediaRoute.GET(
    new Request(`http://localhost/api/notebook/media/pic/a.webp?v=${imgAHash}`),
    mediaCtx(["pic", "a.webp"]),
  );
  assert.equal(mediaA.status, 200);
  assert.equal((await mediaA.arrayBuffer()).byteLength, imgABytes.byteLength);
  assert.equal((await callGhWebhook('{"ref":"refs/heads/main"}', "gh-secret-A-1234567890")).status, 200);
  assert.equal((await callGhWebhook('{"ref":"refs/heads/main"}', "gh-secret-B-0987654321")).status, 401);
  assert.equal(ghRevalidates, 1);

  // Stage 2: Admin saves Config B -> Mix Space fires OPTION_UPDATE(key: 'notebookOptions')
  activeCoreCfg = {
    repo: "ownerB/repoB",
    ref: "release",
    token: "github_pat_B_live",
    webhookSecret: "gh-secret-B-0987654321",
    updatedAt: "2026-12-05T11:00:00Z",
  };
  const mxBody = JSON.stringify({ id: "000000000000000000000001", key: "notebookOptions" });
  const mxSig = createHmac("sha256", process.env.MIX_SPACE_WEBHOOK_SECRET).update(mxBody).digest("hex");
  const mxRes = await mxWebhookRoute.POST(
    new Request("http://localhost/api/webhooks/mix-space", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-event": "OPTION_UPDATE",
        "x-webhook-signature256": mxSig,
      },
      body: mxBody,
    }),
  );
  assert.equal(mxRes.status, 200);
  assert.deepEqual(await mxRes.json(), { event: "OPTION_UPDATE", revalidated: true });
  assert.deepEqual(plain(mxRevalidateCalls), [["notebook", { expire: 0 }]]);

  // Immediate cross-chunk switch across Proxy, RSC, Media Proxy, and GitHub Webhook
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=entry-a1")), true, "Proxy must immediately 404 old entry-a1");
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=entry-b1")), false, "Proxy must immediately allow new entry-b1");
  assert.deepEqual(plain((await rscData.loadNotebookIndex()).entries.map((e) => e.id)), ["entry-b1"]);
  const mediaB = await mediaRoute.GET(
    new Request(`http://localhost/api/notebook/media/pic/b.webp?v=${imgBHash}`),
    mediaCtx(["pic", "b.webp"]),
  );
  assert.equal(mediaB.status, 200);
  assert.equal((await mediaB.arrayBuffer()).byteLength, imgBBytes.byteLength);
  assert.ok(
    githubAuthSeen.some((r) => r.url.includes("ownerB/repoB") && r.url.includes("pic/b.webp") && r.auth === "Bearer github_pat_B_live"),
    "Media proxy must use hot-reloaded PAT B and repo B",
  );
  // Old secret rejected, old branch ignored, new secret + new branch accepted
  assert.equal((await callGhWebhook('{"ref":"refs/heads/release"}', "gh-secret-A-1234567890")).status, 401);
  const oldRefRes = await callGhWebhook('{"ref":"refs/heads/main"}', "gh-secret-B-0987654321");
  assert.equal(oldRefRes.status, 200);
  assert.deepEqual(await oldRefRes.json(), { event: "push", revalidated: false });
  const newRefRes = await callGhWebhook('{"ref":"refs/heads/release"}', "gh-secret-B-0987654321");
  assert.equal(newRefRes.status, 200);
  assert.deepEqual(await newRefRes.json(), { event: "push", revalidated: true });
  assert.equal(ghRevalidates, 2);

  // 8. In-flight stale Core config race guard (configGeneration prevents slow V1 from overwriting after invalidation)
  const raceGlobal = {};
  const raceDataA = makeDataMod(raceGlobal);
  const raceDataB = makeDataMod(raceGlobal);
  let releaseSlowCore;
  let markSlowCoreStarted;
  const slowCoreStarted = new Promise((resolve) => {
    markSlowCoreStarted = resolve;
  });
  let raceCoreCalls = 0;
  globalThis.fetch = () => {
    raceCoreCalls++;
    if (raceCoreCalls === 1) {
      return new Promise((resolve) => {
        releaseSlowCore = () =>
          resolve(
            new Response(
              JSON.stringify({ repo: "slow/v1", ref: "main", token: "pat_slow_v1", webhookSecret: "", updatedAt: "" }),
              { status: 200 },
            ),
          );
        markSlowCoreStarted();
      });
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({ repo: "fresh/v2", ref: "main", token: "pat_fresh_v2", webhookSecret: "", updatedAt: "" }),
        { status: 200 },
      ),
    );
  };
  const slowCfgPromise = raceDataA.resolveNotebookRuntimeConfig();
  await slowCoreStarted;
  raceDataB.invalidateNotebookConfigAndCache();
  releaseSlowCore();
  const slowCfgRes = await slowCfgPromise;
  assert.equal(slowCfgRes.repo, "slow/v1", "in-flight caller resolves its own response");
  const raceStore = raceGlobal[Symbol.for("yozora.notebook.store")];
  assert.equal(raceStore.coreConfigCache, null, "stale in-flight config must NOT populate coreConfigCache");
  assert.equal(raceStore.lastKnownCoreConfig, null, "stale in-flight config must NOT poison lastKnownCoreConfig");
  const freshCfgRes = await raceDataA.resolveNotebookRuntimeConfig();
  assert.equal(freshCfgRes.repo, "fresh/v2", "next caller must fetch fresh V2 config");
  assert.equal(raceCoreCalls, 2);

  console.log("PASS notebook runtime config: local-priority/field-merge/ssrf-guard/connection-order/hmr-store/degrade-cooldown/cross-chunk-hot-switch/stale-race");
} finally {
  console.warn = savedWarn;
  globalThis.fetch = savedFetch;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  try {
    for (const name of readdirSync(mediaCacheDir)) unlinkSync(path.join(mediaCacheDir, name));
  } catch {}
  try { unlinkSync(indexFile); } catch {}
  for (const dir of [mediaCacheDir, nbDir, localRepo, tmpRoot]) {
    try { rmdirSync(dir); } catch {}
  }
}
