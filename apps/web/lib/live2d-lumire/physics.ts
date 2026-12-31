import type {
	LumirePhysicsChainConfig,
	LumirePhysicsSnapshot,
	LumireRibbonFlutterSnapshot,
	LumireSilkWindSnapshot,
} from "./types";

export const FIXED_SUBSTEP_SEC = 1 / 120;
export const MAX_FRAME_DT_SEC = 1 / 30;
export const GRAVITY_ACCEL = 9.81;

const MAX_NORMALIZED_VEL = 24;
const ZERO_SCALE_EXTRA_DAMPING = 5.0;

// Overdamped second-order silk airflow parameters (ζ >= 1.15 guarantees zero reverse overshoot)
const SILK_DRIFT_K = 6.76;
const SILK_DRIFT_C = 5.98;
const SILK_WAKE_K = 7.5625;
const SILK_WAKE_C = 6.49;
const SILK_WAVE_DEFAULT_SPEED = 0.62;
const SILK_WAVE_DEFAULT_SIGMA = 0.19;
const SILK_MAX_ACTIVE_WAVES = 3;
const SILK_SHIMMER_DECAY_RATE = 2.15;
const SILK_SHIMMER_MAX = 0.12;

interface SilkWaveInternal {
	vStart: number;
	vCenter: number;
	speed: number;
	sigma: number;
	age: number;
	amp: number;
	dir: number;
	kind: "click" | "wake";
}

interface SilkWindInternal {
	waves: SilkWaveInternal[];
	driftX: number;
	driftVelX: number;
	driftLift: number;
	driftLiftVel: number;
	shimmer: number;
	wakeX: number;
	wakeVelX: number;
	wakeLift: number;
	wakeLiftVel: number;
	wakeV: number;
	wakeWaveCooldown: number;
}

interface NormalizedChainConfig {
	readonly id: string;
	readonly mode: "chain" | "dangle";
	readonly segments: number;
	readonly stiffness: number;
	readonly damping: number;
	readonly gravity: number;
	readonly gravityDroop: number;
	readonly windFlutter: number;
	readonly maxAngleDeg: number;
	readonly liftSensitivity: number;
	readonly turbulenceSensitivity: number;
	readonly inertiaGain: number;
	readonly phaseOffset: number;
	readonly dangleStiffness: number;
	readonly dangleDamping: number;
	readonly maxDanglePx: number;
}

interface SegmentState {
	angleDeg: number;
	velocityDegPerSec: number;
}

interface ChainRuntimeState {
	readonly config: NormalizedChainConfig;
	readonly segments: SegmentState[];
	angleDeg: number;
	velocityDegPerSec: number;
	liftOffset: number;
	liftVelocity: number;
	dangleY: number;
	dangleVelY: number;
	silkWind: SilkWindInternal | null;
	externalImpulseDegPerSec: number;
	externalLiftImpulse: number;
	prevDriveX: number;
	prevHoverLift: number;
	initialized: boolean;
}

export interface PhysicsSolverState {
	readonly chains: ChainRuntimeState[];
	readonly byId: Map<string, ChainRuntimeState>;
	elapsedSec: number;
}

export interface PhysicsStepInput {
	readonly headYawDeg?: number;
	readonly headPitchDeg?: number;
	readonly bodyYawDeg?: number;
	readonly hoverLift?: number;
	readonly bodyLiftVel?: number;
	readonly updraft?: number;
	readonly windStrength?: number;
	readonly turbulence?: number;
	readonly timeSec?: number;
	readonly physicsScale?: number;
}

export interface RibbonWindWaveOptions {
	readonly vClick?: number;
	readonly strength?: number;
	readonly physicsScale?: number;
	readonly dir?: number;
}

function createSilkWindState(): SilkWindInternal {
	return {
		waves: [],
		driftX: 0,
		driftVelX: 0,
		driftLift: 0,
		driftLiftVel: 0,
		shimmer: 0,
		wakeX: 0,
		wakeVelX: 0,
		wakeLift: 0,
		wakeLiftVel: 0,
		wakeV: 0.5,
		wakeWaveCooldown: 0,
	};
}

function isRibbonChainId(chainId: string): boolean {
	return chainId.includes("ribbon");
}

function clamp(v: number, min: number, max: number): number {
	return v < min ? min : v > max ? max : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
	return v !== undefined && Number.isFinite(v) ? v : fallback;
}

