import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true };

function loadTs(relPath, mocks = {}, globals = {}, jsx = false) {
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

// 1. Pure path/schema/layout/feed helpers (including invalid index.json schemas)
assert.deepEqual(plain(notebook.parseNotebookAssetPath(["a", "b", "c.webp"])), { relPath: "a/b/c.webp", ext: ".webp", mime: "image/webp" });
for (const bad of [
  [],
  ["a", "b", "c", "d.webp"],
  ["..", "setting.md"],
  ["a", "..", "x.png"],
  ["%2e%2e", "x.png"],
  [".hidden.png"],
  ["a/b.png"],
  ["a", "icon.svg"],
  ["a", "note.md"],
  ["a", "index.json"],
  ["a\\b.png"],
]) {
  assert.equal(notebook.parseNotebookAssetPath(bad), null, `should reject ${JSON.stringify(bad)}`);
}

const mkDoc = (entry) => ({ version: 1, generatedAt: "2026-11-30T10:00:00+08:00", entries: [entry] });
for (const [label, invalid] of [
  ["explicit draft", mkDoc({ id: "e-1", status: "draft", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "x", images: [] })],
  ["no timezone", mkDoc({ id: "e-2", publishedAt: "2026-11-30T09:00:00", tags: [], content: "x", images: [] })],
  ["non-existent calendar date", mkDoc({ id: "e-3", publishedAt: "2026-02-30T09:00:00+08:00", tags: [], content: "x", images: [] })],
  ["depth > 3 path", mkDoc({ id: "e-4", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "x", images: [{ path: "a/b/c/d.png", hash: "1111aaaa" }] })],
  ["svg image", mkDoc({ id: "e-5", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "x", images: [{ path: "a/b.svg", hash: "1111aaaa" }] })],
  ["empty content and empty images", mkDoc({ id: "e-6", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "   ", images: [] })],
  ["duplicate id", { version: 1, generatedAt: "2026-11-30T10:00:00+08:00", entries: [
    { id: "dup-1", publishedAt: "2026-11-30T09:00:00+08:00", tags: [], content: "a", images: [] },
    { id: "dup-1", publishedAt: "2026-11-30T08:00:00+08:00", tags: [], content: "b", images: [] },
  ] }],
]) {
  assert.throws(() => notebook.parseNotebookIndex(invalid), `parseNotebookIndex should reject: ${label}`);
}

assert.equal(notebook.notebookImageLayout([{ width: 600, height: 1500 }]), "strip");
assert.equal(notebook.notebookImageLayout([{ width: 800, height: 800 }]), "single");
assert.equal(notebook.notebookImageLayout([{}, {}]), "grid-2");
assert.equal(notebook.notebookImageLayout([{}, {}, {}]), "grid-3");
assert.equal(notebook.notebookImageLayout([{}, {}, {}, {}]), "grid-4");

assert.equal(notebook.resolveFeedHttpUrl("/posts", "https://sin6626.me/notebook?id=a"), "https://sin6626.me/posts");
assert.equal(notebook.resolveFeedHttpUrl("//evil.com/x", "https://sin6626.me/notebook?id=a"), undefined);
assert.equal(notebook.resolveFeedHttpUrl("irc://irc.libera.chat/#x", "https://sin6626.me/notebook?id=a"), undefined);
assert.equal(notebook.resolveFeedHttpUrl("https:evil.com", "https://sin6626.me/notebook?id=a"), undefined);

assert.deepEqual(plain(notebook.safeNotebookLinkHref("/posts")), { href: "/posts", external: false });
assert.deepEqual(plain(notebook.safeNotebookLinkHref("./posts")), { href: "/posts", external: false });
assert.deepEqual(plain(notebook.safeNotebookLinkHref("?tag=a")), { href: "/notebook?tag=a", external: false });
assert.deepEqual(plain(notebook.safeNotebookLinkHref("#entry-1")), { href: "#entry-1", external: false });
assert.deepEqual(plain(notebook.safeNotebookLinkHref("https://example.com/a")), { href: "https://example.com/a", external: true });
for (const badHref of ["javascript:alert(1)", "data:text/html,1", "irc://irc.libera.chat/#x", "mailto:a@b.com", "//evil.com/x", ".//evil.com", "..//evil.com", "/.//evil.com", "/\\evil.com", "https://u:p@evil.com", "https:evil.com"]) {
  assert.equal(notebook.safeNotebookLinkHref(badHref), null, `safeNotebookLinkHref should reject ${badHref}`);
}

// 1b. NotebookBody SSR safety + NotebookList 101-char tag/404/sanitized LoadError + CSS/lightbox static guards
const { default: NotebookBody } = loadTs(
  "../apps/web/components/notebook-body.tsx",
  {
    "../lib/notebook": notebook,
    "./locale-provider": { __esModule: true, default: ({ href, children }) => React.createElement("a", { href }, children) },
  },
  {},
  true,
);
const renderedBody = renderToStaticMarkup(
  React.createElement(NotebookBody, {
    content: [
      '包含**“中文标点加粗”**与 <b>原始HTML</b><script>alert(1)</script>',
      "![禁止正文外站图](https://evil.com/tracker.png)",
      "[恶链](javascript:alert(1)) [相对](./posts) [站内](/posts) [外链](https://example.com/docs)",
    ].join("\n\n"),
  }),
);
assert.ok(renderedBody.includes('lang="zh-CN"'), "NotebookBody must carry lang=zh-CN");
assert.ok(renderedBody.includes("<strong>“中文标点加粗”</strong>"), "NotebookBody must handle CJK punctuation bold");
assert.ok(!renderedBody.includes("<script>") && !renderedBody.includes("<b>") && renderedBody.includes("&lt;b&gt;原始HTML&lt;/b&gt;"), "raw HTML must render as escaped text");
assert.ok(!renderedBody.includes("<img"), "NotebookBody must not render inline Markdown images");
assert.ok(!renderedBody.includes("javascript:") && renderedBody.includes("恶链"), "unsafe link must degrade to plain text");
assert.ok(renderedBody.includes('<a href="/posts">相对</a>'), "NotebookBody must preserve relative ./posts link");
assert.ok(renderedBody.includes('<a href="/posts">站内</a>') && renderedBody.includes('href="https://example.com/docs"') && renderedBody.includes('rel="noopener noreferrer"'));
assert.equal(renderToStaticMarkup(React.createElement(NotebookBody, { content: "   " })), "");

const longTag = "长".repeat(101);
const NOT_FOUND_ERR = new Error("NEXT_NOT_FOUND");
let mockIndexResult = {
  version: 1,
  generatedAt: "2026-11-30T10:00:00+08:00",
  entries: [
    { id: "long-tag-entry", publishedAt: "2026-11-30T09:00:00+08:00", tags: [longTag], content: "命中长标签", images: [] },
  ],
};
let mockIndexError = null;
const loggedErrors = [];
const zhMsgMod = loadTs("../apps/web/lib/i18n/msg.ts");
const zhMessages = loadTs("../apps/web/lib/i18n/messages/zh.ts", { "../msg": zhMsgMod }).default;
const listFiltersMock = {
  ActiveFilter: ({ label, clearHref }) => React.createElement("p", { "data-filter": clearHref }, label),
  Pagination: () => null,
  listHref: (base, filter, page) => {
    const p = new URLSearchParams(filter);
    if (page > 1) p.set("page", String(page));
    const q = p.toString();
    return q ? `${base}?${q}` : base;
  },
};
const notebookListMod = loadTs(
  "../apps/web/components/notebook-list.tsx",
  {
    "lucide-react": { Images: () => null, Maximize2: () => null, Rss: () => null },
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND_ERR;
      },
      unstable_rethrow: (err) => {
        if (err === NOT_FOUND_ERR) throw err;
      },
    },
    "next/headers": { headers: async () => new Headers() },
    "../lib/date": dateMod,
    "../lib/i18n/config": { htmlLang: () => "zh-CN" },
    "../lib/i18n/server": { getLocale: async () => "zh", getT: async () => zhMessages },
    "../lib/notebook": notebook,
    "../lib/notebook-data": {
      NOTEBOOK_PROXY_FAILURE_HEADER: "x-yozora-notebook-proxy-token",
      verifyNotebookProxyFailureToken: () => null,
      loadNotebookIndex: async () => {
        if (mockIndexError) throw mockIndexError;
        return mockIndexResult;
      },
    },
    "./image-lightbox": { __esModule: true, default: ({ children }) => React.createElement("div", null, children) },
    "./list-filters": listFiltersMock,
    "./load-error": { __esModule: true, default: ({ what, href }) => React.createElement("p", { role: "alert", "data-retry": href }, `${what}读取失败`) },
    "./locale-provider": { __esModule: true, default: ({ href, children, ...rest }) => React.createElement("a", { href, ...rest }, children), useLocale: () => "zh" },
    "./notebook-aside": { __esModule: true, default: () => null },
    "./notebook-avatar": { __esModule: true, default: () => null },
    "./notebook-body": { __esModule: true, default: NotebookBody },
    "./notebook-copy-link": { __esModule: true, default: () => null },
    "./notebook-media": {
      __esModule: true,
      default: () => null,
      NotebookEntryMediaScope: ({ children }) => React.createElement(React.Fragment, null, children),
      NotebookGalleryButton: () => null,
    },
    "./notebook-workspace": { __esModule: true, default: (props) => React.createElement("div", { "data-workspace": "true", ...props }) },
    "./details-sidebar.css": {},
    "./notebook.css": {},
  },
  {
    console: { ...console, error: (...args) => loggedErrors.push(args.map(String).join(" ")) },
  },
  true,
);

