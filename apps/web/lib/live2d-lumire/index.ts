import {
	createRigTemplates,
	evaluateLumireFrame,
	hitTestDeformedPartDetail,
	type EvaluatedLumireFrame,
	type LumireRigTemplates,
} from "./deformer";
import { MentalStateController, normalizeMentalStateId } from "./mental-state";
import { OrbitalHaloSolver } from "./orbital-halo";
import { PhysicsEngine } from "./physics";
import type {
	CreateLumireStageOptions,
	LumireAlphaMask,
	LumireBackgroundMode,
	LumireCameraConfig,
	LumireCameraPreset,
	LumireCameraTransform,
	LumireHitDetail,
	LumireHitZoneId,
	LumireLoadState,
	LumireMentalStateInput,
	LumireRawManifest,
	LumireStageHandle,
	LumireTelemetry,
} from "./types";
import {
	computeTargetDpr,
	LumireWebGLRenderer,
	type LumireTextureSource,
} from "./webgl-renderer";

export { computeTargetDpr, createRigTemplates, evaluateLumireFrame, MentalStateController, OrbitalHaloSolver, PhysicsEngine };
export type {
	CreateLumireStageOptions,
	EvaluatedLumireFrame,
	LumireBackgroundMode,
	LumireCameraPreset,
	LumireHitDetail,
	LumireHitZoneId,
	LumireLoadState,
	LumireMentalStateInput,
	LumireRawManifest,
	LumireRigTemplates,
	LumireStageHandle,
	LumireTelemetry,
};