export const DEFAULT_PHYSICS_CHAINS: readonly LumirePhysicsChainConfig[] = Object.freeze([
	{
		id: "mantle_back",
		mode: "chain",
		segments: 3,
		stiffness: 20,
		damping: 3.4,
		gravity: 1.05,
		gravityDroop: 0.72,
		windFlutter: 0.85,
		maxAngleDeg: 26,
		liftSensitivity: 0.75,
		turbulenceSensitivity: 0.9,
		inertiaGain: 155,
		phaseOffset: 0.2,
	},
	{
		id: "wing_sleeve_L",
		mode: "chain",
		segments: 3,
		stiffness: 18,
		damping: 3.1,
		gravity: 0.82,
		gravityDroop: 0.65,
		windFlutter: 1.15,
		maxAngleDeg: 32,
		liftSensitivity: 1.25,
		turbulenceSensitivity: 1.15,
		inertiaGain: 180,
		phaseOffset: 0.7,
	},
	{
		id: "wing_sleeve_R",
		mode: "chain",
		segments: 3,
		stiffness: 18,
		damping: 3.1,
		gravity: 0.82,
		gravityDroop: 0.65,
		windFlutter: 1.15,
		maxAngleDeg: 32,
		liftSensitivity: 1.25,
		turbulenceSensitivity: 1.15,
		inertiaGain: 180,
		phaseOffset: 2.1,
	},
	{
		id: "ribbon_L_front",
		mode: "chain",
		segments: 3,
		stiffness: 14.5,
		damping: 2.6,
		gravity: 0.68,
		gravityDroop: 0.58,
		windFlutter: 1.45,
		maxAngleDeg: 40,
		liftSensitivity: 1.45,
		turbulenceSensitivity: 1.45,
		inertiaGain: 75,
		phaseOffset: 1.3,
	},
	{
		id: "ribbon_L_back",
		mode: "chain",
		segments: 3,
		stiffness: 13.5,
		damping: 2.5,
		gravity: 0.62,
		gravityDroop: 0.55,
		windFlutter: 1.55,
		maxAngleDeg: 42,
		liftSensitivity: 1.5,
		turbulenceSensitivity: 1.5,
		inertiaGain: 80,
		phaseOffset: 2.8,
	},
	{
		id: "ribbon_R_flow",
		mode: "chain",
		segments: 3,
		stiffness: 14.0,
		damping: 2.55,
		gravity: 0.65,
		gravityDroop: 0.56,
		windFlutter: 1.5,
		maxAngleDeg: 40,
		liftSensitivity: 1.45,
		turbulenceSensitivity: 1.45,
		inertiaGain: 75,
		phaseOffset: 4.0,
	},
	{
		id: "arm_L",
		mode: "dangle",
		segments: 2,
		stiffness: 22,
		damping: 4.0,
		gravity: 1.15,
		gravityDroop: 0.45,
		windFlutter: 0.25,
		maxAngleDeg: 18,
		liftSensitivity: 0.85,
		turbulenceSensitivity: 0.42,
		inertiaGain: 95,
		phaseOffset: 0.9,
		dangleStiffness: 24,
		dangleDamping: 4.4,
		maxDanglePx: 22,
	},
	{
		id: "arm_R",
		mode: "dangle",
		segments: 2,
		stiffness: 22,
		damping: 4.0,
		gravity: 1.15,
		gravityDroop: 0.45,
		windFlutter: 0.25,
		maxAngleDeg: 18,
		liftSensitivity: 0.85,
		turbulenceSensitivity: 0.42,
		inertiaGain: 95,
		phaseOffset: 2.4,
		dangleStiffness: 24,
		dangleDamping: 4.4,
		maxDanglePx: 22,
	},
	{
		id: "leg_L",
		mode: "dangle",
		segments: 2,
		stiffness: 16,
		damping: 3.3,
		gravity: 1.35,
		gravityDroop: 0.6,
		windFlutter: 0.18,
		maxAngleDeg: 16,
		liftSensitivity: 1.1,
		turbulenceSensitivity: 0.35,
		inertiaGain: 115,
		phaseOffset: 1.6,
		dangleStiffness: 19,
		dangleDamping: 3.6,
		maxDanglePx: 34,
	},
	{
		id: "leg_R",
		mode: "dangle",
		segments: 2,
		stiffness: 16,
		damping: 3.3,
		gravity: 1.35,
		gravityDroop: 0.6,
		windFlutter: 0.18,
		maxAngleDeg: 16,
		liftSensitivity: 1.1,
		turbulenceSensitivity: 0.35,
		inertiaGain: 115,
		phaseOffset: 3.1,
		dangleStiffness: 19,
		dangleDamping: 3.6,
		maxDanglePx: 34,
	},
	{
		id: "halo_sway",
		mode: "chain",
		segments: 1,
		stiffness: 28,
		damping: 4.6,
		gravity: 0.35,
		gravityDroop: 0.2,
		windFlutter: 0.35,
		maxAngleDeg: 14,
		liftSensitivity: 0.9,
		turbulenceSensitivity: 0.8,
		inertiaGain: 110,
		phaseOffset: 0.4,
	},
]);

