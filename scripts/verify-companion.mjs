import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const webRequire = createRequire(join(root, "apps/web/package.json"));
const ts = webRequire("typescript");
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadTs(relPath, mocks = {}) {
  const fullPath = join(root, relPath);
  const source = readFileSync(fullPath, "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier in mocks) return mocks[specifier];
    return webRequire(specifier);
  };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    Date,
    Math,
    Number,
    Object,
    Set,
    Array,
    Map,
    Boolean,
    String,
    RegExp,
    JSON,
    Infinity,
    globalThis,
  });
  return mod.exports;
}

const presenceMod = loadTs("apps/web/lib/presence.ts");
const activityMod = loadTs("apps/web/lib/companion-activity.ts");
const statesMod = loadTs("apps/web/lib/companion-states.ts", {
  "./companion-activity": activityMod,
  "./presence": presenceMod,
});
const layoutMod = loadTs("apps/web/lib/companion-layout.ts");
const storeMod = loadTs("apps/web/lib/presence-store.ts", {
  "./presence": presenceMod,
  react: { useEffect: () => {} },
});

const {
  WS_TYPING_TTL_MS,
  SNAPSHOT_TYPING_TTL_MS,
  THINKING_HOLD_MS,
  PRESENCE_READY_TIMEOUT_MS,
  initialTimedPresence,
  applySnapshot,
  applyRealtimeMessage,
  reconcileClock,
  markPresenceReady,
  nextPresenceDeadline,
  presenceFromSnapshot,
} = presenceMod;

const { isFocusedActivityApp } = activityMod;
const {
  COMPANION_STATES,
  ANNOUNCE_COOLDOWN_MS,
  clampCps,
  cpsToFrameMs,
  resolveCompanionState,
  shouldAnnounceCompanionChange,
  companionTextLang,
  companionRegionLabel,
} = statesMod;
const { computeCompanionPlacement } = layoutMod;
const { createPresenceStore } = storeMod;

const statesSource = readFileSync(join(root, "apps/web/lib/companion-states.ts"), "utf8");
assert.equal(/\.(webp|png|gif|jpg|jpeg|svg)\b/i.test(statesSource), false, "companion-states.ts must stay pure without image imports");
assert.deepEqual(plain(Object.keys(COMPANION_STATES)), ["typing", "thinking", "idle", "sleep"]);
assert.equal(COMPANION_STATES.typing.frameSize, 384);
assert.equal(PRESENCE_READY_TIMEOUT_MS, 1500);

const storeSource = readFileSync(join(root, "apps/web/lib/presence-store.ts"), "utf8");
assert.equal(/\?t=/.test(storeSource), false, "presence-store must not bypass HTTP cache with ?t=");
assert.equal(storeSource.includes('credentials: "omit"'), true, "presence-store must keep credentials omit");
assert.equal(storeSource.includes("visibilitychange"), true, "presence-store must keep visibilitychange reload");
assert.equal(storeSource.includes("document.hidden"), true, "presence-store must skip GET when document.hidden");

// A2: local receive-time lifetime (WS 12s, snapshot 5s), immune to server clock skew, stale snapshot null never overwrites live WS
const t0 = 5_000_000;
const skewedServerAt = t0 - 3_600_000;
const futureServerAt = t0 + 3_600_000;

let st = applySnapshot(
  initialTimedPresence,
  presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null, typingInfo: { active: true, cps: 6, at: skewedServerAt } }),
  t0,
);
assert.equal(st.ready, true);
assert.equal(st.typingSource, "snapshot");
assert.equal(st.typingExpiresAt, t0 + SNAPSHOT_TYPING_TTL_MS);
assert.equal(
  resolveCompanionState({ ...st.presence, typingExpiresAt: st.typingExpiresAt, lastTypingEndedAt: st.lastTypingEndedAt, now: t0 + 4_999 }).state,
  "typing",
);
assert.equal(
  resolveCompanionState({ ...st.presence, typingExpiresAt: st.typingExpiresAt, lastTypingEndedAt: st.lastTypingEndedAt, now: t0 + 5_000 }).state,
  "idle",
);

st = applyRealtimeMessage(
  initialTimedPresence,
  { type: "fn#typing-update", data: { active: true, cps: 8, at: futureServerAt } },
  t0,
);
assert.equal(st.ready, true);
assert.equal(st.typingSource, "ws");
assert.equal(st.typingExpiresAt, t0 + WS_TYPING_TTL_MS);

