import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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

  // stage.engine 支持可选 "kuon-shin" | "lumire"，缺省向后兼容，非法值严格拦截
  const withLumireEngine = makeSampleIndex();
  withLumireEngine.characters[0].stage.engine = "lumire";
  const parsedLumire = yuujinchou.parseYuujinchouIndex(withLumireEngine);
  assert.equal(parsedLumire.characters[0].stage.engine, "lumire");
  const lumireView = yuujinchou.toCharacterView(parsedLumire.characters[0], "zh", { useLocalLive2d: false });
  assert.equal(lumireView.stage.kind, "live2d");
  assert.equal(lumireView.stage.engine, "lumire");
  assert.equal(parsed.characters[0].stage.engine, undefined);

  const badEngine = makeSampleIndex();
  badEngine.characters[0].stage.engine = "unknown-engine";
  assert.throws(() => yuujinchou.parseYuujinchouIndex(badEngine), /engine/i);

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
  let lookupMode = "normal";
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
      lookupYuujinchouLockedForUnlock: async (slug) => {
        if (lookupMode === "error") return { status: "error", code: "network_error" };
        if (lookupMode === "unconfigured") return { status: "error", code: "source_unconfigured" };
        return slug === "locked-friend"
          ? { status: "locked", slug: "locked-friend", passwordHash: LOCK_HASH }
          : { status: "not_found" };
      },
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

    // B1-1: 并发 50 次错口令严防 TOCTOU 绕过 — 最多 10 次进入 scrypt 返回 wrong_password，其余 40 次立即 rate_limited
    yuujinchouAuth.resetYuujinchouAuthForTests();
    scryptCalls = 0;
    currentHeaders = new Headers({ "x-real-ip": "203.0.113.77" });
    const burst50 = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        unlockAction.unlockYuujinchouAction("locked-friend", `wrong-concurrent-${i}`),
      ),
    );
    const wrongCount = burst50.filter((r) => !r.ok && r.code === "wrong_password").length;
    const limitedCount = burst50.filter((r) => !r.ok && r.code === "rate_limited").length;
    assert.equal(wrongCount, 10, `并发 50 次错口令最多 10 次应为 wrong_password，实际 ${wrongCount}`);
    assert.equal(limitedCount, 40, `并发 50 次错口令其余 40 次必须被 rate_limited 拦截，实际 ${limitedCount}`);
    assert.equal(scryptCalls, 10, `并发 50 次错口令最多 10 次允许进入 scrypt，实际 ${scryptCalls}`);
    assert.ok(yuujinchouAuth.getYuujinchouAuthStatsForTests().peakConcurrentScrypt <= 2);

    // B1-2: 顺序 9 次错 + 第 10 次对，仍可成功解锁并清空失败记录
    yuujinchouAuth.resetYuujinchouAuthForTests();
    scryptCalls = 0;
    for (let i = 0; i < 9; i++) {
      const r = await unlockAction.unlockYuujinchouAction("locked-friend", `wrong-seq-${i}`);
      assert.deepEqual(plain(r), { ok: false, code: "wrong_password" });
    }
    const tenthOk = await unlockAction.unlockYuujinchouAction("locked-friend", LOCK_PASSWORD);
    assert.deepEqual(plain(tenthOk), { ok: true }, "9 次错后第 10 次正确口令必须成功解锁");
    assert.equal(yuujinchouAuth.checkUnlockRateLimit("203.0.113.77", "locked-friend").allowed, true);

    // B1-3: 数据源 error / source_unconfigured 必须退还预占名额，不锁正常访客
    yuujinchouAuth.resetYuujinchouAuthForTests();
    lookupMode = "error";
    for (let i = 0; i < 12; i++) {
      const errRes = await unlockAction.unlockYuujinchouAction("locked-friend", "any-pass");
      assert.deepEqual(plain(errRes), { ok: false, code: "error" });
    }
    lookupMode = "unconfigured";
    for (let i = 0; i < 5; i++) {
      const uncfgRes = await unlockAction.unlockYuujinchouAction("locked-friend", "any-pass");
      assert.deepEqual(plain(uncfgRes), { ok: false, code: "error" });
    }
    lookupMode = "normal";
    const afterErrorsOk = await unlockAction.unlockYuujinchouAction("locked-friend", LOCK_PASSWORD);
    assert.deepEqual(plain(afterErrorsOk), { ok: true }, "数据源抖动错误不得消耗正常访客的 10 次限流额度");

    // B1-4: 跨不同 slug 并发超过 MAX_CONCURRENT_SCRYPT(2) + MAX_SCRYPT_QUEUE(16) = 18 时立即拒绝并退还限流占位
    yuujinchouAuth.resetYuujinchouAuthForTests();
    scryptCalls = 0;
    const crossSlugSlugs = Array.from({ length: 30 }, (_, i) => `flood-slug-${i}`);
    const crossSlugBurst = await Promise.all(
      crossSlugSlugs.map((s) => unlockAction.unlockYuujinchouAction(s, "flood-pass")),
    );
    const busyCount = crossSlugBurst.filter((r) => !r.ok && r.code === "unlock_unavailable").length;
    const computedCount = crossSlugBurst.filter((r) => !r.ok && r.code === "wrong_password").length;
    assert.ok(busyCount >= 12, `30 路跨 slug 并发至少 12 路应因队列满立刻返回 unlock_unavailable，实际 ${busyCount}`);
    assert.ok(computedCount <= 18, `最多 2(并发)+16(队列)=18 路允许进入 scrypt，实际 ${computedCount}`);
    assert.equal(busyCount + computedCount, 30);
    // 被队列满拒绝的 slug 必须全部退还限流占位（rateLimitSize 严格等于实际进入计算的 computedCount）
    assert.equal(
      yuujinchouAuth.getYuujinchouAuthStatsForTests().rateLimitSize,
      computedCount,
      "队列满退回后被拒绝的 slug 不得残留限流占位",
    );

    console.log("PASS yuujinchou Y04a: schema, cross-slug isolation, 5-state data layer, async scrypt semaphore, 4096 rate-limit cap, prod secret gate, unlock action, character action & CommentRefreshContext");
  } finally {
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origCookieSecret === undefined) delete process.env.YUUJINCHOU_COOKIE_SECRET;
    else process.env.YUUJINCHOU_COOKIE_SECRET = origCookieSecret;
    if (origInternalKey === undefined) delete process.env.YOZORA_INTERNAL_KEY;
    else process.env.YOZORA_INTERNAL_KEY = origInternalKey;
  }
}

