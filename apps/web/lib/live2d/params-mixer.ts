import {
	LIVE_PARAM_ORDER,
	MODEL_PARAM_IDS,
	MODEL_PARAM_RANGES,
} from './constants';
import { createDefaultParams } from './deformer';
import type { SeededRng } from './seeded-rng';
import { ShowcaseChoreographer, type ShowcaseSnapshot } from './showcase';
import type {
	ControllableParamId,
	ExpressionId,
	EyeOpenParamId,
	InputMode,
	ModelParamId,
	RigExpression,
	RigExpressionImpulse,
	RigManifest,
} from './types';

const BREATH_PERIOD_SEC = 4.0;
const BLINK_MIN_INTERVAL_SEC = 2.5;
const BLINK_MAX_INTERVAL_SEC = 6.0;
const BLINK_MIN_DURATION_SEC = 0.16;
const BLINK_MAX_DURATION_SEC = 0.22;
const DOUBLE_BLINK_CHANCE = 0.16;
const DOUBLE_BLINK_GAP_SEC = 0.09;
const POINTER_LEAVE_CENTER_DELAY_MS = 1000;
const GLASSES_TRANSITION_SEC = 0.22;

const ADDITIVE_PARAMS: readonly ModelParamId[] = [
	'ParamAngleX',
	'ParamAngleY',
	'ParamAngleZ',
	'ParamBodyAngleX',
	'ParamBodyAngleY',
	'ParamBodyAngleZ',
	'ParamEyeBallX',
	'ParamEyeBallY',
	'ParamBrowLY',
	'ParamBrowRY',
	'ParamBrowLAngle',
	'ParamBrowRAngle',
	'ParamMouthForm',
];

const EYE_OPEN_PARAMS: readonly EyeOpenParamId[] = ['ParamEyeLOpen', 'ParamEyeROpen'];

const MAX_OVERRIDE_PARAMS: readonly ModelParamId[] = [
	'ParamMouthOpenY',
	'ParamEyeLSmile',
	'ParamEyeRSmile',
	'ParamEyeStarScale',
];

export interface MixerStepResult {
	readonly params: Readonly<Record<ModelParamId, number>>;
	readonly impulses: readonly RigExpressionImpulse[];
	readonly uiChanged: boolean;
}

interface ExpressionBlendState {
	fromId: ExpressionId;
	toId: ExpressionId;
	elapsedSec: number;
	durationSec: number;
}

interface ActiveReaction {
	readonly kind: 'ahoge' | 'face' | 'badge_torso';
	elapsedSec: number;
	readonly durationSec: number;
}

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function clampParam(id: ModelParamId, value: number): number {
	const range = MODEL_PARAM_RANGES[id];
	return clamp(value, range.min, range.max);
}

function smoothstep(t: number): number {
	const x = clamp(t, 0, 1);
	return x * x * (3 - 2 * x);
}

function expLerp(current: number, target: number, lambda: number, dtSec: number): number {
	if (dtSec <= 0) return current;
	const factor = 1 - Math.exp(-lambda * dtSec);
	return current + (target - current) * factor;
}

export class ParamsMixer {
	private readonly expressionsById = new Map<ExpressionId, RigExpression>();
	private readonly rng: SeededRng;
	private readonly showcase: ShowcaseChoreographer;

	private inputMode: InputMode = 'pointer';
	private readonly defaultExpression: ExpressionId;
	private expression: ExpressionId;
	private glassesVisible = false;
	private glassesValue = 0;
	private physicsScale = 1.0;

	private readonly lockedParams = new Map<ControllableParamId, number>();
	private showcaseSnapshot: ShowcaseSnapshot | null = null;

	private exprBlend: ExpressionBlendState;

	private breathElapsedSec = 0;
	private idleElapsedSec = 0;

