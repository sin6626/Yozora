# Yozora (`SinPersonalSpace`) × `@suzuri/editor@919381b` Integration Plan (Phase 0–3)

- **Worktree / Branch**: `/Users/sin/orca/workspaces/SinPersonalSpace/cero` · `sin6626/yozora-suzuri-main-agent` (branched cleanly off `SinPersonalSpace/main` @ `fa90214`)
- **Authoritative Inputs**: `/Users/sin/.orca/bots/x/scratch/yozora-suzuri-migration-research.md`, `AGENTS.md`, `Suzuri/Agent.md` (`Suzuri@919381b`, fingerprint `fnv1a64:75d7419e75152a18`)
- **Scope Boundary**: Execute **Phase 0 → Phase 3** only, stopping at **Human Gate #1** (isolated cloned-DB rehearsal + `/debug/plate-migration` side-by-side screenshots + 5-second EJSON rollback proof). **Excluded**: Phase 4 production deploy, Phase 5 Haklex teardown, and `@suzuri/editor/comment` reader quote comments (do NOT modify `CommentService.reanchorCommentsByRef` / `hardDeleteRootComment` for `plate`).

---

## 1. Non-Negotiable Safety & Style Invariants

1. **Git & Workspace Isolation**: Never touch `SinPersonalSpace/main`, `origin/feat/suzuri-migration` (`bb65333`, read-only archive), production MongoDB, or `sin6626.me`. Only selectively port the 6 still-valid assets from `bb65333` onto `fa90214`.
2. **Tooling & Resource Hygiene**: `pnpm` only (never `npm`/`npx`); never `rm -rf`; single file `<= 1000` lines; zero swallowed errors; isolated test stack `node scripts/dev.mjs --test` (`2523/2533/27029/9529`); `ego-browser` with `Sin (Chrome)` (`Profile 6`) only, never touch daily Chrome or `pkill ego`, always `await task.finish({ keep: [] })` and stop self-started test servers.
3. **Commits**: Local commits only, **English Conventional Commits** (per `AGENTS.md` 2026-10-29 project exception), **no `Co-Authored-By: Claude`** trailer.
4. **Confirmed Legacy Content Rules (Sin 2026-12-02)**:
   - `tab` → expand each panel to `<h4>` title + full rich block content (100% text preserved).
   - `code-snippet` → expand each file to `<h4>` filename + `codeBlock`.
   - `nested-doc` → explicit `unsupported` blocker (never silent drop).
   - Page《关于我》→ automatic lossless migration (colored text natively supported in `919381b`).
   - Demo article `rich-text-components-20261014` &《FRP + Vite 踩坑记录》→ documented explicitly in rehearsal report for Sin's final decision at Human Gate #1.

---

## 2. Milestone Architecture & Contracts (M0–M3)

### M0 — Phase 0: Clean Tarball Packaging & Dependency Alignment
- **Artifact**: Verify `Suzuri@919381b` via `pnpm verify:package`, pack tarball as commit-suffixed `vendor/suzuri-editor-0.1.0-919381b.tgz` (eliminates pnpm tarball cache staleness, FM-3), remove superseded `vendor/suzuri-editor-0.1.0.tgz` via single explicit `rm --`.
- **Manifests**:
  - Point `apps/{web,core,admin}/package.json` `@suzuri/editor` to `file:../../vendor/suzuri-editor-0.1.0-919381b.tgz`.
  - Align `apps/admin/package.json` `katex` `0.16.28` → `"0.16.22"` (matches Web & `@suzuri/editor`); `mermaid: "11.12.3"` (existing lockfile version) is added in M1/M2 when Mermaid components are wired.
- **Install Contract**: Run `pnpm install --config.side-effects-cache=false` (prevents double-application of `patches/@haklex__rich-editor@0.0.85.patch`), harden `scripts/verify-haklex-patches.mjs` to detect duplicate exports (`$setRichBlocksType`, `restoreBlockIds`, and any duplicate ESM export in `@haklex/rich-editor/dist/*.mjs`), then confirm `node scripts/verify-haklex-patches.mjs`, `pnpm build:sdk`, and tri-app `getSchemaIdentity().fingerprint === 'fnv1a64:75d7419e75152a18'`.

