# 「真的小本子」后台数据源配置页实施任务拆解（ADMIN_SETTINGS_TASKS · 修订稿 v2）

> **文档状态**：Step 1a 定稿（经 Advisor Checkpoint (a) Round 2 复审并补齐 P1-3 与全部 P2，进入实施阶段）  
> **唯一真相源**：[ADMIN_SETTINGS_PRD.md](./ADMIN_SETTINGS_PRD.md) · [ADMIN_SETTINGS_TECHSTACK.md](./ADMIN_SETTINGS_TECHSTACK.md)  
> **全局红线**：
> - 单文件严格 **`≤ 1000` 行**，零过度抽象，**不修改 `packages/api-client`**；
> - 全程仅使用 **`pnpm`**，禁止批量删除文件；
> - 角色分工严格遵守：前置环境/后端/Core/Web 热加载与安全契约由 **`[Main: Neon xhigh]`** 执行，后台 UI 与交互由 **`[UI: Claude Opus 5.5 high]`** 执行；
> - `pnpm dev` 与 `pnpm build` 严格互斥；每步必须通过对应门禁命令；验证结束后彻底关闭自启服务与无头浏览器；
> - **`mx-admin` 门禁基线说明**：类型检查命令须带 `--ignoreDeprecations 6.0`（以相对 `apps/admin/src/models/options.ts` 既有基线**零新增报错**为通过判据）；`pnpm --filter mx-admin lint`（底层为 `biome lint --write`）执行后必须检查 `git status` / `git diff`，严禁混入范围外自动改写；
> - 本项目 Git 提交使用英文 Conventional Commits（不带 `Co-Authored-By: Claude`），仅在审阅定稿进入实施后按步提交，不推送、不碰 VPS。

---

## 任务总览与串行依赖

```text
A00 [Main: Neon xhigh]   独立 Worktree 依赖安装与隔离验证环境准备
  │
  ▼
A01 [Main: Neon xhigh]   Core 配置 Schema、共享 patch/setConfig 加密修复、全路径脱敏与管理端读写/测试连接 API
  │
  ▼
A02 [Main: Neon xhigh]   Core 内网专属运行时配置接口与 YozoraInternalGuard 四重隔离防线
  │
  ▼
A03 [Main: Neon xhigh]   Web 跨 Chunk 运行时配置热加载、字段级 env 兜底、降级与 OPTION_UPDATE 热失效闭环
  │
  ▼
A04 [UI: Claude Opus 5.5 high]  Admin 设置页「真的小本子」独立分组、三态脱敏交互、data-testid 契约与测试连接 UI
  │
  ▼
A05 [Main: Neon xhigh]   全链路热更新/安全回归 E2E、真机双主题多视口核验、纯净构建与 DEPLOY.md 7 项同步收官
```

---

## 原子任务明细

### - [x] **A00 `[Main: Neon xhigh]`：独立 Worktree 依赖安装与隔离验证环境准备**

- **目标**：为当前全新独立子工作区（`notebook-admin-settings`）准备好可复现的依赖与仓库既有 `--test` 隔离验证栈，绝不触碰站长主目录的日常服务（`2323/2333/9528`）与日常数据库。
- **操作清单**：
  1. 在工作区根目录执行 `pnpm install --frozen-lockfile`（当前独立 worktree 无 `node_modules`），再运行 `pnpm build:sdk` 确保本地工作区 `@mx-space/api-client` 产物就绪；
  2. 执行 `node scripts/dev.mjs --test --check` 验证隔离栈端口状态（隔离栈固定端口：Mongo `27029` / Redis `6391` / Core `2533` / Web `2523` / Admin `9529`，数据目录 `<工作区>/.local/verification`，库名 `sinpersonalspace-verify`）；
  3. **工作区隔离栈铁律**：
     - 本工作区一切联调与验证一律使用 `node scripts/dev.mjs --test --with-admin`（或预渲染用 `node scripts/dev.mjs --test --core-only`）；
     - **严禁设置 `MIX_SPACE_DATA_ROOT`**，**严禁在本工作区运行不带 `--test` 的 dev**（防止误连日常数据库或冲突日常端口）；
  4. 确认本步骤不改任何业务源码或提交 `.local/` 文件。
