# Yozora × `@suzuri/editor@919381b` Serial Task List (Phase 0–3)

- **Spec**: `docs/suzuri-phase5-plan.md`
- **Branch**: `sin6626/yozora-suzuri-main-agent` (base `fa90214`, isolated worktree `/Users/sin/orca/workspaces/SinPersonalSpace/cero`)
- **Commit Rule**: One atomic English Conventional Commit per completed task (no `Co-Authored-By: Claude`), stopping at **Human Gate #1** after `T06`.

---

- [x] **T01 · Phase 0: Clean `Suzuri@919381b` Tarball, Manifest Alignment & Fingerprint Gate**
  - **Files**: `vendor/suzuri-editor-0.1.0-919381b.tgz` (new, remove old `vendor/suzuri-editor-0.1.0.tgz` via single `rm --`), `apps/web/package.json`, `apps/core/package.json`, `apps/admin/package.json`, `scripts/verify-haklex-patches.mjs`, `pnpm-lock.yaml`.
  - **Invariants**:
    - Pack directly from verified `Suzuri@919381b` (`pnpm verify:package` clean) without leaving untracked files in Suzuri; commit-suffixed filename prevents stale tarball cache (FM-3).
    - Align Admin `katex` to `"0.16.22"`; harden `scripts/verify-haklex-patches.mjs` to detect duplicate exports (`$setRichBlocksType`, `restoreBlockIds`, etc.) in `@haklex/rich-editor`.
    - Install strictly with `pnpm install --config.side-effects-cache=false`; zero double-applied Haklex patches; all 3 apps resolve schema fingerprint `fnv1a64:75d7419e75152a18`.
  - **Verification**:
    - `node scripts/verify-haklex-patches.mjs`
    - Node one-liner asserting `getSchemaIdentity().fingerprint === 'fnv1a64:75d7419e75152a18'` in `apps/{web,core,admin}/node_modules/@suzuri/editor/dist/schema/index.js`
    - `pnpm build:sdk`

- [x] **T02 · Phase 1a: Core FM-1 Public Text/Guest `authorNote` Sanitization & Media Guard**
  - **Files**: `apps/core/src/utils/plate-content.util.ts`, `apps/core/src/utils/content.util.ts`, `apps/core/src/modules/post/post.controller.ts`, `apps/core/src/modules/note/note.controller.ts`, `apps/core/src/modules/page/page.controller.ts`, `apps/core/src/modules/ai/ai-translation/ai-translation.controller.ts`, `apps/core/src/modules/aggregate/aggregate.service.ts`, `apps/core/src/processors/gateway/web/visitor-event-dispatch.service.ts`, `apps/core/test/editor/plate-content.spec.ts`, `apps/core/test/modules/ai/plate-translation.strategy.spec.ts`.
  - **Invariants**:
    - `projectPlateContent` clones document, removes all `authorNote` nodes, and masks `spoiler` text (`■■■`) before `toMarkdown()` so `doc.text` never leaks private notes or spoilers (FM-1).
    - Strip `authorNote` across ALL unauthenticated (`!isAuthenticated`) guest read & broadcast paths: `post.controller.ts:58,239`, `note.controller.ts:172,330,532,623`, `page.controller.ts:45,123`, `ai-translation.controller.ts:86,129`, `aggregate.service.ts:401,414`, and WS `visitor-event-dispatch.service.ts:83-175,340`; `@IsAuthenticated()` Admin/draft reads preserve `authorNote` (`cache.interceptor.ts:51` confirmed auth-safe).
    - Reject `blob:` and `data:` across all `collectMedia` refs (`image`, `livePhoto`, `gallery`, `linkCard.image`, `video`, `audio`, `mediaEmbed`).
    - Keep `fingerprintPolicy: 'restamp'`, `canonicalizePlateContentForHash` document-only, and never wire `plate` into `CommentService.hardDeleteRootComment` (FM-2, FM-7).
  - **Verification**:
    - `pnpm --filter @mx-space/core exec vitest run --config vitest.content.config.mts`
    - `pnpm typecheck:core && pnpm --filter @mx-space/core bundle`

