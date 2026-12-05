# 「真的小本子」后台数据源配置页技术方案（ADMIN_SETTINGS_TECHSTACK · 修订稿 v2）

> **文档状态**：Step 1a 定稿（经 Advisor Checkpoint (a) Round 2 复审并补齐全部 P1/P2）  
> **查证说明**：以下所有文件路径、类/函数名、拦截器行为、环境变量与已知隐患均基于本工作区真实源码逐行核验，零臆造。  
> **关联文档**：[ADMIN_SETTINGS_PRD.md](./ADMIN_SETTINGS_PRD.md) · [ADMIN_SETTINGS_TASKS.md](./ADMIN_SETTINGS_TASKS.md) · [TechStack.md](./TechStack.md)

---

## 1. 现有架构实读摸底与关键隐患发现

### 1.1 跨包真实依赖与改动范围

| 模块 | 实读现状 | 本次改动定位 |
| --- | --- | --- |
| `apps/core` | NestJS 11 + Fastify 5（`fastify.adapter.ts:22` 启用 `trustProxy: true`）+ Typegoose/MongoDB + Redis；配置存于 `options` 集合（`OptionModel`）与 Redis `config_cache`，由 `ConfigsService` 统一读写；`BaseOptionController` 挂载 `/options`、`/config`（生产前缀 `/api/v2`）；已配置 `YOZORA_INTERNAL.key`（生产/本地均为 64 位 hex）与 `BusinessEvents.OPTION_UPDATE` | **核心改动**：新增 `notebookOptions` Schema、在共享 `ConfigsService.patch()` / `setConfig()` 根治加密回写、新增 `NotebookOptionController`（管理端脱敏读写 + 测试连接）与 `NotebookInternalController`（内网运行时配置端点 + `YozoraInternalGuard`） |
| `packages/api-client` | 无 `options`/`config` 控制器；`apps/admin` 用自有 `~/utils/request`，`apps/web` 用独立 `fetch` | **零改动**（不扩 SDK 表面积） |
| `apps/admin` | Vue 3.5 TSX + Naive UI 2.43 + UnoCSS（`presetWind4`，`html.dark` 切暗色）+ `vue-sonner`；设置页采用 `MasterDetailLayout` + `SettingListPanel` + `SettingsDetailPanel` / `SettingsSection` / `SettingsRow`；`views/setting/index.tsx:125-147` 在非 system group 时执行 `setActions(null)` | **UI 改动（交由 `Claude Opus 5.5 high`）**：新增 `#/setting?group=notebook` 独立静态分组、`TabNotebook` 视图（仅用页内保存栏）与 `apps/admin/src/api/options.ts` 对应方法 |
| `apps/web` | Next.js 16.4 (`cacheComponents: true`, `standalone`)；`proxy.ts`、RSC、`/api/notebook/media/[...path]`、`/api/webhooks/notebook`、`/api/webhooks/mix-space` 在 standalone/Turbopack 下可能分属不同 chunk，已通过 `globalThis[Symbol.for("yozora.notebook.store")]` 共享索引快照 | **热加载改造**：将运行时配置缓存与失效代际并入同一 `globalThis` store（所有新字段用 `??=` 补默认）；统一所有读 env 点走异步配置解析器；`/api/webhooks/mix-space` 接收 `OPTION_UPDATE (key: 'notebookOptions')` 与 `CONTENT_REFRESH` 执行原子失效 |

### 1.2 实读挖出的 4 个 P0 级暗坑（方案全部根治）

1. **暗坑 A：`ConfigsService` 历史明文回显策略会直接破坏脱敏红线**  
   - 现状（`apps/core/src/modules/configs/configs.service.ts:136-153`、`base.option.controller.ts:17-54`）：`getConfigForResponse()`、`getForResponse(key)` 与 `PATCH /options/:key` 为适配 S3 等旧表单直接返回解密后的明文。
   - **根治**：
     - 通用 `GET /options` 与 `GET /options/:key` 对 `notebookOptions` 复用现有 `configs.encrypt.util.ts:289` 的 `sanitizeConfigForResponse(config.notebookOptions, 'notebookOptions')`（把加密字段置空 `""`，保持 `IConfig` 形状纯正，不塞异形 DTO）；
     - 通用 `PATCH /options/notebookOptions` 直接拒绝（HTTP `400`，`ErrorCodeEnum.InvalidParameter`，提示改用 `PATCH /options/notebook`），收口单一写入口；
     - 专属 `GET /options/notebook` 与 `PATCH /options/notebook` 统一返回脱敏视图 `NotebookOptionsPublicView`，管理端任何接口均绝不回传明文。
