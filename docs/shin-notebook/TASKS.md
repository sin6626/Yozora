# 「真的小本子」实施任务拆解（TASKS · Yozora Web 侧）

> **文档状态**：Step 2 已过 Advisor Checkpoint (a) 审阅微调，进入实施阶段  
> **唯一真相源**：[PRD.md](./PRD.md) · [TechStack.md](./TechStack.md)  
> **跨仓边界说明**：本清单**仅规划 `SinPersonalSpace`（Yozora Web 消费端）侧任务**，严禁越界修改 `/Users/sin/Documents/Project/SinProject/KuonShin`。`KuonShin` 仓库的 `notebook/` 目录初始化、历史动态迁移以及写入/WebP 压缩/隐私禁词预检 CLI 脚本，将由独立的 `KuonShin` worker 严格按 `TechStack.md` §3 契约落地。  
> **全局红线**：零 `apps/core` / `apps/admin` / `packages/api-client` 改动；单文件 `≤ 1000` 行（绝不触碰 878 行的 `apps/web/lib/blog-data.ts`）；全程仅用 `pnpm`；错误必须暴露禁吞错；`pnpm dev` 与 `pnpm build` 严格互斥；每步自测通过后再推进，验证完立即关闭自启进程与浏览器。

---

## 任务总览与串行依赖

`T01`（纯工具 + 双源数据层 + 独立 RSS `/notebook/feed.xml` + Sitemap）  
→ `T02`（白名单流式图片代理 `GET/HEAD` + `64 MiB` `/tmp` 缓存 + HMAC Webhook + 单测门禁 `verify-notebook.mjs`）  
→ `T03`（i18n 文案 `zh.ts` + `/notebook` 公开页 + 四格/长竖条自动排版 + `ImageLightbox` 纵向滑读升级 + `/debug` 样本）  
→ `T04`（顶部一级星座导航 + 移动端菜单 + `⌘K` 搜索 + Core i18n 译文核验与 7 项导航回归脚本同步）  
→ `T05`（全量浏览器 E2E 渲染验收 + 错开 dev 执行 `pnpm build` + 清理资源与交付核对）

---

## 任务明细

- [x] **T01: 实现小本子纯工具、双源数据层、独立 RSS `/notebook/feed.xml` 与 Sitemap**
  - **目标**：独立构建 `KuonShin` 双源只读消费层（不碰 `blog-data.ts`）与构建安全、运行期可返回 `503` 的独立 RSS 2.0 路由。
  - **涉及文件**：
    - `apps/web/lib/notebook.ts`（新建：路径 1..3 段与光栅扩展名白名单校验、媒体 URL 构造含 `?v=<hash>`、图片张数/宽高比自动排版判定、标签聚合与分页、`id` 校验、RSS 标题截取与 `images[]` 绝对地址 `<img>` HTML 拼装）
    - `apps/web/lib/notebook-data.ts`（新建：检测 `KUONSHIN_LOCAL_DIR` 走 `connection()` + 本地 `fs.readFile`；线上走 `loadRemoteNotebookIndex()` `"use cache"` + `cacheLife({ stale: 300, revalidate: 3600, expire: 3600 })` + `cacheTag("notebook")` 拉取 GitHub Contents API raw；严格 Schema 校验；导出 `loadPublishedMediaMap()`；配置缺失或拉取失败显式抛错、绝不吞错）
    - `apps/web/app/notebook/feed.xml/route.ts`（新建：**`GET()` 开头显式 `await connection()`** 跳过构建期静态执行；输出最新 20 条已发布动态，`<link>`/`<guid>` 指向 `${site}/notebook?id=${id}`，`content:encoded` 追加 `images[]` 绝对地址 `<img>`；故障返回 `503`）
    - `apps/web/app/sitemap.ts`（新增 `/notebook`）
    - `.env.example`（补充 `KUONSHIN_LOCAL_DIR`、`KUONSHIN_GITHUB_REPO`、`KUONSHIN_GITHUB_REF`、`KUONSHIN_GITHUB_TOKEN`、`NOTEBOOK_WEBHOOK_SECRET` 注释）
  - **必跑验证命令**：
    - `pnpm --filter @sin/web exec next typegen`（未启动 `pnpm dev` 时先生成 `.next/types`）
    - `pnpm typecheck`
    - `pnpm lint`
    - `node scripts/verify-cache-life.mjs`
    - `node scripts/verify-blog-cache.mjs`
  - **完成判据**：TypeScript 与 ESLint 零报错，`verify-cache-life.mjs` 与 `verify-blog-cache.mjs` 全绿，`lib/notebook-data.ts` 独立于 `blog-data.ts` 且单文件 `≤ 1000` 行。

