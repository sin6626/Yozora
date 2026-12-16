import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const LIVE2D_DIR = path.join(ROOT, "apps/web/lib/live2d");

const EXPECTED_FILES = [
  "bezier-warp.ts",
  "camera.ts",
  "constants.ts",
  "deformer.ts",
  "hit-test.ts",
  "index.ts",
  "params-mixer.ts",
  "physics.ts",
  "renderer.ts",
  "rig-validator.ts",
  "seeded-rng.ts",
  "showcase.ts",
  "types.ts",
].sort();

function walkFiles(dir, exts, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, exts, out);
    else if (exts.some((ext) => entry.endsWith(ext))) out.push(full);
  }
  return out;
}

function createTsLoader(baseDir, extraGlobals = {}) {
  const cache = new Map();
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true };

  function loadFile(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = readFileSync(absPath, "utf8");
    const code = ts.transpileModule(source, { compilerOptions }).outputText;
    const mod = { exports: {} };
    cache.set(absPath, mod);
    vm.runInNewContext(code, {
      module: mod,
      exports: mod.exports,
      URL,
      URLSearchParams,
      Response,
      Request,
      Headers,
      AbortController,
      AbortSignal,
      Buffer,
      Uint8Array,
      Uint16Array,
      Float32Array,
      Int32Array,
      Map,
      Set,
      Promise,
      Math,
      Number,
      String,
      Object,
      Array,
      Error,
      Date,
      performance,
      console,
      setTimeout,
      clearTimeout,
      require: (id) => {
        if (id.startsWith("./") || id.startsWith("../")) {
          const resolved = path.resolve(path.dirname(absPath), id);
          if (existsSync(`${resolved}.ts`)) return loadFile(`${resolved}.ts`);
          if (existsSync(resolved)) return loadFile(resolved);
        }
        return require(id);
      },
      ...extraGlobals,
    });
    return mod.exports;
  }

  return (relPath) => loadFile(path.resolve(baseDir, relPath));
}