- **必跑门禁命令**：
  - `pnpm install --frozen-lockfile && pnpm build:sdk`
  - `node scripts/dev.mjs --test --check`
  - `pnpm typecheck && pnpm typecheck:core`
- **验收标准**：工作区依赖完整、隔离栈预检通过、现有 `typecheck` / `typecheck:core` 基线全绿。

---

### - [x] **A01 `[Main: Neon xhigh]`：Core `notebookOptions` 配置模型、共享加密持久化修复、脱敏收口与管理端读写/测试连接接口**

- **目标**：在 `apps/core` 注册 `notebookOptions` 配置段，在共享 `ConfigsService.patch()` / `setConfig()` 一次根治局部更新明文回写隐患，落实通用接口防旁路收口，并交付 `GET /options/notebook`、`PATCH /options/notebook`（三态更新 + 发射 `{ id, key: 'notebookOptions' }` `OPTION_UPDATE`）与 `POST /options/notebook/test`（SSRF 锁死、3xx 拦截与浅校验的 GitHub 连通性校验）。
- **精确改动文件范围**：
  - `apps/core/src/modules/configs/notebook-config.util.ts`（新建：仓库/分支/密钥正则与校验纯函数、`maskSecret()` 脱敏纯函数、`toPublicNotebookOptions()` 脱敏视图构造器、`validateNotebookIndexShallow()` 测试连接浅校验——只检 `version === 1`、`Array.isArray(entries)`、`typeof generatedAt === 'string'` 与可选非空 `profile.name`）
  - `apps/core/src/modules/configs/configs.schema.ts`（新增 `NotebookOptionsSchema` 并设为 `ui:options.type = 'hidden'`，接入 `configSchemaMapping` 与 `FullConfigSchema`）
  - `apps/core/src/modules/configs/configs.interface.ts`（`IConfig` 新增 `notebookOptions`）
  - `apps/core/src/modules/configs/configs.default.ts`（`generateDefaultConfig` 新增 `notebookOptions` 默认空值）
  - `apps/core/src/modules/configs/configs.service.ts`（① 共享修复：`setConfig()` 写 Redis 前对 `cloneDeep(config)` 调幂等 `encryptObject()`，`patch()` 写 MongoDB 前对合并后分组调 `encryptObject(merged, key)`；② 新增 `patchNotebookOptions()` 负责三态合并、校验与写入 `updatedAt`，调用修好的 `this.patch('notebookOptions', next)` 后，**因 `patch()` 返回密文态，须重新调用 `await this.get('notebookOptions')` 取解密值再生成脱敏视图返回**，避免对 `$${mx}$$` 密文打码；③ `getConfigForResponse()` / `getForResponse('notebookOptions')` 对 `notebookOptions` 复用 `sanitizeConfigForResponse` 置空密钥，保持 `IConfig` 形状一致）
  - `apps/core/src/modules/option/controllers/base.option.controller.ts`（`PATCH /:key` 拦截 `key === 'notebookOptions'`，抛出 `BizException(ErrorCodeEnum.InvalidParameter, '请使用 PATCH /options/notebook 更新小本子配置')` 返回 `400`）
  - `apps/core/src/modules/option/option.schema.ts`（新增 `UpdateNotebookOptionsDto` 与 `TestNotebookConnectionDto` Zod Schema）
  - `apps/core/src/modules/option/controllers/notebook.option.controller.ts`（新建：`@OptionController('Notebook', 'notebook')`，实现 `GET /`、`PATCH /`、`POST /test`，全部 `@HttpCache.disable`，仅依赖 `@Auth()` 不加假 `@Throttle`；测试连接硬锁 `https://api.github.com/repos/...`、`redirect: 'manual'` 拦截 `3xx` 返 `redirect_blocked`、`cache: 'no-store'`、8s 超时、2 MiB 读体上限与 12 类脱敏诊断码）
  - `apps/core/src/modules/option/option.module.ts`（在 `BaseOptionController` 之前注册 `NotebookOptionController`）
  - `apps/core/test/src/modules/configs/notebook-options.spec.ts`（新建：覆盖三态留空保秘/替换/显式清空/互斥 422、开启加密下保存 `notebookOptions` 后**精确断言返回的 `tokenMasked` / `webhookSecretMasked` 为针对明文的脱敏值而非对 `$${mx}$$` 密文打码**、**随后保存 `seo`（非 notebook 分组）后 MongoDB 与 Redis `config_cache` 中 `notebookOptions.token` / `webhookSecret` 仍带 `$${mx}$$` 密文前缀**、`GET /options` 与 `GET /options/notebookOptions` 密钥置空零明文、`PATCH /options/notebookOptions` 返回 `400`、`maskSecret` 短串全掩码、`OPTION_UPDATE` 载荷仅 `{ id, key }`、测试连接成功与 12 类错误码含 `301/302 -> redirect_blocked`、非法 `repo`/`ref` 与 `> 2 MiB` 超限响应）