	private blinkTimerSec = 0;
	private nextBlinkWaitSec = 3.2;
	private blinkActive = false;
	private blinkElapsedSec = 0;
	private blinkDurationSec = 0.18;
	private pendingDoubleBlink = false;
	private doubleBlinkGapRemainingSec = 0;

	private pointerTargetX = 0;
	private pointerTargetY = 0;
	private pointerHeadX = 0;
	private pointerHeadY = 0;
	private pointerEyeX = 0;
	private pointerEyeY = 0;
	private pointerLeftAtMs: number | null = null;

	private reactions: ActiveReaction[] = [];
	private pendingImpulses: RigExpressionImpulse[] = [];
	private currentParams: Record<ModelParamId, number> = createDefaultParams();
	private uiDirty = false;

	constructor(manifest: RigManifest, rng: SeededRng) {
		this.rng = rng;
		this.showcase = new ShowcaseChoreographer(rng);
		for (const expr of manifest.expressions) {
			this.expressionsById.set(expr.id, expr);
		}
		this.defaultExpression = manifest.expressions[0]?.id ?? 'calm_truth';
		this.expression = this.defaultExpression;
		this.exprBlend = {
			fromId: this.defaultExpression,
			toId: this.defaultExpression,
			elapsedSec: 1,
			durationSec: 0.28,
		};
		this.nextBlinkWaitSec = this.sampleNextBlinkInterval();
	}

	getInputMode(): InputMode {
		return this.inputMode;
	}

	getExpression(): ExpressionId {
		return this.expression;
	}

	getGlassesVisible(): boolean {
		return this.glassesVisible;
	}

	getPhysicsScale(): number {
		return this.physicsScale;
	}

	getLockedParamIds(): ReadonlySet<ControllableParamId> {
		return new Set(this.lockedParams.keys());
	}

	getCurrentParams(): Readonly<Record<ModelParamId, number>> {
		return this.currentParams;
	}

	readControllableParams(out: Float32Array): void {
		for (let i = 0; i < LIVE_PARAM_ORDER.length; i += 1) {
			const id = LIVE_PARAM_ORDER[i]!;
			out[i] = this.currentParams[id];
		}
	}

	consumeUiDirty(): boolean {
		const dirty = this.uiDirty;
		this.uiDirty = false;
		return dirty;
	}

	consumePendingImpulses(): readonly RigExpressionImpulse[] {
		if (this.pendingImpulses.length === 0) return [];
		const out = this.pendingImpulses;
		this.pendingImpulses = [];
		return out;
	}

	private getBlinkIntervalScale(): number {
		return this.expressionsById.get(this.expression)?.blinkIntervalScale ?? 1.0;
	}

	private sampleNextBlinkInterval(): number {
		return this.rng.range(BLINK_MIN_INTERVAL_SEC, BLINK_MAX_INTERVAL_SEC) * this.getBlinkIntervalScale();
	}

	private applyExpressionInternal(next: ExpressionId, emitImpulse: boolean): void {
		const spec = this.expressionsById.get(next);
		if (!spec) return;
		if (next === this.expression && this.exprBlend.toId === next) return;
		this.exprBlend = {
			fromId: this.expression,
			toId: next,
			elapsedSec: 0,
			durationSec: (spec.transitionMs ?? 280) / 1000,
		};
		this.expression = next;
		this.uiDirty = true;
		if (emitImpulse) {
			for (const imp of spec.onEnterImpulse) {
				this.pendingImpulses.push(imp);
			}
		}
	}

	private restoreShowcaseSnapshot(): ShowcaseSnapshot | null {
		const snap = this.showcaseSnapshot;
		if (!snap) return null;
		this.showcaseSnapshot = null;
		this.inputMode = snap.previousMode;
		this.glassesVisible = snap.glassesVisible;
		this.applyExpressionInternal(snap.expression, false);
		this.uiDirty = true;
		return snap;
	}