// 7. Y04b: 媒体代理（locked Cookie 强校验 + private, no-store / public immutable / 哈希篡改 503）
{
  const tempDir = mkdtempSync(path.join(tmpdir(), "yuu-media-"));
  const cacheDir = path.join(tempDir, "cache");
  const origCacheDir = process.env.YUUJINCHOU_MEDIA_CACHE_DIR;
  const origLocal = process.env.SHIN_FRIENDS_LOCAL_DIR;
  const pubBytes = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 pub-avatar");
  const lockBytes = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 locked-secret");
  const pubHash = createHash("sha256").update(pubBytes).digest("hex").slice(0, 16);
  const lockHash = createHash("sha256").update(lockBytes).digest("hex").slice(0, 16);
  const cookieJar = new Map();

  try {
    process.env.YUUJINCHOU_MEDIA_CACHE_DIR = cacheDir;
    process.env.SHIN_FRIENDS_LOCAL_DIR = tempDir;
    mkdirSync(path.join(tempDir, "friends", "assets", "kuon-shin"), { recursive: true });
    mkdirSync(path.join(tempDir, "friends", "assets", "locked-friend"), { recursive: true });
    writeFileSync(path.join(tempDir, "friends", "assets", "kuon-shin", "avatar.webp"), pubBytes);
    writeFileSync(path.join(tempDir, "friends", "assets", "locked-friend", "avatar.webp"), lockBytes);

    const mediaRoute = loadTs("../apps/web/app/api/yuujinchou/media/[...path]/route.ts", {
      "next/navigation": { unstable_rethrow: () => {} },
      "next/headers": { cookies: async () => ({ get: (name) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined) }) },
      "@/lib/yuujinchou": yuujinchou, "@/lib/yuujinchou-auth": yuujinchouAuth,
      "@/lib/yuujinchou-data": {
        lookupYuujinchouMediaWithConfig: async (relPath) => {
          const config = { mode: "local", dir: tempDir };
          if (relPath === "kuon-shin/avatar.webp") {
            return { media: { asset: { src: relPath, hash: pubHash, bytes: pubBytes.byteLength }, ownerSlug: "kuon-shin", visibility: "public" }, config };
          }
          if (relPath === "locked-friend/avatar.webp") {
            return { media: { asset: { src: relPath, hash: lockHash, bytes: lockBytes.byteLength }, ownerSlug: "locked-friend", visibility: "locked", passwordHash: LOCK_HASH }, config };
          }
          return { media: null, config };
        },
      },
    });

    const ctx = (segs) => ({ params: Promise.resolve({ path: segs }) });
    // 非法路径（.. / .svg）返回 400
    assert.equal((await mediaRoute.GET(new Request("http://localhost/api/yuujinchou/media/bad"), ctx(["..", "etc"]))).status, 400);
    assert.equal((await mediaRoute.GET(new Request("http://localhost/api/yuujinchou/media/a.svg"), ctx(["kuon-shin", "a.svg"]))).status, 400);

    // public 资产带匹配 ?v=<hash> 返回 200 + immutable（GET & HEAD 一致）
    const pubReq = (m) => new Request(`http://localhost/api/yuujinchou/media/kuon-shin/avatar.webp?v=${pubHash}`, { method: m });
    const pubGet = await mediaRoute.GET(pubReq("GET"), ctx(["kuon-shin", "avatar.webp"]));
    const pubHead = await mediaRoute.HEAD(pubReq("HEAD"), ctx(["kuon-shin", "avatar.webp"]));
    assert.equal(pubGet.status, 200);
    assert.equal(pubHead.status, 200);
    assert.equal(pubGet.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(pubHead.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(Buffer.from(await pubGet.arrayBuffer()).equals(pubBytes), true);
    assert.equal((await pubHead.arrayBuffer()).byteLength, 0);

    // locked 资产无 Cookie 返回 404 + private, no-store
    const lockReq = (m) => new Request(`http://localhost/api/yuujinchou/media/locked-friend/avatar.webp?v=${lockHash}`, { method: m });
    const deniedGet = await mediaRoute.GET(lockReq("GET"), ctx(["locked-friend", "avatar.webp"]));
    const deniedHead = await mediaRoute.HEAD(lockReq("HEAD"), ctx(["locked-friend", "avatar.webp"]));
    assert.equal(deniedGet.status, 404);
    assert.equal(deniedHead.status, 404);
    assert.equal(deniedGet.headers.get("cache-control"), "private, no-store");
    assert.equal(deniedHead.headers.get("cache-control"), "private, no-store");

    // locked 资产带有效 Cookie 返回 200 + 强制 private, no-store + Vary: Cookie（即使带 ?v= 也绝不 immutable）
    const cookieVal = yuujinchouAuth.signUnlockCookie("locked-friend", LOCK_HASH);
    assert.ok(cookieVal);
    cookieJar.set(yuujinchouAuth.yuujinchouCookieName("locked-friend"), cookieVal);
    const allowGet = await mediaRoute.GET(lockReq("GET"), ctx(["locked-friend", "avatar.webp"]));
    const allowHead = await mediaRoute.HEAD(lockReq("HEAD"), ctx(["locked-friend", "avatar.webp"]));
    assert.equal(allowGet.status, 200);
    assert.equal(allowHead.status, 200);
    assert.equal(allowGet.headers.get("cache-control"), "private, no-store");
    assert.equal(allowHead.headers.get("cache-control"), "private, no-store");
    assert.equal(allowGet.headers.get("vary"), "Cookie");
    assert.equal(Buffer.from(await allowGet.arrayBuffer()).equals(lockBytes), true);

    // 篡改文件触发哈希校验 503
    writeFileSync(path.join(tempDir, "friends", "assets", "kuon-shin", "avatar.webp"), Buffer.from("tampered"));
    const mismatchRes = await mediaRoute.GET(pubReq("GET"), ctx(["kuon-shin", "avatar.webp"]));
    assert.equal(mismatchRes.status, 503);

    // 远端 GitHub 模式：302 重定向拒绝 502 + 远端哈希不匹配 503（不污染磁盘缓存）
    let remoteStatus = 302;
    let remoteBody = pubBytes;
    const remoteRoute = loadTs("../apps/web/app/api/yuujinchou/media/[...path]/route.ts", {
      "next/navigation": { unstable_rethrow: () => {} },
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/yuujinchou": yuujinchou, "@/lib/yuujinchou-auth": yuujinchouAuth,
      "@/lib/yuujinchou-data": {
        lookupYuujinchouMediaWithConfig: async () => ({
          media: { asset: { src: "kuon-shin/avatar.webp", hash: pubHash, bytes: pubBytes.byteLength }, ownerSlug: "kuon-shin", visibility: "public" },
          config: { mode: "github", repo: "sin6626/shin-friends", ref: "main", token: "tok", webhookSecret: "" },
        }),
      },
    }, { fetch: async () => new Response(remoteStatus === 302 ? null : remoteBody, { status: remoteStatus }) });
    assert.equal((await remoteRoute.GET(pubReq("GET"), ctx(["kuon-shin", "avatar.webp"]))).status, 502);
    remoteStatus = 200;
    remoteBody = Buffer.from("corrupted-remote");
    assert.equal((await remoteRoute.GET(pubReq("GET"), ctx(["kuon-shin", "avatar.webp"]))).status, 503);
    remoteBody = pubBytes;
    const remoteOk = await remoteRoute.GET(pubReq("GET"), ctx(["kuon-shin", "avatar.webp"]));
    assert.equal(remoteOk.status, 200);
    assert.equal(Buffer.from(await remoteOk.arrayBuffer()).equals(pubBytes), true);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (origCacheDir === undefined) delete process.env.YUUJINCHOU_MEDIA_CACHE_DIR;
    else process.env.YUUJINCHOU_MEDIA_CACHE_DIR = origCacheDir;
    if (origLocal === undefined) delete process.env.SHIN_FRIENDS_LOCAL_DIR;
    else process.env.SHIN_FRIENDS_LOCAL_DIR = origLocal;
  }
}

// 8. Y04b: 本地 Live2D 代理（仅 local 模式放行 .json/.webp、realpath 防软链逃逸、生产模式一律 404）
{
  const tempDir = mkdtempSync(path.join(tmpdir(), "yuu-l2d-"));
  const origLocal = process.env.SHIN_FRIENDS_LOCAL_DIR;
  try {
    const l2dDir = path.join(tempDir, ".local-live2d", "kuon-shin", "v2");
    mkdirSync(l2dDir, { recursive: true });
    const rigJson = Buffer.from('{"version":2}');
    const texWebp = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 tex");
    writeFileSync(path.join(l2dDir, "rig.json"), rigJson);
    writeFileSync(path.join(l2dDir, "face.webp"), texWebp);
    writeFileSync(path.join(l2dDir, "note.txt"), "forbidden");
    const outsideFile = path.join(tempDir, "secret.json");
    writeFileSync(outsideFile, '{"secret":true}');
    symlinkSync(outsideFile, path.join(l2dDir, "escape.json"));

    const l2dRoute = loadTs("../apps/web/app/api/yuujinchou/local-live2d/[...path]/route.ts", {
      "next/navigation": { unstable_rethrow: () => {} },
    });
    const ctx = (segs) => ({ params: Promise.resolve({ path: segs }) });

    // 未设置 SHIN_FRIENDS_LOCAL_DIR（生产/GitHub 模式）-> 无条件 404 + no-store
    delete process.env.SHIN_FRIENDS_LOCAL_DIR;
    const prodRes = await l2dRoute.GET(new Request("http://localhost/api/yuujinchou/local-live2d/kuon-shin/v2/rig.json"), ctx(["kuon-shin", "v2", "rig.json"]));
    assert.equal(prodRes.status, 404);
    assert.equal(prodRes.headers.get("cache-control"), "no-store");

    // 本地模式放行 .json 与 .webp（GET & HEAD）
    process.env.SHIN_FRIENDS_LOCAL_DIR = tempDir;
    const jsonRes = await l2dRoute.GET(new Request("http://localhost/api/yuujinchou/local-live2d/kuon-shin/v2/rig.json"), ctx(["kuon-shin", "v2", "rig.json"]));
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(Buffer.from(await jsonRes.arrayBuffer()).equals(rigJson), true);

    const webpHead = await l2dRoute.HEAD(new Request("http://localhost/api/yuujinchou/local-live2d/kuon-shin/v2/face.webp", { method: "HEAD" }), ctx(["kuon-shin", "v2", "face.webp"]));
    assert.equal(webpHead.status, 200);
    assert.equal(webpHead.headers.get("content-type"), "image/webp");
    assert.equal(Number(webpHead.headers.get("content-length")), texWebp.byteLength);

    // 拒绝非 .json/.webp、目录穿越与软链逃逸
    assert.equal((await l2dRoute.GET(new Request("http://localhost/api/yuujinchou/local-live2d/kuon-shin/v2/note.txt"), ctx(["kuon-shin", "v2", "note.txt"]))).status, 400);
    assert.equal((await l2dRoute.GET(new Request("http://localhost/api/yuujinchou/local-live2d/.."), ctx(["..", "secret.json"]))).status, 400);
    assert.equal((await l2dRoute.GET(new Request("http://localhost/api/yuujinchou/local-live2d/kuon-shin/v2/escape.json"), ctx(["kuon-shin", "v2", "escape.json"]))).status, 404);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (origLocal === undefined) delete process.env.SHIN_FRIENDS_LOCAL_DIR;
    else process.env.SHIN_FRIENDS_LOCAL_DIR = origLocal;
  }
}

// 9. Y04b: Webhook 热刷新（/api/webhooks/yuujinchou 与 mix-space/route.ts 联动）
{
  const secret = "wh-secret-test-0123456789";
  let cacheInvalidates = 0;
  const revalidatedTags = [];
  const whRoute = loadTs("../apps/web/app/api/webhooks/yuujinchou/route.ts", {
    "next/cache": { revalidateTag: (...args) => revalidatedTags.push(args) },
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/yuujinchou-data": {
      resolveYuujinchouRuntimeConfig: async () => ({ mode: "github", repo: "sin6626/shin-friends", ref: "main", token: "tok", webhookSecret: secret }),
      invalidateYuujinchouCache: () => { cacheInvalidates += 1; },
    },
  });
  const sign = (raw) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  const pushBody = JSON.stringify({ ref: "refs/heads/main" });

  // 非法签名 -> 401
  const badSig = await whRoute.POST(new Request("http://localhost/api/webhooks/yuujinchou", {
    method: "POST",
    headers: { "x-github-event": "push", "x-hub-signature-256": "sha256=" + "0".repeat(64) },
    body: pushBody,
  }));
  assert.equal(badSig.status, 401);
  assert.equal(cacheInvalidates, 0);

  // 非目标分支 -> 200 revalidated: false
  const otherBranch = JSON.stringify({ ref: "refs/heads/dev" });
  const skipRes = await whRoute.POST(new Request("http://localhost/api/webhooks/yuujinchou", {
    method: "POST",
    headers: { "x-github-event": "push", "x-hub-signature-256": sign(otherBranch) },
    body: otherBranch,
  }));
  assert.equal(skipRes.status, 200);
  assert.deepEqual(await skipRes.json(), { event: "push", revalidated: false });
  assert.equal(cacheInvalidates, 0);

  // 合法签名 + refs/heads/main -> 200 + 失效缓存与 tag
  const okRes = await whRoute.POST(new Request("http://localhost/api/webhooks/yuujinchou", {
    method: "POST",
    headers: { "x-github-event": "push", "x-hub-signature-256": sign(pushBody) },
    body: pushBody,
  }));
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { event: "push", revalidated: true });
  assert.equal(cacheInvalidates, 1);
  assert.deepEqual(plain(revalidatedTags), [["yuujinchou", { expire: 0 }]]);
}

