# TASKS

> 串行执行：从上到下逐条推进，同一时刻仅一个写手（`[Main]` 或 `[UI]`）修改工作区。
> 状态标记：`[ ]` 待办 | `[x]` Reviewer 通过并已提交 | `[!]` Reviewer 5 轮未过，附未解问题记录。
> 依据需求单：`docs/companion-prd.md`（已冻结，已吸收 Advisor (a) 26 条修订及 Sin 的 C4 / B7 拍板；选定画板：方向 C 小夜灯 `.workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html`）。
> 重要门禁：T04 开工前先执行一次全量 `pnpm e2e` 记录基线，供 T06 回归比对；禁止把久遠真私有伴侣图片提交进公开 Git 仓库。

## 轨道 2 迭代：全站实时状态伴侣（方向 C 小夜灯）

- [x] **T01** `[Main]` 离线素材规范化流水线、体积硬断言与 6 张高清晰目检图
  - 前置：冻结的 `docs/companion-prd.md` 第 5 节，只读参考 `scripts/prepare-mascot.mjs` 与默认相对源目录 `../KuonShin/art/companion/raw-assets`（支持 `--src` / `COMPANION_ASSETS_SRC`、`--out`、`--upload`、`--dry-run`，无 `/Users/sin/...` 硬编码；本任务严禁实际上传 R2 或触碰生产配置）。
  - 范围：`scripts/prepare-companion-assets.mjs`、`scripts/verify-companion-assets.mjs`（校验纯换算逻辑与输出幂等性）；本机产物写入 `.local/companion-assets/`（已 gitignore），6 张目检图写入 `.workflow/companion-contact-sheets/`（已 gitignore）；不修改 `apps/web/next.config.ts`，不向 `apps/web/public/` 或 Git 写入任何私有图片。
  - 视觉审查产出：脚本生成 6 张高清晰目检图供 Reviewer 逐张肉眼审查：`sheet-typing.png`（6 帧大格，暗/亮底）、`sheet-idle.png`（2 帧大格，暗/亮底）、`sheet-thinking.png`（单帧大格，暗/亮底）、`sheet-sleep.png`（6 帧大格，暗/亮底）、`sheet-display-sizes.png`（`88px`/`104px`/`112px` 1x 与 2x 暗/亮底显示尺寸条）、`sheet-overlay-alignment.png`（`idle`↔`thinking`、`idle`↔`sleep` 半透明叠影 + `y = 380` 桌底基线 + 桌沿左右 `x` 坐标标注）。
  - 验收：全部 15 帧归一化至 `384x384` 透明画布并逐像素断言桌底 `maxY` 满足 `380 ± 1px`；输出 4 张带 8 位内容哈希的 WebP 与无时间戳 `manifest.json`；严格按 `1 KB = 1000 字节` 断言单张 `<= 250_000` 字节（`idle <= 120_000`、`thinking <= 80_000`）且 4 张总计 `<= 600_000` 字节；连跑两遍全部文件字节与 `manifest.json` 100% 幂等一致；`node scripts/verify-companion-assets.mjs` 与 `pnpm lint` 通过；`git status` 零久遠真私有图片；Reviewer 逐张肉眼审查 6 张目检图通过。

- [x] **T02** `[Main]` Presence 云函数 `typing` 通道向后兼容扩展与单元测试
  - 前置：T01 通过 Reviewer 审核并提交。
  - 范围：`scripts/functions/ps-update.ts`、`scripts/verify-presence.mjs`（不修改 `apps/core` NestJS 业务源码；本地测试仅允许 `node scripts/install-ps-function.mjs`，严禁 `--prod`）。
  - 验收：分通道局部更新（A3），假 store 记录每次 `set`/`del` 键名次数并断言单发 `process`/`media` 对 `typing` 操作次数为 `0`、单发 `typing` 对 `ps`/`media` 操作次数为 `0`；`typing` 独立 Redis TTL 为 `10` 秒，本地安装后手工核对真实 Redis 中 `typing` 键 TTL 确为 `10`；修复匀速节流基准（A1），不广播心跳仅按旧广播值续期 TTL，单测覆盖 2 秒一报匀速 60 秒广播间隔 `<= 4s` 及每次 `+0.4` 爬升累计 `>= 0.5` 必播；`cps` 服务端截断至 `[0, 20]` 并取整到 `0.5` 一档（A4）；非法 `typing` 形状不做任何读写或删除，仅显式 `null`/`active: false`/`cps <= 0` 删除并广播 `null`（A5）；剥离按键/窗口标题等多余字段；`DELETE` 同时清空三键；`GET` 聚合返回 `typingInfo`；`node scripts/verify-presence.mjs` 全绿。

