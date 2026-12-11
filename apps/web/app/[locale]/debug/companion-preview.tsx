"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Companion, { type CompanionLabels, type CompanionSheets } from "@/components/companion";
import { useLocale, useT } from "@/components/locale-provider";
import SkyMenu from "@/components/sky-menu";
import ThemeToggle from "@/components/theme-switcher";
import { zh } from "@/lib/i18n/messages";
import { COMPANION_DIMENSIONS, type CompanionSizeClass } from "@/lib/companion-layout";
import {
  ANNOUNCE_DURATION_MS,
  COMPANION_DISPLAY_KEYS,
  COMPANION_STATE_IDS,
  companionRegionLabel,
  companionTextLang,
  cpsToFrameMs,
  shouldAnnounceCompanionChange,
  type CompanionDisplayKey,
  type CompanionStateId,
} from "@/lib/companion-states";
import "./companion-preview.css";

// 调试页“右下角状态伴侣”：直接用纯视图 Companion，状态全由这里的控件给，不读 Core、不连 WebSocket、不读写 localStorage。
// 图集优先用后台 theme/yozora.companion 的图床地址；没配置时读本机 .local/companion-assets/（只有开发环境的 /api/debug/companion 给，生产 404）。
// 页面只放一个实例：e2e 在这里量 idle 5 秒内的 rAF 次数和 1 / 12 cps 的步进比，多一个在打字的实例就量不准了。

type Form = "expanded" | "collapsed";
type Source = "config" | "local";
type Local = { status: "loading" } | { status: "ready"; sheets: CompanionSheets } | { status: "missing" };

const forms: [Form, string][] = [["expanded", "展开"], ["collapsed", "收起小夜灯"]];
const sizes: [CompanionSizeClass, string][] = [["wide", "112 宽屏"], ["narrow", "104 窄桌面"], ["phone", "88 手机"]];
// 爆发打字：几秒里忽快忽慢，然后停手，先把这一拍减速敲完再进思索
const burstPlan: [number, number][] = [[0, 2], [700, 5.5], [1500, 9], [2300, 13], [3200, 7], [4100, 11], [5000, 6]];
const burstStopAt = 6000;
const localBase = "/api/debug/companion";
const TOOLS_LIFT = 62; // 模拟窄屏文章页浮上来的阅读工具条，伴侣滑上去让开
const CARD_LIFT = 160; // 模拟手机一言底部弹出的卡片，伴侣一下子要抬这么高（熄灯换位）
const clock = () => Date.now(); // 只在点按钮、计时器里调用（播报限流要的时刻）