	setInputMode(mode: InputMode): void {
		if (mode === 'showcase') {
			if (this.inputMode === 'showcase') return;
			const previousMode: Exclude<InputMode, 'showcase'> = this.inputMode;
			this.showcaseSnapshot = {
				previousMode,
				expression: this.expression,
				glassesVisible: this.glassesVisible,
			};
			this.lockedParams.clear();
			this.showcase.reset();
			this.inputMode = 'showcase';
			this.uiDirty = true;
			return;
		}

		if (this.inputMode === 'showcase') {
			this.restoreShowcaseSnapshot();
			if (mode === 'pointer') {
				this.inputMode = 'pointer';
			}
			this.uiDirty = true;
			return;
		}

		if (this.inputMode !== mode) {
			this.inputMode = mode;
			this.uiDirty = true;
		}
	}

	setExpression(expression: ExpressionId): void {
		if (this.inputMode === 'showcase') {
			this.restoreShowcaseSnapshot();
		}
		this.applyExpressionInternal(expression, true);
	}

	setGlasses(visible: boolean): void {
		if (this.inputMode === 'showcase') {
			this.restoreShowcaseSnapshot();
		}
		if (this.glassesVisible !== visible) {
			this.glassesVisible = visible;
			this.uiDirty = true;
		}
	}

	/** 减少动态效果模式下直接结算表情与眼镜到目标值，便于单帧静态重绘立即生效 */
	snapStaticPose(): void {
		this.exprBlend.elapsedSec = this.exprBlend.durationSec;
		this.glassesValue = this.glassesVisible ? 1 : 0;
		this.step(0, 0);
	}

	setParam(id: ControllableParamId, value: number): void {
		if (!Number.isFinite(value)) return;
		if (this.inputMode === 'showcase') {
			this.restoreShowcaseSnapshot();
		}
		const clamped = clampParam(id, value);
		const had = this.lockedParams.has(id);
		this.lockedParams.set(id, clamped);
		this.currentParams[id] = clamped;
		if (!had) {
			this.uiDirty = true;
		}
	}

	unlockParam(id: ControllableParamId): void {
		if (this.lockedParams.delete(id)) {
			this.uiDirty = true;
		}
	}

	resetParams(): void {
		let changed = false;
		if (this.lockedParams.size > 0) {
			this.lockedParams.clear();
			changed = true;
		}
		if (this.physicsScale !== 1.0) {
			this.physicsScale = 1.0;
			changed = true;
		}
		if (changed) {
			this.uiDirty = true;
		}
	}

	setPhysicsScale(scale: number): void {
		if (!Number.isFinite(scale)) return;
		const clamped = clamp(scale, 0, 2);
		if (this.physicsScale !== clamped) {
			this.physicsScale = clamped;
			this.uiDirty = true;
		}
	}

	setPointerTarget(normX: number, normY: number): void {
		if (!Number.isFinite(normX) || !Number.isFinite(normY)) return;
		this.pointerTargetX = clamp(normX, -1, 1);
		this.pointerTargetY = clamp(normY, -1, 1);
		this.pointerLeftAtMs = null;
	}

	notifyPointerLeave(nowMs: number): void {
		this.pointerLeftAtMs = nowMs;
	}

