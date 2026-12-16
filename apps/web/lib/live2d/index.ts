import { CameraController } from './camera';
import { LIVE_PARAM_ORDER, MODEL_PARAM_RANGES, PARAM_METADATA } from './constants';
import {
	createDefaultParams,
	evaluateRigMeshes,
	type EvaluatedRigFrame,
	type RigMeshTemplates,
} from './deformer';
import { getHitAreaCenter, hitTestAreas, PointerGestureTracker } from './hit-test';
import { ParamsMixer } from './params-mixer';
import {
	createPhysicsState,
	injectPhysicsImpulse,
	readPhysicsAngles,
	readPhysicsFrameSnapshot,
	stepPhysics,
	type PhysicsSolverState,
} from './physics';
import { WebGL2RigRenderer, type IrisMaskSampleResult } from './renderer';
import { createSeededRng, resolveSeedFromUrl } from './seeded-rng';
import type {
	CameraPreset,
	ControllableParamId,
	CreateEngineOptions,
	EngineLoadState,
	EngineStats,
	EngineUiState,
	ExpressionId,
	InputMode,
	KnownExpressionId,
	Live2DEngine,
	ModelParamId,
	ParamGroupId,
	ParamMetadata,
	RigManifest,
	ViewportInset,
} from './types';

export { LIVE_PARAM_ORDER, PARAM_METADATA };
export type {
	CameraPreset,
	ControllableParamId,
	CreateEngineOptions,
	EngineLoadState,
	EngineStats,
	EngineUiState,
	ExpressionId,
	InputMode,
	IrisMaskSampleResult,
	KnownExpressionId,
	Live2DEngine,
	ModelParamId,
	ParamGroupId,
	ParamMetadata,
	ViewportInset,
};

export interface ClientPoint {
	readonly x: number;
	readonly y: number;
}