- **必跑门禁命令**：
  - `pnpm typecheck:core`
  - `pnpm --filter @mx-space/core exec vitest run test/src/modules/configs/configs.service.spec.ts test/src/modules/configs/notebook-options.spec.ts`
  - `node scripts/verify-core-json-redact.mjs`
- **验收标准**：
  - 所有单测全绿，既有 `configs.service.spec.ts` 零退化；
  - 任意管理端配置接口（含通用 `/options`）均无法读出 `token`/`webhookSecret` 明文，`PATCH /options/notebookOptions` 返回 `400`；
  - 保存 `seo` 等其他分组后，MongoDB 与 Redis `config_cache` 中 `notebookOptions` 密钥仍保持 `$${mx}$$` 密文；
  - 测试连接不落库、不发 `OPTION_UPDATE`、不跟随重定向且无明文泄漏。

---

### - [x] **A02 `[Main: Neon xhigh]`：Core 内网运行时配置接口与 `YozoraInternalGuard` 四重隔离防线**

- **目标**：向 `apps/web` 提供仅限 Docker 内网/本机回环调用的完整运行时配置端点 `GET /internal/notebook-config`，直接复用 `throttler.guard.ts` 既有 `isInternalRequest`，并叠加 `>= 32` 长度与底层 socket 私网/回环 IP 校验，配合 `@HttpCache.disable` 彻底隔离公网访问与缓存污染。
- **精确改动文件范围**：
  - `apps/core/src/common/guards/throttler.guard.ts`（直接导出既有 `isInternalRequest` 与 `FORWARDED_IP_HEADERS`，保持既有行为与 `throttler.guard.e2e-spec.ts` 100% 兼容，不新建多余 util 重写限流守卫）
  - `apps/core/src/common/guards/yozora-internal.guard.ts`（新建：复用 `isInternalRequest(req.headers)`，并补充：① `YOZORA_INTERNAL.key.length >= 32`；② 拒绝 `forwarded` 头；③ 读取底层 **`req.raw.socket.remoteAddress`**（严禁读受 `trustProxy: true` 影响的 `req.ip`），剥离 `::ffff:` 前缀后校验属于回环或 RFC1918/ULA 私网网段；任一不满足统一抛 `403 Forbidden`）
  - `apps/core/src/modules/option/controllers/notebook-internal.controller.ts`（新建：`@ApiController('internal')`，实现 `GET /notebook-config`，叠加 `@UseGuards(YozoraInternalGuard)`、`@HttpCache.disable`、`@HTTPDecorators.Bypass` 及 `Cache-Control: private, no-store, no-cache, must-revalidate` / `CDN-Cache-Control: no-store` / `Vary: x-yozora-internal-key`）
  - `apps/core/src/modules/option/option.module.ts`（注册 `NotebookInternalController`）
  - `apps/core/test/src/modules/option/notebook-internal.controller.spec.ts`（新建：覆盖有效内网请求（含 `127.0.0.1`、`::1`、`::ffff:127.0.0.1`、`::ffff:172.18.0.3`、`10.x`、`192.168.x`）返回完整 camelCase JSON 与 `Cache-Control: private, no-store, no-cache, must-revalidate` / `CDN-Cache-Control: no-store` / `Vary: x-yozora-internal-key` 响应头；缺头/错密钥/短密钥（`< 32`）/未配 `YOZORA_INTERNAL_KEY`/带任意转发头（含 `forwarded`）/公网 `socket.remoteAddress`（即使伪造 `req.ip`）一律返 `403`；断言 handler 上存在 `HTTP_CACHE_DISABLE` 元数据，因 `isTest` 下 `HttpCacheInterceptor` 本身不缓存）
