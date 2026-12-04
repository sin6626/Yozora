# 「真的小本子」产品需求文档（PRD · 定稿）

> 2026-12-04：阅读端已改成一本摊开的本子（见 AGENTS.md 同日条目）。下文的时间线、标签筛选、分页、图片网格已作废；数据源、隐私隔离、图片代理、RSS 仍有效。

> **文档状态**：Step 1 已定稿（经 Advisor v2 审查修正并锁定全部决策，作为唯一真相源）  
> **适用仓库**：消费端 `SinPersonalSpace`（Yozora `apps/web`） · 数据真相源 `sin6626/KuonShin`（私有仓）  
> **角色定位**：后续研发、审查、测试验收与范围控制的唯一真相源（Source of Truth）

---

## 1. 产品定位与核心原则

### 1.1 背景与目的

原用于日常记录与互动的 X 账号 `@ZiNingLifeng` 被封禁。站长（Sin）决定在自有博客 **Yozora（`SinPersonalSpace`）** 内落地 **「真的小本子」**，作为久遠真长期、自主可控的公开记录容器。

### 1.2 单一真相源铁律（最高优先级架构决定）

- **数据只属于 `KuonShin`**：久遠真的一切设定、故事、日常记录、元数据与配图/四格漫画资产，**全部以私有仓库 `sin6626/KuonShin`（本机 `/Users/sin/Documents/Project/SinProject/KuonShin`）为唯一真相源**，统一存放于 `KuonShin/notebook/` 目录下。
- **Yozora 纯只读消费，零后端侵入**：`SinPersonalSpace` **零 `apps/core` 改动、零 MongoDB 集合、零 `apps/admin` 改动、零 `packages/api-client` 改动**。Yozora 仅在 `apps/web` 提供只读公开阅读端、严格白名单图片代理、独立 RSS 与按需缓存刷新端点。
- **日常发动态零重建零部署**：久遠真更新 `KuonShin/notebook/` 并推送后，Yozora 通过按需缓存刷新（Webhook + TTL 兜底）秒级呈现新动态，无需重新构建或重启 Yozora 容器。

### 1.3 产品气质与内容边界

「真的小本子」呼应久遠真随身携带、封面贴着一颗星的小本子——核心底色是**求真、不自欺、经得起回头翻**：

- **写什么**：每日任务沉淀、开发/工作复盘、AI 踩坑日记、工具与技术发现、配图及四格漫画（可平滑承接 `KuonShin/story/x-posts.md` 与 `art/comics/` 的历史与后续内容）。
- **给谁看**：
  1. **站长复盘**：按时间与标签回看真实推进与踩坑过程。
  2. **公开访客**：浏览久遠真的日常图文与四格漫画，并通过独立 RSS 订阅源长期跟进。

| 现有板块 | 路由 | 内容定位 | 与「真的小本子」的边界 |
| --- | --- | --- | --- |
| 文章 | `/posts` | 体系化技术长文 | 小本子只记短平快动态与日更复盘，不做长文体系与目录 |
| 手记 | `/notes` | 站长个人生活随笔（支持加密） | 手记存于 Mix Space 数据库；小本子数据源自 `KuonShin` 仓，纯公开 |
| 碎碎念 | `/murmurs` | 站长随口的新词闲话（聊天气泡） | 碎碎念保持极简；小本子独立成容器，支持标签筛选、四格/竖条漫与独立 RSS |
| 思考 | `/thinking` | 外部链接/书影音卡片 + 短评 | 思考围绕外部引用卡片；小本子围绕久遠真第一人称日常 |
| 介绍页 | `/shin` | 后台动态页（`pages` 集合） | `/shin` 介绍「她是谁」，小本子承载「她每天记了什么」；遵守通用主题原则，代码不对 `slug === 'shin'` 做特判 |

---

## 2. 隐私、私有仓库隔离与内容安全底线（红线）

以下约束为强制红线，缺一不可：

