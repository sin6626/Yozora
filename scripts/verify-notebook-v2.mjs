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

// 2. 排页：有图的从左页开始、字和图面对面；纯文字接着写；写不下的占几页；结尾总是“还没写到这儿”，总页数是偶数
const img = (n, extra = {}) => ({ path: `a/${n}.webp`, hash: `${String(n).padStart(8, "0")}`, ...extra });
assert.equal(notebook.isNotebookComicEntry({ images: [img(2, { width: 600, height: 1500 })] }), true, "tall vertical strip is comic");
assert.equal(notebook.isNotebookComicEntry({ images: [1, 2, 3, 4].map((n) => img(n)) }), true, "strict 4 images is comic");
assert.equal(notebook.isNotebookComicEntry({ images: [1, 2, 3, 4, 5].map((n) => img(n)) }), false, "5 normal images must NOT be classified as comic");
const layoutKeys = (...args) => plain(notebook.layoutNotebook(...args).map((page) => page.key));
assert.deepEqual(layoutKeys([]), ["inside", "contents:0", "unwritten", "after:unwritten"]);
assert.deepEqual(
  layoutKeys([{ id: "note-a", images: [] }, { id: "note-b", images: [] }, { id: "comic", images: [1, 2] }, { id: "photo", images: [1] }]),
  ["inside", "contents:0", "text:note-a:0", "text:note-b:0", "text:comic:0", "image:comic:0", "image:comic:1", "after:image:comic:1", "text:photo:0", "image:photo:0", "unwritten", "after:unwritten"],
);
// fit：量出来的字。一页 18 行、一行 33px（1440×900 时的样子）
const fit = (parts, lines, extra = {}) => ({ parts, lines, rows: 18, line: 33, ...extra });
assert.deepEqual(
  layoutKeys([{ id: "long", images: [] }, { id: "photo", images: [1] }], { long: fit(3, 4) }),
  ["inside", "contents:0", "text:long:0", "text:long:1", "text:long:2", "after:text:long:2", "text:photo:0", "image:photo:0", "unwritten", "after:unwritten"],
  "纯文字不受影响：最后一页空得再多也没有图可贴",
);
// 第一张图贴到字的最后一页下面：哪页贴了图、后面的图从第二张起各占一页
const inlined = (entries, fits) => plain(notebook.layoutNotebook(entries, fits).filter((page) => page.kind === "text" || page.kind === "image").map((page) => `${page.key}${page.image === 0 && page.kind === "text" ? "+0" : ""}`));
const fourImages = [1, 2, 3, 4];
assert.deepEqual(
  inlined([{ id: "seven", images: fourImages }], { seven: fit(2, 2) }),
  ["text:seven:0", "text:seven:1+0", "image:seven:1", "image:seven:2", "image:seven:3"],
  "字写到第二页只有两行（《七百块》）：第一张漫画贴在两行字下面",
);
assert.deepEqual(
  inlined([{ id: "seven", images: fourImages }], { seven: fit(2, 10) }),
  ["text:seven:0", "text:seven:1", "image:seven:0", "image:seven:1", "image:seven:2", "image:seven:3"],
  "续页下面空得不够半页：照旧另起一页贴图",
);
assert.deepEqual(
  inlined([{ id: "seven", images: [1] }], { seven: fit(3, 3) }),
  ["text:seven:0", "text:seven:1", "text:seven:2+0"],
  "字写了几页、只有一张图：贴在最后一页下面",
);
assert.deepEqual(
  inlined([{ id: "vinyl", images: [1] }], { vinyl: fit(1, 5) }),
  ["text:vinyl:0", "image:vinyl:0"],
  "一段话配一张图（《复古黑胶》）：下面空得再多也不贴，左页写字、右页贴图",
);
assert.deepEqual(
  inlined([{ id: "short", images: fourImages }], { short: fit(1, 6) }),
  ["text:short:0+0", "image:short:1", "image:short:2", "image:short:3"],
  "一页短文配好几张图：第一张贴在字下面，右页紧接第二张",
);
assert.deepEqual(
  inlined([{ id: "short", images: fourImages }], { short: fit(1, 10) }),
  ["text:short:0", "image:short:0", "image:short:1", "image:short:2", "image:short:3"],
  "一页短文配好几张图、字写过半页：不贴",
);
assert.deepEqual(inlined([{ id: "seven", images: fourImages }], {}), ["text:seven:0", "image:seven:0", "image:seven:1", "image:seven:2", "image:seven:3"], "还没量（服务端）：照旧");
// 阈值两头：空处要过半页（0.52）且至少 240px；窗口很矮、一行只有 24px 时同样的空行数可能不够
assert.equal(notebook.inlinesFirstImage(2, fit(1, 8)), true, "18 行空 10 行（0.56）");
assert.equal(notebook.inlinesFirstImage(2, fit(1, 9)), false, "18 行空 9 行（0.5）不到半页多");
assert.equal(notebook.inlinesFirstImage(2, fit(1, 8, { line: 23 })), false, "空 10 行但只有 230px");
assert.equal(notebook.inlinesFirstImage(2, fit(1, 8, { line: 24 })), true, "空 10 行、240px");
assert.equal(notebook.inlinesFirstImage(0, fit(2, 1)), false, "没有图");
assert.equal(notebook.inlinesFirstImage(3, undefined), false, "没量过");
// 手机上没有左右两页：一段话配一张图，空处够也贴在字下面；电脑上照旧左文右图
assert.equal(notebook.inlinesFirstImage(1, fit(1, 4)), false, "电脑：一段话配一张图不贴");
assert.equal(notebook.inlinesFirstImage(1, fit(1, 4), false), true, "手机：一段话配一张图，空处够就贴");
assert.equal(notebook.inlinesFirstImage(1, fit(1, 9), false), false, "手机：空处不到半页还是另起一页");
// 手机一屏一页：目录按量出来的页数排，每条的字写不下接到下一页，图一张一页，贴在字下面的那张不再单独占一页
const phoneKeys = (...args) => plain(notebook.layoutNotebookPhone(...args).map((page) => `${page.key}${page.kind === "text" && page.image === 0 ? "+0" : ""}`));
assert.deepEqual(
  phoneKeys([{ id: "a", images: [1, 2] }, { id: "b", images: [1] }, { id: "c", images: [] }], { [notebook.NOTEBOOK_PHONE_CONTENTS]: fit(2, 3), a: fit(2, 3), b: fit(1, 4), c: fit(1, 12) }),
  ["contents:0", "contents:1", "text:a:0", "text:a:1+0", "image:a:1", "text:b:0+0", "text:c:0"],
);
assert.deepEqual(phoneKeys([{ id: "a", images: [1] }], {}), ["contents:0", "text:a:0", "image:a:0"], "还没量（服务端）：目录一页，字一页，图一页");
// 贴过图以后左右页还是成对的：每条有图的仍从左页开始，总页数是偶数
const mixed = notebook.layoutNotebook(
  [{ id: "a", images: fourImages }, { id: "b", images: [1] }, { id: "c", images: [] }, { id: "d", images: fourImages }],
  { a: fit(1, 6), b: fit(1, 4), c: fit(1, 4), d: fit(2, 2) },
);
for (const id of ["a", "b", "d"]) assert.equal(mixed.findIndex((page) => page.key === `text:${id}:0`) % 2, 0, `${id} 从左页开始`);
assert.equal(mixed.length % 2, 0);
assert.equal(new Set(mixed.map((page) => page.key)).size, mixed.length, "贴过图以后每页的 key 也不重复");
// 重新分页后面数变少：拿着旧面数（翻到一半松手）也只落在还存在的那几面上，不会读到不存在的页
const shrunk = notebook.layoutNotebook([{ id: "seven", images: fourImages }], { seven: fit(2, 2) });
const shrunkLast = shrunk.length / 2 - 1;
assert.equal(notebook.notebookSpreadKey(shrunk, 1), "text:seven:0");
assert.equal(notebook.notebookSpreadKey(shrunk, shrunkLast + 3), shrunk[shrunkLast * 2].key, "超出最后一面的夹到最后一面");
assert.equal(notebook.notebookSpreadKey(shrunk, -2), "inside", "小于 0 的夹到第一面");
assert.equal(notebook.notebookSpreadKey(shrunk, Number.NaN), "inside");
assert.equal(notebook.notebookSpreadKey(shrunk, 1.7), "text:seven:0", "小数按所在那一面");
// 相纸的比例：图读出来以后按真实像素；索引没写宽高时读出来之前不给比例（CSS 先按方的占位）；写错的以真实的为准
assert.equal(notebook.notebookPrintRatio(1302, 1380), 1302 / 1380);
assert.equal(notebook.notebookPrintRatio(undefined, undefined), undefined, "没写宽高、还没读出来");
assert.equal(notebook.notebookPrintRatio(undefined, undefined, 1 / 3), 1 / 3, "没写宽高的竖图读出来以后");
assert.equal(notebook.notebookPrintRatio(800, 800, 1200 / 630), 1200 / 630, "索引写成方的、其实是横图");
assert.equal(notebook.notebookPrintRatio(800, 600, 0), 800 / 600, "读出来是 0（坏图）时还按索引的");
assert.equal(notebook.notebookPrintRatio(800, 600, Number.NaN), 800 / 600);
const manyPages = notebook.layoutNotebook(Array.from({ length: 30 }, (_, n) => ({ id: `n-${n}`, images: n % 3 ? [] : [1] })));
assert.deepEqual(plain(manyPages.filter((page) => page.kind === "contents").map((page) => page.from)), [0, 14, 28], "目录写不下时接着往后写");
assert.equal(new Set(manyPages.map((page) => page.key)).size, manyPages.length, "每页的 key 不重复");
assert.equal(manyPages.length % 2, 0);