	triggerHitReaction(areaId: string): void {
		if (areaId === 'ahoge') {
			this.pendingImpulses.push({ chainId: 'ahoge', impulseDegPerSec: 260 });
			this.pendingImpulses.push({ chainId: 'eye_jelly_L', impulseDegPerSec: 90 });
			this.pendingImpulses.push({ chainId: 'eye_jelly_R', impulseDegPerSec: 90 });
			this.reactions.push({ kind: 'ahoge', elapsedSec: 0, durationSec: 0.45 });
			return;
		}
		if (areaId === 'face') {
			this.pendingImpulses.push({ chainId: 'hair_bangs', impulseDegPerSec: 95 });
			this.pendingImpulses.push({ chainId: 'ahoge', impulseDegPerSec: 110 });
			this.pendingImpulses.push({ chainId: 'eye_jelly_L', impulseDegPerSec: 140 });
			this.pendingImpulses.push({ chainId: 'eye_jelly_R', impulseDegPerSec: 140 });
			this.reactions.push({ kind: 'face', elapsedSec: 0, durationSec: 0.36 });
			return;
		}
		if (areaId === 'badge_torso') {
			this.pendingImpulses.push({ chainId: 'badge_star', impulseDegPerSec: 240 });
			this.pendingImpulses.push({ chainId: 'skirt_pleated', impulseDegPerSec: 115 });
			this.pendingImpulses.push({ chainId: 'hair_side_L', impulseDegPerSec: 75 });
			this.pendingImpulses.push({ chainId: 'hair_side_R', impulseDegPerSec: 75 });
			this.pendingImpulses.push({ chainId: 'hair_back', impulseDegPerSec: 60 });
			this.reactions.push({ kind: 'badge_torso', elapsedSec: 0, durationSec: 0.35 });
		}
	}

	private updateBlink(dtSec: number, allowAutoBlink: boolean): number {
		const eitherEyeLocked =
			this.lockedParams.has('ParamEyeLOpen') || this.lockedParams.has('ParamEyeROpen');
		if (!allowAutoBlink || eitherEyeLocked) {
			this.blinkActive = false;
			this.pendingDoubleBlink = false;
			this.doubleBlinkGapRemainingSec = 0;
			return 1;
		}

		if (this.blinkActive) {
			this.blinkElapsedSec += dtSec;
			if (this.blinkElapsedSec >= this.blinkDurationSec) {
				this.blinkActive = false;
				this.blinkElapsedSec = 0;
				if (this.pendingDoubleBlink) {
					this.pendingDoubleBlink = false;
					this.doubleBlinkGapRemainingSec = DOUBLE_BLINK_GAP_SEC;
				} else {
					this.blinkTimerSec = 0;
					this.nextBlinkWaitSec = this.sampleNextBlinkInterval();
				}
				return 1;
			}
			const t = this.blinkElapsedSec / this.blinkDurationSec;
			return clamp(1 - Math.sin(Math.PI * t), 0, 1);
		}

		if (this.doubleBlinkGapRemainingSec > 0) {
			this.doubleBlinkGapRemainingSec -= dtSec;
			if (this.doubleBlinkGapRemainingSec <= 0) {
				this.blinkActive = true;
				this.blinkElapsedSec = 0;
				this.blinkDurationSec = this.rng.range(BLINK_MIN_DURATION_SEC, BLINK_MAX_DURATION_SEC);
			}
			return 1;
		}

		this.blinkTimerSec += dtSec;
		if (this.blinkTimerSec >= this.nextBlinkWaitSec) {
			this.blinkActive = true;
			this.blinkElapsedSec = 0;
			this.blinkDurationSec = this.rng.range(BLINK_MIN_DURATION_SEC, BLINK_MAX_DURATION_SEC);
			this.pendingDoubleBlink = this.rng.chance(DOUBLE_BLINK_CHANCE);
		}
		return 1;
	}