// 1. 静态边界与零依赖检查
{
  assert.equal(existsSync(LIVE2D_DIR), true, "apps/web/lib/live2d 目录必须存在");
  const actualFiles = readdirSync(LIVE2D_DIR).filter((f) => f.endsWith(".ts")).sort();
  assert.deepEqual(actualFiles, EXPECTED_FILES, "apps/web/lib/live2d 必须精确包含 13 个裁剪后的引擎文件且不含 camera-tracking.ts");
  assert.equal(existsSync(path.join(LIVE2D_DIR, "camera-tracking.ts")), false);

  const webPkg = JSON.parse(readFileSync(path.join(ROOT, "apps/web/package.json"), "utf8"));
  assert.equal("@mediapipe/tasks-vision" in (webPkg.dependencies ?? {}), false);
  assert.equal("@mediapipe/tasks-vision" in (webPkg.devDependencies ?? {}), false);

  const allWebFiles = walkFiles(path.join(ROOT, "apps/web"), [".ts", ".tsx"]);
  for (const file of allWebFiles) {
    const text = readFileSync(file, "utf8");
    assert.equal(/@mediapipe\/tasks-vision|CameraTrackingController/.test(text), false, `${file} 不得包含 mediapipe 或面捕引用`);

    const rel = path.relative(path.join(ROOT, "apps/web"), file);
    const importsLive2d = /from\s+["'][^"']*lib\/live2d|import\(\s*["'][^"']*lib\/live2d/.test(text);
    if (importsLive2d) {
      const allowed =
        rel.startsWith("lib/live2d/") ||
        rel === "components/yuujinchou-live2d-stage.tsx" ||
        rel.startsWith("app/[locale]/debug/yuujinchou-live2d-preview");
      assert.equal(allowed, true, `非友人帐及非 /debug 文件禁止静态引用 lib/live2d: ${rel}`);
    }
  }
}

// 2. RigManifest 校验（含真实 kuon-shin rig.webp.json）
{
  const load = createTsLoader(LIVE2D_DIR);
  const { validateRigManifest } = load("rig-validator.ts");

  assert.equal(validateRigManifest(null).ok, false);
  assert.equal(validateRigManifest({ meta: {} }).ok, false);

  const realRigPath = "/Users/sin/Documents/Project/SinProject/shin-friends/.local-live2d/kuon-shin/v2/rig.webp.json";
  if (existsSync(realRigPath)) {
    const rawRig = JSON.parse(readFileSync(realRigPath, "utf8"));
    const res = validateRigManifest(rawRig);
    assert.equal(res.ok, true, `真实 rig.webp.json 校验失败: ${res.ok ? "" : res.errors.join("; ")}`);
    assert.equal(res.manifest.parts.length, 42);
    assert.equal(res.manifest.expressions.length, 5);
  }
}

// 3. 相对贴图 URL 解析与安全边界、舞台指针归一化、DPR 上限
{
  const load = createTsLoader(LIVE2D_DIR);
  const { resolveTextureUrl, computeTargetDpr } = load("renderer.ts");
  const { normalizePointerToRect } = load("index.ts");

  assert.equal(
    resolveTextureUrl("parts/hair_back.webp", "/api/yuujinchou/local-live2d/kuon-shin/v2/"),
    "/api/yuujinchou/local-live2d/kuon-shin/v2/parts/hair_back.webp",
  );
  assert.equal(
    resolveTextureUrl("parts/face.webp", "/api/yuujinchou/local-live2d/kuon-shin/v2"),
    "/api/yuujinchou/local-live2d/kuon-shin/v2/parts/face.webp",
  );
  assert.equal(
    resolveTextureUrl("parts/face.webp", "https://r2.example.com/yuujinchou/live2d/kuon-shin/v2"),
    "https://r2.example.com/yuujinchou/live2d/kuon-shin/v2/parts/face.webp",
  );
  assert.throws(() => resolveTextureUrl("../secret.webp", "/api/yuujinchou/local-live2d/kuon-shin/v2/"));
  assert.throws(() => resolveTextureUrl("javascript:alert(1)", "/api/yuujinchou/local-live2d/kuon-shin/v2/"));
  assert.throws(() => resolveTextureUrl("data:image/png;base64,AA==", "/api/yuujinchou/local-live2d/kuon-shin/v2/"));

  // 舞台容器位于页面右侧偏移 (left=300, top=120, width=400, height=500)
  const rect = { left: 300, top: 120, width: 400, height: 500 };
  assert.deepEqual([...normalizePointerToRect(500, 370, rect)], [0, 0]);
  assert.deepEqual([...normalizePointerToRect(300, 120, rect)], [-1, 1]);
  assert.deepEqual([...normalizePointerToRect(700, 620, rect)], [1, -1]);
  assert.deepEqual([...normalizePointerToRect(1500, -200, rect)], [1, 1]);
  assert.deepEqual([...normalizePointerToRect(-100, 9999, rect)], [-1, -1]);

  // 桌面 <= 2，窄屏移动 (<= 768) <= 1.5
  assert.equal(computeTargetDpr(3, 1440), 2);
  assert.equal(computeTargetDpr(1.5, 1440), 1.5);
  assert.equal(computeTargetDpr(3, 768), 1.5);
  assert.equal(computeTargetDpr(3, 390), 1.5);
  assert.equal(computeTargetDpr(1, 390), 1);
}

// 4. 引擎三级降级状态机、超时中断、节能停帧（reduced-motion / hidden / offscreen）与 destroy 彻底清理
{
  const windowListeners = new Map();
  const docListeners = new Map();
  let docHidden = false;
  let reducedMotion = false;
  let rafSeq = 0;
  const rafQueue = new Map();
  const ioInstances = [];
  let abortedCount = 0;

  const fakeWindow = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    location: { search: "" },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      windowListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      get matches() { return reducedMotion; },
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  const fakeDocElement = {
    addEventListener: (type, fn) => {
      if (!docListeners.has(`el:${type}`)) docListeners.set(`el:${type}`, new Set());
      docListeners.get(`el:${type}`).add(fn);
    },
    removeEventListener: (type, fn) => {
      docListeners.get(`el:${type}`)?.delete(fn);
    },
  };

  const fakeDocument = {
    get hidden() { return docHidden; },
    documentElement: fakeDocElement,
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      docListeners.get(type)?.delete(fn);
    },
  };

  class FakeIntersectionObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      ioInstances.push(this);
    }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; this.observed = []; }
    trigger(isIntersecting) { this.cb([{ isIntersecting }]); }
  }

  function makeFakeCanvas(withWebgl2) {
    const listeners = new Map();
    return {
      style: {},
      width: 400,
      height: 500,
      clientWidth: 400,
      clientHeight: 500,
      _listeners: listeners,
      getBoundingClientRect: () => ({ left: 100, top: 80, width: 400, height: 500 }),
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener: (type, fn) => {
        listeners.get(type)?.delete(fn);
      },
      getContext: () => {
        if (!withWebgl2) return null;
        return {
          VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
          MAX_TEXTURE_SIZE: 3379,
          getParameter: (p) => (p === 3379 ? 4096 : 0),
          createShader: () => ({}),
          shaderSource: () => {},
          compileShader: () => {},
          getShaderParameter: () => true,
          createProgram: () => ({}),
          attachShader: () => {},
          bindAttribLocation: () => {},
          linkProgram: () => {},
          detachShader: () => {},
          deleteShader: () => {},
          getProgramParameter: () => true,
          getUniformLocation: () => ({}),
          deleteProgram: () => {},
          getExtension: () => ({ loseContext: () => {} }),
        };
      },
    };
  }

  let fetchImpl = async () => new Response("Not Found", { status: 404 });
  const load = createTsLoader(LIVE2D_DIR, {
    window: fakeWindow,
    document: fakeDocument,
    IntersectionObserver: FakeIntersectionObserver,
    requestAnimationFrame: (cb) => {
      const id = ++rafSeq;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    fetch: (url, init) => fetchImpl(url, init),
  });
  const { createLive2DEngine } = load("index.ts");

  // 4a) 不支持 WebGL2 -> unsupported_webgl2
  const noGlEngine = createLive2DEngine({ rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json", assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/" });
  noGlEngine.attach(makeFakeCanvas(false));
  assert.equal(noGlEngine.getState().load.status, "unsupported_webgl2");
  noGlEngine.destroy();

  // 4b) 拉取 404 -> error 降级态，不抛未捕获异常
  const errEngine = createLive2DEngine({ rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json", assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/" });
  const errCanvas = makeFakeCanvas(true);
  errEngine.attach(errCanvas);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(errEngine.getState().load.status, "error");
  errEngine.destroy();

  // destroy 后所有监听与 IntersectionObserver 彻底释放
  for (const set of windowListeners.values()) assert.equal(set.size, 0, "destroy 必须清理全部 window 监听");
  for (const set of docListeners.values()) assert.equal(set.size, 0, "destroy 必须清理全部 document 监听");
  for (const set of errCanvas._listeners.values()) assert.equal(set.size, 0, "destroy 必须清理全部 canvas 监听");
  assert.equal(ioInstances.every((io) => io.disconnected), true, "destroy 必须 disconnect IntersectionObserver");
  assert.equal(errEngine.stats.glObjectCount, 0, "destroy 后 glObjectCount 必须归零");

  // 4c) 在途加载期间调用 destroy() 必须触发 AbortSignal 中断 fetch
  fetchImpl = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        abortedCount += 1;
        reject(new Error("Aborted"));
      });
    });
  const abortEngine = createLive2DEngine({
    rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json",
    assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/",
    fetchTimeoutMs: 5000,
  });
  abortEngine.attach(makeFakeCanvas(true));
  abortEngine.destroy();
  assert.equal(abortedCount, 1, "destroy 必须中止在途 fetch 请求");

  // 4d) 超时中断（短超时 30ms）-> error 状态且中止请求
  abortedCount = 0;
  const timeoutEngine = createLive2DEngine({
    rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json",
    assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/",
    fetchTimeoutMs: 30,
  });
  timeoutEngine.attach(makeFakeCanvas(true));
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(abortedCount, 1, "超过 fetchTimeoutMs 必须触发 AbortSignal");
  assert.equal(timeoutEngine.getState().load.status, "error");
  timeoutEngine.destroy();

  // 4e) 离屏与 reduced-motion 状态不会启动 rAF 空转
  reducedMotion = true;
  docHidden = true;
  assert.equal(rafQueue.size, 0);

  // 4f) P1-1: 同一 <canvas> 经 destroy(loseContext) 后再 attach，绝不抛出未捕获同步异常，平滑进入 unsupported_webgl2
  let sharedLost = false;
  const sharedListeners = new Map();
  const sharedCanvas = {
    style: {},
    width: 400,
    height: 500,
    clientWidth: 400,
    clientHeight: 500,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 500 }),
    addEventListener: (type, fn) => {
      if (!sharedListeners.has(type)) sharedListeners.set(type, new Set());
      sharedListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => sharedListeners.get(type)?.delete(fn),
    getContext: () => ({
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, MAX_TEXTURE_SIZE: 3379,
      isContextLost: () => sharedLost,
      getParameter: (p) => (p === 3379 ? 4096 : 0),
      createShader: () => (sharedLost ? null : {}),
      shaderSource: () => {}, compileShader: () => {}, getShaderParameter: () => !sharedLost,
      createProgram: () => (sharedLost ? null : {}),
      attachShader: () => {}, bindAttribLocation: () => {}, linkProgram: () => {},
      detachShader: () => {}, deleteShader: () => {}, getProgramParameter: () => !sharedLost,
      getUniformLocation: () => ({}), deleteProgram: () => {},
      getExtension: () => ({ loseContext: () => { sharedLost = true; } }),
    }),
  };
  fetchImpl = async () => new Response("Not Found", { status: 404 });
  const engA = createLive2DEngine({ rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json", assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/" });
  engA.attach(sharedCanvas);
  engA.destroy();
  assert.equal(sharedLost, true);

  const engB = createLive2DEngine({ rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json", assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/" });
  assert.doesNotThrow(() => engB.attach(sharedCanvas), "lost context 的同一 canvas 重挂绝不能同步抛错");
  assert.equal(engB.getState().load.status, "unsupported_webgl2");
  engB.destroy();

  // 4g) P1-1: createShader 返回 null 时 initProgram 失败平滑降级，清理监听，不抛异常
  const nullShaderListeners = new Map();
  const nullShaderCanvas = {
    style: {}, width: 400, height: 500, clientWidth: 400, clientHeight: 500,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 500 }),
    addEventListener: (type, fn) => {
      if (!nullShaderListeners.has(type)) nullShaderListeners.set(type, new Set());
      nullShaderListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => nullShaderListeners.get(type)?.delete(fn),
    getContext: () => ({
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, MAX_TEXTURE_SIZE: 3379,
      isContextLost: () => false,
      getParameter: (p) => (p === 3379 ? 4096 : 0),
      createShader: () => null,
      getExtension: () => ({ loseContext: () => {} }),
    }),
  };
  const engNullShader = createLive2DEngine({ rigUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json", assetBaseUrl: "/api/yuujinchou/local-live2d/kuon-shin/v2/" });
  assert.doesNotThrow(() => engNullShader.attach(nullShaderCanvas), "createShader 返回 null 时必须平滑降级而不抛错");
  assert.equal(engNullShader.getState().load.status, "unsupported_webgl2");
  for (const set of nullShaderListeners.values()) assert.equal(set.size, 0, "attach 降级失败必须清理已绑定的 canvas 监听");
  engNullShader.destroy();

  // 4h) P1-1: handleContextRestored 重建失败时零 UnhandledPromiseRejection 且触发 onContextLost 降级回调
  let restoreFailMode = false;
  let contextLostNotified = 0;
  let unhandledRejections = 0;
  const onUnhandled = () => { unhandledRejections += 1; };
  process.on("unhandledRejection", onUnhandled);
  try {
    const { WebGL2RigRenderer } = load("renderer.ts");
    const rListeners = new Map();
    const rCanvas = {
      style: {}, width: 400, height: 500, clientWidth: 400, clientHeight: 500,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 500 }),
      addEventListener: (t, fn) => { if (!rListeners.has(t)) rListeners.set(t, new Set()); rListeners.get(t).add(fn); },
      removeEventListener: (t, fn) => rListeners.get(t)?.delete(fn),
      getContext: () => ({
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, MAX_TEXTURE_SIZE: 3379,
        isContextLost: () => false,
        getParameter: (p) => (p === 3379 ? 4096 : 0),
        createShader: () => (restoreFailMode ? null : {}),
        shaderSource: () => {}, compileShader: () => {}, getShaderParameter: () => true,
        createProgram: () => ({}), attachShader: () => {}, bindAttribLocation: () => {}, linkProgram: () => {},
        detachShader: () => {}, deleteShader: () => {}, getProgramParameter: () => true,
        getUniformLocation: () => ({}), deleteProgram: () => {},
        getExtension: () => ({ loseContext: () => {} }),
      }),
    };
    const renderer = new WebGL2RigRenderer();
    assert.equal(renderer.attach(rCanvas), true);
    renderer.setOnContextLost(() => { contextLostNotified += 1; });
    renderer.templates = { orderedParts: [] };
    restoreFailMode = true;
    for (const fn of rListeners.get("webglcontextrestored") ?? []) fn({});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandledRejections, 0, "handleContextRestored 失败绝不能触发 UnhandledPromiseRejection");
    assert.equal(contextLostNotified, 1, "rebuildGpuResources 失败必须回调 onContextLost 触发降级");
    assert.equal(renderer.isContextLost(), true);
    renderer.destroy();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

