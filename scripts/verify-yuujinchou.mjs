import assert from "node:assert/strict";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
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

function makeScryptHash(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$N=16384,r=8,p=1$${salt.toString("hex")}$${derived.toString("hex")}`;
}

const PUB_REF_ID = "1cd4625029296662acdb8007";
const LOCK_REF_ID = "65f000000000000000000099";
const LOCK_PASSWORD = "night-sky-password-01";
const LOCK_HASH = makeScryptHash(LOCK_PASSWORD);

function makeSampleIndex(overrides = {}) {
  return {
    version: 1,
    generatedAt: "2026-12-16T18:00:00+08:00",
    characters: [
      {
        slug: "kuon-shin",
        no: "000",
        visibility: "public",
        order: 0,
        name: "久遠 真",
        ruby: "くおん しん",
        aliases: ["真", "Shin"],
        worldRole: "影身",
        origin: "owner",
        accentColor: "#7E6BA8",
        seal: "真",
        summary: "夜里走在路灯下的那道影子。",
        metAt: "2026-11-05",
        firstMet: "初次定下设定。",
        titles: [{ label: "影身", since: "现在", note: "住进观星台" }],
        quotes: [{ id: "q-1", text: "这个叫什么？", context: "好奇时" }],
        allowComment: true,
        commentRefId: PUB_REF_ID,
        createdAt: "2026-12-16T18:00:00+08:00",
        updatedAt: "2026-12-16T18:00:00+08:00",
        avatar: { path: "kuon-shin/avatar.webp", hash: "770a231f", width: 512, height: 512 },
        stage: {
          kind: "live2d",
          rigUrl: "https://assets.invalid/yuujinchou/live2d/kuon-shin/v2/rig.webp.json",
          assetBaseUrl: "https://assets.invalid/yuujinchou/live2d/kuon-shin/v2/",
          localAssetKey: "kuon-shin/v2",
          poster: { path: "kuon-shin/poster.webp", hash: "3925efc8", width: 720, height: 900 },
          defaultExpression: "calm_truth",
          defaultCamera: "bust",
          defaultGlasses: false,
          expressions: [{ id: "calm_truth", short: "沉静", label: "沉静求真" }],
        },
        memories: [
          {
            id: "20261216-stage",
            date: "2026-12-16T21:00:00+08:00",
            tags: ["节点"],
            mood: "好奇",
            content: "住进观星台。",
            images: [],
          },
        ],
        i18n: {
          en: {
            name: "Kuon Shin",
            worldRole: "Shadow Self",
            summary: "A shadow walking beneath streetlights.",
          },
        },
      },
      {
        slug: "locked-friend",
        no: "001",
        visibility: "locked",
        order: 1,
        name: "保密伙伴",
        aliases: ["密友"],
        worldRole: "同行者",
        origin: "co-created",
        accentColor: "#5C7BA6",
        seal: "密",
        summary: "不能泄露的简介。",
        firstMet: "初次相识的私密记录。",
        passwordHash: LOCK_HASH,
        lockHint: "我们常去的那家店名",
        titles: [{ label: "老友", since: "2024" }],
        quotes: [{ id: "q-secret", text: "不该出现在未解锁态的语录" }],
        allowComment: false,
        commentRefId: LOCK_REF_ID,
        createdAt: "2026-12-16T18:00:00+08:00",
        updatedAt: "2026-12-16T18:00:00+08:00",
        avatar: { path: "locked-friend/avatar.webp", hash: "aaaaaaaa", width: 512, height: 512 },
        stage: {
          kind: "portrait",
          image: { path: "locked-friend/poster.webp", hash: "bbbbbbbb", width: 720, height: 900 },
          focalPoint: { x: 0.5, y: 0.3 },
          motion: "breathe",
        },
        memories: [
          {
            id: "20261216-secret-mem",
            date: "2026-12-16T20:00:00+08:00",
            tags: ["私密"],
            content: "不能泄露的私密记忆正文",
            images: [],
          },
        ],
      },
    ],
    ...overrides,
  };
}

const yuujinchou = loadTs("../apps/web/lib/yuujinchou.ts");
const yuujinchouAuth = loadTs("../apps/web/lib/yuujinchou-auth.ts", {
  "./yuujinchou": yuujinchou,
});

// 1. Schema 校验、跨角色资产隔离、哈希冲突、locked 必带哈希、DTO 脱敏与 locale 解析
{
  const parsed = yuujinchou.parseYuujinchouIndex(makeSampleIndex());
  assert.equal(parsed.characters.length, 2);

  // 真实本地 shin-friends/friends/index.json 也能通过严格 Schema 校验
  const realIndexPath = "/Users/sin/Documents/Project/SinProject/shin-friends/friends/index.json";
  const realParsed = yuujinchou.parseYuujinchouIndex(JSON.parse(readFileSync(realIndexPath, "utf8")));
  assert.equal(realParsed.characters.length, 1);
  assert.equal(realParsed.characters[0].slug, "kuon-shin");

  // 拒绝 draft 角色进入 index.json
  const withDraft = makeSampleIndex();
  withDraft.characters[0].visibility = "draft";
  assert.throws(() => yuujinchou.parseYuujinchouIndex(withDraft), /invalid_schema|visibility/i);

  // 拒绝跨角色资产路径引用
  const crossAsset = makeSampleIndex();
  crossAsset.characters[1].avatar.path = "kuon-shin/avatar.webp";
  assert.throws(() => yuujinchou.parseYuujinchouIndex(crossAsset), /kuon-shin|locked-friend|归属/i);

  // 拒绝同路径异哈希冲突
  const hashConflict = makeSampleIndex();
  hashConflict.characters[0].stage.poster = {
    path: "kuon-shin/avatar.webp",
    hash: "99999999",
    width: 512,
    height: 512,
  };
  assert.throws(() => yuujinchou.parseYuujinchouIndex(hashConflict), /哈希|hash/i);

  // 拒绝 locked 缺少合法 passwordHash
  const missingHash = makeSampleIndex();
  delete missingHash.characters[1].passwordHash;
  assert.throws(() => yuujinchou.parseYuujinchouIndex(missingHash), /passwordHash/i);

  // 拒绝非 HTTPS 的 live2d rigUrl
  const httpRig = makeSampleIndex();
  httpRig.characters[0].stage.rigUrl = "http://evil.example/rig.json";
  assert.throws(() => yuujinchou.parseYuujinchouIndex(httpRig), /https/i);

  // DTO 转换彻底剥离 passwordHash，并正确处理 local-live2d 重写与 locale
  const localViewZh = yuujinchou.toCharacterView(parsed.characters[0], "zh", { useLocalLive2d: true });
  assert.equal(localViewZh.stage.kind, "live2d");
  assert.equal(localViewZh.stage.rigUrl, "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json");
  assert.equal(localViewZh.stage.assetBaseUrl, "/api/yuujinchou/local-live2d/kuon-shin/v2/");
  assert.equal(localViewZh.avatar.url, "/api/yuujinchou/media/kuon-shin/avatar.webp?v=770a231f");
  assert.equal("passwordHash" in localViewZh, false);
  assert.equal(localViewZh.fallbackLang, undefined);

  const prodViewEn = yuujinchou.toCharacterView(parsed.characters[0], "en", { useLocalLive2d: false });
  assert.equal(prodViewEn.name, "Kuon Shin");
  assert.equal(prodViewEn.worldRole, "Shadow Self");
  assert.equal(prodViewEn.stage.rigUrl, "https://assets.invalid/yuujinchou/live2d/kuon-shin/v2/rig.webp.json");

  const lockedView = yuujinchou.toCharacterView(parsed.characters[1], "zh", { useLocalLive2d: false });
  assert.equal("passwordHash" in lockedView, false);
  assert.equal(JSON.stringify(lockedView).includes("scrypt$"), false);

  // P1-3: 与 friends-core.mjs / PRD 4.2 100% 对齐边界用例
  const aligned = makeSampleIndex();
  delete aligned.characters[0].no;
  delete aligned.characters[0].stage.expressions[0].short;
  aligned.characters[0].name = "一".repeat(60);
  aligned.characters[0].ruby = "a".repeat(40);
  aligned.characters[0].worldRole = "角".repeat(40);
  aligned.characters[0].aliases = ["别".repeat(40)];
  aligned.characters[0].seal = "🌙✨星月"; // 4 个 Unicode 码点（UTF-16 长度 6）
  aligned.characters[0].stage.defaultExpression = "e".repeat(64);
  aligned.characters[0].stage.expressions[0].id = "e".repeat(64);
  aligned.characters[0].titles[0].label = "称".repeat(60);
  aligned.characters[0].quotes[0].text = "第一行台词\n第二行台词";
  aligned.characters[0].memories.push({
    id: "20261216-photo-only",
    date: "2026-12-16T22:00:00+08:00",
    updatedAt: "2026-12-16T22:05:00+08:00",
    tags: ["标".repeat(32)],
    content: "",
    images: [{ path: "kuon-shin/photo.webp", hash: "11223344", width: 800, height: 600 }],
    i18n: { en: { content: "Photo memory caption" } },
  });
  const alignedParsed = yuujinchou.parseYuujinchouIndex(aligned);
  assert.equal(alignedParsed.characters[0].no, undefined);
  assert.equal(alignedParsed.characters[0].stage.expressions[0].short, undefined);
  assert.equal(alignedParsed.characters[0].memories[1].updatedAt, "2026-12-16T22:05:00+08:00");

  // 细粒度中文回落标记（外文路径）
  const alignedViewEn = yuujinchou.toCharacterView(alignedParsed.characters[0], "en", { useLocalLive2d: false });
  assert.equal(alignedViewEn.fallbackFields.includes("name"), false);
  assert.equal(alignedViewEn.fallbackFields.includes("worldRole"), false);
  assert.equal(alignedViewEn.fallbackFields.includes("summary"), false);
  assert.equal(alignedViewEn.fallbackFields.includes("firstMet"), true);
  assert.equal(alignedViewEn.fallbackFields.includes("titles"), true);
  assert.equal(alignedViewEn.fallbackFields.includes("quotes"), true);
  assert.equal(alignedViewEn.memories[0].fallbackLang, "zh-CN");
  assert.equal(alignedViewEn.memories[1].content, "Photo memory caption");
  assert.equal(alignedViewEn.memories[1].fallbackLang, undefined);
  assert.equal(alignedViewEn.memories[1].updatedAt, "2026-12-16T22:05:00+08:00");

  // 反向严格拦截：主档案缺 firstMet、空 titles、ruby > 40、正文与图片同空记忆
  const noFirstMet = makeSampleIndex();
  delete noFirstMet.characters[0].firstMet;
  assert.throws(() => yuujinchou.parseYuujinchouIndex(noFirstMet), /firstMet/i);

  const emptyTitles = makeSampleIndex();
  emptyTitles.characters[0].titles = [];
  assert.throws(() => yuujinchou.parseYuujinchouIndex(emptyTitles), /titles/i);

  const longRuby = makeSampleIndex();
  longRuby.characters[0].ruby = "r".repeat(41);
  assert.throws(() => yuujinchou.parseYuujinchouIndex(longRuby), /ruby/i);

  const emptyMemory = makeSampleIndex();
  emptyMemory.characters[0].memories[0].content = "   ";
  emptyMemory.characters[0].memories[0].images = [];
  assert.throws(() => yuujinchou.parseYuujinchouIndex(emptyMemory), /正文|图片|content/i);
}

// 2. 异步 scrypt 校验、并发上限 <= 2、Cookie 签发/改密作废、限流窗口与 4096 上限淘汰、生产双密钥缺失拒绝
{
  yuujinchouAuth.resetYuujinchouAuthForTests();

  // 异步 scrypt 正反校验
  assert.equal(await yuujinchouAuth.verifyScryptPassword(LOCK_PASSWORD, LOCK_HASH), true);
  assert.equal(await yuujinchouAuth.verifyScryptPassword("wrong-password", LOCK_HASH), false);

  // 并发 6 次 scrypt，峰值并发必须 <= 2
  const checks = await Promise.all(
    Array.from({ length: 6 }, () => yuujinchouAuth.verifyScryptPassword(LOCK_PASSWORD, LOCK_HASH)),
  );
  assert.deepEqual(plain(checks), [true, true, true, true, true, true]);
  assert.ok(yuujinchouAuth.getYuujinchouAuthStatsForTests().peakConcurrentScrypt <= 2);

  // P1-2: Direct Handoff 微任务交错压力回归（同拍完成 p1/p2 并新派 p5/p6，峰值绝不破 2 且严格 FIFO）
  {
    const startOrder = [];
    const pendingCallbacks = [];
    let inFlight = 0;
    let peakInFlight = 0;
    const realCrypto = require("node:crypto");
    const mockCrypto = {
      ...realCrypto,
      scrypt: (pwd, _salt, _keylen, _opts, cb) => {
        startOrder.push(Number(pwd));
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        pendingCallbacks.push(() => {
          inFlight -= 1;
          cb(null, Buffer.alloc(32, 1));
        });
      },
    };
    const handoffAuth = loadTs("../apps/web/lib/yuujinchou-auth.ts", {
      "node:crypto": mockCrypto,
      "./yuujinchou": yuujinchou,
    });
    handoffAuth.resetYuujinchouAuthForTests();
    const dummyHash = `scrypt$N=16384,r=8,p=1$${"00".repeat(16)}$${"01".repeat(32)}`;

    const p1 = handoffAuth.verifyScryptPassword("1", dummyHash);
    const p2 = handoffAuth.verifyScryptPassword("2", dummyHash);
    const p3 = handoffAuth.verifyScryptPassword("3", dummyHash);
    const p4 = handoffAuth.verifyScryptPassword("4", dummyHash);
    assert.equal(pendingCallbacks.length, 2);

    // 完成 p1/p2，并在同一同步拍内立即发起 p5/p6（抢槽攻击窗口）
    pendingCallbacks.shift()();
    pendingCallbacks.shift()();
    const p5 = handoffAuth.verifyScryptPassword("5", dummyHash);
    const p6 = handoffAuth.verifyScryptPassword("6", dummyHash);

    // 逐步冲刷队列
    for (let step = 0; step < 8; step++) {
      await Promise.resolve();
      while (pendingCallbacks.length > 0) {
        assert.ok(inFlight <= 2, `scrypt 并发突破上限: ${inFlight}`);
        pendingCallbacks.shift()();
      }
    }
    await Promise.all([p1, p2, p3, p4, p5, p6]);
    assert.ok(peakInFlight <= 2, `peakInFlight=${peakInFlight} 超过 2`);
    assert.ok(handoffAuth.getYuujinchouAuthStatsForTests().peakConcurrentScrypt <= 2);
    assert.deepEqual(plain(startOrder), [1, 2, 3, 4, 5, 6]);
    handoffAuth.resetYuujinchouAuthForTests();
  }

  // Cookie 签发、校验与改密作废
  const prodEnv = { NODE_ENV: "production", YUUJINCHOU_COOKIE_SECRET: "s".repeat(32) };
  const cookie = yuujinchouAuth.signUnlockCookie("locked-friend", LOCK_HASH, { nowSec: 1_700_000_000, env: prodEnv });
  assert.ok(cookie);
  assert.equal(
    yuujinchouAuth.verifyUnlockCookie(cookie, "locked-friend", LOCK_HASH, { nowSec: 1_700_000_100, env: prodEnv }),
    true,
  );
  // 跨 slug 不可混用
  assert.equal(
    yuujinchouAuth.verifyUnlockCookie(cookie, "other-slug", LOCK_HASH, { nowSec: 1_700_000_100, env: prodEnv }),
    false,
  );
  // 改密后旧 Cookie 立即作废
  const newHash = makeScryptHash("new-password-02");
  assert.equal(
    yuujinchouAuth.verifyUnlockCookie(cookie, "locked-friend", newHash, { nowSec: 1_700_000_100, env: prodEnv }),
    false,
  );
  // 过期作废
  assert.equal(
    yuujinchouAuth.verifyUnlockCookie(cookie, "locked-friend", LOCK_HASH, {
      nowSec: 1_700_000_000 + 31 * 86400,
      env: prodEnv,
    }),
    false,
  );

  // 生产环境双密钥同时缺失必须拒绝签发与验签，绝不回退随机密钥
  const prodNoKeys = { NODE_ENV: "production" };
  assert.equal(yuujinchouAuth.signUnlockCookie("locked-friend", LOCK_HASH, { env: prodNoKeys }), null);
  assert.equal(yuujinchouAuth.verifyUnlockCookie(cookie, "locked-friend", LOCK_HASH, { env: prodNoKeys }), false);

  // 限流滑动窗口（15 分钟 10 次失败）与 4096 容量淘汰
  const baseNow = 1_700_000_000_000;
  for (let i = 0; i < 10; i++) {
    assert.equal(yuujinchouAuth.checkUnlockRateLimit("10.0.0.1", "locked-friend", baseNow + i * 1000).allowed, true);
    yuujinchouAuth.recordUnlockFailure("10.0.0.1", "locked-friend", baseNow + i * 1000);
  }
  const blocked = yuujinchouAuth.checkUnlockRateLimit("10.0.0.1", "locked-friend", baseNow + 20_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  // 超过 15 分钟窗口后自动解除
  assert.equal(
    yuujinchouAuth.checkUnlockRateLimit("10.0.0.1", "locked-friend", baseNow + 16 * 60 * 1000).allowed,
    true,
  );
  // 容量上限 4096 淘汰防内存膨胀
  for (let i = 0; i < 4200; i++) {
    yuujinchouAuth.recordUnlockFailure("10.0.0.2", `probe-${i}`, baseNow + 20 * 60 * 1000);
  }
  assert.ok(yuujinchouAuth.getYuujinchouAuthStatsForTests().rateLimitSize <= 4096);
}

// 3. 数据层 5 态区分、locked 未解锁零泄露、本地 mtime 热感知与故障态不 404
{
  const tempDir = mkdtempSync(path.join(tmpdir(), "yuujinchou-web-data-"));
  const origLocal = process.env.SHIN_FRIENDS_LOCAL_DIR;
  const origRepo = process.env.SHIN_FRIENDS_GITHUB_REPO;
  const origToken = process.env.SHIN_FRIENDS_GITHUB_TOKEN;
  const origInternal = process.env.MIX_SPACE_INTERNAL_API_URL;
  const origApi = process.env.MIX_SPACE_API_URL;
  const origInternalKey = process.env.YOZORA_INTERNAL_KEY;

  let cookieBag = new Map();
  const mockNextHeaders = {
    cookies: async () => ({
      get: (name) => (cookieBag.has(name) ? { name, value: cookieBag.get(name) } : undefined),
    }),
  };
  const mockNextServer = { connection: async () => {} };

  const yuujinchouData = loadTs("../apps/web/lib/yuujinchou-data.ts", {
    "next/server": mockNextServer,
    "next/headers": mockNextHeaders,
    "./yuujinchou": yuujinchou,
    "./yuujinchou-auth": yuujinchouAuth,
  });

  try {
    mkdirSync(path.join(tempDir, "friends"), { recursive: true });
    const indexPath = path.join(tempDir, "friends", "index.json");
    writeFileSync(indexPath, JSON.stringify(makeSampleIndex()), "utf8");
    process.env.SHIN_FRIENDS_LOCAL_DIR = tempDir;
    yuujinchouData.invalidateYuujinchouConfigAndCache();

    // 公开名册绝不含 locked
    const rosterRes = await yuujinchouData.getPublicYuujinchouRoster("zh");
    assert.equal(rosterRes.status, "ok");
    assert.deepEqual(
      plain(rosterRes.roster.map((r) => r.slug)),
      ["kuon-shin"],
    );

    // 公开角色完整返回 + 本地 Live2D 重写
    const pubRes = await yuujinchouData.getYuujinchouCharacterForRequest("kuon-shin", "zh");
    assert.equal(pubRes.status, "ok");
    assert.equal(pubRes.view.slug, "kuon-shin");
    assert.equal(pubRes.view.stage.rigUrl, "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json");

    // locked 未解锁严格只返 { status: "locked", slug, lockHint }，零泄露任何真实字段
    const lockedRes = await yuujinchouData.getYuujinchouCharacterForRequest("locked-friend", "zh");
    assert.deepEqual(plain(lockedRes), {
      status: "locked",
      slug: "locked-friend",
      lockHint: "我们常去的那家店名",
    });
    const serializedLocked = JSON.stringify(lockedRes);
    for (const forbidden of ["保密伙伴", "不能泄露", LOCK_REF_ID, "locked-friend/avatar.webp", "scrypt$"]) {
      assert.equal(serializedLocked.includes(forbidden), false, `locked DTO leaked: ${forbidden}`);
    }

    // 匿名读取对 locked 一律返回 null
    assert.equal(await yuujinchouData.getPublicYuujinchouCharacter("locked-friend", "zh"), null);

    // 带合法签名 Cookie 后解锁成功
    const devCookie = yuujinchouAuth.signUnlockCookie("locked-friend", LOCK_HASH);
    cookieBag.set("yuujinchou-unlock-locked-friend", devCookie);
    const unlockedRes = await yuujinchouData.getYuujinchouCharacterForRequest("locked-friend", "zh");
    assert.equal(unlockedRes.status, "ok");
    assert.equal(unlockedRes.view.name, "保密伙伴");
    assert.equal("passwordHash" in unlockedRes.view, false);

    // 不存在 slug -> not_found
    const missingRes = await yuujinchouData.getYuujinchouCharacterForRequest("no-such-slug", "zh");
    assert.deepEqual(plain(missingRes), { status: "not_found" });

    // 本地文件损坏 -> error（绝不误报 not_found）
    writeFileSync(indexPath, "{broken", "utf8");
    const t = new Date(Date.now() + 5000);
    utimesSync(indexPath, t, t);
    const errRes = await yuujinchouData.getYuujinchouCharacterForRequest("kuon-shin", "zh");
    assert.equal(errRes.status, "error");
    assert.equal(errRes.code, "invalid_json");

    // 未配置数据源 -> unconfigured（绝不误报 not_found）
    delete process.env.SHIN_FRIENDS_LOCAL_DIR;
    delete process.env.SHIN_FRIENDS_GITHUB_REPO;
    delete process.env.SHIN_FRIENDS_GITHUB_TOKEN;
    delete process.env.MIX_SPACE_INTERNAL_API_URL;
    delete process.env.MIX_SPACE_API_URL;
    delete process.env.YOZORA_INTERNAL_KEY;
    yuujinchouData.invalidateYuujinchouConfigAndCache();
    const uncfgRes = await yuujinchouData.getYuujinchouCharacterForRequest("kuon-shin", "zh");
    assert.deepEqual(plain(uncfgRes), { status: "unconfigured" });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (origLocal === undefined) delete process.env.SHIN_FRIENDS_LOCAL_DIR;
    else process.env.SHIN_FRIENDS_LOCAL_DIR = origLocal;
    if (origRepo === undefined) delete process.env.SHIN_FRIENDS_GITHUB_REPO;
    else process.env.SHIN_FRIENDS_GITHUB_REPO = origRepo;
    if (origToken === undefined) delete process.env.SHIN_FRIENDS_GITHUB_TOKEN;
    else process.env.SHIN_FRIENDS_GITHUB_TOKEN = origToken;
    if (origInternal === undefined) delete process.env.MIX_SPACE_INTERNAL_API_URL;
    else process.env.MIX_SPACE_INTERNAL_API_URL = origInternal;
    if (origApi === undefined) delete process.env.MIX_SPACE_API_URL;
    else process.env.MIX_SPACE_API_URL = origApi;
    if (origInternalKey === undefined) delete process.env.YOZORA_INTERNAL_KEY;
    else process.env.YOZORA_INTERNAL_KEY = origInternalKey;
  }
}

// 4. 切人 Server Action 严格拒绝 locked/非法 slug、不调用 next/root-params，并正确返回公开角色与 Comments 节点
{
  const actionSource = readFileSync(
    new URL("../apps/web/components/yuujinchou-character-action.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(/\b(getT|getLocale|localize|loadComments)\b/.test(actionSource), false, "Action 体内严禁调用 getT/getLocale/localize/loadComments");
  assert.equal(/next\/root-params/.test(actionSource), false);

  const React = require("react");
  const sampleParsed = yuujinchou.parseYuujinchouIndex(makeSampleIndex());
  const pubView = yuujinchou.toCharacterView(sampleParsed.characters[0], "en", { useLocalLive2d: false });
  const DummyComments = (props) => React.createElement("section", { "data-ref": props.refId, "data-type": props.refType, "data-locale": props.locale });

  const actionMod = loadTs(
    "../apps/web/components/yuujinchou-character-action.tsx",
    {
      "../lib/i18n/config": { defaultLocale: "zh", isLocale: (v, list) => list.includes(v) },
      "../lib/i18n/data": { getSiteLocales: async () => ["zh", "en"] },
      "../lib/blog-data": { getComments: async () => ({ data: [], total: 3 }) },
      "../lib/yuujinchou": yuujinchou,
      "../lib/yuujinchou-data": {
        getPublicYuujinchouCharacter: async (slug) => (slug === "kuon-shin" ? pubView : null),
      },
      "./comments": { __esModule: true, default: DummyComments },
    },
    {},
    true,
  );

  // locked 角色被拒绝
  const lockedActionRes = await actionMod.loadPublicYuujinchouCharacterAction("locked-friend", "en");
  assert.equal(lockedActionRes.ok, false);
  // 非法 slug 被拒绝
  const badSlugRes = await actionMod.loadPublicYuujinchouCharacterAction("../etc", "zh");
  assert.equal(badSlugRes.ok, false);
  // 公开角色返回 view + commentsCount + Comments ReactNode
  const okActionRes = await actionMod.loadPublicYuujinchouCharacterAction("kuon-shin", "en");
  assert.equal(okActionRes.ok, true);
  assert.equal(okActionRes.view.slug, "kuon-shin");
  assert.equal(okActionRes.commentsCount, 3);
  assert.equal(okActionRes.commentsNode.props.refId, PUB_REF_ID);
  assert.equal(okActionRes.commentsNode.props.refType, "Yuujinchou");
}

// 5. CommentRefreshContext 静态与运行时核查（未包 Provider 为 null，包 Provider 调用自定义刷新）
{
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const ctxMod = loadTs("../apps/web/components/comment-refresh-context.tsx", {}, {}, true);
  let capturedWithout = "unset";
  let capturedWith = null;
  function ProbeWithout() {
    capturedWithout = ctxMod.useCommentRefresh();
    return null;
  }
  function ProbeWith() {
    capturedWith = ctxMod.useCommentRefresh();
    return null;
  }
  const fn = () => {};
  renderToStaticMarkup(React.createElement(ProbeWithout));
  renderToStaticMarkup(React.createElement(ctxMod.CommentRefreshProvider, { onRefresh: fn }, React.createElement(ProbeWith)));
  assert.equal(capturedWithout, null);
  assert.equal(capturedWith, fn);
}

// 6. unlockYuujinchouAction 行为校验（防枚举、防 cf-connecting-ip 绕过限流、先查限流不调 scrypt、生产双密钥缺失拒绝、正确签发 httpOnly Cookie）
{
  yuujinchouAuth.resetYuujinchouAuthForTests();
  const setCalls = [];
  const origNodeEnv = process.env.NODE_ENV;
  const origCookieSecret = process.env.YUUJINCHOU_COOKIE_SECRET;
  const origInternalKey = process.env.YOZORA_INTERNAL_KEY;
  let scryptCalls = 0;
  let currentHeaders = new Headers({ "x-real-ip": "203.0.113.42" });

  const wrappedAuth = {
    ...yuujinchouAuth,
    verifyScryptPassword: async (...args) => {
      scryptCalls += 1;
      return yuujinchouAuth.verifyScryptPassword(...args);
    },
  };

  const unlockAction = loadTs("../apps/web/components/yuujinchou-unlock-action.ts", {
    "next/headers": {
      headers: async () => currentHeaders,
      cookies: async () => ({
        set: (name, value, opts) => setCalls.push({ name, value, opts }),
      }),
    },
    "../lib/yuujinchou": yuujinchou,
    "../lib/yuujinchou-auth": wrappedAuth,
    "../lib/yuujinchou-data": {
      lookupYuujinchouLockedForUnlock: async (slug) =>
        slug === "locked-friend"
          ? { status: "locked", slug: "locked-friend", passwordHash: LOCK_HASH }
          : { status: "not_found" },
    },
  });

  try {
    // 生产双密钥缺失 -> unlock_unavailable 且不执行 scrypt
    process.env.NODE_ENV = "production";
    delete process.env.YUUJINCHOU_COOKIE_SECRET;
    delete process.env.YOZORA_INTERNAL_KEY;
    const unavail = await unlockAction.unlockYuujinchouAction("locked-friend", LOCK_PASSWORD);
    assert.deepEqual(plain(unavail), { ok: false, code: "unlock_unavailable" });
    assert.equal(scryptCalls, 0);

    // P1-1(1): 防枚举 — 不存在 slug、public 角色与口令错误 locked 角色返回完全一致失败结果且均消耗 1 次 scrypt
    process.env.YUUJINCHOU_COOKIE_SECRET = "k".repeat(32);
    const missingFail = await unlockAction.unlockYuujinchouAction("ghost-slug", "any-pass");
    const publicFail = await unlockAction.unlockYuujinchouAction("kuon-shin", "any-pass");
    const lockedFail = await unlockAction.unlockYuujinchouAction("locked-friend", "bad-pass");
    assert.deepEqual(plain(missingFail), { ok: false, code: "wrong_password" });
    assert.deepEqual(plain(publicFail), { ok: false, code: "wrong_password" });
    assert.deepEqual(plain(lockedFail), { ok: false, code: "wrong_password" });
    assert.equal(scryptCalls, 3, "不存在 slug / public 角色也必须走一次 dummy scrypt 消除耗时侧信道");

    // P1-1(2): 伪造不同 cf-connecting-ip 无法绕过 x-real-ip 限流
    yuujinchouAuth.resetYuujinchouAuthForTests();
    scryptCalls = 0;
    for (let i = 0; i < 10; i++) {
      currentHeaders = new Headers({
        "cf-connecting-ip": `198.51.100.${i + 1}`,
        "x-real-ip": "203.0.113.42",
      });
      const wrong = await unlockAction.unlockYuujinchouAction("locked-friend", "bad-pass");
      assert.deepEqual(plain(wrong), { ok: false, code: "wrong_password" });
    }
    assert.equal(scryptCalls, 10);
    currentHeaders = new Headers({
      "cf-connecting-ip": "198.51.100.250",
      "x-real-ip": "203.0.113.42",
    });
    const limited = await unlockAction.unlockYuujinchouAction("locked-friend", LOCK_PASSWORD);
    assert.equal(limited.ok, false);
    assert.equal(limited.code, "rate_limited");
    assert.equal(scryptCalls, 10, "限流命中时严禁继续计算 scrypt");

    // 清理限流后正确口令签发 httpOnly + sameSite=lax + secure Cookie
    yuujinchouAuth.clearUnlockFailures("203.0.113.42", "locked-friend");
    const okUnlock = await unlockAction.unlockYuujinchouAction("locked-friend", LOCK_PASSWORD);
    assert.deepEqual(plain(okUnlock), { ok: true });
    assert.equal(setCalls.length, 1);
    assert.equal(setCalls[0].name, "yuujinchou-unlock-locked-friend");
    assert.equal(setCalls[0].opts.httpOnly, true);
    assert.equal(setCalls[0].opts.sameSite, "lax");
    assert.equal(setCalls[0].opts.secure, true);
    assert.equal(
      yuujinchouAuth.verifyUnlockCookie(setCalls[0].value, "locked-friend", LOCK_HASH),
      true,
    );
  } finally {
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origCookieSecret === undefined) delete process.env.YUUJINCHOU_COOKIE_SECRET;
    else process.env.YUUJINCHOU_COOKIE_SECRET = origCookieSecret;
    if (origInternalKey === undefined) delete process.env.YOZORA_INTERNAL_KEY;
    else process.env.YOZORA_INTERNAL_KEY = origInternalKey;
  }
}

console.log("PASS yuujinchou Y04a: schema, cross-slug isolation, 5-state data layer, async scrypt semaphore, 4096 rate-limit cap, prod secret gate, unlock action, character action & CommentRefreshContext");