	private evaluateExpressionLayer(dtSec: number): {
		deltas: Partial<Record<ModelParamId, number>>;
		eyeScale: Record<EyeOpenParamId, number>;
		overrides: Partial<Record<ModelParamId, number>>;
	} {
		const eyeScale: Record<EyeOpenParamId, number> = {
			ParamEyeLOpen: 1,
			ParamEyeROpen: 1,
		};
		const deltas: Partial<Record<ModelParamId, number>> = {};
		const overrides: Partial<Record<ModelParamId, number>> = {};

		this.exprBlend.elapsedSec = Math.min(
			this.exprBlend.durationSec,
			this.exprBlend.elapsedSec + dtSec,
		);
		const t =
			this.exprBlend.durationSec > 0
				? smoothstep(this.exprBlend.elapsedSec / this.exprBlend.durationSec)
				: 1;

		const fromExpr = this.expressionsById.get(this.exprBlend.fromId);
		const toExpr = this.expressionsById.get(this.exprBlend.toId);

		for (const id of ADDITIVE_PARAMS) {
			const a = fromExpr?.paramDeltas[id] ?? 0;
			const b = toExpr?.paramDeltas[id] ?? 0;
			const v = a + (b - a) * t;
			if (Math.abs(v) > 1e-6) deltas[id] = v;
		}

		for (const id of EYE_OPEN_PARAMS) {
			const a = fromExpr?.eyeOpenScale[id] ?? 1;
			const b = toExpr?.eyeOpenScale[id] ?? 1;
			eyeScale[id] = a + (b - a) * t;
		}

		for (const id of MAX_OVERRIDE_PARAMS) {
			const defVal = MODEL_PARAM_RANGES[id].defaultValue;
			const a = fromExpr?.paramOverrides[id] ?? defVal;
			const b = toExpr?.paramOverrides[id] ?? defVal;
			const v = a + (b - a) * t;
			if (Math.abs(v - defVal) > 1e-6) overrides[id] = v;
		}

		return { deltas, eyeScale, overrides };
	}

	private evaluateReactionLayer(dtSec: number): {
		bias: Partial<Record<ModelParamId, number>>;
		eyeFactor: number;
		override: Partial<Record<ModelParamId, number>>;
	} {
		const bias: Partial<Record<ModelParamId, number>> = {};
		const override: Partial<Record<ModelParamId, number>> = {};
		let eyeFactor = 1;

		const remaining: ActiveReaction[] = [];
		for (const r of this.reactions) {
			r.elapsedSec += dtSec;
			if (r.elapsedSec >= r.durationSec) continue;
			remaining.push(r);
			const env = Math.sin(Math.PI * (r.elapsedSec / r.durationSec));
			if (r.kind === 'ahoge') {
				bias.ParamAngleY = (bias.ParamAngleY ?? 0) + 3.0 * env;
				override.ParamEyeStarScale = Math.max(override.ParamEyeStarScale ?? 1, 1 + 0.4 * env);
			} else if (r.kind === 'face') {
				bias.ParamAngleZ = (bias.ParamAngleZ ?? 0) + 5.0 * env;
				const blinkEnv = r.elapsedSec < 0.18 ? Math.sin((Math.PI * r.elapsedSec) / 0.18) : 0;
				eyeFactor *= clamp(1 - 0.85 * blinkEnv, 0, 1);
			}
		}
		this.reactions = remaining;
		return { bias, eyeFactor, override };
	}