export interface StageRect {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

const DEFAULT_RIG_URL = '/api/yuujinchou/local-live2d/kuon-shin/v2/rig.webp.json';
const DEFAULT_FETCH_TIMEOUT_MS = 8000;
const CONTEXT_LOST_GRACE_MS = 2500;
const WHEEL_ZOOM_SENSITIVITY = 0.0012;

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

/** 相对舞台容器 getBoundingClientRect() 归一化指针坐标到 [-1, 1]，避免滚屏或双栏布局视线偏移 */
export function normalizePointerToRect(
	clientX: number,
	clientY: number,
	rect: StageRect,
): readonly [number, number] {
	const safeW = Math.max(1, rect.width);
	const safeH = Math.max(1, rect.height);
	const relX = (clientX - rect.left) / safeW;
	const relY = (clientY - rect.top) / safeH;
	const normX = clamp(relX * 2 - 1, -1, 1);
	const normY = clamp(1 - relY * 2, -1, 1);
	return [normX, normY];
}

function nowMs(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isLoadEqual(a: EngineLoadState, b: EngineLoadState): boolean {
	if (a.status !== b.status) return false;
	if (a.status === 'error' && b.status === 'error') {
		return a.message === b.message && a.retryable === b.retryable;
	}
	return true;
}

function isLockedSetEqual(
	a: ReadonlySet<ControllableParamId>,
	b: ReadonlySet<ControllableParamId>,
): boolean {
	if (a.size !== b.size) return false;
	for (const id of a) {
		if (!b.has(id)) return false;
	}
	return true;
}

class Live2DEngineImpl implements Live2DEngine {
	private readonly rigUrl: string;
	private readonly assetBaseUrl: string | undefined;
	private readonly fetchTimeoutMs: number;
	private readonly resolvedSeed: string | null;
	private readonly pointerContainer: HTMLElement | null;
	private readonly enableWheelZoom: boolean;
	private readonly onLoadStateChange: ((state: EngineLoadState) => void) | undefined;
	private readonly onContextLostCallback: (() => void) | undefined;

	private readonly renderer = new WebGL2RigRenderer();
	private readonly gesture = new PointerGestureTracker();
	private readonly listeners = new Set<() => void>();

	private canvas: HTMLCanvasElement | null = null;
	private manifest: RigManifest | null = null;
	private templates: RigMeshTemplates | null = null;
	private camera: CameraController | null = null;
	private physics: PhysicsSolverState | null = null;
	private mixer: ParamsMixer | null = null;
	private lastEvaluatedFrame: EvaluatedRigFrame | null = null;

	private loadState: EngineLoadState = { status: 'loading' };
	private debugIrisMask = false;
	private pendingInset: ViewportInset = {};
	private pendingCameraPreset: CameraPreset = 'bust';
	private pendingPointerTarget: readonly [number, number] | null = null;

	private preLoadInputMode: InputMode = 'pointer';
	private preLoadExpression: ExpressionId | null = null;
	private preLoadGlasses = false;
	private preLoadPhysicsScale = 1.0;
	private readonly preLoadLocked = new Map<ControllableParamId, number>();
	private readonly fallbackParams: Record<ModelParamId, number> = createDefaultParams();

	private reducedMotion: boolean;
	private inViewport = true;
	private pageVisible = true;
	private mediaQuery: MediaQueryList | null = null;
	private intersectionObserver: IntersectionObserver | null = null;
	private contextLostTimer: ReturnType<typeof setTimeout> | null = null;

	private uiState: EngineUiState;
	private rafId: number | null = null;
	private lastFrameMs = 0;
	private breezeElapsedSec = 0;
	private loadGeneration = 0;
	private inFlightLoad: Promise<void> | null = null;
	private inFlightAbort: AbortController | null = null;
	private domListenersBound = false;
	private destroyed = false;

	constructor(options: CreateEngineOptions = {}) {
		this.rigUrl = options.rigUrl ?? DEFAULT_RIG_URL;
		this.assetBaseUrl = options.assetBaseUrl;
		this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
		this.resolvedSeed = resolveSeedFromUrl(options.seed);
		this.pointerContainer = options.pointerContainer ?? null;
		this.enableWheelZoom = options.enableWheelZoom ?? false;
		this.onLoadStateChange = options.onLoadStateChange;
		this.onContextLostCallback = options.onContextLost;

		const systemReduced =
			typeof window !== 'undefined' && typeof window.matchMedia === 'function'
				? window.matchMedia('(prefers-reduced-motion: reduce)').matches
				: false;
		this.reducedMotion = options.reducedMotion ?? systemReduced;
		this.pageVisible = typeof document !== 'undefined' ? !document.hidden : true;

		this.uiState = this.buildUiStateSnapshot(new Set<ControllableParamId>());
	}

	private updatePointerFromClient(clientX: number, clientY: number): void {
		const target = this.pointerContainer ?? this.canvas;
		if (!target) return;
		const rect = target.getBoundingClientRect();
		const [normX, normY] = normalizePointerToRect(clientX, clientY, rect);
		this.pendingPointerTarget = [normX, normY];
		this.mixer?.setPointerTarget(normX, normY);
	}

	private readonly onWindowPointerMove = (event: PointerEvent): void => {
		if (this.reducedMotion || !this.inViewport || !this.pageVisible) return;
		this.updatePointerFromClient(event.clientX, event.clientY);
	};

	private readonly onPointerLeaveWindow = (): void => {
		this.mixer?.notifyPointerLeave(nowMs());
	};

	private readonly onWindowBlur = (): void => {
		this.gesture.cancel();
		this.mixer?.notifyPointerLeave(nowMs());
	};

	private readonly onVisibilityChange = (): void => {
		this.pageVisible = typeof document !== 'undefined' ? !document.hidden : true;
		this.syncAnimationLoop();
	};

	private readonly onReducedMotionChange = (event: MediaQueryListEvent): void => {
		this.setReducedMotion(event.matches);
	};

	private readonly onCanvasPointerDown = (event: PointerEvent): void => {
		if (!this.canvas) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		this.gesture.begin(event.pointerId, event.clientX, event.clientY, event.timeStamp);
		try {
			this.canvas.setPointerCapture?.(event.pointerId);
		} catch {}
	};

	private readonly onCanvasPointerMove = (event: PointerEvent): void => {
		if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
			this.gesture.cancel(event.pointerId);
			return;
		}
		const outcome = this.gesture.move(event.pointerId, event.clientX, event.clientY);
		if (!outcome.dragging || !this.camera) return;
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.panByScreenDelta(outcome.deltaX, outcome.deltaY, width, height, nowMs());
		if (this.reducedMotion) this.renderCurrentStaticFrame();
	};

	private readonly onCanvasPointerUp = (event: PointerEvent): void => {
		const outcome = this.gesture.end(event.pointerId, event.clientX, event.clientY, event.timeStamp);
		if (this.canvas) {
			try {
				if (this.canvas.hasPointerCapture?.(event.pointerId)) {
					this.canvas.releasePointerCapture?.(event.pointerId);
				}
			} catch {}
		}
		if (outcome !== 'click' || !this.canvas || !this.camera || !this.manifest || !this.mixer) {
			return;
		}
		const frame = this.ensureEvaluatedFrame();
		if (!frame) return;
		const rect = this.canvas.getBoundingClientRect();
		const cssX = event.clientX - rect.left;
		const cssY = event.clientY - rect.top;
		const { width, height } = this.renderer.getViewportCssSize();
		const [lx, ly] = this.camera.screenToLogical(cssX, cssY, width, height);
		const hitId = hitTestAreas(frame, this.manifest.hitAreas, lx, ly);
		if (hitId) {
			this.mixer.triggerHitReaction(hitId);
			this.flushMixerImpulses();
		}
	};

	private readonly onCanvasPointerCancel = (event: PointerEvent): void => {
		this.gesture.cancel(event.pointerId);
	};

	private readonly onCanvasLostPointerCapture = (event: PointerEvent): void => {
		this.gesture.cancel(event.pointerId);
	};

	private readonly onCanvasWheel = (event: WheelEvent): void => {
		if (!this.enableWheelZoom) return;
		event.preventDefault();
		if (!this.camera) return;
		const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY);
		this.camera.zoomByFactor(factor, nowMs());
		if (this.reducedMotion) this.renderCurrentStaticFrame();
	};

