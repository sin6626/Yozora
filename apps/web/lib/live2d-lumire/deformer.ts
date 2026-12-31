import type {
	LumireAlphaMask,
	LumireHaloSnapshot,
	LumireMentalStateSnapshot,
	LumireOrbitalHaloConfig,
	LumirePartRole,
	LumirePhysicsBendDeformer,
	LumirePhysicsSnapshot,
	LumirePivot,
	LumireRawManifest,
	LumireRawPart,
	LumireRgb,
	LumireRigManifest,
	LumireRigPart,
} from "./types";

const DEG_TO_RAD = Math.PI / 180;
const PHYSICS_ARC_COMP = 0.08;

interface Rigid2D {
	readonly tx: number;
	readonly ty: number;
	readonly angleRad: number;
}

export interface LumirePartTemplate {
	readonly part: LumireRigPart;
	readonly cols: number;
	readonly rows: number;
	readonly vertexCount: number;
	readonly restPositions: Float32Array;
	readonly uvs: Float32Array;
	readonly indices: Uint16Array;
}

export interface LumireRigTemplates {
	readonly manifest: LumireRigManifest;
	readonly templates: readonly LumirePartTemplate[];
	readonly byId: ReadonlyMap<string, LumirePartTemplate>;
	readonly byRole: ReadonlyMap<string, LumirePartTemplate>;
	readonly bodyPivot: LumirePivot;
	readonly neckPivot: LumirePivot;
	readonly headPivot: LumirePivot;
	readonly coreAnchor: LumirePivot;
	readonly lampAnchor: LumirePivot;
	readonly headZIndex: number;
	readonly headRadius: number;
	readonly bodyRadius: number;
}

export interface EvaluatedLumirePart {
	readonly part: LumireRigPart;
	readonly positions: Float32Array;
	readonly uvs: Float32Array;
	readonly indices: Uint16Array;
	readonly sortZ: number;
	readonly opacity: number;
	readonly visible: boolean;
	readonly brightness: number;
	readonly tintColor: LumireRgb;
	readonly glowAmount: number;
	readonly glowColor: LumireRgb;
	readonly blendMode: "normal" | "additive";
}

export interface LumireFloorShadow {
	readonly x: number;
	readonly y: number;
	readonly rx: number;
	readonly ry: number;
	readonly alpha: number;
}

export interface LumireAura {
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly radius: number;
	readonly color: LumireRgb;
	readonly alpha: number;
}

export interface LumireHitZone {
	readonly id: "head" | "core" | "rune_card" | "halo";
	readonly partId?: string;
	readonly x: number;
	readonly y: number;
	readonly radius: number;
	readonly rx?: number;
	readonly ry?: number;
}

export interface EvaluatedLumireFrame {
	readonly parts: readonly EvaluatedLumirePart[];
	readonly floorShadow: LumireFloorShadow;
	readonly auras: readonly LumireAura[];
	readonly hitZones: readonly LumireHitZone[];
	readonly worldHeadPivot: LumirePivot;
	readonly worldCorePos: LumirePivot;
	readonly worldLampPos: LumirePivot;
}

export interface EvaluateLumireFrameInput {
	readonly timeSec: number;
	readonly hoverPhase?: number;
	readonly swayPhase?: number;
	readonly haloBobPhase?: number;
	readonly headYawDeg: number;
	readonly headPitchDeg: number;
	readonly headRollDeg: number;
	readonly bodyYawDeg: number;
	readonly bodyPitchDeg: number;
	readonly bodyRollDeg: number;
	readonly mental?: LumireMentalStateSnapshot;
	readonly halo?: LumireHaloSnapshot;
	readonly physics?: LumirePhysicsSnapshot;
	readonly lampBrightness: number;
	readonly coreBrightness: number;
}

function clamp(v: number, min: number, max: number): number {
	return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
	return t * t * (3 - 2 * t);
}

