import type {
	LumireMentalStateId,
	LumireMentalStateInput,
	LumireMentalStateSnapshot,
} from "./types";

export const MENTAL_STATE_IDS: readonly LumireMentalStateId[] = Object.freeze([
	"calm",
	"thinking",
	"sleep",
]);

interface MentalStatePreset {
	readonly targetAngularVel: number;
	readonly orbitRadiusScale: number;
	readonly orbitWobble: number;
	readonly headRollOffsetDeg: number;
	readonly headPitchOffsetDeg: number;
	readonly gazeWeight: number;
	readonly turbulence: number;
	readonly updraft: number;
	readonly windScale: number;
	readonly hoverAmpScale: number;
	readonly hoverFreqScale: number;
	readonly haloBobFreqScale: number;
	readonly bodyBrightness: number;
	readonly nightTintAmount: number;
	readonly haloBrightnessScale: number;
	readonly auraScale: number;
	readonly glowBoost: number;
}

type MentalPresetNumericKey = keyof MentalStatePreset;

export const MENTAL_STATE_PRESETS: Readonly<Record<LumireMentalStateId, MentalStatePreset>> =
	Object.freeze({
		calm: Object.freeze({
			targetAngularVel: 0.26,
			orbitRadiusScale: 1.0,
			orbitWobble: 0.014,
			headRollOffsetDeg: 0.0,
			headPitchOffsetDeg: 0.0,
			gazeWeight: 1.0,
			turbulence: 0.04,
			updraft: 0.04,
			windScale: 1.0,
			hoverAmpScale: 1.0,
			hoverFreqScale: 1.0,
			haloBobFreqScale: 1.0,
			bodyBrightness: 1.0,
			nightTintAmount: 0.0,
			haloBrightnessScale: 1.0,
			auraScale: 1.0,
			glowBoost: 0.0,
		}),
		thinking: Object.freeze({
			targetAngularVel: 0.96,
			orbitRadiusScale: 1.025,
			orbitWobble: 0.055,
			headRollOffsetDeg: -5.2,
			headPitchOffsetDeg: -2.2,
			gazeWeight: 1.0,
			turbulence: 0.14,
			updraft: 0.1,
			windScale: 1.16,
			hoverAmpScale: 1.06,
			hoverFreqScale: 1.12,
			haloBobFreqScale: 1.24,
			bodyBrightness: 1.02,
			nightTintAmount: 0.0,
			haloBrightnessScale: 1.06,
			auraScale: 1.18,
			glowBoost: 0.09,
		}),
		sleep: Object.freeze({
			targetAngularVel: 0.06,
			orbitRadiusScale: 0.985,
			orbitWobble: 0.005,
			headRollOffsetDeg: 0.0,
			headPitchOffsetDeg: 0.0,
			gazeWeight: 0.0,
			turbulence: 0.01,
			updraft: 0.012,
			windScale: 0.48,
			hoverAmpScale: 0.56,
			hoverFreqScale: 0.56,
			haloBobFreqScale: 0.42,
			bodyBrightness: 0.49,
			nightTintAmount: 1.0,
			haloBrightnessScale: 0.5,
			auraScale: 0.44,
			glowBoost: 0.0,
		}),
	});

const CROSSFADE_DURATION_SEC = 0.72;
const STIMULUS_DECAY_RATE = 2.4;

function clamp(v: number, min: number, max: number): number {
	return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

export function normalizeMentalStateId(state: LumireMentalStateInput): LumireMentalStateId | null {
	if (state === "dormant" || state === "sleep") return "sleep";
	if (state === "calm") return "calm";
	if (state === "thinking") return "thinking";
	return null;
}

function sampleStateLampMod(stateId: LumireMentalStateId, t: number): { lamp: number; core: number } {
	if (stateId === "sleep") {
		const wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 0.11);
		return {
			lamp: lerp(0.73, 0.79, wave),
			core: lerp(0.73, 0.79, wave),
		};
	}
	if (stateId === "calm") {
		const wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 0.22);
		return {
			lamp: lerp(0.98, 1.05, wave),
			core: lerp(0.98, 1.05, wave),
		};
	}
	const phase = t * Math.PI * 2 * 0.78;
	const raw = Math.sin(phase) * 0.85 + Math.sin(phase * 2 - 0.5) * 0.15;
	const norm = clamp((raw + 1) * 0.5, 0, 1);
	return {
		lamp: lerp(0.86, 1.18, norm),
		core: lerp(0.88, 1.16, norm),
	};
}

export class MentalStateController {
	targetState: LumireMentalStateId;
	weights: Record<LumireMentalStateId, number>;
	elapsedSec = 0;
	stimulus = 0;
	private snapshot: LumireMentalStateSnapshot;

	constructor(initialState: LumireMentalStateInput = "calm") {
		const safeState = normalizeMentalStateId(initialState) ?? "calm";
		this.targetState = safeState;
		this.weights = {
			calm: safeState === "calm" ? 1 : 0,
			thinking: safeState === "thinking" ? 1 : 0,
			sleep: safeState === "sleep" ? 1 : 0,
		};
		this.snapshot = this.evaluateSnapshot();
	}