export interface StageRect {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

export interface LoadLumireAssetsOptions {
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}

export interface LumireImpulseOptions {
	readonly vClick?: number;
	readonly strength?: number;
	readonly dir?: number;
}

const CAMERA_TWEEN_SEC = 0.42;
const DEFAULT_FETCH_TIMEOUT_MS = 8000;
const CONTEXT_LOST_GRACE_MS = 2500;
const ALPHA_MASK_W = 64;
const ALPHA_MASK_H = 128;

function clamp(v: number, min: number, max: number): number {
	return v < min ? min : v > max ? max : v;
}

function nowMs(): number {
	return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function normalizePointerToRect(
	clientX: number,
	clientY: number,
	rect: StageRect,
): readonly [number, number] {
	const safeW = Math.max(1, rect.width);
	const safeH = Math.max(1, rect.height);
	const relX = (clientX - rect.left) / safeW;
	const relY = (clientY - rect.top) / safeH;
	return [clamp(relX * 2 - 1, -1, 1), clamp(1 - relY * 2, -1, 1)];
}

/** 安全解析 Lumire rig.webp.json 中的分件贴图路径（支持 R2 HTTPS 与本地同源代理，拒绝目录穿越与危险协议） */
export function resolveLumireTextureUrl(
	texturePath: string,
	assetBaseUrl?: string,
	rigUrl?: string,
): string {
	const trimmed = texturePath.trim();
	if (!trimmed || trimmed.includes("\\") || /(^|\/)\.\.(\/|$)/.test(trimmed)) {
		throw new Error(`Invalid Lumire texture path: ${texturePath}`);
	}
	if (/^(javascript|data|blob|file|vbscript):/i.test(trimmed)) {
		throw new Error(`Unsafe Lumire texture protocol: ${texturePath}`);
	}

	if (/^https?:\/\//i.test(trimmed)) {
		return trimmed;
	}
	if (trimmed.startsWith("/")) {
		return trimmed;
	}

	const rawBase = assetBaseUrl?.trim() || rigUrl?.trim() || "";
	if (!rawBase) {
		throw new Error(`Missing assetBaseUrl for relative Lumire texture: ${texturePath}`);
	}
	if (/^https?:\/\//i.test(rawBase)) {
		const normalizedBase = assetBaseUrl?.trim()
			? rawBase.endsWith("/")
				? rawBase
				: `${rawBase}/`
			: rawBase;
		return new URL(trimmed, normalizedBase).href;
	}
	if (rawBase.startsWith("/")) {
		const baseDir = assetBaseUrl?.trim()
			? rawBase.endsWith("/")
				? rawBase
				: `${rawBase}/`
			: rawBase.slice(0, rawBase.lastIndexOf("/") + 1);
		const normalized = trimmed.replace(/^\.\//, "");
		return `${baseDir}${normalized}`;
	}
	throw new Error(`Unsupported Lumire assetBaseUrl: ${rawBase}`);
}

function extractAlphaMask(source: LumireTextureSource | null): LumireAlphaMask | null {
	if (!source) return null;
	try {
		let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
		if (typeof OffscreenCanvas !== "undefined") {
			canvas = new OffscreenCanvas(ALPHA_MASK_W, ALPHA_MASK_H);
		} else if (typeof document !== "undefined") {
			canvas = document.createElement("canvas");
			canvas.width = ALPHA_MASK_W;
			canvas.height = ALPHA_MASK_H;
		}
		if (!canvas) return null;
		const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
			| CanvasRenderingContext2D
			| OffscreenCanvasRenderingContext2D
			| null;
		if (!ctx) return null;
		ctx.clearRect(0, 0, ALPHA_MASK_W, ALPHA_MASK_H);
		ctx.drawImage(source, 0, 0, ALPHA_MASK_W, ALPHA_MASK_H);
		const rgba = ctx.getImageData(0, 0, ALPHA_MASK_W, ALPHA_MASK_H).data;
		const alpha = new Uint8Array(ALPHA_MASK_W * ALPHA_MASK_H);
		for (let i = 0; i < alpha.length; i += 1) {
			alpha[i] = rgba[i * 4 + 3]!;
		}
		return { width: ALPHA_MASK_W, height: ALPHA_MASK_H, data: alpha };
	} catch {
		return null;
	}
}

async function fetchTextureBitmap(url: string, signal: AbortSignal): Promise<LumireTextureSource> {
	const res = await fetch(url, { mode: "cors", signal });
	if (!res.ok) {
		throw new Error(`Failed to fetch Lumire texture (${res.status}): ${url}`);
	}
	const blob = await res.blob();
	if (typeof createImageBitmap === "function") {
		return await createImageBitmap(blob);
	}
	if (typeof Image !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
		const objUrl = URL.createObjectURL(blob);
		try {
			return await new Promise<HTMLImageElement>((resolve, reject) => {
				const el = new Image();
				el.onload = () => resolve(el);
				el.onerror = () => reject(new Error(`Failed to decode Lumire texture: ${url}`));
				el.src = objUrl;
			});
		} finally {
			URL.revokeObjectURL(objUrl);
		}
	}
	throw new Error("Image decoding is unavailable in this environment");
}

function createTimedSignal(
	externalSignal: AbortSignal | undefined,
	timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const onExternalAbort = () => controller.abort();
	if (externalSignal) {
		if (externalSignal.aborted) {
			controller.abort();
		} else {
			externalSignal.addEventListener("abort", onExternalAbort, { once: true });
		}
	}

	if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
		timer = setTimeout(() => {
			controller.abort();
		}, timeoutMs);
	}

	return {
		signal: controller.signal,
		cleanup: () => {
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			externalSignal?.removeEventListener("abort", onExternalAbort);
		},
	};
}

function normalizeObservatoryBustCamera(cam: LumireCameraConfig): LumireCameraConfig {
	// Ensure Lumire's orbital halo and 4 rune cards fit cleanly inside 4:5 observatory frames
	if (cam.visibleHeight < 830) {
		return {
			centerX: cam.centerX,
			centerY: Math.max(cam.centerY, 430),
			visibleHeight: 830,
		};
	}
	return { ...cam };
}

export class LumireEngine {
	private canvas: HTMLCanvasElement | null = null;
	readonly renderer = new LumireWebGLRenderer();
	readonly mentalState = new MentalStateController("calm");
	physics = new PhysicsEngine();
	haloSolver = new OrbitalHaloSolver();

	rig: LumireRigTemplates | null = null;
	lastFrame: EvaluatedLumireFrame | null = null;

	private cameraPreset: LumireCameraPreset = "full";
	private cameraState: { centerX: number; centerY: number; visibleHeight: number } = {
		centerX: 544,
		centerY: 810,
		visibleHeight: 1680,
	};
	private cameraTarget: { centerX: number; centerY: number; visibleHeight: number } = {
		...this.cameraState,
	};
	private viewportInset = { right: 0, bottom: 0 };

	private physicsScale = 1.0;
	private lampManualBias = 0.0;
	private backgroundMode: LumireBackgroundMode = "transparent";

	private pointerTarget = { x: 0, y: 0, active: false };
	private pointerSmoothed = { x: 0, y: 0 };
	private gazeWeight = 1.0;

	private headYawDeg = 0;
	private headPitchDeg = 0;
	private headRollDeg = 0;
	private bodyYawDeg = 0;
	private bodyPitchDeg = 0;
	private bodyRollDeg = 0;
	private lampBrightness = 1.0;
	private coreBrightness = 1.0;

	private elapsedSec = 0;
	private hoverPhase = 0;
	private swayPhase = 0.6;
	private haloBobPhase = 0;
	private running = false;
	private destroyed = false;
	private rafId: number | null = null;
	private lastFrameMs = 0;
	private readonly fpsSamples: number[] = [];
	private fps = 0;

	private readonly partAlphaMasks = new Map<string, LumireAlphaMask>();
	private readonly hoverTrack = {
		hasPrev: false,
		worldX: 0,
		worldY: 0,
		timeMs: 0,
		vx: 0,
		vy: 0,
	};

	private canvasEventsBound = false;

	private readonly onCanvasPointerDown = (event: PointerEvent): void => {
		const canvas = this.canvas;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const cssX = event.clientX - rect.left;
		const cssY = event.clientY - rect.top;
		const detail = this.hitTestClientDetail(cssX, cssY);
		if (detail) {
			this.triggerImpulse(detail.zone, {
				vClick: detail.v !== undefined && Number.isFinite(detail.v) ? clamp(detail.v, 0.15, 0.85) : 0.3,
			});
		}
	};

	private readonly onCanvasPointerMove = (event: PointerEvent): void => {
		const canvas = this.canvas;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const cssX = event.clientX - rect.left;
		const cssY = event.clientY - rect.top;
		const detail = this.handleStagePointerMove(cssX, cssY, nowMs());
		if (canvas.style) {
			canvas.style.cursor = detail ? "pointer" : "";
		}
	};

	private readonly onCanvasPointerLeave = (): void => {
		this.hoverTrack.hasPrev = false;
		this.hoverTrack.vx = 0;
		this.hoverTrack.vy = 0;
		if (this.canvas?.style) {
			this.canvas.style.cursor = "";
		}
	};

	constructor(canvas: HTMLCanvasElement | null = null) {
		if (canvas) {
			this.attachCanvas(canvas);
		}
	}

	attachCanvas(canvas: HTMLCanvasElement): boolean {
		if (this.destroyed) return false;
		this.unbindCanvasEvents();
		this.canvas = canvas;
		const ok = this.renderer.attach(canvas);
		if (!ok) {
			this.canvas = null;
			return false;
		}
		this.bindCanvasEvents();
		return true;
	}

	private bindCanvasEvents(): void {
		const canvas = this.canvas;
		if (!canvas || this.canvasEventsBound || typeof canvas.addEventListener !== "function") return;
		canvas.addEventListener("pointerdown", this.onCanvasPointerDown);
		canvas.addEventListener("pointermove", this.onCanvasPointerMove, { passive: true });
		canvas.addEventListener("pointerleave", this.onCanvasPointerLeave, { passive: true });
		this.canvasEventsBound = true;
	}

	private unbindCanvasEvents(): void {
		const canvas = this.canvas;
		if (!canvas || !this.canvasEventsBound || typeof canvas.removeEventListener !== "function") {
			this.canvasEventsBound = false;
			return;
		}
		canvas.removeEventListener("pointerdown", this.onCanvasPointerDown);
		canvas.removeEventListener("pointermove", this.onCanvasPointerMove);
		canvas.removeEventListener("pointerleave", this.onCanvasPointerLeave);
		if (canvas.style) {
			canvas.style.cursor = "";
		}
		this.canvasEventsBound = false;
	}

	async loadAssets(
		rigUrl: string,
		assetBaseUrl?: string,
		options: LoadLumireAssetsOptions = {},
	): Promise<LumireRigTemplates> {
		const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
		const timed = createTimedSignal(options.signal, timeoutMs);
		try {
			const res = await fetch(rigUrl, { mode: "cors", signal: timed.signal });
			if (!res.ok) {
				throw new Error(`Failed to fetch Lumire rig (${res.status}): ${rigUrl}`);
			}
			const rawManifest = (await res.json()) as LumireRawManifest;
			if (!rawManifest || !Array.isArray(rawManifest.parts) || rawManifest.parts.length === 0) {
				throw new Error("Invalid Lumire rig manifest: missing parts");
			}
			return await this.initRigFromManifest(rawManifest, assetBaseUrl, rigUrl, timed.signal);
		} finally {
			timed.cleanup();
		}
	}

	loadRigSync(rawManifest: LumireRawManifest): LumireRigTemplates {
		const rig = createRigTemplates(rawManifest);
		this.applyRigTemplates(rig, new Map());
		return rig;
	}

	private async initRigFromManifest(
		rawManifest: LumireRawManifest,
		assetBaseUrl: string | undefined,
		rigUrl: string,
		signal: AbortSignal,
	): Promise<LumireRigTemplates> {
		const rig = createRigTemplates(rawManifest);
		const textures = new Map<string, LumireTextureSource | null>();

		await Promise.all(
			rig.templates.map(async (tpl) => {
				const texUrl = resolveLumireTextureUrl(tpl.part.texture, assetBaseUrl, rigUrl);
				const bitmap = await fetchTextureBitmap(texUrl, signal);
				textures.set(tpl.part.id, bitmap);
				if (tpl.part.role === "ribbon_L_front" || tpl.part.role === "ribbon_R_flow") {
					const mask = extractAlphaMask(bitmap);
					if (mask) this.partAlphaMasks.set(tpl.part.id, mask);
				}
			}),
		);

		if (this.destroyed || signal.aborted) {
			for (const src of textures.values()) {
				if (src && typeof (src as ImageBitmap).close === "function") {
					(src as ImageBitmap).close();
				}
			}
			throw new Error("Lumire asset load aborted");
		}

		this.applyRigTemplates(rig, textures);
		return rig;
	}

	private applyRigTemplates(
		rig: LumireRigTemplates,
		textures: ReadonlyMap<string, LumireTextureSource | null>,
	): void {
		this.rig = rig;
		this.physics = new PhysicsEngine(rig.manifest.physicsChains);
		const runeCardParts = rig.templates
			.filter((t) => t.part.role === "rune_card")
			.map((t, i) => ({
				id: t.part.id,
				baseAngleRad: (i / 4) * Math.PI * 2 + 0.4,
			}));

		const haloCfg = rig.manifest.orbitalHalo ?? {};
		this.haloSolver = new OrbitalHaloSolver({
			...haloCfg,
			headZIndex: rig.headZIndex,
			cards: haloCfg.cards ?? (runeCardParts.length > 0 ? runeCardParts : undefined),
		});

		const presetCam = this.resolveCameraTarget(this.cameraPreset, rig);
		this.cameraState = { ...presetCam };
		this.cameraTarget = { ...presetCam };

		this.renderer.uploadRig(rig, textures);
		this.stepFrame(0);
	}

	private resolveCameraTarget(
		preset: LumireCameraPreset,
		rig: LumireRigTemplates,
	): LumireCameraConfig {
		if (preset === "bust") {
			return normalizeObservatoryBustCamera(rig.manifest.cameras.bust);
		}
		return { ...rig.manifest.cameras.full };
	}

	start(): void {
		if (this.running || this.destroyed) return;
		this.running = true;
		this.lastFrameMs = nowMs();

		const tick = (frameMs: number) => {
			if (!this.running || this.destroyed) return;
			const dtSec = Math.max(0, (frameMs - this.lastFrameMs) / 1000);
			this.lastFrameMs = frameMs;
			this.recordFps(frameMs);
			this.stepFrame(dtSec);
			if (this.running && !this.destroyed && typeof requestAnimationFrame === "function") {
				this.rafId = requestAnimationFrame(tick);
			}
		};

		if (typeof requestAnimationFrame === "function") {
			this.rafId = requestAnimationFrame(tick);
		}
	}

	stop(): void {
		this.running = false;
		if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		this.lastFrameMs = 0;
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.stop();
		this.unbindCanvasEvents();
		this.partAlphaMasks.clear();
		this.renderer.destroy();
		this.rig = null;
		this.lastFrame = null;
		this.canvas = null;
	}

	setPointer(nx: number, ny: number, active = true): void {
		this.pointerTarget.x = clamp(Number.isFinite(nx) ? nx : 0, -1, 1);
		this.pointerTarget.y = clamp(Number.isFinite(ny) ? ny : 0, -1, 1);
		this.pointerTarget.active = Boolean(active);
	}

	setMentalState(state: LumireMentalStateInput): boolean {
		return this.mentalState.setState(state);
	}

	setExpression(id: string): boolean {
		const normalized = normalizeMentalStateId(id);
		if (!normalized) return false;
		return this.setMentalState(normalized);
	}

	setCameraPreset(preset: LumireCameraPreset): void {
		if (preset !== "full" && preset !== "bust") return;
		this.cameraPreset = preset;
		if (this.rig) {
			this.cameraTarget = { ...this.resolveCameraTarget(preset, this.rig) };
		}
	}

	setCamera(mode: LumireCameraPreset): void {
		this.setCameraPreset(mode);
	}

	setPhysicsScale(scale: number): void {
		if (!Number.isFinite(scale)) return;
		this.physicsScale = clamp(scale, 0, 2);
	}

	setLampManualBias(bias: number): void {
		if (!Number.isFinite(bias)) return;
		this.lampManualBias = clamp(bias, -0.5, 0.5);
	}

	setBackgroundMode(mode: LumireBackgroundMode): void {
		this.backgroundMode = mode;
	}

	setViewportInset(inset: { readonly right?: number; readonly bottom?: number } = {}): void {
		this.viewportInset = {
			right: Math.max(0, inset.right !== undefined && Number.isFinite(inset.right) ? inset.right : 0),
			bottom: Math.max(
				0,
				inset.bottom !== undefined && Number.isFinite(inset.bottom) ? inset.bottom : 0,
			),
		};
	}

	renderStaticPose(): void {
		if (!this.rig || this.destroyed) return;
		this.mentalState.snapToTarget();
		this.cameraState = { ...this.cameraTarget };
		this.stepFrame(0);
	}

	triggerImpulse(zone: LumireHitZoneId, options: LumireImpulseOptions = {}): void {
		if (zone === "head") {
			this.physics.injectRibbonWindWave("ribbon_L_front", {
				vClick: 0.22,
				strength: 0.35,
				physicsScale: this.physicsScale,
			});
			this.physics.injectRibbonWindWave("ribbon_R_flow", {
				vClick: 0.22,
				strength: 0.35,
				physicsScale: this.physicsScale,
			});
			this.physics.injectImpulse("halo_sway", 55, this.physicsScale);
			this.mentalState.triggerStimulus(0.45);
		} else if (zone === "core") {
			this.physics.injectLift(0.75, this.physicsScale);
			this.physics.injectTurbulence(0.35, this.physicsScale);
			this.mentalState.triggerStimulus(0.75);
		} else if (zone === "halo") {
			this.haloSolver.triggerSpinBoost(2.1);
			this.physics.injectImpulse("halo_sway", 95, this.physicsScale);
			this.physics.injectTurbulence(0.45, this.physicsScale);
			this.mentalState.triggerStimulus(0.9);
		} else if (zone === "ribbon_L") {
			this.physics.injectRibbonWindWave("ribbon_L_front", {
				vClick: options.vClick !== undefined && Number.isFinite(options.vClick) ? options.vClick : 0.3,
				strength:
					options.strength !== undefined && Number.isFinite(options.strength) ? options.strength : 1.0,
				physicsScale: this.physicsScale,
				dir: options.dir,
			});
			this.physics.injectImpulse("halo_sway", 8, this.physicsScale);
		} else if (zone === "ribbon_R") {
			this.physics.injectRibbonWindWave("ribbon_R_flow", {
				vClick: options.vClick !== undefined && Number.isFinite(options.vClick) ? options.vClick : 0.3,
				strength:
					options.strength !== undefined && Number.isFinite(options.strength) ? options.strength : 1.0,
				physicsScale: this.physicsScale,
				dir: options.dir,
			});
			this.physics.injectImpulse("halo_sway", -8, this.physicsScale);
		}
	}

	handleWorldPointerMove(
		worldX: number,
		worldY: number,
		timestampMs = nowMs(),
	): LumireHitDetail | null {
		const detail = this.hitTestWorldDetail(worldX, worldY);
		const track = this.hoverTrack;
		const tMs = Number.isFinite(timestampMs) ? timestampMs : nowMs();

		if (!track.hasPrev || tMs - track.timeMs > 180 || tMs < track.timeMs) {
			track.hasPrev = true;
			track.worldX = worldX;
			track.worldY = worldY;
			track.timeMs = tMs;
			track.vx = 0;
			track.vy = 0;
			return detail;
		}

		const dtSec = clamp((tMs - track.timeMs) / 1000, 1 / 240, 0.08);
		const rawVx = clamp((worldX - track.worldX) / dtSec, -2200, 2200);
		const rawVy = clamp((worldY - track.worldY) / dtSec, -2200, 2200);
		const lowpass = 1 - Math.exp(-dtSec * 18);
		track.vx += (rawVx - track.vx) * lowpass;
		track.vy += (rawVy - track.vy) * lowpass;
		track.worldX = worldX;
		track.worldY = worldY;
		track.timeMs = tMs;

		if (detail && (detail.zone === "ribbon_L" || detail.zone === "ribbon_R")) {
			const speed = Math.hypot(track.vx, track.vy);
			if (speed >= 35) {
				const vxNorm = clamp(track.vx / 680, -1.0, 1.0);
				const vyNorm = clamp(track.vy / 680, -1.0, 1.0);
				const chainId = detail.zone === "ribbon_L" ? "ribbon_L_front" : "ribbon_R_flow";
				this.physics.injectRibbonWake(
					chainId,
					vxNorm,
					vyNorm,
					detail.v !== undefined && Number.isFinite(detail.v) ? detail.v : 0.5,
					dtSec,
					this.physicsScale,
				);
			}
		}

		return detail;
	}

	handleStagePointerMove(
		cssX: number,
		cssY: number,
		timestampMs = nowMs(),
	): LumireHitDetail | null {
		if (!this.lastFrame) return null;
		const cam = this.computeCameraTransform();
		const worldX = (cssX - cam.screenCenterX) / cam.pxPerWorld + this.cameraState.centerX;
		const worldY = (cssY - cam.screenCenterY) / cam.pxPerWorld + this.cameraState.centerY;
		return this.handleWorldPointerMove(worldX, worldY, timestampMs);
	}

	stepFrame(dtSec: number): EvaluatedLumireFrame | null {
		const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 1 / 20) : 0;
		this.elapsedSec += dt;

		const mental = this.mentalState.update(dt);
		const hoverFreqScale = mental.hoverFreqScale;
		const hoverAmpScale = mental.hoverAmpScale;
		this.hoverPhase = (this.hoverPhase + dt * 1.55 * hoverFreqScale) % (Math.PI * 2000);
		this.swayPhase = (this.swayPhase + dt * 0.85 * hoverFreqScale) % (Math.PI * 2000);
		this.haloBobPhase =
			(this.haloBobPhase + dt * 1.35 * mental.haloBobFreqScale) % (Math.PI * 2000);

		const gazeWeight = clamp(mental.gazeWeight, 0, 1);
		this.gazeWeight = gazeWeight;

		const targetPx = this.pointerTarget.active ? this.pointerTarget.x * gazeWeight : 0;
		const targetPy = this.pointerTarget.active ? this.pointerTarget.y * gazeWeight : 0;
		const smoothAlpha = dt > 0 ? 1 - Math.exp(-dt * 8.2) : 1;
		this.pointerSmoothed.x += (targetPx - this.pointerSmoothed.x) * smoothAlpha;
		this.pointerSmoothed.y += (targetPy - this.pointerSmoothed.y) * smoothAlpha;
		if (Math.abs(this.pointerSmoothed.x) < 1e-5) this.pointerSmoothed.x = 0;
		if (Math.abs(this.pointerSmoothed.y) < 1e-5) this.pointerSmoothed.y = 0;

		const maxYaw = this.rig?.manifest.meta.maxYawDeg ?? 24;
		const maxPitch = this.rig?.manifest.meta.maxPitchDeg ?? 20;

		const idleHeadYaw = Math.sin(this.elapsedSec * 0.68) * 2.4 * hoverAmpScale * gazeWeight;
		const idleHeadPitch = Math.cos(this.elapsedSec * 0.52) * 1.4 * hoverAmpScale * gazeWeight;

		this.headYawDeg = clamp(
			this.pointerSmoothed.x * maxYaw + idleHeadYaw,
			-maxYaw * 1.05,
			maxYaw * 1.05,
		);
		this.headPitchDeg = clamp(
			this.pointerSmoothed.y * maxPitch * 0.8 + mental.headPitchOffsetDeg + idleHeadPitch,
			-maxPitch * 1.05,
			maxPitch * 1.05,
		);
		this.headRollDeg = clamp(
			this.pointerSmoothed.x * 5.8 + mental.headRollOffsetDeg,
			-12,
			12,
		);

		this.bodyYawDeg = this.headYawDeg * 0.34;
		this.bodyPitchDeg = this.headPitchDeg * 0.22;
		this.bodyRollDeg = this.headRollDeg * 0.28;

		const physicsSnapshot = this.physics.step(dt, {
			headYawDeg: this.headYawDeg,
			headPitchDeg: this.headPitchDeg,
			bodyYawDeg: this.bodyYawDeg,
			hoverLift: 1.0,
			bodyLiftVel: Math.cos(this.hoverPhase) * 0.12 * hoverAmpScale,
			updraft: mental.updraft,
			windStrength: 0.38 * mental.windScale,
			turbulence: mental.turbulence,
			timeSec: this.elapsedSec,
			physicsScale: this.physicsScale,
		});

		const haloSnapshot = this.haloSolver.step(dt, {
			anchorX: 0,
			anchorY: 0,
			angularVel: mental.angularVel,
			bobFreqScale: mental.haloBobFreqScale,
			orbitRadiusScale: mental.orbitRadiusScale,
			orbitWobble: mental.orbitWobble,
			headYawDeg: this.headYawDeg,
			headPitchDeg: this.headPitchDeg,
			haloSwayDeg: physicsSnapshot.angles.halo_sway ?? 0,
		});

		this.lampBrightness = clamp(mental.lampBrightnessMod + this.lampManualBias * 0.65, 0.25, 1.45);
		this.coreBrightness = clamp(mental.coreBrightnessMod + this.lampManualBias * 0.45, 0.25, 1.42);

		const camAlpha = dt > 0 ? 1 - Math.exp((-dt * 5.0) / CAMERA_TWEEN_SEC) : 1;
		this.cameraState.centerX += (this.cameraTarget.centerX - this.cameraState.centerX) * camAlpha;
		this.cameraState.centerY += (this.cameraTarget.centerY - this.cameraState.centerY) * camAlpha;
		this.cameraState.visibleHeight +=
			(this.cameraTarget.visibleHeight - this.cameraState.visibleHeight) * camAlpha;

		if (this.rig) {
			this.lastFrame = evaluateLumireFrame(this.rig, {
				timeSec: this.elapsedSec,
				hoverPhase: this.hoverPhase,
				swayPhase: this.swayPhase,
				haloBobPhase: this.haloBobPhase,
				headYawDeg: this.headYawDeg,
				headPitchDeg: this.headPitchDeg,
				headRollDeg: this.headRollDeg,
				bodyYawDeg: this.bodyYawDeg,
				bodyPitchDeg: this.bodyPitchDeg,
				bodyRollDeg: this.bodyRollDeg,
				mental,
				halo: haloSnapshot,
				physics: physicsSnapshot,
				lampBrightness: this.lampBrightness,
				coreBrightness: this.coreBrightness,
			});

			this.renderer.syncCanvasSize();
			const camTransform = this.computeCameraTransform();
			this.renderer.render(this.lastFrame, camTransform, {
				backgroundMode: this.backgroundMode,
				timeSec: this.elapsedSec,
			});
		}

		return this.lastFrame;
	}

	computeCameraTransform(): LumireCameraTransform {
		const { width, height } = this.renderer.getViewportCssSize();
		const vw = Math.max(1, width);
		const vh = Math.max(1, height);
		const availW = Math.max(1, vw - this.viewportInset.right);
		const availH = Math.max(1, vh - this.viewportInset.bottom);

		const pxPerWorld = availH / Math.max(1, this.cameraState.visibleHeight);
		const screenCenterX = availW * 0.5;
		const screenCenterY = availH * 0.5;

		const scaleX = (2 * pxPerWorld) / vw;
		const offsetX = (2 * (screenCenterX - this.cameraState.centerX * pxPerWorld)) / vw - 1;
		const scaleY = -(2 * pxPerWorld) / vh;
		const offsetY = 1 - (2 * (screenCenterY - this.cameraState.centerY * pxPerWorld)) / vh;

		return {
			scaleX,
			offsetX,
			scaleY,
			offsetY,
			pxPerWorld,
			screenCenterX,
			screenCenterY,
		};
	}

	hitTestWorldDetail(worldX: number, worldY: number): LumireHitDetail | null {
		if (!this.lastFrame) return null;
		const zones = this.lastFrame.hitZones;

		for (const id of ["head", "core"] as const) {
			const zone = zones.find((z) => z.id === id);
			if (zone && Math.hypot(worldX - zone.x, worldY - zone.y) <= zone.radius) {
				return { zone: id };
			}
		}
		for (const zone of zones) {
			if (zone.id === "rune_card" && Math.hypot(worldX - zone.x, worldY - zone.y) <= zone.radius) {
				return { zone: "halo" };
			}
		}

		const ribbonL = this.lastFrame.parts.find((p) => p.part.id === "ribbon_L_front");
		if (ribbonL) {
			const hitL = hitTestDeformedPartDetail(
				ribbonL,
				worldX,
				worldY,
				this.partAlphaMasks.get("ribbon_L_front") ?? null,
			);
			if (hitL) return { zone: "ribbon_L", u: hitL.u, v: hitL.v };
		}
		const ribbonR = this.lastFrame.parts.find((p) => p.part.id === "ribbon_R_front");
		if (ribbonR) {
			const hitR = hitTestDeformedPartDetail(
				ribbonR,
				worldX,
				worldY,
				this.partAlphaMasks.get("ribbon_R_front") ?? null,
			);
			if (hitR) return { zone: "ribbon_R", u: hitR.u, v: hitR.v };
		}

		const haloZone = zones.find((z) => z.id === "halo");
		if (haloZone) {
			const rx = Math.max(1, haloZone.rx ?? haloZone.radius);
			const ry = Math.max(1, haloZone.ry ?? haloZone.radius);
			const nx = (worldX - haloZone.x) / rx;
			const ny = (worldY - haloZone.y) / ry;
			if (nx * nx + ny * ny <= 1.0) {
				return { zone: "halo" };
			}
		}

		return null;
	}

	hitTestWorld(worldX: number, worldY: number): LumireHitZoneId | null {
		return this.hitTestWorldDetail(worldX, worldY)?.zone ?? null;
	}

	hitTestClientDetail(cssX: number, cssY: number): LumireHitDetail | null {
		if (!this.lastFrame) return null;
		const cam = this.computeCameraTransform();
		const worldX = (cssX - cam.screenCenterX) / cam.pxPerWorld + this.cameraState.centerX;
		const worldY = (cssY - cam.screenCenterY) / cam.pxPerWorld + this.cameraState.centerY;
		return this.hitTestWorldDetail(worldX, worldY);
	}

	worldToClient(worldX: number, worldY: number): { readonly x: number; readonly y: number } {
		const cam = this.computeCameraTransform();
		return {
			x: (worldX - this.cameraState.centerX) * cam.pxPerWorld + cam.screenCenterX,
			y: (worldY - this.cameraState.centerY) * cam.pxPerWorld + cam.screenCenterY,
		};
	}

	private recordFps(frameMs: number): void {
		this.fpsSamples.push(frameMs);
		const cutoff = frameMs - 1000;
		while (this.fpsSamples.length > 0 && this.fpsSamples[0]! < cutoff) {
			this.fpsSamples.shift();
		}
		if (this.fpsSamples.length >= 2) {
			const span = frameMs - this.fpsSamples[0]!;
			if (span > 0) {
				this.fps = Math.round(((this.fpsSamples.length - 1) * 1000) / span);
			}
		}
	}

	getTelemetry(): LumireTelemetry {
		const phys = this.physics.getSnapshot();
		const mentalSnap = this.mentalState.getSnapshot();
		return {
			phase: "floating",
			mentalState: this.mentalState.targetState,
			haloAngularVel: this.haloSolver.currentAngularVel,
			lampBrightness: this.lampBrightness,
			coreBrightness: this.coreBrightness,
			bodyBrightness: mentalSnap.bodyBrightness,
			nightTintAmount: mentalSnap.nightTintAmount,
			fps: this.fps,
			gazeWeight: this.gazeWeight,
			headYaw: this.headYawDeg,
			headPitch: this.headPitchDeg,
			headRoll: this.headRollDeg,
			bodyYaw: this.bodyYawDeg,
			bodyPitch: this.bodyPitchDeg,
			bodyRoll: this.bodyRollDeg,
			partCount: this.rig ? this.rig.templates.length : 0,
			ribbonFlutter: {
				left: phys.flutter.ribbon_L_front?.amp ?? 0,
				right: phys.flutter.ribbon_R_flow?.amp ?? 0,
			},
			ribbonSilk: {
				left: phys.silkWind.ribbon_L_front ?? null,
				right: phys.silkWind.ribbon_R_flow ?? null,
			},
		};
	}
}

class LumireStageController implements LumireStageHandle {
	private readonly rigUrl: string;
	private readonly assetBaseUrl: string | undefined;
	private readonly fetchTimeoutMs: number;
	private readonly pointerContainer: HTMLElement | null;
	private readonly onLoadStateChange: ((state: LumireLoadState) => void) | undefined;