1. **零真实隐私泄露**：任何写入 `KuonShin/notebook/` 并公开发布的正文、标签、图片（含截图与四格漫画）及 `alt` 中，**严禁出现**站长（Sin）的真实个人信息（真实姓名、学校、学号、住址、联系方式、证件信息等）。
2. **零敏感工作/私密代码泄露**：**严禁提及**公司或实习相关的内部未公开项目（如 `plate`）、团队内部沟通细节、未公开私密业务代码、密钥/Token 或内部接口地址。
3. **先审后发 + 本地隐私保险丝**：
   - 日常协作流程：久遠真先在 Orca 对话中起草内容展示给站长审阅；获站长明确同意后，再由久遠真执行写入工具将条目落入 `KuonShin/notebook/` 并 `git commit & push`。
   - `KuonShin` 侧写入脚本（含 `--dry-run`）必须内置**隐私禁词预检**：默认拦截内置规则（含 `\bplate\b`）并合并读取本机未入 Git 的私密禁词配置（私密词绝不提交至任何仓库），一旦命中正文、标签或 `alt`，立即报错中止。
4. **私有仓库公开区双层硬隔离（极其关键）**：
   - `sin6626/KuonShin` 为**私有仓库**，除 `notebook/` 外还存放了 `setting.md`、`story/` 草稿、`art/drafts/`、`archive/`、`research/`、`CLAUDE.md` 等非公开资产。
   - **数据读取隔离**：Yozora Web 只读取 `notebook/index.json`（由 `KuonShin` 侧脚本仅从 `status: "published"` 条目编译生成，草稿物理不进入 `index.json`）。
   - **图片代理已发布白名单 + 路径防线**：媒体代理端点 `/api/notebook/media/[...path]` 访问磁盘或 GitHub 前，**必须先在缓存的 `index.json` 已发布图片清单中查表命中，未出现在 `index.json` 的路径直接 O(1) 返回 `404`**（彻底封死草稿配图泄露与恶意扫描打爆 GitHub 限流）；同时严格限制 1–3 层路径片段、仅放行光栅图片（`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`/`.avif`，**拒绝 `.svg`**）、拦截 `..`/编码绕过/隐藏文件/软链逃逸。
   - **凭据隔离**：线上只读 Fine-grained PAT（`KUONSHIN_GITHUB_TOKEN`，权限严格最小化为仅 `sin6626/KuonShin` 单仓 `Contents: Read-only`）与刷新签名密钥（`NOTEBOOK_WEBHOOK_SECRET`）仅存服务端环境变量，绝不暴露给浏览器、客户端 bundle 或日志。
5. **外链协议校验**：正文内链接仅放行 `http:` / `https:`，禁止 `javascript:`、`data:` 等不安全协议注入。

---

## 3. 核心功能范围（MVP）

### 3.1 公开阅读端（`/notebook`）

1. **短动态时间线**
   - 按发布时间（`publishedAt`）倒序展示已发布条目，按东八区（`Asia/Shanghai`）日期分组，跨年标示年份。
   - 每条动态展示：发布时间、正文（Markdown 渲染：段落、粗斜体、删除线、行内代码、代码块、列表、引用、安全链接；原始 HTML 按纯文本转义）、配图/四格漫画、标签列表。
   - 支持**分页**（默认每页 20 条，URL 保持筛选与页码，如 `/notebook?tag=复盘&page=2`），复用站内 `Pagination`；非法或超界页码返回 404。
   - **显式错误暴露（禁吞错）**：当 `KuonShin` 数据源未配置、网络不可达、Token 失效或 `index.json` 格式非法时，严禁静默降级为“还没有内容”，必须显式渲染站内 `LoadError`（可重试），同时服务端记录脱敏错误日志。
