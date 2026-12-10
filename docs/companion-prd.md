# 全站实时状态伴侣需求变更单

状态：已冻结（已完整吸收 Advisor (a) 26 条必须修订、建议项与 Sin 的 C4 / B7 拍板）
目标仓库：`SinPersonalSpace` (Yozora，`main` 分支)
选定画板：方向 C 小夜灯（源码位于 `.workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html`，共用核心位于 `pages/shared/companion-core.js`，说明见 `.workflow/companion-artboard/README.md`）
前置关联：`docs/owner-presence.md`、`scripts/functions/ps-update.ts`、`apps/web/lib/presence.ts`、`apps/web/lib/theme-config.ts`

## 1. 背景与目标

Yozora 已在页头站名区通过 `OwnerPresence` 展示站长当前使用的应用与正在播放的音乐。本变更在全站右下角增加可选开启、可折叠的「方向 C 小夜灯」实时状态伴侣，把站长在电脑前的敲键节奏与活动状态以低打扰方式同步给访客。

本轮目标如下。

1. 遵循 Yozora 开源主题边界：在后台配置片段 `theme/yozora` 新增 `companion` 开关与 4 张精灵图 URL，默认关闭；久遠真私有人设图通过 R2 图床分发，绝不提交进公开 Git 仓库。
2. 落地「方向 C 小夜灯」纯视图、非常驻 `rAF` 播放器、伴侣专用光色令牌与 `/debug` 交互模拟面板，并通过统一纯函数避让规则覆盖全站所有页面与视口。
3. 建立 4 态状态机 (`typing`、`thinking`、`idle`、`sleep`) 与实时 `cps` 变速播放机制，听歌氛围仅叠加在 `idle` 上；预留可插拔状态注册表，后续增改画稿无需重构播放器。
4. 以向后兼容方式扩展云函数 `/fn/ps/update`，保持 Yohaku Companion 现有报文零改动，解决匀速打字节流基准、生产 15 秒 GET 缓存与跨时钟问题，严格执行隐私清洗与泛化展示。

## 2. 开源开关、挂载边界与选定视觉方向

### 2.1 `theme/yozora` 开关与开源仓库边界（C4 拍板）

1. 在 `apps/web/lib/theme-config.ts` 的 `parseSiteContent` 新增 `companion` 配置项，格式与既有 `hero.mascot` 一致：
   ```json
   "companion": {
   	"typing": "https://img.sin6626.me/.../typing.<hash8>.webp",
   	"idle": "https://img.sin6626.me/.../idle.<hash8>.webp",
   	"thinking": "https://img.sin6626.me/.../thinking.<hash8>.webp",
   	"sleep": "https://img.sin6626.me/.../sleep.<hash8>.webp"
   }
   ```
2. 默认值为 `null`。片段未配置 `companion`、写成 `null`、或 4 个地址任一缺失或非 `http(s)` 时，返回 `null`，全站不挂载伴侣组件，也不请求任何伴侣资产。
3. 4 张归一化 WebP 精灵图与清单由离线脚本输出至本机 `.local/companion-assets/`（已列入 `.gitignore`），通过 R2 图床分发，绝不放进 `apps/web/public/` 或任何被 Git 跟踪的路径。
4. `/debug` 交互模拟面板优先使用 `theme/yozora.companion` 配置的图床地址；当本机尚未写入片段时，页面展示清晰的配置指引，并在仅开发环境有效的预览路由（生产返回 `404`）支持一键读取 `.local/companion-assets/` 本地真图预览，确保本地调试与 E2E 无需把私有图放入 Git。

### 2.2 挂载位置、纯视图与宿主边界（D8 / D9 / D11）

1. **严格拆分层级**：
   - `apps/web/components/companion.tsx` 为纯展示与播放组件：不设 `position: fixed`，不读 `localStorage`，不监听 `document` 或 `window`，不量 DOM，不写 `<html>` 属性。
   - `apps/web/components/companion-host.tsx` 为全局宿主：负责 `usePathname` 路由判断、订阅共享 Presence 状态、测量页面几何并调用纯函数计算摆放、`localStorage` 与 `matchMedia` 订阅（均走 `useSyncExternalStore` 且服务端快照为常量，杜绝水合报错）。
2. **根布局挂载点**：挂载在 `apps/web/app/[locale]/layout.tsx` 中 `.site-shell` 的**兄弟节点**位置（`<div className="site-shell">...</div>` 之后、`</Notifications>` 之前），外层包 `<Suspense fallback={null}>`（防止 `usePathname` 阻塞预渲染）。
3. **路由排除**：开发期调试路由 (`/debug`、`/debug/suzuri`、`/debug/crash`) 不挂载全局伴侣宿主。路径判断必须先调用 `splitLocale(pathname, locales).path`，兼容多语言前缀。
4. **蜂群开场、星井与换页连续性**：
   - 宿主根节点必须带 `data-swarm-ignore` 与 `data-no-well`（避免点击角色在身后挖出星井），且在 `html:is([data-swarm-intro="pending"], [data-swarm-intro="playing"])` 时隐藏。
   - 路由切换途中截帧时，伴侣区域亮度不得低于换页结束后的 `85%`（仿 `scripts/e2e/header-during-transition.mjs`）；若受 `.site-page` 视图过渡遮盖不达标，为宿主配置独立 `view-transition-name`（在蜂群开场规则中继续被 `view-transition-name: none !important` 压制）。

