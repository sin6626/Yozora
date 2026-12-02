import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true };

function loadTs(relPath, mocks = {}, jsx = false, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(relPath, import.meta.url), "utf8"), {
    compilerOptions: jsx ? { ...compilerOptions, jsx: ts.JsxEmit.ReactJSX } : compilerOptions,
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

// 1. Cross-repo profile contract (name 1..60, handle /^@[a-zA-Z0-9._-]{1,40}$/, bio 1..200, avatar allowlist + hash collision)
const mkProfileDoc = (profile, entries = []) => ({ version: 1, generatedAt: "2026-11-30T10:00:00+08:00", profile, entries });
for (const [label, invalid] of [
  ["profile null", mkProfileDoc(null)],
  ["profile array", mkProfileDoc([])],
  ["profile missing name", mkProfileDoc({ handle: "@alice" })],
  ["profile blank name", mkProfileDoc({ name: "   " })],
  ["profile name control char", mkProfileDoc({ name: "Alice\nBob" })],
  ["profile name 61 chars", mkProfileDoc({ name: "a".repeat(61) })],
  ["profile handle without @", mkProfileDoc({ name: "Alice", handle: "alice" })],
  ["profile handle 40 chars without @", mkProfileDoc({ name: "Alice", handle: "a".repeat(40) })],
  ["profile handle bare @", mkProfileDoc({ name: "Alice", handle: "@" })],
  ["profile handle 41 chars after @", mkProfileDoc({ name: "Alice", handle: `@${"a".repeat(41)}` })],
  ["profile handle space", mkProfileDoc({ name: "Alice", handle: "@a b" })],
  ["profile handle slash", mkProfileDoc({ name: "Alice", handle: "@a/b" })],
  ["profile blank bio", mkProfileDoc({ name: "Alice", bio: "  " })],
  ["profile bio 201 chars", mkProfileDoc({ name: "Alice", bio: "x".repeat(201) })],
  ["profile bio control char", mkProfileDoc({ name: "Alice", bio: "ok\u0000bad" })],
  ["profile avatar svg", mkProfileDoc({ name: "Alice", avatar: { path: "profile/avatar.svg", hash: "1111aaaa" } })],
  ["profile avatar traversal", mkProfileDoc({ name: "Alice", avatar: { path: "../avatar.webp", hash: "1111aaaa" } })],
  ["profile avatar depth > 3", mkProfileDoc({ name: "Alice", avatar: { path: "a/b/c/avatar.webp", hash: "1111aaaa" } })],
  ["profile avatar bad hash", mkProfileDoc({ name: "Alice", avatar: { path: "profile/avatar.webp", hash: "xyz" } })],
  ["profile avatar width 0", mkProfileDoc({ name: "Alice", avatar: { path: "profile/avatar.webp", hash: "1111aaaa", width: 0 } })],
  ["conflicting media hash", mkProfileDoc(
    { name: "Alice", avatar: { path: "profile/avatar.webp", hash: "1111aaaa" } },
    [{ id: "e-7", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "x", images: [{ path: "profile/avatar.webp", hash: "2222bbbb" }] }],
  )],
]) {
  assert.throws(() => notebook.parseNotebookIndex(invalid), (err) => err?.code === "invalid_schema", `should reject ${label}`);
}

assert.equal(notebook.parseNotebookIndex({ version: 1, generatedAt: "2026-11-30T10:00:00+08:00", entries: [] }).profile, undefined);
assert.deepEqual(plain(notebook.parseNotebookIndex(mkProfileDoc({ name: "  Alice  " })).profile), { name: "Alice" });
const maxHandle = `@${"a".repeat(40)}`;
const maxProfileIdx = notebook.parseNotebookIndex(mkProfileDoc(
  { name: "n".repeat(60), handle: maxHandle, bio: "b".repeat(200), avatar: { path: "profile/avatar.webp", hash: "abcd1234", width: 256, height: 256 } },
  [{ id: "same-asset", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "ok", images: [{ path: "profile/avatar.webp", hash: "abcd1234" }] }],
));
assert.deepEqual(plain(maxProfileIdx.profile), {
  name: "n".repeat(60),
  handle: maxHandle,
  bio: "b".repeat(200),
  avatar: { path: "profile/avatar.webp", hash: "abcd1234", width: 256, height: 256 },
});
assert.equal(notebook.notebookMediaUrl(maxProfileIdx.profile.avatar), "/api/notebook/media/profile/avatar.webp?v=abcd1234");

// 2. Media views (all / media / comic) including 5-image non-comic regression
assert.equal(notebook.parseNotebookMediaView(undefined), "all");
assert.equal(notebook.parseNotebookMediaView(""), "all");
assert.equal(notebook.parseNotebookMediaView("all"), "all");
assert.equal(notebook.parseNotebookMediaView("media"), "media");
assert.equal(notebook.parseNotebookMediaView("comic"), "comic");
assert.equal(notebook.parseNotebookMediaView("video"), null);

const img = (n, extra = {}) => ({ path: `a/${n}.webp`, hash: `${String(n).padStart(8, "0")}`, ...extra });
const viewEntries = [
  { id: "v-text", publishedAt: "2026-11-28T21:00:00+08:00", tags: ["复盘"], content: "text", images: [] },
  { id: "v-single", publishedAt: "2026-11-30T16:30:00Z", tags: ["插画"], content: "1img", images: [img(1, { width: 800, height: 800 })] },
  { id: "v-strip", publishedAt: "2026-12-01T00:10:00+08:00", tags: ["复盘"], content: "strip", images: [img(2, { width: 600, height: 1500 })] },
  { id: "v-grid2", publishedAt: "2026-11-29T10:00:00+08:00", tags: ["日常"], content: "2img", images: [img(3), img(4)] },
  { id: "v-grid3", publishedAt: "2026-11-18T23:59:00+08:00", tags: ["日常"], content: "3img-before-window", images: [img(5), img(6), img(7)] },
  { id: "v-grid4", publishedAt: "2026-11-29T22:15:00+08:00", tags: ["四格", "复盘"], content: "4img", images: [img(8), img(9), img(10), img(11)] },
  { id: "v-grid5", publishedAt: "2026-11-27T18:00:00+08:00", tags: ["摄影"], content: "5img-not-comic", images: [img(12), img(13), img(14), img(15), img(16)] },
  { id: "v-future", publishedAt: "2026-12-03T00:01:00+08:00", tags: [], content: "after-window", images: [] },
];
assert.equal(notebook.isNotebookComicEntry(viewEntries[2]), true, "tall vertical strip is comic");
assert.equal(notebook.isNotebookComicEntry(viewEntries[5]), true, "strict 4 images is comic");
assert.equal(notebook.isNotebookComicEntry(viewEntries[6]), false, "5 normal images must NOT be classified as comic");
assert.deepEqual(plain(notebook.countNotebookViews(viewEntries)), { all: 8, media: 6, comic: 2 });
assert.deepEqual(plain(notebook.filterNotebookByView(viewEntries, "media").map((e) => e.id)), ["v-single", "v-strip", "v-grid2", "v-grid3", "v-grid4", "v-grid5"]);
assert.deepEqual(plain(notebook.filterNotebookByView(viewEntries, "comic").map((e) => e.id)), ["v-strip", "v-grid4"]);
assert.deepEqual(plain(notebook.paginateNotebookEntries(viewEntries, { view: "comic", tag: "复盘" }).data.map((e) => e.id)), ["v-strip", "v-grid4"]);
assert.deepEqual(plain(notebook.paginateNotebookEntries(viewEntries, { view: "comic", day: "2026-11-29" }).data.map((e) => e.id)), ["v-grid4"]);
assert.deepEqual(plain(notebook.paginateNotebookEntries(viewEntries, { day: "2026-12-01" }).data.map((e) => e.id)), ["v-single", "v-strip"]);
assert.deepEqual(plain(notebook.paginateNotebookEntries(viewEntries, { view: "comic", id: "v-text" }).data.map((e) => e.id)), ["v-text"]);
assert.equal(notebook.parseNotebookDay("2026-12-01"), "2026-12-01");
assert.equal(notebook.parseNotebookDay("2026-02-30"), null);
assert.equal(notebook.parseNotebookDay("2026-12-01T00:00:00+08:00"), null);

// 3. Asia/Shanghai date-key determinism (reject naive timestamps) + nanosecond comparison + 14-day activity
assert.equal(notebook.toShanghaiDateKey("2026-11-30"), "2026-11-30");
assert.equal(notebook.toShanghaiDateKey("2026-11-30T15:59:59Z"), "2026-11-30");
assert.equal(notebook.toShanghaiDateKey("2026-11-30T16:00:00Z"), "2026-12-01");
assert.equal(notebook.toShanghaiDateKey(new Date("2026-11-30T16:00:00Z")), "2026-12-01");
for (const badDate of ["2026-11-30T20:00:00", "2026-11-30 20:00:00", "2026/11/30", "2026-02-30"]) {
  assert.throws(() => notebook.toShanghaiDateKey(badDate), (err) => err?.name === "RangeError", `should reject host-TZ dependent/invalid date: ${badDate}`);
  assert.throws(() => notebook.computeNotebookActivity([], { endDate: badDate }), (err) => err?.name === "RangeError");
}

assert.equal(notebook.compareNotebookTimestamps("2026-12-01T10:00:00.123000001+08:00", "2026-12-01T10:00:00.123000002+08:00"), -1);
assert.equal(notebook.compareNotebookTimestamps("2026-12-01T10:00:00.000000002+08:00", "2026-12-01T02:00:00.000000001Z"), 1);
assert.equal(notebook.compareNotebookTimestamps("2026-12-01T10:00:00.123456789+08:00", "2026-12-01T02:00:00.123456789Z"), 0);

const nsIndex = notebook.parseNotebookIndex({
  version: 1,
  generatedAt: "2026-12-02T10:00:00+08:00",
  entries: [
    { id: "a-earlier-ns", publishedAt: "2026-12-01T10:00:00.123000001+08:00", tags: [], content: "earlier", images: [] },
    { id: "z-later-ns", publishedAt: "2026-12-01T10:00:00.123000002+08:00", tags: [], content: "later", images: [] },
    { id: "b-equal-ns", publishedAt: "2026-12-01T02:00:00.123000002Z", tags: [], content: "tie-break-by-id", images: [] },
  ],
});
assert.deepEqual(plain(nsIndex.entries.map((e) => e.id)), ["b-equal-ns", "z-later-ns", "a-earlier-ns"]);
const nsAct = notebook.computeNotebookActivity(nsIndex.entries.slice().reverse(), { days: 3, endDate: "2026-12-02" });
assert.equal(nsAct.days.find((d) => d.date === "2026-12-01")?.latestEntryId, "b-equal-ns");

const actDateStr = notebook.computeNotebookActivity(viewEntries, { endDate: "2026-12-02" });
const actIsoStr = notebook.computeNotebookActivity(viewEntries, { endDate: "2026-12-02T12:00:00+08:00" });
assert.deepEqual(plain(actDateStr), plain(actIsoStr));
assert.equal(actDateStr.days.length, 14);
assert.equal(actDateStr.days[0].date, "2026-11-19");
assert.equal(actDateStr.days[13].date, "2026-12-02");
assert.equal(actDateStr.activeDays, 4);
assert.equal(actDateStr.totalEntries, 6);
const actMap = Object.fromEntries(actDateStr.days.map((d) => [d.date, d]));
assert.deepEqual(plain(actMap["2026-11-27"]), { date: "2026-11-27", count: 1, hasMedia: true, hasComic: false, latestEntryId: "v-grid5" });
assert.deepEqual(plain(actMap["2026-11-28"]), { date: "2026-11-28", count: 1, hasMedia: false, hasComic: false, latestEntryId: "v-text" });
assert.deepEqual(plain(actMap["2026-11-29"]), { date: "2026-11-29", count: 2, hasMedia: true, hasComic: true, latestEntryId: "v-grid4" });
assert.deepEqual(plain(actMap["2026-12-01"]), { date: "2026-12-01", count: 2, hasMedia: true, hasComic: true, latestEntryId: "v-single" });
assert.deepEqual(plain(actMap["2026-12-02"]), { date: "2026-12-02", count: 0, hasMedia: false, hasComic: false });
assert.deepEqual(plain(notebook.computeNotebookActivity([], { days: 4, endDate: "2024-03-02" }).days.map((d) => d.date)), ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02"]);
assert.throws(() => notebook.computeNotebookActivity([], { days: 0 }), (err) => err?.name === "RangeError");

// 4. profile.avatar allowlist proxy: local (200/HEAD/404/503 hash mismatch) + remote (404/200 immutable/cache hit + 503 hash mismatch)
const envKeys = [
  "KUONSHIN_LOCAL_DIR",
  "KUONSHIN_GITHUB_REPO",
  "KUONSHIN_GITHUB_REF",
  "KUONSHIN_GITHUB_TOKEN",
  "NOTEBOOK_WEBHOOK_SECRET",
  "NOTEBOOK_MEDIA_CACHE_DIR",
  "NOTEBOOK_MEDIA_CACHE_MAX_BYTES",
];
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
const savedFetch = globalThis.fetch;

const tmpRoot = mkdtempSync(path.join(tmpdir(), "verify-notebook-v2-"));
const localRepo = path.join(tmpRoot, "repo");
const nbDir = path.join(localRepo, "notebook");
const assetsDir = path.join(nbDir, "assets");
const profileDir = path.join(assetsDir, "profile");
const localSnapDir = path.join(tmpRoot, "snap-local");
const remoteOkDir = path.join(tmpRoot, "cache-remote-ok");
const remoteBadDir = path.join(tmpRoot, "cache-remote-bad");
const avatarFile = path.join(profileDir, "avatar.webp");
const indexFile = path.join(nbDir, "index.json");

const localAvBytes = Buffer.alloc(24 * 1024, 0x2a);
const localAvHash = sha8(localAvBytes);
const remoteAvBytes = Buffer.alloc(60, 0x44);
const remoteAvHash = sha8(remoteAvBytes);
const mediaCtx = (segments) => ({ params: Promise.resolve({ path: segments }) });

try {
  mkdirSync(localRepo);
  mkdirSync(nbDir);
  mkdirSync(assetsDir);
  mkdirSync(profileDir);
  mkdirSync(localSnapDir);
  mkdirSync(remoteOkDir);
  mkdirSync(remoteBadDir);
  writeFileSync(avatarFile, localAvBytes);
  writeFileSync(indexFile, JSON.stringify(mkProfileDoc({
    name: "Local Author",
    handle: "@local_author",
    bio: "Short bio.",
    avatar: { path: "profile/avatar.webp", hash: localAvHash, width: 256, height: 256 },
  })));

  const makeRoute = () => {
    const dataMod = loadTs("../apps/web/lib/notebook-data.ts", {
      "next/server": { connection: async () => {} },
      "./notebook": notebook,
    });
    return loadTs("../apps/web/app/api/notebook/media/[...path]/route.ts", {
      "next/navigation": { unstable_rethrow: () => {} },
      "@/lib/notebook": notebook,
      "@/lib/notebook-data": dataMod,
    });
  };

  // Local mode
  process.env.KUONSHIN_LOCAL_DIR = localRepo;
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = localSnapDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(64 * 1024 * 1024);
  const localRoute = makeRoute();

  const avOk = await localRoute.GET(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${localAvHash}`), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(avOk.status, 200);
  assert.equal(avOk.headers.get("content-type"), "image/webp");
  assert.equal(avOk.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal((await avOk.arrayBuffer()).byteLength, localAvBytes.byteLength);
  const avHead = await localRoute.HEAD(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${localAvHash}`, { method: "HEAD" }), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(avHead.status, 200);
  assert.equal(avHead.headers.get("content-length"), String(localAvBytes.byteLength));
  const avUnlisted = await localRoute.GET(new Request("http://localhost/api/notebook/media/profile/other.webp"), mediaCtx(["profile", "other.webp"]));
  assert.equal(avUnlisted.status, 404);
  assert.equal(avUnlisted.headers.get("cache-control"), "no-store");

  writeFileSync(avatarFile, Buffer.from("TAMPERED_LOCAL_AVATAR"));
  const avLocalBadGet = await localRoute.GET(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${localAvHash}`), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(avLocalBadGet.status, 503);
  assert.equal(avLocalBadGet.headers.get("cache-control"), "no-store");
  const avLocalBadHead = await localRoute.HEAD(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${localAvHash}`, { method: "HEAD" }), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(avLocalBadHead.status, 503);
  assert.equal(avLocalBadHead.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(localSnapDir), []);

  // Remote mode: allowlist 404 + 200 immutable cache hit + remote avatar byte hash mismatch -> 503 no-store
  process.env.KUONSHIN_LOCAL_DIR = "";
  process.env.KUONSHIN_GITHUB_REPO = "sin6626/KuonShin";
  process.env.KUONSHIN_GITHUB_REF = "main";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_test_token";
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = remoteOkDir;
  const remoteRoute = makeRoute();

  let assetFetches = 0;
  let serveCorruptAvatar = false;
  const remoteIndexJson = JSON.stringify(mkProfileDoc({
    name: "Remote Author",
    handle: "@remote_author",
    avatar: { path: "profile/avatar.webp", hash: remoteAvHash, width: 256, height: 256 },
  }));
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/contents/notebook/index.json")) return new Response(remoteIndexJson, { status: 200 });
    assetFetches++;
    if (href.includes("profile/avatar.webp")) {
      return new Response(serveCorruptAvatar ? Buffer.from("CORRUPT_REMOTE_AVATAR_BYTES") : remoteAvBytes, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const remUnlisted = await remoteRoute.GET(new Request("http://localhost/api/notebook/media/profile/unlisted.webp"), mediaCtx(["profile", "unlisted.webp"]));
  assert.equal(remUnlisted.status, 404);
  assert.equal(remUnlisted.headers.get("cache-control"), "no-store");
  assert.equal(assetFetches, 0, "unlisted remote profile path must not fetch from GitHub");

  const remOk1 = await remoteRoute.GET(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${remoteAvHash}`), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(remOk1.status, 200);
  assert.equal(remOk1.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal((await remOk1.arrayBuffer()).byteLength, remoteAvBytes.byteLength);
  const remOk2 = await remoteRoute.GET(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${remoteAvHash}`), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(remOk2.status, 200);
  assert.equal((await remOk2.arrayBuffer()).byteLength, remoteAvBytes.byteLength);
  assert.equal(assetFetches, 1, "second remote avatar request must serve from disk cache");

  // Remote avatar byte hash mismatch -> 503 no-store on GET & HEAD, never cached or immutable
  serveCorruptAvatar = true;
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = remoteBadDir;
  const remoteBadRoute = makeRoute();
  const remBadGet = await remoteBadRoute.GET(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${remoteAvHash}`), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(remBadGet.status, 503);
  assert.equal(remBadGet.headers.get("cache-control"), "no-store");
  assert.ok(!remBadGet.headers.get("cache-control").includes("immutable"));
  const remBadHead = await remoteBadRoute.HEAD(new Request(`http://localhost/api/notebook/media/profile/avatar.webp?v=${remoteAvHash}`, { method: "HEAD" }), mediaCtx(["profile", "avatar.webp"]));
  assert.equal(remBadHead.status, 503);
  assert.equal(remBadHead.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(remoteBadDir), [], "remote avatar hash mismatch must not persist cache or tmp files");

  // 5. T07 UI components: direction C aside + direction B stream (with & without profile), zero hardcoded persona, lightbox gallery trigger
  const zhMsgMod = loadTs("../apps/web/lib/i18n/msg.ts");
  const zhMessages = loadTs("../apps/web/lib/i18n/messages/zh.ts", { "../msg": zhMsgMod }).default;
  const { default: NotebookAvatar } = loadTs("../apps/web/components/notebook-avatar.tsx", { "../lib/notebook": notebook }, true);
  const glideMod = loadTs("../apps/web/components/notebook-glide.ts", {}, false);
  const i18nConfigMock = {
    htmlLang: () => "zh-CN",
    localizeHref: (href, locale) => (locale === "zh" ? href : `/${locale}${href}`),
  };
  const { default: NotebookAside } = loadTs(
    "../apps/web/components/notebook-aside.tsx",
    {
      "lucide-react": { Rss: () => null },
      "../lib/i18n/config": i18nConfigMock,
      "./locale-provider": {
        __esModule: true,
        default: ({ href, children, ...rest }) => React.createElement("a", { href, ...rest }, children),
        useLocale: () => "zh",
      },
      "./notebook-avatar": { __esModule: true, default: NotebookAvatar },
      "./notebook-glide": glideMod,
      "./notebook-aside.css": {},
    },
    true,
  );
  const { default: NotebookBody } = loadTs(
    "../apps/web/components/notebook-body.tsx",
    {
      "../lib/notebook": notebook,
      "./locale-provider": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
    },
    true,
  );
  const lightboxMod = loadTs(
    "../apps/web/components/image-lightbox.tsx",
    {
      "@base-ui/react/dialog": { Dialog: {} },
      "lucide-react": { ChevronLeft: () => null, ChevronRight: () => null, X: () => null },
      "./locale-provider": { useT: () => zhMessages },
      "./image-lightbox.css": {},
    },
    true,
  );
  const mediaMod = loadTs(
    "../apps/web/components/notebook-media.tsx",
    {
      "lucide-react": { ImageOff: () => null, Images: () => null },
      "../lib/notebook": notebook,
      "./image-lightbox": lightboxMod,
      "./locale-provider": { useT: () => zhMessages },
    },
    true,
  );
  const { default: NotebookWorkspace } = loadTs(
    "../apps/web/components/notebook-workspace.tsx",
    {
      "lucide-react": { Maximize2: () => null, Minimize2: () => null, X: () => null },
      "../lib/address-typing": { realHref: () => "http://127.0.0.1:2323/notebook" },
      "../lib/i18n/config": i18nConfigMock,
      "../lib/notebook": notebook,
      "./image-lightbox": { __esModule: true, default: ({ children }) => React.createElement("div", null, children) },
      "./locale-provider": { useLocale: () => "zh", useT: () => zhMessages },
      "./notebook-aside": { __esModule: true, default: NotebookAside },
      "./notebook-avatar": { __esModule: true, default: NotebookAvatar },
      "./notebook-copy-link": { __esModule: true, default: () => React.createElement("button", { type: "button" }, "复制直链") },
      "./notebook-glide": glideMod,
      "./notebook-media": mediaMod,
    },
    true,
  );
  const listMod = loadTs(
    "../apps/web/components/notebook-list.tsx",
    {
      "lucide-react": { Maximize2: () => null },
      "next/headers": { headers: async () => new Headers() },
      "next/navigation": { notFound: () => { throw new Error("NOT_FOUND"); }, unstable_rethrow: () => {} },
      "../lib/date": dateMod,
      "../lib/i18n/config": i18nConfigMock,
      "../lib/i18n/server": { getLocale: async () => "zh", getT: async () => zhMessages },
      "../lib/notebook": notebook,
      "../lib/notebook-data": {
        NOTEBOOK_PROXY_FAILURE_HEADER: "x-yozora-notebook-proxy-token",
        verifyNotebookProxyFailureToken: () => null,
        loadNotebookIndex: async () => ({ version: 1, generatedAt: "2026-12-01T10:00:00+08:00", entries: [] }),
      },
      "./image-lightbox": { __esModule: true, default: ({ children }) => React.createElement("div", null, children) },
      "./load-error": { __esModule: true, default: () => null },
      "./locale-provider": { __esModule: true, default: ({ href, children, ...rest }) => React.createElement("a", { href, ...rest }, children) },
      "./notebook-avatar": { __esModule: true, default: NotebookAvatar },
      "./notebook-body": { __esModule: true, default: NotebookBody },
      "./notebook-copy-link": { __esModule: true, default: () => React.createElement("button", { type: "button" }, "复制直链") },
      "./notebook-media": mediaMod,
      "./notebook-workspace": { __esModule: true, default: NotebookWorkspace },
      "./details-sidebar.css": {},
      "./notebook.css": {},
    },
    true,
  );

  const sampleProfile = {
    name: "Sample Writer",
    handle: "@sample_writer",
    bio: "Notes from orbit.",
    avatar: { path: "profile/avatar.webp", hash: "abcd1234", width: 256, height: 256 },
  };
  const asideWithProfile = renderToStaticMarkup(React.createElement(NotebookAside, {
    profile: sampleProfile,
    allTags: [{ name: "复盘", count: 2 }],
    viewCounts: { all: 4, media: 3, comic: 1 },
    activity: actDateStr,
    activeView: "all",
    href: listMod.notebookHref,
    t: zhMessages.notebook,
    clearFilterTitle: zhMessages.list.clearFilter,
  }));
  assert.ok(asideWithProfile.includes("/api/notebook/media/profile/avatar.webp?v=abcd1234"), "aside must render profile avatar via media proxy");
  assert.ok(asideWithProfile.includes("Sample Writer") && asideWithProfile.includes("@sample_writer"), "aside must render profile name and handle");
  assert.ok(asideWithProfile.includes("?view=media") && asideWithProfile.includes("?view=comic"), "aside must render media/comic view switches");
  assert.ok(asideWithProfile.includes("?day=2026-11-29"), "aside 14d constellation must link lit day to ?day=YYYY-MM-DD");

  const asideNoProfile = renderToStaticMarkup(React.createElement(NotebookAside, {
    allTags: [],
    viewCounts: { all: 0, media: 0, comic: 0 },
    activity: notebook.computeNotebookActivity([], { endDate: "2026-12-02" }),
    activeView: "all",
    href: listMod.notebookHref,
    t: zhMessages.notebook,
    clearFilterTitle: zhMessages.list.clearFilter,
  }));
  assert.ok(!asideNoProfile.includes("<img") && !asideNoProfile.includes("notebook-profile-handle"), "aside without profile must omit avatar and handle");

  const streamWithProfile = renderToStaticMarkup(await listMod.NotebookStream({
    entries: [viewEntries[5]],
    profile: sampleProfile,
    referenceYear: "2026",
  }));
  assert.ok(streamWithProfile.includes("data-has-avatar") && streamWithProfile.includes('data-lightbox-open="0"'), "stream card must render avatar column and gallery trigger");
  assert.ok(streamWithProfile.includes("4 张图") && streamWithProfile.includes("Sample Writer") && streamWithProfile.includes("@sample_writer"));

  const streamNoProfile = renderToStaticMarkup(await listMod.NotebookStream({
    entries: [viewEntries[0]],
    referenceYear: "2026",
  }));
  assert.ok(!streamNoProfile.includes("data-has-avatar") && !streamNoProfile.includes("notebook-handle"), "stream card without profile must collapse avatar column");

  for (const rel of [
    "../apps/web/components/notebook-aside.tsx",
    "../apps/web/components/notebook-avatar.tsx",
    "../apps/web/components/notebook-list.tsx",
    "../apps/web/components/notebook-copy-link.tsx",
    "../apps/web/components/notebook-workspace.tsx",
    "../apps/web/components/notebook-glide.ts",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.ok(!/久遠\s*真|@kuonshin/i.test(src), `${rel} must never hardcode persona name or handle`);
  }

  // URL helper & client popstate search parser parity
  assert.equal(notebook.notebookHref({ view: "all", page: 1 }), "/notebook");
  assert.equal(notebook.notebookHref({ view: "media", tag: "日常", day: "2026-12-01", page: 2 }), "/notebook?view=media&day=2026-12-01&tag=%E6%97%A5%E5%B8%B8&page=2");
  assert.equal(notebook.notebookHref({ id: "v-grid4", view: "comic", tag: "日常" }), "/notebook?id=v-grid4");
  const validSet = new Set(["v-grid4", "v-text"]);
  assert.deepEqual(plain(notebook.parseNotebookSearch("?view=comic&day=2026-11-29&tag=%E5%A4%8D%E7%9B%98&page=2", validSet)), {
    view: "comic",
    tag: "复盘",
    day: "2026-11-29",
    page: 2,
  });
  assert.deepEqual(plain(notebook.parseNotebookSearch("?id=v-grid4&view=comic", validSet)), {
    view: "all",
    id: "v-grid4",
    page: 1,
  });
  assert.deepEqual(plain(notebook.parseNotebookSearch("?id=missing-id", validSet)), {
    view: "all",
    page: 1,
  });

  // Strict query validator & proxy 404 helper (11 invalid query cases + unconfigured graceful pass-through)
  for (const bad of [
    "id=INVALID!",
    "page=abc",
    "page=0",
    "tag=",
    "tag=%20%20",
    "tag=a&tag=b",
    "day=2026-02-30",
    "day=bad",
    "view=bad",
    "view=",
    "id=v-grid4&page=2",
    "view=media&view=comic",
  ]) {
    assert.equal(notebook.parseNotebookStrictQuery(new URLSearchParams(bad)), null, `strict query should reject ?${bad}`);
  }
  assert.deepEqual(plain(notebook.parseNotebookStrictQuery(new URLSearchParams("view=comic&day=2026-11-29&tag=__all__"))), {
    view: "comic",
    tag: "__all__",
    day: "2026-11-29",
    page: 1,
  });

  const proxyHelper = loadTs("../apps/web/lib/notebook-data.ts", {
    "next/server": { connection: async () => {} },
    "./notebook": notebook,
  });
  process.env.KUONSHIN_LOCAL_DIR = localRepo;
  writeFileSync(indexFile, JSON.stringify({
    version: 1,
    generatedAt: "2026-12-01T10:00:00+08:00",
    entries: [{ id: "only-entry-1", publishedAt: "2026-12-01T09:00:00+08:00", tags: ["__all__"], content: "ok", images: [] }],
  }));
  for (const bad of [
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
  ]) {
    assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams(bad)), true, `proxy must 404 on ?${bad}`);
  }
  for (const ok of ["", "view=comic", "tag=__all__", "id=only-entry-1", "page=1"]) {
    assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams(ok)), false, `proxy must allow ?${ok}`);
  }
  process.env.KUONSHIN_LOCAL_DIR = "";
  process.env.KUONSHIN_GITHUB_REPO = "";
  process.env.KUONSHIN_GITHUB_TOKEN = "";
  assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams("view=bad")), true, "syntax-invalid query still 404s when source unconfigured");
  assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams("id=nonexistent-entry-999")), false, "data-dependent query defers to LoadError when source unconfigured");

  // Tag named "__all__" must never collide with "全部记录" measurement key
  const asideSrc = readFileSync(new URL("../apps/web/components/notebook-aside.tsx", import.meta.url), "utf8");
  assert.ok(asideSrc.includes('const ALL_TAG_KEY = "all"') && asideSrc.includes("`tag:${name}`"), "NotebookAside must namespace tag glide keys away from ALL_TAG_KEY");
  const asideWithAllTag = renderToStaticMarkup(React.createElement(NotebookAside, {
    profile: sampleProfile,
    allTags: [{ name: "__all__", count: 1 }],
    viewCounts: { all: 2, media: 1, comic: 0 },
    activity: actDateStr,
    activeView: "all",
    activeTag: "__all__",
    href: listMod.notebookHref,
    t: zhMessages.notebook,
    clearFilterTitle: zhMessages.list.clearFilter,
  }));
  assert.equal((asideWithAllTag.match(/class="notebook-tag-chip" aria-current="page"/g) ?? []).length, 1, "selecting tag __all__ must mark only #__all__ as aria-current=page");
  assert.ok(asideWithAllTag.includes("#__all__"));

  // SSR render of NotebookWorkspace (left-stable aside + right-dynamic stream)
  const workspaceHtml = renderToStaticMarkup(React.createElement(NotebookWorkspace, {
    profile: sampleProfile,
    allEntries: [viewEntries[5], viewEntries[0]].map(({ content: _c, ...rest }) => rest),
    renderedBodies: { "v-grid4": React.createElement("div", { className: "notebook-body" }, "4img"), "v-text": React.createElement("div", { className: "notebook-body" }, "text") },
    formattedTimes: { "v-grid4": "11月29日 22:15", "v-text": "11月28日 21:00" },
    allTags: [{ name: "复盘", count: 2 }, { name: "四格", count: 1 }],
    viewCounts: { all: 2, media: 1, comic: 1 },
    activity: actDateStr,
    initialFilter: { view: "comic", page: 1 },
  }));
  assert.ok(workspaceHtml.includes('id="entry-v-grid4"') && !workspaceHtml.includes('id="entry-v-text"'), "workspace SSR must filter right stream by initialFilter while keeping full aside stats");
  assert.ok(workspaceHtml.includes("全部") && workspaceHtml.includes("图文") && workspaceHtml.includes("四格"));
  const lightboxSrc = readFileSync(new URL("../apps/web/components/image-lightbox.tsx", import.meta.url), "utf8");
  assert.ok(
    lightboxSrc.includes("[data-lightbox-open]") &&
      lightboxSrc.includes(".lightbox-count") &&
      lightboxSrc.includes("img.complete && img.naturalWidth === 0") &&
      lightboxSrc.includes("onError={() => notifyLightboxImageError(image.src)}") &&
      lightboxSrc.includes("key={image.id}") &&
      lightboxSrc.includes("[activeImageId]"),
    "image-lightbox.tsx must key <img> by stable image.id and only reset scrollTop when activeImageId changes",
  );

  // Async image failure while lightbox is already open: prune failed item, preserve stable id & scroll without remount, close when empty
  const mockWindowLightbox = loadTs(
    "../apps/web/components/image-lightbox.tsx",
    {
      "@base-ui/react/dialog": { Dialog: {} },
      "lucide-react": { ChevronLeft: () => null, ChevronRight: () => null, X: () => null },
      "./locale-provider": { useT: () => zhMessages },
      "./image-lightbox.css": {},
    },
    true,
    { window: { location: { href: "http://127.0.0.1:2323/notebook" } } },
  );
  const itemA = { id: "0:http://127.0.0.1:2323/api/notebook/media/a/1.webp?v=1111aaaa", src: "http://127.0.0.1:2323/api/notebook/media/a/1.webp?v=1111aaaa", alt: "1", explicitTall: false, tall: false };
  const itemB = { id: "1:http://127.0.0.1:2323/api/notebook/media/a/2.webp?v=2222bbbb", src: "http://127.0.0.1:2323/api/notebook/media/a/2.webp?v=2222bbbb", alt: "2", explicitTall: false, tall: true };
  const itemC = { id: "2:http://127.0.0.1:2323/api/notebook/media/a/3.webp?v=3333cccc", src: "http://127.0.0.1:2323/api/notebook/media/a/3.webp?v=3333cccc", alt: "3", explicitTall: false, tall: false };
  const afterSecondFails = mockWindowLightbox.pruneLightboxImage({ images: [itemA, itemB], index: 0 }, "/api/notebook/media/a/2.webp?v=2222bbbb");
  assert.deepEqual(plain(afterSecondFails), { images: [itemA], index: 0 }, "when 2nd image fails asynchronously (relative src matching absolute), lightbox updates to 1/1");
  assert.equal(afterSecondFails.images[afterSecondFails.index].id, itemA.id, "subsequent failure must keep active image stable id unchanged");
  assert.equal(mockWindowLightbox.pruneLightboxImage(afterSecondFails, itemA.src), null, "when last remaining image fails, lightbox returns null to close");
  const keepSecondWhenFirstFails = mockWindowLightbox.pruneLightboxImage({ images: [itemA, itemB], index: 1 }, "/api/notebook/media/a/1.webp?v=1111aaaa");
  assert.deepEqual(plain(keepSecondWhenFirstFails), { images: [itemB], index: 0 }, "when viewing 2/2 and 1st image fails, active image stays B at index 0 (1/1)");
  assert.equal(keepSecondWhenFirstFails.images[keepSecondWhenFirstFails.index].id, itemB.id, "preceding failure must keep active image stable id unchanged to avoid remount/scroll reset");
  const clampCurrentFail = mockWindowLightbox.pruneLightboxImage({ images: [itemA, itemB, itemC], index: 1 }, itemB.src);
  assert.deepEqual(plain(clampCurrentFail), { images: [itemA, itemC], index: 1 }, "when active middle image fails, index clamps to adjacent valid image C");
  assert.equal(clampCurrentFail.images[clampCurrentFail.index].id, itemC.id, "when active image itself fails, active id transitions to adjacent valid image C");
  const receivedErrors = [];
  const unsubscribe = mockWindowLightbox.subscribeLightboxImageError((src) => receivedErrors.push(src));
  mockWindowLightbox.notifyLightboxImageError("/api/notebook/media/a/2.webp?v=2222bbbb");
  unsubscribe();
  mockWindowLightbox.notifyLightboxImageError(itemA.src);
  assert.deepEqual(receivedErrors, [itemB.src], "lightbox error subscription must normalize relative src to absolute and stop after unsubscribe");

  // Failed-image coordination: partial failure decrements button count to match zoomable items; total failure hides button
  const makeMediaWithInitialFailed = (initialFailed) =>
    loadTs(
      "../apps/web/components/notebook-media.tsx",
      {
        react: {
          ...React,
          useState: (init) => (typeof init === "object" && init !== null && !Array.isArray(init) && Object.keys(init).length === 0 ? [initialFailed, () => {}] : React.useState(init)),
        },
        "lucide-react": { ImageOff: () => null, Images: () => null },
        "../lib/notebook": notebook,
        "./image-lightbox": lightboxMod,
        "./locale-provider": { useT: () => zhMessages },
      },
      true,
    );
  const threeImgs = [img(21), img(22), img(23)];
  const renderMediaWithBtn = (mod) =>
    renderToStaticMarkup(
      React.createElement(
        mod.NotebookEntryMediaScope,
        null,
        React.createElement(mod.default, { images: threeImgs }),
        React.createElement(mod.NotebookGalleryButton, { total: threeImgs.length }),
      ),
    );
  const partialHtml = renderMediaWithBtn(makeMediaWithInitialFailed({ 0: true }));
  assert.equal((partialHtml.match(/class="notebook-zoom"/g) ?? []).length, 2, "partial failure must render only 2 zoomable buttons");
  assert.equal((partialHtml.match(/class="notebook-media-error"/g) ?? []).length, 1, "partial failure must render 1 error placeholder");
  assert.ok(partialHtml.includes("2 张图") && partialHtml.includes("查看全部 2 张配图"), "gallery button count must match remaining 2 available images");
  const allFailHtml = renderMediaWithBtn(makeMediaWithInitialFailed({ 0: true, 1: true, 2: true }));
  assert.equal((allFailHtml.match(/class="notebook-zoom"/g) ?? []).length, 0, "total failure must render 0 zoomable buttons");
  assert.ok(!allFailHtml.includes('data-lightbox-open="0"'), "total failure must hide gallery button instead of rendering inert trigger");

  // i18n: every notebook.* key must be read by a notebook component (orphans would be pushed to Core as junk entries)
  const zhSrc = readFileSync(new URL("../apps/web/lib/i18n/messages/zh.ts", import.meta.url), "utf8");
  const nbBlock = zhSrc.slice(zhSrc.indexOf("  notebook: {"), zhSrc.indexOf("\n  },", zhSrc.indexOf("  notebook: {")));
  const nbKeys = [...nbBlock.matchAll(/^    (\w+):/gm)].map((m) => m[1]);
  const nbConsumers = ["notebook-aside.tsx", "notebook-workspace.tsx", "notebook-media.tsx", "notebook-copy-link.tsx", "notebook-list.tsx"]
    .map((f) => readFileSync(new URL(`../apps/web/components/${f}`, import.meta.url), "utf8"))
    .concat(readFileSync(new URL("../apps/web/app/[locale]/notebook/page.tsx", import.meta.url), "utf8"))
    .join("\n");
  const nbOrphans = nbKeys.filter((key) => !new RegExp(`\\bt\\.${key}\\b`).test(nbConsumers));
  assert.ok(nbKeys.length > 20 && nbOrphans.length === 0, `zh.ts notebook.* has unused keys: ${nbOrphans.join(", ")}`);

  // CSS guards: 4px grid (no 2px gap), zero box-in-box slop, unified starlight hue, GPU gliding layers, long-tag overflow protection
  const nbCss = readFileSync(new URL("../apps/web/components/notebook.css", import.meta.url), "utf8");
  const asideCss = readFileSync(new URL("../apps/web/components/notebook-aside.css", import.meta.url), "utf8");
  const allNbCss = `${nbCss}\n${asideCss}`;
  assert.ok(!/\bgap:\s*2px\b/.test(allNbCss), "notebook CSS must adhere to 4px grid (no 2px gap)");
  assert.ok(!/\.notebook-view-count\s*\{[^}]*opacity:/s.test(asideCss), "selected view count must not attenuate contrast via opacity");
  assert.ok(!asideCss.includes(".notebook-constellation-box"), "14-day star map must not wrap cells in a box-in-box container");
  assert.ok(!/\.notebook-view-switch\s*\{[^}]*background:\s*var\(--muted\)/s.test(asideCss), "content view switch must not use boxed muted pill container");
  assert.ok(!/\.notebook-sky-cell\s*\{[^}]*border:\s*1px/s.test(asideCss), "14-day star cells must not draw square box borders");
  assert.ok(!/\.notebook-sky-cell\[data-comic\]::after\s*\{[^}]*background:/s.test(asideCss), "lit star cells must share unified starlight hue regardless of entry type");
  assert.ok(
    [".notebook-view-active", ".notebook-view-hover", ".notebook-sky-active", ".notebook-sky-hover", ".notebook-tag-active", ".notebook-tag-hover"].every((sel) => asideCss.includes(sel)) &&
      nbCss.includes(".notebook-act-hover"),
    "aside and action row must style shared active/hover gliding indicators",
  );
  assert.ok(!/notebook-(view|tag)-bar/.test(asideCss), "content view and tag index must not mix underline/side bars with pill indicators");
  assert.ok(/\.notebook-view-btn\s*\{[^}]*align-items:\s*center/s.test(asideCss), "view buttons must center text vertically so the hover pill matches the label");
  // 共享背板：默认透明、靠 data-shown 淡入，data-gliding 才过渡位移；减少动态效果时一律 0s
  assert.ok(/\.notebook-glide\s*\{[^}]*opacity:\s*0/s.test(nbCss) && nbCss.includes(".notebook-glide[data-shown]"), "glide indicators must stay mounted and fade via data-shown");
  const reducedBlock = nbCss.slice(nbCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.ok(reducedBlock.includes(".notebook-glide[data-gliding]") && reducedBlock.includes("transition: none !important"), "reduced-motion media query must override [data-gliding] specificity");
  assert.ok(/\.notebook-entry-tag\s*\{[^}]*max-width:\s*100%[^}]*text-overflow:\s*ellipsis/s.test(nbCss), "entry tags must guard 101-char overflow");
  assert.ok(/\.notebook-active-filters\s+\.active-filter\s*\{[^}]*max-width:\s*100%/s.test(nbCss), "ActiveFilter must guard long-tag overflow");

  // 7. Cross-chunk / multi-VM-context shared globalThis store (Proxy + RSC + Webhook)
  const sharedGlobal = {};
  const loadSharedData = () =>
    loadTs(
      "../apps/web/lib/notebook-data.ts",
      { "next/server": { connection: async () => {} }, "./notebook": notebook },
      false,
      { globalThis: sharedGlobal },
    );
  const proxyData = loadSharedData();
  const rscData = loadSharedData();
  const webhookData = loadSharedData();
  let crossRevalidateCalls = 0;
  const crossWebhookRoute = loadTs(
    "../apps/web/app/api/webhooks/notebook/route.ts",
    {
      "next/navigation": { unstable_rethrow: () => {} },
      "next/cache": { revalidateTag: () => { crossRevalidateCalls++; } },
      "@/lib/notebook-data": webhookData,
    },
    false,
    { globalThis: sharedGlobal },
  );

  const crossSecret = "cross-chunk-webhook-secret";
  process.env.KUONSHIN_LOCAL_DIR = "";
  process.env.KUONSHIN_GITHUB_REPO = "sin6626/KuonShin";
  process.env.KUONSHIN_GITHUB_REF = "main";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_cross_chunk_token";
  process.env.NOTEBOOK_WEBHOOK_SECRET = crossSecret;

  const mkRemoteDoc = (id, imgPath, hash) => JSON.stringify({
    version: 1,
    generatedAt: "2026-12-02T10:00:00+08:00",
    entries: [{
      id,
      publishedAt: "2026-12-02T09:00:00+08:00",
      tags: ["复盘"],
      content: `content-${id}`,
      images: [{ path: imgPath, hash, width: 640, height: 640 }],
    }],
  });
  const docV1 = mkRemoteDoc("old-1", "a/v1.webp", "1111aaaa");
  const docV2 = mkRemoteDoc("new-2", "a/v2.webp", "2222bbbb");

  const signCross = (body) => `sha256=${createHmac("sha256", crossSecret).update(body).digest("hex")}`;
  const sendCrossWebhook = async () => {
    const body = '{"ref":"refs/heads/main"}';
    const res = await crossWebhookRoute.POST(new Request("http://localhost/api/webhooks/notebook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-hub-signature-256": signCross(body),
      },
      body,
    }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { event: "push", revalidated: true });
  };

  // (A) Cold permalink request: Proxy -> RSC -> Media share 1 upstream fetch via globalThis[Symbol.for(...)]
  let crossFetchCount = 0;
  let upstreamDoc = docV1;
  globalThis.fetch = async () => {
    crossFetchCount++;
    return new Response(upstreamDoc, { status: 200 });
  };
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=old-1")), false, "Proxy sees old-1 on cold fetch");
  const coldIndex = await rscData.loadNotebookIndex();
  assert.deepEqual(coldIndex.entries.map((e) => e.id), ["old-1"]);
  assert.equal((await rscData.lookupPublishedMedia("a/v1.webp"))?.hash, "1111aaaa");
  assert.equal(crossFetchCount, 1, "Proxy + RSC + media must reuse 1 cold remote fetch across VM contexts");
  assert.ok(Object.getOwnPropertySymbols(sharedGlobal).includes(Symbol.for("yozora.notebook.store")), "store must live on globalThis[Symbol.for]");

  // (B) Webhook cross-instance instant invalidation: Proxy, RSC, and media allowlist switch to V2 immediately
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=new-2")), true, "before webhook, new-2 is 404");
  upstreamDoc = docV2;
  await sendCrossWebhook();
  assert.equal(crossRevalidateCalls, 1);
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=new-2")), false, "after webhook, Proxy immediately allows new-2");
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=old-1")), true, "after webhook, Proxy immediately 404s deleted old-1");
  const v2Index = await rscData.loadNotebookIndex();
  assert.deepEqual(v2Index.entries.map((e) => e.id), ["new-2"]);
  assert.equal(await rscData.lookupPublishedMedia("a/v1.webp"), null, "after webhook, old media removed from allowlist");
  assert.equal((await rscData.lookupPublishedMedia("a/v2.webp"))?.hash, "2222bbbb", "after webhook, new media added to allowlist");
  assert.equal(crossFetchCount, 2, "post-webhook Proxy + RSC + media share 1 fresh fetch");

  // (C) In-flight stale response race guard: generation prevents stale V1 from poisoning post-webhook cache
  webhookData.invalidateNotebookCache();
  let releaseSlowV1;
  let raceFetchCount = 0;
  globalThis.fetch = () => {
    raceFetchCount++;
    if (raceFetchCount === 1) {
      return new Promise((resolve) => {
        releaseSlowV1 = () => resolve(new Response(docV1, { status: 200 }));
      });
    }
    return Promise.resolve(new Response(docV2, { status: 200 }));
  };
  const slowReq = rscData.loadNotebookIndex();
  await sendCrossWebhook();
  releaseSlowV1();
  const staleRes = await slowReq;
  assert.deepEqual(staleRes.entries.map((e) => e.id), ["old-1"], "in-flight request resolves with its own response");
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=new-2")), false, "stale V1 must NOT poison post-webhook Proxy cache");
  assert.equal(await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=old-1")), true, "stale V1 must NOT linger after webhook");
  assert.deepEqual((await rscData.loadNotebookIndex()).entries.map((e) => e.id), ["new-2"], "subsequent RSC load fetches fresh V2");
  assert.equal(raceFetchCount, 2);

  // (D) Remote cold timeout: single 5s timeout in Proxy -> <15ms 3s-cooldown hit in RSC (no double timeout), immediate recovery after invalidate
  webhookData.invalidateNotebookCache();
  let hangFetchCount = 0;
  let hangMode = true;
  globalThis.fetch = (_url, init) => {
    hangFetchCount++;
    if (!hangMode) return Promise.resolve(new Response(docV2, { status: 200 }));
    return new Promise((_resolve, reject) => {
      // AbortSignal.timeout 在 Node.js 中默认 unref，模拟挂起 socket 需保持事件循环存活至 abort 触发
      const keepAlive = setTimeout(() => {}, 10_000);
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(keepAlive);
          reject(init.signal.reason ?? new Error("aborted"));
        },
        { once: true },
      );
    });
  };
  const tTimeoutStart = Date.now();
  const proxyDuringTimeout = await proxyData.shouldNotFoundNotebookRequest(new URLSearchParams("id=new-2"));
  const proxyTimeoutMs = Date.now() - tTimeoutStart;
  assert.equal(proxyDuringTimeout, false, "Proxy must fail-open on remote timeout so RSC renders LoadError");
  assert.equal(hangFetchCount, 1, "Proxy cold timeout triggers exactly 1 upstream fetch");
  assert.ok(proxyTimeoutMs >= 4500 && proxyTimeoutMs < 7000, `Proxy timeout should use 5s budget, got ${proxyTimeoutMs}ms`);

  const tCooldownStart = Date.now();
  await assert.rejects(
    () => rscData.loadNotebookIndex(),
    (err) => err?.code === "remote_fetch_failed",
    "RSC immediately reuses 3s failure cooldown",
  );
  const cooldownMs = Date.now() - tCooldownStart;
  assert.ok(cooldownMs < 50, `RSC cooldown hit must be instantaneous (<50ms), got ${cooldownMs}ms`);
  assert.equal(hangFetchCount, 1, "RSC must NOT issue a second upstream fetch during 3s failure cooldown");

  // Config errors never enter remoteFailure cooldown; invalidate clears cooldown immediately
  process.env.KUONSHIN_GITHUB_TOKEN = "";
  await assert.rejects(() => rscData.loadNotebookIndex(), (err) => err?.code === "source_unconfigured");
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_cross_chunk_token";
  hangMode = false;
  await sendCrossWebhook();
  assert.deepEqual((await rscData.loadNotebookIndex()).entries.map((e) => e.id), ["new-2"], "invalidateNotebookCache must immediately clear failure cooldown");
  assert.equal(hangFetchCount, 2);

  // (E) Stateless HMAC failure token: 300+ concurrent tokens never evict active token, rejects forged/tampered/expired/wrong-secret, and real NextRequest proxy.ts strips external header across all branches
  webhookData.invalidateNotebookCache();
  let slowFailFetches = 0;
  globalThis.fetch = async () => {
    slowFailFetches++;
    return new Response("upstream error", { status: 502 });
  };
  const verdictFail = await proxyData.checkNotebookProxyRequest(new URLSearchParams("id=new-2"));
  assert.equal(verdictFail.notFound, false);
  assert.ok(typeof verdictFail.failureToken === "string" && verdictFail.failureToken.split(":").length === 3, "Proxy failure must issue signed HMAC token");
  assert.equal(slowFailFetches, 1);

  // Issue 320 concurrent failure tokens (past previous 256 cap); first token must remain valid within 30s TTL with zero eviction
  for (let i = 0; i < 320; i++) {
    const extra = await proxyData.checkNotebookProxyRequest(new URLSearchParams(`id=concurrent-${i}`));
    assert.ok(typeof extra.failureToken === "string");
  }
  assert.equal(slowFailFetches, 1, "320 concurrent checks during 3s cooldown must still reuse failure cooldown");

  // Simulate 3s process cooldown expiring before first request's RSC runs (e.g. 4.2s Core i18n delay)
  const storeObj = sharedGlobal[Symbol.for("yozora.notebook.store")];
  assert.ok(storeObj?.remoteFailure && Buffer.isBuffer(storeObj.tokenSecret));
  storeObj.remoteFailure.expiresAt = performance.now() - 1;

  // First token verifies cleanly across VM contexts after 320 subsequent tokens and >3s cooldown expiry
  const verifiedErr = rscData.verifyNotebookProxyFailureToken(verdictFail.failureToken);
  assert.ok(verifiedErr instanceof notebook.NotebookError, "verified failure must use caller chunk's NotebookError");
  assert.equal(verifiedErr?.code, "remote_fetch_failed");
  assert.equal(slowFailFetches, 1);

  // Tampered, malformed, expired, and foreign-secret tokens must all be rejected
  const [tokCode, tokExp, tokSig] = verdictFail.failureToken.split(":");
  const expiredExp = String(Math.max(0, Math.floor(performance.now()) - 10));
  const expiredSig = createHmac("sha256", storeObj.tokenSecret).update(`${tokCode}:${expiredExp}`).digest("hex");
  const foreignSig = createHmac("sha256", randomBytes(32)).update(`${tokCode}:${tokExp}`).digest("hex");
  for (const badTok of [
    "",
    "forged-external-token",
    `invalid_code:${tokExp}:${tokSig}`,
    `${tokCode}:${Number(tokExp) + 1}:${tokSig}`,
    `${tokCode}:${tokExp}:${tokSig.slice(0, -1)}${tokSig.endsWith("0") ? "1" : "0"}`,
    `${tokCode}:${tokExp}:${tokSig}:extra`,
    `${tokCode}:${expiredExp}:${expiredSig}`,
    `${tokCode}:${tokExp}:${foreignSig}`,
  ]) {
    assert.equal(rscData.verifyNotebookProxyFailureToken(badTok), null, `must reject invalid/expired/forged token: ${badTok}`);
  }

  // Fresh HTTP request after 3s cooldown expiry retries upstream normally without Webhook
  globalThis.fetch = async () => {
    slowFailFetches++;
    return new Response(docV2, { status: 200 });
  };
  assert.deepEqual((await rscData.loadNotebookIndex()).entries.map((e) => e.id), ["new-2"]);
  assert.equal(slowFailFetches, 2);

  // Real NextRequest test on apps/web/proxy.ts: unconditionally strip BOTH sentinel AND same-process valid HMAC tokens on every /notebook and /notebook/__not-found route
  const nextServer = require("next/server");
  const realI18nConfig = loadTs("../apps/web/lib/i18n/config.ts");
  const proxyMod = loadTs(
    "../apps/web/proxy.ts",
    {
      "next/server": nextServer,
      "./lib/i18n/config": realI18nConfig,
      "./lib/notebook-data": proxyData,
    },
    false,
    { globalThis: sharedGlobal },
  );
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/ai/i18n")) {
      return new Response(JSON.stringify({ enabled: true, languages: ["en", "ja"] }), { status: 200 });
    }
    return new Response(docV2, { status: 200 });
  };
  const headerName = proxyData.NOTEBOOK_PROXY_FAILURE_HEADER;
  const assertHeaderStripped = (res, label) => {
    const overrideList = (res.headers.get("x-middleware-override-headers") ?? "").split(",").map((s) => s.trim());
    assert.ok(overrideList.length > 0 && overrideList[0] !== "", `${label}: must explicitly override request headers`);
    assert.ok(!overrideList.includes(headerName), `${label}: override list must strip ${headerName}`);
    assert.equal(res.headers.get(`x-middleware-request-${headerName}`), null, `${label}: external token must not reach downstream`);
  };
  for (const [tokenLabel, tokenVal] of [
    ["sentinel", "external-sentinel-value"],
    ["valid-same-process-hmac", verdictFail.failureToken],
  ]) {
    const injectedHeaders = { [headerName]: tokenVal, "x-keep-test": "1" };
    for (const [label, reqUrl, extraHeaders] of [
      ["zh default /notebook rewrite", "http://127.0.0.1:2323/notebook", {}],
      ["zh default /notebook?view=bad 404 rewrite", "http://127.0.0.1:2323/notebook?view=bad", {}],
      ["zh internal /zh/notebook", "http://127.0.0.1:2323/zh/notebook", { "x-locale-rewrite": "1" }],
      ["zh direct /notebook/__not-found", "http://127.0.0.1:2323/notebook/__not-found", {}],
      ["zh internal /zh/notebook/__not-found", "http://127.0.0.1:2323/zh/notebook/__not-found", { "x-locale-rewrite": "1" }],
      ["en /en/notebook", "http://127.0.0.1:2323/en/notebook", {}],
      ["en /en/notebook?view=bad 404 rewrite", "http://127.0.0.1:2323/en/notebook?view=bad", {}],
      ["en direct /en/notebook/__not-found", "http://127.0.0.1:2323/en/notebook/__not-found", {}],
      ["ja /ja/notebook", "http://127.0.0.1:2323/ja/notebook", {}],
      ["ja direct /ja/notebook/__not-found", "http://127.0.0.1:2323/ja/notebook/__not-found", {}],
    ]) {
      const req = new nextServer.NextRequest(reqUrl, { headers: { ...injectedHeaders, ...extraHeaders } });
      const res = await proxyMod.proxy(req);
      assertHeaderStripped(res, `${label} [${tokenLabel}]`);
      assert.equal(res.headers.get("x-middleware-request-x-keep-test"), "1", `${label} [${tokenLabel}]: unrelated headers must remain intact`);
    }
  }
  // A forged x-locale-rewrite header on an external /zh/notebook request must not skip the strict 404 precheck
  for (const [label, reqUrl, expectNotFound] of [
    ["forged zh missing id", "http://127.0.0.1:2323/zh/notebook?id=definitely-missing", true],
    ["forged zh bad view", "http://127.0.0.1:2323/zh/notebook?view=bad", true],
    ["forged zh valid id", "http://127.0.0.1:2323/zh/notebook?id=new-2", false],
  ]) {
    const res = await proxyMod.proxy(new nextServer.NextRequest(reqUrl, { headers: { "x-locale-rewrite": "1" } }));
    const rewrite = res.headers.get("x-middleware-rewrite") ?? "";
    assert.equal(rewrite.endsWith("/zh/notebook/__not-found"), expectNotFound, `${label}: forged x-locale-rewrite must not bypass the 404 precheck (${rewrite})`);
  }
  assert.equal((await proxyMod.proxy(new nextServer.NextRequest("http://127.0.0.1:2323/zh/notebook?view=bad"))).status, 308, "external /zh/ without mark still redirects");

  // Only when THIS proxy() invocation itself hits a remote failure does it mint & forward a fresh token
  webhookData.invalidateNotebookCache();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/ai/i18n")) {
      return new Response(JSON.stringify({ enabled: true, languages: ["en", "ja"] }), { status: 200 });
    }
    return new Response("upstream down", { status: 502 });
  };
  const freshFailRes = await proxyMod.proxy(
    new nextServer.NextRequest("http://127.0.0.1:2323/notebook?id=new-2", { headers: { [headerName]: "external-sentinel" } }),
  );
  const mintedToken = freshFailRes.headers.get(`x-middleware-request-${headerName}`);
  assert.ok(mintedToken && mintedToken !== "external-sentinel", "proxy must replace stripped header with fresh minted token on own remote failure");
  assert.equal(rscData.verifyNotebookProxyFailureToken(mintedToken)?.code, "remote_fetch_failed");

  console.log(`PASS notebook v2 profile/comic-5img/TZ(${process.env.TZ ?? "system"})/nanosecond/avatar-allowlist-and-hash-mismatch/ui-v2/cross-chunk-store`);
} finally {
  globalThis.fetch = savedFetch;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const dir of [localSnapDir, remoteOkDir, remoteBadDir]) {
    try {
      for (const name of readdirSync(dir)) unlinkSync(path.join(dir, name));
    } catch {}
  }
  for (const file of [avatarFile, indexFile]) {
    try { unlinkSync(file); } catch {}
  }
  for (const dir of [localSnapDir, remoteOkDir, remoteBadDir, profileDir, assetsDir, nbDir, localRepo, tmpRoot]) {
    try { rmdirSync(dir); } catch {}
  }
}