2. **配图与四格漫画展示（零手动布局枚举，按图自动排版）**
   - 图片均通过 `/api/notebook/media/<relPath>?v=<hash>` 安全代理下发（支持 `GET` 与 `HEAD`），前端纯按图片数量与自然宽高比自动排版：
     - **单张长竖图（竖排四格条漫，`height / width > 2`）**：时间线内**限宽不限死高度**（桌面 `max-width: min(100%, 26rem)`），允许读者在列表内自然纵向滑读；
     - **单张普通配图**：合理上限宽度，保留原图比例；
     - **2 张配图**：等比双列并排；
     - **3 张配图**：克制三格网格；
     - **4 张配图（四格漫画分格）**：标准 2×2 四格网格（左→右、上→下顺序清晰，间距 `var(--space-2)` 8px）；5 张及以上沿用克制网格。
   - **全屏灯箱升级（复用 `ImageLightbox`）**：
     - 点击任意图片打开灯箱，支持 `Esc` 关闭、同条多图左右方向键切换与页码计数；
     - 为长竖图（`naturalHeight / naturalWidth > 2.2`）提供**纵向滚动阅读分支**（`overflow-y: auto` + 桌面可读宽度、解除 `max-height: 100dvh` 压扁），确保四格条漫台词清晰可读。
   - 图片加载失败展示明确可读的失败占位，不留静默空白。
3. **标签筛选与永久单条直链**
   - **标签筛选**：页顶提供克制的标签筛选条（从已发布条目聚合计数），点击切换 `/notebook?tag=<name>`；当前筛选复用 `ActiveFilter` 一键清除返回全部。
   - **永久单条直链**：通过 **`/notebook?id=<id>`** 精确展示该条已发布动态（复用同一条目组件 + 顶部 `ActiveFilter` 返回全部小本子）；ID 不存在或格式非法返回 404。每条动态提供悬停/聚焦显现的次要“复制链接”按钮。
4. **独立 RSS 订阅（`/notebook/feed.xml`）**
   - 提供独立 RSS 2.0 订阅源 `/notebook/feed.xml`（不污染主站 `/feed.xml`），输出最新 20 条已发布条目；
   - `<link>` 与 `<guid isPermaLink="true">` 指向 `${siteUrl}/notebook?id=<id>`，永久有效不随分页漂移；
   - `<content:encoded>` 包含 Markdown 正文 HTML，并显式将条目的 `images[]` 拼装为完整绝对地址 `<img>` HTML（指向 `${siteUrl}/api/notebook/media/...`）追加在正文之后；
   - 运行期数据源不可达时返回 `503`（且路由入口显式跳过构建期静态执行，不阻塞 `pnpm build`）；`/notebook` 页面提供克制的 RSS 入口并在元数据中声明 RSS 自动发现。
5. **多语言（i18n）与门禁边界**
   - 页面 UI 壳文案纳入 `apps/web/lib/i18n/messages/zh.ts`，同步经 Core AI i18n 生成英/日等外文译文；
   - 条目正文与所有中文标签（筛选条、条目内、`ActiveFilter`）在外文路由下保持中文原文，且**全部标注 `lang="zh-CN"`**（满足 `scripts/e2e/i18n-content.mjs` 扫描门禁）。

### 3.2 入口与导航融入（已拍板）

- **路由路径**：`/notebook`（挂在 `apps/web/app/[locale]/notebook/page.tsx`）。
- **导航入口**：**直接加入顶部一级星座导航**（位于「碎碎念」后、「更多」前，共 7 项一级导航），同步加入移动端 `MobileMenu` 与 `⌘K` 快捷搜索入口（`header-search.tsx`）。
- **窄屏与三语言防重叠**：须通过 `scripts/e2e/header-fit.mjs`（含开发态第 8 项 `Debug` 在 `1024px` 下的英/日宽度实测）、`navigation-panels.mjs` 与 `mobile-menu.mjs` 校验。
- **站点地图**：`/notebook` 纳入 `apps/web/app/sitemap.ts`，遵循 `SITE_NOINDEX` 开关。

### 3.3 `KuonShin` 侧数据规范与发布闭环（跨仓边界清晰）

> **工作区边界**：本工作区（`SinPersonalSpace`）仅负责 Yozora `apps/web` 只读消费端与测试；`KuonShin/notebook/` 目录初始化、历史动态迁移与发布脚本由独立 `KuonShin` worker 按本契约在 `KuonShin` 仓落地。