2. **暗坑 B：共享 `ConfigsService.patch()` / `setConfig()` 会把未改动加密字段以明文写回 MongoDB 与 Redis**  
   - 现状（`configs.service.ts:56-59, 159-181`）：`patch()` 调 `const config = await this.getConfig()`（已执行 `decryptObject()` 变成全明文！）与 `data` merge 后写入 MongoDB，随后 `mergedFullConfig = Object.assign({}, config, { [key]: newData })` 直接写入 Redis `config_cache`！不仅修改 `notebookOptions` 的非密钥字段会回写明文，**保存 `seo` 等任何其他分组同样会把整份已解密的 `notebookOptions` 密钥明文写回 Redis**！
   - **根治（共享路径一次根治）**：
     - `setConfig(config)` 写 Redis 前对 `cloneDeep(config)` 调用幂等 `encryptObject()`（`EncryptUtil.encryptString` 已带 `$${mx}$$` 前缀不会二次加密）；
     - `patch(key, data)` 写 MongoDB 前对 `merged` 调用 `encryptObject(merged, key)`；
     - `patchNotebookOptions()` 只负责三态合并与校验，然后直接调用修好的 `this.patch('notebookOptions', nextPartial)`，不再自建写库/刷缓存/发事件路径（实测 `EventBusEvents.ConfigChanged` 全仓无监听者，且 `newData` 经 `encryptObject` 后已是密文，无需另发一套）。
3. **暗坑 C：`HttpCacheInterceptor` 会缓存未设 `req.isAuthenticated` 的 `GET` 接口**  
   - 现状（`apps/core/src/common/interceptors/cache.interceptor.ts:51-58`）：任何 `GET` 路由若未触发 `AuthGuard` 将 `request.isAuthenticated` 置 `true`，`HttpCacheInterceptor` 会把响应写入 Redis 公开缓存并附加 `cdn-cache-control` / `s-maxage` 头。
   - **根治**：内网接口 `GET /internal/notebook-config` 同时叠加 **`@HttpCache.disable`** + **`@HTTPDecorators.Bypass`** + 显式响应头 `Cache-Control: private, no-store, no-cache, must-revalidate`、`CDN-Cache-Control: no-store`、`Vary: x-yozora-internal-key`。
4. **暗坑 D：现有 `apps/web` 有 3 处散落直读 `process.env.KUONSHIN_*` / `NOTEBOOK_WEBHOOK_SECRET`**  
   - 位置：`apps/web/lib/notebook-data.ts:134-140, 205`、`apps/web/app/api/notebook/media/[...path]/route.ts:390, 618`、`apps/web/app/api/webhooks/notebook/route.ts:17, 66`。
   - **根治**：全部收口至 `apps/web/lib/notebook-data.ts` 导出的统一异步配置解析器 `resolveNotebookRuntimeConfig()`，媒体代理与索引读取在同一请求内使用同一代配置快照，避免热切换瞬间 `index.json` 与资产下载配置错配。

---

## 2. 数据模型与校验契约（`apps/core`）

### 2.1 MongoDB 存储结构（复用 `options` 集合）

沿用现有 `OptionModel`（collection: `options`），文档键 `name: "notebookOptions"`，字段结构如下：

```ts
// apps/core/src/modules/configs/configs.schema.ts
export const NOTEBOOK_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
export const NOTEBOOK_REF_RE = /^[A-Za-z0-9._/-]+$/
export const NOTEBOOK_SECRET_FORBIDDEN_RE = /[\s\u0000-\u001F\u007F]/

export const NotebookOptionsSchema = section(
  '真的小本子',
  {
    repo: field.plain(z.string().trim().optional(), 'GitHub 仓库'),
    ref: field.plain(z.string().trim().optional(), '分支'),
    token: field.password(z.string().trim().optional(), 'GitHub PAT'),
    webhookSecret: field.password(z.string().trim().optional(), 'Webhook Secret'),
    updatedAt: field.plain(z.string().optional(), '更新时间'),
  },
  // 隐藏于通用 FormDSL（SectionFields），由后台独立 TabNotebook 专属渲染，杜绝通用密码回显框误用
  { 'ui:options': { type: 'hidden' } },
)
```