	private readonly engine = new LumireEngine();
	private canvas: HTMLCanvasElement | null = null;
	private loadState: LumireLoadState = { status: "loading" };
	private reducedMotion: boolean;
	private inViewport = true;
	private pageVisible: boolean;
	private mediaQuery: MediaQueryList | null = null;
	private intersectionObserver: IntersectionObserver | null = null;
	private contextLostTimer: ReturnType<typeof setTimeout> | null = null;
	private inFlightAbort: AbortController | null = null;
	private loadGeneration = 0;
	private domListenersBound = false;
	private destroyed = false;

	constructor(options: CreateLumireStageOptions) {
		this.rigUrl = options.rigUrl;
		this.assetBaseUrl = options.assetBaseUrl;
		this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
		this.pointerContainer = options.pointerContainer ?? null;
		this.onLoadStateChange = options.onLoadStateChange;
		this.engine.setBackgroundMode(options.backgroundMode ?? "transparent");

		const systemReduced =
			typeof window !== "undefined" && typeof window.matchMedia === "function"
				? window.matchMedia("(prefers-reduced-motion: reduce)").matches
				: false;
		this.reducedMotion = options.reducedMotion ?? systemReduced;
		this.pageVisible = typeof document !== "undefined" ? !document.hidden : true;
	}