// Stale 15s HTTP cache returns typingInfo: null at t0 + 3s -> must NOT overwrite live WS typing
const afterStaleNull = applySnapshot(
  st,
  presenceFromSnapshot({ processInfo: { name: "Code" }, mediaInfo: null, typingInfo: null }),
  t0 + 3_000,
);
assert.equal(afterStaleNull.presence.app?.name, "Code");
assert.equal(afterStaleNull.presence.typing?.cps, 8);
assert.equal(afterStaleNull.typingSource, "ws");
assert.equal(afterStaleNull.typingExpiresAt, t0 + WS_TYPING_TTL_MS);

// Stale HTTP cache returns older typing snapshot at t0 + 4s -> must NOT shorten WS 12s TTL to 5s
const afterStaleSnapshotTyping = applySnapshot(
  afterStaleNull,
  presenceFromSnapshot({ processInfo: { name: "Code" }, mediaInfo: null, typingInfo: { active: true, cps: 2, at: skewedServerAt } }),
  t0 + 4_000,
);
assert.equal(afterStaleSnapshotTyping.presence.typing?.cps, 8);
assert.equal(afterStaleSnapshotTyping.typingSource, "ws");
assert.equal(afterStaleSnapshotTyping.typingExpiresAt, t0 + WS_TYPING_TTL_MS);

// After WS expires at t0 + 12s, snapshot typing IS accepted with 5s lifetime
const afterWsExpired = applySnapshot(
  afterStaleSnapshotTyping,
  presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null, typingInfo: { active: true, cps: 3, at: t0 + 12_000 } }),
  t0 + WS_TYPING_TTL_MS,
);
assert.equal(afterWsExpired.typingSource, "snapshot");
assert.equal(afterWsExpired.typingExpiresAt, t0 + WS_TYPING_TTL_MS + SNAPSHOT_TYPING_TTL_MS);

// B3 + B4: single setTimeout deadline scheduler in real createPresenceStore with fake clock
let fakeNow = 10_000;
let nextTimerId = 1;
const activeTimers = new Map();
let timerCreatedCount = 0;

const testStore = createPresenceStore({
  now: () => fakeNow,
  setTimer: (fn, ms) => {
    const id = nextTimerId++;
    timerCreatedCount++;
    activeTimers.set(id, { fn, runAt: fakeNow + ms, ms });
    return id;
  },
  clearTimer: (id) => {
    activeTimers.delete(id);
  },
  isVisible: () => true,
});

assert.equal(testStore.getState().ready, false, "store starts not ready to prevent initial sleep flash");
assert.equal(activeTimers.size, 0);

// Ready fallback works when first GET stalls
testStore.getState().markReady();
assert.equal(testStore.getState().ready, true);
testStore.getState().reset();
assert.equal(testStore.getState().ready, false);

testStore.getState().receiveSnapshot(presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null }), fakeNow);
assert.equal(testStore.getState().ready, true);
assert.equal(activeTimers.size, 0, "idle state schedules zero timers");

testStore.getState().receiveMessage({ type: "fn#typing-update", data: { active: true, cps: 6, at: 0 } }, fakeNow);
assert.equal(activeTimers.size, 1, "active typing schedules exactly one deadline timer");
const [typingTimer] = [...activeTimers.values()];
assert.equal(typingTimer.ms, WS_TYPING_TTL_MS);

// Fire expiry timer at +12s -> transitions to 30s thinking hold with 1 new timer
fakeNow += WS_TYPING_TTL_MS;
activeTimers.clear();
typingTimer.fn();
assert.equal(testStore.getState().presence.typing, null);
assert.equal(testStore.getState().lastTypingEndedAt, 22_000);
assert.equal(activeTimers.size, 1, "thinking hold schedules exactly one deadline timer");
const [holdTimer] = [...activeTimers.values()];
assert.equal(holdTimer.ms, THINKING_HOLD_MS);

const duringHold = resolveCompanionState({
  ...testStore.getState().presence,
  typingExpiresAt: testStore.getState().typingExpiresAt,
  lastTypingEndedAt: testStore.getState().lastTypingEndedAt,
  now: fakeNow,
});
assert.deepEqual({ state: duringHold.state, listening: duringHold.listening }, { state: "thinking", listening: false });

// Fire hold timer at +30s -> drops back to idle with 0 active timers
fakeNow += THINKING_HOLD_MS;
activeTimers.clear();
holdTimer.fn();
assert.equal(testStore.getState().lastTypingEndedAt, null);
assert.equal(activeTimers.size, 0, "idle after hold schedules zero timers");
assert.equal(timerCreatedCount, 2);