### M1 — Phase 1: Core Public Text/Guest Sanitization (FM-1) + Web Reader Parity
- **Core Sanitization (`apps/core/src/utils/plate-content.util.ts`)**:
  - `sanitizePlateForPublicText(envelope)`: deep-clones `envelope.document`, strips all nodes where `type === 'authorNote'`, and replaces text inside `spoiler: true` leaves with mask `■■■` before calling `toMarkdown()`. Prevents private notes & spoilers from leaking into `doc.text` (search, excerpt, OG, AI summary, Markdown export).
  - `stripPlateAuthorNotesFromContent(content)`: pure helper stripping `authorNote` nodes from serialized Plate JSON without mutating stored DB records.
  - **Complete Guest Read Boundary** (`cache.interceptor.ts:51` confirmed auth-safe — bypasses cache when authenticated): apply `stripPlateAuthorNotesFromContent` across ALL unauthenticated (`!isAuthenticated`) read & broadcast paths: `post.controller.ts:58,239`, `note.controller.ts:172,330,532,623`, `page.controller.ts:45,123`, `ai-translation.controller.ts:86,129`, `aggregate.service.ts:401,414`, and WS `visitor-event-dispatch.service.ts:83-175,340`; `@IsAuthenticated()` Admin & Draft reads retain `authorNote` intact.
  - Media URL guard: `projectPlateContent` rejects `blob:` and `data:` across `hasBlobUrl()` and every `collectMedia(envelope)` entry (`url`, `extra?.videoUrl`).
  - Keep `fingerprintPolicy: 'restamp'` on read/update paths and keep `canonicalizePlateContentForHash` hashing `envelope.document` only. Keep `CommentService.reanchorCommentsByRef` untouched for `plate` (FM-7).
- **Web Reader Parity (`apps/web`)**:
  - **Styling & TOC**: Port neutral `shared/suzuri-theme.css` + `apps/web/components/plate-content.css` (zero `--suzuri-*` palette overrides; `.article-plate` decoupled from `.article-body` so `.article-body table { display: block }` never collapses Suzuri tables; keep Noto Serif SC + bold for `note` and `--article-max-width`). Add `.article-plate` to `headingSelector` in `apps/web/components/article-toc.tsx`.
  - **RSC `<PlateContent />` + Client Enhancer (`ReaderPane.tsx` parity)**:
    - Keep `<SuzuriContent />` strictly synchronous inside RSC with top-level `await highlightCodeBlocks()` pre-computed Shiki HTML (FM-6: never call `renderSuzuriHtml` in RSC, never trigger Suspense fallback to Markdown).
    - `renderImage` + `renderGallery` → site `ImageLightbox` + Carousel prev/next controls + ThumbHash placeholders.
    - `renderLivePhoto` → upgraded `PlateLivePhoto` (`@suzuri/editor/live-photo` `bindLivePhoto` with mute/unmute toggle + `live-photo-download.ts` Motion Photo synthesis, i18n keys in `zh.ts`/`en.ts`/`ja.ts`).
    - `renderMermaid` → new `'use client'` `<PlateMermaid />` (dynamic `import('mermaid')` synced with `useResolvedTheme()`, zero first-load JS when no Mermaid block exists).
    - `renderEmbed` → ported `PlateEmbed` (`provider === 'tweet'` → `<TweetEmbed>`, others → Suzuri strict allowlist sandbox iframe / link card).
    - `PlateInteractions` (`'use client'`): `Spoiler` click toggles `data-revealed="true"` (allowing internal links once revealed); capture-phase in-article `#anchor` handler (TOC & `suzuri--fn-*`/`suzuri--fnref-*`) auto-expands closed ancestor `<details>` and updates hash via `history.replaceState(history.state, "", ...)` without triggering Next `ViewTransition` jitter.
  - **CodeFrame De-Haklex (`apps/web/components/code-frame.tsx`)**: Remove `import { LanguageIcon } from "@haklex/rich-renderer-codeblock/icons"` and `apps/web/haklex-icons.d.ts` (use local `@iconify-json/logos` / `simple-icons` map + plain label fallback); add `PlateCodeBlock` compact header preserving pre-highlighted Shiki HTML.
  - **Web Downstream FM-1 Cleanup**:
    - `apps/web/lib/excerpt.ts`: strip `<authorNote[^>]*\/?>`, `<spoiler>[\s\S]*?<\/spoiler>`, and residual MDX/HTML tags (preserving prose inside non-spoiler tags) in `plainText()`.
    - `apps/web/lib/blog-data.ts` (`getFeedItems`, currently 878L — keep `<= 1000L`!) + `apps/web/lib/feed.ts` + `apps/web/app/feed.xml/route.ts`: pass `contentFormat` & `content` for `plate` items; render `plate` RSS `content:encoded` in Node runtime via dynamic `await import("@suzuri/editor/static")` → `renderSuzuriHtml(sanitizedEnvelope)` (stripping `authorNote`, masking `spoiler`, resolving relative URLs, sanitizing XML/CDATA), falling back to `markdownToFeedHtml` on invalid envelope; update `scripts/verify-feed.mjs:9-11` so CJS VM `import()` works cleanly with `renderSuzuriHtml` / ESM feed rendering.