- **默认值（`configs.default.ts`）**：
  ```ts
  notebookOptions: {
    repo: '',
    ref: '',
    token: '',
    webhookSecret: '',
    updatedAt: '',
  }
  ```
- **持久化加密**：`token` 与 `webhookSecret` 标记 `encrypt: true`，经共享 `patch()` + `setConfig()` 始终以 `$${mx}$$` 前缀密文存储于 MongoDB 和 Redis `config_cache`。

### 2.2 精确字段校验规则

| 字段 | 校验逻辑（空串 `""` 允许用于清空非机密项） |
| --- | --- |
| `repo` | `trim()`；若非空须匹配 `NOTEBOOK_REPO_RE`，拆成 `[owner, name]` 后两者均不可为 `.` 或 `..` 且总长 `<= 200` |
| `ref` | `trim()`；若非空须匹配 `NOTEBOOK_REF_RE`，长度 `1..128`，不能以 `/` 开头或结尾，不能含 `..` 或 `//` |
| `token` | `trim()`；更新时若非空，长度 `1..512` 且不匹配 `NOTEBOOK_SECRET_FORBIDDEN_RE`；与 `clearToken: true` 互斥（同时传返 `422`） |
| `webhookSecret` | `trim()`；更新时若非空，长度 `16..256` 且不匹配 `NOTEBOOK_SECRET_FORBIDDEN_RE`；与 `clearWebhookSecret: true` 互斥（同时传返 `422`） |

### 2.3 脱敏算法（`maskSecret` 纯函数）

```ts
// apps/core/src/modules/configs/notebook-config.util.ts
const KNOWN_TOKEN_PREFIXES = ['github_pat_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'] as const

export function maskSecret(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (!value) return ''
  // 短密钥全掩码，绝不暴露首尾字符
  if (value.length < 12) return '••••••••'
  const prefix = KNOWN_TOKEN_PREFIXES.find((p) => value.startsWith(p))
  if (prefix && value.length >= prefix.length + 6) {
    return `${prefix}••••${value.slice(-4)}`
  }
  return `${value.slice(0, 4)}••••${value.slice(-4)}`
}
```

### 2.4 管理端脱敏公开视图（`NotebookOptionsPublicView`）

仅用于专属端点 `GET /options/notebook` 与 `PATCH /options/notebook`，不污染 `IConfig`：

```ts
export type NotebookConfigStatus = 'empty' | 'partial' | 'configured'

export interface NotebookOptionsPublicView {
  repo: string
  ref: string
  tokenConfigured: boolean
  tokenMasked: string
  webhookSecretConfigured: boolean
  webhookSecretMasked: string
  status: NotebookConfigStatus
  updatedAt: string | null
}
```

状态推导规则：
- `configured`：`Boolean(repo && token)`
- `empty`：`!repo && !ref && !token && !webhookSecret`
- `partial`：其余情况

---

## 3. 完整 API 契约

> 路径注：开发环境无前缀，生产环境由 `@ApiController` 自动加 `/api/v2`。

### 3.1 管理端接口（`NotebookOptionController`）

挂载：`@OptionController('Notebook', 'notebook')`（即 `/options/notebook` 与 `/config/notebook`，内置 `@Auth()` 站长鉴权），在 `OptionModule` 中注册于 `BaseOptionController` 之前，所有端点标注 `@HttpCache.disable`。

#### ① `GET /options/notebook` — 读取脱敏配置
- **权限**：`@Auth()`（仅 Owner Session 或 Owner API Key）
- **响应 `200`**：返回 `NotebookOptionsPublicView`（经标准拦截器转 snake_case，Admin `request.ts` 自动还原为 camelCase）。**物理不含 `token` / `webhookSecret` 明文字段**。

#### ② `PATCH /options/notebook` — 三态更新并触发热失效
- **权限**：`@Auth()`
- **请求体（`UpdateNotebookOptionsDto`，camelCase/snake_case 均经 `camelcaseKeys` 兼容）**：
  ```json
  {
    "repo": "sin6626/KuonShin",
    "ref": "main",
    "token": "github_pat_...",
    "clearToken": false,
    "webhookSecret": "64-hex...",
    "clearWebhookSecret": false
  }
  ```