// 3. 时间比较精确到纳秒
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
// 4. profile.avatar allowlist proxy: local (200/HEAD/404/503 hash mismatch) + remote (404/200 immutable/cache hit + 503 hash mismatch)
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
  "YOZORA_INTERNAL_KEY",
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
  delete process.env.YOZORA_INTERNAL_KEY;
  delete process.env.MIX_SPACE_INTERNAL_API_URL;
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

  // 5. 组件里不写死人设；地址里只认 ?id=，旧的筛选链接照样打开本子
  for (const rel of ["notebook-avatar.tsx", "notebook-list.tsx", "notebook-book.tsx", "notebook-copy-link.tsx"]) {
    const src = readFileSync(new URL(`../apps/web/components/${rel}`, import.meta.url), "utf8");
    assert.ok(!/久遠\s*真|@kuonshin/i.test(src), `${rel} must never hardcode persona name or handle`);
  }
  assert.equal(notebook.notebookHref(), "/notebook");
  assert.equal(notebook.notebookHref("v-grid4"), "/notebook?id=v-grid4");
  for (const bad of ["id=INVALID!", "id=", "id=v-grid4&id=v-text"]) {
    assert.equal(notebook.parseNotebookQuery(new URLSearchParams(bad)), null, `should reject ?${bad}`);
  }
  assert.deepEqual(plain(notebook.parseNotebookQuery(new URLSearchParams("view=comic&tag=x&page=2"))), {});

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
  for (const bad of ["id=INVALID!", "id=nonexistent-entry-999", "id=only-entry-1&id=only-entry-1"]) {
    assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams(bad)), true, `proxy must 404 on ?${bad}`);
  }
  for (const ok of ["", "view=comic", "tag=__all__&page=9", "id=only-entry-1"]) {
    assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams(ok)), false, `proxy must allow ?${ok}`);
  }
  process.env.KUONSHIN_LOCAL_DIR = "";
  process.env.KUONSHIN_GITHUB_REPO = "";
  process.env.KUONSHIN_GITHUB_TOKEN = "";
  assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams("id=BAD!")), true, "syntax-invalid query still 404s when source unconfigured");
  assert.equal(await proxyHelper.shouldNotFoundNotebookRequest(new URLSearchParams("id=nonexistent-entry-999")), false, "data-dependent query defers to LoadError when source unconfigured");

  // Async image failure while lightbox is already open: prune failed item, preserve stable id & scroll without remount, close when empty
  const mockWindowLightbox = loadTs(
    "../apps/web/components/image-lightbox.tsx",
    {
      "@base-ui/react/dialog": { Dialog: {} },
      "lucide-react": { ChevronLeft: () => null, ChevronRight: () => null, X: () => null },
      "./locale-provider": { useT: () => ({}) },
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

  // i18n: every notebook.* key must be read by a notebook component (orphans would be pushed to Core as junk entries)
  const zhSrc = readFileSync(new URL("../apps/web/lib/i18n/messages/zh.ts", import.meta.url), "utf8");
  const nbBlock = zhSrc.slice(zhSrc.indexOf("  notebook: {"), zhSrc.indexOf("\n  },", zhSrc.indexOf("  notebook: {")));
  const nbKeys = [...nbBlock.matchAll(/^    (\w+):/gm)].map((m) => m[1]);
  const nbConsumers = ["notebook-book.tsx", "notebook-print.tsx", "notebook-copy-link.tsx", "notebook-list.tsx"]
    .map((f) => readFileSync(new URL(`../apps/web/components/${f}`, import.meta.url), "utf8"))
    .concat(readFileSync(new URL("../apps/web/app/[locale]/notebook/page.tsx", import.meta.url), "utf8"))
    .join("\n");
  const nbOrphans = nbKeys.filter((key) => !new RegExp(`\\bt\\.${key}\\b`).test(nbConsumers));
  assert.ok(nbKeys.length > 10 && nbOrphans.length === 0, `zh.ts notebook.* has unused keys: ${nbOrphans.join(", ")}`);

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
      ["zh default /notebook?id=BAD! 404 rewrite", "http://127.0.0.1:2323/notebook?id=BAD!", {}],
      ["zh internal /zh/notebook", "http://127.0.0.1:2323/zh/notebook", { "x-locale-rewrite": "1" }],
      ["zh direct /notebook/__not-found", "http://127.0.0.1:2323/notebook/__not-found", {}],
      ["zh internal /zh/notebook/__not-found", "http://127.0.0.1:2323/zh/notebook/__not-found", { "x-locale-rewrite": "1" }],
      ["en /en/notebook", "http://127.0.0.1:2323/en/notebook", {}],
      ["en /en/notebook?id=BAD! 404 rewrite", "http://127.0.0.1:2323/en/notebook?id=BAD!", {}],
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
    ["forged zh bad id", "http://127.0.0.1:2323/zh/notebook?id=BAD!", true],
    ["forged zh valid id", "http://127.0.0.1:2323/zh/notebook?id=new-2", false],
  ]) {
    const res = await proxyMod.proxy(new nextServer.NextRequest(reqUrl, { headers: { "x-locale-rewrite": "1" } }));
    const rewrite = res.headers.get("x-middleware-rewrite") ?? "";
    assert.equal(rewrite.endsWith("/zh/notebook/__not-found"), expectNotFound, `${label}: forged x-locale-rewrite must not bypass the 404 precheck (${rewrite})`);
  }
  assert.equal((await proxyMod.proxy(new nextServer.NextRequest("http://127.0.0.1:2323/zh/notebook?id=BAD!"))).status, 308, "external /zh/ without mark still redirects");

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

  console.log(`PASS notebook v2 profile/comic-5img/TZ(${process.env.TZ ?? "system"})/nanosecond/avatar-allowlist-and-hash-mismatch/page-layout/cross-chunk-store`);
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