const afterHold = resolveCompanionState({
  ...testStore.getState().presence,
  typingExpiresAt: testStore.getState().typingExpiresAt,
  lastTypingEndedAt: testStore.getState().lastTypingEndedAt,
  now: fakeNow,
});
assert.deepEqual({ state: afterHold.state, listening: afterHold.listening }, { state: "idle", listening: false });

// B5: lastTypingEndedAt ONLY recorded when visible page observes typing -> non-typing
const firstIdleSnap = applySnapshot(
  initialTimedPresence,
  presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null, typingInfo: null }),
  100_000,
);
assert.equal(firstIdleSnap.lastTypingEndedAt, null, "first snapshot with null typing never creates 30s hold");

const typingBeforeHide = applyRealtimeMessage(
  firstIdleSnap,
  { type: "fn#typing-update", data: { active: true, cps: 5, at: 0 } },
  100_000,
);
// Tab hidden for 10 minutes then returns
const returnedLate = reconcileClock(typingBeforeHide, 100_000 + 600_000, { visible: false });
assert.equal(returnedLate.presence.typing, null);
assert.equal(returnedLate.lastTypingEndedAt, null, "returning after long hide must not fabricate 30s thinking hold");

// Tab hidden briefly (3s) and snapshot on visibilitychange sees null (after WS expired/cleared)
const snapshotLiveBeforeReturn = applySnapshot(
  firstIdleSnap,
  presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null, typingInfo: { active: true, cps: 4, at: 0 } }),
  100_000,
);
const returnedViaVisibility = applySnapshot(
  snapshotLiveBeforeReturn,
  presenceFromSnapshot({ processInfo: { name: "Google Chrome" }, mediaInfo: null, typingInfo: null }),
  102_000,
  { fromVisibilityReturn: true },
);
assert.equal(returnedViaVisibility.lastTypingEndedAt, null, "visibilitychange snapshot return must not fabricate 30s thinking hold");

// Visible page sees explicit WS typing -> null stop -> DOES record lastTypingEndedAt
const explicitStop = applyRealtimeMessage(typingBeforeHide, { type: "fn#typing-update", data: null }, 104_000, { visible: true });
assert.equal(explicitStop.lastTypingEndedAt, 104_000);
assert.equal(nextPresenceDeadline(explicitStop, 104_000), 104_000 + THINKING_HOLD_MS);

// B6: announcement rate limiter
assert.equal(shouldAnnounceCompanionChange({ prevKey: null, nextKey: "idle", lastAnnouncedAt: null, now: 1000 }), false, "initial mount never announces");
assert.equal(shouldAnnounceCompanionChange({ prevKey: "idle", nextKey: "idle", lastAnnouncedAt: null, now: 1000 }), false);
assert.equal(shouldAnnounceCompanionChange({ prevKey: "typing", nextKey: "thinking", lastAnnouncedAt: null, now: 1000 }), false, "typing -> thinking silent");
assert.equal(shouldAnnounceCompanionChange({ prevKey: "thinking", nextKey: "typing", lastAnnouncedAt: null, now: 1000 }), false, "thinking -> typing silent");
assert.equal(shouldAnnounceCompanionChange({ prevKey: "sleep", nextKey: "idle", lastAnnouncedAt: null, now: 1000 }), true);
assert.equal(shouldAnnounceCompanionChange({ prevKey: "idle", nextKey: "listening", lastAnnouncedAt: 1000, now: 1000 + ANNOUNCE_COOLDOWN_MS - 1 }), false, "cooldown < 30s suppresses");
assert.equal(shouldAnnounceCompanionChange({ prevKey: "idle", nextKey: "listening", lastAnnouncedAt: 1000, now: 1000 + ANNOUNCE_COOLDOWN_MS }), true, "cooldown >= 30s allows");

// B7: Sin's decision — listening overlay ONLY on idle
const song = { title: "晚安", artist: "颜人中" };
const focusedApp = { name: "Visual Studio Code" };
const casualApp = { name: "Google Chrome" };
const activeTyping = { active: true, cps: 6, at: 0 };