- **三态规则**：
  - `repo` / `ref`：不传保持原值；传 `""` 显式清空（回落 env / 默认 `main`）；传非空经校验后覆盖；
  - `token` / `webhookSecret`：
    - `clear* === true` 且未传非空对应密钥 → 显式置空 `""`；
    - 传非空字符串且 `clear* !== true` → 校验后覆盖；
    - 未传或 `""` 且 `clear* !== true` → 保留原密钥不变；
    - 同时传非空字符串与 `clear* === true` → 抛出 `BizException(ErrorCodeEnum.ConfigValidationFailed)`（HTTP `422`）。
- **副作用**（复用共享 `ConfigsService.patch('notebookOptions', next)`）：
  1. 对合并后的 `notebookOptions` 加密写入 MongoDB `options`，并通过修复后的 `setConfig()` 全量密文刷新 Redis `config_cache`；
  2. 自动触发 `BusinessEvents.OPTION_UPDATE`，载荷严格仅为 `{ id: string, key: 'notebookOptions' }`（`scope: EventScope.TO_SYSTEM`），绝不含配置值；
  3. 因修复后的 `patch()` 返回密文态，`patchNotebookOptions()` 在写入完成后重新调用 `await this.get('notebookOptions')` 取解密值，再经 `toPublicNotebookOptions()` 生成脱敏视图返回，避免对 `$${mx}$$` 密文打码。
- **响应 `200`**：最新 `NotebookOptionsPublicView`。

#### ③ `POST /options/notebook/test` — 服务端连通性校验（不落库）
- **权限**：`@Auth()`（`throttler.guard.ts:36` 对已登录 `req.user` 默认跳过，仅依赖站长鉴权，不贴无效的 `@Throttle` 假限流）
- **请求体（`TestNotebookConnectionDto`）**：
  ```json
  {
    "repo": "sin6626/KuonShin",
    "ref": "main",
    "token": "",
    "clearToken": false
  }
  ```
  - 解析顺序：`repo` = 请求非空值 || 已保存 `repo`；`ref` = 请求非空值 || 已保存 `ref` || `"main"`；`token` = 若 `clearToken === true` 则仅用请求非空值（不回退旧值），否则 请求非空值 || 已保存解密 `token`。
- **上游请求安全约束**：
  - 目标 URL 硬编码主机为 `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/notebook/index.json?ref=${encodeURIComponent(ref)}`；
  - `redirect: 'manual'`（绝不跟随任何 3xx 重定向，防 SSRF 与 `Authorization` 跨站泄漏；遇到 `status >= 300 && status < 400` 立即 `response.body?.cancel()` 并确定性返回 `redirect_blocked`）；
  - `cache: 'no-store'`、`signal: AbortSignal.timeout(8000)`；
  - 流式读体上限 **`2 MiB`**（超限立即中止返回 `invalid_schema`）；
  - **浅校验边界**：Core 只做连通性与结构浅校验（根节点为对象、`version === 1`、`Array.isArray(entries)`、`typeof generatedAt === 'string'`、若存在 `profile.name` 则为非空字符串），完整严格 Schema 校验仍以 `apps/web/lib/notebook.ts` 的 `parseNotebookIndex()` 为唯一真相源，避免双份 454 行解析器漂移。
- **响应 `200`**（结构化诊断，避免把业务连通性失败变成 500）：
  - 成功：
    ```json
    {
      "ok": true,
      "repo": "sin6626/KuonShin",
      "ref": "main",
      "entryCount": 12,
      "authorName": "久遠真",
      "generatedAt": "2026-12-04T12:00:00+08:00",
      "latencyMs": 318
    }
    ```
  - 失败（12 类脱敏诊断码）：
    ```json
    {
      "ok": false,
      "code": "auth_failed",
      "message": "GitHub PAT 无效或已过期，请检查或重新生成",
      "latencyMs": 210
    }
    ```
    - `missing_repo`：「请先填写 GitHub 仓库（格式：owner/repo）」
    - `invalid_repo`：「仓库格式无效，应为 owner/repo」
    - `invalid_ref`：「分支名格式无效」
    - `missing_token`：「后台未保存 GitHub PAT，此处无法直接测试；若前台已通过 web.env 配置兜底，前台页面仍可能正常」
    - `auth_failed`（401）：「GitHub PAT 无效或已过期，请检查或重新生成」
    - `permission_denied`（403）：「GitHub PAT 权限不足或触发限流（需单仓 Contents: Read-only）」
    - `not_found`（404）：「未找到仓库、分支或 notebook/index.json 文件（私有仓无权访问也会返回 404）」
    - `redirect_blocked`（3xx）：「GitHub 返回了重定向响应，仓库可能已改名或迁移，请核对最新 owner/repo」
    - `timeout`：「连接 GitHub API 超时（8 秒），请稍后重试」
    - `network_error`：「无法连接到 GitHub API，请检查服务器网络」
    - `invalid_json`：「远端 notebook/index.json 不是合法 JSON」
    - `invalid_schema`：「已读取 notebook/index.json，但基础结构不符合 v1 规范（或文件超过 2 MiB）」