- **必跑门禁命令**：
  - `pnpm typecheck:core`
  - `pnpm --filter @mx-space/core exec vitest run test/src/modules/option/notebook-internal.controller.spec.ts test/src/common/guards/throttler.guard.e2e-spec.ts`
  - `pnpm --filter @mx-space/core build`
- **验收标准**：
  - 内网接口四重防线全部通过单测，正确处理 `trustProxy: true` 下的底层 `socket.remoteAddress` 与 IPv4-mapped IPv6；
  - `throttler.guard.e2e-spec.ts` 零回归；
  - Core `tsdown` 生产构建零报错。

---

### - [x] **A03 `[Main: Neon xhigh]`：Web 跨 Chunk 运行时配置热加载、字段级 env 兜底、降级与 `OPTION_UPDATE` 热失效闭环**

- **目标**：将 `apps/web` 全站小本子数据源、媒体代理、Proxy 404 预检与 GitHub Webhook 统一接入 `globalThis[Symbol.for("yozora.notebook.store")]` 运行时配置缓存，严格保证 `KUONSHIN_LOCAL_DIR` 零 Core 请求、内网取配置带 `cache: "no-store"` + `redirect: "error"`，并打通 Core `OPTION_UPDATE (key: 'notebookOptions')` / `CONTENT_REFRESH` 秒级热失效闭环。
- **精确改动文件范围**：
  - `apps/web/lib/notebook-data.ts`（在既有 `NotebookGlobalStore` 中扩展 `configGeneration`、`coreConfigCache`、`coreConfigFailure`、`lastKnownCoreConfig`、`inFlightCoreConfig`，并在 `getStore()` 中全部使用 **`??=`** 补默认值防 HMR `NaN`；去掉无消费者的 `source` 枚举字段；实现 `resolveNotebookRuntimeConfig()`：① `KUONSHIN_LOCAL_DIR` 非空直接返回本地模式且 `ref`/`webhookSecret` 仅读 env、**零 Core 请求**；② 远端模式仅允许向 `MIX_SPACE_INTERNAL_API_URL` 或回环 `MIX_SPACE_API_URL` 发请求，请求必带 `cache: "no-store"`、`redirect: "error"`、`AbortSignal.timeout(2500)`；③ RSC 入口保持先 `await connection()` 再拉取配置与快照；④ 字段级 `Core > Env > Default` 合并 + 60s 成功 TTL / 5s 失败冷却 / `lastKnownCoreConfig` 故障兜底；导出 `invalidateNotebookConfigAndCache()` 与 `readNotebookSnapshotWithConfig()`；全程用 `performance.now()`）
  - `apps/web/app/api/notebook/media/[...path]/route.ts`（改用 `readNotebookSnapshotWithConfig()`，去除裸读 `process.env.KUONSHIN_GITHUB_TOKEN` 与同步 `getNotebookSource()`，保证白名单与上游下载使用同一代配置）
  - `apps/web/app/api/webhooks/notebook/route.ts`（改用 `await resolveNotebookRuntimeConfig()` 读取 `webhookSecret` 与 `ref`，去除裸读 env）
  - `apps/web/app/api/webhooks/mix-space/route.ts`（处理 `OPTION_UPDATE` 且 `payload.key === "notebookOptions"` 时调用 `invalidateNotebookConfigAndCache()` + `revalidateTag("notebook", { expire: 0 })`；处理 `CONTENT_REFRESH` 时同步调用 `invalidateNotebookConfigAndCache()`）
  - `apps/web/lib/webhook-events.ts`（将 `"notebook"` 纳入 `allTags`，保持 `OPTION.tags` 原有 `['blog:navigation', 'blog:links', 'i18n']` 不变以免误杀普通设置）
  - `scripts/verify-notebook.mjs`（补充断言：Core 覆盖 env、字段级部分覆盖与平滑回落、设 `KUONSHIN_LOCAL_DIR` 时即使有 `YOZORA_INTERNAL_KEY` 也**零 Core 请求**、内网请求显式传 `cache: "no-store"` 与 `redirect: "error"`、非内网非回环公网地址拒绝发送 `x-yozora-internal-key`、Core 宕机沿用 `lastKnownCoreConfig` 与 5s 后恢复、旧 `globalThis` store 缺少新字段时 `??=` 防 `NaN`、`invalidateNotebookConfigAndCache()` 跨 chunk 代际防旧请求回写、媒体代理与 GitHub Webhook 跟随热切换生效）
  - `scripts/verify-webhook.mjs`（同步更新第 92 行 `CONTENT_REFRESH` 断言数组补入 `'notebook'`，并新增 `OPTION_UPDATE (key: 'notebookOptions')` 触发 `invalidateNotebookConfigAndCache` + `notebook` 标签且不影响 `seo` 断言的用例）