assert.deepEqual(
  plain(resolveCompanionState({ app: focusedApp, media: song, typing: activeTyping, typingExpiresAt: 50_000, lastTypingEndedAt: null, now: 40_000 })),
  { state: "typing", listening: false, displayKey: "typing", cps: 6, nextExpiryAt: 50_000 },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: focusedApp, media: song, typing: null, typingExpiresAt: null, lastTypingEndedAt: null, now: 40_000 })),
  { state: "thinking", listening: false, displayKey: "thinking", cps: 0, nextExpiryAt: null },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: casualApp, media: song, typing: null, typingExpiresAt: null, lastTypingEndedAt: 35_000, now: 40_000 })),
  { state: "thinking", listening: false, displayKey: "thinking", cps: 0, nextExpiryAt: 65_000 },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: casualApp, media: song, typing: null, typingExpiresAt: null, lastTypingEndedAt: null, now: 40_000 })),
  { state: "idle", listening: true, displayKey: "listening", cps: 0, nextExpiryAt: null },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: null, media: song, typing: null, typingExpiresAt: null, lastTypingEndedAt: null, now: 40_000 })),
  { state: "idle", listening: true, displayKey: "listening", cps: 0, nextExpiryAt: null },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: casualApp, media: null, typing: null, typingExpiresAt: null, lastTypingEndedAt: null, now: 40_000 })),
  { state: "idle", listening: false, displayKey: "idle", cps: 0, nextExpiryAt: null },
);
assert.deepEqual(
  plain(resolveCompanionState({ app: null, media: null, typing: null, typingExpiresAt: null, lastTypingEndedAt: null, now: 40_000 })),
  { state: "sleep", listening: false, displayKey: "sleep", cps: 0, nextExpiryAt: null },
);

// Focused app classifier
for (const name of [" Visual Studio Code ", "code", "Cursor", "终端", "Ghostty", "Obsidian", "Claude", "Orca"]) {
  assert.equal(isFocusedActivityApp(name), true, `expected focused app: ${name}`);
}
for (const name of ["Google Chrome", "Safari", "Spotify", "WeChat", "", null, undefined]) {
  assert.equal(isFocusedActivityApp(name), false, `expected non-focused app: ${String(name)}`);
}

// cpsToFrameMs curve anchors & monotonicity
assert.equal(clampCps(-3), 0);
assert.equal(clampCps(Number.NaN), 0);
assert.equal(clampCps(99), 20);
assert.equal(cpsToFrameMs(0), 220);
assert.equal(cpsToFrameMs(1), 220);
assert.equal(cpsToFrameMs(4), 150);
assert.equal(cpsToFrameMs(8), 90);
assert.equal(cpsToFrameMs(12), 65);
assert.equal(cpsToFrameMs(20), 65);
for (let c = 0.5; c <= 20; c += 0.5) {
  assert.ok(cpsToFrameMs(c) <= cpsToFrameMs(c - 0.5), `cpsToFrameMs must be non-increasing at ${c}`);
}

// B8: Chinese fallback lang tag on foreign locales
assert.equal(companionTextLang("zh", "敲键盘中", "敲键盘中"), undefined);
assert.equal(companionTextLang("en", "Typing", "敲键盘中"), undefined);
assert.equal(companionTextLang("en", "敲键盘中", "敲键盘中"), "zh-CN");
assert.equal(companionTextLang("ja", "敲键盘中", "敲键盘中"), "zh-CN");

// Region aria-label separator follows the label's own script, not the site locale (BUG-07)
assert.equal(companionRegionLabel("站长状态伴侣", "耳机里放着歌"), "站长状态伴侣：耳机里放着歌");
assert.equal(companionRegionLabel("Owner status companion", "Listening to music"), "Owner status companion: Listening to music");
assert.equal(companionRegionLabel("オーナーのステータスコンパニオン", "休憩中"), "オーナーのステータスコンパニオン：休憩中");
assert.equal(companionRegionLabel("Owner status companion", "敲键盘中"), "Owner status companion: 敲键盘中");

// D1 / D3 / D4: pure placement function across all routes & viewports
const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });

// 1920x991 article with wide sidebar -> 240px gutter >= 176 -> normal expanded
assert.deepEqual(
  plain(
    computeCompanionPlacement({
      viewportWidth: 1920,
      viewportHeight: 991,
      contentRight: 1680,
      readingToolsRect: null,
      notebookTabs: null,
      restrictedMobileRoute: false,
      collapsedPref: null,
      peeking: false,
    }),
  ),
  { sizeClass: "wide", spriteSize: 112, lampSize: 32, dock: false, nest: false, peek: false, collapsed: false, peekOnly: false, lift: 16, dx: 0 },
);