#### ④ 通用接口防旁路收口（`BaseOptionController` & `ConfigsService`）
- `GET /options` → `ConfigsService.getConfigForResponse()` 对 `notebookOptions` 调 `sanitizeConfigForResponse(config.notebookOptions, 'notebookOptions')`（`token`、`webhookSecret` 置为 `""`），其余历史分组维持既有回显行为不变；
- `GET /options/notebookOptions` → `ConfigsService.getForResponse('notebookOptions')` 同上走 `sanitizeConfigForResponse`（返回 `{ data: { repo, ref, token: '', webhookSecret: '', updatedAt } }`）；
- `PATCH /options/notebookOptions` → 在 `BaseOptionController.patch` 显式拦截 `key === 'notebookOptions'`，抛出 `BizException(ErrorCodeEnum.InvalidParameter, '请使用 PATCH /options/notebook 更新小本子配置')`（HTTP `400`），收口单一写入口。

### 3.2 内网运行时配置接口（`NotebookInternalController`）

供 `apps/web` 服务端拉取完整运行时配置（含解密后 `token` 与 `webhookSecret`）。

- **路由**：`GET /internal/notebook-config`（生产 `/api/v2/internal/notebook-config`）
- **装饰器**：
  - `@UseGuards(YozoraInternalGuard)`
  - `@HttpCache.disable`
  - `@HTTPDecorators.Bypass`（跳过 `JSONTransformInterceptor` 与 `ResponseInterceptor`，直接输出精确 camelCase JSON）
- **响应头（显式设置）**：
  - `Cache-Control: private, no-store, no-cache, must-revalidate`
  - `CDN-Cache-Control: no-store`
  - `Vary: x-yozora-internal-key`
- **成功响应 `200`**：
  ```json
  {
    "repo": "sin6626/KuonShin",
    "ref": "main",
    "token": "github_pat_...",
    "webhookSecret": "64-hex...",
    "updatedAt": "2026-12-05T15:00:00.000Z"
  }
  ```
- **鉴权失败响应**：统一返回 `403 Forbidden`（不区分具体原因，防探测）。

---

## 4. 热失效通知链路与跨 Chunk 共享一致性

### 4.1 端到端热更新时序

```text
管理员 (apps/admin #/setting?group=notebook)
  │  1. PATCH /options/notebook (支持留空保秘/替换/显式清空)
  ▼
apps/core (NotebookOptionController → ConfigsService.patchNotebookOptions → patch)
  │  2. 密文写 MongoDB options(notebookOptions) + 全量密文刷新 Redis config_cache
  │  3. emit BusinessEvents.OPTION_UPDATE { id, key: "notebookOptions" } (无密钥)
  ▼
apps/core (WebhookService)
  │  4. cleanCatch() 清 Core HTTP 缓存
  │  5. 命中已登记的 OPTION_UPDATE Webhook → HMAC-SHA256 签名 POST
  ▼
apps/web (POST /api/webhooks/mix-space)
  │  6. 验签 x-webhook-signature256 (timingSafeEqual)
  │  7. 识别 OPTION_UPDATE && payload.key === "notebookOptions"（或 CONTENT_REFRESH）
  │  8. 调用 invalidateNotebookConfigAndCache() + revalidateTag("notebook", { expire: 0 })
  ▼
globalThis[Symbol.for("yozora.notebook.store")]  ← 单进程唯一真相源（穿透 Turbopack/Standalone 多 chunk）
  ├─ configGeneration += 1, coreConfigCache = null, coreConfigFailure = null, inFlightCoreConfig = null
  ├─ generation += 1, local = null, remote = null, remoteFailure = null, inFlight = null
  └─ 立即同步生效于：
       ├─ proxy.ts (404 预检)
       ├─ /[locale]/notebook (RSC)
       ├─ /notebook/feed.xml (RSS)
       ├─ /api/notebook/media/[...path] (图片代理 + PAT 透传)
       └─ /api/webhooks/notebook (GitHub push 验签 secret 与 ref)
```