### 2.3 选定视觉与交互方向（方向 C 小夜灯）

经 Ryugi 画板实测并由 Sin 拍板，采用 **方向 C 小夜灯**（`.workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html`），冻结规格如下。

1. **无外框画幅**：桌面宽屏 (`>= 90rem`) 角色画幅 `--s: 112px`，窄桌面 (`< 90rem`) `--s: 104px`，手机 (`< 40rem`) `--s: 88px`；外层宽 `calc(var(--s) + var(--lamp) + 8px)`，默认右距与底距叠加安全区：`right: calc(16px + env(safe-area-inset-right, 0px))`、`bottom: env(safe-area-inset-bottom, 0px)` 配合 `--lift`（默认 `16px`）。
2. **场景隔离与三层状态光影（D6 / D10）**：
   - 角色场景容器 `.c-scene` 必须设置 `isolation: isolate`，把 `mix-blend-mode: screen` 圈定在组件自身合成层内，既避免每帧回读 WebGL 夜空，又保证交叉淡入途中与静态态观感一致。
   - 伴侣专用光色令牌定义在 `apps/web/app/globals.css`（覆盖 `:root`、`:root[data-palette="galaxy"]`、`:root[data-palette="ink"]` 的明暗组合），防止墨黑浅色下 `--star-glow` 变脏影或 `--primary` 墨黑导致 `screen` 混合失效：
     - `--companion-desk-pool`：桌面漫反射光斑色（`.c-pool`，`listening` 态 `4.2s` 慢呼吸）；
     - `--companion-screen-glow`：屏幕照射光色（`.c-light`，以当前帧精灵图作 CSS `mask`、`mix-blend-mode: screen`，`typing` 每推进一帧交替触发 `170ms` 轻微敲键闪光）；
     - `--companion-moon-rim`：睡着窗外月光描边色（`.c-moon`，`sleep` 态 `600ms` 淡入）；
     - 浅色主题统一乘以 `--glow-k: 0.55` 降柔。
   - 亮度变量 `--lit` 目标值：`typing` 为 `0.4 + 0.45 * min(smoothedCps / 12, 1)`，`idle` 与 `listening` 为 `0.3`，`thinking` 为 `0.22`，`sleep` 为 `0`。
3. **小夜灯收起与展开按钮**：右下角圆形半透明玻璃按钮 (`--lamp: 32px`，`data-dock` 细带态缩至 `20px` 且灯珠 `scale: 0.75`)。内部 `8px` 灯珠颜色随状态切换：`typing` 用 `--primary`，`thinking` 与 `listening` 用 `--moonlight`，`idle` 用 `--success`，`sleep` 用空心 `--muted-foreground` 描边。打字时灯珠随帧节拍微闪 (`scale: 1.35 -> 1`)。收起即关灯：角色场景淡出微沉，只留一颗随打字节奏明灭的小夜灯。
4. **听歌氛围（仅 `idle` 叠加，B7 拍板）**：仅在 `state === "idle" && listening === true` 时显示左上角克制双音符（使用站内已安装的 `lucide-react` 图标，不引入 `<ryugi-icon>`）、桌面光斑呼吸与文案末尾四根音频条 (`.presence-bars`)。`typing` 与 `thinking` 保持专注工作态，不叠加听歌动效。
5. **克制文案条与播报限流（B6 / B8 / D10）**：
   - 使用站内已有 `"LXGW WenKai", "PingFang SC", var(--font-cjk-sans), sans-serif` 字体栈（加载本地 `lxgw-wenkai-webfont`，不走外链 CDN），字号 `13px`，平时隐藏，仅在满足限流条件的状态播报（`4s` 淡出）、鼠标悬停或键盘聚焦时显现于角色上方（`sleep` 态落低至 `calc(var(--s) * 0.81 + 2px)`，收起态落于小灯上方 `calc(var(--lamp) + 6px)`）。
   - 5 条文案叠在同一网格槽（Stable Control Anchoring），末尾保留 `21px` 固定宽指示槽（`typing` 三点、`listening` 音频条），不导致按钮位移。
   - **播报限流**：首次出现不播报；`typing` 与 `thinking` 互切不播报；其余状态切换播报最短间隔 `30_000ms`。
   - **禁用 `aria-live`**：文案条不设 `aria-live`，当前状态统一写在区域根 `aria-label`。外文路由缺失译文而回退中文时，文案元素必须标 `lang="zh-CN"`。
6. **双层交叉淡入换态**：前后两层 `.sprite-layer` 以 `200ms` 交叉淡入切态，柔和衔接 4 态与当前较窄的 `thinking.png`。

### 2.4 全站统一纯函数避让与 4 项实测修正（D1 至 D5）

