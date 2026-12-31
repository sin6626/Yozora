import type { EvaluatedLumireFrame, LumireRigTemplates } from "./deformer";
import type {
	LumireBackgroundMode,
	LumireCameraTransform,
	LumireRgb,
	LumireRigPart,
} from "./types";

export type LumireTextureSource =
	| ImageBitmap
	| HTMLCanvasElement
	| OffscreenCanvas
	| HTMLImageElement;

interface AnisoExtension {
	readonly MAX_TEXTURE_MAX_ANISOTROPY_EXT: number;
	readonly TEXTURE_MAX_ANISOTROPY_EXT: number;
}

interface PartGpuEntry {
	readonly vao: WebGLVertexArrayObject;
	readonly posBuffer: WebGLBuffer;
	readonly uvBuffer: WebGLBuffer;
	readonly idxBuffer: WebGLBuffer;
	readonly indexCount: number;
	readonly texture: WebGLTexture;
}

interface PartUniformLocations {
	readonly uCameraTransform: WebGLUniformLocation | null;
	readonly uTex: WebGLUniformLocation | null;
	readonly uBrightness: WebGLUniformLocation | null;
	readonly uTintColor: WebGLUniformLocation | null;
	readonly uGlowAmount: WebGLUniformLocation | null;
	readonly uGlowColor: WebGLUniformLocation | null;
	readonly uOpacity: WebGLUniformLocation | null;
}

interface QuadUniformLocations {
	readonly uCameraTransform: WebGLUniformLocation | null;
	readonly uCenter: WebGLUniformLocation | null;
	readonly uRadius: WebGLUniformLocation | null;
	readonly uScreenSpace: WebGLUniformLocation | null;
	readonly uMode: WebGLUniformLocation | null;
	readonly uColorA: WebGLUniformLocation | null;
	readonly uColorB: WebGLUniformLocation | null;
	readonly uAlpha: WebGLUniformLocation | null;
	readonly uTime: WebGLUniformLocation | null;
}

export interface LumireRenderOptions {
	readonly backgroundMode?: LumireBackgroundMode;
	readonly timeSec?: number;
}

const PART_VERTEX_SHADER = `#version 300 es
in vec2 aPos;
in vec2 aUv;
uniform vec4 uCameraTransform;
out vec2 vUv;
void main() {
	vUv = aUv;
	gl_Position = vec4(
		aPos.x * uCameraTransform.x + uCameraTransform.y,
		aPos.y * uCameraTransform.z + uCameraTransform.w,
		0.0,
		1.0
	);
}
`;

const PART_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uBrightness;
uniform vec3 uTintColor;
uniform float uGlowAmount;
uniform vec3 uGlowColor;
uniform float uOpacity;
out vec4 outColor;