### 4.2 `globalThis` 共享 Store 扩展设计（`apps/web/lib/notebook-data.ts`）

继续沿用且仅保留唯一的 `const STORE_KEY = Symbol.for("yozora.notebook.store")`，把运行时配置缓存与代际号直接纳入同一对象：

```ts
export type ResolvedNotebookRuntimeConfig =
  | {
      mode: "local";
      dir: string;
      ref: string;
      webhookSecret: string;
    }
  | {
      mode: "github";
      repo: string;
      ref: string;
      token: string;
      webhookSecret: string;
    };

type CoreNotebookConfigRaw = {
  repo: string;
  ref: string;
  token: string;
  webhookSecret: string;
  updatedAt: string;
};

type NotebookGlobalStore = {
  // 既有索引缓存字段
  generation: number;
  local: LocalSnapshotCache | null;
  remote: RemoteSnapshotCache | null;
  remoteFailure: RemoteFailureCache | null;
  inFlight: InFlightRemote | null;
  tokenSecret?: Buffer;

  // 新增运行时配置缓存字段（全部计时使用 performance.now()，绝不用 Date.now()）
  configGeneration?: number;
  coreConfigCache?: { value: CoreNotebookConfigRaw; expiresAt: number } | null;
  coreConfigFailure?: { expiresAt: number } | null;
  lastKnownCoreConfig?: CoreNotebookConfigRaw | null;
  inFlightCoreConfig?: { generation: number; promise: Promise<CoreNotebookConfigRaw | null> } | null;
};
```

关键一致性保障：
1. **HMR 兼容初始化（防 `undefined + 1 === NaN`）**：`getStore()` 返回前，对全部新增字段用 `??=` 补默认值（`store.configGeneration ??= 0`、`store.coreConfigCache ??= null`、`store.coreConfigFailure ??= null`、`store.lastKnownCoreConfig ??= null`、`store.inFlightCoreConfig ??= null`），与现有 `tokenSecret` 模式保持一致，防止长跑 `next dev` HMR 复用旧 `globalThis` store 时出现 `NaN`。
2. **双方法职责分明**：
   - `invalidateNotebookCache()`：仅递增 `generation` 并清索引缓存（供 `POST /api/webhooks/notebook` GitHub push 推送时调用，不浪费额外 Core 配置查询）；
   - `invalidateNotebookConfigAndCache()`：同时递增 `configGeneration`、清空 `coreConfigCache`/`coreConfigFailure`/`inFlightCoreConfig`（保留 `lastKnownCoreConfig` 仅作 Core 宕机应急，并在下次成功拉取后立即覆写）、再调用 `invalidateNotebookCache()`（供 `POST /api/webhooks/mix-space` 在 `OPTION_UPDATE (key === 'notebookOptions')` 和 `CONTENT_REFRESH` 时调用）。
3. **代际防覆盖（Stale-Write Guard）**：在途的 `inFlightCoreConfig` 返回时，若 `store.configGeneration !== startConfigGen`，直接丢弃结果不写回 `coreConfigCache` / `lastKnownCoreConfig`，防止保存前发出的慢请求覆写最新配置。
4. **单次请求快照一致**：`readNotebookSnapshotWithConfig()` 在一次调用中先解析配置再读快照并一并返回 `{ snapshot, config }`，使 `/api/notebook/media/[...path]` 查白名单与下载上游资产使用同一代 `{ repo, ref, token }`。
5. **不引入 `server-only` 污染 `proxy.ts`**：`apps/web/lib/notebook-data.ts` 保持零 `server-only` / `next/headers` 导入，使 `proxy.ts` 与 `scripts/verify-notebook.mjs` 均能直接无痛加载。

### 4.3 `POST /api/webhooks/mix-space` 精准分流（同步维护 `verify-webhook.mjs`）

- 当 `event === "OPTION_UPDATE"`：
  - 若 `payload.key === "notebookOptions"`：调用 `invalidateNotebookConfigAndCache()` 并仅对 `["notebook"]` 执行 `revalidateTag("notebook", { expire: 0 })`（不误杀主站 `blog:navigation` / `i18n` 缓存；同时 `seo` 等其他 key 的既有断言 `['blog:navigation', 'blog:links', 'i18n']` 100% 不受影响）。
