"use client";

import { Music2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  COMPANION_DISPLAY_KEYS,
  COMPANION_STATES,
  companionRegionLabel,
  cpsToFrameMs,
  type CompanionDisplayKey,
  type CompanionStateId,
} from "@/lib/companion-states";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./owner-presence.css";
import "./companion.css";

// 右下角状态伴侣“小夜灯”的纯视图（方向 C，画板 .workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html）。
// 只按 props 画：不 fixed、不读 localStorage、不监听 document / window、不量 DOM、不写 <html>。
// 摆在哪、收不收、页面是否隐藏、是否减少动态效果，都由宿主（全站是 companion-host.tsx，调试页是 debug/companion-preview.tsx）算好传进来，
// 所以调试页的实例和全站的实例互不影响。精灵图帧、光的亮度和根上的 data-state / data-key 由下面的播放器直接写 DOM，不走 React 状态。

export type CompanionSheets = Readonly<Record<CompanionStateId, string>>;

export type CompanionLabels = {
  region: string;
  collapse: string;
  expand: string;
  status: Readonly<Record<CompanionDisplayKey, string>>;
  // 外文页面没有译文、退回中文的那几条，标 lang="zh-CN"（宿主用 companionTextLang 算）
  statusLang?: Partial<Record<CompanionDisplayKey, "zh-CN">>;
};

export type CompanionProps = {
  sheets: CompanionSheets | null; // 4 张精灵图（后台 theme/yozora.companion 或调试页本机预览）；没有就只剩小夜灯
  state: CompanionStateId;
  listening: boolean; // 只叠在 idle 上（B7）
  cps: number;
  collapsed: boolean;
  peek?: boolean; // 手机一言 / 小本子上临时探头
  nest?: boolean; // 手机小本子收进索引贴空档
  spriteSize: number; // 112 / 104 / 88
  lampSize: number; // 32
  lift?: number;
  dx?: number;
  announce?: boolean; // 宿主按限流规则决定这次换状态要不要把字露 4 秒（B6）
  yielding?: boolean; // 桌面上鼠标移到她身上：淡开让路，好看清、点到身后的东西
  reducedMotion?: boolean;
  paused?: boolean; // 标签页在后台
  labels: CompanionLabels;
  onToggle: () => void;
  className?: string;
};

// 光的目标亮度（PRD 2.3）：打字越快越亮，思索暗一点，睡着屏幕熄灭
const LIT: Record<Exclude<CompanionStateId, "typing">, number> = { thinking: 0.22, idle: 0.3, sleep: 0 };
const typingLit = (cps: number) => 0.4 + 0.45 * Math.min(cps / 12, 1);
const STOP_TAIL_MS = 400; // 停手时先把这一拍减速敲完，最多等这么久再换状态
const STOP_TAIL_CPS = 0.8;
const CPS_TAU_MS = 350;
const PRELOAD_FALLBACK_MS = 1200;
const HOP_PX = 80; // 一下子挪得比这远就不滑了，灯熄一下、在新位置重新亮起

type Move = "up" | "down" | "hop-a" | "hop-b";

type PlayerInput = Pick<CompanionProps, "sheets" | "state" | "listening" | "cps" | "collapsed" | "reducedMotion" | "paused">;

function cssUrl(url: string) {
  return `url(${JSON.stringify(url)})`;
}

// 宿主每次渲染可能新建同样内容的对象：按 4 个地址比，地址没变就不重画、不重新预热
function sameSheets(a: CompanionSheets | null, b: CompanionSheets | null) {
  return a === b || (a !== null && b !== null && a.typing === b.typing && a.idle === b.idle && a.thinking === b.thinking && a.sleep === b.sleep);
}