function normalizeChainConfig(raw: LumirePhysicsChainConfig): NormalizedChainConfig {
	const mode = raw.mode === "dangle" ? "dangle" : "chain";
	const segments = clamp(Math.round(finiteOr(raw.segments, mode === "dangle" ? 2 : 3)), 1, 3);
	return {
		id: String(raw.id),
		mode,
		segments,
		stiffness: Math.max(1, finiteOr(raw.stiffness, 18)),
		damping: Math.max(0.2, finiteOr(raw.damping, 3.2)),
		gravity: Math.max(0, finiteOr(raw.gravity, 0.9)),
		gravityDroop: clamp(finiteOr(raw.gravityDroop, 0.5), 0, 2),
		windFlutter: Math.max(0, finiteOr(raw.windFlutter, 0.8)),
		maxAngleDeg: Math.max(1, finiteOr(raw.maxAngleDeg, 28)),
		liftSensitivity: Math.max(0, finiteOr(raw.liftSensitivity, 1.0)),
		turbulenceSensitivity: Math.max(0, finiteOr(raw.turbulenceSensitivity, 1.0)),
		inertiaGain: Math.max(10, finiteOr(raw.inertiaGain, 160)),
		phaseOffset: finiteOr(raw.phaseOffset, 0),
		dangleStiffness: Math.max(2, finiteOr(raw.dangleStiffness, 20)),
		dangleDamping: Math.max(0.5, finiteOr(raw.dangleDamping, 3.8)),
		maxDanglePx: Math.max(2, finiteOr(raw.maxDanglePx, 28)),
	};
}

export function createPhysicsState(
	customChains?: readonly LumirePhysicsChainConfig[],
): PhysicsSolverState {
	const mergedMap = new Map<string, NormalizedChainConfig>();
	for (const def of DEFAULT_PHYSICS_CHAINS) {
		mergedMap.set(def.id, normalizeChainConfig(def));
	}
	if (Array.isArray(customChains)) {
		for (const item of customChains) {
			if (!item || !item.id) continue;
			const base = mergedMap.get(item.id);
			mergedMap.set(item.id, normalizeChainConfig({ ...base, ...item }));
		}
	}

	const chains: ChainRuntimeState[] = [];
	const byId = new Map<string, ChainRuntimeState>();
	for (const config of mergedMap.values()) {
		const segments: SegmentState[] = Array.from({ length: config.segments }, () => ({
			angleDeg: 0,
			velocityDegPerSec: 0,
		}));
		const entry: ChainRuntimeState = {
			config,
			segments,
			angleDeg: 0,
			velocityDegPerSec: 0,
			liftOffset: 0,
			liftVelocity: 0,
			dangleY: 0,
			dangleVelY: 0,
			silkWind: isRibbonChainId(config.id) ? createSilkWindState() : null,
			externalImpulseDegPerSec: 0,
			externalLiftImpulse: 0,
			prevDriveX: 0,
			prevHoverLift: 0,
			initialized: false,
		};
		chains.push(entry);
		byId.set(config.id, entry);
	}

	return {
		chains,
		byId,
		elapsedSec: 0,
	};
}

export function resetPhysicsState(state: PhysicsSolverState): void {
	state.elapsedSec = 0;
	for (const entry of state.chains) {
		entry.angleDeg = 0;
		entry.velocityDegPerSec = 0;
		entry.liftOffset = 0;
		entry.liftVelocity = 0;
		entry.dangleY = 0;
		entry.dangleVelY = 0;
		if (entry.silkWind) {
			entry.silkWind = createSilkWindState();
		}
		entry.externalImpulseDegPerSec = 0;
		entry.externalLiftImpulse = 0;
		entry.prevDriveX = 0;
		entry.prevHoverLift = 0;
		entry.initialized = false;
		for (const seg of entry.segments) {
			seg.angleDeg = 0;
			seg.velocityDegPerSec = 0;
		}
	}
}

export function injectPhysicsImpulse(
	state: PhysicsSolverState,
	chainId: string,
	impulseDegPerSec: number,
	physicsScale = 1,
): void {
	const entry = state.byId.get(chainId);
	if (!entry || !Number.isFinite(impulseDegPerSec)) return;
	const scale = clamp(finiteOr(physicsScale, 1), 0, 2);
	if (scale <= 0) return;
	const clampedImpulse = clamp(impulseDegPerSec * scale, -480, 480);
	entry.velocityDegPerSec += clampedImpulse;
	const seg0 = entry.segments[0];
	if (seg0) {
		seg0.velocityDegPerSec += clampedImpulse;
	}
}