- **必跑门禁命令**：
  - `pnpm typecheck`
  - `pnpm lint`
  - `node scripts/verify-notebook.mjs`
  - `node scripts/verify-notebook-v2.mjs`
  - `node scripts/verify-webhook.mjs`
  - `node scripts/verify-api-routing.mjs`
  - `pnpm verify`
- **验收标准**：
  - `pnpm typecheck`、`pnpm lint`、`pnpm verify` 与 `node scripts/verify-notebook-v2.mjs` 全量通过；
  - `apps/web/lib/notebook-data.ts` 保持无 `server-only`/`next/headers` 依赖且单文件 `≤ 1000` 行；
  - 绝不向非内网/非回环公网 URL 发送 `x-yozora-internal-key`；全程零 `Date.now()` prerender 警告。

---

### - [x] **A04 `[UI: Claude Opus 5.5 high]`：Admin 后台设置页「真的小本子」数据源与 Webhook 配置视图**

- **目标**：在 `apps/admin` 设置页新增独立的「真的小本子」分组（`#/setting?group=notebook`），按照 PRD 完整实现三态配置总览、数据源与 Webhook 两张卡片、机密字段只读脱敏 + 留空保秘/替换/待清空可撤销交互、密码学随机 Secret 一键生成与复制、Webhook 地址一键复制、内联测试连接诊断反馈以及页内保存栏。
- **精确改动文件范围**：
  - `apps/admin/src/api/options.ts`（新增 `NotebookOptionsView`、`UpdateNotebookOptionsPayload`、`TestNotebookConnectionPayload`、`TestNotebookConnectionResult` 类型及 `optionsApi.getNotebook()`、`updateNotebook()`、`testNotebookConnection()` 方法）
  - `apps/admin/src/views/setting/tabs/notebook.tsx`（新建独立设置页组件，严格 ≤ 1000 行：复用 `SettingsSection` / `SettingsRow`、Naive UI 组件与 UnoCSS `neutral-*`/`primary`/`dark:` 语义类；**仅使用页内保存栏**，绝不调用 `useLayout().setActions()`；实现 `empty`/`partial`/`configured` 如实状态总览、`repo`/`ref`/`token` 表单行、三态机密控件、内联「测试连接」与 12 类诊断条、Webhook 地址 `${webUrl}/api/webhooks/notebook` 一键复制、Web Crypto `getRandomValues(32)` 生成 64 位 hex Secret 与临时可见/复制态、保存后立即清零本地临时明文、未保存修改提示与重置）
  - `apps/admin/src/views/setting/components/SettingListPanel.tsx`（在左侧分组列表注册 `notebook` 项：标题「真的小本子」、描述「数据源、Webhook」、图标 `BookOpenIcon`）
  - `apps/admin/src/views/setting/index.tsx`（将 `notebook` 注册进 `staticGroupKeys`、`staticGroupTitles`、`staticComponentMap`）