### M2 — Phase 2: Admin Editor Alignment + SSRF-Guarded Link Meta + Lazy Excalidraw + `pnpm draft`
- **Admin CSS 16px Shield (FM-5)**: Port `suzuri-playground-units` PostCSS plugin in `apps/admin/postcss.config.js` (converts `rem` → `* 16px` exclusively for `@suzuri/editor/dist/style.css`) + `plate-editor.css` (explicit `font-size: 16px` on `.suzuri-root`, keep `!important` serif overrides against `postcss-preset-env` cascade-layer polyfill).
- **Admin Editor & Uploads**: Update `PlateEditor.tsx`, `PlateWriteEditor.tsx`, `uploads.ts`, and `translation-detail-panel.tsx`:
  - Configure `toolbarVariant: 'card'`, `surface: 'transparent'`.
  - Wire `onUploadImage`, `onUploadLivePhoto`, `onUploadVideo`, `onUploadAudio` (`filesApi.upload(file, 'file', signal)` + persistent `http(s)` check + `allPending` publish guard + `AbortController` cancel) and `onDownloadLivePhoto`.
  - Wire `onResolveLinkCard(url, { signal })` to Core `POST /helper/link-meta`.
  - Wire `renderExcalidrawEditor` to lazy-loaded modal (`React.lazy(() => import('./ExcalidrawModal'))` wrapping installed `@excalidraw/excalidraw@0.18.1`), adding zero JS to Admin cold load.
- **Core SSRF-Guarded `POST /helper/link-meta` (DNS-Rebinding Safe)**:
  - New `@Auth() POST /helper/link-meta` in `apps/core/src/modules/helper/helper.controller.ts` backed by `link-meta.service.ts`.
  - **No separate `dns.lookup` before `fetch`**: validate resolved IPs directly inside the actual socket `connect.lookup` hook (e.g., `undici` `Agent({ connect: { lookup } })` + manual redirect loop checking every hop, max 3 hops). Explicitly block `::`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6 `::ffff:*` private ranges, `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`; validate `http:`/`https:` scheme; stream <= 512 KB HTML with 8s timeout; return `{ title, description, image, favicon, siteName }`.
- **`pnpm draft` Switch (`scripts/write-draft.mjs`)**:
  - Default to producing `contentFormat: 'plate'` envelopes via `@suzuri/editor/schema` (`fromMarkdown` + `naturalWidth`/`naturalHeight`/`thumbhash` + `linkCard` metadata + strict `validateDocument` + sanitized `text`); retain `--legacy-lexical` opt-in flag until Phase 5.