	private readonly onAnimationFrame = (frameNowMs: number): void => {
		this.rafId = null;
		if (this.destroyed || !this.shouldRunAnimationLoop()) return;

		const dtSec = this.lastFrameMs > 0 ? Math.max(0, (frameNowMs - this.lastFrameMs) / 1000) : 0;
		this.lastFrameMs = frameNowMs;

		this.stepAndRender(frameNowMs, dtSec);
		this.scheduleNextFrame();
	};

	private shouldRunAnimationLoop(): boolean {
		return (
			!this.destroyed &&
			this.loadState.status === 'ready' &&
			!this.reducedMotion &&
			this.inViewport &&
			this.pageVisible &&
			!this.renderer.isContextLost()
		);
	}

	private syncAnimationLoop(): void {
		if (this.shouldRunAnimationLoop()) {
			this.lastFrameMs = nowMs();
			this.scheduleNextFrame();
		} else {
			this.stopLoop();
		}
	}

	private bindDomListeners(canvas: HTMLCanvasElement): void {
		if (this.domListenersBound) return;
		if (typeof window !== 'undefined') {
			window.addEventListener('pointermove', this.onWindowPointerMove, { passive: true });
			window.addEventListener('blur', this.onWindowBlur);
			if (typeof window.matchMedia === 'function') {
				this.mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
				this.mediaQuery.addEventListener?.('change', this.onReducedMotionChange);
			}
		}
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
			document.documentElement?.addEventListener('pointerleave', this.onPointerLeaveWindow);
		}
		if (typeof IntersectionObserver !== 'undefined') {
			this.intersectionObserver = new IntersectionObserver((entries) => {
				const entry = entries[0];
				if (!entry) return;
				this.inViewport = entry.isIntersecting;
				this.syncAnimationLoop();
			});
			this.intersectionObserver.observe(canvas);
		}
		canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
		canvas.addEventListener('pointermove', this.onCanvasPointerMove);
		canvas.addEventListener('pointerup', this.onCanvasPointerUp);
		canvas.addEventListener('pointercancel', this.onCanvasPointerCancel);
		canvas.addEventListener('lostpointercapture', this.onCanvasLostPointerCapture);
		if (this.enableWheelZoom) {
			canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });
		}
		this.domListenersBound = true;
	}

	private unbindDomListeners(): void {
		if (!this.domListenersBound) return;
		if (typeof window !== 'undefined') {
			window.removeEventListener('pointermove', this.onWindowPointerMove);
			window.removeEventListener('blur', this.onWindowBlur);
		}
		if (this.mediaQuery) {
			this.mediaQuery.removeEventListener?.('change', this.onReducedMotionChange);
			this.mediaQuery = null;
		}
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
			document.documentElement?.removeEventListener('pointerleave', this.onPointerLeaveWindow);
		}
		if (this.intersectionObserver) {
			this.intersectionObserver.disconnect();
			this.intersectionObserver = null;
		}
		if (this.canvas) {
			this.canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
			this.canvas.removeEventListener('pointermove', this.onCanvasPointerMove);
			this.canvas.removeEventListener('pointerup', this.onCanvasPointerUp);
			this.canvas.removeEventListener('pointercancel', this.onCanvasPointerCancel);
			this.canvas.removeEventListener('lostpointercapture', this.onCanvasLostPointerCapture);
			if (this.enableWheelZoom) {
				this.canvas.removeEventListener('wheel', this.onCanvasWheel);
			}
		}
		this.gesture.cancel();
		this.domListenersBound = false;
	}

	private stopLoop(): void {
		if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		this.lastFrameMs = 0;
	}

	private scheduleNextFrame(): void {
		if (!this.shouldRunAnimationLoop() || this.rafId !== null || typeof requestAnimationFrame !== 'function') {
			return;
		}
		this.rafId = requestAnimationFrame(this.onAnimationFrame);
	}

	private buildUiStateSnapshot(lockedParams: ReadonlySet<ControllableParamId>): EngineUiState {
		return {
			load: this.loadState,
			inputMode: this.mixer ? this.mixer.getInputMode() : this.preLoadInputMode,
			expression: this.mixer ? this.mixer.getExpression() : (this.preLoadExpression ?? 'calm_truth'),
			glassesVisible: this.mixer ? this.mixer.getGlassesVisible() : this.preLoadGlasses,
			cameraPreset: this.camera ? this.camera.getPreset() : this.pendingCameraPreset,
			physicsScale: this.mixer ? this.mixer.getPhysicsScale() : this.preLoadPhysicsScale,
			lockedParams,
			reducedMotion: this.reducedMotion,
			debugIrisMask: this.debugIrisMask,
		};
	}

	private reconcileUiState(): void {
		if (this.destroyed) return;
		const prev = this.uiState;
		const nextLockedCandidate = this.mixer
			? this.mixer.getLockedParamIds()
			: new Set<ControllableParamId>(this.preLoadLocked.keys());
		const lockedChanged = !isLockedSetEqual(prev.lockedParams, nextLockedCandidate);
		const lockedParams = lockedChanged ? nextLockedCandidate : prev.lockedParams;

		const candidate = this.buildUiStateSnapshot(lockedParams);
		const loadChanged = !isLoadEqual(prev.load, candidate.load);
		if (
			!lockedChanged &&
			!loadChanged &&
			prev.inputMode === candidate.inputMode &&
			prev.expression === candidate.expression &&
			prev.glassesVisible === candidate.glassesVisible &&
			prev.cameraPreset === candidate.cameraPreset &&
			prev.physicsScale === candidate.physicsScale &&
			prev.reducedMotion === candidate.reducedMotion &&
			prev.debugIrisMask === candidate.debugIrisMask
		) {
			return;
		}

		this.uiState = candidate;
		if (loadChanged) {
			this.onLoadStateChange?.(candidate.load);
		}
		for (const listener of [...this.listeners]) {
			listener();
		}
	}

	private flushMixerImpulses(): void {
		if (!this.mixer || !this.physics) return;
		const impulses = this.mixer.consumePendingImpulses();
		if (impulses.length === 0) return;
		const scale = this.mixer.getPhysicsScale();
		for (const imp of impulses) {
			injectPhysicsImpulse(this.physics, imp.chainId, imp.impulseDegPerSec, scale);
		}
	}

	private ensureEvaluatedFrame(): EvaluatedRigFrame | null {
		if (!this.templates || !this.mixer) return null;
		const snapshot = this.physics ? readPhysicsFrameSnapshot(this.physics) : undefined;
		const angles = snapshot ? snapshot.angles : {};
		const frame = evaluateRigMeshes(
			this.templates,
			this.mixer.getCurrentParams(),
			angles,
			snapshot,
			{
				breezeTimeSec: this.breezeElapsedSec,
				physicsScale: this.mixer.getPhysicsScale(),
			},
		);
		this.lastEvaluatedFrame = frame;
		return frame;
	}

	private stepAndRender(frameNowMs: number, dtSec: number): void {
		if (!this.templates || !this.camera || !this.physics || !this.mixer) return;

		if (Number.isFinite(dtSec) && dtSec > 0) {
			this.breezeElapsedSec += Math.min(dtSec, 0.1);
		}
		const stepResult = this.mixer.step(dtSec, frameNowMs);

		const scale = this.mixer.getPhysicsScale();
		for (const imp of stepResult.impulses) {
			injectPhysicsImpulse(this.physics, imp.chainId, imp.impulseDegPerSec, scale);
		}

		const physicsAngles = stepPhysics(this.physics, dtSec, stepResult.params, scale);
		const physicsSnapshot = readPhysicsFrameSnapshot(this.physics);
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.step(frameNowMs);
		const cameraTransform = this.camera.computeTransform(width, height);
		const frame = evaluateRigMeshes(
			this.templates,
			stepResult.params,
			physicsAngles,
			physicsSnapshot,
			{
				breezeTimeSec: this.breezeElapsedSec,
				physicsScale: scale,
			},
		);
		this.lastEvaluatedFrame = frame;

		if (!this.renderer.isContextLost()) {
			this.renderer.renderFrame(
				frame,
				cameraTransform,
				{ left: stepResult.params.ParamEyeLOpen, right: stepResult.params.ParamEyeROpen },
				this.debugIrisMask,
				{
					yawNorm: stepResult.params.ParamAngleX / 30,
					pitchNorm: stepResult.params.ParamAngleY / 30,
				},
			);
			this.renderer.recordFrameTimestamp(frameNowMs);
			this.camera.markFirstFrameRendered();
		}

		if (stepResult.uiChanged) {
			this.reconcileUiState();
		}
	}

	private renderCurrentStaticFrame(): void {
		if (!this.templates || !this.camera || !this.mixer || this.renderer.isContextLost()) return;
		this.renderer.syncCanvasSize();
		const { width, height } = this.renderer.getViewportCssSize();
		this.camera.step(nowMs() + 1000);
		const cameraTransform = this.camera.computeTransform(width, height);
		const frame = this.ensureEvaluatedFrame();
		if (!frame) return;
		const params = this.mixer.getCurrentParams();
		this.renderer.renderFrame(
			frame,
			cameraTransform,
			{ left: params.ParamEyeLOpen, right: params.ParamEyeROpen },
			this.debugIrisMask,
			{
				yawNorm: params.ParamAngleX / 30,
				pitchNorm: params.ParamAngleY / 30,
			},
		);
	}

	private applyPreLoadPreferences(mixer: ParamsMixer): void {
		if (this.pendingPointerTarget) {
			mixer.setPointerTarget(this.pendingPointerTarget[0], this.pendingPointerTarget[1]);
		}
		mixer.setPhysicsScale(this.preLoadPhysicsScale);
		if (this.preLoadExpression !== null) {
			mixer.setExpression(this.preLoadExpression);
		}
		if (this.preLoadGlasses) {
			mixer.setGlasses(true);
		}
		for (const [id, val] of this.preLoadLocked.entries()) {
			mixer.setParam(id, val);
		}
		if (this.preLoadInputMode !== 'pointer') {
			mixer.setInputMode(this.preLoadInputMode);
		}
		if (this.reducedMotion) {
			mixer.snapStaticPose();
		}
		mixer.consumePendingImpulses();
		mixer.consumeUiDirty();
	}

	private startLoad(): Promise<void> {
		if (this.destroyed || !this.canvas || this.loadState.status === 'unsupported_webgl2') {
			return Promise.resolve();
		}
		this.inFlightAbort?.abort();
		const abortController = new AbortController();
		this.inFlightAbort = abortController;

		const generation = ++this.loadGeneration;
		this.loadState = { status: 'loading' };
		this.reconcileUiState();

		const task = this.renderer
			.loadAssets(this.rigUrl, this.assetBaseUrl, {
				signal: abortController.signal,
				timeoutMs: this.fetchTimeoutMs,
			})
			.then((loaded) => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				this.manifest = loaded.manifest;
				this.templates = loaded.templates;

				const camera = new CameraController(loaded.manifest.cameras);
				const t0 = nowMs();
				camera.setViewportInset(this.pendingInset, t0);
				if (this.pendingCameraPreset !== 'bust') {
					camera.setPreset(this.pendingCameraPreset, t0);
					camera.step(t0 + 1000);
				}
				this.camera = camera;

				this.physics = createPhysicsState(loaded.manifest);
				const mixer = new ParamsMixer(loaded.manifest, createSeededRng(this.resolvedSeed));
				this.applyPreLoadPreferences(mixer);
				this.mixer = mixer;

				if (this.reducedMotion) {
					this.renderCurrentStaticFrame();
				} else {
					this.stepAndRender(t0, 0);
				}
				this.loadState = { status: 'ready' };
				this.reconcileUiState();
				this.lastFrameMs = t0;
				this.syncAnimationLoop();
			})
			.catch((err: unknown) => {
				if (this.destroyed || generation !== this.loadGeneration) return;
				const message = err instanceof Error ? err.message : String(err);
				this.loadState = { status: 'error', message, retryable: true };
				this.reconcileUiState();
			})
			.finally(() => {
				if (this.inFlightLoad === task) {
					this.inFlightLoad = null;
				}
				if (this.inFlightAbort === abortController) {
					this.inFlightAbort = null;
				}
			});

		this.inFlightLoad = task;
		return task;
	}

	attach(canvas: HTMLCanvasElement): void {
		if (this.destroyed) return;
		this.unbindDomListeners();
		this.stopLoop();
		this.inFlightAbort?.abort();
		this.inFlightAbort = null;
		this.loadGeneration += 1;
		this.inFlightLoad = null;
		this.canvas = canvas;

		const supported = this.renderer.attach(canvas);
		if (!supported) {
			this.loadState = { status: 'unsupported_webgl2' };
			this.reconcileUiState();
			return;
		}

		this.bindDomListeners(canvas);
		this.renderer.setOnContextLost(() => {
			if (this.destroyed) return;
			this.stopLoop();
			this.onContextLostCallback?.();
			if (this.contextLostTimer) clearTimeout(this.contextLostTimer);
			this.contextLostTimer = setTimeout(() => {
				if (this.destroyed || !this.renderer.isContextLost()) return;
				this.loadState = {
					status: 'error',
					message: 'WebGL2 context lost',
					retryable: true,
				};
				this.reconcileUiState();
			}, CONTEXT_LOST_GRACE_MS);
		});
		this.renderer.setOnContextRestored(() => {
			if (this.contextLostTimer) {
				clearTimeout(this.contextLostTimer);
				this.contextLostTimer = null;
			}
			if (!this.destroyed) {
				this.renderCurrentStaticFrame();
				this.syncAnimationLoop();
			}
		});

		void this.startLoad();
	}

	retryLoad(): Promise<void> {
		if (this.destroyed || !this.canvas || this.loadState.status === 'unsupported_webgl2') {
			return Promise.resolve();
		}
		if (this.inFlightLoad) {
			return this.inFlightLoad;
		}
		return this.startLoad();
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

		this.stopLoop();
		this.unbindDomListeners();
		this.renderer.destroy();

		this.listeners.clear();
		this.canvas = null;
		this.manifest = null;
		this.templates = null;
		this.camera = null;
		this.physics = null;
		this.mixer = null;
		this.lastEvaluatedFrame = null;
	}

	subscribe(listener: () => void): () => void {
		if (this.destroyed) {
			return () => {};
		}
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	getState(): EngineUiState {
		return this.uiState;
	}

	readParams(out: Float32Array): void {
		const count = Math.min(out.length, LIVE_PARAM_ORDER.length);
		if (this.mixer && count === LIVE_PARAM_ORDER.length) {
			this.mixer.readControllableParams(out);
			return;
		}
		const source = this.mixer ? this.mixer.getCurrentParams() : this.fallbackParams;
		for (let i = 0; i < count; i += 1) {
			const id = LIVE_PARAM_ORDER[i]!;
			out[i] = source[id];
		}
	}

	get stats(): EngineStats {
		return {
			fps: this.renderer.getFps(),
			textureBytes: this.renderer.getTextureBytes(),
			glObjectCount: this.renderer.getGlObjectCount(),
			cameraZoom: this.camera?.getZoom() ?? 1,
		};
	}

	setParam(id: ControllableParamId, value: number): void {
		if (this.destroyed || !Number.isFinite(value)) return;
		if (this.mixer) {
			this.mixer.setParam(id, value);
			if (this.reducedMotion) this.renderCurrentStaticFrame();
			this.reconcileUiState();
			return;
		}
		const range = MODEL_PARAM_RANGES[id];
		const clamped = clamp(value, range.min, range.max);
		if (this.preLoadInputMode === 'showcase') {
			this.preLoadInputMode = 'pointer';
		}
		this.preLoadLocked.set(id, clamped);
		this.fallbackParams[id] = clamped;
		this.reconcileUiState();
	}

	unlockParam(id: ControllableParamId): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.unlockParam(id);
			if (this.reducedMotion) this.renderCurrentStaticFrame();
			this.reconcileUiState();
			return;
		}
		if (this.preLoadLocked.delete(id)) {
			this.fallbackParams[id] = MODEL_PARAM_RANGES[id].defaultValue;
			this.reconcileUiState();
		}
	}

	resetParams(): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.resetParams();
			if (this.reducedMotion) this.renderCurrentStaticFrame();
			this.reconcileUiState();
			return;
		}
		for (const id of this.preLoadLocked.keys()) {
			this.fallbackParams[id] = MODEL_PARAM_RANGES[id].defaultValue;
		}
		this.preLoadLocked.clear();
		this.preLoadPhysicsScale = 1.0;
		this.reconcileUiState();
	}

	setInputMode(mode: InputMode): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.setInputMode(mode);
			this.flushMixerImpulses();
		} else {
			this.preLoadInputMode = mode;
			if (mode === 'showcase') {
				this.preLoadLocked.clear();
			}
		}
		this.reconcileUiState();
	}

	setExpression(expression: ExpressionId): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.setExpression(expression);
			this.flushMixerImpulses();
			if (this.reducedMotion) {
				this.mixer.snapStaticPose();
				this.renderCurrentStaticFrame();
			}
		} else {
			if (this.preLoadInputMode === 'showcase') {
				this.preLoadInputMode = 'pointer';
			}
			this.preLoadExpression = expression;
		}
		this.reconcileUiState();
	}

	setGlasses(visible: boolean): void {
		if (this.destroyed) return;
		if (this.mixer) {
			this.mixer.setGlasses(visible);
			if (this.reducedMotion) {
				this.mixer.snapStaticPose();
				this.renderCurrentStaticFrame();
			}
		} else {
			if (this.preLoadInputMode === 'showcase') {
				this.preLoadInputMode = 'pointer';
			}
			this.preLoadGlasses = visible;
		}
		this.reconcileUiState();
	}

	setCameraPreset(preset: CameraPreset): void {
		if (this.destroyed) return;
		this.pendingCameraPreset = preset;
		this.camera?.setPreset(preset, nowMs());
		if (this.reducedMotion) {
			this.renderCurrentStaticFrame();
		}
		this.reconcileUiState();
	}

	resetCamera(): void {
		if (this.destroyed) return;
		this.camera?.resetCamera(nowMs());
		if (this.reducedMotion) {
			this.renderCurrentStaticFrame();
		}
	}

	setPhysicsScale(scale: number): void {
		if (this.destroyed || !Number.isFinite(scale)) return;
		if (this.mixer) {
			this.mixer.setPhysicsScale(scale);
		} else {
			this.preLoadPhysicsScale = clamp(scale, 0, 2);
		}
		this.reconcileUiState();
	}

	setViewportInset(inset: ViewportInset): void {
		if (this.destroyed) return;
		this.pendingInset = { ...inset };
		this.camera?.setViewportInset(inset, nowMs());
		if (this.reducedMotion) {
			this.renderCurrentStaticFrame();
		}
	}

	setReducedMotion(enabled: boolean): void {
		if (this.destroyed || this.reducedMotion === enabled) return;
		this.reducedMotion = enabled;
		if (enabled && this.loadState.status === 'ready') {
			this.mixer?.snapStaticPose();
			this.renderCurrentStaticFrame();
		}
		this.syncAnimationLoop();
		this.reconcileUiState();
	}

	setDebugIrisMask(enabled: boolean): void {
		if (this.destroyed || this.debugIrisMask === enabled) return;
		this.debugIrisMask = enabled;
		this.reconcileUiState();
		if (this.loadState.status === 'ready') {
			this.renderCurrentStaticFrame();
		}
	}
}

export function createLive2DEngine(options?: CreateEngineOptions): Live2DEngine {
	return new Live2DEngineImpl(options);
}

export { getHitAreaCenter, readPhysicsAngles };