// 1920x991 home (gutter 174 < 176) -> auto-dock into 32px strip
const home1920 = computeCompanionPlacement({
  viewportWidth: 1920,
  viewportHeight: 991,
  contentRight: 1746,
  readingToolsRect: null,
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: false,
  peeking: false,
});
assert.equal(home1920.dock, true);
assert.equal(home1920.lampSize, 20);
assert.equal(home1920.lift, 4);
assert.equal(home1920.collapsed, true);

// 1440x900 article with sidebar flush to right -> dock + temporary peek
const art1440 = computeCompanionPlacement({
  viewportWidth: 1440,
  viewportHeight: 900,
  contentRight: 1440,
  readingToolsRect: null,
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: false,
  peeking: false,
});
assert.equal(art1440.dock, true);
assert.equal(art1440.peekOnly, true);
assert.equal(art1440.lift, 4);

const art1440Peek = computeCompanionPlacement({
  viewportWidth: 1440,
  viewportHeight: 900,
  contentRight: 1440,
  readingToolsRect: null,
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: false,
  peeking: true,
});
assert.equal(art1440Peek.dock, true);
assert.equal(art1440Peek.peek, true);
assert.equal(art1440Peek.collapsed, false);
assert.equal(art1440Peek.lampSize, 32);

// 1280x800 article with visible .article-actions -> lifts exact top + 12px
const art1280 = computeCompanionPlacement({
  viewportWidth: 1280,
  viewportHeight: 800,
  contentRight: 1088,
  readingToolsRect: rect(1000, 736, 264, 48),
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: null,
  peeking: false,
});
assert.equal(art1280.dock, false);
assert.equal(art1280.lift, 76);

// 768x1024 & 1024x768 article: tight gutter (dock) + visible fixed .article-actions -> MUST lift above bar instead of colliding at 4px!
const art768 = computeCompanionPlacement({
  viewportWidth: 768,
  viewportHeight: 1024,
  contentRight: 744,
  readingToolsRect: rect(490, 960, 262, 48),
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: null,
  peeking: false,
});
assert.equal(art768.dock, true);
assert.equal(art768.lift, 76);

// When reading tools tuck on scroll (readingToolsRect: null), 768 docked lamp drops to 4px
const art768Tucked = computeCompanionPlacement({
  viewportWidth: 768,
  viewportHeight: 1024,
  contentRight: 744,
  readingToolsRect: null,
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: null,
  peeking: false,
});
assert.equal(art768Tucked.dock, true);
assert.equal(art768Tucked.lift, 4);

// 1440x900 desktop /notebook (gutter 154 < 176) & /says (gutter 0) -> auto-dock
for (const [w, contentRight] of [
  [1440, 1286],
  [1280, 1126],
  [1920, 1920],
]) {
  const res = computeCompanionPlacement({
    viewportWidth: w,
    viewportHeight: 900,
    contentRight,
    readingToolsRect: null,
    notebookTabs: null,
    restrictedMobileRoute: false,
    collapsedPref: false,
    peeking: false,
  });
  assert.equal(res.dock, true, `width=${w} contentRight=${contentRight} must dock`);
}

// 390x844 phone home: defaults to collapsed (C5)
const phoneHome = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 374,
  readingToolsRect: null,
  notebookTabs: null,
  restrictedMobileRoute: false,
  collapsedPref: null,
  peeking: false,
});
assert.equal(phoneHome.collapsed, true);
assert.equal(phoneHome.lift, 16);

// 390x844 phone /notebook: even with collapsedPref=false, restrictedMobileRoute forces peekOnly=true; nests in 45px right gap
const phoneNotebook = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 390,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 792, 390, 52), rightmostTabRight: 345, fixed: true },
  restrictedMobileRoute: true,
  collapsedPref: false,
  peeking: false,
});
assert.equal(phoneNotebook.peekOnly, true);
assert.equal(phoneNotebook.collapsed, true);
assert.equal(phoneNotebook.nest, true);
assert.equal(phoneNotebook.lift, 10);
assert.equal(phoneNotebook.dx, 10);

// 390x844 phone /notebook peeking -> exits nest and lifts above tabs (+12px = 64)
const phoneNotebookPeek = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 390,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 792, 390, 52), rightmostTabRight: 345, fixed: true },
  restrictedMobileRoute: true,
  collapsedPref: false,
  peeking: true,
});
assert.equal(phoneNotebookPeek.nest, false);
assert.equal(phoneNotebookPeek.peek, true);
assert.equal(phoneNotebookPeek.collapsed, false);
assert.equal(phoneNotebookPeek.lift, 64);

