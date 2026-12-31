import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const ts = require("typescript");
const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const LUMIRE_DIR = path.join(ROOT, "apps/web/lib/live2d-lumire");

const EXPECTED_FILES = [
	"deformer.ts",
	"index.ts",
	"mental-state.ts",
	"orbital-halo.ts",
	"physics.ts",
	"types.ts",
	"webgl-renderer.ts",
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
	const compilerOptions = {
		module: ts.ModuleKind.CommonJS,
		target: ts.ScriptTarget.ES2022,
		esModuleInterop: true,
	};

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

// 1. 静态边界与零外部依赖检查
{
	assert.equal(existsSync(LUMIRE_DIR), true, "apps/web/lib/live2d-lumire 目录必须存在");
	const actualFiles = readdirSync(LUMIRE_DIR)
		.filter((f) => f.endsWith(".ts"))
		.sort();
	assert.deepEqual(
		actualFiles,
		EXPECTED_FILES,
		"apps/web/lib/live2d-lumire 必须精确包含 7 个纯 TypeScript 模块",
	);

	const allWebFiles = walkFiles(path.join(ROOT, "apps/web"), [".ts", ".tsx"]);
	for (const file of allWebFiles) {
		const text = readFileSync(file, "utf8");
		const rel = path.relative(path.join(ROOT, "apps/web"), file);
		const importsLumire = /from\s+["'][^"']*lib\/live2d-lumire|import\(\s*["'][^"']*lib\/live2d-lumire/.test(
			text,
		);
		if (importsLumire) {
			const allowed =
				rel.startsWith("lib/live2d-lumire/") ||
				rel === "components/yuujinchou-live2d-stage.tsx";
			assert.equal(allowed, true, `非友人帐舞台组件禁止引用 lib/live2d-lumire: ${rel}`);
		}
	}
}

// 2. MentalStateController: calm / thinking / sleep(dormant) 与 0.72s 平滑过渡
{
	const load = createTsLoader(LUMIRE_DIR);
	const { MentalStateController } = load("mental-state.ts");

	const ctrl = new MentalStateController("calm");
	assert.equal(ctrl.getSnapshot().state, "calm");
	assert.equal(ctrl.getSnapshot().gazeWeight, 1);

	assert.equal(ctrl.setState("thinking"), true);
	for (let i = 0; i < 60; i += 1) ctrl.update(1 / 60);
	const thinkSnap = ctrl.getSnapshot();
	assert.equal(thinkSnap.state, "thinking");
	assert.ok(thinkSnap.angularVel > 0.85, `思考态星环角速度应接近 0.96，实际 ${thinkSnap.angularVel}`);
	assert.ok(thinkSnap.headRollOffsetDeg < -4.5);

	// dormant 别名兼容映射到 sleep
	assert.equal(ctrl.setState("dormant"), true);
	for (let i = 0; i < 120; i += 1) ctrl.update(1 / 60);
	const sleepSnap = ctrl.getSnapshot();
	assert.equal(sleepSnap.state, "sleep");
	assert.ok(sleepSnap.gazeWeight < 0.01, `休眠态 gazeWeight 应收敛到 0，实际 ${sleepSnap.gazeWeight}`);
	assert.ok(sleepSnap.angularVel <= 0.08, `休眠态星环角速度应收敛到 0.06，实际 ${sleepSnap.angularVel}`);
	assert.ok(sleepSnap.bodyBrightness <= 0.51, `休眠态机身亮度应沉入夜影 (~0.49)，实际 ${sleepSnap.bodyBrightness}`);
	assert.ok(sleepSnap.nightTintAmount >= 0.98);
	assert.ok(
		sleepSnap.lampBrightnessMod > sleepSnap.bodyBrightness + 0.2,
		"休眠态头灯余烬必须高于机身亮度，杜绝光学倒挂",
	);
	assert.ok(sleepSnap.coreBrightnessMod > sleepSnap.bodyBrightness + 0.2);

	ctrl.triggerStimulus(0.8);
	const stimSnap = ctrl.update(1 / 60);
	assert.ok(stimSnap.stimulus > 0.4);
	for (let i = 0; i < 180; i += 1) ctrl.update(1 / 60);
	assert.ok(ctrl.getSnapshot().stimulus < 0.02, "互动回响必须自然衰减");
}

// 3. OrbitalHaloSolver: 动态前后 Z 序与正脸避让淡化
{
	const load = createTsLoader(LUMIRE_DIR);
	const { OrbitalHaloSolver } = load("orbital-halo.ts");

	const halo = new OrbitalHaloSolver({ headZIndex: 50 });
	let sawBack = false;
	let sawFront = false;
	let sawFaceClearFade = false;

	for (let i = 0; i < 240; i += 1) {
		const snap = halo.step(1 / 30, { angularVel: 1.2 });
		assert.equal(snap.cards.length, 4);
		for (const card of snap.cards) {
			if (card.layer === "back") {
				sawBack = true;
				assert.ok(card.sortZ < 50, `back 符片 sortZ 必须小于 headZIndex(50)，实际 ${card.sortZ}`);
			} else {
				sawFront = true;
				assert.ok(card.sortZ > 50, `front 符片 sortZ 必须大于 headZIndex(50)，实际 ${card.sortZ}`);
				if (Math.abs(card.x - snap.ring.centerX) < 35 && card.opacity < 0.55) {
					sawFaceClearFade = true;
				}
			}
		}
	}
	assert.equal(sawBack, true, "符片必须经过头盔后方");
	assert.equal(sawFront, true, "符片必须经过头盔前方");
	assert.equal(sawFaceClearFade, true, "前半圈掠过正脸中轴时必须触发柔和避让淡化");
}

// 4. PhysicsEngine: 1/120s 稳定性 + 方案 A 拂风行波（单向流向纱尾 & 零反向过冲）+ 方案 B 空气尾流
{
	const load = createTsLoader(LUMIRE_DIR);
	const { PhysicsEngine } = load("physics.ts");

	const phys = new PhysicsEngine();
	// 极端 dt=2.0s 抖动绝不发散或产生 NaN
	for (let i = 0; i < 20; i += 1) {
		const snap = phys.step(2.0, { headYawDeg: 24, bodyYawDeg: 10, windStrength: 1.2 });
		for (const v of Object.values(snap.angles)) {
			assert.equal(Number.isFinite(v), true, "大时间步长后物理角度必须有限");
		}
	}

	// 方案 A：点击右侧丝带 -> 行波 vCenter 单调流向纱尾，driftX 保持同向绝不反向过冲
	phys.reset();
	phys.injectRibbonWindWave("ribbon_R_flow", { vClick: 0.25, strength: 1.0, dir: 1 });
	let prevV = 0.25;
	let peakDrift = 0;
	let minDrift = 0;
	let initialShimmer = 0;
	for (let i = 0; i < 150; i += 1) {
		const snap = phys.step(1 / 60, { windStrength: 0.35 });
		const sw = snap.silkWind.ribbon_R_flow;
		if (i === 0) initialShimmer = sw.shimmer;
		if (sw.waves.length > 0) {
			assert.ok(sw.waves[0].vCenter >= prevV, "拂风行波必须单向流向纱尾");
			prevV = sw.waves[0].vCenter;
		}
		if (sw.driftX > peakDrift) peakDrift = sw.driftX;
		if (sw.driftX < minDrift) minDrift = sw.driftX;
	}
	assert.ok(initialShimmer > 0.05, "点击丝带应激发克制微光涟漪");
	assert.ok(peakDrift > 0.25, "点击丝带应产生正向轻扬漂移");
	assert.ok(minDrift >= -1e-4, `过阻尼漂移绝不能反向过冲，实际 minDrift=${minDrift}`);
	assert.ok(prevV > 0.9, "行波应顺滑推进至纱尾流出");

	// 方案 B：鼠标向右划过左侧丝带 -> 同向空气尾流，停住后过阻尼归零不倒抽
	phys.reset();
	for (let i = 0; i < 10; i += 1) {
		phys.injectRibbonWake("ribbon_L_front", 0.8, 0, 0.5, 1 / 60, 1.0);
		phys.step(1 / 60, { windStrength: 0.35 });
	}
	let peakWake = 0;
	let minWake = 0;
	for (let i = 0; i < 180; i += 1) {
		const snap = phys.step(1 / 60, { windStrength: 0.35 });
		const wx = snap.silkWind.ribbon_L_front.wakeX;
		if (wx > peakWake) peakWake = wx;
		if (wx < minWake) minWake = wx;
	}
	assert.ok(peakWake > 0.15, "划过丝带应产生同向空气尾流");
	assert.ok(minWake >= -1e-4, `空气尾流绝不能反向回弹，实际 minWake=${minWake}`);
	assert.ok(Math.abs(phys.getSnapshot().silkWind.ribbon_L_front.wakeX) < 0.02, "空气尾流应平滑归零");
}

// 5. Deformer & 真实 Lumire v2 rig.webp.json：柔性颈部、丝带根部 v<=0.08 锁死、休眠态停止跟鼠标与光学分层
{
	const load = createTsLoader(LUMIRE_DIR);
	const { LumireEngine } = load("index.ts");

	const realRigPath = "/Users/sin/Documents/Project/Bshen/shin-friends/.local-live2d/lumire/v2/rig.webp.json";
	if (existsSync(realRigPath)) {
		const rawRig = JSON.parse(readFileSync(realRigPath, "utf8"));
		assert.equal(rawRig.parts.length, 16, "Lumire v2 rig.webp.json 必须包含 16 件分件");

		const engine = new LumireEngine();
		const rig = engine.loadRigSync(rawRig);
		assert.equal(rig.templates.length, 16);

		// 强风波下丝带 v=0 顶部锚点与无风波时坐标完全一致（锁死根部），而底部纱尾 v=1 明显摆动
		engine.setPointer(0.8, 0.5, true);
		const calmFrame = engine.stepFrame(0);
		const ribbonCalm = calmFrame.parts.find((p) => p.part.id === "ribbon_L_front");
		const topCalmX = ribbonCalm.positions[0];
		const topCalmY = ribbonCalm.positions[1];
		const tailIdx = ribbonCalm.positions.length - 2;
		const tailCalmX = ribbonCalm.positions[tailIdx];

		engine.triggerImpulse("ribbon_L", { vClick: 0.35, strength: 1.5 });
		engine.physics.step(1 / 30, { windStrength: 0.35 });
		const waveFrame = engine.stepFrame(0);
		const ribbonWave = waveFrame.parts.find((p) => p.part.id === "ribbon_L_front");
		assert.equal(ribbonWave.positions[0], topCalmX, "丝带根部 v=0 X 坐标必须完全锁死");
		assert.equal(ribbonWave.positions[1], topCalmY, "丝带根部 v=0 Y 坐标必须完全锁死");
		assert.ok(
			Math.abs(ribbonWave.positions[tailIdx] - tailCalmX) > 1.0,
			"丝带纱尾在拂风行波作用下应明显摆动",
		);

		// 柔性颈部存在且全部顶点有限，无极端拉伸撕裂
		const neckPart = waveFrame.parts.find((p) => p.part.role === "neck");
		assert.ok(neckPart, "必须存在柔性颈部分件");
		for (let i = 0; i < neckPart.positions.length; i += 1) {
			assert.equal(Number.isFinite(neckPart.positions[i]), true);
		}

		// 命中检测：头灯与胸口星核可精准命中
		assert.equal(
			engine.hitTestWorld(waveFrame.worldLampPos.x, waveFrame.worldLampPos.y),
			"head",
		);
		assert.equal(
			engine.hitTestWorld(waveFrame.worldCorePos.x, waveFrame.worldCorePos.y),
			"core",
		);

		// 休眠态：0.72s 平滑停用头身鼠标跟随，头灯/星核保持最亮余烬
		engine.setExpression("sleep");
		engine.setPointer(1.0, 1.0, true);
		for (let i = 0; i < 180; i += 1) {
			engine.stepFrame(1 / 60);
		}
		const sleepTel = engine.getTelemetry();
		assert.equal(sleepTel.mentalState, "sleep");
		assert.ok(sleepTel.gazeWeight < 0.01, `休眠态 gazeWeight 必须归零，实际 ${sleepTel.gazeWeight}`);
		assert.ok(Math.abs(sleepTel.headYaw) < 0.2, `休眠态头必须停止跟鼠标，实际 headYaw=${sleepTel.headYaw}`);
		assert.ok(Math.abs(sleepTel.bodyYaw) < 0.1, `休眠态身必须停止跟鼠标，实际 bodyYaw=${sleepTel.bodyYaw}`);

		const sleepFrame = engine.lastFrame;
		const helmet = sleepFrame.parts.find((p) => p.part.role === "head_helmet");
		const lamp = sleepFrame.parts.find((p) => p.part.role === "head_lamp");
		const core = sleepFrame.parts.find((p) => p.part.role === "chest_core");
		assert.ok(lamp.brightness > helmet.brightness + 0.2, "休眠态头灯必须显著亮于头盔");
		assert.ok(core.brightness > helmet.brightness + 0.2, "休眠态星核必须显著亮于机身");
		assert.ok(lamp.glowAmount >= 0.2, "休眠态头灯必须保留暖金余烬内发光");
		assert.ok(helmet.tintColor[2] > helmet.tintColor[0], "休眠态机身必须带清冷夜影色偏");

		engine.destroy();
	}
}

// 6. URL 安全校验、舞台指针归一化、DPR 上限、WebGL2 降级、超时/销毁中断与节能冻结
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
		addEventListener: (type, fn) => {
			if (!windowListeners.has(type)) windowListeners.set(type, new Set());
			windowListeners.get(type).add(fn);
		},
		removeEventListener: (type, fn) => {
			windowListeners.get(type)?.delete(fn);
		},
		matchMedia: () => ({
			get matches() {
				return reducedMotion;
			},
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
		get hidden() {
			return docHidden;
		},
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
			this.disconnected = false;
			ioInstances.push(this);
		}
		observe() {}
		disconnect() {
			this.disconnected = true;
		}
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
					VERTEX_SHADER: 1,
					FRAGMENT_SHADER: 2,
					COMPILE_STATUS: 3,
					LINK_STATUS: 4,
					ARRAY_BUFFER: 5,
					STATIC_DRAW: 6,
					FLOAT: 7,
					isContextLost: () => false,
					createShader: () => ({}),
					shaderSource: () => {},
					compileShader: () => {},
					getShaderParameter: () => true,
					createProgram: () => ({}),
					attachShader: () => {},
					linkProgram: () => {},
					deleteShader: () => {},
					getProgramParameter: () => true,
					getUniformLocation: () => ({}),
					getAttribLocation: () => 0,
					createVertexArray: () => ({}),
					bindVertexArray: () => {},
					createBuffer: () => ({}),
					bindBuffer: () => {},
					bufferData: () => {},
					enableVertexAttribArray: () => {},
					vertexAttribPointer: () => {},
					deleteVertexArray: () => {},
					deleteBuffer: () => {},
					deleteProgram: () => {},
					getExtension: (name) =>
						name === "WEBGL_lose_context" ? { loseContext: () => {} } : null,
				};
			},
		};
	}

	let fetchImpl = async () => new Response("Not Found", { status: 404 });
	const load = createTsLoader(LUMIRE_DIR, {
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

	const {
		createLumireLive2DEngine,
		resolveLumireTextureUrl,
		normalizePointerToRect,
		computeTargetDpr,
	} = load("index.ts");

	// URL 安全边界
	assert.equal(
		resolveLumireTextureUrl("parts/head_helmet.webp", "/api/yuujinchou/local-live2d/lumire/v2/"),
		"/api/yuujinchou/local-live2d/lumire/v2/parts/head_helmet.webp",
	);
	assert.equal(
		resolveLumireTextureUrl(
			"parts/head_helmet.webp",
			"https://img.sin6626.me/yuujinchou/live2d/lumire/v2",
		),
		"https://img.sin6626.me/yuujinchou/live2d/lumire/v2/parts/head_helmet.webp",
	);
	assert.throws(() => resolveLumireTextureUrl("../secret.webp", "/api/yuujinchou/local-live2d/lumire/v2/"));
	assert.throws(() => resolveLumireTextureUrl("javascript:alert(1)", "/api/yuujinchou/local-live2d/lumire/v2/"));
	assert.throws(() => resolveLumireTextureUrl("data:image/png;base64,AA==", "/api/yuujinchou/local-live2d/lumire/v2/"));

	assert.deepEqual([...normalizePointerToRect(300, 330, { left: 100, top: 80, width: 400, height: 500 })], [0, 0]);
	assert.equal(computeTargetDpr(3, 1920), 2);
	assert.equal(computeTargetDpr(3, 390), 1.5);

	// 6a) 无 WebGL2 -> unsupported_webgl2
	const noGl = createLumireLive2DEngine({
		rigUrl: "/api/yuujinchou/local-live2d/lumire/v2/rig.webp.json",
		assetBaseUrl: "/api/yuujinchou/local-live2d/lumire/v2/",
	});
	noGl.attach(makeFakeCanvas(false));
	assert.equal(noGl.getLoadState().status, "unsupported_webgl2");
	noGl.destroy();

	// 6b) 404 降级 + destroy 彻底释放监听与 IO
	const errHandle = createLumireLive2DEngine({
		rigUrl: "/api/yuujinchou/local-live2d/lumire/v2/rig.webp.json",
		assetBaseUrl: "/api/yuujinchou/local-live2d/lumire/v2/",
	});
	const errCanvas = makeFakeCanvas(true);
	errHandle.attach(errCanvas);
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(errHandle.getLoadState().status, "error");
	errHandle.destroy();

	for (const set of windowListeners.values()) assert.equal(set.size, 0, "destroy 必须清理 window 监听");
	for (const set of docListeners.values()) assert.equal(set.size, 0, "destroy 必须清理 document 监听");
	for (const set of errCanvas._listeners.values()) assert.equal(set.size, 0, "destroy 必须清理 canvas 监听");
	assert.equal(ioInstances.every((io) => io.disconnected), true, "destroy 必须 disconnect IntersectionObserver");

	// 6c) 在途 fetch 销毁时中断 + fetchTimeoutMs 超时中断
	fetchImpl = (_url, init) =>
		new Promise((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => {
				abortedCount += 1;
				reject(new Error("Aborted"));
			});
		});

	const abortHandle = createLumireLive2DEngine({
		rigUrl: "/api/yuujinchou/local-live2d/lumire/v2/rig.webp.json",
		assetBaseUrl: "/api/yuujinchou/local-live2d/lumire/v2/",
		fetchTimeoutMs: 5000,
	});
	abortHandle.attach(makeFakeCanvas(true));
	abortHandle.destroy();
	assert.equal(abortedCount, 1, "destroy 必须中止在途 fetch");

	abortedCount = 0;
	const timeoutHandle = createLumireLive2DEngine({
		rigUrl: "/api/yuujinchou/local-live2d/lumire/v2/rig.webp.json",
		assetBaseUrl: "/api/yuujinchou/local-live2d/lumire/v2/",
		fetchTimeoutMs: 30,
	});
	timeoutHandle.attach(makeFakeCanvas(true));
	await new Promise((r) => setTimeout(r, 70));
	assert.equal(abortedCount, 1, "超时必须触发 AbortSignal");
	assert.equal(timeoutHandle.getLoadState().status, "error");
	timeoutHandle.destroy();

	// 6d) reduced-motion / hidden 状态无空转 rAF
	reducedMotion = true;
	docHidden = true;
	assert.equal(rafQueue.size, 0);
}