	private readonly onWindowPointerMove = (event: PointerEvent): void => {
		if (this.reducedMotion || !this.inViewport || !this.pageVisible) return;
		const target = this.pointerContainer ?? this.canvas;
		if (!target) return;
		const rect = target.getBoundingClientRect();
		const [nx, ny] = normalizePointerToRect(event.clientX, event.clientY, rect);
		this.engine.setPointer(nx, ny, true);
	};

	private readonly onPointerLeave = (): void => {
		this.engine.setPointer(0, 0, false);
	};

	private readonly onVisibilityChange = (): void => {
		this.pageVisible = typeof document !== "undefined" ? !document.hidden : true;
		this.syncLoop();
	};

	private readonly onReducedMotionChange = (event: MediaQueryListEvent): void => {
		this.reducedMotion = event.matches;
		if (this.reducedMotion) {
			this.engine.stop();
			this.engine.setPointer(0, 0, false);
			this.engine.renderStaticPose();
		} else {
			this.syncLoop();
		}
	};

	private shouldRun(): boolean {
		return (
			!this.destroyed &&
			this.loadState.status === "ready" &&
			!this.reducedMotion &&
			this.inViewport &&
			this.pageVisible &&
			!this.engine.renderer.isContextLost()
		);
	}

	private syncLoop(): void {
		if (this.shouldRun()) {
			this.engine.start();
		} else {
			this.engine.stop();
		}
	}

