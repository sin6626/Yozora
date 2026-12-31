export type LumireMentalStateId = "calm" | "thinking" | "sleep";

export type LumireMentalStateInput = LumireMentalStateId | "dormant" | (string & {});

export type LumireCameraPreset = "full" | "bust";

export type LumireBackgroundMode = "transparent" | "night" | "dark";

export type LumireHitZoneId = "head" | "core" | "halo" | "ribbon_L" | "ribbon_R";

export type LumirePartRole =
	| "rune_card"
	| "halo_ring"
	| "head_lamp"
	| "head_helmet"
	| "chest_core"
	| "neck"
	| "torso"
	| "arm_L"
	| "arm_R"
	| "leg_L"
	| "leg_R"
	| "ribbon_L_front"
	| "ribbon_R_flow"
	| "generic"
	| (string & {});

export type LumireRgb = readonly [number, number, number];

export type LumireLoadState =
	| { readonly status: "loading" }
	| { readonly status: "ready" }
	| { readonly status: "unsupported_webgl2" }
	| { readonly status: "error"; readonly message: string; readonly retryable: boolean };

export interface LumireBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface LumirePivot {
	readonly x: number;
	readonly y: number;
}

export interface LumireMeshGrid {
	readonly cols: number;
	readonly rows: number;
}

export interface LumireCameraConfig {
	readonly centerX: number;
	readonly centerY: number;
	readonly visibleHeight: number;
}

export interface LumirePhysicsBendDeformer {
	readonly type: "physicsBend";
	readonly chainId: string;
	readonly uvAxis?: "u" | "v";
	readonly invertUv?: boolean;
	readonly maxShiftPx?: number;
}

export interface LumireYawPitchParallaxDeformer {
	readonly type: "yawPitchParallax";
	readonly depth?: number;
	readonly cylinderSquash?: number;
	readonly source?: "head" | "body";
}

export type LumireRigDeformer = LumirePhysicsBendDeformer | LumireYawPitchParallaxDeformer;

export interface LumireRawPart {
	readonly id?: string;
	readonly role?: string;
	readonly texture?: string;
	readonly zIndex?: number;
	readonly parentId?: string;
	readonly bounds?: Partial<LumireBounds>;
	readonly x?: number;
	readonly y?: number;
	readonly width?: number;
	readonly height?: number;
	readonly pivot?: Partial<LumirePivot>;
	readonly meshGrid?: Partial<LumireMeshGrid>;
	readonly depth?: number;
	readonly defaultVisible?: boolean;
	readonly emissive?: boolean;
	readonly deformers?: readonly LumireRigDeformer[];
}

export interface LumireRigPart {
	readonly id: string;
	readonly role: LumirePartRole;
	readonly texture: string;
	readonly zIndex: number;
	readonly parentId: string;
	readonly bounds: LumireBounds;
	readonly pivot: LumirePivot;
	readonly meshGrid: LumireMeshGrid;
	readonly depth: number;
	readonly defaultVisible: boolean;
	readonly emissive: boolean;
	readonly deformers: readonly LumireRigDeformer[];
}

export interface LumirePhysicsChainConfig {
	readonly id: string;
	readonly mode?: "chain" | "dangle";
	readonly segments?: number;
	readonly stiffness?: number;
	readonly damping?: number;
	readonly gravity?: number;
	readonly gravityDroop?: number;
	readonly windFlutter?: number;
	readonly maxAngleDeg?: number;
	readonly liftSensitivity?: number;
	readonly turbulenceSensitivity?: number;
	readonly inertiaGain?: number;
	readonly phaseOffset?: number;
	readonly dangleStiffness?: number;
	readonly dangleDamping?: number;
	readonly maxDanglePx?: number;
}

export interface LumireRuneCardConfig {
	readonly id: string;
	readonly baseAngleRad?: number;
	readonly radiusScale?: number;
	readonly verticalOffset?: number;
	readonly bobAmp?: number;
	readonly bobFreq?: number;
	readonly tiltBaseDeg?: number;
}

export interface LumireOrbitalHaloConfig {
	readonly centerOffsetX?: number;
	readonly centerOffsetY?: number;
	readonly radiusX?: number;
	readonly radiusZ?: number;
	readonly tiltXDeg?: number;
	readonly tiltZDeg?: number;
	readonly headZIndex?: number;
	readonly cards?: readonly LumireRuneCardConfig[];
}

export interface LumireRawManifest {
	readonly id?: string;
	readonly version?: number;
	readonly canvasWidth?: number;
	readonly canvasHeight?: number;
	readonly canvas?: { readonly width?: number; readonly height?: number };
	readonly meta?: {
		readonly id?: string;
		readonly version?: number;
		readonly canvasWidth?: number;
		readonly canvasHeight?: number;
		readonly maxYawDeg?: number;
		readonly maxPitchDeg?: number;
		readonly floorY?: number;
	};
	readonly cameras?: Partial<Record<LumireCameraPreset, LumireCameraConfig>>;
	readonly parts?: readonly LumireRawPart[];
	readonly physicsChains?: readonly LumirePhysicsChainConfig[];
	readonly orbitalHalo?: LumireOrbitalHaloConfig | null;
	readonly halo?: LumireOrbitalHaloConfig | null;
	readonly hitAreas?: readonly unknown[];
}