- [x] **T03 · Phase 1b: Web `ReaderPane` Parity, FM-1 Excerpt/RSS Cleanup & De-Haklex `code-frame.tsx`**
  - **Files**: `shared/suzuri-theme.css`, `apps/web/package.json` (`mermaid: "11.12.3"`), `apps/web/components/plate-content.tsx`, `apps/web/components/plate-content.css`, `apps/web/components/plate-interactions.tsx`, `apps/web/components/plate-live-photo.tsx`, `apps/web/components/plate-embed.tsx`, `apps/web/components/plate-mermaid.tsx`, `apps/web/components/code-frame.tsx`, `apps/web/haklex-icons.d.ts` (remove via single `rm --`), `apps/web/components/article-toc.tsx`, `apps/web/lib/excerpt.ts`, `apps/web/lib/blog-data.ts` (keep `<= 1000L`, currently 878L), `apps/web/lib/feed.ts`, `apps/web/app/feed.xml/route.ts`, `apps/web/lib/i18n/messages/{zh,en,ja}.ts`, `scripts/verify-plate-content.mjs`, `scripts/verify-feed.mjs`, `scripts/verify-render-fallback.mjs`, `scripts/e2e/plate-content.mjs`.
  - **Invariants**:
    - Neutral styling (zero `--suzuri-*` palette overrides); `.article-plate` decoupled from `.article-body`; `.article-plate` added to `article-toc.tsx` `headingSelector`.
    - RSC-pure `<SuzuriContent />` with pre-computed `await highlightCodeBlocks()` (FM-6); `renderSuzuriHtml` called only via dynamic `import()` in Node `/feed.xml` route; `scripts/verify-feed.mjs:9-11` updated so CJS VM `import()` works cleanly with `renderSuzuriHtml` / ESM feed rendering.
    - Full `ReaderPane` parity: Image+Gallery lightbox & carousel, LivePhoto mute/play + Motion Photo export, lazy `<PlateMermaid />`, `PlateEmbed` (`TweetEmbed` + allowlist sandbox), Spoiler click lock, `#anchor` auto-expanding closed `<details>` via `history.replaceState`.
    - Zero `@haklex/rich-renderer-codeblock/icons` in `apps/web` (FM-8); `excerpt.ts` and `/feed.xml` leak `0` `authorNote`/MDX tags (FM-1).
  - **Verification**:
    - `node scripts/verify-plate-content.mjs && node scripts/verify-feed.mjs && node scripts/verify-render-fallback.mjs`
    - `pnpm typecheck && pnpm lint`
    - Isolated stack `node scripts/dev.mjs --test` (`2523/2533/27029`): run `pnpm e2e:plate` + `ego-browser` (`Sin (Chrome)` `Profile 6`, `1920×991` & `390×844`, Light & Dark, `0` console/page/hydration errors), assert `.suzuri-root` present & no `.article-body` fallback, then `task.finish({ keep: [] })` & stop test stack.