void main() {
	vec4 texel = texture(uTex, vUv);
	float alpha = texel.a * uOpacity;
	vec3 pmColor = texel.rgb * (uTintColor * (uBrightness * uOpacity));

	if (uGlowAmount > 0.0005 && texel.a > 0.0005) {
		vec3 straightRgb = texel.rgb / texel.a;
		float luma = dot(straightRgb, vec3(0.299, 0.587, 0.114));
		float glowMask = smoothstep(0.18, 0.92, luma);
		vec3 glowAdd = uGlowColor * (uGlowAmount * (0.30 + 0.70 * glowMask));
		vec3 lit = straightRgb * uTintColor * uBrightness + glowAdd * (1.0 - straightRgb * 0.42);
		pmColor = lit * alpha;
	}

	outColor = vec4(pmColor, alpha);
}
`;

const QUAD_VERTEX_SHADER = `#version 300 es
in vec2 aUnitPos;
uniform vec4 uCameraTransform;
uniform vec2 uCenter;
uniform vec2 uRadius;
uniform int uScreenSpace;
out vec2 vLocal;
void main() {
	vLocal = aUnitPos;
	if (uScreenSpace == 1) {
		gl_Position = vec4(aUnitPos, 0.0, 1.0);
	} else {
		vec2 world = uCenter + aUnitPos * uRadius;
		gl_Position = vec4(
			world.x * uCameraTransform.x + uCameraTransform.y,
			world.y * uCameraTransform.z + uCameraTransform.w,
			0.0,
			1.0
		);
	}
}
`;

const QUAD_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vLocal;
uniform int uMode;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uAlpha;
uniform float uTime;
out vec4 outColor;

float hash21(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}

void main() {
	if (uMode == 1) {
		float ny = clamp((vLocal.y + 1.0) * 0.5, 0.0, 1.0);
		float radial = length((vLocal - vec2(-0.04, 0.08)) * vec2(0.88, 1.05));
		vec3 col = mix(uColorB, uColorA, smoothstep(0.0, 1.0, ny));
		col += vec3(0.045, 0.052, 0.11) * exp(-radial * radial * 2.1);

		vec2 grid = floor((vLocal * 0.5 + 0.5) * vec2(52.0, 36.0));
		vec2 gv = fract((vLocal * 0.5 + 0.5) * vec2(52.0, 36.0)) - 0.5;
		float h = hash21(grid);
		if (h > 0.955) {
			float d = length(gv);
			float twinkle = 0.55 + 0.45 * sin(uTime * (0.9 + h * 1.8) + h * 40.0);
			float star = exp(-d * d * 58.0) * twinkle * 0.34;
			col += vec3(0.95, 0.91, 1.0) * star;
		}
		outColor = vec4(col, 1.0);
		return;
	}

	float r = length(vLocal);
	float edge = 1.0 - smoothstep(0.68, 1.0, r);
	float falloff = exp(-r * r * 3.9) * edge;
	float a = falloff * uAlpha;
	outColor = vec4(uColorA * a, a);
}
`;

export function computeTargetDpr(devicePixelRatio: number, viewportWidth: number): number {
	const safeDpr =
		Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
	const cap = viewportWidth <= 768 ? 1.5 : 2;
	return Math.min(safeDpr, cap);
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error("WebGL2 failed to allocate shader");
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const info = gl.getShaderInfoLog(shader) || "unknown shader error";
		gl.deleteShader(shader);
		throw new Error(`WebGL2 shader compile error: ${info}`);
	}
	return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
	const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
	const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
	const program = gl.createProgram();
	if (!program) {
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		throw new Error("WebGL2 failed to allocate program");
	}
	gl.attachShader(program, vs);
	gl.attachShader(program, fs);
	gl.linkProgram(program);
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		const info = gl.getProgramInfoLog(program) || "unknown link error";
		gl.deleteProgram(program);
		throw new Error(`WebGL2 program link error: ${info}`);
	}
	return program;
}

function createPlaceholderCanvas(part: LumireRigPart): HTMLCanvasElement | OffscreenCanvas | null {
	const w = Math.max(32, Math.min(256, Math.round(part.bounds.width)));
	const h = Math.max(32, Math.min(256, Math.round(part.bounds.height)));

	let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
	if (typeof OffscreenCanvas !== "undefined") {
		canvas = new OffscreenCanvas(w, h);
	} else if (typeof document !== "undefined") {
		canvas = document.createElement("canvas");
		canvas.width = w;
		canvas.height = h;
	}
	if (!canvas) return null;
	const ctx = canvas.getContext("2d") as
		| CanvasRenderingContext2D
		| OffscreenCanvasRenderingContext2D
		| null;
	if (!ctx) return null;
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = "rgba(218, 214, 240, 0.72)";
	ctx.beginPath();
	ctx.ellipse(w * 0.5, h * 0.5, w * 0.4, h * 0.42, 0, 0, Math.PI * 2);
	ctx.fill();
	return canvas;
}

function isImageBitmap(source: LumireTextureSource): source is ImageBitmap {
	return typeof (source as ImageBitmap).close === "function";
}

export class LumireWebGLRenderer {
	private canvas: HTMLCanvasElement | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private anisoExt: AnisoExtension | null = null;
	private maxAnisotropy = 1;
	private contextLost = false;
	private destroyed = false;
	private cssWidth = 1;
	private cssHeight = 1;
	private dpr = 1;