- [x] **T02: 实现严格白名单流式图片代理、HMAC Webhook 与 `verify-notebook.mjs` 自动化门禁**
  - **目标**：落地私有仓库图片零泄露代理（O(1) 已发布白名单 + 流式防 OOM + `64 MiB` `/tmp` LRU 缓存）与按需刷新 Webhook，并建立覆盖全部安全边界的纯单测门禁。
  - **涉及文件**：
    - `apps/web/app/api/notebook/media/[...path]/route.ts`（新建：同时导出 `GET` 与 `HEAD`；校验 1..3 层片段与光栅白名单拒 `.svg`；先查 `loadPublishedMediaMap()` 未命中 O(1) 返回 `404`；本地模式 `realpath` 防软链逃逸 + `createReadStream` 绑定 `request.signal` 断连 `destroy()`；线上模式流式拉取 + `/tmp/notebook-media/<hash>.<ext>` `64 MiB` 按 `mtime` LRU 淘汰；仅 `200 OK` 且 `?v=` 匹配 `media.hash` 时下发 `immutable`，未匹配用短缓存，错误一律 `no-store`，响应带 `Accept-Ranges: none` 与 `X-Content-Type-Options: nosniff`）
    - `apps/web/app/api/webhooks/notebook/route.ts`（新建：未配密钥返回 `503`；先用 `/^sha256=([a-f\d]{64})$/i` 提取 64 位 hex 再 `timingSafeEqual`，畸形/错签一律 `401` 防 `RangeError` 500；`ping` 返回 `200`；`push` 仅核对分支 `ref` 无条件调用 `revalidateTag("notebook", { expire: 0 })`）
    - `scripts/verify-notebook.mjs`（新建：纯单测，覆盖路径穿越/超 3 层/`.svg`/软链逃逸/未发布图 O(1) 404、`immutable` vs 短缓存 vs `no-store`、`HEAD` 与 `Accept-Ranges: none`、`64 MiB` LRU 淘汰、Webhook 畸形签名 401 与 `ref` 过滤、`index.json` Schema 校验、图片自动排版与 RSS `images[]` HTML）
    - `package.json`（将 `node scripts/verify-notebook.mjs` 纳入 `"verify"`）
  - **必跑验证命令**：
    - `pnpm --filter @sin/web exec next typegen`
    - `pnpm typecheck`
    - `pnpm lint`
    - `pnpm verify`
  - **完成判据**：`pnpm verify` 全量通过（含新增 `verify-notebook.mjs` 全部安全与缓存边界断言），单文件均 `≤ 1000` 行。

- [x] **T03: 实现 i18n 文案、`/notebook` 公开时间线页、四格/长竖条自动排版、`ImageLightbox` 升级与 `/debug` 样本**
  - **目标**：先补齐 `zh.ts` 中的小本子与导航词条以支撑 `Messages` 类型推导，再完成公开阅读界面与灯箱纵向滑读能力，严格落实 Yozora 语义令牌（三色板/双主题）与芽衣 5 大量化规则（4px 网格、90/10 配色、无盒中盒、按意图显现次要按钮）。
  - **涉及文件**：
    - `apps/web/lib/i18n/messages/zh.ts`（新增 `nav.notebook` 与 `notebook.*` 全套 UI 壳文案）
    - `apps/web/app/[locale]/notebook/page.tsx`（新建：`generateMetadata` 含 `/notebook/feed.xml` alternates，正文包 `<Suspense fallback={<PageLoading />}>` 不阻塞静态外壳）
    - `apps/web/components/notebook-list.tsx`（新建：校验 `page`/`tag`/`id`，复用 `Pagination`/`ActiveFilter`/`LoadError`，按东八区日期分组、跨年标年份，页顶克制标签筛选条与 RSS 链接，中文正文与所有中文 `tags` 统一标 `lang="zh-CN"`）
    - `apps/web/components/notebook-body.tsx`（新建：`react-markdown` + `remark-gfm` + `remark-cjk-friendly`，安全白名单段落级元素，原始 HTML 按纯文本转义，`lang="zh-CN"`）
    - `apps/web/components/notebook-media.tsx`（新建：按张数与自然宽高比自动排版——单张长竖条 `height/width > 2` 限宽 `min(100%, 26rem)` 不限高、普通单图、2 张双列、3 张三格、4 张 2×2 四格；加载失败可读占位）
    - `apps/web/components/notebook-copy-link.tsx`（新建轻量客户端复制 `/notebook?id=<id>` 按钮，默认弱化/隐藏，悬停或 `:focus-visible` 显现，图标 `18px / stroke 1.5 / 24×24` 盒）
    - `apps/web/components/notebook.css`（新建：全语义变量 + 4px 网格，零硬编码色值、选中态不改字重）
    - `apps/web/components/image-lightbox.tsx` & `apps/web/components/image-lightbox.css`（升级：识别 `naturalHeight / naturalWidth > 2.2` 或 `data-tall` 切换 `.lightbox[data-tall]` 纵向滚动阅读模式，控件 `position: fixed`）
    - `apps/web/app/[locale]/debug/page.tsx`（新增小本子时间线、单图/2×2 四格/长竖条漫与空态示例）
  - **必跑验证命令**：
    - `pnpm --filter @sin/web exec next typegen`
    - `pnpm typecheck`
    - `pnpm lint`
  - **完成判据**：TypeScript 与 ESLint 零报错；零硬编码色值与非 4px 散数；所有新增/修改文件均 `≤ 1000` 行。