摆放决策抽离为纯函数 `computeCompanionPlacement(input)`（放进 `apps/web/lib/companion-layout.ts`，纳入 `scripts/verify-companion.mjs` 单测），输入为视口宽高、当前页可见内容最右沿、阅读工具条矩形与收起态、小本子索引贴矩形与定位模式、是否受限手机路由 (`/notebook` 或 `/says`)、持久折叠偏好与当前探头态，输出摆放结果 `{ mode, dock, peek, nest, collapsed, lift, dx }`。

1. **统一贴边细带判据（D1，取代窄条件「仅宽屏右侧栏」）**：
   - 适用于全站所有页面（首页、文章、列表、桌面 `/notebook`、`/says`、平板半屏 `640px` 至 `1231px` 及 `1440px` 至 `1820px` 侧栏页）。
   - 只要当前页可见主内容区（含宽屏侧栏、首页内容带、桌面小本子书页或全宽星图）右侧剩余净空 `gutter < footprint + 8`（桌面展开占地 `168px`，窄桌面 `160px`），伴侣自动收进底部 `32px` 细带 (`data-dock`，`--lamp: 20px`、`bottom: 4px`，**不改写 `localStorage` 偏好**）。
   - 细带态点击小夜灯进入临时探头 (`data-peek`)；鼠标移开 `450ms`、点击组件外部区域或按 `Esc`（仅探头开启时响应，不调用 `stopPropagation()`）自动缩回细带。
2. **阅读工具条动态上沿对齐（修正 2 / D2 / D5）**：
   - 必须以 `html[data-reading-tools]` 结合 `el.checkVisibility()` 锁定当前活跃页面的 `.article-actions`，排除 Next.js `<Activity>` 隐藏的上一页旧副本。
   - 在 `< 90rem` 且工具条可见且未收起 (`:not([data-tucked])`) 时，按工具条真实上沿动态计算 `lift = viewportHeight - barTop + 12`（并在 `resize` 与 `ResizeObserver` 时重算），精准保持 `12 ± 1px` 净空；工具条随下滚收起 (`data-tucked`) 时平滑回落至底部 `16px` + 安全区。
3. **手机 `/notebook` 索引贴空档实测与兜底（修正 3 / D3 / D4）**：
   - 手机端 `/notebook` 与 `/says` 一律视为「展开即临时探头、不写偏好」，防止在其他页面展开后进入小本子压住书页页码或压住一言底部卡片；探头支持点击外部收回。
   - 手机 `/notebook` 收起态不再写死 `--dx: 10px` 偏移：实测可见 `.notebook-phone-tabs` 及其最右可见按钮的 `getBoundingClientRect()`；仅当索引贴 `position === "fixed"` 且右侧真实空档 `>= lampWidth + 12` 时滑入该空档 (`data-nest`) 并与「下一篇」保持 `>= 6px` 净空；当窄屏 (`360px`)、英文长标签、翻到头隐藏一侧或横屏（索引贴非 `fixed`）导致空档不足时，自动退回「索引贴上沿 `+12px` 的小夜灯」。
4. **层级与全局防冲突**：
   - 伴侣统一使用 `z-index: var(--z-header)` (`2`)，低于全部模态框/弹层 (`--z-popup: 3`) 与 Toast (`--z-toast: 4`)。
   - 手机端首次访问（无 `localStorage` 偏好）默认收起为小夜灯，且**收起态下不请求任何精灵图集**（C5）。
   - 遵守 `scripts/verify-viewport-units.mjs`，不在尺寸或定位属性中使用 `dvh`。
   - 绝不拦截主页面滚轮与触控滚动（容器 `pointer-events: none`，仅交互按钮/探头场景 `pointer-events: auto`），不自动抢焦。

## 3. 4 态状态机、非常驻 rAF 变速与隐私规则

### 3.1 可插拔状态注册表与纯数据分离（C1 / B7）

在 `apps/web/lib/companion-states.ts` 定义纯元数据状态表 `COMPANION_STATES`（不 `import` 任何图片，便于 `scripts/verify-companion.mjs` 在 `vm` 中加载）。渲染层将 `theme/yozora.companion` 提供的 4 个图床 URL（或开发态本地预览地址）与状态表按 `id` 绑定。

```ts
export type CompanionStateId = "typing" | "thinking" | "idle" | "sleep";
export type CompanionDisplayKey = CompanionStateId | "listening";

export type CompanionStateSpec = {
	id: CompanionStateId;
	frameSize: 384;
	columns: number;
	rows: number;
	frames: number;
	durationsMs: readonly number[];
	staticFrame: number;
	speedDriver: "cps" | "fixed";
};
```

4 个内置状态参数如下：

| 状态 `id` | 网格 (`columns x rows`) | 帧数 | 调度方式（D7） | `reduced-motion` 静帧 | 触发语义 |
| --- | --- | --- | --- | --- | --- |
| `typing` | `3 x 2` | 6 | 仅此态可见未收起时运行 `rAF` (`65ms` 至 `220ms`) | 第 `0` 帧 | 站长正在敲键盘 |
| `thinking` | `1 x 1` | 1 | 静止单帧（零 `rAF`，`200ms` 交叉淡入） | 第 `0` 帧 | 站长在线使用专注类应用，或停手缓冲期内 |
| `idle` | `2 x 1` | 2 | 精确 `setTimeout` 切换 `[2800, 150]` ms（零 `rAF`） | 第 `0` 帧（睁眼） | 站长在线常规活动，或仅在听歌（此时 `listening: true`） |
| `sleep` | `3 x 2` | 6 | 精确 `setTimeout` 每 `500ms` 步进（零 `rAF`） | 第 `0` 帧 | 站长离线、Presence 过期或网络降级 |

### 3.2 状态机、时钟与首显防闪烁（A2 / B3 / B4 / B5 / B7）

1. **纯函数签名**：`resolveCompanionState(input)` 返回 `{ state: CompanionStateId; listening: boolean; displayKey: CompanionDisplayKey; nextExpiryAt: number | null }`。
2. **本机时钟与防旧缓存覆盖（A2）**：
   - 前端绝不拿访客 `Date.now()` 去减服务器 `typing.at`；所有寿命均按**本机收到该信号的时刻 `receivedAt`** 计算：
     - 来自 WebSocket `fn#typing-update` 的活跃信号：本机有效寿命 `WS_TYPING_TTL_MS = 12_000`；
     - 来自 HTTP `GET /fn/ps/update` 快照的活跃信号：本机有效寿命 `SNAPSHOT_TYPING_TTL_MS = 5_000`（持续打字时 `4` 秒内会有 WebSocket 续播接上）；
     - 若当前持有尚未过期的 WebSocket 活跃 `typing` 状态，后续 `GET` 快照返回的 `typingInfo: null`（可能命中生产 15 秒接口缓存）**不得覆盖**现有活跃状态。
   - 严禁给 `GET /fn/ps/update` 追加 `?t=` 绕过缓存。
3. **优先级判定**：
   - **`typing`**：存在活跃 `typing` 且 `now < typingExpiresAt`。`listening` 恒为 `false`。
   - **`thinking`**：非 `typing`，且满足以下任一条件（`listening` 恒为 `false`）：
     - 条件 A：站长在线 (`Boolean(app || media)`) 且 `app.name`（去空白小写）命中专注活动分类表；
     - 条件 B：`lastTypingEndedAt !== null && now - lastTypingEndedAt < THINKING_HOLD_MS` (`30_000` ms)。
   - **`idle`**：非 `typing`、非 `thinking`，但站长在线 (`Boolean(app || media)`)。此时 `listening = Boolean(media)`，`displayKey = listening ? "listening" : "idle"`。
   - **`sleep`**：其余情况（离线、超时或接口失败）。`listening = false`。伴侣常驻不消失，无异常报错。
4. **`lastTypingEndedAt` 严格记录条件（B5）**：仅在本页面亲眼观测到活跃 `typing` 变为非 `typing`（收到 `null` 或 `typingExpiresAt` 自然到期）时写入 `lastTypingEndedAt = now`；首次快照落地或后台标签页切回前台时发现已经没在打字，绝不写入 `lastTypingEndedAt`。
5. **精确单定时器时钟（B3）**：共享 store 根据 `nextExpiryAt`（`typingExpiresAt` 或 `lastTypingEndedAt + 30_000`）仅设置一个单次 `setTimeout` 在到点时触发重算，不靠 `rAF`，不每秒轮询。
6. **首显防闪 `sleep`（B4）**：共享 store 维护 `ready: boolean`，首次 `GET` 落定、收到首条 `fn#` 广播或 `1500ms` 兜底超时后置为 `true`。`ready === false` 期间不渲染角色本体，就绪后直接以真实状态淡入。

### 3.3 内部专注活动分类表（仅映射到 `thinking`，永不外显）

独立维护在 `apps/web/lib/companion-activity.ts`，统一小写匹配：

- **编辑器与 IDE**：`code`、`visual studio code`、`code - insiders`、`cursor`、`webstorm`、`intellij idea`、`xcode`、`zed`、`windsurf`、`trae`、`antigravity`、`android studio`、`pycharm`、`goland`、`clion`、`fleet`、`neovim`、`vim`
- **终端与工程工具**：`terminal`、`终端`、`iterm2`、`iterm`、`ghostty`、`warp`、`alacritty`、`kitty`、`wezterm`、`orca`、`github desktop`、`docker`、`docker desktop`、`postman`、`figma`、`linear`
- **写作、笔记与研究**：`obsidian`、`notion`、`typora`、`ulysses`、`bear`、`logseq`、`craft`、`pages`、`notes`、`备忘录`、`claude`、`chatgpt`、`codex`

### 3.4 变速曲线与按需 rAF 调度（D7）

1. **输入限幅**：`cps` 截断到 `[0, 20]`。
2. **分段线性映射 `cpsToFrameMs(cps)`**：硬上限 `220ms/帧`，硬下限 `65ms/帧`。

| `smoothedCps` 区间 (键/秒) | 目标帧间隔 `frameDurationMs` | 说明 |
| --- | --- | --- |
| `0 < cps <= 1.0` | `220ms` | 慢速思索敲击（约 `4.5 fps`） |
| `1.0` 到 `4.0` | 线性插值 `220ms` 到 `150ms` | `4.0 cps` 对齐原始画稿 `150ms/帧` 基准 |
| `4.0` 到 `8.0` | 线性插值 `150ms` 到 `90ms` | 常规编码流畅节奏 |
| `8.0` 到 `12.0` | 线性插值 `90ms` 到 `65ms` | 高速连续输入 |
| `cps >= 12.0` | 固定 `65ms` | 封顶限速，防止鬼畜闪屏 |

3. **按需调度与零空转（D7）**：
   - 仅当组件可见、未收起且（处于 `typing` 或处于停手 `400ms` 收尾或 `--lit` 尚未收敛到目标阈值 `0.002` 内）时运行 `requestAnimationFrame`。
   - `rAF` 期间按时间常数 `tau = 350ms` 对 `smoothedCps` 做指数逼近，按 `tau = 300ms` 对 `--lit` 做指数逼近；一旦切出 `typing` 且 `--lit` 收敛完毕，立即停止 `rAF`，绝不在静止态空写 `--lit`。
   - `idle`（`2800ms / 150ms`）与 `sleep`（`500ms`）完全使用精确 `setTimeout` 推进下一帧；帧索引偏移直接写 DOM `style` 属性，不走 React `setState`。
   - 标签页隐藏 (`document.hidden`)、折叠收起或开启 `prefers-reduced-motion: reduce` 时，停止一切 `rAF` 与帧定时器。
   - **硬指标**：`idle` 态下持续观测 5 秒，`requestAnimationFrame` 回调次数必须为 `0`。

### 3.5 隐私铁律与多语言泛化文案（B8）

1. 协议层只收存播纯数字 `cps`（服务端取整到 `0.5` 一档）、`active: true` 与 `at`，剥离一切按键字符、窗口标题、包名。
2. 伴侣 DOM 文本、属性与 `aria-label` 只展示泛化状态，禁止出现 `app.name`、`media.title`、`media.artist`、`media.player` 或 `cps` 数值。
3. 中文原文写入 `apps/web/lib/i18n/messages/zh.ts` 的 `companion` 命名空间，上线时需执行 `push-i18n-source --prod` 并人工核对外文译文；无译文时在文案节点标 `lang="zh-CN"`。

| 文案键 (`zh.ts`) | 中文原文（唯一代码源） | 英文参考（人工核对用） | 日文参考（人工核对用） |
| --- | --- | --- | --- |
| `companion.regionLabel` | 站长状态伴侣 | Owner status companion | 管理人のステータス相棒 |
| `companion.collapse` | 收起状态伴侣 | Collapse companion | 相棒をたたむ |
| `companion.expand` | 展开状态伴侣 | Expand companion | 相棒を開く |
| `companion.status.typing` | 敲键盘中 | Typing | タイピング中 |
| `companion.status.thinking` | 思索中 | Thinking | 考え中 |
| `companion.status.idle` | 在电脑前 | At the desk | パソコンの前 |
| `companion.status.listening` | 耳机里放着歌 | Listening to music | 音楽を聴いている |
| `companion.status.sleep` | 休息中 | Resting | お休み中 |

## 4. 后端 Presence 扩展协议契约（A1 至 A5 向后兼容）

仅扩展现有云函数 `scripts/functions/ps-update.ts`（不改动 `apps/core` NestJS 业务源码）。

### 4.1 独立 Redis 键与 TTL

| Redis 键 | 数据结构 | TTL | 归属通道 |
| --- | --- | --- | --- |
| `ps` | `{ name: string; iconUrl?: string }` | `120` 秒（不变） | App/Media 通道 |
| `media` | `{ title: string; artist?: string; player?: string; duration?: number; elapsed?: number; at?: number }` | `120` 秒（不变） | App/Media 通道 |
| `typing` | `{ active: true; cps: number; at: number }`（存的就是最近一次广播的基准值） | `10` 秒（独立短 TTL） | Typing 通道 |

### 4.2 分通道局部更新与非法形状保护（A3 / A5）

进入 `update()` 后按自有属性区分通道：
- `hasPresence = Object.prototype.hasOwnProperty.call(body, "process") || Object.prototype.hasOwnProperty.call(body, "media")`
- `hasTyping = Object.prototype.hasOwnProperty.call(body, "typing")`

| 请求类型 | `ps` 与 `media` 通道 | `typing` 通道 |
| --- | --- | --- |
| `POST` 仅含 `process` 或 `media` | 沿用既有逻辑读写 `ps`、`media`（TTL `120s`） | **零 `set`、零 `del`、不续期**，返回既有 `typingInfo` |
| `POST` 仅含 `typing` | **零 `set`、零 `del`、不续期**，返回既有 `processInfo` / `mediaInfo` | 解析 `body.typing`：合法活跃值走节流与 TTL `10s`；显式清除（`typing: null`、`active: false` 或有效数字 `cps <= 0`）则 `del("typing")` 并在原非空时广播 `null`；**非法形状（A5）不做任何读写与删除** |
| `POST` 同时含两通道 | 各自独立执行 | 各自独立执行 |
| `POST` 三字段全缺 (`{ key }`) | 沿用旧行为清空 `ps` 与 `media` | 零读写、不动 `typing` |
| `DELETE` | 清空 `ps`、`media` 并按需广播 `null` | 清空 `typing` 并在原非空时广播 `null` |

### 4.3 `typing` 清洗、0.5 档位与匀速节流修复（A1 / A4 / A5）

```ts
type Typing = { active: true; cps: number; at: number };
type TypingAction = { kind: "set"; value: Typing } | { kind: "clear" } | { kind: "ignore" };

const typingTtl = 10;
const maxCps = 20;
const cpsBroadcastDelta = 0.5;
const typingRebroadcastMs = 4000;

function parseTyping(value: unknown, now: number): TypingAction {
	if (value === null) return { kind: "clear" };
	if (!value || typeof value !== "object" || Array.isArray(value)) return { kind: "ignore" };
	const raw = value as Record<string, unknown>;
	if (raw.active === false) return { kind: "clear" };
	if (typeof raw.cps === "number" && Number.isFinite(raw.cps) && raw.cps <= 0) return { kind: "clear" };
	if (raw.active !== true) return { kind: "ignore" };
	if (typeof raw.cps !== "number" || !Number.isFinite(raw.cps)) return { kind: "ignore" };
	// A4：取整到 0.5 一档，避免 0.1 精度暴露 2 秒窗口精确键数
	const cps = Math.round(Math.min(raw.cps, maxCps) * 2) / 2;
	return cps > 0 ? { kind: "set", value: { active: true, cps, at: now } } : { kind: "clear" };
}
```

**匀速节流基准修复（A1）**：
- Redis 键 `typing` 保存的值定义为**上一次广播出去的值** `before`。
- 收到合法活跃值 `next` 时判定 `broadcast = !before || Math.abs(next.cps - before.cps) >= cpsBroadcastDelta || now - before.at >= typingRebroadcastMs`。
- 当 `broadcast === true`：广播 `fn#typing-update` (`next`)，并将 `next`（含新 `cps` 与新 `at`）以 `TTL = 10` 写入 Redis。
- 当 `broadcast === false`（匀速或缓慢爬升尚未满 `0.5` 的心跳）：**不广播，且将原 `before` 原封不动续期 `TTL = 10` 写回 Redis**（不覆盖 `before.cps` 与 `before.at`）。这样 2 秒一报匀速打字满 4 秒必触发一次续播，每次 `+0.4` 的爬升在累计超过 `0.5` 时必触发广播。

### 4.4 前端单源共享与 `owner-presence.mjs` 契约（B1 / B2 / E5）

1. `apps/web/lib/presence.ts` 扩展 `PresenceTyping` 与 `typing` 字段；响应无 `typingInfo` 时按 `null` 处理，保障前端可先于线上云函数发布（E5）。
2. `OwnerPresence` 组件的 `preview` prop 类型收窄为 `{ app: PresenceApp | null; media: PresenceMedia | null }`，保证 `apps/web/app/[locale]/debug/brand-ticker.tsx` 零改动（B1）。
3. `apps/web/lib/presence-store.ts`（Zustand）在 `<Notifications>` 的 `Connection` 下统一驱动，严格满足 `scripts/e2e/owner-presence.mjs` 的 6 条契约（B2）：
   - 轮询不依赖 WebSocket 已连接；
   - 保留 `document` `visibilitychange` 立即重读；
   - `document.hidden` 时不发请求；
   - 响应缺 `typingInfo` 视为 `null`；
   - 浏览器直发 `${apiUrl}/fn/ps/update`、`credentials: "omit"`；
   - `useSyncExternalStore` 服务端快照恒为 `emptyPresence`。

## 5. 离线素材规范化流水线（C1 至 C5）

### 5.1 归一化画布与像素换算（C2）

最大屏幕显示宽度为 `112px`，在 3 倍屏下仅需 `336px`。为保证清晰度并严格控制体积预算（`1 KB = 1000 字节`），全部 15 帧统一归一化至 **`384x384`** 正方形透明画布（原始 `512px` 的 `0.75x`），基准桌底线按比例精确换算为 **`BASELINE_Y = 380`**（`Math.round(506 * 384 / 512) = 380`，逐帧实测 `maxY` 误差 `<= 1px`）。

| 素材 | 原始尺寸与桌底 `maxY` | 归一化到 `384x384` 步骤 | 精灵图网格与规格 |
| --- | --- | --- | --- |
| `idle/01..02.png` | `512x512`，`maxY = 506` | 等比缩放到 `384x384`（按需要微调垂直像素对齐 `y = 380`） | `768x384` (`2x1`) |
| `typing/01..06.png` | `512x512`，`maxY = 506` | 同上，逐帧对齐 `y = 380` | `1152x768` (`3x2`) |
| `sleep.gif` (6 帧 `500ms`) | `512x512`，`maxY = 449`（偏高 `57px`） | 先按 `512x512` 画布下移 `dy = +57px` 对齐 `506`，再等比缩放到 `384x384` 并校验 `maxY = 380` | `1152x768` (`3x2`) |
| `thinking.png` | `418x627`，可见区 `415x498` (`y = 78..575`) | 裁切可见区按 `1:1` 贴入 `512x512`（`top = 9`、`left = 49`，底缘落 `506`），再等比缩放到 `384x384` 并校验 `maxY = 380`（后续补画全宽图后重跑即可替换） | `384x384` (`1x1`) |

### 5.2 确定性脚本、体积硬断言与 6 张高清晰目检图（C1 / C2 / C3 / C5）

新增 `scripts/prepare-companion-assets.mjs`（复用工作区已安装的 `sharp`，默认源目录相对路径 `../KuonShin/art/companion/raw-assets`，支持 `--src` / `COMPANION_ASSETS_SRC`、`--out`、以及留待发布阶段的 `--upload` 与 `--dry-run`，无 `/Users/sin/...` 硬编码）。

1. **输出资产（不入公开 Git）**：输出至 `.local/companion-assets/`：
   - 4 张带 8 位内容哈希的 WebP：`typing.<hash8>.webp`、`idle.<hash8>.webp`、`thinking.<hash8>.webp`、`sleep.<hash8>.webp`（天然适配 R2 图床长期 immutable 缓存与换图即失效，无需修改 `apps/web/next.config.ts`）；
   - 无时间戳的幂等 `manifest.json`（含 `frameSize: 384`、`baselineY: 380`、每状态文件名、网格、帧数、帧时长、每帧实测 `maxY`、SHA-256、字节数与总字节数）。
   - 每次重跑清理 `.local/companion-assets/` 中旧哈希产物，确保连续运行两遍所有文件字节与 `manifest.json` 100% 幂等一致。
2. **体积硬断言（1 KB = 1000 字节）**：脚本内置断言单张 `<= 250_000` 字节（`idle <= 120_000`、`thinking <= 80_000`），4 张总计 `<= 600_000` 字节；若初始质量档超限按确定性质量阶梯下调并再次断言，仍超限则非零退出。
3. **6 张高清晰视觉目检图（输出至 `.workflow/companion-contact-sheets/`，已列入 `.gitignore`）**：
   - `sheet-typing.png`：6 帧独立大格子，夜紫深底 (`#110e1b`) 与黄昏浅底 (`#fbf8fd`) 双行对照，叠加 `y = 380` 基线；
   - `sheet-idle.png`：2 帧独立大格子，深底与浅底双行对照；
   - `sheet-thinking.png`：单帧大格子，深底与浅底对照；
   - `sheet-sleep.png`：6 帧独立大格子，深底与浅底双行对照；
   - `sheet-display-sizes.png`：实际显示尺寸条（`88px`、`104px`、`112px`，`1x` 与 `2x`，深底与浅底），专检缩小后二值透明硬边毛刺；
   - `sheet-overlay-alignment.png`：`idle` 与 `thinking`、`idle` 与 `sleep` 半透明叠影，叠加 `y = 380` 桌底红线并直接标注三态桌沿左右 `x` 像素范围与人物头顶 `y` 坐标，供 Reviewer 肉眼验人物比例与切换位移。
4. **前端加载策略（C5）**：收起态（含手机默认）不发任何精灵图请求；展开后优先加载当前激活状态图集，其余图集在 `requestIdleCallback` 中静默预热（不支持的环境使用 `setTimeout` 兜底）。

## 6. `/debug` 交互模拟调试面板

在 `apps/web/app/[locale]/debug/page.tsx` 的 `.debug-sections` 中新增 `<li id="debug-companion">`，挂载 `apps/web/app/[locale]/debug/companion-preview.tsx`（直接渲染纯视图 `Companion`，不请求 Core、不连 WebSocket、不读写全局 `localStorage`）。

1. **图集来源**：读取 `theme/yozora.companion` 配置 URL；未配置时展示清晰的后台片段配置提示，并在开发态提供「使用本机 `.local/companion-assets/` 预览」开关（通过仅开发态响应的 API 路由提供本地 WebP，生产返回 `404`）。
2. **交互控件**：
   - 4 态一键切换（`typing`、`thinking`、`idle`、`sleep`，切 `typing` 且 `cps = 0` 自动置 `4.0`）；
   - 打字速度滑块（`0` 至 `15` cps，步长 `0.5`，旁显当前 `cps` 与 `ms/帧`，拖至 `0` 自动转 `thinking`）；
   - 「爆发打字到停手回落」一键模拟按钮；
   - 「正在听歌」开关（验证仅在 `idle` 态叠加双音符、光斑呼吸、音频条与「耳机里放着歌」，在 `thinking` 与 `typing` 态不叠加）；
   - 独立展开与小夜灯收起切换，以及底衬配色快速切换提示（便于验墨黑浅色与银河浅色）和 `aria-label` / 泛化文案实时回显。

## 7. 明确不做项（Out of Scope）

1. 不开发 macOS 本机键盘敲击采集器（下一阶段独立立项；本轮上线后真实页面不会自然出现 `typing` 态，可在 `/debug` 完整验收）。
2. 不重绘或增画新的角色动作帧图。
3. 不改动页头 `OwnerPresence` 的视觉、滚动节奏、悬停卡片、矢量图标与阅读胶囊呼吸光圈。
4. 不修改 `apps/core` NestJS 业务代码、数据库表结构或新增后端业务路由。
5. 不为伴侣增加拖拽改位、换装系统、对话交互或音效播放。

## 8. 可验证验收标准与上线规程（E1 至 E5）

### 8.1 静态检查、资产与纯函数单测

- `scripts/prepare-companion-assets.mjs` 连续执行两遍字节与 `manifest.json` 100% 幂等；单张 `<= 250_000` 字节且 4 张总计 `<= 600_000` 字节；全 15 帧 `maxY` 满足 `380 ± 1px`；6 张目检图经 Reviewer 逐张肉眼审查通过；`git status` 零久遠真私有图片。
- `scripts/verify-presence.mjs`：覆盖 A1（2 秒匀速 60 秒广播间隔 `<= 4s`、`+0.4` 爬升累计 `>= 0.5` 必播）、A3（假 store 计数断言跨通道 `set`/`del` 次数为 `0`）、A4（`cps` 归整 `0.5` 档）、A5（非法 `typing` 形状不动），并在本地安装云函数后手工核对真实 Redis `typing` 键 TTL 为 `10`。
- `scripts/verify-companion.mjs` 并入 `pnpm verify`：覆盖 A2 假时钟（WS 12s、快照 5s、未过期 WS 不被旧快照 `null` 覆盖、无跨时钟减法）、B3 到期时刻计算、B5 `lastTypingEndedAt` 仅亲见停打记录、B6 播报限流、B7 听歌仅叠 `idle`、D1 纯函数 `computeCompanionPlacement` 全路由×视口矩阵、`cpsToFrameMs` 锚点校验。
- `pnpm verify`、`pnpm lint`、`pnpm typecheck` 全绿。

### 8.2 全量 E2E 基线对比与防假绿断言（E2 / E3）

- **基线规程**：T04 开工前先运行一次全量 `pnpm e2e` 记录基线（列出任何已知红项）；T06 运行全量 `pnpm e2e`，要求相对基线零新增失败。
- **新增 `scripts/e2e/companion.mjs`（并入 `pnpm e2e`）必须全部具备可证伪硬断言**：
  1. 真实页面全部拦截 `GET /fn/ps/update` 并使用 `helpers.mjs` 的 `fakeSocket`，消除站长真实电脑干扰；
  2. 每条否定断言前先有肯定断言：伴侣根存在、`checkVisibility()` 为真、状态已是预期值、展开态图集请求 `200` 且画布区域非空；
  3. 隐私 DOM 扫描限定在伴侣子树，扫全部文本节点、全部属性（含 `aria-label`）和行内 `style`，不得含注入的 App 名、歌名或 `cps` 数字；
  4. 变速数值断言：`/debug` 下 `12 cps` 与 `1 cps` 在 2 秒内的帧步进次数之比 `>= 2`；
  5. 性能零空转断言：`idle` 态下 5 秒内 `requestAnimationFrame` 回调次数为 `0`；
  6. 精准几何断言：阅读工具条上方净空为 `12 ± 1px`；细带态 `bottom` 为 `4 ± 1px`、灯宽 `20px`；打开 `⌘K` 搜索时伴侣中心点 `document.elementFromPoint` 不是伴侣；
  7. 单源网络断言：页面加载对 `/fn/ps/update` 的 GET 恰好 `1` 次，70 秒内恰好 `2` 次；
  8. 降级断言：拦截接口返回 500 或断网时，无未捕获异常，伴侣在超时就绪后稳定呈现 `sleep`（`ready` 前不先闪 `sleep`）；
  9. 完整避让矩阵（路由 × 视口，断言零非法相交且不与页脚底字相交）：首页 (`1920x991`、`1440x900`、`1280x800`、`390x844`)、文章详情 (`1920x991`、`1440x900`、`1280x800`、`1024x768`、`768x1024`、`390x844`)、`/notebook` (`1920x991`、`1440x900`、`1280x800`、`390x844`、`360x780`、`/en/notebook` `390x844`)、`/says` (`1920x991`、`1440x900`、`390x844` 深浅双主题)；
  10. 换页视觉连续性断言：换页中途截帧，伴侣区域亮度不低于结束后的 `85%`；
  11. 兼容断言：`/debug` 不出现全局宿主；`/?swarm` 蜂群开场带 `data-swarm-ignore` 且不干扰开场；`prefers-reduced-motion: reduce` 停止动画；`/en` 缺译文时文案节点带 `lang="zh-CN"`。

### 8.3 生产构建与上线顺序规程（E4 / E5 / B8）

1. **构建规程**：dev 运行时不跑 `next build`；T06 按「停 dev -> `node scripts/dev.mjs --core-only` -> 设 `MIX_SPACE_API_URL` 执行 `pnpm build` -> 恢复 dev」流程验证生产构建。
2. **上线顺序（仅待 Sin 明确放行后执行，本轮禁止触碰生产）**：
   - 先部署前台代码（兼容线上云函数尚未返回 `typingInfo` 的阶段，且因 `theme/yozora.companion` 未配置默认关闭）；
   - 再用 `--prod` 更新线上云函数 `ps-update.ts` 并执行 `push-i18n-source --prod` 人工核对英日译文；
   - 最后上传 4 张带哈希精灵图至 R2 并在后台 `theme/yozora` 片段写入 `companion` 开启展示。
