# SinPersonalSpace 项目文档

更新日期：2026-10-23。当前阶段：首期公开页面（首页、文章、手记、作品、关于、搜索）均已接入；主题切换、Webhook 缓存失效、实时通知已完成；视觉沿用 Base UI 示例风格，色彩设计留到最后；Plate 富文本完成只读盘点，第一批范围待确认。

本项目是使用现有 Mix Space 后端的新前端，也是逐步学习 Next.js、组件和设计系统的实践项目。现有 Shiro 前端保留，不迁移此前的设计原型。

## 从哪里开始阅读

| 文档 | 回答的问题 |
| --- | --- |
| [技术决策](./technical-decisions.md) | 前端、组件、动画、后端和管理后台各自负责什么？哪些依赖已经存在？ |
| [设计系统 v0.1](./design-system.md) | 颜色、排版、布局、组件和交互怎样保持一致？如何检查？ |
| [本地开发方案](./local-development.md) | 怎样启动本仓库前后端、复用旧数据，并安全停止？ |
| [灰度上线](./deploy-beta.md) | 新前台怎样先放在 beta 子域名上自己用？线上 Core 怎么换、要备份什么、本地才有的配置怎么搬？ |

## 三种状态必须分清

| 状态 | 当前内容 | 含义 |
| --- | --- | --- |
| 已确认决策 | Next.js、React、TypeScript、Tailwind CSS；直接使用 Base UI，自行设计样式；Motion；复用 Mix Space 与 mx-admin | shadcn/ui 仅作为按需选用或参考的来源；这些选择不代表依赖已经安装或功能已经实现 |
| 待评审基线 | 中性色、字号、间距、尺寸、圆角和动效时长 | 是设计系统首版建议，不是最终视觉；品牌色和页面版式由用户决定 |
| 尚未实现 | Plate 富文本（第一步盘点已完成）、评论、右栏补充信息、色彩设计、Motion | 已实现内容见下表 |

## 已实现功能（2026-10-23）

| 功能 | 地址或位置 | 说明 |
| --- | --- | --- |
| 三栏布局 | `components/resizable-layout.tsx` | 桌面可拖动分隔线，手机导航置顶 |
| 导航 | `components/navigation-menu.tsx` | Sin（子菜单：关于我、关于本站）、文章（子菜单：分类）、作品、手记；一级可直接点击跳转；开发环境多一个调试 |
| 首页 | `/` | 最新 5 篇文章（标出置顶）与 5 篇手记 |
| 文章 | `/posts`、`/categories/[slug]`、`/posts/[category]/[slug]` | 分页、分类筛选、Markdown 详情；Lexical 用 text 副本简化阅读 |
| 手记 | `/notes`、`/notes/[nid]` | 心情、天气、话题；加密手记只提示 |
| 作品 | `/projects` | 名称、简介、封面、外链 |
| 关于 | `/[slug]` | 后台“页面”，如 `/about`、`/about-site` |
| 搜索与标签 | 文章/手记页右栏 | `/posts?q=`、`/posts?tag=`、`/notes?q=`、`/notes?topic=`；右栏用平行路由 `app/@details` |
| 主题 | 左栏底部 | 浅色 / 深色 / 跟随系统，`light-dark()` 变量 |
| 缓存与 Webhook | `lib/blog-data.ts`、`app/api/webhooks/mix-space` | 公开数据共享缓存；后台改动按事件立即失效，见 [Webhook](./webhook-local.md) |
| 实时通知 | `components/notifications.tsx` | 新文章、更新、删除 Toast |
| 路由动画 | `app/layout.tsx` | React ViewTransition，只动中间栏 |
| 调试页 | `/debug`（仅开发） | 集中展示平时看不到的加载、失败、空状态 |
| 本地写草稿 | `pnpm draft`、`scripts/write-draft.mjs` | Markdown 转后台原生富文本，本机图片传图床，存进后台草稿箱（本地或线上），见 [本地写草稿](./writing-drafts.md) |


## 学习与实施顺序

每个单元按“讲清楚概念与取舍 → 用户确认这一小步 → 最小改动 → 验证与回顾”推进。用户已经明确授权的同一事项不重复询问；完成一个单元不自动扩展到整站开发。

| 单元 | 学习重点 | 完成标志 |
| --- | --- | --- |
| 1. 文档与边界 | 区分技术决策、设计建议和运行事实 | 本目录四份文档、项目入口说明与文档检查完成 |
| 2. 颜色语义与排版 | 理解基础值、语义变量、中文阅读尺度 | 一起评审对应规范，记录接受或调整的决定，不生成页面 |
| 3. 本地启动 | 理解进程、端口、环境变量和资源归属 | 已实现 workspace 联合启动，理解共享数据与进程归属 |
| 4. 第一个组件 | 理解 Base UI 的交互基础，以及自己定义的样式变量和状态外观 | 只安装必要依赖，完成一个 Button 示例及其检查 |
| 5. 逐步组合与接入 | 将已有组件用于用户设计的局部 | 每次完成一个局部，再核对实际接口后接入数据 |

首期范围是公开文章、手记、作品、导航、搜索、主题和阅读体验。评论、访客登录与在线编辑后置，内容管理继续使用旧管理后台。

## 文档与变更维护

- 每次修改规范，记录日期、改了什么、为什么改，以及是建议还是已确认决定。
- 某个功能真正落地后，再同步更新技术决策和本地开发文档中的状态。
- 小范围变更验证后独立提交，使用 Conventional Commits，描述使用中文。提交不代表获得推送或部署授权。
- 不把旧设计原型、检索工具建议或第三方组件默认值直接当成用户批准的设计。