// 10. Y04b: Sitemap 严格仅收公开角色且异常吞错绝不 500
{
  const i18nConfig = loadTs("../apps/web/lib/i18n/config.ts");
  const contentUrls = loadTs("../apps/web/lib/content-urls.ts");
  let rosterMode = "ok";
  const sitemapMod = loadTs("../apps/web/app/sitemap.ts", {
    "@/lib/blog-data": { getSiteUrl: async () => "https://sin6626.me", getNavigationData: async () => ({ pageMeta: [] }), getCategories: async () => [], getTimeline: async () => [] },
    "@/lib/content-urls": contentUrls,
    "@/lib/i18n/config": i18nConfig,
    "@/lib/i18n/data": { getSiteLocales: async () => ["zh", "en"] },
    "@/lib/notebook-data": { isNotebookConfigured: async () => false },
    "@/lib/yuujinchou-data": {
      getPublicYuujinchouRoster: async () => {
        if (rosterMode === "throw") throw new Error("network boom");
        if (rosterMode === "error") return { status: "error", code: "network_error", roster: [] };
        return { status: "ok", roster: [{ slug: "kuon-shin", no: "01", name: "久遠真", avatarUrl: "/a.webp", accentColor: "#89a3b2", seal: "真", worldRole: "影身" }] };
      },
    },
  });
  const okUrls = (await sitemapMod.default()).map((e) => e.url);
  assert.ok(okUrls.includes("https://sin6626.me/yuujinchou") && okUrls.includes("https://sin6626.me/yuujinchou/kuon-shin") && okUrls.includes("https://sin6626.me/en/yuujinchou/kuon-shin"));
  assert.equal(okUrls.some((u) => u.includes("locked-friend") || u.includes("draft")), false);
  rosterMode = "throw";
  const fallbackUrls = (await sitemapMod.default()).map((e) => e.url);
  assert.ok(fallbackUrls.includes("https://sin6626.me/posts"));
  assert.equal(fallbackUrls.some((u) => u.includes("/yuujinchou")), false);
}