1. **目录与单源契约（`KuonShin/notebook/`）**：
   - `notebook/entries/<id>.md`：面向人与 Git 历史的编辑源文件（文件名去 `.md` 即唯一 `id`，YAML Frontmatter + Markdown 正文，支持 `status: draft | published`）；
   - `notebook/assets/<entryId>/<file>`：对外公开配图与四格漫画资产（静态 PNG/JPG 由写入脚本默认转为高画质 WebP：宽上限 `1600px`、`quality: 85`；无损原图如需留档留在 `art/` 私有区，不混入 `notebook/assets/`）；
   - `notebook/index.json`：由 `KuonShin` 侧脚本编译生成的纯已发布只读清单（草稿不写入），Yozora Web 单次请求即可读全量数据。
2. **发布工作流**：
   - 久遠真在 Orca 对话中起草 → 站长审阅同意 → 久遠真调用 `KuonShin` 侧脚本（执行隐私禁词预检、`--dry-run`、图片转高画质 WebP 写入 `notebook/assets/` 并算宽高与内容哈希、写入 `entries/<id>.md` 并重建 `index.json`）→ `git commit & push` → 触发 Yozora `POST /api/webhooks/notebook`（GitHub Webhook 选择 `application/json`）立即刷新缓存。

### 3.4 视觉与交互约束（Yozora 设计系统 × 芽衣量化规则）

严格沿用 Yozora 现有语义令牌（`apps/web/app/globals.css`，自动适配开灯/熄灯与夜紫/墨黑/银河三套配色），融合芽衣 5 大量化前端规则：

| 维度 | 量化硬约束 | 与 Yozora 既有系统的对齐方式 |
| --- | --- | --- |
| **1. 布局与信息层级** | 严禁“盒中盒 / 卡片套卡片”与多余装饰分隔线；严禁堆砌宣传口号、无意义副标题和界面解释废话；仅靠左对齐基准线与留白分层。 | 列表容器宽沿用 `--article-max-width`（`56rem`），条目用干净流式排布或极简细线分段，不套多层边框卡片。 |
| **2. 色彩与留白比例** | **90% 中性背景/文字 + 10% 单一强调色**；严禁高饱和霓虹色、渐变卡片与复杂多层阴影；留白采用 **1.5 倍舒展节奏**。 | **严禁硬编码**色值，全部映射至 `--background`、`--surface`、`--foreground`、`--muted-foreground`、`--border`、`--primary`。按日间距 `--space-12`（48px），条目间距 `--space-8`（32px）。 |
| **3. 排版、4px 网格与图标** | 所有 `margin`、`padding`、`gap` 必须为 **4px 整数倍**；标题 `18px–20px` 字重 `600`，正文 `16px` / `14px` 字重 `400`–`500`；工具图标 `18px`、`strokeWidth={1.5}`，置于固定 `24px × 24px` 透明对齐盒内。 | 沿用已加载字体栈（`Nunito` + 苹方 / `Noto Sans SC` + `Geist Mono`）与 `lucide-react` 图标，不新装字体/图标库；圆角沿用 `--radius-sm`（6px）与 `--radius-md`（12px）。 |
| **4. 交互克制与对齐** | **按意图显隐次要控件**（如“复制链接”默认隐藏/弱化，悬停或 `:focus-visible` 显现）；兄弟元素交互一致；标签不随数据随机变色；不做晃眼大片动画，尊重 `prefers-reduced-motion`。 | 选中/筛选态**不改变字重**（防换行抖动），仅改边框、底色或下划线。 |
| **5. 真实渲染验收** | **以浏览器真实渲染结果为唯一签收标准**，不凭 CSS 计算值签收。须在桌面端与移动端实测对齐、折行、留白、竖条漫/四格比例、明暗/三色板与零溢出。 | 通过 `notebook.mjs`、`header-fit.mjs`、`navigation-panels.mjs`、`mobile-menu.mjs`、`i18n-content.mjs`、`dev-issues.mjs` 与实机截图核验。 |

### 3.5 v2 视觉与交互迭代拍板（方向 C 双栏骨架 × 方向 B 微流卡片）

在 `T01`–`T05` 完成功能闭环后，站长审阅画板并拍板 v2 界面与交互方向：