export function injectRibbonWindWave(
	state: PhysicsSolverState,
	chainId: string,
	options: RibbonWindWaveOptions = {},
): void {
	const entry = state.byId.get(chainId);
	if (!entry || !entry.silkWind) return;
	const scale = clamp(finiteOr(options.physicsScale, 1), 0, 2);
	if (scale <= 0) return;

	const rawStrength = finiteOr(options.strength, 1.0);
	if (rawStrength <= 0) return;
	const s = clamp(rawStrength, 0.1, 1.8) * Math.min(scale, 1.35);
	const vStart = clamp(finiteOr(options.vClick, 0.3), 0.15, 0.85);
	const sideSign = chainId.includes("_R") ? 1 : chainId.includes("_L") ? -1 : 1;
	const dir =
		options.dir !== undefined && Number.isFinite(options.dir) && options.dir !== 0
			? options.dir > 0
				? 1
				: -1
			: sideSign;

	const sw = entry.silkWind;
	for (const w of sw.waves) {
		w.amp *= 0.68;
	}
	sw.waves.push({
		vStart,
		vCenter: vStart,
		speed: SILK_WAVE_DEFAULT_SPEED,
		sigma: SILK_WAVE_DEFAULT_SIGMA,
		age: 0,
		amp: clamp(s, 0.15, 1.25),
		dir,
		kind: "click",
	});
	if (sw.waves.length > SILK_MAX_ACTIVE_WAVES) {
		sw.waves.splice(0, sw.waves.length - SILK_MAX_ACTIVE_WAVES);
	}

	const availDrift = Math.max(0.25, 1.0 - Math.abs(sw.driftX) * 0.52);
	sw.driftVelX = clamp(sw.driftVelX + dir * 3.1 * s * availDrift, -4.4, 4.4);
	const availLift = Math.max(0.25, 1.0 - sw.driftLift * 0.55);
	sw.driftLiftVel = clamp(sw.driftLiftVel + 2.4 * s * availLift, 0, 3.4);

	sw.shimmer = clamp(sw.shimmer * 0.5 + 0.105 * Math.min(s, 1.15), 0, SILK_SHIMMER_MAX);
}

export function injectRibbonWake(
	state: PhysicsSolverState,
	chainId: string,
	vxNorm: number,
	vyNorm = 0,
	vHover = 0.5,
	dtSec = 1 / 60,
	physicsScale = 1,
): void {
	const entry = state.byId.get(chainId);
	if (!entry || !entry.silkWind) return;
	const scale = clamp(finiteOr(physicsScale, 1), 0, 2);
	if (scale <= 0) return;

	const vx = clamp(finiteOr(vxNorm, 0), -1.0, 1.0);
	const vy = clamp(finiteOr(vyNorm, 0), -1.0, 1.0);
	const speed = Math.hypot(vx, vy);
	if (speed < 0.03) return;

	const dt = clamp(finiteOr(dtSec, 1 / 60), 1 / 240, 0.05);
	const sw = entry.silkWind;
	const clampedV = clamp(finiteOr(vHover, 0.5), 0.15, 0.88);
	sw.wakeV += (clampedV - sw.wakeV) * Math.min(1, dt * 14);

	const sameDirHeadroom =
		vx * sw.wakeX > 0 ? Math.max(0.18, 1.0 - Math.abs(sw.wakeX) * 0.82) : 1.0;
	const effScale = Math.min(scale, 1.4);
	sw.wakeVelX = clamp(sw.wakeVelX + vx * 38.0 * dt * effScale * sameDirHeadroom, -4.8, 4.8);

	const liftPush = (Math.abs(vx) * 8.5 + Math.max(0, -vy) * 9.0) * dt * effScale;
	sw.wakeLiftVel = clamp(sw.wakeLiftVel + liftPush, -2.0, 2.8);

	if (sw.wakeWaveCooldown <= 0 && speed >= 0.2) {
		const dir = Math.abs(vx) >= 0.06 ? (vx > 0 ? 1 : -1) : chainId.includes("_R") ? 1 : -1;
		const wakeAmp = clamp(speed * 0.42 * effScale, 0.18, 0.44);
		sw.waves.push({
			vStart: clampedV,
			vCenter: clampedV,
			speed: 0.58,
			sigma: 0.21,
			age: 0,
			amp: wakeAmp,
			dir,
			kind: "wake",
		});
		if (sw.waves.length > SILK_MAX_ACTIVE_WAVES) {
			sw.waves.splice(0, sw.waves.length - SILK_MAX_ACTIVE_WAVES);
		}
		sw.shimmer = clamp(Math.max(sw.shimmer, wakeAmp * 0.14), 0, SILK_SHIMMER_MAX);
		sw.wakeWaveCooldown = 0.28;
	}
}