// 精灵图播放器：两层叠着交叉淡入换状态（200ms，CSS）。只有展开、可见、不减少动态效果时才动：
// typing（和停手收尾的 400ms）用 requestAnimationFrame 按 cps 变速；idle、sleep 用 setTimeout 按画稿时长走；thinking 静止。
// 收起时不请求任何精灵图（C5），展开后先画当前状态，其余三张空闲时预热。
// 根上的 data-state / data-key 也由这里写：停手收尾时她还在敲最后一拍，文案、灯珠、屏幕光、敲键闪光都要跟着画面继续算打字，
// 收尾敲完换图那一刻再一起换（文案和灯的 CSS 都挂在这两个属性上）。
class SpritePlayer {
  private input: PlayerInput;
  private front = 0;
  private frame = 0;
  private shown: CompanionStateId | null = null; // 两层里正在显示的状态；还没展开过时为 null（一张图都没拉）
  private smoothed = 0;
  private pending: number | null = null; // 停手收尾开始的时刻
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: number | null = null;
  private acc = 0;
  private flick = false;
  private tick = 0;
  private lit = -1;
  private preloaded: CompanionSheets | null = null;
  private idle: (() => void) | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly layers: readonly [HTMLElement, HTMLElement],
    input: PlayerInput,
  ) {
    this.input = input;
    this.layers[0].classList.add("is-front");
    this.layers[1].classList.remove("is-front");
  }

  update(next: PlayerInput) {
    const prev = this.input;
    this.input = next;
    const live = !next.collapsed && !next.paused;

    if (this.shown === null) {
      if (live && next.sheets) this.commit(next.state);
    } else if (!sameSheets(next.sheets, prev.sheets)) {
      this.shown = null;
      for (const layer of this.layers) layer.style.removeProperty("--companion-sheet");
      if (live && next.sheets) this.commit(next.state);
    } else if (next.state === this.shown) {
      this.pending = null;
    } else if (this.shown === "typing" && live && !next.reducedMotion && this.raf !== 0) {
      this.pending ??= performance.now();
    } else {
      this.commit(next.state);
    }

    this.schedule(); // 收起、隐藏、减少动态效果时会当场结束收尾
    this.writeState();
    this.writeLit();
  }

  destroy() {
    this.stop();
    this.idle?.();
  }

  private paint(layer: HTMLElement, id: CompanionStateId, frame: number) {
    const sheets = this.input.sheets;
    if (!sheets) return;
    const spec = COMPANION_STATES[id];
    const col = frame % spec.columns;
    const row = Math.floor(frame / spec.columns);
    layer.style.setProperty("--companion-sheet", cssUrl(sheets[id]));
    layer.style.setProperty("--companion-sheet-size", `${spec.columns * 100}% ${spec.rows * 100}%`);
    layer.style.setProperty(
      "--companion-frame",
      `${spec.columns > 1 ? (col / (spec.columns - 1)) * 100 : 0}% ${spec.rows > 1 ? (row / (spec.rows - 1)) * 100 : 0}%`,
    );
  }

  private commit(id: CompanionStateId) {
    this.pending = null;
    if (this.timer !== null) clearTimeout(this.timer); // 换状态后按新状态的时长重新排
    this.timer = null;
    this.acc = 0;
    this.frame = COMPANION_STATES[id].staticFrame;
    const back = this.layers[this.front ? 0 : 1];
    const front = this.layers[this.front];
    this.paint(back, id, this.frame);
    if (this.shown === null) {
      // 第一次显示没有旧图可淡出：两层都画上，直接出现
      this.paint(front, id, this.frame);
    } else {
      back.classList.add("is-front");
      front.classList.remove("is-front");
      this.front = this.front ? 0 : 1;
    }
    this.shown = id;
    this.preloadRest();
  }

  // 画面上的状态：停手收尾时还是 typing
  private get visual(): CompanionStateId {
    return this.pending !== null ? "typing" : this.input.state;
  }

  private writeState() {
    const state = this.visual;
    const key = state === "idle" && this.input.listening ? "listening" : state;
    if (this.root.dataset.state !== state) this.root.dataset.state = state;
    if (this.root.dataset.key !== key) this.root.dataset.key = key;
  }

  // 亮度只在变化时写（CSS 用注册过的 --companion-lit 过渡，不靠 rAF 逼近，收敛后零写入）
  private writeLit() {
    const { cps, collapsed } = this.input;
    const state = this.visual;
    const target = state === "typing" ? typingLit(collapsed || this.raf === 0 ? cps : this.smoothed) : LIT[state];
    if (Math.abs(target - this.lit) < 0.002) return;
    this.lit = target;
    this.root.style.setProperty("--companion-lit", target.toFixed(3));
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.timer !== null) clearTimeout(this.timer);
    this.raf = 0;
    this.timer = null;
    this.last = null;
  }

  private schedule() {
    const { collapsed, paused, reducedMotion } = this.input;
    const running = this.raf !== 0;
    if (collapsed || paused || reducedMotion || this.shown === null) {
      this.stop();
      if (this.pending !== null) this.commit(this.input.state);
      if (reducedMotion && this.shown !== null) {
        this.frame = COMPANION_STATES[this.shown].staticFrame;
        this.paint(this.layers[this.front], this.shown, this.frame);
      }
      return;
    }
    if (this.shown === "typing" || this.pending !== null) {
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
      if (!running) this.raf = requestAnimationFrame(this.step);
      return;
    }
    if (running) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.last = null;
    const spec = COMPANION_STATES[this.shown];
    if (spec.frames < 2 || this.timer !== null) return;
    this.timer = setTimeout(this.advance, spec.durationsMs[this.frame]);
  }

  // idle / sleep：每一帧按画稿时长排下一次（idle 睁眼 2800ms、眨眼 150ms；sleep 每帧 500ms）
  private advance = () => {
    this.timer = null;
    const id = this.shown;
    if (!id) return;
    const spec = COMPANION_STATES[id];
    this.frame = (this.frame + 1) % spec.frames;
    this.paint(this.layers[this.front], id, this.frame);
    this.timer = setTimeout(this.advance, spec.durationsMs[this.frame]);
  };

  // typing：cps 先按 τ=350ms 平滑，再按 cpsToFrameMs 决定这一帧停多久；每推进一帧闪一下屏幕光和灯珠
  private step = (t: number) => {
    this.raf = 0;
    const dt = this.last === null ? 0 : Math.min(t - this.last, 100);
    this.last = t;
    const target = this.pending !== null ? STOP_TAIL_CPS : this.input.cps;
    this.smoothed += (target - this.smoothed) * (1 - Math.exp(-dt / CPS_TAU_MS));
    if (this.pending !== null && t - this.pending >= STOP_TAIL_MS) return this.finishTail();
    this.acc += dt;
    for (;;) {
      const ms = cpsToFrameMs(this.smoothed);
      if (this.acc < ms) break;
      this.acc -= ms;
      this.frame = (this.frame + 1) % COMPANION_STATES.typing.frames;
      this.paint(this.layers[this.front], "typing", this.frame);
      this.flick = !this.flick;
      this.tick = (this.tick + 1) % 3;
      this.root.dataset.flick = this.flick ? "a" : "b";
      this.root.dataset.tick = String(this.tick);
      this.writeLit();
      if (this.pending !== null && this.frame === 0) return this.finishTail();
    }
    this.raf = requestAnimationFrame(this.step);
  };

  private finishTail() {
    this.last = null;
    this.commit(this.input.state);
    this.writeState();
    this.writeLit();
    this.schedule();
  }

  private preloadRest() {
    const sheets = this.input.sheets;
    if (!sheets || sameSheets(this.preloaded, sheets)) return;
    this.preloaded = sheets;
    this.idle?.();
    const warm = () => {
      this.idle = null;
      for (const url of Object.values(sheets)) {
        const image = new Image();
        image.decoding = "async";
        image.src = url;
      }
    };
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(warm, { timeout: PRELOAD_FALLBACK_MS * 2 });
      this.idle = () => cancelIdleCallback(handle);
    } else {
      const handle = setTimeout(warm, PRELOAD_FALLBACK_MS);
      this.idle = () => clearTimeout(handle);
    }
  }
}