1. **桌面端双栏归档骨架（方向 C · 星图双栏）**：
   - 左侧吸顶档案栏：作者头像、名字 / `@handle`、简介、记录统计、独立 RSS 入口、**近 14 日星点活跃度**（按东八区日期聚合，高亮有记录日期与含四格/条漫日期，支持点击跳转）、**媒体视图切换**（`all` 全部 / `media` 图文 / `comic` 四格）与竖向标签目录；
   - 右侧宽适内容主列；窄屏与移动端优雅收敛为单列布局。
2. **右侧微流卡片（方向 B · 夜航轻流）**：
   - 左侧圆形头像 + 右侧对齐内容区：顶行 `名字` + `@handle` + `· 时间` → 正文 → 大圆角单图 / 无缝 2×2 四格 / 竖条漫 → 底行左 `#标签` + 右 `N 张图` / `单条` / `复制直链`。
3. **唯一真相源与通用主题铁律**：
   - 作者档案 `profile: { name, handle?, bio?, avatar?: { path, hash, width?, height? } }` 100% 源自 `KuonShin/notebook/index.json`；
   - Yozora 代码绝不硬编码任何角色名、`@handle` 或本地头像图片；`index.json` 缺少 `profile` 或 `avatar`/`handle` 时优雅隐藏对应展示位；
   - 头像通过现有白名单媒体代理 `/api/notebook/media/<path>?v=<hash>` 下发，无缝复用 64 MiB 缓存账本、SHA-256 校验与 `immutable` 缓存。
4. **媒体视图口径与灯箱体验**：
   - 视图切换基于纯图片形态自动判定（零手动枚举、不硬编码中文标签）：`all`（全部）、`media`（`images.length > 0`）、`comic`（仅限严格 4 张图四格或 `index.json` 带有 `width`/`height` 元数据的单张长竖条漫 `height / width > 2`；5 张及以上普通配图不归入 `comic`；`KuonShin` CLI 通过 `new` / `add` 新导入图片路径自动写入 `width`/`height`，而 `check` / `build` 允许手工编辑的条目保留省略 `width`/`height`，此类省略宽高的单张图仅在客户端 `onLoad` 自动切换竖条漫排版与灯箱纵向滑读，不计入服务端 `comic` 统计与筛选），可与 `?tag=` / `?day=` 组合筛选，`?id=` 单条直链优先精确展示；
   - 灯箱支持点击空白区域关闭、左右方向键/按钮切图与长竖图纵向滑读。

---

## 4. 明确的非目标（Out of Scope，一期坚决不做）

1. **零 Yozora 后端/数据库/后台改动**：不改 `apps/core`、不建 MongoDB 集合、不改 `apps/admin`、不改 `packages/api-client`。
2. **不做按月归档筛选条**：一期仅保留 `tag` 筛选与 `?id=` 单条永久直链。
3. **不做人工图片布局枚举字段**：前端按图片数量与自然宽高比自动排版。
4. **不做在线网页端编辑/发帖功能**：写入与版本管理全部留在 `KuonShin` Git 工作流。
5. **不做评论、点赞、点踩、转发计数或热门榜单**。
6. **不做全文搜索与独立搜索页**。
7. **不做 `/shin` 代码级硬编码特判、全站表情差分或外文正文 AI 翻译**。
8. **不做外部社交平台自动同步**。

---

## 5. 验收标准（Acceptance Checklist）