export function injectLiftImpulse(
	state: PhysicsSolverState,
	strength = 1.0,
	physicsScale = 1,
): void {
	if (!Number.isFinite(strength)) return;
	const scale = clamp(finiteOr(physicsScale, 1), 0, 2);
	if (scale <= 0) return;
	const clamped = clamp(strength, -3, 3) * scale;
	for (const entry of state.chains) {
		const sens = entry.config.liftSensitivity;
		if (sens <= 0) continue;
		entry.liftVelocity += clamped * sens * 2.4;
		if (entry.config.mode === "dangle") {
			entry.dangleVelY += clamped * sens * 34;
		} else {
			const dir = entry.config.id.includes("_R") ? 1 : -1;
			const impulse = clamped * sens * 42 * dir;
			const seg0 = entry.segments[0];
			if (seg0) seg0.velocityDegPerSec += impulse;
		}
	}
}

export function injectTurbulenceImpulse(
	state: PhysicsSolverState,
	strength = 1.0,
	physicsScale = 1,
): void {
	if (!Number.isFinite(strength)) return;
	const scale = clamp(finiteOr(physicsScale, 1), 0, 2);
	if (scale <= 0) return;
	const clamped = clamp(strength, 0, 3) * scale;
	for (const entry of state.chains) {
		const sens = entry.config.turbulenceSensitivity;
		if (sens <= 0) continue;
		const sign =
			Math.sin(state.elapsedSec * 9.7 + entry.config.phaseOffset * 2.3) >= 0 ? 1 : -1;
		const delta = sign * clamped * sens * 95;
		const seg0 = entry.segments[0];
		if (seg0) seg0.velocityDegPerSec += delta;
		entry.liftVelocity += clamped * sens * 1.6;
		if (entry.config.mode === "dangle") {
			entry.dangleVelY += clamped * sens * 18;
		}
	}
}