function evalBezier1D(t: number, p0: number, p1: number, p2: number, p3: number): number {
	const u = 1 - t;
	return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function makeRigidAroundPivot(
	px: number,
	py: number,
	angleRad: number,
	dx: number,
	dy: number,
): Rigid2D {
	const c = Math.cos(angleRad);
	const s = Math.sin(angleRad);
	return {
		tx: px - (px * c - py * s) + dx,
		ty: py - (px * s + py * c) + dy,
		angleRad,
	};
}

function composeRigid(parent: Rigid2D, child: Rigid2D): Rigid2D {
	const c = Math.cos(parent.angleRad);
	const s = Math.sin(parent.angleRad);
	return {
		tx: parent.tx + child.tx * c - child.ty * s,
		ty: parent.ty + child.tx * s + child.ty * c,
		angleRad: parent.angleRad + child.angleRad,
	};
}

function transformPoint(pt: LumirePivot, rigid: Rigid2D): LumirePivot {
	const c = Math.cos(rigid.angleRad);
	const s = Math.sin(rigid.angleRad);
	return {
		x: pt.x * c - pt.y * s + rigid.tx,
		y: pt.x * s + pt.y * c + rigid.ty,
	};
}

function applyRigidToPositions(positions: Float32Array, rigid: Rigid2D): void {
	if (
		Math.abs(rigid.tx) <= 1e-6 &&
		Math.abs(rigid.ty) <= 1e-6 &&
		Math.abs(rigid.angleRad) <= 1e-6
	) {
		return;
	}
	const c = Math.cos(rigid.angleRad);
	const s = Math.sin(rigid.angleRad);
	for (let i = 0; i < positions.length; i += 2) {
		const x = positions[i]!;
		const y = positions[i + 1]!;
		positions[i] = x * c - y * s + rigid.tx;
		positions[i + 1] = x * s + y * c + rigid.ty;
	}
}

export function classifyPartRole(part: LumireRawPart): LumirePartRole {
	if (part.role && part.role !== "part" && part.role !== "generic" && part.role !== "default") {
		return part.role;
	}
	const id = String(part.id ?? "").toLowerCase();
	if (id.includes("rune") || id.includes("card")) return "rune_card";
	if (id.includes("halo")) return "halo_ring";
	if (id.includes("lamp")) return "head_lamp";
	if (id.includes("helmet") || id === "head") return "head_helmet";
	if (id.includes("core")) return "chest_core";
	if (id.includes("neck")) return "neck";
	if (id.includes("torso") || id.includes("chest") || id.includes("body")) return "torso";
	if (id.includes("arm_l") || id === "left_arm") return "arm_L";
	if (id.includes("arm_r") || id === "right_arm") return "arm_R";
	if (id.includes("leg_l")) return "leg_L";
	if (id.includes("leg_r")) return "leg_R";
	if (id.includes("ribbon_l")) return "ribbon_L_front";
	if (id.includes("ribbon_r")) return "ribbon_R_flow";
	if (id.includes("ribbon")) return "ribbon_L_front";
	return "generic";
}

function inferDefaultParent(role: LumirePartRole, part: LumireRawPart): string {
	if (part.parentId) return part.parentId;
	switch (role) {
		case "head_helmet":
		case "head_lamp":
		case "halo_ring":
		case "rune_card":
			return "head";
		case "neck":
			return "torso";
		case "torso":
			return "hover_body";
		default:
			return "torso";
	}
}

function inferDefaultPhysicsChain(role: LumirePartRole): LumirePhysicsBendDeformer | null {
	switch (role) {
		case "ribbon_L_front":
			return { type: "physicsBend", chainId: "ribbon_L_front", maxShiftPx: 38, uvAxis: "v" };
		case "ribbon_R_flow":
			return { type: "physicsBend", chainId: "ribbon_R_flow", maxShiftPx: 38, uvAxis: "v" };
		default:
			return null;
	}
}

export function normalizeRigManifest(raw: LumireRawManifest | null | undefined): LumireRigManifest {
	const meta = raw?.meta ?? {};
	const canvasWidth = Number(
		meta.canvasWidth ?? raw?.canvasWidth ?? raw?.canvas?.width ?? 1088,
	);
	const canvasHeight = Number(
		meta.canvasHeight ?? raw?.canvasHeight ?? raw?.canvas?.height ?? 1632,
	);

	const rawParts = Array.isArray(raw?.parts) ? raw.parts : [];
	const parts: LumireRigPart[] = rawParts.map((p, index) => {
		const bounds = {
			x: Number(p.bounds?.x ?? p.x ?? 0),
			y: Number(p.bounds?.y ?? p.y ?? 0),
			width: Math.max(1, Number(p.bounds?.width ?? p.width ?? 128)),
			height: Math.max(1, Number(p.bounds?.height ?? p.height ?? 128)),
		};
		const pivot = {
			x: Number(p.pivot?.x ?? bounds.x + bounds.width * 0.5),
			y: Number(p.pivot?.y ?? bounds.y + bounds.height * 0.2),
		};
		const role = classifyPartRole(p);
		const isFlowing = role.startsWith("ribbon");
		const isNeck = role === "neck";
		const defaultCols = isFlowing ? 12 : 8;
		const defaultRows = isFlowing ? 18 : isNeck ? 16 : 8;
		const meshGrid = {
			cols: clamp(Math.round(Number(p.meshGrid?.cols ?? defaultCols)), 2, 32),
			rows: clamp(Math.round(Number(p.meshGrid?.rows ?? defaultRows)), 2, 32),
		};
		const deformers = Array.isArray(p.deformers) ? p.deformers.slice() : [];
		return {
			id: String(p.id ?? `part_${index}`),
			role,
			texture: String(p.texture ?? ""),
			zIndex: p.zIndex !== undefined && Number.isFinite(p.zIndex) ? p.zIndex : index * 5,
			parentId: inferDefaultParent(role, p),
			bounds,
			pivot,
			meshGrid,
			depth: p.depth !== undefined && Number.isFinite(p.depth) ? p.depth : 0,
			defaultVisible: p.defaultVisible !== false,
			emissive: Boolean(
				p.emissive ||
					role === "head_lamp" ||
					role === "chest_core" ||
					role === "halo_ring" ||
					role === "rune_card",
			),
			deformers,
		};
	});

	const cameras = {
		full: raw?.cameras?.full ?? {
			centerX: canvasWidth * 0.5,
			centerY: canvasHeight * 0.5,
			visibleHeight: canvasHeight * 1.03,
		},
		bust: raw?.cameras?.bust ?? {
			centerX: canvasWidth * 0.5,
			centerY: canvasHeight * 0.26,
			visibleHeight: canvasHeight * 0.44,
		},
	};

	const orbitalHalo: LumireOrbitalHaloConfig | null = raw?.orbitalHalo ?? raw?.halo ?? null;

	return {
		meta: {
			id: String(meta.id ?? raw?.id ?? "lumire-v2"),
			version: Number(meta.version ?? raw?.version ?? 2),
			canvasWidth,
			canvasHeight,
			maxYawDeg: Number(meta.maxYawDeg ?? 24),
			maxPitchDeg: Number(meta.maxPitchDeg ?? 20),
			floorY: Number(meta.floorY ?? canvasHeight * 0.94),
		},
		cameras,
		parts,
		physicsChains: Array.isArray(raw?.physicsChains) ? raw.physicsChains : [],
		orbitalHalo,
		hitAreas: Array.isArray(raw?.hitAreas) ? raw.hitAreas : [],
	};
}

function buildPartTemplate(part: LumireRigPart): LumirePartTemplate {
	const { cols, rows } = part.meshGrid;
	const vertexCount = (cols + 1) * (rows + 1);
	const restPositions = new Float32Array(vertexCount * 2);
	const uvs = new Float32Array(vertexCount * 2);

	let ptr = 0;
	for (let r = 0; r <= rows; r += 1) {
		const v = r / rows;
		const y = part.bounds.y + v * part.bounds.height;
		for (let c = 0; c <= cols; c += 1) {
			const u = c / cols;
			const x = part.bounds.x + u * part.bounds.width;
			restPositions[ptr] = x;
			restPositions[ptr + 1] = y;
			uvs[ptr] = u;
			uvs[ptr + 1] = v;
			ptr += 2;
		}
	}

	const indices = new Uint16Array(cols * rows * 6);
	let iPtr = 0;
	const stride = cols + 1;
	for (let r = 0; r < rows; r += 1) {
		for (let c = 0; c < cols; c += 1) {
			const a = r * stride + c;
			const b = a + 1;
			const d = (r + 1) * stride + c;
			const e = d + 1;
			indices[iPtr++] = a;
			indices[iPtr++] = d;
			indices[iPtr++] = b;
			indices[iPtr++] = b;
			indices[iPtr++] = d;
			indices[iPtr++] = e;
		}
	}

	return {
		part,
		cols,
		rows,
		vertexCount,
		restPositions,
		uvs,
		indices,
	};
}

export function createRigTemplates(rawManifest: LumireRawManifest): LumireRigTemplates {
	const manifest = normalizeRigManifest(rawManifest);
	const templates = manifest.parts.map(buildPartTemplate);
	const byId = new Map<string, LumirePartTemplate>();
	const byRole = new Map<string, LumirePartTemplate>();
	for (const tpl of templates) {
		byId.set(tpl.part.id, tpl);
		if (!byRole.has(tpl.part.role)) {
			byRole.set(tpl.part.role, tpl);
		}
	}

	const cw = manifest.meta.canvasWidth;
	const ch = manifest.meta.canvasHeight;

	const torsoPart = byRole.get("torso")?.part;
	const neckPart = byRole.get("neck")?.part;
	const helmetPart = byRole.get("head_helmet")?.part;
	const lampPart = byRole.get("head_lamp")?.part;
	const corePart = byRole.get("chest_core")?.part;

	const bodyPivot = torsoPart
		? { x: torsoPart.pivot.x, y: torsoPart.pivot.y }
		: { x: cw * 0.5, y: ch * 0.37 };
	const neckPivot = neckPart
		? { x: neckPart.pivot.x, y: neckPart.pivot.y }
		: { x: bodyPivot.x, y: bodyPivot.y - ch * 0.11 };
	const headPivot = helmetPart
		? { x: helmetPart.pivot.x, y: helmetPart.pivot.y }
		: { x: neckPivot.x, y: neckPivot.y - ch * 0.04 };
	const coreAnchor = corePart
		? {
				x: corePart.bounds.x + corePart.bounds.width * 0.5,
				y: corePart.bounds.y + corePart.bounds.height * 0.5,
			}
		: { x: bodyPivot.x, y: bodyPivot.y - ch * 0.08 };
	const lampAnchor = lampPart
		? {
				x: lampPart.bounds.x + lampPart.bounds.width * 0.5,
				y: lampPart.bounds.y + lampPart.bounds.height * 0.5,
			}
		: { x: headPivot.x, y: headPivot.y - ch * 0.03 };

	const headZIndex = helmetPart ? helmetPart.zIndex : 50;
	const headRadius = helmetPart ? Math.max(48, helmetPart.bounds.width * 0.5) : cw * 0.15;
	const bodyRadius = torsoPart ? Math.max(64, torsoPart.bounds.width * 0.5) : cw * 0.15;

	return {
		manifest,
		templates,
		byId,
		byRole,
		bodyPivot,
		neckPivot,
		headPivot,
		coreAnchor,
		lampAnchor,
		headZIndex,
		headRadius,
		bodyRadius,
	};
}

function applyPhysicsBend(
	positions: Float32Array,
	uvs: Float32Array,
	deformer: LumirePhysicsBendDeformer,
	physicsSnapshot: LumirePhysicsSnapshot | undefined,
	timeSec: number,
	role: LumirePartRole,
	windScale = 1.0,
): void {
	const chainId = deformer.chainId;
	const segs = physicsSnapshot?.segments?.[chainId];
	const angleDeg = physicsSnapshot?.angles?.[chainId] ?? 0;
	const liftOffset = physicsSnapshot?.lifts?.[chainId] ?? 0;
	const silkWind = physicsSnapshot?.silkWind?.[chainId] ?? null;
	const maxShiftPx =
		deformer.maxShiftPx !== undefined && Number.isFinite(deformer.maxShiftPx)
			? deformer.maxShiftPx
			: 36;
	const maxAngle = 32;

	const isLeft = role.includes("_L") || chainId.includes("_L");
	const sideSign = isLeft ? -1 : role.includes("_R") || chainId.includes("_R") ? 1 : 0;

	const r0 = segs ? clamp(segs[0] / maxAngle, -1.1, 1.1) : clamp(angleDeg / maxAngle, -1.1, 1.1);
	const r1 = segs ? clamp(segs[1] / maxAngle, -1.1, 1.1) : r0;
	const r2 = segs ? clamp(segs[2] / maxAngle, -1.1, 1.1) : r0;

	const activeWaves = Array.isArray(silkWind?.waves) ? silkWind.waves : [];
	const driftX = clamp(silkWind?.driftX ?? 0, -1.35, 1.35);
	const driftLift = clamp(silkWind?.driftLift ?? 0, 0, 1.25);
	const wakeX = clamp(silkWind?.wakeX ?? 0, -1.05, 1.05);
	const wakeLift = clamp(silkWind?.wakeLift ?? 0, -0.35, 1.05);
	const wakeV = clamp(silkWind?.wakeV ?? 0.5, 0.15, 0.88);

	const waveCache: { vCenter: number; invSigma: number; effAmp: number; dir: number }[] = [];
	for (let wIdx = 0; wIdx < activeWaves.length; wIdx += 1) {
		const w = activeWaves[wIdx]!;
		const rise = smoothstep(0.0, 0.14, w.age);
		const timeFade = Math.exp(-w.age * 0.72);
		const outflowFade = 1.0 - smoothstep(0.95, 1.48, w.vCenter);
		const effAmp = w.amp * rise * timeFade * outflowFade;
		if (effAmp <= 1e-4) continue;
		waveCache.push({
			vCenter: w.vCenter,
			invSigma: 1.0 / Math.max(0.08, w.sigma || 0.19),
			effAmp,
			dir: w.dir >= 0 ? 1 : -1,
		});
	}

	const liftFlareX = sideSign * liftOffset * 10;
	const liftFloatY = -liftOffset * 12;
	const wavePhase = isLeft ? 0.4 : 2.2;
	const safeWindScale = clamp(Number.isFinite(windScale) ? windScale : 1.0, 0.2, 2.0);
	const dxCap = maxShiftPx * 2.15;

	for (let i = 0; i < positions.length; i += 2) {
		const u = uvs[i]!;
		const v = uvs[i + 1]!;
		const rawCoord = deformer.uvAxis === "u" ? u : v;
		const coord = deformer.invertUv ? 1 - rawCoord : rawCoord;
		// Lock ribbon root (v <= 0.08) so it never separates from neck/shoulder
		if (coord <= 0.08) continue;
		const t = smoothstep(0.08, 1.0, coord);
		const t2 = t * t;

		const bendRatio = evalBezier1D(t, 0, r0 * 0.34, r1 * 0.72, r2);
		const ambientFlutter =
			Math.sin(timeSec * 2.15 - t * 3.8 + wavePhase) *
			(3.0 * safeWindScale + Math.abs(liftOffset) * 3.5) *
			t2;

		let waveDx = 0;
		let waveDy = 0;
		if (waveCache.length > 0) {
			const rootMask = smoothstep(0.08, 0.24, coord);
			const tailGain = 0.58 + 0.56 * smoothstep(0.12, 1.0, coord);
			for (let k = 0; k < waveCache.length; k += 1) {
				const wc = waveCache[k]!;
				const d = (coord - wc.vCenter) * wc.invSigma;
				if (d < -3.4 || d > 3.4) continue;
				const gauss = Math.exp(-0.5 * d * d);
				const sProfile = gauss * (1.0 - 0.34 * d);
				const edgeSoft = 1.0 + (u - 0.5) * wc.dir * 0.14;
				const gain = wc.effAmp * rootMask * tailGain;
				waveDx += gain * edgeSoft * wc.dir * (34.0 * sProfile);
				waveDy += gain * (-11.5 * gauss);
			}
		}

		const driftDx = driftX * 22.0 * t2;
		const driftDy = -driftLift * 14.0 * t2;

		let wakeDx = 0;
		let wakeDy = 0;
		if (Math.abs(wakeX) > 1e-4 || Math.abs(wakeLift) > 1e-4) {
			const dw = (coord - wakeV) / 0.34;
			const wakeSpatial =
				smoothstep(0.08, 0.22, coord) *
				(0.45 + 0.55 * Math.exp(-0.5 * dw * dw) + 0.34 * smoothstep(wakeV, 1.0, coord));
			wakeDx = clamp(wakeX * 32.0, -34, 34) * wakeSpatial;
			wakeDy = clamp(-wakeLift * 11.0, -15, 15) * wakeSpatial;
		}

		const dx = clamp(
			bendRatio * maxShiftPx + liftFlareX * t2 + ambientFlutter + waveDx + driftDx + wakeDx,
			-dxCap,
			dxCap,
		);
		const arcY = -Math.abs(bendRatio) * maxShiftPx * PHYSICS_ARC_COMP * t;
		const dy = clamp(arcY + liftFloatY * t2 + waveDy + driftDy + wakeDy, -34, 34);

		positions[i] = positions[i]! + dx;
		positions[i + 1] = positions[i + 1]! + dy;
	}
}

function applyYawPitchParallax(
	positions: Float32Array,
	axis: LumirePivot,
	radius: number,
	yawNorm: number,
	pitchNorm: number,
	depth: number,
	cylinderSquash: number,
): void {
	const dxGlobal = yawNorm * depth * radius * 0.8;
	const dyGlobal = -pitchNorm * depth * radius * 0.65;
	const squashX = 1 - Math.abs(yawNorm) * cylinderSquash * 0.45;
	const squashY = 1 - Math.abs(pitchNorm) * cylinderSquash * 0.3;

	for (let i = 0; i < positions.length; i += 2) {
		const x = positions[i]!;
		const y = positions[i + 1]!;
		const rx = x - axis.x;
		const ry = y - axis.y;
		positions[i] = axis.x + rx * squashX + dxGlobal;
		positions[i + 1] = axis.y + ry * squashY + dyGlobal;
	}
}

function skinFlexibleNeck(
	positions: Float32Array,
	uvs: Float32Array,
	torsoRigid: Rigid2D,
	headRigid: Rigid2D,
	headParallaxDx: number,
	headParallaxDy: number,
): void {
	const tc = Math.cos(torsoRigid.angleRad);
	const ts = Math.sin(torsoRigid.angleRad);
	const hc = Math.cos(headRigid.angleRad);
	const hs = Math.sin(headRigid.angleRad);

	for (let i = 0; i < positions.length; i += 2) {
		const x0 = positions[i]!;
		const y0 = positions[i + 1]!;
		const v = uvs[i + 1]!;

		const tx = x0 * tc - y0 * ts + torsoRigid.tx;
		const ty = x0 * ts + y0 * tc + torsoRigid.ty;

		const px = x0 + headParallaxDx;
		const py = y0 + headParallaxDy;
		const hx = px * hc - py * hs + headRigid.tx;
		const hy = px * hs + py * hc + headRigid.ty;

		const wHead = 1.0 - smoothstep(0.3, 0.64, v);
		positions[i] = tx + (hx - tx) * wHead;
		positions[i + 1] = ty + (hy - ty) * wHead;
	}
}

function applyRibbonBlendedRigid(
	positions: Float32Array,
	uvs: Float32Array,
	torsoRigid: Rigid2D,
	headRigid: Rigid2D,
	headParallaxDx: number,
	headParallaxDy: number,
): void {
	const tc = Math.cos(torsoRigid.angleRad);
	const ts = Math.sin(torsoRigid.angleRad);
	const hc = Math.cos(headRigid.angleRad);
	const hs = Math.sin(headRigid.angleRad);

	for (let i = 0; i < positions.length; i += 2) {
		const x0 = positions[i]!;
		const y0 = positions[i + 1]!;
		const v = uvs[i + 1]!;

		const tx = x0 * tc - y0 * ts + torsoRigid.tx;
		const ty = x0 * ts + y0 * tc + torsoRigid.ty;

		if (v >= 0.22) {
			positions[i] = tx;
			positions[i + 1] = ty;
			continue;
		}

		const px = x0 + headParallaxDx * 0.85;
		const py = y0 + headParallaxDy * 0.85;
		const hx = px * hc - py * hs + headRigid.tx;
		const hy = px * hs + py * hc + headRigid.ty;

		const wHead = (1.0 - smoothstep(0.03, 0.22, v)) * 0.88;
		positions[i] = tx + (hx - tx) * wHead;
		positions[i + 1] = ty + (hy - ty) * wHead;
	}
}

export function evaluateLumireFrame(
	rig: LumireRigTemplates,
	frameInput: EvaluateLumireFrameInput,
): EvaluatedLumireFrame {
	const {
		timeSec,
		hoverPhase,
		swayPhase,
		haloBobPhase,
		headYawDeg,
		headPitchDeg,
		headRollDeg,
		bodyYawDeg,
		bodyPitchDeg,
		bodyRollDeg,
		mental,
		halo,
		physics,
		lampBrightness,
		coreBrightness,
	} = frameInput;

	const glowBoost = mental?.glowBoost ?? 0;
	const hoverAmpScale = clamp(mental?.hoverAmpScale ?? 1.0, 0.35, 1.4);
	const bodyBrightness = clamp(mental?.bodyBrightness ?? 1.0, 0.38, 1.12);
	const nightTintAmount = clamp(mental?.nightTintAmount ?? 0.0, 0.0, 1.0);
	const sleepWeight = clamp(mental?.weights?.sleep ?? nightTintAmount, 0.0, 1.0);
	const haloBrightnessScale = clamp(mental?.haloBrightnessScale ?? 1.0, 0.42, 1.25);
	const auraScale = clamp(mental?.auraScale ?? 1.0, 0.15, 1.4);
	const windScale = clamp(mental?.windScale ?? 1.0, 0.25, 1.6);

	const bodyTintColor: LumireRgb = [
		lerp(1.0, 0.85, nightTintAmount),
		lerp(1.0, 0.91, nightTintAmount),
		lerp(1.0, 1.08, nightTintAmount),
	];
	const haloTintColor: LumireRgb = [
		lerp(1.0, 0.88, nightTintAmount),
		lerp(1.0, 0.93, nightTintAmount),
		lerp(1.0, 1.06, nightTintAmount),
	];
	const emberTintColor: LumireRgb = [
		lerp(1.0, 1.05, nightTintAmount),
		lerp(1.0, 0.96, nightTintAmount),
		lerp(1.0, 0.84, nightTintAmount),
	];

	const effHoverPhase =
		hoverPhase !== undefined && Number.isFinite(hoverPhase) ? hoverPhase : timeSec * 1.55;
	const effSwayPhase =
		swayPhase !== undefined && Number.isFinite(swayPhase) ? swayPhase : timeSec * 0.85 + 0.6;
	const effHaloBobPhase =
		haloBobPhase !== undefined && Number.isFinite(haloBobPhase) ? haloBobPhase : timeSec * 1.35;

	const bobY = Math.sin(effHoverPhase) * 9.0 * hoverAmpScale;
	const swayX = Math.sin(effSwayPhase) * 3.8 * hoverAmpScale;

	const hoverBodyRigid = makeRigidAroundPivot(
		rig.bodyPivot.x,
		rig.bodyPivot.y,
		bodyRollDeg * 0.65 * DEG_TO_RAD,
		swayX,
		bobY,
	);

	const torsoRigid = composeRigid(
		hoverBodyRigid,
		makeRigidAroundPivot(
			rig.bodyPivot.x,
			rig.bodyPivot.y,
			0,
			clamp(bodyYawDeg * 0.25, -4.0, 4.0),
			clamp(-bodyPitchDeg * 0.2, -3.0, 3.0),
		),
	);

	const headLocalDx = clamp(headYawDeg * 0.24, -6.5, 6.5);
	const headLocalDy = clamp(-headPitchDeg * 0.22, -5.0, 5.0);
	const headRigid = composeRigid(
		torsoRigid,
		makeRigidAroundPivot(
			rig.headPivot.x,
			rig.headPivot.y,
			headRollDeg * DEG_TO_RAD,
			headLocalDx,
			headLocalDy,
		),
	);

	const yawNorm = clamp(headYawDeg / Math.max(1, rig.manifest.meta.maxYawDeg), -1.1, 1.1);
	const pitchNorm = clamp(headPitchDeg / Math.max(1, rig.manifest.meta.maxPitchDeg), -1.1, 1.1);
	const bodyYawNorm = clamp(bodyYawDeg / 14, -1.1, 1.1);
	const bodyPitchNorm = clamp(bodyPitchDeg / 12, -1.1, 1.1);

	const helmetDepth = rig.byRole.get("head_helmet")?.part.depth ?? 0.045;
	const headParallaxDx = yawNorm * helmetDepth * rig.headRadius * 0.8;
	const headParallaxDy = -pitchNorm * helmetDepth * rig.headRadius * 0.65;

	const armAngleL = clamp((physics?.angles?.arm_L ?? 0) * 0.32, -5.0, 5.0) * DEG_TO_RAD;
	const armAngleR = clamp((physics?.angles?.arm_R ?? 0) * 0.32, -5.0, 5.0) * DEG_TO_RAD;
	const armDangleL = clamp((physics?.dangleY?.arm_L ?? 0) * 0.2, -3.5, 3.5);
	const armDangleR = clamp((physics?.dangleY?.arm_R ?? 0) * 0.2, -3.5, 3.5);

	const legSwingL = clamp((physics?.angles?.leg_L ?? 0) * 0.3, -4.5, 4.5);
	const legSwingR = clamp((physics?.angles?.leg_R ?? 0) * 0.3, -4.5, 4.5);
	const legDangleL = clamp((physics?.dangleY?.leg_L ?? 0) * 0.18, -3.0, 3.0);
	const legDangleR = clamp((physics?.dangleY?.leg_R ?? 0) * 0.18, -3.0, 3.0);

	const legLPart = rig.byRole.get("leg_L")?.part;
	const legRPart = rig.byRole.get("leg_R")?.part;

	const legLRigid = legLPart
		? composeRigid(
				torsoRigid,
				makeRigidAroundPivot(
					legLPart.pivot.x,
					legLPart.pivot.y,
					legSwingL * DEG_TO_RAD,
					0,
					legDangleL,
				),
			)
		: torsoRigid;

	const legRRigid = legRPart
		? composeRigid(
				torsoRigid,
				makeRigidAroundPivot(
					legRPart.pivot.x,
					legRPart.pivot.y,
					legSwingR * DEG_TO_RAD,
					0,
					legDangleR,
				),
			)
		: torsoRigid;

	const worldHeadPivot = transformPoint(rig.headPivot, headRigid);
	const worldCorePos = transformPoint(rig.coreAnchor, torsoRigid);
	const worldLampPos = transformPoint(rig.lampAnchor, headRigid);

	const cardById = new Map(halo?.cards.map((card) => [card.id, card]) ?? []);
	const haloCards = halo?.cards ?? [];
	let fallbackCardCursor = 0;

	const evaluatedParts: EvaluatedLumirePart[] = [];

	for (const tpl of rig.templates) {
		const { part } = tpl;
		const role = part.role;
		const positions = new Float32Array(tpl.restPositions);
		let sortZ = part.zIndex;
		let opacity = part.defaultVisible ? 1 : 0;
		let brightness = bodyBrightness;
		let tintColor: LumireRgb = bodyTintColor;
		let glowAmount = 0.0;
		let glowColor: LumireRgb = [1.0, 0.87, 0.6];
		const blendMode: "normal" | "additive" = "normal";

		if (role === "rune_card") {
			let cardState = cardById.get(part.id);
			if (!cardState && haloCards.length > 0) {
				cardState = haloCards[fallbackCardCursor % haloCards.length];
				fallbackCardCursor += 1;
			}
			if (cardState) {
				const cx = part.bounds.x + part.bounds.width * 0.5;
				const cy = part.bounds.y + part.bounds.height * 0.5;
				const targetX =
					worldHeadPivot.x + (cardState.x - (halo?.ring.centerX ?? 0) + (halo?.ring.offsetX ?? 0));
				const targetY =
					worldHeadPivot.y + (cardState.y - (halo?.ring.centerY ?? 0) + (halo?.ring.offsetY ?? 0));
				const rad = cardState.rotationDeg * DEG_TO_RAD;
				const c = Math.cos(rad) * cardState.scale;
				const s = Math.sin(rad) * cardState.scale;
				for (let i = 0; i < positions.length; i += 2) {
					const rx = positions[i]! - cx;
					const ry = positions[i + 1]! - cy;
					positions[i] = targetX + rx * c - ry * s;
					positions[i + 1] = targetY + rx * s + ry * c;
				}
				sortZ = cardState.sortZ;
				opacity *= cardState.opacity;
				brightness = clamp(
					(0.94 + (cardState.glow - 0.9) * 0.18 + glowBoost * 0.14) * haloBrightnessScale,
					0.44,
					1.22,
				);
				tintColor = haloTintColor;
				glowAmount = clamp(
					(0.05 * cardState.glow + Math.max(0, glowBoost) * 0.14) *
						auraScale *
						(1.0 - sleepWeight * 0.55),
					0,
					0.35,
				);
				evaluatedParts.push({
					part,
					positions,
					uvs: tpl.uvs,
					indices: tpl.indices,
					sortZ,
					opacity,
					visible: opacity > 0.005,
					brightness,
					tintColor,
					glowAmount,
					glowColor,
					blendMode,
				});
				continue;
			}
		}

		if (role === "halo_ring") {
			const ring = halo?.ring;
			const cx = part.pivot.x;
			const cy = part.pivot.y;
			const sx = ring?.scaleX ?? 1;
			const sy = ring?.scaleY ?? 1;
			const deltaTilt = (ring?.tiltZRad ?? 0) - (ring?.baseTiltZRad ?? 0);
			const c = Math.cos(deltaTilt);
			const s = Math.sin(deltaTilt);
			const dx = (ring?.offsetX ?? 0) * 0.35;
			const dy = Math.sin(effHaloBobPhase) * 3.5 * hoverAmpScale;
			for (let i = 0; i < positions.length; i += 2) {
				const rx = (positions[i]! - cx) * sx;
				const ry = (positions[i + 1]! - cy) * sy;
				positions[i] = cx + rx * c - ry * s + dx;
				positions[i + 1] = cy + rx * s + ry * c + dy;
			}
			applyRigidToPositions(positions, headRigid);
			brightness = clamp((0.98 + glowBoost * 0.18) * haloBrightnessScale, 0.44, 1.24);
			tintColor = haloTintColor;
			glowAmount = clamp(
				(0.08 + Math.max(0, glowBoost) * 0.22) * auraScale * (1.0 - sleepWeight * 0.6),
				0,
				0.45,
			);
			evaluatedParts.push({
				part,
				positions,
				uvs: tpl.uvs,
				indices: tpl.indices,
				sortZ,
				opacity,
				visible: opacity > 0.005,
				brightness,
				tintColor,
				glowAmount,
				glowColor,
				blendMode,
			});
			continue;
		}

		if (role === "neck") {
			skinFlexibleNeck(
				positions,
				tpl.uvs,
				torsoRigid,
				headRigid,
				headParallaxDx,
				headParallaxDy,
			);
			evaluatedParts.push({
				part,
				positions,
				uvs: tpl.uvs,
				indices: tpl.indices,
				sortZ,
				opacity,
				visible: opacity > 0.005,
				brightness: bodyBrightness,
				tintColor: bodyTintColor,
				glowAmount: 0.0,
				glowColor,
				blendMode,
			});
			continue;
		}

		const isHeadGroup =
			part.parentId === "head" ||
			part.parentId === "head_root" ||
			role === "head_helmet" ||
			role === "head_lamp";

		let hasPhysicsDeformer = false;
		let hasParallaxDeformer = false;

		for (const def of part.deformers) {
			if (def.type === "physicsBend") {
				hasPhysicsDeformer = true;
				applyPhysicsBend(positions, tpl.uvs, def, physics, timeSec, role, windScale);
			} else if (def.type === "yawPitchParallax") {
				hasParallaxDeformer = true;
				const useHead = def.source ? def.source === "head" : isHeadGroup;
				applyYawPitchParallax(
					positions,
					useHead ? rig.headPivot : rig.bodyPivot,
					useHead ? rig.headRadius : rig.bodyRadius,
					useHead ? yawNorm : bodyYawNorm,
					useHead ? pitchNorm : bodyPitchNorm,
					def.depth !== undefined && Number.isFinite(def.depth) ? def.depth : part.depth,
					def.cylinderSquash !== undefined && Number.isFinite(def.cylinderSquash)
						? def.cylinderSquash
						: 0.05,
				);
			}
		}

		if (!hasPhysicsDeformer) {
			const fallbackDef = inferDefaultPhysicsChain(role);
			if (fallbackDef) {
				applyPhysicsBend(positions, tpl.uvs, fallbackDef, physics, timeSec, role, windScale);
			}
		}

		if (!hasParallaxDeformer && Math.abs(part.depth) > 1e-4) {
			applyYawPitchParallax(
				positions,
				isHeadGroup ? rig.headPivot : rig.bodyPivot,
				isHeadGroup ? rig.headRadius : rig.bodyRadius,
				isHeadGroup ? yawNorm : bodyYawNorm,
				isHeadGroup ? pitchNorm : bodyPitchNorm,
				part.depth,
				0.045,
			);
		}

		if (role === "ribbon_L_front" || role === "ribbon_R_flow") {
			applyRibbonBlendedRigid(
				positions,
				tpl.uvs,
				torsoRigid,
				headRigid,
				headParallaxDx,
				headParallaxDy,
			);
		} else {
			let worldRigid = torsoRigid;
			if (isHeadGroup) {
				worldRigid = headRigid;
			} else if (role === "arm_L") {
				worldRigid = composeRigid(
					torsoRigid,
					makeRigidAroundPivot(part.pivot.x, part.pivot.y, armAngleL, 0, armDangleL),
				);
			} else if (role === "arm_R") {
				worldRigid = composeRigid(
					torsoRigid,
					makeRigidAroundPivot(part.pivot.x, part.pivot.y, armAngleR, 0, armDangleR),
				);
			} else if (role === "leg_L") {
				worldRigid = legLRigid;
			} else if (role === "leg_R") {
				worldRigid = legRRigid;
			} else if (part.parentId === "root") {
				worldRigid = hoverBodyRigid;
			}
			applyRigidToPositions(positions, worldRigid);
		}

		if (role === "head_lamp") {
			brightness = clamp(lampBrightness, 0.35, 1.38);
			const sleepEmberGlow = sleepWeight * 0.21;
			const awakeGlow =
				(1.0 - sleepWeight) *
				clamp((lampBrightness - 0.78) * 0.32 + Math.max(0, glowBoost) * 0.22, 0.0, 0.36);
			glowAmount = clamp(sleepEmberGlow + awakeGlow, 0.0, 0.42);
			glowColor = [
				1.0,
				lerp(0.89, 0.83, nightTintAmount),
				lerp(0.62, 0.44, nightTintAmount),
			];
			tintColor = emberTintColor;
		} else if (role === "chest_core") {
			brightness = clamp(coreBrightness, 0.35, 1.36);
			const sleepEmberGlow = sleepWeight * 0.21;
			const awakeGlow =
				(1.0 - sleepWeight) *
				clamp((coreBrightness - 0.78) * 0.3 + Math.max(0, glowBoost) * 0.24, 0.0, 0.36);
			glowAmount = clamp(sleepEmberGlow + awakeGlow, 0.0, 0.42);
			glowColor = [
				1.0,
				lerp(0.92, 0.85, nightTintAmount),
				lerp(0.7, 0.48, nightTintAmount),
			];
			tintColor = emberTintColor;
		} else if (role === "head_helmet") {
			brightness = bodyBrightness;
			tintColor = bodyTintColor;
			glowAmount = clamp(Math.max(0, glowBoost) * 0.05 * (1.0 - sleepWeight), 0, 0.12);
		} else if (role === "ribbon_L_front" || role === "ribbon_R_flow") {
			const ribbonChainId = role === "ribbon_R_flow" ? "ribbon_R_flow" : "ribbon_L_front";
			const shimmer = clamp(physics?.silkWind?.[ribbonChainId]?.shimmer ?? 0, 0, 0.12);
			brightness = clamp(bodyBrightness + shimmer, 0.42, 1.18);
			tintColor = bodyTintColor;
			glowAmount = clamp(shimmer * 0.82, 0, 0.12);
			glowColor = [0.84, 0.89, 1.0];
		} else {
			brightness = bodyBrightness;
			tintColor = bodyTintColor;
			glowAmount = 0.0;
		}

		evaluatedParts.push({
			part,
			positions,
			uvs: tpl.uvs,
			indices: tpl.indices,
			sortZ,
			opacity,
			visible: opacity > 0.005,
			brightness,
			tintColor,
			glowAmount,
			glowColor,
			blendMode,
		});
	}

	evaluatedParts.sort((a, b) => a.sortZ - b.sortZ);

	const floorShadow: LumireFloorShadow = {
		x: rig.bodyPivot.x + swayX * 0.4,
		y: rig.manifest.meta.floorY,
		rx: rig.manifest.meta.canvasWidth * 0.115 * (1 - bobY * 0.004),
		ry: rig.manifest.meta.canvasHeight * 0.015 * (1 - bobY * 0.004),
		alpha: 0.18,
	};

	const sleepAuraAlpha = sleepWeight * 0.078;
	const awakeLampAura =
		(1.0 - sleepWeight) *
		clamp((0.11 + (lampBrightness - 0.8) * 0.14 + glowBoost * 0.08) * auraScale, 0.02, 0.28);
	const awakeCoreAura =
		(1.0 - sleepWeight) *
		clamp((0.1 + (coreBrightness - 0.8) * 0.13 + glowBoost * 0.08) * auraScale, 0.02, 0.26);

	const auras: LumireAura[] = [
		{
			id: "lamp_aura",
			x: worldLampPos.x,
			y: worldLampPos.y,
			radius:
				rig.headRadius *
				lerp(0.98 + clamp(lampBrightness - 0.5, 0, 0.9) * 0.42, 0.92, sleepWeight),
			color: [1.0, lerp(0.85, 0.79, sleepWeight), lerp(0.52, 0.4, sleepWeight)],
			alpha: clamp(sleepAuraAlpha + awakeLampAura, 0.02, 0.28),
		},
		{
			id: "core_aura",
			x: worldCorePos.x,
			y: worldCorePos.y,
			radius:
				rig.bodyRadius *
				lerp(0.88 + clamp(coreBrightness - 0.5, 0, 0.9) * 0.36, 0.82, sleepWeight),
			color: [1.0, lerp(0.89, 0.82, sleepWeight), lerp(0.64, 0.44, sleepWeight)],
			alpha: clamp(sleepAuraAlpha * 0.92 + awakeCoreAura, 0.02, 0.26),
		},
	];

	const haloCenterX = worldHeadPivot.x + (halo?.ring.offsetX ?? 0);
	const haloCenterY = worldHeadPivot.y + (halo?.ring.offsetY ?? -138);
	const runeCardHitZones: LumireHitZone[] = [];
	for (const item of evaluatedParts) {
		if (item.part.role !== "rune_card" || !item.visible) continue;
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		const pos = item.positions;
		for (let i = 0; i < pos.length; i += 2) {
			const x = pos[i]!;
			const y = pos[i + 1]!;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
		runeCardHitZones.push({
			id: "rune_card",
			partId: item.part.id,
			x: (minX + maxX) * 0.5,
			y: (minY + maxY) * 0.5,
			radius: Math.max(46, Math.hypot(maxX - minX, maxY - minY) * 0.48),
		});
	}

	const hitZones: LumireHitZone[] = [
		{
			id: "head",
			x: worldLampPos.x,
			y: worldLampPos.y + 8,
			radius: Math.max(76, rig.headRadius * 0.76),
		},
		{
			id: "core",
			x: worldCorePos.x,
			y: worldCorePos.y,
			radius: Math.max(62, rig.bodyRadius * 0.52),
		},
		...runeCardHitZones,
		{
			id: "halo",
			x: haloCenterX,
			y: haloCenterY,
			radius: Math.max(120, (halo?.ring.radiusX ?? 288) * 1.02),
			rx: Math.max(120, (halo?.ring.radiusX ?? 288) * 1.02),
			ry: Math.max(105, (halo?.ring.radiusY ?? 125) * 1.18),
		},
	];

	return {
		parts: evaluatedParts,
		floorShadow,
		auras,
		hitZones,
		worldHeadPivot,
		worldCorePos,
		worldLampPos,
	};
}

export const RIBBON_UV_SILHOUETTE: Readonly<Record<string, readonly (readonly [number, number])[]>> =
	Object.freeze({
		ribbon_L_front: Object.freeze([
			[0.5, 1.0],
			[0.1, 0.99],
			[0.01, 0.98],
			[0.03, 0.8],
			[0.08, 0.63],
			[0.06, 0.62],
			[0.01, 0.64],
			[0.03, 0.58],
			[0.12, 0.6],
			[0.3, 0.7],
		] as const),
		ribbon_R_front: Object.freeze([
			[0.0, 0.24],
			[0.02, 0.49],
			[0.04, 0.71],
			[0.16, 0.87],
			[0.25, 1.0],
			[0.37, 1.0],
			[0.11, 0.96],
			[0.11, 0.97],
			[0.44, 0.96],
			[0.4, 0.65],
		] as const),
	});

export function hitTestDeformedPartDetail(
	partItem: Pick<EvaluatedLumirePart, "part" | "positions" | "uvs" | "indices" | "visible">,
	worldX: number,
	worldY: number,
	alphaMask: LumireAlphaMask | null = null,
): { readonly hit: true; readonly u: number; readonly v: number } | null {
	if (!partItem || !partItem.visible) return null;
	const pos = partItem.positions;
	const uvs = partItem.uvs;
	const indices = partItem.indices;

	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (let i = 0; i < pos.length; i += 2) {
		const x = pos[i]!;
		const y = pos[i + 1]!;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	if (worldX < minX || worldX > maxX || worldY < minY || worldY > maxY) {
		return null;
	}

	let hitU = -1;
	let hitV = -1;
	for (let i = 0; i < indices.length; i += 3) {
		const i0 = indices[i]! * 2;
		const i1 = indices[i + 1]! * 2;
		const i2 = indices[i + 2]! * 2;

		const x0 = pos[i0]!;
		const y0 = pos[i0 + 1]!;
		const x1 = pos[i1]!;
		const y1 = pos[i1 + 1]!;
		const x2 = pos[i2]!;
		const y2 = pos[i2 + 1]!;

		const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
		if (Math.abs(denom) < 1e-6) continue;

		const w0 = ((y1 - y2) * (worldX - x2) + (x2 - x1) * (worldY - y2)) / denom;
		if (w0 < -1e-4 || w0 > 1.0001) continue;
		const w1 = ((y2 - y0) * (worldX - x2) + (x0 - x2) * (worldY - y2)) / denom;
		if (w1 < -1e-4 || w1 > 1.0001) continue;
		const w2 = 1 - w0 - w1;
		if (w2 < -1e-4) continue;

		hitU = clamp(w0 * uvs[i0]! + w1 * uvs[i1]! + w2 * uvs[i2]!, 0, 1);
		hitV = clamp(w0 * uvs[i0 + 1]! + w1 * uvs[i1 + 1]! + w2 * uvs[i2 + 1]!, 0, 1);
		break;
	}

	if (hitU < 0 || hitV < 0) return null;

	if (alphaMask && alphaMask.width > 0 && alphaMask.height > 0 && alphaMask.data) {
		const cx = clamp(Math.floor(hitU * (alphaMask.width - 1)), 0, alphaMask.width - 1);
		const cy = clamp(Math.floor(hitV * (alphaMask.height - 1)), 0, alphaMask.height - 1);
		let maxA = 0;
		for (let dy = -1; dy <= 1; dy += 1) {
			const ny = cy + dy;
			if (ny < 0 || ny >= alphaMask.height) continue;
			const rowOffset = ny * alphaMask.width;
			for (let dx = -1; dx <= 1; dx += 1) {
				const nx = cx + dx;
				if (nx < 0 || nx >= alphaMask.width) continue;
				const a = alphaMask.data[rowOffset + nx]!;
				if (a > maxA) maxA = a;
			}
		}
		return maxA >= 18 ? { hit: true, u: hitU, v: hitV } : null;
	}

	const bands = RIBBON_UV_SILHOUETTE[partItem.part.id];
	if (bands) {
		const idx = clamp(Math.floor(hitV * bands.length), 0, bands.length - 1);
		const [uMin, uMax] = bands[idx]!;
		return hitU >= uMin && hitU <= uMax ? { hit: true, u: hitU, v: hitV } : null;
	}

	return { hit: true, u: hitU, v: hitV };
}

export function hitTestDeformedPart(
	partItem: Pick<EvaluatedLumirePart, "part" | "positions" | "uvs" | "indices" | "visible">,
	worldX: number,
	worldY: number,
	alphaMask: LumireAlphaMask | null = null,
): boolean {
	return hitTestDeformedPartDetail(partItem, worldX, worldY, alphaMask) !== null;
}
