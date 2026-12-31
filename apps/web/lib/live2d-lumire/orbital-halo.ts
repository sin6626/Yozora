import type {
	LumireHaloRingState,
	LumireHaloSnapshot,
	LumireOrbitalHaloConfig,
	LumireRuneCardConfig,
	LumireRuneCardState,
} from "./types";

const DEG_TO_RAD = Math.PI / 180;

function clamp(v: number, min: number, max: number): number {
	return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

interface NormalizedRuneCard {
	readonly id: string;
	readonly baseAngleRad: number;
	readonly radiusScale: number;
	readonly verticalOffset: number;
	readonly bobAmp: number;
	readonly bobFreq: number;
	readonly tiltBaseDeg: number;
}

export interface OrbitalHaloStepInput {
	readonly anchorX?: number;
	readonly anchorY?: number;
	readonly angularVel?: number;
	readonly bobFreqScale?: number;
	readonly orbitRadiusScale?: number;
	readonly orbitWobble?: number;
	readonly headYawDeg?: number;
	readonly headPitchDeg?: number;
	readonly haloSwayDeg?: number;
}

export const DEFAULT_RUNE_CARDS: readonly LumireRuneCardConfig[] = Object.freeze([
	{
		id: "rune_card_1",
		baseAngleRad: 3.85,
		radiusScale: 1.0,
		verticalOffset: -10,
		bobAmp: 5.5,
		bobFreq: 1.25,
		tiltBaseDeg: -6,
	},
	{
		id: "rune_card_2",
		baseAngleRad: 5.58,
		radiusScale: 1.0,
		verticalOffset: -10,
		bobAmp: 6.0,
		bobFreq: 1.15,
		tiltBaseDeg: 6,
	},
	{
		id: "rune_card_3",
		baseAngleRad: 2.38,
		radiusScale: 0.96,
		verticalOffset: 8,
		bobAmp: 5.0,
		bobFreq: 1.4,
		tiltBaseDeg: -5,
	},
	{
		id: "rune_card_4",
		baseAngleRad: 0.76,
		radiusScale: 0.96,
		verticalOffset: 8,
		bobAmp: 5.5,
		bobFreq: 1.3,
		tiltBaseDeg: 5,
	},
]);

export class OrbitalHaloSolver {
	readonly centerOffsetX: number;
	readonly centerOffsetY: number;
	readonly radiusX: number;
	readonly radiusZ: number;
	readonly tiltXDeg: number;
	readonly tiltZDeg: number;
	headZIndex: number;
	readonly cards: readonly NormalizedRuneCard[];

	angleRad = 0;
	elapsedSec = 0;
	bobPhaseSec = 0;
	currentAngularVel = 0.26;
	spinBoost = 0;

	constructor(config: LumireOrbitalHaloConfig = {}) {
		this.centerOffsetX = config.centerOffsetX ?? 0;
		this.centerOffsetY = config.centerOffsetY ?? -138;
		this.radiusX = Math.max(24, config.radiusX ?? 288);
		this.radiusZ = Math.max(24, config.radiusZ ?? 298);
		this.tiltXDeg = config.tiltXDeg ?? 25;
		this.tiltZDeg = config.tiltZDeg ?? 0;
		this.headZIndex = config.headZIndex ?? 50;

		const sourceCards =
			Array.isArray(config.cards) && config.cards.length > 0 ? config.cards : DEFAULT_RUNE_CARDS;
		this.cards = sourceCards.map((c, idx) => ({
			id: String(c.id),
			baseAngleRad: c.baseAngleRad ?? (idx / Math.max(1, sourceCards.length)) * Math.PI * 2 + 0.4,
			radiusScale: c.radiusScale ?? 1.0,
			verticalOffset: c.verticalOffset ?? 0,
			bobAmp: c.bobAmp ?? 5.5,
			bobFreq: c.bobFreq ?? 1.2 + idx * 0.12,
			tiltBaseDeg: c.tiltBaseDeg ?? (idx % 2 === 0 ? -6 : 6),
		}));
	}

	setHeadZIndex(zIndex: number): void {
		if (Number.isFinite(zIndex)) {
			this.headZIndex = zIndex;
		}
	}

	triggerSpinBoost(boostRadPerSec = 1.8): void {
		if (!Number.isFinite(boostRadPerSec)) return;
		this.spinBoost = clamp(this.spinBoost + boostRadPerSec, -4.5, 5.5);
	}

	step(dtSec: number, input: OrbitalHaloStepInput = {}): LumireHaloSnapshot {
		const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
		const targetAngularVel =
			input.angularVel !== undefined && Number.isFinite(input.angularVel) ? input.angularVel : 0.26;
		const bobFreqScale = clamp(
			input.bobFreqScale !== undefined && Number.isFinite(input.bobFreqScale)
				? input.bobFreqScale
				: 1.0,
			0.25,
			2.0,
		);
		const effectiveVel = targetAngularVel + this.spinBoost;

		if (dt > 0) {
			this.elapsedSec += dt;
			this.bobPhaseSec += dt * bobFreqScale;
			this.currentAngularVel += (effectiveVel - this.currentAngularVel) * Math.min(1, dt * 8.5);
			this.angleRad = (this.angleRad + this.currentAngularVel * dt) % (Math.PI * 2000);
			if (Math.abs(this.spinBoost) > 1e-4) {
				this.spinBoost *= Math.exp(-dt * 2.6);
			} else {
				this.spinBoost = 0;
			}
		} else {
			this.currentAngularVel = effectiveVel;
		}

		return this.evaluate(input);
	}

	evaluate(input: OrbitalHaloStepInput = {}): LumireHaloSnapshot {
		const anchorX =
			input.anchorX !== undefined && Number.isFinite(input.anchorX) ? input.anchorX : 0;
		const anchorY =
			input.anchorY !== undefined && Number.isFinite(input.anchorY) ? input.anchorY : 0;
		const headYawDeg = clamp(input.headYawDeg ?? 0, -32, 32);
		const headPitchDeg = clamp(input.headPitchDeg ?? 0, -32, 32);
		const haloSwayDeg = clamp(input.haloSwayDeg ?? 0, -16, 16);
		const radiusScale = clamp(input.orbitRadiusScale ?? 1, 0.85, 1.25);
		const wobble = clamp(input.orbitWobble ?? 0.015, 0, 0.18);

		const t = this.bobPhaseSec;
		const rx = this.radiusX * radiusScale;
		const rz = this.radiusZ * radiusScale;

		const centerX = anchorX + this.centerOffsetX - headYawDeg * 0.42 + haloSwayDeg * 0.55;
		const centerY =
			anchorY + this.centerOffsetY - headPitchDeg * 0.35 + Math.sin(t * 1.35) * 3.5;

		const wobbleTiltX = Math.sin(t * 1.65) * wobble * 16;
		const wobbleTiltZ = Math.cos(t * 1.25) * wobble * 14;
		const tiltXDeg = clamp(this.tiltXDeg + headPitchDeg * 0.28 + wobbleTiltX, 14, 38);
		const tiltZDeg = this.tiltZDeg + headYawDeg * 0.12 + haloSwayDeg * 0.22 + wobbleTiltZ;
		const tiltXRad = tiltXDeg * DEG_TO_RAD;
		const tiltZRad = tiltZDeg * DEG_TO_RAD;
		const cosZ = Math.cos(tiltZRad);
		const sinZ = Math.sin(tiltZRad);
		const sinX = Math.sin(tiltXRad);
		const baseSinX = Math.max(0.2, Math.sin(this.tiltXDeg * DEG_TO_RAD));

		const ring: LumireHaloRingState = {
			centerX,
			centerY,
			offsetX: centerX - anchorX,
			offsetY: centerY - anchorY,
			radiusX: rx,
			radiusY: Math.max(12, rz * Math.abs(sinX)),
			tiltXRad,
			tiltZRad,
			baseTiltZRad: this.tiltZDeg * DEG_TO_RAD,
			spinAngleRad: this.angleRad,
			scaleX: radiusScale,
			scaleY: radiusScale * clamp(sinX / baseSinX, 0.84, 1.16),
			angularVel: this.currentAngularVel,
		};

		const cards: LumireRuneCardState[] = this.cards.map((card, idx) => {
			const theta = this.angleRad + card.baseAngleRad;
			const crx = rx * card.radiusScale;
			const crz = rz * card.radiusScale;

			const localX = crx * Math.cos(theta);
			const localZ = crz * Math.sin(theta);
			const bobY = Math.sin(t * card.bobFreq + idx * 1.4) * card.bobAmp;
			const localY = localZ * sinX + card.verticalOffset + bobY;

			const rotX = localX * cosZ - localY * sinZ;
			const rotY = localX * sinZ + localY * cosZ;

			const x = centerX + rotX;
			const y = centerY + rotY;
			const z = localZ;

			const depthNorm = crz > 1e-5 ? clamp(z / crz, -1, 1) : 0;
			const scale = lerp(0.8, 1.14, (depthNorm + 1) * 0.5);
			const flutterDeg =
				card.tiltBaseDeg +
				Math.cos(theta) * 6.5 +
				Math.sin(t * 1.9 + idx * 1.7) * (2.5 + wobble * 12);

			const layer: "back" | "front" = z < 0 ? "back" : "front";
			const sortZ =
				layer === "back"
					? this.headZIndex - 4 + depthNorm * 2.5
					: this.headZIndex + 4 + depthNorm * 2.5;

			let faceClearFade = 1.0;
			if (layer === "front") {
				const centerProximity = clamp(1.0 - Math.abs(rotX) / 135, 0, 1);
				faceClearFade = lerp(
					1.0,
					0.22,
					centerProximity * centerProximity * (3 - 2 * centerProximity),
				);
			}

			const opacity = clamp(lerp(0.76, 1.0, (depthNorm + 1) * 0.5) * faceClearFade, 0, 1);

			return {
				id: card.id,
				angleRad: theta,
				x,
				y,
				z,
				depthNorm,
				scale,
				rotationDeg: flutterDeg,
				layer,
				sortZ,
				opacity,
				glow: lerp(0.84, 1.12, (depthNorm + 1) * 0.5),
			};
		});

		return {
			angleRad: this.angleRad,
			angularVel: this.currentAngularVel,
			ring,
			cards,
		};
	}
}