// 101-char tag matches exact entry without truncation
const longTagTree = await notebookListMod.default({ searchParams: Promise.resolve({ tag: longTag }) });
assert.equal(longTagTree.props.initialFilter?.tag, longTag, "101-char valid tag must be preserved in initialFilter without truncation");
const longTagMatches = notebook.paginateNotebookEntries(longTagTree.props.allEntries, { tag: longTagTree.props.initialFilter.tag }).data;
assert.equal(longTagMatches.length, 1);
assert.equal(longTagMatches[0].id, "long-tag-entry");

// Invalid, empty, or duplicated query params call notFound() synchronously before streaming
for (const badParams of [
  { id: "INVALID!" },
  { id: "missing-entry" },
  { id: ["long-tag-entry", "other-entry"] },
  { page: "0" },
  { page: "2" },
  { page: ["1", "2"] },
  { id: "long-tag-entry", page: "2" },
  { tag: "" },
  { tag: "   " },
  { tag: ["a", "b"] },
  { view: "" },
  { view: "video" },
  { view: ["media", "comic"] },
  { day: "" },
  { day: "2026-02-30" },
  { day: "2026-11-30T10:00:00" },
  { day: ["2026-11-30", "2026-12-01"] },
]) {
  await assert.rejects(() => notebookListMod.default({ searchParams: Promise.resolve(badParams) }), (err) => err === NOT_FOUND_ERR, `must notFound on ${JSON.stringify(badParams)}`);
}

// Sanitized LoadError & log must NEVER leak raw private manifest fields
mockIndexError = new notebook.NotebookError("invalid_schema", "Notebook images[0].path 非法: secret/private-field-value.png");
const errTree = await notebookListMod.default({ searchParams: Promise.resolve({}) });
const errHtml = renderToStaticMarkup(errTree);
assert.ok(errHtml.includes('role="alert"') && !errHtml.includes("secret/private-field-value"));
assert.equal(loggedErrors.length, 1);
assert.ok(loggedErrors[0].includes("code=invalid_schema") && !loggedErrors[0].includes("secret/private-field-value"), `log leaked raw field: ${loggedErrors[0]}`);
mockIndexError = null;

