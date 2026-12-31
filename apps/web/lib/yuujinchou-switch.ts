import type { YuujinchouLive2dEngine, YuujinchouStageView } from "./yuujinchou";

export type ObservatorySwitchPhase = "initial" | "leaving" | "clearing" | "switched";
export type ObservatoryVisualPhase = "initial" | "leaving" | "loading" | "ready" | "fallback";
export type ObservatoryStageLoadState = "idle" | "loading" | "ready" | "fallback";

export function resolveLive2dEngine(stage: YuujinchouStageView): YuujinchouLive2dEngine | null {
	if (stage.kind !== "live2d") return null;
	return stage.engine ?? "kuon-shin";
}

export function stageSupportsGlasses(stage: YuujinchouStageView): boolean {
	return resolveLive2dEngine(stage) === "kuon-shin";
}

/**
 * 推导观星台人物舞台的当前可视化阶段，保证切换角色期间任意时刻至多 1 层角色可见：
 * - initial: 首屏加载，保留 SSR poster 与 Live2D 320ms 衔接
 * - leaving: 旧角色淡出清场（约 85ms）
 * - loading: 旧角色已彻底卸载（0 层可见），等待新角色 Live2D 就绪
 * - ready / fallback: 新角色单一图层就绪（仅 Live2D 画布，或仅降级静态 poster）
 */
export function resolveObservatoryVisualPhase(
	switchPhase: ObservatorySwitchPhase,
	stageKind: YuujinchouStageView["kind"],
	loadState: ObservatoryStageLoadState,
): ObservatoryVisualPhase {
	if (switchPhase === "initial") return "initial";
	if (switchPhase === "leaving") return "leaving";
	if (switchPhase === "clearing") return "loading";
	if (stageKind !== "live2d") return "ready";
	if (loadState === "ready") return "ready";
	if (loadState === "fallback") return "fallback";
	return "loading";
}

/** 单调递增的切人竞态令牌锁：只有最新一次切人请求可以提交状态 */
export interface SwitchTokenLock {
	next(): number;
	isCurrent(token: number): boolean;
	current(): number;
}

export function createSwitchTokenLock(): SwitchTokenLock {
	let seq = 0;
	return {
		next(): number {
			seq += 1;
			return seq;
		},
		isCurrent(token: number): boolean {
			return token === seq;
		},
		current(): number {
			return seq;
		},
	};
}