const reduceQuery = "(prefers-reduced-motion: reduce)";
const watchReduce = (onChange: () => void) => {
  const query = matchMedia(reduceQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const watchHidden = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};

export default function CompanionPreview({ configured }: { configured: CompanionSheets | null }) {
  const t = useT().companion;
  const locale = useLocale();
  const [source, setSource] = useState<Source>(configured ? "config" : "local");
  const [local, setLocal] = useState<Local>({ status: "loading" });
  const [state, setState] = useState<CompanionStateId>("typing");
  const [cps, setCps] = useState(4);
  const [listening, setListening] = useState(false);
  const [form, setForm] = useState<Form>("expanded");
  const [size, setSize] = useState<CompanionSizeClass>("wide");
  const [pinned, setPinned] = useState(true);
  const [reducedSim, setReducedSim] = useState(false);
  const [tools, setTools] = useState(false);
  const [card, setCard] = useState(false);
  const [yielding, setYielding] = useState(false);
  const [flash, setFlash] = useState(false);
  const burst = useRef<ReturnType<typeof setTimeout>[]>([]);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const announced = useRef<{ key: CompanionDisplayKey | null; at: number | null }>({ key: "typing", at: null });

  const systemReduce = useSyncExternalStore(watchReduce, () => matchMedia(reduceQuery).matches, () => false);
  const hidden = useSyncExternalStore(watchHidden, () => document.hidden, () => false);

  useEffect(() => {
    if (source !== "local") return;
    let active = true;
    fetch(`${localBase}/manifest.json`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((manifest: { states?: Partial<Record<CompanionStateId, { file?: string }>> } | null) => {
        if (!active) return;
        const files = COMPANION_STATE_IDS.map((id) => manifest?.states?.[id]?.file);
        if (files.some((file) => typeof file !== "string")) return setLocal({ status: "missing" });
        const [typing, thinking, idle, sleep] = files.map((file) => `${localBase}/${file}`);
        setLocal({ status: "ready", sheets: { typing, thinking, idle, sleep } });
      })
      .catch(() => active && setLocal({ status: "missing" }));
    return () => {
      active = false;
    };
  }, [source]);

  useEffect(() => {
    const timers = burst.current;
    return () => {
      timers.forEach(clearTimeout);
      clearTimeout(flashTimer.current);
    };
  }, []);

  const displayKey: CompanionDisplayKey = state === "idle" && listening ? "listening" : state;

  // 换状态时按真实的限流规则决定要不要把字露 4 秒（首次不播、typing ↔ thinking 不播、30 秒内只播一次）
  const show = (nextState: CompanionStateId, nextListening: boolean) => {
    setState(nextState);
    setListening(nextListening);
    const key: CompanionDisplayKey = nextState === "idle" && nextListening ? "listening" : nextState;
    const now = clock();
    const previous = announced.current;
    const flashIt = shouldAnnounceCompanionChange({ prevKey: previous.key, nextKey: key, lastAnnouncedAt: previous.at, now });
    announced.current = { key, at: flashIt ? now : previous.at };
    if (!flashIt) return;
    setFlash(true);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(false), ANNOUNCE_DURATION_MS);
  };

  const sheets = source === "config" ? configured : local.status === "ready" ? local.sheets : null;
  const labels = useMemo<CompanionLabels>(() => {
    const statusLang: Partial<Record<CompanionDisplayKey, "zh-CN">> = {};
    for (const key of COMPANION_DISPLAY_KEYS) {
      const lang = companionTextLang(locale, t.status[key], zh.companion.status[key]);
      if (lang) statusLang[key] = lang;
    }
    return { region: t.regionLabel, collapse: t.collapse, expand: t.expand, status: t.status, statusLang };
  }, [locale, t]);

  const stopBurst = () => {
    burst.current.forEach(clearTimeout);
    burst.current.length = 0;
  };
  const pickState = (next: CompanionStateId) => {
    stopBurst();
    show(next, listening);
    if (next === "typing" && cps === 0) setCps(4);
  };
  // 拖到 0 等于停手：转思索；拖到 0 以上就是在打字
  const changeCps = (value: number) => {
    stopBurst();
    setCps(value);
    if (value > 0) show("typing", listening);
    else if (state === "typing") show("thinking", listening);
  };
  const startBurst = () => {
    stopBurst();
    show("typing", listening);
    burst.current.push(
      ...burstPlan.map(([at, value]) => setTimeout(() => setCps(value), at)),
      setTimeout(() => show("thinking", listening), burstStopAt),
    );
  };

  const dim = COMPANION_DIMENSIONS[size];
  const collapsed = form === "collapsed";
  const lift = dim.edge + (tools ? TOOLS_LIFT : 0) + (card ? CARD_LIFT : 0);
  const toggle = () => setForm((current) => (current === "expanded" ? "collapsed" : "expanded"));
  const reducedMotion = systemReduce || reducedSim;

  const sourceNote =
    source === "config"
      ? "图集：后台 theme/yozora.companion 的图床地址"
      : local.status === "ready"
        ? "图集：本机 .local/companion-assets/（只在开发环境由 /api/debug/companion 提供，生产 404，图片不进 git）"
        : local.status === "loading"
          ? "图集：正在读本机 .local/companion-assets/manifest.json…"
          : "本机没有 .local/companion-assets/：先跑 node scripts/prepare-companion-assets.mjs，或在后台 theme/yozora 片段里写 companion 的 4 个图床地址。现在只有小夜灯";

  return (
    <div className="companion-preview">
      {!configured && (
        <p className="post-meta">
          后台还没配置：在“配置与云函数”的 theme/yozora 片段里加 <code>companion: {"{ typing, idle, thinking, sleep }"}</code>（4 个 http(s) 图床地址），全站才会出现伴侣；下面先用本机预览。
        </p>
      )}
      <div className="companion-preview-controls">
        <div className="companion-preview-row" role="group" aria-label="状态">
          {COMPANION_STATE_IDS.map((id) => (
            <button key={id} type="button" className="toggle-chip" aria-pressed={state === id} onClick={() => pickState(id)}>
              {id}
            </button>
          ))}
          <button type="button" className="btn btn-sm" onClick={startBurst}>
            爆发打字 → 停手
          </button>
          <button type="button" className="toggle-chip" aria-pressed={listening} onClick={() => show(state, !listening)}>
            正在听歌
          </button>
        </div>
        <label className="companion-preview-row companion-preview-speed">
          <span>打字速度</span>
          <input type="range" min={0} max={15} step={0.5} value={cps} onChange={(event) => changeCps(Number(event.target.value))} />
          {/* 数字只在调试面板出现，正式页面的伴侣里永远只有泛化文案 */}
          <output>
            {cps.toFixed(1)} 键/秒 · {Math.round(cpsToFrameMs(cps))} ms/帧
          </output>
        </label>
        <div className="companion-preview-row" role="group" aria-label="形态">
          {forms.map(([value, name]) => (
            <button key={value} type="button" className="toggle-chip" aria-pressed={form === value} onClick={() => setForm(value)}>
              {name}
            </button>
          ))}
        </div>
        <div className="companion-preview-row" role="group" aria-label="画幅">
          {sizes.map(([value, name]) => (
            <button key={value} type="button" className="toggle-chip" aria-pressed={size === value} onClick={() => setSize(value)}>
              {name}
            </button>
          ))}
          <button type="button" className="toggle-chip" aria-pressed={pinned} onClick={() => setPinned((value) => !value)}>
            文案常显
          </button>
          <button type="button" className="toggle-chip" aria-pressed={reducedSim} onClick={() => setReducedSim((value) => !value)}>
            模拟减少动态效果
          </button>
          <button type="button" className="toggle-chip" aria-pressed={tools} onClick={() => setTools((value) => !value)}>
            模拟阅读工具条（抬高 {TOOLS_LIFT}px）
          </button>
          <button type="button" className="toggle-chip" aria-pressed={card} onClick={() => setCard((value) => !value)}>
            模拟底部弹卡（抬高 {CARD_LIFT}px）
          </button>
          <button type="button" className="toggle-chip" aria-pressed={yielding} onClick={() => setYielding((value) => !value)}>
            模拟鼠标在她身上（淡开）
          </button>
        </div>
        <div className="companion-preview-row">
          <span className="post-meta">整页主题 / 配色（墨黑浅色、银河浅色是必看组合）</span>
          <ThemeToggle />
          <SkyMenu />
          {configured && (
            <span role="group" aria-label="图集" className="companion-preview-row">
              <button type="button" className="toggle-chip" aria-pressed={source === "config"} onClick={() => setSource("config")}>
                后台图床
              </button>
              <button type="button" className="toggle-chip" aria-pressed={source === "local"} onClick={() => setSource("local")}>
                本机预览
              </button>
            </span>
          )}
        </div>
      </div>
      <div className="companion-preview-stage">
        <div className="companion-preview-anchor">
          <Companion
            sheets={sheets}
            state={state}
            listening={listening}
            cps={cps}
            collapsed={collapsed}
            spriteSize={dim.sprite}
            lampSize={dim.lamp}
            lift={lift}
            announce={pinned || flash}
            yielding={yielding}
            reducedMotion={reducedMotion}
            paused={hidden}
            labels={labels}
            onToggle={toggle}
          />
        </div>
      </div>
      <dl className="companion-preview-readout">
        <dt>读屏</dt>
        <dd>{companionRegionLabel(labels.region, labels.status[displayKey])}</dd>
        <dt>按钮</dt>
        <dd>{collapsed ? labels.expand : labels.collapse}</dd>
        <dt>来源</dt>
        <dd>{sourceNote}</dd>
      </dl>
    </div>
  );
}