export function stepPhysics(
	state: PhysicsSolverState,
	dtSec: number,
	input: PhysicsStepInput = {},
): LumirePhysicsSnapshot {
	const rawDt = finiteOr(dtSec, 0);
	const clampedDt = rawDt > 0 ? Math.min(rawDt, MAX_FRAME_DT_SEC) : 0;
	const scale = clamp(finiteOr(input.physicsScale, 1), 0, 2);

	const headYawNorm = clamp(finiteOr(input.headYawDeg, 0) / 30, -1.5, 1.5);
	const headPitchNorm = clamp(finiteOr(input.headPitchDeg, 0) / 30, -1.5, 1.5);
	const bodyYawNorm = clamp(finiteOr(input.bodyYawDeg, 0) / 15, -1.5, 1.5);
	const hoverLift = clamp(finiteOr(input.hoverLift, 0), 0, 1.2);
	const explicitLiftVel = clamp(finiteOr(input.bodyLiftVel, 0), -6, 6);
	const updraft = clamp(finiteOr(input.updraft, 0), -2, 3);
	const windStrength = clamp(finiteOr(input.windStrength, 0.25), 0, 3);
	const turbulence = clamp(finiteOr(input.turbulence, 0), 0, 2.5);

	if (clampedDt > 0) {
		const steps = Math.max(1, Math.ceil(clampedDt / FIXED_SUBSTEP_SEC));
		const h = clampedDt / steps;
		const baseTime =
			input.timeSec !== undefined && Number.isFinite(input.timeSec)
				? input.timeSec
				: state.elapsedSec;
		state.elapsedSec += clampedDt;

		for (const entry of state.chains) {
			const cfg = entry.config;
			const isHalo = cfg.id === "halo_sway";
			const isDangle = cfg.mode === "dangle";
			const driveX = isHalo
				? headYawNorm * 0.9 + bodyYawNorm * 0.3
				: headYawNorm * 0.45 + bodyYawNorm * 0.85;

			if (!entry.initialized) {
				entry.prevDriveX = driveX;
				entry.prevHoverLift = hoverLift;
				entry.initialized = true;
			}

			const driveVelX = clamp(
				(driveX - entry.prevDriveX) / clampedDt,
				-MAX_NORMALIZED_VEL,
				MAX_NORMALIZED_VEL,
			);
			const derivedLiftVel = clamp((hoverLift - entry.prevHoverLift) / clampedDt, -8, 8);
			const effectiveLiftVel = Math.abs(explicitLiftVel) > 1e-4 ? explicitLiftVel : derivedLiftVel;
			entry.prevDriveX = driveX;
			entry.prevHoverLift = hoverLift;

			const inertiaAccel = scale > 0 ? -driveVelX * cfg.inertiaGain * scale : 0;
			const kEff = cfg.stiffness + cfg.gravity * GRAVITY_ACCEL;
			const dampEff = scale === 0 ? cfg.damping + ZERO_SCALE_EXTRA_DAMPING : cfg.damping;
			const sideSign = cfg.id.includes("_R") ? 1 : cfg.id.includes("_L") ? -1 : 0;
			const droopTarget = sideSign * cfg.gravityDroop * (1 - hoverLift * 0.45) * 4.5;

			for (let s = 0; s < steps; s += 1) {
				const t = baseTime + (s + 1) * h;

				const slowWave =
					Math.sin(t * 1.45 + cfg.phaseOffset) * 0.65 +
					Math.sin(t * 2.7 + cfg.phaseOffset * 1.7) * 0.35;
				const fastTurb =
					Math.sin(t * 11.5 + cfg.phaseOffset * 3.1) * 0.6 +
					Math.cos(t * 17.3 + cfg.phaseOffset * 1.9) * 0.4;
				const windForce =
					scale > 0
						? (slowWave * windStrength * cfg.windFlutter * 28 +
								fastTurb * turbulence * cfg.turbulenceSensitivity * 92 +
								sideSign * updraft * cfg.liftSensitivity * 34) *
							scale
						: 0;

				const seg0 = entry.segments[0]!;
				let a0 = finiteOr(seg0.angleDeg, 0);
				let v0 = finiteOr(seg0.velocityDegPerSec, 0);
				const acc0 = inertiaAccel + windForce - kEff * (a0 - droopTarget) - dampEff * v0;
				v0 += acc0 * h;
				a0 += v0 * h;
				if (a0 > cfg.maxAngleDeg) {
					a0 = cfg.maxAngleDeg;
					if (v0 > 0) v0 = 0;
				} else if (a0 < -cfg.maxAngleDeg) {
					a0 = -cfg.maxAngleDeg;
					if (v0 < 0) v0 = 0;
				}
				seg0.angleDeg = a0;
				seg0.velocityDegPerSec = v0;

				let prevAngle = a0;
				let prevVel = v0;
				let prevAcc = acc0;

				for (let k = 1; k < entry.segments.length; k += 1) {
					const seg = entry.segments[k]!;
					let ak = finiteOr(seg.angleDeg, 0);
					let vk = finiteOr(seg.velocityDegPerSec, 0);
					const segStiff = kEff * (1.16 + k * 0.14);
					const segDamp = dampEff * (1.05 + k * 0.08);
					const tipWind = windForce * (0.28 + k * 0.16);
					const accK =
						segStiff * (prevAngle - ak) -
						segDamp * (vk - prevVel * 0.42) -
						cfg.gravity * GRAVITY_ACCEL * 0.35 * ak -
						prevAcc * 0.18 +
						tipWind;
					vk += accK * h;
					ak += vk * h;
					const segMax = cfg.maxAngleDeg * (1 + k * 0.12);
					if (ak > segMax) {
						ak = segMax;
						if (vk > 0) vk = 0;
					} else if (ak < -segMax) {
						ak = -segMax;
						if (vk < 0) vk = 0;
					}
					seg.angleDeg = ak;
					seg.velocityDegPerSec = vk;
					prevAngle = ak;
					prevVel = vk;
					prevAcc = accK;
				}

				let lift = finiteOr(entry.liftOffset, 0);
				let liftV = finiteOr(entry.liftVelocity, 0);
				const targetLift =
					scale > 0
						? clamp(
								(updraft * 0.65 + turbulence * 0.35 + Math.max(0, effectiveLiftVel) * 0.25) *
									cfg.liftSensitivity *
									scale,
								-0.5,
								1.5,
							)
						: 0;
				const liftAcc = 18 * (targetLift - lift) - 4.2 * liftV;
				liftV += liftAcc * h;
				lift = clamp(lift + liftV * h, -0.6, 1.6);
				entry.liftOffset = lift;
				entry.liftVelocity = liftV;

				if (isDangle) {
					let dy = finiteOr(entry.dangleY, 0);
					let dvy = finiteOr(entry.dangleVelY, 0);
					const liftLagForce =
						scale > 0 ? effectiveLiftVel * cfg.liftSensitivity * 52 * scale : 0;
					const pitchPull = scale > 0 ? -headPitchNorm * 4.5 * scale : 0;
					const dStiff = cfg.dangleStiffness;
					const dDamp =
						scale === 0 ? cfg.dangleDamping + ZERO_SCALE_EXTRA_DAMPING : cfg.dangleDamping;
					const dAcc = liftLagForce + pitchPull - dStiff * dy - dDamp * dvy;
					dvy += dAcc * h;
					dy += dvy * h;
					if (dy > cfg.maxDanglePx) {
						dy = cfg.maxDanglePx;
						if (dvy > 0) dvy = 0;
					} else if (dy < -cfg.maxDanglePx * 0.6) {
						dy = -cfg.maxDanglePx * 0.6;
						if (dvy < 0) dvy = 0;
					}
					entry.dangleY = dy;
					entry.dangleVelY = dvy;
				}
			}

			if (entry.silkWind) {
				const sw = entry.silkWind;
				const driftDampExtra = scale === 0 ? ZERO_SCALE_EXTRA_DAMPING : 0;
				const cDrift = SILK_DRIFT_C + driftDampExtra;
				const cWake = SILK_WAKE_C + driftDampExtra;

				for (let s = 0; s < steps; s += 1) {
					for (let wIdx = sw.waves.length - 1; wIdx >= 0; wIdx -= 1) {
						const w = sw.waves[wIdx]!;
						w.age += h;
						w.vCenter = w.vStart + w.speed * w.age;
						if (scale === 0) {
							w.amp *= Math.exp(-h * 6.0);
						}
						if (w.vCenter > 1.56 || w.age > 3.2 || w.amp < 1e-4) {
							sw.waves.splice(wIdx, 1);
						}
					}

					let dx = finiteOr(sw.driftX, 0);
					let dvx = finiteOr(sw.driftVelX, 0);
					dvx += (-SILK_DRIFT_K * dx - cDrift * dvx) * h;
					dx = clamp(dx + dvx * h, -1.35, 1.35);
					sw.driftX = dx;
					sw.driftVelX = dvx;

					let dl = finiteOr(sw.driftLift, 0);
					let dvl = finiteOr(sw.driftLiftVel, 0);
					dvl += (-SILK_DRIFT_K * dl - cDrift * dvl) * h;
					dl = clamp(dl + dvl * h, 0, 1.25);
					sw.driftLift = dl;
					sw.driftLiftVel = dvl;

					let wx = finiteOr(sw.wakeX, 0);
					let wvx = finiteOr(sw.wakeVelX, 0);
					wvx += (-SILK_WAKE_K * wx - cWake * wvx) * h;
					wx = clamp(wx + wvx * h, -1.05, 1.05);
					sw.wakeX = wx;
					sw.wakeVelX = wvx;

					let wl = finiteOr(sw.wakeLift, 0);
					let wvl = finiteOr(sw.wakeLiftVel, 0);
					wvl += (-SILK_WAKE_K * wl - cWake * wvl) * h;
					wl = clamp(wl + wvl * h, -0.35, 1.05);
					sw.wakeLift = wl;
					sw.wakeLiftVel = wvl;
				}

				if (Math.abs(sw.driftX) < 1e-4 && Math.abs(sw.driftVelX) < 1e-4) {
					sw.driftX = 0;
					sw.driftVelX = 0;
				}
				if (Math.abs(sw.driftLift) < 1e-4 && Math.abs(sw.driftLiftVel) < 1e-4) {
					sw.driftLift = 0;
					sw.driftLiftVel = 0;
				}
				if (Math.abs(sw.wakeX) < 1e-4 && Math.abs(sw.wakeVelX) < 1e-4) {
					sw.wakeX = 0;
					sw.wakeVelX = 0;
				}
				if (Math.abs(sw.wakeLift) < 1e-4 && Math.abs(sw.wakeLiftVel) < 1e-4) {
					sw.wakeLift = 0;
					sw.wakeLiftVel = 0;
				}
				if (sw.shimmer > 0) {
					const shimmerDecay =
						scale === 0 ? SILK_SHIMMER_DECAY_RATE * 3.0 : SILK_SHIMMER_DECAY_RATE;
					sw.shimmer *= Math.exp(-clampedDt * shimmerDecay);
					if (sw.shimmer < 1e-4) sw.shimmer = 0;
				}
				if (sw.wakeWaveCooldown > 0) {
					sw.wakeWaveCooldown = Math.max(0, sw.wakeWaveCooldown - clampedDt);
				}
			}

			const lead = entry.segments[0]!;
			const tip = entry.segments[entry.segments.length - 1]!;
			entry.angleDeg = finiteOr(tip.angleDeg, 0);
			entry.velocityDegPerSec = finiteOr(lead.velocityDegPerSec, 0);
		}
	}

	return readPhysicsSnapshot(state);
}