### M3 — Phase 3: Converter Align `919381b` + 5-Second EJSON Rollback + Isolated Cloned-DB Rehearsal
- **Converter (`scripts/lib/lexical-to-plate.mjs`)**:
  - Align to `Suzuri@919381b`: `comment` → `authorNote`; `tab` → `<h4>` + rich blocks; `code-snippet` → `<h4>` + `codeBlock`; `nested-doc` → explicit `unsupported` blocker; support `color`/`backgroundColor`, `details` (no `open` prop), `gallery`, `linkCard`, `footnote`, `grid-container` → `columnGroup`/`column`, `mermaid`, `excalidraw` (inline `ref:file/*.excalidraw` resolving paths reliably via `import.meta.url` from Core media dir/API into `data`), `spoiler`, `ruby`, `tag`, `mention`.
  - Strict lossless contract: any unconsumed non-empty property marks `blocked`; output must pass strict `validateDocument(envelope, { requireEnvelope: true })` (fingerprint `fnv1a64:75d7419e75152a18`) and `toMarkdown`.
- **Migrator (`scripts/migrate-lexical-to-plate.mjs`)**:
  - Project stored `text` using the same FM-1 sanitization (`strip authorNote` + `mask spoiler`) as Core; preserve `protectedBases(history)` (FM-7) and field-by-field CAS `$eq` filter.
  - **AI Translation Staleness Protection** (ref `ai-translation.service.ts:535-542`): when migrating a parent doc to `plate` (which shifts `computeContentHash`), also recompute & update each migrated translation's `contentHash` and `sourceBlockSnapshots` AND capture their original values in `backup-<ts>.json` EJSON so all 37 translations stay fresh and rollback restores them byte-for-byte.
- **5-Second Rollback (`scripts/rollback-plate-migration.mjs`)**:
  - Reads `BSON.EJSON.parse(..., { relaxed: false })` from `backup-<ts>.json`; requires explicit `--mongo`, `--db`, `--backup` (plus `--allow-db <db>` when not `sinpersonalspace-verify`); supports `--dry-run` and `--write`.
  - Restores exact `contentFormat`, `content`, `text`, `history`, and AI translation `contentHash`/`sourceBlockSnapshots` via `$set` + `$unset` (for originally absent fields) per `_id`, verifies post-rollback BSON EJSON equality, and optionally flushes Core Redis (`INCR mx:api_cache_generation` + `mx:snippet_cache*`) and posts signed `CONTENT_REFRESH` webhook.