- [x] **T04 · Phase 2: Admin 16px PostCSS, Card Toolbar/Uploads, SSRF-Guarded `/helper/link-meta`, Lazy Excalidraw & `pnpm draft`**
  - **Files**: `apps/admin/package.json` (`mermaid: "11.12.3"`), `apps/admin/postcss.config.js`, `apps/admin/src/components/editor/plate/{PlateEditor.tsx,plate-editor.css,uploads.ts,ExcalidrawModal.tsx}`, `apps/admin/src/components/editor/write-editor/{PlateWriteEditor.tsx,WriteEditorBase.tsx,index.css}`, `apps/admin/src/views/ai/components/translation-detail-panel.tsx`, `apps/core/src/modules/helper/{helper.controller.ts,link-meta.service.ts,helper.module.ts}`, `apps/core/test/modules/helper/link-meta.spec.ts`, `scripts/write-draft.mjs`, `scripts/verify-admin-plate.mjs`.
  - **Invariants**:
    - `suzuri-playground-units` scales `@suzuri/editor/dist/style.css` `rem` by `16px`; `.suzuri-root` computes `16px`; `!important` note serif overrides preserved (FM-5).
    - `toolbarVariant: 'card'`, `surface: 'transparent'`; uploads wire image/live-photo/video/audio + `onDownloadLivePhoto` + `allPending` publish guard + `AbortController` cancel.
    - `@Auth() POST /helper/link-meta` enforces IP validation inside the actual socket `connect.lookup` hook (`undici` `Agent({ connect: { lookup } })`, no separate pre-`fetch` DNS lookup — DNS-rebinding safe) + manual redirect loop (<= 3 hops), blocking `::`, `::1`, `fc00::/7`, `fe80::/10`, `::ffff:*` private ranges, `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, with 512 KB cap & 8s timeout.
    - `renderExcalidrawEditor` lazy-loaded (`React.lazy`) so main Admin chunk excludes Excalidraw.
    - `pnpm draft` outputs strict `contentFormat: 'plate'` envelopes by default (preserving `--legacy-lexical` until Phase 5, FM-8).
  - **Verification**:
    - `pnpm --filter @mx-space/core exec vitest run --config vitest.content.config.mts` (including `link-meta.spec.ts` SSRF suite)
    - `node scripts/verify-admin-plate.mjs && pnpm draft <tmp-fixture.md> --dry-run`
    - `pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0 && pnpm --filter mx-admin build && pnpm typecheck:core`
    - Isolated stack `node scripts/dev.mjs --test --with-admin` (`9529`): `ego-browser` Light/Dark check on Admin create post/note, `16px` computed font, card toolbar & slash popup opacity + blank-click dismiss, upload hooks, LinkCard resolve, lazy Excalidraw modal, draft save/recovery, `0` Naive UI pollution; then `task.finish({ keep: [] })` & stop stack.

- [x] **T05 · Phase 3a: Converter Align `919381b`, Sanitized Migrator & 5-Second EJSON Rollback Script**
  - **Files**: `scripts/lib/lexical-to-plate.mjs`, `scripts/migrate-lexical-to-plate.mjs`, `scripts/rollback-plate-migration.mjs` (new), `scripts/verify-migrate-lexical-to-plate.mjs`, `scripts/verify-rollback-plate-migration.mjs` (new), `package.json` (`verify` script).
  - **Invariants**:
    - `lexical-to-plate.mjs` emits `authorNote` (never deleted `comment`), expands `tab` → `<h4>`+blocks & `code-snippet` → `<h4>`+`codeBlock`, blocks `nested-doc` as `unsupported`, preserves `color`/`backgroundColor`, resolves Excalidraw `ref:file/...` reliably via `import.meta.url`, strict-validates against `fnv1a64:75d7419e75152a18`, zero silent drops.
    - `migrate-lexical-to-plate.mjs` projects sanitized `doc.text` (FM-1), keeps `protectedBases(history)` + CAS `$eq` guards (FM-7), and updates + backs up each migrated AI translation's `contentHash` & `sourceBlockSnapshots` (ref `ai-translation.service.ts:535-542`) so translations stay fresh and rollback restores them byte-for-byte.
    - `rollback-plate-migration.mjs` parses `BSON.EJSON` (`relaxed: false`), restores exact fields (including AI translation `contentHash`/`sourceBlockSnapshots`) + `$unset` absent fields, verifies byte-exact match, supports `--dry-run`/`--write`/`--allow-db`, and optionally flushes Redis generation + signed `CONTENT_REFRESH` webhook.
  - **Verification**:
    - `node scripts/verify-migrate-lexical-to-plate.mjs && node scripts/verify-rollback-plate-migration.mjs`
    - `pnpm verify`

- [x] **T06 · Phase 3b: Isolated Cloned-DB Rehearsal, Visual Diff Proof & Human Gate #1 Package**
  - **Files**: `docs/suzuri-rehearsal-report.md` (new rehearsal report + evidence index), `AGENTS.md` (append concise Phase 0–3 status & rehearsal findings).
  - **Invariants**:
    - Read-only `mongodump` from `shrio-import-20261014` → `mongorestore` into isolated `sinpersonalspace-verify` (`27029`); daily DB untouched (`0` writes, doc counts/hashes unchanged).
    - Run `migrate-lexical-to-plate.mjs --dry-run` and capture `/debug/plate-migration` side-by-side screenshots (`1920×991` & `390×844`, Light & Dark) **BEFORE `--write`** (since `debug/plate-migration/page.tsx:30,104` skips docs already `plate`, explicitly covering《关于我》、Shouping、《FRP》、`rich-text-components-20261014`); then execute `--write` and verify rendered live migrated routes **AFTER `--write`**.
    - Run `rollback-plate-migration.mjs --write` on `sinpersonalspace-verify`, prove duration `<= 5s` and 100% byte-exact EJSON identity vs pre-migration snapshot (including all 37 AI translations).
    - Stop here at **Human Gate #1** — do NOT merge `main` or deploy to `sin6626.me`.
  - **Verification**:
    - Full `pnpm verify && pnpm typecheck && pnpm typecheck:core && pnpm lint`
    - `pnpm --filter @mx-space/core exec vitest run --config vitest.content.config.mts`
    - `pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0 && pnpm --filter mx-admin build && pnpm --filter @mx-space/core bundle`
    - Confirm isolated ports `2523/2533/27029/9529` released and `ego-browser` task space closed (`task.finish({ keep: [] })`).