// 11. Y04b: OG 缓存键/路由与 Metadata 匿名隔离 + 中文基础词条核验
{
  const ogCacheMod = loadTs("../apps/web/lib/og-cache.ts");
  assert.equal(ogCacheMod.ogCacheKey(new URLSearchParams("type=yuujinchou"), "zh"), JSON.stringify(["zh", "yuujinchou"]));
  assert.equal(ogCacheMod.ogCacheKey(new URLSearchParams("type=yuujinchou&slug=kuon-shin&utm=1"), "zh"), JSON.stringify(["zh", "yuujinchou", "kuon-shin"]));
  assert.equal(ogCacheMod.ogCacheKey(new URLSearchParams("type=yuujinchou&slug=../bad"), "zh"), null);

  const msgMod = loadTs("../apps/web/lib/i18n/msg.ts");
  const zhMod = loadTs("../apps/web/lib/i18n/messages/zh.ts", { "../msg": msgMod });
  assert.equal(zhMod.default.nav.moreLinks.yuujinchou.label, "友人帐");
  assert.equal(zhMod.default.nav.moreLinks.yuujinchou.note, "一路同行的人");
  assert.equal(typeof zhMod.default.yuujinchou.sealSubmit, "string");
  for (const id of ["calm_truth", "curious", "focused", "startled", "sleepy"]) {
    const entry = zhMod.default.yuujinchou.expressions?.[id];
    assert.equal(typeof entry?.short, "string", `zh.yuujinchou.expressions.${id}.short 必须存在`);
    assert.equal(typeof entry?.label, "string", `zh.yuujinchou.expressions.${id}.label 必须存在`);
    assert.ok(entry.short.trim().length > 0 && entry.label.trim().length > 0);
  }

  const i18nConfig = loadTs("../apps/web/lib/i18n/config.ts");
  const sampleParsed = yuujinchou.parseYuujinchouIndex(makeSampleIndex());
  const pubView = yuujinchou.toCharacterView(sampleParsed.characters[0], "zh", { useLocalLive2d: false });
  let renderCalls = 0;
  class FakeImageResponse {
    constructor(el) { renderCalls += 1; this.buf = Buffer.from(`OG:${el.props.cover.title}:${el.props.cover.caption}`); }
    async arrayBuffer() { return this.buf.buffer.slice(this.buf.byteOffset, this.buf.byteOffset + this.buf.byteLength); }
  }
  const ogRoute = loadTs("../apps/web/app/api/og/route.tsx", {
    "next/og": { ImageResponse: FakeImageResponse },
    "@/components/share-cover": { __esModule: true, default: (p) => p },
    "@/lib/blog-data": { siteName: "Yozora", getArticleTranslation: async () => null, getOwner: async () => ({ name: "Sin", avatar: "" }), getPage: async () => null, getPost: async () => null, getPublicNote: async () => null, getSiteDescription: async () => ({ text: "desc" }), getSiteSettings: async () => ({ name: "Yozora" }) },
    "@/lib/yuujinchou-data": { getPublicYuujinchouCharacter: async (slug) => (slug === "kuon-shin" ? pubView : null) },
    "@/lib/date": { formatDate: () => "2026-12-16" },
    "@/lib/i18n/config": i18nConfig,
    "@/lib/i18n/data": { getI18nBundle: async () => ({ messages: {} }) },
    "@/lib/i18n/messages": { zh: zhMod.default },
    "@/lib/i18n/msg": msgMod,
    "@/lib/og": { loadCoverFont: async () => Buffer.from("f"), loadImage: async () => null, ogSize: { width: 1200, height: 630 } },
    "@/lib/og-cache": ogCacheMod,
  }, {}, true);

  const ogReq = (p) => ({ nextUrl: new URL(`https://sin6626.me${p}`), headers: new Headers() });
  const ogIdx = await ogRoute.GET(ogReq("/api/og?v=2&type=yuujinchou"));
  assert.equal(ogIdx.status, 200);
  assert.match(Buffer.from(await ogIdx.arrayBuffer()).toString("utf8"), /友人帐/);
  const ogPub = await ogRoute.GET(ogReq("/api/og?v=2&type=yuujinchou&slug=kuon-shin"));
  const ogPubHead = await ogRoute.HEAD(ogReq("/api/og?v=2&type=yuujinchou&slug=kuon-shin"));
  assert.equal(ogPub.status, 200);
  assert.equal(ogPubHead.status, 200);
  assert.match(Buffer.from(await ogPub.arrayBuffer()).toString("utf8"), /久遠 真/);
  const ogLocked = await ogRoute.GET(ogReq("/api/og?v=2&type=yuujinchou&slug=locked-friend"));
  const ogLockedHead = await ogRoute.HEAD(ogReq("/api/og?v=2&type=yuujinchou&slug=locked-friend"));
  assert.equal(ogLocked.status, 404);
  assert.equal(ogLockedHead.status, 404);
  assert.equal(ogLocked.headers.get("cache-control"), "no-store");
  assert.equal(renderCalls, 2, "locked 角色绝不触发 OG 渲染");

  // page-metadata.ts: public 返回角色标题与 OG 图；locked 固定匿名「友人帐」+ noindex + 无 OG 图（不读 Cookie）
  const metaMod = loadTs("../apps/web/lib/page-metadata.ts", {
    "server-only": {}, "next/navigation": { unstable_rethrow: () => {} },
    "./content-urls": loadTs("../apps/web/lib/content-urls.ts"),
    "./blog-data": { siteName: "Yozora", siteDescription: "desc", getArticleTranslation: async () => null, getCategories: async () => [], getNote: async () => null, getPage: async () => null, getPost: async () => null, getSiteDescription: async () => ({ text: "desc" }), getSiteSettings: async () => ({ name: "Yozora" }) },
    "./yuujinchou-data": {
      getPublicYuujinchouCharacter: async (slug) => (slug === "kuon-shin" ? pubView : null),
      lookupYuujinchouLockedForUnlock: async (slug) => (slug === "locked-friend" ? { status: "locked", slug: "locked-friend", passwordHash: LOCK_HASH } : { status: "not_found" }),
    },
    "./i18n/config": i18nConfig, "./excerpt": { excerpt: (s) => s ?? "" }, "./og": { ogSize: { width: 1200, height: 630 } },
    "./i18n/server": { getLocale: async () => "zh", getT: async () => zhMod.default },
  });
  const idxMeta = await metaMod.yuujinchouIndexMetadata();
  assert.equal(idxMeta.title, "友人帐");
  assert.ok(idxMeta.openGraph?.images?.[0]?.url.includes("type=yuujinchou"));
  const pubMeta = await metaMod.yuujinchouCharacterMetadata(Promise.resolve({ slug: "kuon-shin" }));
  assert.equal(pubMeta.title, "久遠 真");
  assert.ok(pubMeta.openGraph?.images?.[0]?.url.includes("slug=kuon-shin"));
  const lockMeta = await metaMod.yuujinchouCharacterMetadata(Promise.resolve({ slug: "locked-friend" }));
  assert.equal(lockMeta.title, "友人帐");
  assert.equal(lockMeta.description, "");
  assert.deepEqual(plain(lockMeta.robots), { index: false, follow: false });
  assert.deepEqual(plain(lockMeta.openGraph?.images), [], "locked 角色绝不生成角色 OG 图");
  assert.deepEqual(plain(lockMeta.twitter?.images), [], "locked 角色绝不生成 Twitter 卡片图");
}

console.log("PASS yuujinchou Y04a + Y04b: all data, auth, media proxy, local live2d proxy, webhook, sitemap, OG, metadata & zh i18n checks passed");