- **稳定 `data-testid` 契约清单（供 `A05` E2E 直接复用，禁止随意改名）**：
  - 页面容器与状态：`notebook-settings-root`、`notebook-status-badge`、`notebook-updated-at`
  - 仓库与分支输入：`notebook-repo-input`、`notebook-ref-input`
  - GitHub PAT 三态：`notebook-token-status`、`notebook-token-masked`、`notebook-token-input`、`notebook-token-clear-btn`、`notebook-token-undo-clear-btn`
  - 测试连接：`notebook-test-btn`、`notebook-test-result`（附 `data-result-ok="true|false"` 与 `data-result-code="..."`）
  - Webhook 配置：`notebook-webhook-url`、`notebook-webhook-url-copy-btn`、`notebook-secret-status`、`notebook-secret-masked`、`notebook-secret-input`、`notebook-secret-generate-btn`、`notebook-secret-copy-btn`、`notebook-secret-clear-btn`、`notebook-secret-undo-clear-btn`
  - 页内保存栏：`notebook-save-bar`、`notebook-save-btn`、`notebook-reset-btn`
- **设计红线（交付 UI Worker 必守）**：
  - 严禁盒中盒嵌套卡片、硬编码独立色板或冗余营销口号；
  - 严禁调用 `setActions(...)` 避免与 `views/setting/index.tsx:125-147` 冲突；
  - 严禁将 `NInput` 的 `clearable` 绑定为服务端清空（服务端清空只能由显式「清空已保存密钥」按钮标记 `clearToken`/`clearWebhookSecret` 并在保存时提交）；
  - **交付前自查**：必须在真实浏览器中完成 **浅色/深色（`html.dark`）× 桌面（`1920×991`）/移动端（`375×812`）** 4 组截图自查并确认零水平溢出、零控制台报错。
- **必跑门禁命令**：
  - `pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0`（对照基线确认零新增报错）
  - `pnpm --filter mx-admin lint`（跑完必查 `git status` / `git diff`，绝不混入范围外文件改写）
  - `pnpm --filter mx-admin build`
- **验收标准**：
  - Admin 类型检查无新增报错、Biome lint 干净、Vite 生产构建零报错；
  - 新增组件单文件 `≤ 1000` 行，完整兑现上述 `data-testid` 契约；
  - 无任何明文密钥残留于本地状态或控制台日志；4 组双主题双视口实机截图自查通过。

---

### - [x] **A05 `[Main: Neon xhigh]`：全链路热更新与安全 E2E 验收、真机双主题多视口核验、纯净构建与文档收官**