## 首次文档交付验收（历史范围）

- 四份文档的相对链接能解析，术语和端口一致。
- 设计规范包含用途、原因和检查方法，颜色配对可复算。
- “计划命令”没有被写成当前可执行功能。
- Git 差异仅包括本目录和 `AGENTS.md` 的入口说明，Next 自动生成区块保留。
- 不安装依赖、不生成 UI、不运行应用构建或服务。文档完成不触发后续单元。

## 变更记录

| 日期 | 变更 | 状态 |
| --- | --- | --- |
| 2026-10-22 | 建立技术决策、设计系统 v0.1、本地开发方案和学习顺序 | 技术与协作边界已确认；视觉基线待评审；实现未开始 |
| 2026-10-22 | 按用户新决定改为 Base UI 为主、样式自己设计，shadcn/ui 仅按需参考；颜色表单元格加入色块 | 替代此前 shadcn/ui 优先约定；未安装依赖或修改页面 |
| 2026-10-22 | 按用户提供的 X 布局参考实现三栏骨架 | ESLint、类型检查及 320–1440px 八档浏览器布局检查通过；吸顶与键盘跳转通过，明暗截图已检查；测试服务与浏览器已关闭 |
| 2026-10-23 | 组件收敛到全局语义变量；路由动画；调试页；components 目录；手记、作品、关于、首页、搜索页面；Webhook 扩展到手记/页面/分类/话题/备份恢复；主题切换；修复详情页 404 与 Core 搜索；Plate 只读盘点 | 均已本地提交，lint、类型检查与 8 项验证通过，关键页面已在浏览器核对 |

2026-10-22：按用户新决定复制后端源码进入 pnpm workspace，前端使用同源 SDK，接口地址统一配置。布局保留，菜单增加官方状态驱动的过渡，关闭等待 500ms。详见[迁移记录](./workspace-migration.md)。

2026-10-22：新增 `/posts` 与 `/categories/[slug]`，共用 `apps/web/components/post-list.tsx`，通过 SDK 查询每页 10 条已发布文章，分类使用后端已有的 categoryIds 参数。支持分页、空态、错误重试；标题暂不链接详情。首页/文章/分类链接恢复 Next 默认预加载，未实现的关于页仍关闭。默认预加载仅在生产模式启用，当前 Partial Prefetching 先预取页面外壳，不等于 hover 时加载全部动态数据。

2026-10-22：新增 `/posts/[category]/[slug]` Markdown 详情页，列表标题可跳转，使用 SDK getPost。现有 Lexical 文章仅展示已有 Markdown 阅读副本，不转换或覆盖原 JSON。富文本目标改为 Plate，见 [Plate 接入与迁移计划](./plate-content-plan.md)。

2026-10-22：公开导航、分类、列表与详情采用 Next 缓存；整体宽度上限改为 84rem，正文上限 48rem。参数位置与 webhook 调研见 [缓存与阅读宽度调整](./cache-and-layout.md)。发布通知现已接通，日常后台仍需配置。

2026-10-22：导入本仓库 mx-admin，新增 `dev:admin` / `dev:all`。签名 Webhook 与真实隔离库缓存失效已验证。见[配置说明](./webhook-local.md)、[后台来源](./admin-source.md)、[通知栏计划](./notification-center-plan.md)。后续已接入 Base UI Toast，文案和范围见通知文档。

2026-10-24：新增友链、一言（说说）、思考（速记）页面。速记的引用与卡片类型 Core 已支持、后台尚无界面，补全计划见 [速记引用与卡片计划](./recently-plan.md)。

2026-10-30：外文页面的后台内容改为读 Core 里的译文（AI 翻译、翻译条目、配置片段 i18n），缺的译文用手动翻译工具补进 Core，见[手动翻译](./manual-translation.md)。

2026-12-10：新增全站右下角状态伴侣（方向 C 小夜灯，默认通过 `theme/yozora.companion` 开关控制、图集走 R2 不进公开仓）与 Presence 云函数 `typing` 独立速率通道，详见[伴侣需求变更单](./companion-prd.md)与[站长状态说明](./owner-presence.md)。

2026-12-11：新增纯原生 macOS 菜单栏输入速率小工具 `Yozora Pulse`（`tools/companion-mac/`），独立向 `/fn/ps/update` 的 `typing` 通道上报量化速率，零密钥入库，运行期配置位于 `~/.config/yozora-companion/config.json`，详见[需求文档](./companion-mac-prd.md)与[使用说明](../tools/companion-mac/README.md)。

2026-12-17：新增「友人帐（`shin-friends`）」模块（`/yuujinchou`、`/yuujinchou/[slug]`，`B · 观星台` 方向，角色私有数据存放于独立私有仓不入公开仓）：包含 Core `yuujinchouOptions` 加密配置通道与 `CollectionRefTypes.Yuujinchou` 安全评论扩展、Admin `#/setting?group=yuujinchou` 配置页、Web 隐私锁/限流/媒体代理/Webhook 热刷新、按需加载的纯 WebGL2 2.5D Live2D 引擎（支持静态 `poster` 三级降级），以及全链路离线 E2E（`scripts/e2e/yuujinchou.mjs`、`scripts/e2e/admin-yuujinchou-settings.mjs`）；架构细则见根目录 [AGENTS.md](../AGENTS.md)。