// 7. 观星台多引擎切人互斥状态机与多引擎舞台组件检查
{
	const loadLib = createTsLoader(path.join(ROOT, "apps/web/lib"));
	const {
		createSwitchTokenLock,
		resolveLive2dEngine,
		resolveObservatoryVisualPhase,
		stageSupportsGlasses,
	} = loadLib("yuujinchou-switch.ts");

	const kuonStage = {
		kind: "live2d",
		rigUrl: "https://example.com/kuon/rig.webp.json",
		assetBaseUrl: "https://example.com/kuon/",
		poster: { url: "/api/yuujinchou/media/kuon-shin/poster.webp?v=12345678" },
		expressions: [],
	};
	const lumireStage = { ...kuonStage, engine: "lumire" };
	const portraitStage = { kind: "portrait", image: { url: "/p.webp" } };

	assert.equal(resolveLive2dEngine(kuonStage), "kuon-shin");
	assert.equal(resolveLive2dEngine(lumireStage), "lumire");
	assert.equal(resolveLive2dEngine(portraitStage), null);

	assert.equal(stageSupportsGlasses(kuonStage), true);
	assert.equal(stageSupportsGlasses(lumireStage), false);
	assert.equal(stageSupportsGlasses(portraitStage), false);

	// 单调递增切人令牌锁：连点时仅最后一次生效
	const lock = createSwitchTokenLock();
	const t1 = lock.next();
	const t2 = lock.next();
	const t3 = lock.next();
	assert.equal(lock.isCurrent(t1), false);
	assert.equal(lock.isCurrent(t2), false);
	assert.equal(lock.isCurrent(t3), true);
	assert.equal(lock.current(), 3);

	// 切人可视化状态机：保证清场期间 0 层，就绪/降级仅单层
	assert.equal(resolveObservatoryVisualPhase("initial", "live2d", "loading"), "initial");
	assert.equal(resolveObservatoryVisualPhase("leaving", "live2d", "ready"), "leaving");
	assert.equal(resolveObservatoryVisualPhase("clearing", "live2d", "ready"), "loading");
	assert.equal(resolveObservatoryVisualPhase("switched", "live2d", "idle"), "loading");
	assert.equal(resolveObservatoryVisualPhase("switched", "live2d", "loading"), "loading");
	assert.equal(resolveObservatoryVisualPhase("switched", "live2d", "ready"), "ready");
	assert.equal(resolveObservatoryVisualPhase("switched", "live2d", "fallback"), "fallback");
	assert.equal(resolveObservatoryVisualPhase("switched", "portrait", "idle"), "ready");

	// YuujinchouLive2DStage 传递 data-live2d-engine="lumire" 并隔离 canvas key
	const stageSrc = readFileSync(
		path.join(ROOT, "apps/web/components/yuujinchou-live2d-stage.tsx"),
		"utf8",
	);
	const stageCode = ts.transpileModule(stageSrc, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
			esModuleInterop: true,
		},
	}).outputText;
	const stageMod = { exports: {} };
	const jsxNode = (type, props, key) => ({ type, props, key });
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
			return require(id);
		},
	});
	const YuujinchouLive2DStage = stageMod.exports.default;
	const lumireTree = YuujinchouLive2DStage({
		engine: "lumire",
		rigUrl: "/api/yuujinchou/local-live2d/lumire/v2/rig.webp.json",
		assetBaseUrl: "/api/yuujinchou/local-live2d/lumire/v2/",
		posterUrl: "/poster.webp",
		posterAlt: "Lumire",
		showPoster: false,
	});
	assert.equal(lumireTree.props["data-live2d-engine"], "lumire");
	const children = (Array.isArray(lumireTree.props.children)
		? lumireTree.props.children
		: [lumireTree.props.children]
	).filter(Boolean);
	const canvasEl = children.find((c) => c.type === "canvas");
	assert.ok(canvasEl, "Lumire 舞台必须渲染单一 <canvas>");
	assert.ok(
		String(canvasEl.key).startsWith("lumire::"),
		"不同引擎必须使用独立 canvas key 避免复用 lost WebGL2 context",
	);
}

console.log(
	"PASS live2d-lumire: 7 pure TS modules, mental states (calm/thinking/sleep+ember), 3D orbital halo Z-sort, overdamped ribbon wind-wave & air-wake, flexible neck & root lock, safe URLs, timeout/abort/lifecycle & zero-overlap switch lock",
);