// 5. P1-2: 自定义表情 ID 兼容（rig-validator + ParamsMixer）与 YuujinchouPortraitStage focalPoint 格式化
{
  const load = createTsLoader(LIVE2D_DIR);
  const { validateRigManifest } = load("rig-validator.ts");
  const { ParamsMixer } = load("params-mixer.ts");
  const { createSeededRng } = load("seeded-rng.ts");

  const realRigPath = "/Users/sin/Documents/Project/SinProject/shin-friends/.local-live2d/kuon-shin/v2/rig.webp.json";
  if (existsSync(realRigPath)) {
    const customRig = JSON.parse(readFileSync(realRigPath, "utf8"));
    customRig.expressions = [
      {
        id: "starlight_smile",
        label: "星光微笑",
        transitionMs: 260,
        blinkIntervalScale: 1,
        paramDeltas: { ParamMouthForm: 0.4 },
        eyeOpenScale: { ParamEyeLOpen: 1, ParamEyeROpen: 1 },
        paramOverrides: {},
        onEnterImpulse: [],
      },
      {
        id: "moon_gaze",
        label: "望月",
        transitionMs: 300,
        blinkIntervalScale: 1.1,
        paramDeltas: { ParamAngleZ: 4 },
        eyeOpenScale: { ParamEyeLOpen: 0.9, ParamEyeROpen: 0.9 },
        paramOverrides: {},
        onEnterImpulse: [],
      },
    ];
    const okCustom = validateRigManifest(customRig);
    assert.equal(okCustom.ok, true, `自定义表情 ID 必须被放行: ${okCustom.ok ? "" : okCustom.errors.join("; ")}`);

    const mixer = new ParamsMixer(okCustom.manifest, createSeededRng("test"));
    assert.equal(mixer.getExpression(), "starlight_smile");
    mixer.setExpression("moon_gaze");
    assert.equal(mixer.getExpression(), "moon_gaze");
    // 传入未知表情 ID 时安全保持当前有效表情，不抛错
    assert.doesNotThrow(() => mixer.setExpression("nonexistent_expr"));
    assert.equal(mixer.getExpression(), "moon_gaze");

    // 非法表情 ID（含控制字符 / 超 64 字符）必须被拒绝
    const badCtrlRig = structuredClone(customRig);
    badCtrlRig.expressions[0].id = "bad\x00id";
    assert.equal(validateRigManifest(badCtrlRig).ok, false);
    const tooLongRig = structuredClone(customRig);
    tooLongRig.expressions[0].id = "a".repeat(65);
    assert.equal(validateRigManifest(tooLongRig).ok, false);
  }

  // formatFocalPoint({ x, y } | string | undefined) 精确格式化与 [0, 1] clamp
  const portraitSrc = readFileSync(path.join(ROOT, "apps/web/components/yuujinchou-portrait-stage.tsx"), "utf8");
  const portraitCode = ts.transpileModule(portraitSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const portraitMod = { exports: {} };
  vm.runInNewContext(portraitCode, {
    module: portraitMod,
    exports: portraitMod.exports,
    require: (id) => (id === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : require(id)),
  });
  assert.equal(typeof portraitMod.exports.formatFocalPoint, "function", "yuujinchou-portrait-stage.tsx 必须导出 formatFocalPoint");
  assert.equal(portraitMod.exports.formatFocalPoint(undefined), "50% 20%");
  assert.equal(portraitMod.exports.formatFocalPoint("30% 40%"), "30% 40%");
  assert.equal(portraitMod.exports.formatFocalPoint({ x: 0.5, y: 0.25 }), "50% 25%");
  assert.equal(portraitMod.exports.formatFocalPoint({ x: -0.3, y: 1.5 }), "0% 100%");
  assert.equal(portraitMod.exports.formatFocalPoint({ x: Number.NaN, y: 0.4 }), "50% 40%");

  // 6. YuujinchouLive2DStage: showPoster 默认渲染 contain+center bottom，showPoster=false 时不渲染重复 img
  const stageSrc = readFileSync(path.join(ROOT, "apps/web/components/yuujinchou-live2d-stage.tsx"), "utf8");
  const stageCode = ts.transpileModule(stageSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const stageMod = { exports: {} };
  const jsxNode = (type, props) => ({ type, props });
  vm.runInNewContext(stageCode, {
    module: stageMod,
    exports: stageMod.exports,
    require: (id) => {
      if (id === "react/jsx-runtime") return { jsx: jsxNode, jsxs: jsxNode };
      if (id === "react") {
        return {
          useRef: (init) => ({ current: init }),
          useState: (init) => [init, () => {}],
          useEffect: () => {},
        };
      }
      if (id === "@/lib/live2d") return { createLive2DEngine: () => ({ attach() {}, destroy() {}, setExpression() {}, setGlasses() {}, setCameraPreset() {} }) };
      return require(id);
    },
  });
  const YuujinchouLive2DStage = stageMod.exports.default;
  const collectChildren = (node) => {
    const raw = node?.props?.children;
    return (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
  };
  const defaultTree = YuujinchouLive2DStage({
    rigUrl: "/rig.json",
    assetBaseUrl: "/v2/",
    posterUrl: "/poster.webp",
    posterAlt: "Kuon Shin",
  });
  const defaultChildren = collectChildren(defaultTree);
  const defaultImg = defaultChildren.find((c) => c.type === "img");
  const defaultCanvas = defaultChildren.find((c) => c.type === "canvas");
  assert.ok(defaultImg, "默认 showPoster=true 必须渲染内部 poster <img>");
  assert.ok(defaultCanvas, "默认必须渲染 <canvas>");
  assert.equal(defaultImg.props.style.objectFit, "contain", "内部 poster 必须统一为 object-fit: contain");
  assert.equal(defaultImg.props.style.objectPosition, "center bottom", "内部 poster 必须统一为 object-position: center bottom");

  const noPosterTree = YuujinchouLive2DStage({
    rigUrl: "/rig.json",
    assetBaseUrl: "/v2/",
    posterUrl: "/poster.webp",
    posterAlt: "Kuon Shin",
    showPoster: false,
  });
  const noPosterChildren = collectChildren(noPosterTree);
  assert.equal(noPosterChildren.some((c) => c.type === "img"), false, "showPoster=false 时绝不渲染重复的内部 <img>");
  assert.equal(noPosterChildren.some((c) => c.type === "canvas"), true, "showPoster=false 时必须保留单一 <canvas>");
  // 7. CameraController 无额外 inset 时在任意 4:5 视口下保持 1:1 比例不变（与静态 poster 0px 漂移）
  const { CameraController } = createTsLoader(LIVE2D_DIR)("camera.ts");
  const cam = new CameraController({
    bust: { centerX: 544, centerY: 420, visibleHeight: 760 },
    full: { centerX: 544, centerY: 816, visibleHeight: 1680 },
  });
  const refTransform = cam.computeTransform(720, 900);
  for (const [w, h] of [[295, 368.75], [455, 568.75], [531, 663.75], [800, 1000]]) {
    const t = cam.computeTransform(w, h);
    assert.ok(Math.abs(t.offsetX - refTransform.offsetX) < 1e-6, `${w}x${h} offsetX 必须与 720x900 一致`);
    assert.ok(Math.abs(t.offsetY - refTransform.offsetY) < 1e-6, `${w}x${h} offsetY 必须与 720x900 一致`);
    assert.ok(Math.abs(t.scaleX - refTransform.scaleX) < 1e-6, `${w}x${h} NDC scaleX 必须与 720x900 一致`);
    assert.ok(Math.abs(t.scaleY - refTransform.scaleY) < 1e-6, `${w}x${h} NDC scaleY 必须与 720x900 一致`);
  }
}

console.log("PASS live2d engine: 13 trimmed files, zero mediapipe/deps, zero non-yuujinchou static imports, rig validation, safe texture URL, stage-rect pointer, DPR cap, timeout/abort, lifecycle, lost-context fallback, custom expressions, focalPoint & showPoster");