- 当 `event === "CONTENT_REFRESH"`：
  - 在 `apps/web/lib/webhook-events.ts` 将 `"notebook"` 纳入 `allTags`（**同步更新 `scripts/verify-webhook.mjs:92` 的预期排序数组，补入 `'notebook'`**），并在 `mix-space/route.ts` 同步调用 `invalidateNotebookConfigAndCache()`。
  - 说明：当前 `notebook-data.ts` 已走 `globalThis` 进程缓存（无 `cacheTag("notebook")` 消费者），实际热失效由 `invalidateNotebookConfigAndCache()` 完成；保留 `revalidateTag("notebook", { expire: 0 })` 与 `apps/web/app/api/webhooks/notebook/route.ts:77` 对称并兼容未来扩展。

---

## 5. 缓存与故障降级策略

### 5.1 缓存时间参数

| 缓存层 | 成功 TTL | 失败冷却 | 超时预算 | 主动失效触发 |
| --- | --- | --- | --- | --- |
| Core 运行时配置（`coreConfigCache`） | **`60s`**（与 `proxy.ts` `enabledLocales()` 对齐） | **`5s`** | **`2500ms`** | `OPTION_UPDATE (notebookOptions)`、`CONTENT_REFRESH` |
| 远端 `index.json`（`remote`） | `3600s`（既有不变） | `3s`（既有不变） | `5000ms`（既有不变） | GitHub Webhook、`OPTION_UPDATE (notebookOptions)`、`CONTENT_REFRESH` |
| `/tmp/notebook-media` 磁盘缓存 | `64 MiB` LRU 内容寻址（既有不变） | — | `15000ms`（既有不变） | 内容哈希变化自动换键 |

### 5.2 Core 内网拉取与降级状态机

```text
resolveNotebookRuntimeConfig():
  1. 若 process.env.KUONSHIN_LOCAL_DIR?.trim() 非空（最高优先级，彻底隔离）：
     → 直接返回 {
         mode: "local",
         dir: path.resolve(localDir),
         ref: process.env.KUONSHIN_GITHUB_REF?.trim() || "main",
         webhookSecret: process.env.NOTEBOOK_WEBHOOK_SECRET?.trim() || "",
       }
     → 一次 Core 请求都不发（避免 pnpm dev 自带 YOZORA_INTERNAL_KEY 时本地 Core 配置覆盖 env 引起 401 回归）

  2. 确定 Core 内网基址 internalBase：
     - 优先 process.env.MIX_SPACE_INTERNAL_API_URL（校验合法 http(s) 且无凭据/query/hash）
     - 否则仅当 process.env.MIX_SPACE_API_URL 的 hostname 为回环（127.0.0.1 / localhost / ::1）时允许使用
     - 否则 internalBase = null（绝不向公网 URL 发送 x-yozora-internal-key！）

  3. 确定内部密钥 key = process.env.YOZORA_INTERNAL_KEY?.trim()：
     - 若 !internalBase || !key（例如独立 E2E 脚本或未配内网密钥）：跳过 Core 请求，纯用 env 兜底

  4. 拉取 Core GET ${internalBase}/internal/notebook-config：
     - RSC 路径（loadNotebookIndex / loadPublishedMediaMap）保持先 await connection() 再触发配置与快照拉取，
       避免开发期 prerender/PrefetchRuntime 触发 Date.now() 告警；
     - 命中 coreConfigCache（未过期）→ 直接返回；
     - 命中 coreConfigFailure（5s 冷却内）→ 不发请求，直接走降级值（lastKnownCoreConfig ?? null）；
     - 实际 fetch 必须显式传入：
         headers: { "x-yozora-internal-key": key }
         cache: "no-store"
         redirect: "error"          // 严禁跟随重定向，杜绝内部密钥外泄
         signal: AbortSignal.timeout(2500)
     - 成功返回 200 且 JSON 合法 → 更新 coreConfigCache (60s) 与 lastKnownCoreConfig，清除 failure；
     - 失败（网络错/超时/重定向被拒/非 200/坏 JSON）→ 记脱敏 warn 日志（仅 status/code，绝不含密钥），
       设 5s 冷却，降级使用 lastKnownCoreConfig（若从未成功读过则 null → 平滑落到 env）

  5. 字段级合并（Core > Env > Default）：
     - repo          = core.repo          || env.KUONSHIN_GITHUB_REPO    || ""
     - ref           = core.ref           || env.KUONSHIN_GITHUB_REF     || "main"
     - token         = core.token         || env.KUONSHIN_GITHUB_TOKEN   || ""
     - webhookSecret = core.webhookSecret || env.NOTEBOOK_WEBHOOK_SECRET || ""

  6. 消费点校验：
     - 读取索引 / 图片代理：校验 repo 与 token 非空且格式合法，否则抛 NotebookError("source_unconfigured" | "source_invalid_config")
     - GitHub Webhook：校验 webhookSecret 非空，否则返 503；ref 校验目标分支
```