	setState(state: LumireMentalStateInput): boolean {
		const normalized = normalizeMentalStateId(state);
		if (!normalized || this.targetState === normalized) return false;
		this.targetState = normalized;
		return true;
	}

	snapToTarget(): LumireMentalStateSnapshot {
		for (const id of MENTAL_STATE_IDS) {
			this.weights[id] = id === this.targetState ? 1 : 0;
		}
		this.snapshot = this.evaluateSnapshot();
		return this.snapshot;
	}

	triggerStimulus(strength = 0.8): void {
		if (!Number.isFinite(strength) || strength <= 0) return;
		this.stimulus = clamp(this.stimulus + strength * 0.7, 0, 1.1);
	}

	update(dtSec: number): LumireMentalStateSnapshot {
		const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
		if (dt > 0) {
			this.elapsedSec += dt;
			const alpha = 1 - Math.exp((-dt * 4.2) / CROSSFADE_DURATION_SEC);
			let sum = 0;
			for (const id of MENTAL_STATE_IDS) {
				const target = id === this.targetState ? 1 : 0;
				this.weights[id] += (target - this.weights[id]) * alpha;
				if (this.weights[id] < 1e-5) this.weights[id] = 0;
				sum += this.weights[id];
			}
			if (sum > 0) {
				for (const id of MENTAL_STATE_IDS) {
					this.weights[id] /= sum;
				}
			}

			if (this.stimulus > 0) {
				this.stimulus *= Math.exp(-dt * STIMULUS_DECAY_RATE);
				if (this.stimulus < 1e-4) this.stimulus = 0;
			}
		}

		this.snapshot = this.evaluateSnapshot();
		return this.snapshot;
	}

	private evaluateSnapshot(): LumireMentalStateSnapshot {
		const t = this.elapsedSec;
		const wCalm = this.weights.calm;
		const wThink = this.weights.thinking;
		const wSleep = this.weights.sleep;
		const stim = this.stimulus;

		const calmMod = sampleStateLampMod("calm", t);
		const thinkMod = sampleStateLampMod("thinking", t);
		const sleepMod = sampleStateLampMod("sleep", t);

		const mixPreset = (key: MentalPresetNumericKey): number =>
			MENTAL_STATE_PRESETS.calm[key] * wCalm +
			MENTAL_STATE_PRESETS.thinking[key] * wThink +
			MENTAL_STATE_PRESETS.sleep[key] * wSleep;

		let angularVel = mixPreset("targetAngularVel");
		let orbitRadiusScale = mixPreset("orbitRadiusScale");
		const orbitWobble = mixPreset("orbitWobble");
		let turbulence = mixPreset("turbulence");
		let updraft = mixPreset("updraft");
		const windScale = mixPreset("windScale");
		const hoverAmpScale = mixPreset("hoverAmpScale");
		const hoverFreqScale = mixPreset("hoverFreqScale");
		const haloBobFreqScale = mixPreset("haloBobFreqScale");
		const bodyBrightness = mixPreset("bodyBrightness");
		const nightTintAmount = mixPreset("nightTintAmount");
		const haloBrightnessScale = mixPreset("haloBrightnessScale");
		const auraScale = mixPreset("auraScale");
		let glowBoost = mixPreset("glowBoost");

		let lampBrightnessMod =
			calmMod.lamp * wCalm + thinkMod.lamp * wThink + sleepMod.lamp * wSleep;
		let coreBrightnessMod =
			calmMod.core * wCalm + thinkMod.core * wThink + sleepMod.core * wSleep;

		const headRollOffsetDeg = mixPreset("headRollOffsetDeg");
		const headPitchOffsetDeg = mixPreset("headPitchOffsetDeg");
		const gazeWeight = clamp(mixPreset("gazeWeight"), 0, 1);

		if (stim > 0) {
			angularVel += stim * 1.15;
			orbitRadiusScale += stim * 0.035;
			turbulence = clamp(turbulence + stim * 0.25, 0, 0.85);
			updraft = clamp(updraft + stim * 0.22, 0, 0.8);
			glowBoost += stim * 0.16;
			lampBrightnessMod += stim * 0.14;
			coreBrightnessMod += stim * 0.16;
		}

		return {
			state: this.targetState,
			weights: { calm: wCalm, thinking: wThink, sleep: wSleep },
			angularVel,
			orbitRadiusScale,
			orbitWobble,
			lampBrightnessMod,
			coreBrightnessMod,
			bodyBrightness,
			nightTintAmount,
			glowBoost,
			headRollOffsetDeg,
			headPitchOffsetDeg,
			gazeWeight,
			turbulence,
			updraft,
			windScale,
			hoverAmpScale,
			hoverFreqScale,
			haloBobFreqScale,
			haloBrightnessScale,
			auraScale,
			stimulus: stim,
		};
	}

	getSnapshot(): LumireMentalStateSnapshot {
		return this.snapshot;
	}
}