// 360x780 / /en/notebook narrow right gap (< 32 + 12 = 44) -> falls back to above tabs (+12px)
const narrowPhoneNotebook = computeCompanionPlacement({
  viewportWidth: 360,
  viewportHeight: 780,
  contentRight: 360,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 728, 360, 52), rightmostTabRight: 330, fixed: true },
  restrictedMobileRoute: true,
  collapsedPref: true,
  peeking: false,
});
assert.equal(narrowPhoneNotebook.nest, false);
assert.equal(narrowPhoneNotebook.lift, 64);
assert.equal(narrowPhoneNotebook.dx, 0);

// Page number at the bottom-right of the phone notebook page: when the lamp falls back above the tabs (360 / long English
// labels) or the companion is opened as a peek, it must clear the number completely (host passes it as bottomOverlayRect)
const lampBox = (p, w, h) => {
  const right = w - 16 - p.dx;
  return rect(right - p.lampSize, h - p.lift - p.lampSize, p.lampSize, p.lampSize);
};
const sceneBox = (p, w, h) => {
  const right = w - 16 - p.dx - p.lampSize - 8;
  return rect(right - p.spriteSize, h - p.lift - p.spriteSize, p.spriteSize, p.spriteSize);
};
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const pageNumber360 = rect(303, 678, 17, 36);
const narrowWithNumber = computeCompanionPlacement({
  viewportWidth: 360,
  viewportHeight: 780,
  contentRight: 360,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 728, 360, 52), rightmostTabRight: 330, fixed: true },
  bottomOverlayRect: pageNumber360,
  restrictedMobileRoute: true,
  collapsedPref: true,
  peeking: false,
});
assert.equal(narrowWithNumber.nest, false);
assert.equal(narrowWithNumber.lift, 780 - 678 + 12);
assert.equal(overlaps(lampBox(narrowWithNumber, 360, 780), pageNumber360), false, "fallback lamp must not cover the page number");

const pageNumber390 = rect(333, 742, 17, 36);
const nestedWithNumber = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 390,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 792, 390, 52), rightmostTabRight: 345, fixed: true },
  bottomOverlayRect: pageNumber390,
  restrictedMobileRoute: true,
  collapsedPref: true,
  peeking: false,
});
assert.equal(nestedWithNumber.nest, true, "the tab gap sits below the page number, nesting is unaffected");
assert.equal(overlaps(lampBox(nestedWithNumber, 390, 844), pageNumber390), false);

const peekWithNumber = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 390,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 792, 390, 52), rightmostTabRight: 345, fixed: true },
  bottomOverlayRect: pageNumber390,
  restrictedMobileRoute: true,
  collapsedPref: true,
  peeking: true,
});
assert.equal(peekWithNumber.peek, true);
assert.equal(overlaps(lampBox(peekWithNumber, 390, 844), pageNumber390), false, "peeking lamp clears the page number");
assert.equal(overlaps(sceneBox(peekWithNumber, 390, 844), pageNumber390), false, "peeking figure clears the page number");

// Non-fixed landscape notebook tabs -> never nest
const landscapeNotebook = computeCompanionPlacement({
  viewportWidth: 568,
  viewportHeight: 320,
  contentRight: 568,
  readingToolsRect: null,
  notebookTabs: { barRect: rect(0, 268, 568, 52), rightmostTabRight: 420, fixed: false },
  restrictedMobileRoute: true,
  collapsedPref: true,
  peeking: false,
});
assert.equal(landscapeNotebook.nest, false);
assert.equal(landscapeNotebook.lift, 64);

// 390x844 phone /says with open quote card at bottom -> lifts above card
const phoneSaysCard = computeCompanionPlacement({
  viewportWidth: 390,
  viewportHeight: 844,
  contentRight: 390,
  readingToolsRect: null,
  notebookTabs: null,
  bottomOverlayRect: rect(16, 700, 358, 128),
  restrictedMobileRoute: true,
  collapsedPref: false,
  peeking: false,
});
assert.equal(phoneSaysCard.peekOnly, true);
assert.equal(phoneSaysCard.collapsed, true);
assert.equal(phoneSaysCard.lift, 156);

console.log("PASS companion state machine, local-clock TTL (A2/B3/B4/B5), announce cooldown (B6), idle-only listening (B7), i18n lang fallback (B8), cps curve, and unified placement (D1/D3/D4)");