> **关键防倒退设计**：当线上 Core 正在重启（3–5 秒）且此前已成功从 Core 读到新配置时，步骤 4 优先沿用 `lastKnownCoreConfig` 而非瞬间回退到可能已过期的旧 `web.env` 配置；等 5 秒冷却结束后自动重新同步 Core。

---

## 6. 安全模型

| 防线 | 实现方式 | 验证手段 |
| --- | --- | --- |
| **管理端权限** | `NotebookOptionController` 复用 `@OptionController` 内置 `@Auth()`（仅 Owner Session / Owner API Key）；未登录与普通 Reader 一律 `401` | Core 单元测试 + 集成测试 |
| **内网端点隔离 (`YozoraInternalGuard`)** | 从 `throttler.guard.ts` 导出并复用既有 `isInternalRequest(headers)`（常量时间比对 + 拒绝既有代理转发头），并叠加三道高敏防线（缺一即统一返 `403`）：① `YOZORA_INTERNAL.key.length >= 32`；② 额外拒绝 `forwarded` 头（完整拒绝 `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` / `cf-connecting-ipv6` / `true-client-ip` / `forwarded`）；③ 读取底层 socket 真实地址 **`req.raw.socket.remoteAddress`**（绝不读受 `fastify.adapter.ts:22` `trustProxy: true` 影响的 `req.ip`），剥离 `::ffff:` 前缀后校验必须为回环或 RFC1918/ULA 私网地址（`127.0.0.0/8`、`::1`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`fc00::/7`） | 专属 Guard 单测覆盖 IPv4/IPv6/`::ffff:`/含 `forwarded` 在内全部转发头/短密钥/未配置全部分支 |
| **防缓存泄露** | 内网端点 `@HttpCache.disable` + `@HTTPDecorators.Bypass` + `Cache-Control: private, no-store` + `CDN-Cache-Control: no-store`；管理端读写与测试端点均 `@HttpCache.disable`；Web 拉取内网配置强制 `cache: "no-store"` + `redirect: "error"` | 断言 handler 存在 `HTTP_CACHE_DISABLE` 元数据、响应头含 `no-store` 及 Web fetch 参数断言 |
| **明文零回传 & 密文落盘** | 专属管理接口返回 `NotebookOptionsPublicView`；通用 `/options` 与 `/options/notebookOptions` 复用 `sanitizeConfigForResponse` 置空密钥；`PATCH /options/notebookOptions` 返 `400` 拒绝；共享 `ConfigsService.patch()` + `setConfig()` 保证 DB 与 Redis 任何写入均为密文态 | 开启 `ENCRYPT.enable` 断言更新 `notebookOptions` 与更新 `seo` 后 DB/Redis/HTTP 响应均零明文 |
| **SSRF & 注入防护** | `repo`、`ref` 严格正则 + 禁 `.`/`..` 段；测试连接 URL 硬编码 `https://api.github.com/repos/...`，采用 `redirect: 'manual'` 显式拦截 `3xx` 返回 `redirect_blocked` + 2 MiB 读体上限 + 8s 超时 | 单测注入 `../`、`?`、`#`、301/302 重定向与 >2 MiB 响应均拦截 |
| **日志零密钥泄露** | `apps/core/src/utils/log-url.util.ts` 的 `redactJson` 已匹配 `secret`/`token`；`OPTION_UPDATE` 载荷仅 `{ id, key }`；Web 与 Core 错误日志仅打错误码与状态码，绝不输出 `token`/`webhookSecret`/`x-yozora-internal-key` | 单测检查日志输出与 `verify-core-json-redact.mjs` |
| **防误删、弱密钥与云函数边界** | 显式 `clearToken`/`clearWebhookSecret` 标志与输入框解耦，避免 `NInput` `clearable` 触发误删；`webhookSecret` 要求 `>= 16` 字符，一键生成使用 Web Crypto `getRandomValues(32)`（256-bit）；运维文档明确注明云函数 `config.get` 仅站长可写、严禁在公开云函数透出 `notebookOptions` | Admin 交互 E2E 与运维文档核对 |