- [x] **T03** `[Main]` `theme/yozora` 伴侣开关、共享 Presence 状态层、纯函数状态机/避让与多语言文案
  - 前置：T01（资产清单格式）、T02（`typingInfo` 与 `fn#typing-update` 契约）。
  - 范围：`apps/web/lib/theme-config.ts`（新增 `companion` 可选 URL 对象解析，默认 `null`）、`scripts/verify-site-content.mjs`、`apps/web/lib/presence.ts`、`apps/web/lib/presence-store.ts`（Zustand 共享状态 + 本机接收时刻寿命 + `ready` 标志 + 精确单次 `setTimeout` 时钟）、`apps/web/components/notifications.tsx`（挂单源 Presence 订阅）、`apps/web/components/owner-presence.tsx`（仅改为读取共享 store，并将 `preview` prop 类型收窄为仅含 `app`/`media` 使 `brand-ticker.tsx` 零改动，保持视觉、滚动、卡片、读屏和光圈零变化）、`apps/web/lib/companion-states.ts`（纯元数据注册表，不 import 图片）、`apps/web/lib/companion-activity.ts`、`apps/web/lib/companion-layout.ts`（统一纯函数 `computeCompanionPlacement`）、`apps/web/lib/i18n/messages/zh.ts`、`scripts/verify-presence.mjs`（同步更新前台快照 `deepEqual`）、`scripts/verify-companion.mjs`、`package.json`（将 `verify-companion.mjs` 接入 `pnpm verify`）。
  - 验收：满足 `scripts/e2e/owner-presence.mjs` 6 条契约（轮询不依赖 WS 连接、保留 `visibilitychange` 立即重读、`document.hidden` 不读、缺 `typingInfo` 当 `null`、浏览器直发 `credentials: "omit"`、服务端快照恒空）且 `owner-presence.mjs` 零回归；假时钟单测覆盖 WS 12s / 快照 5s 本机寿命、未过期 WS 不被旧快照 `null` 覆盖（A2）、`nextExpiryAt` 单定时器时钟（B3）、`ready` 首显防闪（B4）、`lastTypingEndedAt` 仅亲见 `typing -> 非 typing` 记录（B5）、播报限流规则（B6）、听歌仅叠 `idle`（B7）、`computeCompanionPlacement` 全路由×视口避让矩阵（D1/D3/D4）与 `cpsToFrameMs` 锚点；`pnpm verify`、`pnpm typecheck`、`pnpm lint` 全绿。

- [x] **T04** `[UI]` 方向 C 小夜灯纯视图、按需播放器、专用光色令牌与 `/debug` 模拟面板
  - 前置：T01、T03 通过并提交；**开工前先执行一次全量 `pnpm e2e` 记录基线并写入验收回报**（E2）。
  - 前置画板：方向 C 小夜灯（`.workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html`、`pages/shared/companion-core.js`、`pages/shared/stage.js`、`.workflow/companion-artboard/README.md`）。
  - 范围：`apps/web/app/globals.css`（新增伴侣专用光色令牌 `--companion-desk-pool`、`--companion-screen-glow`、`--companion-moon-rim`，覆盖夜紫/银河/墨黑明暗组合）、`apps/web/components/companion.tsx`（纯视图 + 按需播放器，不 fixed、不读 `localStorage`、不监听 `document`、不量 DOM）、`apps/web/components/companion.css`、`apps/web/app/api/debug/companion/[file]/route.ts`（仅开发环境读取 `.local/companion-assets/` 用于 `/debug` 本地预览，生产直接返回 `404`）、`apps/web/app/[locale]/debug/companion-preview.tsx`、`apps/web/app/[locale]/debug/companion-preview.css`（按需）、`apps/web/app/[locale]/debug/page.tsx`（在 `.debug-sections` 追加 `<li id="debug-companion">`）。
  - 禁碰：页头夜航岛与 `owner-presence` 既有滚动/悬浮卡片/读屏/胶囊光圈逻辑；首页 `HomeHero` 丛雨、`HeroShadow`、社交图标、点赞订阅与蜂群开场逻辑；博文/手记/关于页 Suzuri (Plate) 与 Markdown 正文、TOC 及 `.article-actions` 自身定位；小本子 `/notebook` 桌面双页与移动端翻页动画；后台 `mx-admin` 登录鉴权、Suzuri 编辑器与草稿自动保存；`/debug` 既有全部示例区。
  - 验收：像素级还原方向 C 无框画幅（`112px`/`104px`/`88px`）、`.c-scene` 加 `isolation: isolate` 圈住 `mix-blend-mode: screen`（D6）、三层光效在夜紫/银河/墨黑（必看墨黑浅色与银河浅色，D10）下均清晰自然无脏影、听歌双音符用 `lucide-react` 且仅在 `idle + listening` 出现、文案用站内 `"LXGW WenKai"` 字体栈与 Stable Control Anchoring 且禁用 `aria-live`（缺译文标 `lang="zh-CN"`）；仅 `typing` 可见未收起或 `--lit` 收敛期跑 `rAF`，`idle`/`sleep` 改用精确 `setTimeout`，帧偏移直写 DOM，`idle` 态 5 秒内 `rAF` 回调数为 `0`（D7）；支持 `400ms` 停手收尾与 `200ms` 双层交叉淡入；严守 `prefers-reduced-motion` 与 `verify-viewport-units.mjs`；`/debug` 面板支持 4 态切换、0 至 15 cps 滑块（拖 0 转 `thinking`）、爆发打字模拟、正在听歌开关、展开/小夜灯收起与 `theme/yozora` 配置缺失时的本地预览开关；`pnpm lint`、`pnpm typecheck`、`pnpm verify` 通过，完成宽窄屏与 6 种主题配色组合过程渲染核验。