export default function Companion({
  sheets,
  state,
  listening,
  cps,
  collapsed,
  peek = false,
  nest = false,
  spriteSize,
  lampSize,
  lift = 0,
  dx = 0,
  announce = false,
  yielding = false,
  reducedMotion = false,
  paused = false,
  labels,
  onToggle,
  className,
}: CompanionProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const layerA = useRef<HTMLSpanElement>(null);
  const layerB = useRef<HTMLSpanElement>(null);
  const player = useRef<SpritePlayer | null>(null);
  const displayKey: CompanionDisplayKey = state === "idle" && listening ? "listening" : state;
  // data-state / data-key 只在首帧由 React 输出（服务端渲染和播放器建好之前要对），之后归播放器写，React 不再碰
  const [initialKey] = useState(() => ({ state, key: displayKey }));
  // 怎么挪到新位置：往上让要快，让开浮上来的工具条；落回原位慢慢跟着下沉的工具条，不会压上去；
  // 一下子挪很远（手机一言底部弹卡、小本子探头抬出页码）滑过去总会划过正在浮出的卡片、页码，就熄灯换位。
  // 连着两次熄灯换位要换个动画名才会重播
  const [lastLift, setLastLift] = useState(lift);
  const [move, setMove] = useState<Move>("down");
  if (lift !== lastLift) {
    setLastLift(lift);
    setMove(Math.abs(lift - lastLift) > HOP_PX ? (move === "hop-a" ? "hop-b" : "hop-a") : lift > lastLift ? "up" : "down");
  }

  // 两个都是布局阶段：建播放器要排在下面的 update 前面
  useLayoutEffect(() => {
    if (!rootRef.current || !layerA.current || !layerB.current) return;
    const instance = new SpritePlayer(rootRef.current, [layerA.current, layerB.current], { sheets: null, state, listening, cps, collapsed: true, reducedMotion, paused });
    player.current = instance;
    return () => {
      instance.destroy();
      player.current = null;
    };
    // 播放器只建一次，后面的变化都走下面的 update
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 布局阶段更新：换状态时文案、灯珠和 React 输出的 aria-label、data-announce 落在同一帧
  useLayoutEffect(() => {
    player.current?.update({ sheets, state, listening, cps, collapsed, reducedMotion, paused });
  }, [sheets, state, listening, cps, collapsed, reducedMotion, paused]);

  const style = {
    "--companion-size": `${spriteSize}px`,
    "--companion-lamp": `${lampSize}px`,
    "--companion-lift": `${lift}px`,
    "--companion-dx": `${dx}px`,
    // 收起时灯珠跟着打字节奏一明一灭：纯 CSS 动画，周期就是这一档的帧间隔，不跑任何脚本
    "--companion-beat": `${Math.round(cpsToFrameMs(cps))}ms`,
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={className ? `companion ${className}` : "companion"}
      role="region"
      aria-label={companionRegionLabel(labels.region, labels.status[displayKey])}
      data-no-well=""
      data-state={initialKey.state}
      data-key={initialKey.key}
      data-collapsed={collapsed ? "" : undefined}
      data-peek={peek ? "" : undefined}
      data-nest={nest ? "" : undefined}
      data-announce={announce ? "" : undefined}
      data-yield={yielding ? "" : undefined}
      data-reduced={reducedMotion ? "" : undefined}
      data-move={move}
      style={style}
    >
      <div className="companion-scene" aria-hidden="true">
        <span className="companion-figure">
          <span className="companion-pool" />
          <span className="companion-sprite">
            <span ref={layerA} className="companion-layer">
              <span className="companion-light" />
              <span className="companion-moon" />
            </span>
            <span ref={layerB} className="companion-layer">
              <span className="companion-light" />
              <span className="companion-moon" />
            </span>
          </span>
          <span className="companion-notes">
            <Music2 size={12} strokeWidth={2} />
            <Music2 size={12} strokeWidth={2} />
          </span>
        </span>
      </div>
      {/* 五条文案叠在同一格，只显示当前那条：格子永远是最长那条的宽度，旁边的小灯不会被推走。读屏读区域的 aria-label，这里不重复 */}
      <span className="companion-say" aria-hidden="true">
        <span className="companion-say-stack">
          {COMPANION_DISPLAY_KEYS.map((key) => (
            <span key={key} data-key={key} lang={labels.statusLang?.[key]}>
              {labels.status[key]}
            </span>
          ))}
        </span>
        <span className="companion-say-slot">
          <span className="companion-tick">
            <i />
            <i />
            <i />
          </span>
          <span className="presence-bars" data-playing="">
            <i />
            <i />
            <i />
            <i />
          </span>
        </span>
      </span>
      <button type="button" className="companion-lamp" aria-expanded={!collapsed} aria-label={collapsed ? labels.expand : labels.collapse} onClick={onToggle}>
        <span className="companion-bulb" />
      </button>
    </div>
  );
}