- **Isolated Cloned-DB Rehearsal (Human Gate #1)**:
  - Read-only `mongodump` from local `shrio-import-20261014` → `mongorestore` into isolated `sinpersonalspace-verify` (`127.0.0.1:27029`).
  - **Capture Timing (`debug/plate-migration/page.tsx:30,104` skips docs already `plate`)**: run `--dry-run` and capture `/debug/plate-migration` side-by-side screenshots (`1920×991` & `390×844`, Light & Dark) for every Lexical doc **BEFORE `--write`** (explicitly covering《关于我》、Shouping、《FRP + Vite 踩坑记录》、`rich-text-components-20261014`); then execute `--write` and verify live rendered migrated routes **AFTER `--write`**.
  - Run `rollback-plate-migration.mjs --write`, prove <= 5s completion and byte-exact EJSON identity vs pre-migration snapshot (including AI translations), and store rehearsal report + evidence paths for Sin's morning acceptance.

---

## 3. Failure Mode Mitigations (Phase 0–3 Coverage)

| FM | Risk | Phase 0–3 Mitigation & Proof |
| --- | --- | --- |
| **FM-1** | `authorNote` / `spoiler` / MDX leakage into `doc.text`, guest `content`, excerpt, OG, search, RSS, AI summary | Core text sanitization + guest `authorNote` strip + `excerpt.ts` tag strip + `/feed.xml` `renderSuzuriHtml`; asserted `0` leaks in Core vitest + Web verify + isolated E2E |
| **FM-2** | Schema fingerprint drift (`d20854bfc9b6f1ca` → `75d7419e75152a18`) or silent fallback to Markdown | `fingerprintPolicy: 'restamp'` on all read/update paths; strict fingerprint on write/migration output; E2E asserts `.suzuri-root` present & no `.article-body` fallback |
| **FM-3** | Stale tarball cache & Haklex patch double-apply (500 on all Lexical pages) | Commit-suffixed `vendor/suzuri-editor-0.1.0-919381b.tgz` + `pnpm install --config.side-effects-cache=false` + `verify-haklex-patches.mjs` + tri-app fingerprint check |
| **FM-4** | Core Docker Node 22 vs `engines.node >= 24` | Tracked for Phase 4 pre-deploy gate (`innei/mx-server:running-20261102` smoke); Phase 0–3 verifies `apps/core` `tsdown` (`es2023`) bundle builds cleanly |
| **FM-5** | Admin `14px` root shrinks Suzuri portals to 87.5% & `postcss-preset-env` breaks `@layer` | `suzuri-playground-units` PostCSS plugin (`16px` rem scale) + `plate-editor.css` `!important` serif overrides + Admin `ego-browser` computed-style check |
| **FM-6** | `renderSuzuriHtml` in RSC or Suspense flash to Markdown | Sync `<SuzuriContent />` + pre-computed `await highlightCodeBlocks()` in RSC; `renderSuzuriHtml` only in Node `/feed.xml` route via dynamic `import()` |
| **FM-7** | `reanchorCommentsByRef` hard-deletes comments / broken draft delta chain | Never wire `plate` into `hardDeleteRootComment`; preserve `protectedBases(history)` in `migrate-lexical-to-plate.mjs` |
| **FM-8** | Hidden Haklex coupling blocks Phase 5 (`code-frame.tsx`, `write-draft.mjs`) | Decouple `code-frame.tsx` (Phase 1) and `write-draft.mjs` (Phase 2) ahead of Phase 5 |

---

## 4. Falsifiable Acceptance Criteria (`AC-1..AC-12`)

- **AC-1 (Clean Packaging)**: `vendor/suzuri-editor-0.1.0-919381b.tgz` installed via `--config.side-effects-cache=false`; hardened `node scripts/verify-haklex-patches.mjs` exits `0` (verifying 0 duplicate exports in `@haklex/rich-editor`); all 3 apps report `fnv1a64:75d7419e75152a18`; Admin `katex` is `0.16.22`; `pnpm build:sdk` passes.
- **AC-2 (Core FM-1 Sanitization)**: Core `vitest.content.config.mts` proves `authorNote` text never appears in `doc.text` or unauthenticated responses across posts, notes, pages, AI translations, aggregate, and WS visitor broadcasts, `spoiler` text is masked (`■■■`) in `doc.text`, `@IsAuthenticated()` Admin/draft reads preserve `authorNote`, and `blob:`/`data:` URLs in any media node are rejected with `400`.
- **AC-3 (Web Downstream FM-1)**: `verify-feed.mjs` (CJS VM ESM-compatible) & `verify-plate-content.mjs` prove `excerpt()`/`plainText()`, OG lead, and `/feed.xml` `content:encoded` contain `0` raw `<authorNote>`/`<spoiler>`/`<callout>`/`<span style>` source tags and `0` private authorNote strings for Plate docs.
- **AC-4 (Web Reader Parity)**: On isolated stack (`2523/2533/27029`), `pnpm e2e:plate` + `ego-browser` (`1920×991` & `390×844`, Light & Dark) renders `SUZURI_SAMPLE_DOCUMENT` with `.suzuri-root` (no `.article-body` fallback), working Image+Gallery lightbox & carousel, LivePhoto mute/play, Mermaid SVG, Tweet embed, Spoiler click reveal, TOC + footnote/details auto-open, and `0` console/page/hydration errors.
- **AC-5 (No Haklex Icon in `code-frame.tsx`)**: `rg "@haklex/rich-renderer-codeblock/icons" apps/web` returns `0` matches; Markdown and Plate code blocks both render pre-highlighted Shiki HTML + copy button + language badge without Suspense flicker.
- **AC-6 (Admin 16px Geometry & Card Toolbar)**: In isolated `--test --with-admin` (`9529`), `ego-browser` verifies `.suzuri-root` computed `font-size: 16px`, card toolbar + slash menu portals have opaque backgrounds and dismiss on blank-canvas click, and Naive UI outside `.suzuri-root` has `0` style pollution.
- **AC-7 (Admin Media, LinkCard & Lazy Excalidraw)**: Core vitest proves `POST /helper/link-meta` requires `@Auth()`, enforces socket `connect.lookup` IP blocking (`::`, `::1`, private/loopback/link-local/CGNAT/metadata IPv4+IPv6 & `::ffff:*`) across redirects (DNS-rebinding safe) and 512 KB cap; Admin `tsc --noEmit --ignoreDeprecations 6.0` & `vite build` pass with Excalidraw code-split out of main chunk; isolated Admin E2E verifies uploads, LinkCard resolution, and draft save/recovery.
- **AC-8 (`pnpm draft` Plate Output)**: `pnpm draft <fixture.md> --dry-run` produces a valid `contentFormat: 'plate'` envelope passing strict `validateDocument` (fingerprint `fnv1a64:75d7419e75152a18`) with image dimensions/thumbhash and linkCard metadata; `--legacy-lexical` still works when explicitly passed.
- **AC-9 (Converter `919381b` Fidelity)**: `node scripts/verify-migrate-lexical-to-plate.mjs` passes all cases: `comment`→`authorNote`, `tab`→`<h4>`+blocks, `code-snippet`→`<h4>`+`codeBlock`, `nested-doc`→`unsupported`, `color`/`backgroundColor` preserved (《关于我》auto-converts), `excalidraw` `ref:file/...` resolved via `import.meta.url`, zero silent drops, strict `919381b` fingerprint + sanitized `text`.
- **AC-10 (5-Second Byte-Exact EJSON Rollback & Translation Freshness)**: `migrate-lexical-to-plate.mjs` updates & backs up AI translation `contentHash`/`sourceBlockSnapshots`; `rollback-plate-migration.mjs` unit tests + cloned-DB round-trip prove restoring from `backup-<ts>.json` finishes in `<= 5s` and yields byte-identical `BSON.EJSON` for every touched document (including absent fields, draft `history`, and AI translations).
- **AC-11 (Cloned-DB Rehearsal & Visual Evidence — Human Gate #1)**: Full dry-run + pre-write `/debug/plate-migration` side-by-side screenshots (`Light/Dark`, desktop/mobile) + `--write` + post-write live route verification on `sinpersonalspace-verify` clearly document《FRP》and `rich-text-components-20261014` for Sin's decision; daily DB `shrio-import-20261014` remains 100% untouched.
- **AC-12 (Global Verification & Clean Teardown)**: `pnpm verify`, `pnpm typecheck`, `pnpm typecheck:core`, Core `vitest.content.config.mts`, Core `pnpm --filter @mx-space/core bundle`, Admin `tsc` + `vite build`, and Web `pnpm lint` all pass; all test servers stopped (`2523/2533/27029/9529` free) and `ego-browser` task space closed (`task.finish({ keep: [] })`).

---

## 5. Verification Command Reference

```bash
# Static / Unit / Build Gates
node scripts/verify-haklex-patches.mjs
pnpm build:sdk
pnpm --filter @mx-space/core exec vitest run --config vitest.content.config.mts
pnpm typecheck && pnpm typecheck:core
pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0 && pnpm --filter mx-admin build
pnpm --filter @mx-space/core bundle
pnpm verify

# Isolated Live Verification (never touch daily ports 2323/2333/27017 or daily Chrome)
node scripts/dev.mjs --test               # Web 2523, Core 2533, Mongo 27029 (sinpersonalspace-verify)
node scripts/dev.mjs --test --with-admin  # + Admin 9529
pnpm e2e:plate                            # Plate reader E2E on isolated stack
# Stop all test servers & verify ports free after every run; close ego-browser via task.finish({ keep: [] })
```