- [ ] **T05** `[UI]` 全站右下角伴侣宿主、统一避让接入与根布局挂载
  - 前置：T04 通过 Reviewer 审核并提交。
  - 前置画板：方向 C 小夜灯（`.workflow/companion-artboard/ryugi-artboard/pages/directions/dir-c.html`、`pages/shared/stage.js` 避让实测行为）。
  - 范围：`apps/web/components/companion-host.tsx`、`apps/web/components/companion-host.css`（或并入 `companion.css`）、`apps/web/app/[locale]/layout.tsx`（将 `<Suspense fallback={null}><CompanionHost ... /></Suspense>` 挂载为 `.site-shell` 的兄弟节点，位于 `</div>` 之后、`</Notifications>` 之前）。
  - 禁碰：T04 全量 5 项受保护核心功能；禁止改动 `companion.tsx` 纯视图边界，禁止向公开页面暴露任何未配置 `theme/yozora.companion` 时的默认伴侣。
  - 验收：`theme/yozora.companion` 未配置时全站零渲染、零图集请求；接入 `computeCompanionPlacement`（D1）覆盖全站所有页面可见主内容右侧净空检测，用 `html[data-reading-tools]` + `checkVisibility()` 排除 `<Activity>` 隐藏副本（D2）；落地手机 `/notebook` 与 `/says` 展开即临时探头不写偏好且支持点外部/`Esc`（不 `stopPropagation`）收回（D3/D11）、索引贴右侧空档实时量矩形并在空档不足或非 `fixed` 时退回上沿 `+12px`（D4）、默认定位叠加 `env(safe-area-inset-*)` 且 `resize` 重算（D5）；`localStorage` 与 `matchMedia` 走 `useSyncExternalStore` 零水合报错（D8），手机默认收起且收起态不加载图集（C5），展开后 `requestIdleCallback` + `setTimeout` 兜底预热其余图集；落地 `ready` 防首闪 `sleep`（B4）与播报限流（B6）；根节点带 `data-swarm-ignore` 与 `data-no-well` 并在蜂群开场期间隐藏；验证换页中途伴侣区域亮度不低于结束后 `85%`（D9，不达标则配独立 `view-transition-name`）；`pnpm lint`、`pnpm typecheck`、`pnpm verify` 通过，完成多路由×多视口实测渲染核验。

- [ ] **T06** `[Main]` 防假绿 E2E 回归、全量基线比对、生产构建与文档同步
  - 前置：T01 至 T05 全部通过 Reviewer 审核并提交。
  - 范围：`scripts/e2e/companion.mjs`、`package.json`（接入 `pnpm e2e`）、`docs/owner-presence.md`（补充 `typing` 通道、伴侣同步链路与上线顺序）、`docs/README.md`、`AGENTS.md`（追加本轮变更记录，保留 Next 自动生成区块）。
  - 验收：`scripts/e2e/companion.mjs` 完整兑现 E3 全部可证伪硬断言（拦截 GET + `fakeSocket`、否定前先有肯定断言、伴侣子树全属性与行内样式隐私扫描、12 cps 与 1 cps 2 秒步进比 `>= 2`、`idle` 5 秒 rAF 次数为 `0`、工具条净空 `12 ± 1px`、细带 `bottom` `4 ± 1px` 与灯宽 `20px`、模态开启时 `elementFromPoint` 非伴侣、单次页面加载 `/fn/ps/update` GET 恰好 1 次且 70 秒内 2 次、接口失败无未捕获异常且就绪后呈 `sleep`、换页中途亮度 `>= 85%`、全量避让矩阵含首页 1440/1280、文章 768/1024、桌面 `/notebook` 1440/1280、手机 360 宽 `/notebook` 与 `/en/notebook`、`/says` 1920/1440/390 深浅、手机滚底不压页脚、`/en` 缺译文标 `lang="zh-CN"`、`/?swarm` 与 `prefers-reduced-motion`）；执行全量 `pnpm verify` 与全量 `pnpm e2e` 相对 T04 前基线零新增失败；严格按 E4 规程（停 dev -> `node scripts/dev.mjs --core-only` -> 设 `MIX_SPACE_API_URL` 跑 `pnpm build` -> 恢复 dev）通过生产构建并关闭所有自启测试进程与无头浏览器。