- [x] **T04: 接入顶部一级星座导航、移动端菜单、`⌘K` 搜索与多语言（i18n）译文核验**
  - **目标**：将 `/notebook` 自然融入全站一级导航、手机菜单与快捷搜索，并同步更新导航 E2E 断言与外文词条译文，确保窄桌面 `1024px` 下中/英/日三语言（含开发态第 8 项 `Debug`）零重叠。
  - **涉及文件**：
    - `apps/web/components/navigation-menu.tsx`（桌面一级星座导航位于「碎碎念」后、「更多」前，`MobileMenu` `sections` 同步加入）
    - `apps/web/components/navigation-menu.css`（如 7 项 + 开发态 `Debug` 在 `1024px` 英/日下紧迫，按 4px 网格微调窄桌面导航项内边距/间距）
    - `apps/web/components/header-search.tsx`（`⌘K` 入口列表补齐 `{ label: t.notebook, href: "/notebook" }`）
    - `scripts/e2e/navigation-panels.mjs`（更新一级导航顺序断言为 7 项含「小本子」）
    - `scripts/e2e/mobile-menu.mjs`（更新手机菜单一级分组顺序断言为 7 项含「小本子」）
  - **必跑验证命令**：
    - `pnpm typecheck`
    - `pnpm lint`
    - 确认本地 Core 运行时通过 `scripts/push-i18n-source.mjs` 推词条，核验 `/ai/i18n/en` 与 `/ai/i18n/ja` 已返回 `nav.notebook` 等译文
  - **完成判据**：`typecheck`、`lint` 通过；Core 英/日 i18n 接口返回完整新词条译文；无对 `slug === 'shin'` 的任何硬编码特判。

- [ ] **T05: 全量浏览器 E2E 渲染验收、错开 dev 执行 `pnpm build` 与交付核对**
  - **目标**：以浏览器真实渲染结果为唯一标准跑通全部 E2E 回归与门禁，错开 dev 校验生产构建，并彻底释放所有本地测试资源。
  - **涉及文件**：
    - `scripts/e2e/notebook.mjs`（新建：基于独立临时/本地夹具目录验证 `/notebook` 渲染、未收录草稿图 O(1) 404、`?tag=`/`?id=` 筛选与 404、单图/四格/长竖条渲染与灯箱纵向滑读、`/notebook/feed.xml` `GET`/`HEAD` 与配图、桌面 `1920×991` & 窄桌面 `1024×768` & 移动 `375×812`、明暗与三套配色、零水平溢出、零控制台报错）
    - `scripts/e2e/i18n-content.mjs`（加入 `/en/notebook`）
    - `scripts/e2e/dev-issues.mjs`（加入 `/notebook`）
    - `package.json`（将 `node scripts/e2e/notebook.mjs` 加入 `"e2e"`）
  - **必跑验证命令（严格按顺序，dev 与 build 绝不混跑）**：
    1. 先 `pnpm dev:check` 查端口，通过命令行环境变量前缀注入 `KUONSHIN_LOCAL_DIR=... pnpm dev`（**绝不写入 `.env.local`**，确保步骤 2 处于纯净无 `KUONSHIN_*` 环境），依次运行：
       - `node scripts/e2e/notebook.mjs`
       - `node scripts/e2e/header-fit.mjs`（实测含开发态第 8 项 `Debug` 在 `1024px` 下的英/日零重叠）
       - `node scripts/e2e/navigation-panels.mjs`
       - `node scripts/e2e/mobile-menu.mjs`
       - `node scripts/e2e/i18n-content.mjs`
       - `node scripts/e2e/dev-issues.mjs`
       - 截取桌面、移动端、明暗主题与四格/竖条漫灯箱实机渲染图核验芽衣 5 模块规则；
    2. **完全关闭 dev 与所有无头浏览器进程**，在纯净无 `KUONSHIN_*` 环境下仅保持 Core 在线，真实验证构建期不炸：
       - `pnpm typecheck && pnpm lint && pnpm verify && pnpm build`；
    3. **全部通过后立即关闭所有自启服务**，检查端口确认无残留进程，核对 `git status` 确认零 `apps/core` / `apps/admin` / `packages/api-client` 改动。
  - **完成判据**：所有 E2E、单测门禁、实机渲染截图核验与纯净无 `KUONSHIN_*` 环境下的 `pnpm build` 一次性通过，无残留后台进程与无头浏览器。