	private partProgram: WebGLProgram | null = null;
	private partLoc: PartUniformLocations | null = null;
	private quadProgram: WebGLProgram | null = null;
	private quadLoc: QuadUniformLocations | null = null;
	private quadVao: WebGLVertexArrayObject | null = null;
	private quadVbo: WebGLBuffer | null = null;

	private readonly partGpu = new Map<string, PartGpuEntry>();
	private readonly textureSources = new Map<
		string,
		{ readonly source: LumireTextureSource | null; readonly part: LumireRigPart }
	>();
	private lastTemplates: LumireRigTemplates | null = null;
	private resizeObserver: ResizeObserver | null = null;

	private onContextLostCb: (() => void) | null = null;
	private onContextRestoredCb: (() => void) | null = null;

	private readonly handleContextLost = (event: Event): void => {
		event.preventDefault();
		this.contextLost = true;
		this.partGpu.clear();
		this.partProgram = null;
		this.partLoc = null;
		this.quadProgram = null;
		this.quadLoc = null;
		this.quadVao = null;
		this.quadVbo = null;
		this.onContextLostCb?.();
	};

	private readonly handleContextRestored = (): void => {
		if (this.destroyed || !this.gl) return;
		this.contextLost = false;
		try {
			this.initExtensions();
			this.initPrograms();
			if (this.lastTemplates) {
				this.rebuildAllPartGpu(this.lastTemplates);
			}
			this.onContextRestoredCb?.();
		} catch {
			this.contextLost = true;
			this.onContextLostCb?.();
		}
	};

	setOnContextLost(cb: (() => void) | null): void {
		this.onContextLostCb = cb;
	}

	setOnContextRestored(cb: (() => void) | null): void {
		this.onContextRestoredCb = cb;
	}

	isContextLost(): boolean {
		return this.contextLost || Boolean(this.gl?.isContextLost?.());
	}

	getGlObjectCount(): number {
		let count = 0;
		if (this.partProgram) count += 1;
		if (this.quadProgram) count += 1;
		if (this.quadVao) count += 1;
		if (this.quadVbo) count += 1;
		count += this.partGpu.size * 5;
		return count;
	}