export interface LumireRigManifest {
	readonly meta: {
		readonly id: string;
		readonly version: number;
		readonly canvasWidth: number;
		readonly canvasHeight: number;
		readonly maxYawDeg: number;
		readonly maxPitchDeg: number;
		readonly floorY: number;
	};
	readonly cameras: Readonly<Record<LumireCameraPreset, LumireCameraConfig>>;
	readonly parts: readonly LumireRigPart[];
	readonly physicsChains: readonly LumirePhysicsChainConfig[];
	readonly orbitalHalo: LumireOrbitalHaloConfig | null;
	readonly hitAreas: readonly unknown[];
}

export interface LumireMentalStateSnapshot {
	readonly state: LumireMentalStateId;
	readonly weights: Readonly<Record<LumireMentalStateId, number>>;
	readonly angularVel: number;
	readonly orbitRadiusScale: number;
	readonly orbitWobble: number;
	readonly lampBrightnessMod: number;
	readonly coreBrightnessMod: number;
	readonly bodyBrightness: number;
	readonly nightTintAmount: number;
	readonly glowBoost: number;
	readonly headRollOffsetDeg: number;
	readonly headPitchOffsetDeg: number;
	readonly gazeWeight: number;
	readonly turbulence: number;
	readonly updraft: number;
	readonly windScale: number;
	readonly hoverAmpScale: number;
	readonly hoverFreqScale: number;
	readonly haloBobFreqScale: number;
	readonly haloBrightnessScale: number;
	readonly auraScale: number;
	readonly stimulus: number;
}

export interface LumireSilkWaveSnapshot {
	readonly vStart: number;
	readonly vCenter: number;
	readonly speed: number;
	readonly sigma: number;
	readonly age: number;
	readonly amp: number;
	readonly dir: number;
	readonly kind: "click" | "wake";
}

export interface LumireSilkWindSnapshot {
	readonly waves: readonly LumireSilkWaveSnapshot[];
	readonly driftX: number;
	readonly driftLift: number;
	readonly shimmer: number;
	readonly wakeX: number;
	readonly wakeLift: number;
	readonly wakeV: number;
}

export interface LumireRibbonFlutterSnapshot {
	readonly amp: number;
	readonly vCenter: number | null;
	readonly driftX: number;
	readonly wakeX: number;
	readonly shimmer: number;
}

export interface LumirePhysicsSnapshot {
	readonly angles: Readonly<Record<string, number>>;
	readonly segments: Readonly<Record<string, readonly [number, number, number]>>;
	readonly lifts: Readonly<Record<string, number>>;
	readonly dangleY: Readonly<Record<string, number>>;
	readonly silkWind: Readonly<Record<string, LumireSilkWindSnapshot>>;
	readonly flutter: Readonly<Record<string, LumireRibbonFlutterSnapshot>>;
}

export interface LumireHaloRingState {
	readonly centerX: number;
	readonly centerY: number;
	readonly offsetX: number;
	readonly offsetY: number;
	readonly radiusX: number;
	readonly radiusY: number;
	readonly tiltXRad: number;
	readonly tiltZRad: number;
	readonly baseTiltZRad: number;
	readonly spinAngleRad: number;
	readonly scaleX: number;
	readonly scaleY: number;
	readonly angularVel: number;
}

export interface LumireRuneCardState {
	readonly id: string;
	readonly angleRad: number;
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly depthNorm: number;
	readonly scale: number;
	readonly rotationDeg: number;
	readonly layer: "back" | "front";
	readonly sortZ: number;
	readonly opacity: number;
	readonly glow: number;
}

export interface LumireHaloSnapshot {
	readonly angleRad: number;
	readonly angularVel: number;
	readonly ring: LumireHaloRingState;
	readonly cards: readonly LumireRuneCardState[];
}

export interface LumireAlphaMask {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8Array;
}

export interface LumireHitDetail {
	readonly zone: LumireHitZoneId;
	readonly u?: number;
	readonly v?: number;
}

export interface LumireCameraTransform {
	readonly scaleX: number;
	readonly offsetX: number;
	readonly scaleY: number;
	readonly offsetY: number;
	readonly pxPerWorld: number;
	readonly screenCenterX: number;
	readonly screenCenterY: number;
}

export interface LumireTelemetry {
	readonly phase: "floating";
	readonly mentalState: LumireMentalStateId;
	readonly haloAngularVel: number;
	readonly lampBrightness: number;
	readonly coreBrightness: number;
	readonly bodyBrightness: number;
	readonly nightTintAmount: number;
	readonly fps: number;
	readonly gazeWeight: number;
	readonly headYaw: number;
	readonly headPitch: number;
	readonly headRoll: number;
	readonly bodyYaw: number;
	readonly bodyPitch: number;
	readonly bodyRoll: number;
	readonly partCount: number;
	readonly ribbonFlutter: { readonly left: number; readonly right: number };
	readonly ribbonSilk: {
		readonly left: LumireSilkWindSnapshot | null;
		readonly right: LumireSilkWindSnapshot | null;
	};
}

export interface LumireStageHandle {
	attach(canvas: HTMLCanvasElement): void;
	destroy(): void;
	setExpression(expression: string): void;
	setGlasses(visible: boolean): void;
	setCameraPreset(preset: LumireCameraPreset): void;
	getLoadState(): LumireLoadState;
	getTelemetry(): LumireTelemetry;
}

export interface CreateLumireStageOptions {
	readonly rigUrl: string;
	readonly assetBaseUrl?: string;
	readonly fetchTimeoutMs?: number;
	readonly pointerContainer?: HTMLElement | null;
	readonly reducedMotion?: boolean;
	readonly backgroundMode?: LumireBackgroundMode;
	readonly onLoadStateChange?: (state: LumireLoadState) => void;
}