	step(dtSec: number, nowMs: number): MixerStepResult {
		const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
		this.breathElapsedSec += safeDt;
		this.idleElapsedSec += safeDt;

		const breathValue = 0.5 * (1 - Math.cos((2 * Math.PI * this.breathElapsedSec) / BREATH_PERIOD_SEC));

		const primaryInput: Partial<Record<ModelParamId, number>> = {};
		const idleOffset: Partial<Record<ModelParamId, number>> = {};

		if (this.inputMode === 'pointer') {
			if (
				this.pointerLeftAtMs !== null &&
				nowMs - this.pointerLeftAtMs >= POINTER_LEAVE_CENTER_DELAY_MS
			) {
				this.pointerTargetX = 0;
				this.pointerTargetY = 0;
			}
			this.pointerEyeX = expLerp(this.pointerEyeX, this.pointerTargetX, 14, safeDt);
			this.pointerEyeY = expLerp(this.pointerEyeY, this.pointerTargetY, 14, safeDt);
			this.pointerHeadX = expLerp(this.pointerHeadX, this.pointerTargetX, 8.5, safeDt);
			this.pointerHeadY = expLerp(this.pointerHeadY, this.pointerTargetY, 8.5, safeDt);

			primaryInput.ParamAngleX = this.pointerHeadX * 20;
			primaryInput.ParamAngleY = this.pointerHeadY * 16;
			primaryInput.ParamAngleZ = this.pointerHeadX * -4;
			primaryInput.ParamBodyAngleX = this.pointerHeadX * 5.5;
			primaryInput.ParamBodyAngleY = this.pointerHeadY * 3.0;
			primaryInput.ParamBodyAngleZ = this.pointerHeadX * 2.5;
			primaryInput.ParamEyeBallX = this.pointerEyeX * 0.72;
			primaryInput.ParamEyeBallY = this.pointerEyeY * 0.65;

			const t = this.idleElapsedSec;
			idleOffset.ParamAngleX = Math.sin(t * 0.75) * 0.65;
			idleOffset.ParamAngleY = Math.sin(t * 0.55 + 0.9) * 0.8;
			idleOffset.ParamAngleZ = Math.sin(t * 0.45 + 1.8) * 1.0;
			idleOffset.ParamBodyAngleX = Math.sin(t * 0.5 + 0.4) * 0.6;
			idleOffset.ParamBodyAngleZ = Math.sin(t * 0.42 + 1.3) * 0.6;
		} else if (this.inputMode === 'showcase') {
			const frame = this.showcase.step(safeDt);
			if (frame.expression !== this.expression) {
				this.applyExpressionInternal(frame.expression, true);
			}
			if (frame.glassesVisible !== this.glassesVisible) {
				this.glassesVisible = frame.glassesVisible;
				this.uiDirty = true;
			}
			Object.assign(primaryInput, frame.params);
		}

		const blinkFactor = this.updateBlink(safeDt, true);
		const exprLayer = this.evaluateExpressionLayer(safeDt);
		const reactLayer = this.evaluateReactionLayer(safeDt);

		const glassesTarget = this.glassesVisible ? 1 : 0;
		const glassesStep = safeDt / GLASSES_TRANSITION_SEC;
		if (this.glassesValue < glassesTarget) {
			this.glassesValue = Math.min(glassesTarget, this.glassesValue + glassesStep);
		} else if (this.glassesValue > glassesTarget) {
			this.glassesValue = Math.max(glassesTarget, this.glassesValue - glassesStep);
		}

		const nextParams = createDefaultParams();

		for (const id of ADDITIVE_PARAMS) {
			const defVal = MODEL_PARAM_RANGES[id].defaultValue;
			const sum =
				defVal +
				(idleOffset[id] ?? 0) +
				(primaryInput[id] ?? 0) +
				(exprLayer.deltas[id] ?? 0) +
				(reactLayer.bias[id] ?? 0);
			nextParams[id] = clampParam(id, sum);
		}

		for (const id of EYE_OPEN_PARAMS) {
			const mainOpen = primaryInput[id] ?? 1;
			const prod = mainOpen * exprLayer.eyeScale[id] * blinkFactor * reactLayer.eyeFactor;
			nextParams[id] = clampParam(id, prod);
		}

		for (const id of MAX_OVERRIDE_PARAMS) {
			const defVal = MODEL_PARAM_RANGES[id].defaultValue;
			const maxVal = Math.max(
				defVal,
				primaryInput[id] ?? defVal,
				exprLayer.overrides[id] ?? defVal,
				reactLayer.override[id] ?? defVal,
			);
			nextParams[id] = clampParam(id, maxVal);
		}

		nextParams.ParamBreath = clampParam('ParamBreath', breathValue);
		nextParams.ParamGlassesVisible = clampParam('ParamGlassesVisible', this.glassesValue);

		for (const [lockedId, lockedVal] of this.lockedParams.entries()) {
			nextParams[lockedId] = lockedVal;
		}

		for (const id of MODEL_PARAM_IDS) {
			this.currentParams[id] = nextParams[id];
		}

		return {
			params: this.currentParams,
			impulses: this.consumePendingImpulses(),
			uiChanged: this.consumeUiDirty(),
		};
	}
}