	attach(canvas: HTMLCanvasElement | null): boolean {
		this.canvas = canvas;
		if (!canvas || typeof canvas.getContext !== "function") return false;
		if (canvas.style) {
			canvas.style.touchAction = "none";
		}

		const gl = canvas.getContext("webgl2", {
			alpha: true,
			premultipliedAlpha: true,
			antialias: true,
			depth: false,
			stencil: false,
			preserveDrawingBuffer: false,
			powerPreference: "high-performance",
		});
		if (!gl || gl.isContextLost?.()) {
			this.canvas = null;
			return false;
		}

		this.gl = gl;
		this.contextLost = false;
		try {
			this.initExtensions();
			this.initPrograms();
		} catch {
			this.gl = null;
			this.canvas = null;
			return false;
		}

		if (typeof canvas.addEventListener === "function") {
			canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
			canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
		}

		this.syncCanvasSize();
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObserver = new ResizeObserver(() => this.syncCanvasSize());
			this.resizeObserver.observe(canvas);
		}
		return true;
	}

	private initExtensions(): void {
		const gl = this.gl;
		if (!gl) return;
		const ext = (gl.getExtension("EXT_texture_filter_anisotropic") ||
			gl.getExtension("MOZ_EXT_texture_filter_anisotropic") ||
			gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic")) as AnisoExtension | null;
		this.anisoExt = ext;
		if (ext) {
			const maxVal = gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
			this.maxAnisotropy = Math.min(8, Math.max(1, Number(maxVal) || 1));
		} else {
			this.maxAnisotropy = 1;
		}
	}

	syncCanvasSize(): void {
		const canvas = this.canvas;
		if (!canvas) return;
		const rect =
			typeof canvas.getBoundingClientRect === "function"
				? canvas.getBoundingClientRect()
				: { width: canvas.width || 800, height: canvas.height || 800 };
		const width = Math.max(1, Math.round(rect.width || canvas.clientWidth || canvas.width || 1));
		const height = Math.max(
			1,
			Math.round(rect.height || canvas.clientHeight || canvas.height || 1),
		);
		const viewportW = typeof window !== "undefined" ? window.innerWidth || width : width;
		const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		const dpr = computeTargetDpr(rawDpr, viewportW);

		this.cssWidth = width;
		this.cssHeight = height;
		this.dpr = dpr;

		const targetW = Math.max(1, Math.round(width * dpr));
		const targetH = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}
	}

	getViewportCssSize(): { readonly width: number; readonly height: number } {
		return { width: this.cssWidth, height: this.cssHeight };
	}

	private initPrograms(): void {
		const gl = this.gl;
		if (!gl || this.contextLost) return;

		this.partProgram = linkProgram(gl, PART_VERTEX_SHADER, PART_FRAGMENT_SHADER);
		this.partLoc = {
			uCameraTransform: gl.getUniformLocation(this.partProgram, "uCameraTransform"),
			uTex: gl.getUniformLocation(this.partProgram, "uTex"),
			uBrightness: gl.getUniformLocation(this.partProgram, "uBrightness"),
			uTintColor: gl.getUniformLocation(this.partProgram, "uTintColor"),
			uGlowAmount: gl.getUniformLocation(this.partProgram, "uGlowAmount"),
			uGlowColor: gl.getUniformLocation(this.partProgram, "uGlowColor"),
			uOpacity: gl.getUniformLocation(this.partProgram, "uOpacity"),
		};

		this.quadProgram = linkProgram(gl, QUAD_VERTEX_SHADER, QUAD_FRAGMENT_SHADER);
		this.quadLoc = {
			uCameraTransform: gl.getUniformLocation(this.quadProgram, "uCameraTransform"),
			uCenter: gl.getUniformLocation(this.quadProgram, "uCenter"),
			uRadius: gl.getUniformLocation(this.quadProgram, "uRadius"),
			uScreenSpace: gl.getUniformLocation(this.quadProgram, "uScreenSpace"),
			uMode: gl.getUniformLocation(this.quadProgram, "uMode"),
			uColorA: gl.getUniformLocation(this.quadProgram, "uColorA"),
			uColorB: gl.getUniformLocation(this.quadProgram, "uColorB"),
			uAlpha: gl.getUniformLocation(this.quadProgram, "uAlpha"),
			uTime: gl.getUniformLocation(this.quadProgram, "uTime"),
		};

		this.quadVao = gl.createVertexArray();
		this.quadVbo = gl.createBuffer();
		gl.bindVertexArray(this.quadVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
		gl.bufferData(
			gl.ARRAY_BUFFER,
			new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
			gl.STATIC_DRAW,
		);
		const unitLoc = gl.getAttribLocation(this.quadProgram, "aUnitPos");
		if (unitLoc >= 0) {
			gl.enableVertexAttribArray(unitLoc);
			gl.vertexAttribPointer(unitLoc, 2, gl.FLOAT, false, 0, 0);
		}
		gl.bindVertexArray(null);
	}

	uploadRig(
		rigTemplates: LumireRigTemplates,
		texturesById: ReadonlyMap<string, LumireTextureSource | null>,
	): void {
		this.disposePartGpu();
		this.closeTextureSources();
		this.lastTemplates = rigTemplates;
		for (const tpl of rigTemplates.templates) {
			const src = texturesById.get(tpl.part.id) ?? createPlaceholderCanvas(tpl.part);
			this.textureSources.set(tpl.part.id, { source: src, part: tpl.part });
		}
		if (this.gl && !this.contextLost) {
			this.rebuildAllPartGpu(rigTemplates);
		}
	}

	private rebuildAllPartGpu(rigTemplates: LumireRigTemplates): void {
		const gl = this.gl;
		if (!gl || !this.partProgram || this.contextLost) return;
		this.disposePartGpu();

		const posLoc = gl.getAttribLocation(this.partProgram, "aPos");
		const uvLoc = gl.getAttribLocation(this.partProgram, "aUv");

		for (const tpl of rigTemplates.templates) {
			const vao = gl.createVertexArray();
			const posBuffer = gl.createBuffer();
			const uvBuffer = gl.createBuffer();
			const idxBuffer = gl.createBuffer();
			const texture = gl.createTexture();
			if (!vao || !posBuffer || !uvBuffer || !idxBuffer || !texture) continue;

			gl.bindVertexArray(vao);

			gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, tpl.restPositions, gl.DYNAMIC_DRAW);
			if (posLoc >= 0) {
				gl.enableVertexAttribArray(posLoc);
				gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
			}

			gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, tpl.uvs, gl.STATIC_DRAW);
			if (uvLoc >= 0) {
				gl.enableVertexAttribArray(uvLoc);
				gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);
			}

			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
			gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tpl.indices, gl.STATIC_DRAW);

			gl.bindVertexArray(null);

			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			if (this.anisoExt && this.maxAnisotropy > 1) {
				gl.texParameterf(
					gl.TEXTURE_2D,
					this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
					this.maxAnisotropy,
				);
			}

			const entry = this.textureSources.get(tpl.part.id);
			const source = entry?.source ?? null;
			if (source) {
				gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
				gl.generateMipmap(gl.TEXTURE_2D);
			} else {
				const fallbackPx = new Uint8Array([220, 214, 240, 255]);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallbackPx);
			}

			this.partGpu.set(tpl.part.id, {
				vao,
				posBuffer,
				uvBuffer,
				idxBuffer,
				indexCount: tpl.indices.length,
				texture,
			});
		}

		gl.bindTexture(gl.TEXTURE_2D, null);
	}

	render(
		frame: EvaluatedLumireFrame,
		cameraTransform: LumireCameraTransform,
		options: LumireRenderOptions = {},
	): void {
		const gl = this.gl;
		if (
			!gl ||
			!this.partProgram ||
			!this.partLoc ||
			!this.quadProgram ||
			!this.quadLoc ||
			this.contextLost ||
			!this.canvas
		) {
			return;
		}

		const backgroundMode = options.backgroundMode ?? "transparent";
		const timeSec = options.timeSec ?? 0;

		gl.viewport(0, 0, this.canvas.width, this.canvas.height);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.CULL_FACE);

		if (backgroundMode === "transparent") {
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
		} else if (backgroundMode === "dark") {
			gl.clearColor(0.039, 0.045, 0.082, 1.0);
			gl.clear(gl.COLOR_BUFFER_BIT);
		} else {
			gl.clearColor(0.051, 0.063, 0.129, 1.0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			this.drawNightBackdrop(timeSec);
		}

		if (backgroundMode !== "transparent" && frame.floorShadow.alpha > 0.004) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			this.drawRadialQuad(
				cameraTransform,
				frame.floorShadow.x,
				frame.floorShadow.y,
				frame.floorShadow.rx,
				frame.floorShadow.ry,
				[0.025, 0.024, 0.065],
				frame.floorShadow.alpha,
			);
		}

		if (frame.auras.length > 0) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE);
			for (const aura of frame.auras) {
				if (aura.alpha <= 0.004) continue;
				this.drawRadialQuad(
					cameraTransform,
					aura.x,
					aura.y,
					aura.radius,
					aura.radius,
					aura.color,
					aura.alpha,
				);
			}
		}

		gl.useProgram(this.partProgram);
		gl.uniform4f(
			this.partLoc.uCameraTransform,
			cameraTransform.scaleX,
			cameraTransform.offsetX,
			cameraTransform.scaleY,
			cameraTransform.offsetY,
		);
		gl.uniform1i(this.partLoc.uTex, 0);
		gl.activeTexture(gl.TEXTURE0);
		gl.enable(gl.BLEND);

		for (const item of frame.parts) {
			if (!item.visible || item.opacity <= 0.002) continue;
			const gpu = this.partGpu.get(item.part.id);
			if (!gpu) continue;

			if (item.blendMode === "additive") {
				gl.blendFunc(gl.ONE, gl.ONE);
			} else {
				gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			}

			gl.bindVertexArray(gpu.vao);
			gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posBuffer);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, item.positions);

			gl.bindTexture(gl.TEXTURE_2D, gpu.texture);
			gl.uniform1f(this.partLoc.uBrightness, item.brightness);
			gl.uniform3f(
				this.partLoc.uTintColor,
				item.tintColor[0],
				item.tintColor[1],
				item.tintColor[2],
			);
			gl.uniform1f(this.partLoc.uGlowAmount, item.glowAmount);
			gl.uniform3f(
				this.partLoc.uGlowColor,
				item.glowColor[0],
				item.glowColor[1],
				item.glowColor[2],
			);
			gl.uniform1f(this.partLoc.uOpacity, item.opacity);

			gl.drawElements(gl.TRIANGLES, gpu.indexCount, gl.UNSIGNED_SHORT, 0);
		}

		gl.bindVertexArray(null);
	}

	private drawNightBackdrop(timeSec: number): void {
		const gl = this.gl;
		if (!gl || !this.quadProgram || !this.quadLoc || !this.quadVao) return;
		gl.disable(gl.BLEND);
		gl.useProgram(this.quadProgram);
		gl.uniform1i(this.quadLoc.uScreenSpace, 1);
		gl.uniform1i(this.quadLoc.uMode, 1);
		gl.uniform3f(this.quadLoc.uColorA, 0.052, 0.064, 0.135);
		gl.uniform3f(this.quadLoc.uColorB, 0.095, 0.105, 0.212);
		gl.uniform1f(this.quadLoc.uAlpha, 1.0);
		gl.uniform1f(this.quadLoc.uTime, timeSec);
		gl.bindVertexArray(this.quadVao);
		gl.drawArrays(gl.TRIANGLES, 0, 6);
		gl.bindVertexArray(null);
	}

	private drawRadialQuad(
		cameraTransform: LumireCameraTransform,
		cx: number,
		cy: number,
		rx: number,
		ry: number,
		color: LumireRgb,
		alpha: number,
	): void {
		const gl = this.gl;
		if (!gl || !this.quadProgram || !this.quadLoc || !this.quadVao) return;
		gl.useProgram(this.quadProgram);
		gl.uniform4f(
			this.quadLoc.uCameraTransform,
			cameraTransform.scaleX,
			cameraTransform.offsetX,
			cameraTransform.scaleY,
			cameraTransform.offsetY,
		);
		gl.uniform1i(this.quadLoc.uScreenSpace, 0);
		gl.uniform1i(this.quadLoc.uMode, 0);
		gl.uniform2f(this.quadLoc.uCenter, cx, cy);
		gl.uniform2f(this.quadLoc.uRadius, rx, ry);
		gl.uniform3f(this.quadLoc.uColorA, color[0], color[1], color[2]);
		gl.uniform1f(this.quadLoc.uAlpha, alpha);
		gl.bindVertexArray(this.quadVao);
		gl.drawArrays(gl.TRIANGLES, 0, 6);
		gl.bindVertexArray(null);
	}

	private disposePartGpu(): void {
		const gl = this.gl;
		if (gl && !this.contextLost) {
			for (const gpu of this.partGpu.values()) {
				gl.deleteVertexArray(gpu.vao);
				gl.deleteBuffer(gpu.posBuffer);
				gl.deleteBuffer(gpu.uvBuffer);
				gl.deleteBuffer(gpu.idxBuffer);
				gl.deleteTexture(gpu.texture);
			}
		}
		this.partGpu.clear();
	}

	private closeTextureSources(): void {
		for (const entry of this.textureSources.values()) {
			if (entry.source && isImageBitmap(entry.source)) {
				entry.source.close();
			}
		}
		this.textureSources.clear();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}
		if (this.canvas && typeof this.canvas.removeEventListener === "function") {
			this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
			this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
		}
		this.disposePartGpu();
		this.closeTextureSources();
		if (this.gl && !this.contextLost) {
			if (this.quadVao) this.gl.deleteVertexArray(this.quadVao);
			if (this.quadVbo) this.gl.deleteBuffer(this.quadVbo);
			if (this.partProgram) this.gl.deleteProgram(this.partProgram);
			if (this.quadProgram) this.gl.deleteProgram(this.quadProgram);
			this.gl.getExtension("WEBGL_lose_context")?.loseContext();
		}
		this.partProgram = null;
		this.partLoc = null;
		this.quadProgram = null;
		this.quadLoc = null;
		this.quadVao = null;
		this.quadVbo = null;
		this.lastTemplates = null;
		this.gl = null;
		this.canvas = null;
	}
}