export function readPhysicsAngles(state: PhysicsSolverState): Record<string, number> {
	const angles: Record<string, number> = {};
	for (const entry of state.chains) {
		angles[entry.config.id] = entry.angleDeg;
	}
	return angles;
}

export function readPhysicsSnapshot(state: PhysicsSolverState): LumirePhysicsSnapshot {
	const angles: Record<string, number> = {};
	const segments: Record<string, readonly [number, number, number]> = {};
	const lifts: Record<string, number> = {};
	const dangleY: Record<string, number> = {};
	const silkWind: Record<string, LumireSilkWindSnapshot> = {};
	const flutter: Record<string, LumireRibbonFlutterSnapshot> = {};

	for (const entry of state.chains) {
		const id = entry.config.id;
		angles[id] = entry.angleDeg;
		lifts[id] = entry.liftOffset;
		dangleY[id] = entry.dangleY;

		if (entry.silkWind) {
			const sw = entry.silkWind;
			const wavesCopy = sw.waves.map((w) => ({
				vStart: w.vStart,
				vCenter: w.vCenter,
				speed: w.speed,
				sigma: w.sigma,
				age: w.age,
				amp: w.amp,
				dir: w.dir,
				kind: w.kind,
			}));
			silkWind[id] = {
				waves: wavesCopy,
				driftX: sw.driftX,
				driftLift: sw.driftLift,
				shimmer: sw.shimmer,
				wakeX: sw.wakeX,
				wakeLift: sw.wakeLift,
				wakeV: sw.wakeV,
			};
			const activeClickWave =
				[...wavesCopy].reverse().find((w) => w.kind === "click") ??
				wavesCopy[wavesCopy.length - 1] ??
				null;
			const waveEnergy = wavesCopy.reduce(
				(acc, w) =>
					acc + w.amp * Math.exp(-w.age * 0.72) * (1 - clamp((w.vCenter - 0.95) / 0.53, 0, 1)),
				0,
			);
			flutter[id] = {
				amp: clamp(waveEnergy + Math.abs(sw.driftX) * 0.5 + Math.abs(sw.wakeX) * 0.4, 0, 2.0),
				vCenter: activeClickWave ? activeClickWave.vCenter : null,
				driftX: sw.driftX,
				wakeX: sw.wakeX,
				shimmer: sw.shimmer,
			};
		} else {
			flutter[id] = {
				amp: 0,
				vCenter: null,
				driftX: 0,
				wakeX: 0,
				shimmer: 0,
			};
		}

		const segs = entry.segments;
		if (segs.length >= 3) {
			segments[id] = [segs[0]!.angleDeg, segs[1]!.angleDeg, segs[2]!.angleDeg];
		} else if (segs.length === 2) {
			const a0 = segs[0]!.angleDeg;
			const a1 = segs[1]!.angleDeg;
			segments[id] = [a0, (a0 + a1) * 0.5, a1];
		} else {
			const a0 = segs[0]!.angleDeg;
			segments[id] = [a0, a0, a0];
		}
	}

	return { angles, segments, lifts, dangleY, silkWind, flutter };
}