	private setLoadState(next: LumireLoadState): void {
		if (this.destroyed) return;
		this.loadState = next;
		this.onLoadStateChange?.(next);
	}

	private bindDomListeners(canvas: HTMLCanvasElement): void {
		if (this.domListenersBound) return;
		if (typeof window !== "undefined") {
			window.addEventListener("pointermove", this.onWindowPointerMove, { passive: true });
			window.addEventListener("blur", this.onPointerLeave);
			if (typeof window.matchMedia === "function") {
				this.mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
				this.mediaQuery.addEventListener?.("change", this.onReducedMotionChange);
			}
		}
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", this.onVisibilityChange);
			document.documentElement?.addEventListener("pointerleave", this.onPointerLeave);
		}
		if (typeof IntersectionObserver !== "undefined") {
			this.intersectionObserver = new IntersectionObserver((entries) => {
				const entry = entries[0];
				if (!entry) return;
				this.inViewport = entry.isIntersecting;
				this.syncLoop();
			});
			this.intersectionObserver.observe(canvas);
		}
		this.domListenersBound = true;
	}

	private unbindDomListeners(): void {
		if (!this.domListenersBound) return;
		if (typeof window !== "undefined") {
			window.removeEventListener("pointermove", this.onWindowPointerMove);
			window.removeEventListener("blur", this.onPointerLeave);
		}
		if (this.mediaQuery) {
			this.mediaQuery.removeEventListener?.("change", this.onReducedMotionChange);
			this.mediaQuery = null;
		}
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this.onVisibilityChange);
			document.documentElement?.removeEventListener("pointerleave", this.onPointerLeave);
		}
		if (this.intersectionObserver) {
			this.intersectionObserver.disconnect();
			this.intersectionObserver = null;
		}
		this.domListenersBound = false;
	}

	attach(canvas: HTMLCanvasElement): void {
		if (this.destroyed) return;
		this.unbindDomListeners();
		this.engine.stop();
		this.inFlightAbort?.abort();
		this.inFlightAbort = null;
		this.canvas = canvas;

		const supported = this.engine.attachCanvas(canvas);
		if (!supported) {
			this.setLoadState({ status: "unsupported_webgl2" });
			return;
		}

		this.bindDomListeners(canvas);
		this.engine.renderer.setOnContextLost(() => {
			if (this.destroyed) return;
			this.engine.stop();
			if (this.contextLostTimer) clearTimeout(this.contextLostTimer);
			this.contextLostTimer = setTimeout(() => {
				if (this.destroyed || !this.engine.renderer.isContextLost()) return;
				this.setLoadState({
					status: "error",
					message: "WebGL2 context lost",
					retryable: true,
				});
			}, CONTEXT_LOST_GRACE_MS);
		});
		this.engine.renderer.setOnContextRestored(() => {
			if (this.contextLostTimer) {
				clearTimeout(this.contextLostTimer);
				this.contextLostTimer = null;
			}
			if (!this.destroyed) {
				this.engine.stepFrame(0);
				this.syncLoop();
			}
		});

		const abort = new AbortController();
		this.inFlightAbort = abort;
		const generation = ++this.loadGeneration;
		this.setLoadState({ status: "loading" });

		void this.engine
			.loadAssets(this.rigUrl, this.assetBaseUrl, {
				signal: abort.signal,
				timeoutMs: this.fetchTimeoutMs,
			})
			.then(() => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				if (this.reducedMotion) {
					this.engine.renderStaticPose();
				} else {
					this.engine.stepFrame(0);
				}
				this.setLoadState({ status: "ready" });
				this.syncLoop();
			})
			.catch((err: unknown) => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				const message = err instanceof Error ? err.message : String(err);
				this.setLoadState({ status: "error", message, retryable: true });
			})
			.finally(() => {
				if (this.inFlightAbort === abort) {
					this.inFlightAbort = null;
				}
			});
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.loadGeneration += 1;
		if (this.contextLostTimer) {
			clearTimeout(this.contextLostTimer);
			this.contextLostTimer = null;
		}
		this.inFlightAbort?.abort();
		this.inFlightAbort = null;
		this.unbindDomListeners();
		this.engine.destroy();
		this.canvas = null;
	}

	setExpression(expression: string): void {
		if (this.destroyed) return;
		this.engine.setExpression(expression);
		if (this.reducedMotion && this.loadState.status === "ready") {
			this.engine.renderStaticPose();
		}
	}

	setGlasses(_visible: boolean): void {
		void _visible;
	}

	setCameraPreset(preset: LumireCameraPreset): void {
		if (this.destroyed) return;
		this.engine.setCameraPreset(preset);
		if (this.reducedMotion && this.loadState.status === "ready") {
			this.engine.renderStaticPose();
		}
	}

	getLoadState(): LumireLoadState {
		return this.loadState;
	}

	getTelemetry(): LumireTelemetry {
		return this.engine.getTelemetry();
	}
}

export function createLumireLive2DEngine(options: CreateLumireStageOptions): LumireStageHandle {
	return new LumireStageController(options);
}