- **目标**：以零污染日常库的隔离策略编写并跑通 Admin UI 与 Standalone 热更新端到端回归，完成双主题多视口真机复核与纯净三端构建，并同步更新 `DEPLOY.md`（7 项清单）、`admin-data-sources.md`、`.env.example` 与 `AGENTS.md`。
- **隔离测试策略（红线）**：
  - **本工作区一律使用仓库既有 `--test` 隔离栈**（`node scripts/dev.mjs --test --with-admin`，端口 Mongo `27029` / Redis `6391` / Core `2533` / Web `2523` / Admin `9529`，数据目录 `<工作区>/.local/verification`，库名 `sinpersonalspace-verify`），**严禁设置 `MIX_SPACE_DATA_ROOT`，严禁在本工作区运行不带 `--test` 的 dev**；
  - **Admin E2E（`scripts/e2e/admin-notebook-settings.mjs`）单一夹具方案**：Core 地址读环境变量（默认 `http://127.0.0.1:2533`），**所有 Core 请求（含登录检查、`/options/url`、`/options/notebook`、`POST /options/notebook/test` 等）均在浏览器 `Fetch.enable` 层由夹具应答**，任何未命中夹具的请求直接判失败并记入 `leaked`，**绝不读任何 `publish.json`**、绝不触碰真实数据库；
  - 真实加密落库/Redis 回写由 `A01` 内存 MongoDB 单测证明，Web 跨 chunk 热失效与回落由 `A03` `verify-notebook.mjs`/`verify-webhook.mjs` 及下方 `notebook-remote-standalone.mjs` 证明。
- **精确改动文件范围**：
  - `scripts/e2e/admin-notebook-settings.mjs`（新建：基于 `A04` 约定的 `data-testid`，覆盖 `empty` → 保存配置 → `configured` 脱敏展示 → 留空保秘修改 `ref` → 一键生成 64 位 Webhook Secret & 复制 → 显式标记待清空/撤销/保存清空 → 测试连接成功与 `missing_token`/`auth_failed`/`redirect_blocked`/`not_found` 诊断条 → Webhook URL 拼接与复制；分别在桌面 `1920×991` 和移动 `375×812`、浅色与 `html.dark` 暗色下截图，断言零水平溢出、零控制台报错、页面 DOM 与响应零明文回显、`leaked === []`）
  - `scripts/e2e/notebook-remote-standalone.mjs`（扩展生产 standalone 热更新回归：起独立 Mock Core 内网配置端点 + Mock GitHub 双仓库 V1/V2，验证：① 初始仅 `web.env` 兜底工作；② 切换 Core 配置至新仓库/新 PAT/新 Webhook Secret 并向 `/api/webhooks/mix-space` 发送签名 `OPTION_UPDATE (key: 'notebookOptions')` → **免重启进程**立即在 Proxy 404 预检、`/notebook` RSC、`/notebook/feed.xml`、`/api/notebook/media/[...path]` 与 `/api/webhooks/notebook` 全链路热切换；③ 模拟 Core 短暂 503 中断保持 `lastKnownCoreConfig` 零报错，5s 后恢复同步）
  - `package.json`（将 `node scripts/e2e/admin-notebook-settings.mjs` 纳入 `"e2e"`）
  - `docs/shin-notebook/DEPLOY.md`（逐项落实以下 **7 点同步更新**）：
    1. 顶部状态表更新线上 PAT 为永不过期单仓只读 `yozora-notebook-readonly-perm`（`No expiration`），注明旧 90 天 PAT `yozora-notebook-readonly` 已吊销；
    2. 补充从 `web.env` 平滑迁移到后台配置的完整操作步骤（后台填写 → 测试连接 → 前台核对 → 说明 `web.env` 留作兜底 vs 清理的选择）；
    3. 补充 Webhook Secret 轮换顺序与中间窗口说明（后台保存后立即同步修改 GitHub Webhook Secret；窗口期内 push 401 可在 GitHub Recent Deliveries 一键 Redeliver，最坏 1 小时缓存过期自动刷新）；
    4. 补充回滚步骤（后台显式清空已保存密钥并保存即可秒级回落 `web.env`）；
    5. 补充容器前提与排查方法（`yozora-web` 必须挂 `core_mx-space` 网络且配 `YOZORA_INTERNAL_KEY` + `MIX_SPACE_INTERNAL_API_URL`，缺少任何一项会静默回落 `web.env`，写明如何从容器日志识别当前走 Core 还是降级/回落）；
    6. 补充 `YOZORA_INTERNAL_KEY` 权限升级说明（OpenResty 与 Core 同在 Docker 网桥内，真正防线是 `YOZORA_INTERNAL_KEY` + 拒绝转发头，密钥按高敏唯一凭据保管——已从“仅跳过限流”升级为“内网可读小本子 PAT/Secret 明文”，明确轮换与权限控制注意事项，并附注云函数 `config.get` 仅站长可写、严禁在公开云函数透出 `notebookOptions`）；
    7. 更新 `DEPLOY.md` 第 6.3 节排查表中旧的「重签 PAT 改 `web.env` 重建容器」条目为后台操作。
  - `docs/admin-data-sources.md`（补充 `options.notebookOptions` 条目与 `OPTION_UPDATE` 秒级生效说明）
  - `.env.example`（补充注释说明 `KUONSHIN_GITHUB_*` 与 `NOTEBOOK_WEBHOOK_SECRET` 现为后台配置的兜底环境变量）
  - `AGENTS.md`（按项目规范补充本轮变更摘要）