export class PhysicsEngine {
	readonly state: PhysicsSolverState;

	constructor(customChains?: readonly LumirePhysicsChainConfig[]) {
		this.state = createPhysicsState(customChains);
	}

	reset(): void {
		resetPhysicsState(this.state);
	}

	step(dtSec: number, input?: PhysicsStepInput): LumirePhysicsSnapshot {
		return stepPhysics(this.state, dtSec, input);
	}

	injectImpulse(chainId: string, impulseDegPerSec: number, physicsScale = 1): void {
		injectPhysicsImpulse(this.state, chainId, impulseDegPerSec, physicsScale);
	}

	injectRibbonWindWave(chainId: string, options: RibbonWindWaveOptions = {}): void {
		injectRibbonWindWave(this.state, chainId, options);
	}

	injectRibbonWake(
		chainId: string,
		vxNorm: number,
		vyNorm = 0,
		vHover = 0.5,
		dtSec = 1 / 60,
		physicsScale = 1,
	): void {
		injectRibbonWake(this.state, chainId, vxNorm, vyNorm, vHover, dtSec, physicsScale);
	}

	injectLift(strength = 1.0, physicsScale = 1): void {
		injectLiftImpulse(this.state, strength, physicsScale);
	}

	injectTurbulence(strength = 1.0, physicsScale = 1): void {
		injectTurbulenceImpulse(this.state, strength, physicsScale);
	}

	getSnapshot(): LumirePhysicsSnapshot {
		return readPhysicsSnapshot(this.state);
	}

	getAngles(): Record<string, number> {
		return readPhysicsAngles(this.state);
	}
}