// Route file exports instant = false and has no outer Suspense streaming a 200 shell before notFound()
const notebookPageSrc = readFileSync(new URL("../apps/web/app/[locale]/notebook/page.tsx", import.meta.url), "utf8");
assert.ok(notebookPageSrc.includes("export const instant = false") && !notebookPageSrc.includes("<Suspense"), "notebook/page.tsx must avoid outer Suspense 200 shell so invalid params return real HTTP 404");

const notebookMediaSrc = readFileSync(new URL("../apps/web/components/notebook-media.tsx", import.meta.url), "utf8");
assert.ok(notebookMediaSrc.includes("img.complete") && notebookMediaSrc.includes("img.naturalHeight / img.naturalWidth"), "notebook-media.tsx must detect natural strip ratio when width/height omitted");

for (const cssRel of ["../apps/web/components/notebook.css", "../apps/web/components/notebook-aside.css"]) {
  const css = readFileSync(new URL(cssRel, import.meta.url), "utf8");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css) && !/\brgba?\(|\bhsla?\(/.test(css), `${cssRel} must not hardcode colors`);
  assert.ok(!css.includes("prefers-color-scheme"), `${cssRel} must not nest prefers-color-scheme`);
}
const lightboxCss = readFileSync(new URL("../apps/web/components/image-lightbox.css", import.meta.url), "utf8");
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(lightboxCss) && !/\brgba?\(|\bhsla?\(/.test(lightboxCss), "image-lightbox.css must not hardcode colors");
assert.ok(lightboxCss.includes(".lightbox[data-tall]") && lightboxCss.includes("overflow-y: auto"), "image-lightbox.css must support tall vertical scroll");

// T04 nav / search / back-link integration & no /shin special-casing guard
const navMenuSrc = readFileSync(new URL("../apps/web/components/navigation-menu.tsx", import.meta.url), "utf8");
assert.ok(navMenuSrc.includes('{ label: t.notebook, href: "/notebook", children: [] }'), "MobileMenu must include /notebook section");
assert.ok(navMenuSrc.includes('linkItem(t.notebook, "/notebook", isCurrent(pathname, "/notebook"), null)'), "Desktop nav must include /notebook top-level item");
const headerSearchSrc = readFileSync(new URL("../apps/web/components/header-search.tsx", import.meta.url), "utf8");
assert.ok(headerSearchSrc.includes('{ label: t.notebook, href: "/notebook" }'), "⌘K search must include /notebook link");
const pageDetailSrc = readFileSync(new URL("../apps/web/components/page-detail.tsx", import.meta.url), "utf8");
assert.ok(!/slug\s*===?\s*['"]shin['"]/i.test(pageDetailSrc), "page-detail.tsx must never hardcode slug === 'shin'");

const feedImgHtml = notebook.notebookImagesFeedHtml(
  [{ path: "comic/p1.webp", hash: "a1b2c3d4", width: 800, height: 800, alt: 'a "quote" & <tag>' }],
  "https://sin6626.me/",
);
assert.equal(
  feedImgHtml,
  '<p><img src="https://sin6626.me/api/notebook/media/comic/p1.webp?v=a1b2c3d4" alt="a &quot;quote&quot; &amp; &lt;tag&gt;" width="800" height="800" /></p>',
);

// 2. Media proxy route: local + real remote allowlist + abort without cancel + open fail 502 + chunked >15MiB 413 + hash mismatch + LRU ledger
const envKeys = ["KUONSHIN_LOCAL_DIR", "KUONSHIN_GITHUB_REPO", "KUONSHIN_GITHUB_REF", "KUONSHIN_GITHUB_TOKEN", "NOTEBOOK_WEBHOOK_SECRET", "NOTEBOOK_MEDIA_CACHE_DIR", "NOTEBOOK_MEDIA_CACHE_MAX_BYTES"];
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
const savedFetch = globalThis.fetch;

const tmpRoot = mkdtempSync(path.join(tmpdir(), "verify-notebook-"));
const localRepo = path.join(tmpRoot, "repo");
const nbDir = path.join(localRepo, "notebook");
const assetsDir = path.join(nbDir, "assets");
const comicDir = path.join(assetsDir, "comic");
const cacheDir = path.join(tmpRoot, "cache");
const localSnapDir = path.join(tmpRoot, "cache-local");
const epermDir = path.join(tmpRoot, "cache-eperm");
const openDir = path.join(tmpRoot, "cache-open");
const staleDir = path.join(tmpRoot, "cache-stale");
const errDir = path.join(tmpRoot, "cache-fs-err");
const blockedCachePath = path.join(tmpRoot, "not-a-dir");
const secretFile = path.join(localRepo, "setting.md");
const validImg = path.join(comicDir, "p1.webp");
const draftImg = path.join(comicDir, "draft.webp");
const escapeLink = path.join(comicDir, "escape.webp");
const indexFile = path.join(nbDir, "index.json");
const activeReaders = new Set();

const localImgBytes = Buffer.alloc(160 * 1024, 0x42);
const localImgHash = sha8(localImgBytes);

try {
  mkdirSync(localRepo);
  mkdirSync(nbDir);
  mkdirSync(assetsDir);
  mkdirSync(comicDir);
  mkdirSync(cacheDir);
  mkdirSync(localSnapDir);
  writeFileSync(blockedCachePath, "regular file blocks mkdir/open");
  writeFileSync(secretFile, "private setting");
  writeFileSync(validImg, localImgBytes);
  writeFileSync(draftImg, Buffer.from("DRAFT_PRIVATE_IMAGE"));
  symlinkSync(secretFile, escapeLink);
  writeFileSync(
    indexFile,
    JSON.stringify({
      version: 1,
      generatedAt: "2026-11-30T10:00:00+08:00",
      entries: [
        {
          id: "entry-1",
          publishedAt: "2026-11-30T09:00:00+08:00",
          tags: ["四格"],
          content: "hello",
          images: [
            { path: "comic/p1.webp", hash: localImgHash, width: 800, height: 800 },
            { path: "comic/escape.webp", hash: "2222bbbb", width: 800, height: 800 },
          ],
        },
      ],
    }),
  );

  const dataMod = loadTs("../apps/web/lib/notebook-data.ts", {
    "next/server": { connection: async () => {} },
    "./notebook": notebook,
  });
  let lookupCalls = 0;
  const mediaRoute = loadTs("../apps/web/app/api/notebook/media/[...path]/route.ts", {
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/notebook": notebook,
    "@/lib/notebook-data": {
      getNotebookSource: dataMod.getNotebookSource,
      lookupPublishedMedia: async (relPath) => {
        lookupCalls++;
        return dataMod.lookupPublishedMedia(relPath);
      },
    },
  });

  const mediaCtx = (segments) => ({ params: Promise.resolve({ path: segments }) });
  process.env.KUONSHIN_LOCAL_DIR = localRepo;
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = localSnapDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(64 * 1024 * 1024);

  // Invalid path & SVG blocked with 400 no-store before lookup
  for (const bad of [["..", "setting.md"], ["comic", "bad.svg"], ["a", "b", "c", "d.webp"]]) {
    const res = await mediaRoute.GET(new Request("http://localhost/api/notebook/media/x"), mediaCtx(bad));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal(lookupCalls, 0, "invalid paths must fail before lookup");

  // Unlisted draft image rejected O(1) with 404 no-store
  const draftRes = await mediaRoute.GET(new Request("http://localhost/api/notebook/media/comic/draft.webp"), mediaCtx(["comic", "draft.webp"]));
  assert.equal(draftRes.status, 404);
  assert.equal(draftRes.headers.get("cache-control"), "no-store");

  // Symlink escaping assets/ rejected even if listed in index.json
  const escapeRes = await mediaRoute.GET(new Request("http://localhost/api/notebook/media/comic/escape.webp?v=2222bbbb"), mediaCtx(["comic", "escape.webp"]));
  assert.equal(escapeRes.status, 404);
  assert.equal(escapeRes.headers.get("cache-control"), "no-store");

  // Exact ?v=hash -> 200 immutable + Accept-Ranges: none, streamed in <=64KiB chunks & temp snapshot removed on EOF
  const okImm = await mediaRoute.GET(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`), mediaCtx(["comic", "p1.webp"]));
  assert.equal(okImm.status, 200);
  assert.equal(okImm.headers.get("content-type"), "image/webp");
  assert.equal(okImm.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(okImm.headers.get("accept-ranges"), "none");
  assert.equal(okImm.headers.get("x-content-type-options"), "nosniff");
  assert.equal(readdirSync(localSnapDir).filter((n) => n.startsWith(".tmp-local-")).length, 1, "active local GET must hold a single temp snapshot");
  const okReader = okImm.body.getReader();
  activeReaders.add(okReader);
  const streamedChunks = [];
  while (true) {
    const { done, value } = await okReader.read();
    if (done) break;
    assert.ok(value.byteLength <= 64 * 1024, `expected <=64KiB chunk, got ${value.byteLength}`);
    streamedChunks.push(Buffer.from(value));
  }
  activeReaders.delete(okReader);
  assert.equal(streamedChunks.length, 3, "160KiB image must stream across 3 chunks without buffering full body");
  assert.equal(Buffer.concat(streamedChunks).byteLength, localImgBytes.byteLength);
  assert.deepEqual(readdirSync(localSnapDir), [], "local GET temp snapshot must be unlinked immediately on EOF");

  // Missing or mismatched ?v= -> 200 short cache (not immutable)
  const okShort = await mediaRoute.GET(new Request("http://localhost/api/notebook/media/comic/p1.webp?v=wronghash"), mediaCtx(["comic", "p1.webp"]));
  assert.equal(okShort.status, 200);
  assert.ok(!okShort.headers.get("cache-control").includes("immutable"));
  await okShort.arrayBuffer();
  assert.deepEqual(readdirSync(localSnapDir), []);

  // HEAD returns headers without body and writes zero snapshot files
  const headRes = await mediaRoute.HEAD(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`, { method: "HEAD" }), mediaCtx(["comic", "p1.webp"]));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("content-length"), String(localImgBytes.byteLength));
  assert.equal(headRes.headers.get("accept-ranges"), "none");
  assert.equal(headRes.body, null);
  assert.deepEqual(readdirSync(localSnapDir), [], "local HEAD must perform zero disk writes");

  // Client abort terminates reader.read() immediately WITHOUT calling reader.cancel() and cleans up temp snapshot
  const abortCtrl = new AbortController();
  const abortRes = await mediaRoute.GET(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`, { signal: abortCtrl.signal }), mediaCtx(["comic", "p1.webp"]));
  assert.equal(abortRes.status, 200);
  const abortReader = abortRes.body.getReader();
  activeReaders.add(abortReader);
  const firstChunk = await abortReader.read();
  assert.equal(firstChunk.done, false);
  abortCtrl.abort(new Error("client-abort"));
  await assert.rejects(
    Promise.race([
      abortReader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("reader hung after abort")), 500)),
    ]),
    /client-abort/,
  );
  activeReaders.delete(abortReader);
  for (let i = 0; i < 20 && readdirSync(localSnapDir).length > 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepEqual(readdirSync(localSnapDir), [], "local GET temp snapshot must be cleaned up after client abort");

  // Local GET shares the 64MiB CacheLedger budget, stays immune to in-place overwrite after 200, and releases budget on EOF
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(240 * 1024);
  const snapRes = await mediaRoute.GET(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`), mediaCtx(["comic", "p1.webp"]));
  assert.equal(snapRes.status, 200);
  assert.equal(snapRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const snapReader = snapRes.body.getReader();
  activeReaders.add(snapReader);
  const snapFirst = await snapReader.read();
  assert.equal(snapFirst.done, false);
  assert.equal(snapFirst.value.byteLength, 64 * 1024);
  const localOverBudget = await mediaRoute.GET(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`), mediaCtx(["comic", "p1.webp"]));
  assert.equal(localOverBudget.status, 503);
  assert.equal(localOverBudget.headers.get("cache-control"), "no-store");
  assert.equal(readdirSync(localSnapDir).length, 1, "failed over-budget local GET must remove its own temp file without deleting active snapshot");
  writeFileSync(validImg, Buffer.alloc(160 * 1024, 0x99));
  const snapParts = [Buffer.from(snapFirst.value)];
  while (true) {
    const { done, value } = await snapReader.read();
    if (done) break;
    snapParts.push(Buffer.from(value));
  }
  activeReaders.delete(snapReader);
  const snapBytes = Buffer.concat(snapParts);
  assert.equal(snapBytes.byteLength, localImgBytes.byteLength);
  assert.equal(sha8(snapBytes), localImgHash, "local GET must stream the verified snapshot immune to in-place overwrite");
  assert.deepEqual(readdirSync(localSnapDir), [], "local snapshot must be deleted immediately after streaming finishes");
  writeFileSync(validImg, localImgBytes);
  const localAfterRelease = await mediaRoute.GET(new Request(`http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`), mediaCtx(["comic", "p1.webp"]));
  assert.equal(localAfterRelease.status, 200);
  assert.equal((await localAfterRelease.arrayBuffer()).byteLength, localImgBytes.byteLength);
  assert.deepEqual(readdirSync(localSnapDir), []);

  // Remote mode: REAL dataMod.lookupPublishedMedia (GitHub index.json) + hash match/mismatch + open fail 502 + chunked >15MiB 413 + LRU ledger
  process.env.KUONSHIN_LOCAL_DIR = "";
  process.env.KUONSHIN_GITHUB_REPO = "sin6626/KuonShin";
  process.env.KUONSHIN_GITHUB_REF = "main";
  process.env.KUONSHIN_GITHUB_TOKEN = "ghp_test_token";
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = cacheDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = "200";

  const bytesA = Buffer.alloc(90, 0x41);
  const bytesB = Buffer.alloc(90, 0x42);
  const bytesC = Buffer.alloc(90, 0x43);
  const hashA = sha8(bytesA);
  const hashB = sha8(bytesB);
  const hashC = sha8(bytesC);
  const hashChanged = "12345678";
  const hashBig = "87654321";
  const hashErr = "eeeeeeee";

  const remoteIndexJson = JSON.stringify({
    version: 1,
    generatedAt: "2026-11-30T10:00:00+08:00",
    entries: [{
      id: "remote-1",
      publishedAt: "2026-11-30T09:00:00+08:00",
      tags: ["远端"],
      content: "remote test",
      images: [
        { path: "c/a.webp", hash: hashA },
        { path: "c/b.webp", hash: hashB },
        { path: "c/c.webp", hash: hashC },
        { path: "c/changed.webp", hash: hashChanged },
        { path: "c/big.webp", hash: hashBig },
        { path: "c/err.webp", hash: hashErr },
      ],
    }],
  });

  const remoteDataMod = loadTs("../apps/web/lib/notebook-data.ts", {
    "next/server": { connection: async () => {} },
    "./notebook": notebook,
  });
  const remoteMediaRoute = loadTs("../apps/web/app/api/notebook/media/[...path]/route.ts", {
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/notebook": notebook,
    "@/lib/notebook-data": remoteDataMod,
  });

  let assetFetchCalls = 0;
  let chunkedStreamAborted = false;
  let chunkedChunksSent = 0;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    assert.equal(init.headers.Accept, "application/vnd.github.raw+json");
    if (href.includes("/contents/notebook/index.json")) {
      return new Response(remoteIndexJson, { status: 200 });
    }
    assetFetchCalls++;
    if (href.includes("c/a.webp")) return new Response(bytesA, { status: 200 });
    if (href.includes("c/b.webp")) return new Response(bytesB, { status: 200 });
    if (href.includes("c/c.webp")) return new Response(bytesC, { status: 200 });
    if (href.includes("c/changed.webp")) return new Response(Buffer.from("UPDATED_DIFFERENT_BYTES"), { status: 200 });
    if (href.includes("c/err.webp")) return new Response("boom", { status: 500 });
    if (href.includes("c/big.webp")) {
      // Chunked stream WITHOUT Content-Length exceeding 15 MiB (20 x 1 MiB)
      chunkedChunksSent = 0;
      const chunk = new Uint8Array(1024 * 1024);
      const stream = new ReadableStream({
        pull(controller) {
          if (chunkedChunksSent >= 20) {
            controller.close();
            return;
          }
          chunkedChunksSent++;
          controller.enqueue(chunk);
        },
        cancel() {
          chunkedStreamAborted = true;
        },
      });
      return new Response(stream, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  // Real remote allowlist: unlisted draft path -> 404 with 0 asset fetches
  const unlistedRemote = await remoteMediaRoute.GET(new Request("http://localhost/api/notebook/media/c/draft.webp"), mediaCtx(["c", "draft.webp"]));
  assert.equal(unlistedRemote.status, 404);
  assert.equal(unlistedRemote.headers.get("cache-control"), "no-store");
  assert.equal(assetFetchCalls, 0, "unlisted remote path must not hit GitHub asset endpoint");

  // Disk open failure (cache dir blocked by regular file) -> 502 no-store without hanging
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = blockedCachePath;
  const openFailRes = await Promise.race([
    remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"])),
    new Promise((_, reject) => setTimeout(() => reject(new Error("open failure hung")), 1000)),
  ]);
  assert.equal(openFailRes.status, 502);
  assert.equal(openFailRes.headers.get("cache-control"), "no-store");
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = cacheDir;

  // Hash mismatch on updated upstream bytes -> 503 no-store, NEVER cached under old hash or immutable (GET & HEAD)
  const mismatchGet = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/changed.webp?v=${hashChanged}`), mediaCtx(["c", "changed.webp"]));
  assert.equal(mismatchGet.status, 503);
  assert.equal(mismatchGet.headers.get("cache-control"), "no-store");
  const mismatchHead = await remoteMediaRoute.HEAD(new Request(`http://localhost/api/notebook/media/c/changed.webp?v=${hashChanged}`, { method: "HEAD" }), mediaCtx(["c", "changed.webp"]));
  assert.equal(mismatchHead.status, 503);
  assert.equal(mismatchHead.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(cacheDir), [], "hash mismatch must not leave cached or tmp files");

  // Chunked stream > 15 MiB without Content-Length -> aborted mid-stream, 413 no-store, no tmp left
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(64 * 1024 * 1024);
  const rBig = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/big.webp?v=${hashBig}`), mediaCtx(["c", "big.webp"]));
  assert.equal(rBig.status, 413);
  assert.equal(rBig.headers.get("cache-control"), "no-store");
  assert.equal(chunkedStreamAborted, true, "oversized chunked stream must be cancelled mid-stream");
  assert.ok(chunkedChunksSent < 20, `expected mid-stream abort before 20 chunks, got ${chunkedChunksSent}`);
  assert.deepEqual(readdirSync(cacheDir), [], "oversized download must remove tmp file");

  // Restore 200B cache cap for LRU ledger + concurrent dedupe test
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = "200";
  assetFetchCalls = 0;

  const [ra1, ra2] = await Promise.all([
    remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"])),
    remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"])),
  ]);
  assert.equal(ra1.status, 200);
  assert.equal(ra2.status, 200);
  assert.equal(ra1.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal((await ra1.arrayBuffer()).byteLength, 90);
  assert.equal((await ra2.arrayBuffer()).byteLength, 90);
  assert.equal(assetFetchCalls, 1, "concurrent requests must share 1 upstream download");

  // Cache hit -> 0 extra GitHub fetches; unlink AFTER 200 still streams full body via pre-opened FileHandle
  const ra3 = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"]));
  assert.equal(ra3.status, 200);
  unlinkSync(path.join(cacheDir, `${hashA}.webp`));
  assert.equal((await ra3.arrayBuffer()).byteLength, 90, "pre-opened FileHandle must survive concurrent LRU unlink after 200");
  assert.equal(assetFetchCalls, 1);

  // Re-populate a.webp so LRU eviction test has a -> b -> c
  const ra4 = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"]));
  assert.equal(ra4.status, 200);
  await ra4.arrayBuffer();
  assert.equal(assetFetchCalls, 2);

  // Set older mtime on a.webp, fetch b.webp (180B <= 200B), then c.webp (270B > 200B -> evicts oldest a.webp!)
  utimesSync(path.join(cacheDir, `${hashA}.webp`), new Date(1_000_000), new Date(1_000_000));
  const rb = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/b.webp?v=${hashB}`), mediaCtx(["c", "b.webp"]));
  assert.equal(rb.status, 200);
  await rb.arrayBuffer();
  utimesSync(path.join(cacheDir, `${hashB}.webp`), new Date(2_000_000), new Date(2_000_000));

  const rc = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/c.webp?v=${hashC}`), mediaCtx(["c", "c.webp"]));
  assert.equal(rc.status, 200);
  await rc.arrayBuffer();

  const cachedFiles = readdirSync(cacheDir).sort();
  assert.deepEqual(cachedFiles, [`${hashB}.webp`, `${hashC}.webp`].sort(), `LRU should evict oldest ${hashA}.webp: ${cachedFiles}`);
  const totalCachedBytes = cachedFiles.reduce((sum, name) => sum + statSync(path.join(cacheDir, name)).size, 0);
  assert.ok(totalCachedBytes <= 200);

  // Budget exhausted (cache cap smaller than download) -> 503 no-store and no .tmp files left
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = "50";
  const rBudget = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/a.webp?v=${hashA}`), mediaCtx(["c", "a.webp"]));
  assert.equal(rBudget.status, 503);
  assert.equal(rBudget.headers.get("cache-control"), "no-store");
  assert.ok(!readdirSync(cacheDir).some((n) => n.startsWith(".tmp-")), "budget exhaustion must remove tmp file");
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = "200";

  // 502 error handling with no-store
  const rErr = await remoteMediaRoute.GET(new Request(`http://localhost/api/notebook/media/c/err.webp?v=${hashErr}`), mediaCtx(["c", "err.webp"]));
  assert.equal(rErr.status, 502);
  assert.equal(rErr.headers.get("cache-control"), "no-store");

  // 2b. Round 2/3 physical budget ledger, EACCES/EIO inspection errors & local TOCTOU hash regression assertions
  const realFsPromises = require("node:fs/promises");
  const blockedUnlinkPaths = new Set();
  const blockedReaddirDirs = new Set();
  const blockedStatPaths = new Set();
  const mockFsPromises = {
    ...realFsPromises,
    readdir: async (target) => {
      if (blockedReaddirDirs.has(String(target))) {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      }
      return realFsPromises.readdir(target);
    },
    stat: async (target) => {
      if (blockedStatPaths.has(String(target))) {
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      }
      return realFsPromises.stat(target);
    },
    unlink: async (target) => {
      if (blockedUnlinkPaths.has(String(target))) {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      }
      return realFsPromises.unlink(target);
    },
  };
  const KB = 1024;
  const ledgerSize = 192 * KB;
  const ledgerCap = String(240 * KB);
  const ledgerBytesA = Buffer.alloc(ledgerSize, 0x61);
  const ledgerBytesB = Buffer.alloc(ledgerSize, 0x62);
  const ledgerHashA = sha8(ledgerBytesA);
  const ledgerHashB = sha8(ledgerBytesB);
  const ledgerIndexJson = JSON.stringify({
    version: 1,
    generatedAt: "2026-11-30T10:00:00+08:00",
    entries: [{
      id: "ledger-1",
      publishedAt: "2026-11-30T09:00:00+08:00",
      tags: [],
      content: "ledger",
      images: [
        { path: "l/a.webp", hash: ledgerHashA },
        { path: "l/b.webp", hash: ledgerHashB },
      ],
    }],
  });
  const ledgerDataMod = loadTs("../apps/web/lib/notebook-data.ts", {
    "next/server": { connection: async () => {} },
    "./notebook": notebook,
  });
  const ledgerMediaRoute = loadTs("../apps/web/app/api/notebook/media/[...path]/route.ts", {
    "node:fs/promises": mockFsPromises,
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/notebook": notebook,
    "@/lib/notebook-data": ledgerDataMod,
  });
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/contents/notebook/index.json")) return new Response(ledgerIndexJson, { status: 200 });
    if (href.includes("l/a.webp")) return new Response(ledgerBytesA, { status: 200 });
    if (href.includes("l/b.webp")) return new Response(ledgerBytesB, { status: 200 });
    return new Response("Not Found", { status: 404 });
  };

  // (i) 240 KiB budget + unlink EPERM must NOT subtract space -> new 192 KiB returns 503 no-store
  mkdirSync(epermDir);
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = epermDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = ledgerCap;
  const epA = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/a.webp?v=${ledgerHashA}`), mediaCtx(["l", "a.webp"]));
  assert.equal(epA.status, 200);
  assert.equal((await epA.arrayBuffer()).byteLength, ledgerSize);
  blockedUnlinkPaths.add(path.join(epermDir, `${ledgerHashA}.webp`));
  const epB = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(epB.status, 503);
  assert.equal(epB.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(epermDir), [`${ledgerHashA}.webp`]);
  blockedUnlinkPaths.clear();

  // (ii) 240 KiB budget + active read handle (192 KiB = 3 chunks so fd stays open after 1st read + prefetch) occupies space even after external unlink until cancelled
  mkdirSync(openDir);
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = openDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = ledgerCap;
  const opA = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/a.webp?v=${ledgerHashA}`), mediaCtx(["l", "a.webp"]));
  assert.equal(opA.status, 200);
  const opReader = opA.body.getReader();
  activeReaders.add(opReader);
  const opFirst = await opReader.read();
  assert.equal(opFirst.done, false);
  assert.equal(opFirst.value.byteLength, 64 * KB);
  const opBWhileOpen = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(opBWhileOpen.status, 503);
  assert.equal(opBWhileOpen.headers.get("cache-control"), "no-store");
  // External unlink removes dir entry, but orphan open handle still occupies 192 KiB!
  unlinkSync(path.join(openDir, `${ledgerHashA}.webp`));
  const opBWhileOrphan = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(opBWhileOrphan.status, 503);
  assert.equal(opBWhileOrphan.headers.get("cache-control"), "no-store");
  // Cancel reader -> handle closes & ledger releases -> new 192 KiB succeeds with 200
  await opReader.cancel();
  activeReaders.delete(opReader);
  const opBAfterClose = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(opBAfterClose.status, 200);
  assert.equal((await opBAfterClose.arrayBuffer()).byteLength, ledgerSize);

  // (iii) 240 KiB budget + stale .tmp-orphan sweep (deletable -> 200; undeletable EPERM -> counted -> 503)
  mkdirSync(staleDir);
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = staleDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = ledgerCap;
  const orphanTmp1 = path.join(staleDir, ".tmp-orphan-deletable");
  writeFileSync(orphanTmp1, Buffer.alloc(ledgerSize, 0x78));
  const stA = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/a.webp?v=${ledgerHashA}`), mediaCtx(["l", "a.webp"]));
  assert.equal(stA.status, 200);
  assert.equal((await stA.arrayBuffer()).byteLength, ledgerSize);
  assert.ok(!readdirSync(staleDir).includes(".tmp-orphan-deletable"), "deletable stale .tmp must be swept");
  unlinkSync(path.join(staleDir, `${ledgerHashA}.webp`));

  const orphanTmp2 = path.join(staleDir, ".tmp-orphan-stuck");
  writeFileSync(orphanTmp2, Buffer.alloc(ledgerSize, 0x79));
  blockedUnlinkPaths.add(orphanTmp2);
  const stB = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(stB.status, 503);
  assert.equal(stB.headers.get("cache-control"), "no-store");
  blockedUnlinkPaths.clear();

  // (iv) Non-ENOENT readdir (EACCES) and stat (EIO) must NOT be swallowed -> 503 no-store without committing
  mkdirSync(errDir);
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = errDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = ledgerCap;
  blockedReaddirDirs.add(errDir);
  const rEacces = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/a.webp?v=${ledgerHashA}`), mediaCtx(["l", "a.webp"]));
  assert.equal(rEacces.status, 503);
  assert.equal(rEacces.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(errDir), []);
  blockedReaddirDirs.clear();

  const existingErrFile = path.join(errDir, "existing.webp");
  writeFileSync(existingErrFile, Buffer.alloc(16, 0x55));
  blockedStatPaths.add(existingErrFile);
  const rEio = await ledgerMediaRoute.GET(new Request(`http://localhost/api/notebook/media/l/b.webp?v=${ledgerHashB}`), mediaCtx(["l", "b.webp"]));
  assert.equal(rEio.status, 503);
  assert.equal(rEio.headers.get("cache-control"), "no-store");
  assert.deepEqual(readdirSync(errDir), ["existing.webp"]);
  blockedStatPaths.clear();

  // (v) Local GET/HEAD must verify FileHandle hash and return 503 no-store if file mutated without re-indexing
  process.env.KUONSHIN_LOCAL_DIR = localRepo;
  process.env.NOTEBOOK_MEDIA_CACHE_DIR = localSnapDir;
  process.env.NOTEBOOK_MEDIA_CACHE_MAX_BYTES = String(64 * 1024 * 1024);
  writeFileSync(validImg, Buffer.from("MUTATED_LOCAL_BYTES_WITHOUT_INDEX_UPDATE"));
  for (const url of [
    `http://localhost/api/notebook/media/comic/p1.webp?v=${localImgHash}`,
    "http://localhost/api/notebook/media/comic/p1.webp",
  ]) {
    const gMut = await mediaRoute.GET(new Request(url), mediaCtx(["comic", "p1.webp"]));
    assert.equal(gMut.status, 503);
    assert.equal(gMut.headers.get("cache-control"), "no-store");
    const hMut = await mediaRoute.HEAD(new Request(url, { method: "HEAD" }), mediaCtx(["comic", "p1.webp"]));
    assert.equal(hMut.status, 503);
    assert.equal(hMut.headers.get("cache-control"), "no-store");
  }
  assert.deepEqual(readdirSync(localSnapDir), [], "local hash mismatch must not leave temp snapshot files");

  // 3. Webhook POST /api/webhooks/notebook
  const revalidateCalls = [];
  let invalidateCalls = 0;
  let failRevalidate = false;
  const webhookRoute = loadTs("../apps/web/app/api/webhooks/notebook/route.ts", {
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/notebook-data": { invalidateNotebookCache: () => { invalidateCalls++; } },
    "next/cache": {
      revalidateTag: (...args) => {
        if (failRevalidate) throw new Error("cache down");
        revalidateCalls.push(args);
      },
    },
  });

  const secret = "notebook-test-secret-value";
  const sign = (body) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const req = (body, headers = {}) => new Request("http://localhost/api/webhooks/notebook", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

  delete process.env.NOTEBOOK_WEBHOOK_SECRET;
  assert.equal((await webhookRoute.POST(req("{}"))).status, 503);

  process.env.NOTEBOOK_WEBHOOK_SECRET = secret;
  for (const badSig of [undefined, "", "abcd", "sha256=abcd", `sha256=${"g".repeat(64)}`, `sha256=${"0".repeat(64)}`]) {
    const res = await webhookRoute.POST(req('{"ref":"refs/heads/main"}', badSig !== undefined ? { "x-hub-signature-256": badSig } : {}));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }

  const pingBody = '{"zen":"keep it simple"}';
  const pingRes = await webhookRoute.POST(req(pingBody, { "x-github-event": "ping", "x-hub-signature-256": sign(pingBody) }));
  assert.equal(pingRes.status, 200);
  assert.deepEqual(await pingRes.json(), { event: "ping", revalidated: false });
  assert.equal(revalidateCalls.length, 0);
  assert.equal(invalidateCalls, 0);

  const otherBody = '{"ref":"refs/heads/dev"}';
  const otherRes = await webhookRoute.POST(req(otherBody, { "x-github-event": "push", "x-hub-signature-256": sign(otherBody) }));
  assert.equal(otherRes.status, 200);
  assert.deepEqual(await otherRes.json(), { event: "push", revalidated: false });
  assert.equal(revalidateCalls.length, 0);
  assert.equal(invalidateCalls, 0);

  const mainBody = '{"ref":"refs/heads/main","commits":[{"modified":["README.md"]}]}';
  const mainRes = await webhookRoute.POST(req(mainBody, { "x-github-event": "push", "x-hub-signature-256": sign(mainBody) }));
  assert.equal(mainRes.status, 200);
  assert.deepEqual(await mainRes.json(), { event: "push", revalidated: true });
  assert.deepEqual(plain(revalidateCalls.at(-1)), ["notebook", { expire: 0 }]);
  assert.equal(invalidateCalls, 1);

  const manualBody = '{"action":"revalidate"}';
  const manualRes = await webhookRoute.POST(req(manualBody, { "x-hub-signature-256": sign(manualBody) }));
  assert.equal(manualRes.status, 200);
  assert.deepEqual(await manualRes.json(), { event: "manual", revalidated: true });
  assert.equal(invalidateCalls, 2);

  const hugeBody = "x".repeat(1024 * 1024 + 1);
  assert.equal((await webhookRoute.POST(req(hugeBody, { "x-hub-signature-256": sign(hugeBody) }))).status, 413);

  failRevalidate = true;
  assert.equal((await webhookRoute.POST(req(mainBody, { "x-github-event": "push", "x-hub-signature-256": sign(mainBody) }))).status, 500);

  console.log("PASS notebook schema/allowlist/abort/open-fail/chunked-15MiB/hash-mismatch/LRU-ledger and webhook HMAC/ref/revalidateTag");
} finally {
  globalThis.fetch = savedFetch;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const reader of activeReaders) {
    await reader.cancel().catch(() => {});
  }
  activeReaders.clear();
  for (const subDir of [cacheDir, localSnapDir, epermDir, openDir, staleDir, errDir]) {
    try {
      for (const name of readdirSync(subDir)) unlinkSync(path.join(subDir, name));
    } catch {}
  }
  for (const file of [blockedCachePath, escapeLink, draftImg, validImg, indexFile, secretFile]) {
    try { unlinkSync(file); } catch {}
  }
  for (const dir of [cacheDir, localSnapDir, epermDir, openDir, staleDir, errDir, comicDir, assetsDir, nbDir, localRepo, tmpRoot]) {
    try { rmdirSync(dir); } catch {}
  }
}

await import("./verify-notebook-v2.mjs");