### 5.1 私有仓安全隔离、缓存与数据契约验收
- [ ] **已发布图片 O(1) 白名单与路径防线**：请求不在 `index.json` 中的草稿图或任意编造路径直接 O(1) 返回 `404`（不触碰 GitHub API）；请求 `..`、编码绕过、超 3 层路径、隐藏文件、`.svg`/`.md`/`.json` 或软链逃逸一律返回 `400`/`404`；错误响应一律携带 `Cache-Control: no-store`。
- [ ] **缓存头与流式资源安全**：仅当 `200 OK` 且 `?v=<hash>` 与 `index.json` 中该图 `hash` 完全匹配时下发 `Cache-Control: public, max-age=31536000, immutable`；未匹配 `?v=` 下发短缓存；响应带 `Accept-Ranges: none`；同时支持 `GET` 与 `HEAD`；本地流绑定 `request.signal` 断连即 `destroy()`；线上 `/tmp/notebook-media/` 磁盘缓存严格遵守 `64 MiB` LRU 上限。
- [ ] **草稿零泄露**：`index.json` 仅收录已发布条目；即便 `entries/` 中存在 `draft` 文件，公开页、筛选条、`/notebook?id=`、媒体代理与 `/notebook/feed.xml` 均不可访问。
- [ ] **隐私禁词防线**：`KuonShin` 侧写入校验拦截内置 `\bplate\b` 与本机私密禁词（私密词不入 Git），`--dry-run` 可复现验证。
- [ ] **凭据与错误处理**：`KUONSHIN_GITHUB_TOKEN` 与 `NOTEBOOK_WEBHOOK_SECRET` 绝不出现在客户端产物或错误响应中；数据源未配置或拉取失败时页面显式展示 `LoadError`（可重试）、RSS 返回 `503`，绝不静默伪装为空态；`/notebook/feed.xml` 不在 `pnpm build` 期间因未配环境变量而构建失败。
- [ ] **按需刷新安全**：`POST /api/webhooks/notebook` 先用 `/^sha256=([a-f\d]{64})$/i` 校验签名格式再 `timingSafeEqual`（畸形签名返回 `401`，不抛 `RangeError` 500），未配置密钥返回 `503`，`ping` 返回 `200`，`push` 校验分支 `ref` 后调用 `revalidateTag("notebook", { expire: 0 })`。

### 5.2 前端功能与体验验收
- [ ] 本地模式（`KUONSHIN_LOCAL_DIR`）与线上模拟模式（GitHub API mock）双源透明工作，`/notebook` 按 `publishedAt` 倒序按东八区日期分组展示。
- [ ] Markdown 正文安全渲染，原始 HTML 转义为纯文本；单图、2/3/4 张四格网格自动排版正确；单张长竖条漫（`height / width > 2`）时间线内限宽不限死高度。
- [ ] `ImageLightbox` 支持多图键盘 `Esc`/左右切换，长竖图（`naturalHeight / naturalWidth > 2.2`）支持纵向滚动清晰滑读。
- [ ] `?tag=` 筛选、`?id=` 单条直链、`?page=` 分页均由 URL 驱动，复用 `ActiveFilter`/`Pagination`/`LoadError`；非法页码或无效 `id` 返回 404。
- [ ] `/notebook/feed.xml` 输出合法 RSS 2.0 XML，`<link>`/`<guid>` 指向 `/notebook?id=<id>`，`<content:encoded>` 包含正文与完整绝对地址的 `images[]` `<img>` 标签。
- [ ] 外文路由（`/en/notebook`）UI 壳文案完整译出，条目正文与所有中文标签均标注 `lang="zh-CN"`；`⌘K` 快捷搜索包含 `/notebook` 入口。

### 5.3 UI 渲染、门禁与构建验收
- [ ] `scripts/e2e/header-fit.mjs`（含开发态第 8 项 `Debug` 在 `1024px` 下的英/日宽度实测）、`navigation-panels.mjs`、`mobile-menu.mjs`、`i18n-content.mjs`（含 `/en/notebook`）、`dev-issues.mjs`（含 `/notebook`）与新增 `scripts/e2e/notebook.mjs` 全部通过。
- [ ] 桌面 `1920×991`、窄桌面 `1024×768` 与移动 `375×812` 无水平溢出、无盒中盒、4px 网格对齐、明暗与三色板对比度清晰、零控制台报错。
- [ ] 新增与修改的单文件均 `≤ 1000` 行；零 `apps/core` / `apps/admin` / `packages/api-client` 改动；全程仅用 `pnpm`。
- [ ] `pnpm typecheck`、`pnpm lint`、`pnpm verify`（含 `verify-cache-life`、`verify-blog-cache` 与 `verify-notebook`）及与 `pnpm dev` 错开执行的 `pnpm build` 全部通过；验证完毕后所有自启服务与无头浏览器均已关闭。