- **必跑验证命令（严格错开 dev 与 build，验完关闭全部自启进程与浏览器）**：
  1. 先查隔离栈端口，用 `node scripts/e2e/notebook-fixture.mjs <绝对临时目录>` 生成独立小本子夹具（不依赖 `../KuonShin`），以绝对路径 `KUONSHIN_LOCAL_DIR=<绝对临时目录>` 启动隔离栈 `node scripts/dev.mjs --test --with-admin`，运行隔离栈 E2E：
     - `node scripts/dev.mjs --test --check`
     - `WEB_URL=http://127.0.0.1:2523 ADMIN_URL=http://127.0.0.1:9529 CORE_URL=http://127.0.0.1:2533 node scripts/e2e/admin-notebook-settings.mjs`
     - `WEB_URL=http://127.0.0.1:2523 ADMIN_URL=http://127.0.0.1:9529 node scripts/e2e/notebook.mjs`
     - 复核桌面/移动 × 浅色/暗色 4 张实机渲染截图；
     - *说明*：`admin-i18n.mjs`、`dev-issues.mjs` 依赖主目录日常栈与 `.local/publish.json`，移出本工作区必跑清单，**合回主目录后在日常栈补跑**；
  2. **彻底关闭隔离栈 dev 服务与无头浏览器**，在纯净无 `KUONSHIN_*` 环境变量下执行全量静态门禁、Core 测试与三端生产构建：
     - `pnpm typecheck`
     - `pnpm typecheck:core`
     - `pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0`
     - `pnpm lint`
     - `pnpm --filter mx-admin lint`（核对 `git status` 无范围外改写）
     - `pnpm --filter @mx-space/core exec vitest run`
     - `pnpm verify`
     - `node scripts/verify-notebook-v2.mjs`
     - `pnpm --filter @mx-space/core build`
     - `pnpm --filter mx-admin build`
     - 仅启动隔离栈 Core（`node scripts/dev.mjs --test --core-only`），执行 `MIX_SPACE_API_URL=http://127.0.0.1:2533 pnpm build`；
  3. 保持隔离栈 Core 在线，基于新产物跑通生产 Standalone 跨 chunk 热更新回归：
     - `MIX_SPACE_API_URL=http://127.0.0.1:2533 node scripts/e2e/notebook-remote-standalone.mjs`
  4. **释放全部自启进程与浏览器**并清理临时夹具目录，`node scripts/dev.mjs --test --check` 确认无残留进程，核对所有修改单文件 `≤ 1000` 行。
- **验收标准**：
  - 上述所有单测、E2E、双主题多视口实机截图与三端生产构建 100% 通过；
  - 实测验证「免重启 Standalone 进程热切换 GitHub 仓库 + PAT + Webhook Secret」穿透 Proxy / RSC / RSS / Media Proxy / Webhook 全部 chunk；
  - 零日常库写污染、零残留后台进程与无头浏览器、零 `packages/api-client` 改动，未触碰 `main` 或 VPS。
