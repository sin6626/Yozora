# 「真的小本子」后台数据源配置页产品需求文档（ADMIN_SETTINGS_PRD · 修订稿 v2）

> **文档状态**：Step 1a 定稿（经 Advisor Checkpoint (a) Round 2 复审并补齐全部 P1/P2，作为唯一真相源）  
> **适用仓库**：`SinPersonalSpace`（`apps/core`、`apps/admin`、`apps/web`）  
> **关联文档**：[PRD.md](./PRD.md) · [TechStack.md](./TechStack.md) · [DEPLOY.md](./DEPLOY.md) · [ADMIN_SETTINGS_TECHSTACK.md](./ADMIN_SETTINGS_TECHSTACK.md) · [ADMIN_SETTINGS_TASKS.md](./ADMIN_SETTINGS_TASKS.md)  
> **决策前提**：站长（Sin）已拍板将小本子数据源与 Webhook 凭据接入后台设置页管理，实现热生效免重启容器，同时保留环境变量兜底。

---

## 1. 背景、目标与架构边界

### 1.1 背景与痛点

当前「真的小本子」生产环境（`yozora-web`）的 4 项配置（`KUONSHIN_GITHUB_REPO`、`KUONSHIN_GITHUB_REF`、`KUONSHIN_GITHUB_TOKEN`、`NOTEBOOK_WEBHOOK_SECRET`）全部写在 VPS 宿主机 `/root/mx-space/yozora-web/web.env` 中（线上 GitHub PAT 已于 `2026-12-05` 轮换为永不过期的单仓只读 PAT `yozora-notebook-readonly-perm`，原 90 天到期 PAT `yozora-notebook-readonly` 已吊销）：

- 每次需要更换仓库、切换分支、轮换 PAT 或 Webhook Secret，仍必须 SSH 登录 VPS 编辑 `web.env`，且因 `docker restart` 不重读 `--env-file`，必须停机重建容器并重连 `core_mx-space` 双网络；
- 缺少后台可视化状态查看与保存前连通性自检，配置排障只能登服务器看容器日志。

### 1.2 核心目标

1. **后台集中配置与安全脱敏**：在 Yozora 后台设置页（`apps/admin`）与 Core 配置体系（`apps/core`）新增「真的小本子」数据源与 Webhook 配置视图，随时在后台更换仓库、分支、GitHub 只读 PAT 与 Webhook Secret。机密字段保存后**仅展示已配置状态与脱敏摘要，绝不回传明文**，支持留空保秘、显式替换与显式清空。
2. **热生效、免重启容器**：后台保存配置后，经既有 Core → Web 签名 Webhook 通道自动同步至 `apps/web`，立即清空内存配置缓存与索引缓存，新配置秒级生效，无需登 VPS 修改 `web.env` 或重建 Docker 容器。
3. **环境变量平滑兜底、零破坏升级**：
   - 开发与 E2E 期间，`KUONSHIN_LOCAL_DIR` 保持最高优先级，**完全不发 Core 请求**，现有本地工作流零变化；
   - 生产/远端模式下，后台配置按字段级覆盖环境变量（`KUONSHIN_GITHUB_*` / `NOTEBOOK_WEBHOOK_SECRET`），后台留空项自动回落到对应环境变量；上线瞬间后台未填写时业务零中断。
4. **高价值运维辅助**：内置「测试连接」（Core 服务端验证 PAT + 仓库 + 分支读取 `notebook/index.json`，返回条目数与作者名或脱敏诊断提示）、Webhook 接收地址一键复制与 32 字节密码学随机 Webhook Secret 一键生成。

### 1.3 明确边界（坚决不做）

1. **不做内容编辑器或发布后台**：`sin6626/KuonShin`（`notebook/`）仍是「真的小本子」内容的唯一真相源，不在后台提供条目增删改、草稿预览、图片上传或编辑能力。
2. **绝不向任何公网或未鉴权接口暴露明文密钥**：管理端所有读写接口（含通用 `GET /options`、`GET /options/:key`）均不得回传 `token` 或 `webhookSecret` 明文，且通用 `PATCH /options/notebookOptions` 直接拒绝；完整运行时配置仅限 Docker 内网/本机回环通过独立共享密钥访问。
3. **不修改公开阅读端 UI、图片代理协议与 RSS 格式**：`/notebook` 页面呈现、白名单图片代理 `/api/notebook/media/[...path]`、`/notebook/feed.xml` 与既有隐私隔离规则保持零退化。
4. **不引入 Core → Web 反向状态探测依赖**：Core 不反向探测 `yozora-web` 进程内的环境变量值，避免引入新的反向内网地址配置或循环依赖。
5. **不修改 `packages/api-client`**：经核查，`apps/admin` 设置页走自有 `apps/admin/src/api/options.ts`，`apps/web` 运行时配置走独立内网通道，无需扩张 SDK 表面积。

---

## 2. 配置项与生效优先级契约

### 2.1 配置字段清单

| 字段 | 类型 | 机密 | 格式与约束 | 说明 |
| --- | --- | --- | --- | --- |
| `repo` | `string` | 否 | `owner/repo`（`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`，每段不可为 `.` 或 `..`，总长 `<= 200`），可为空 | GitHub 仓库，如 `sin6626/KuonShin` |
| `ref` | `string` | 否 | `^[A-Za-z0-9._/-]+$`（不以 `/` 起止、不含 `..` 或 `//`、长度 `1..128`），可为空 | 分支名，留空时回落环境变量或默认 `main` |
| `token` | `string` | **是** | `trim()` 后非空，长度 `1..512`，不含空白或控制字符 | GitHub 只读 Fine-grained PAT（仅单仓 `Contents: Read-only`） |
| `webhookSecret` | `string` | **是** | `trim()` 后非空，长度 `16..256`，不含空白或控制字符 | `POST /api/webhooks/notebook` 的 HMAC-SHA256 验签密钥 |

### 2.2 生效优先级规则（严格分层）

```text
[1 最高] 环境变量 KUONSHIN_LOCAL_DIR（本地开发 / E2E 夹具）
          └─ 非空时直接读取本地文件系统，ref 与 webhookSecret 仅读环境变量，一次 Core 请求都不发
[2 其次] Core 后台已保存配置（字段级覆盖）
          └─ 生产/远端模式下，后台填写的非空字段优先覆盖对应环境变量
[3 兜底] Web 环境变量（KUONSHIN_GITHUB_REPO / KUONSHIN_GITHUB_REF / KUONSHIN_GITHUB_TOKEN / NOTEBOOK_WEBHOOK_SECRET）
          └─ 后台未填或已显式清空的字段，平滑回落到对应环境变量（ref 最终默认 "main"）
```

> **反吞错铁律**：若无 `KUONSHIN_LOCAL_DIR`，且按优先级合并后仍缺少 `repo` 或 `token`，前台 `/notebook` 必须显式渲染 `LoadError`、`/notebook/feed.xml` 返回 `503`、媒体代理返回 `503`；若合并后缺少 `webhookSecret`，`POST /api/webhooks/notebook` 返回 `503`。绝不伪装为空态。

---

## 3. 后台设置页功能清单与完整交互态

### 3.1 入口与信息结构

- **入口位置**：后台「设置」左侧导航分组新增 **`真的小本子`**（副标题：`数据源、Webhook`，图标：`BookOpen`），路由直达 **`#/setting?group=notebook`**。
- **页面布局**：沿用 `SettingsDetailPanel`（`max-w-3xl`）与 `SettingsSection` / `SettingsRow` 双栏表单结构，分两段呈现，无盒中盒嵌套：
  1. **数据源配置状态条 + 「GitHub 数据源」Section**：
     - 顶部状态总览（展示当前后台配置状态徽标 + 一行优先级说明 + 最近更新时间）；
     - 表单行：GitHub 仓库（`repo`）、分支（`ref`）、GitHub 只读 PAT（`token` 三态管理）；
     - 操作区：**「测试连接」**（支持直接测试当前表单草稿，不要求先保存）+ 结构化诊断结果提示条。
  2. **「Webhook 自动刷新」Section**：
     - Webhook 接收地址只读展示（基于站点 `url.webUrl` 自动拼接 `${webUrl}/api/webhooks/notebook`）+ **「复制地址」**按钮 + GitHub 填写要点（Content type 必选 `application/json`，Events 仅选 `Just the push event`）；
     - Webhook Secret（`webhookSecret` 三态管理）+ **「生成随机密钥」**按钮（生成 64 位 hex，生成后提供临时可见态与一键复制按钮，保存后立即清除本地明文）；
  3. **页内保存操作栏（仅页内，不碰顶部 `setActions`）**：
     - 固定位于页面底部操作区，不与 `views/setting/index.tsx` 的 `watchEffect` `setActions(null)` 抢占顶栏；
     - 存在未保存修改（含文本改动、待替换密钥或待清空标记）时显示未保存提示并激活「保存配置」与「重置改动」按钮；无改动时「保存配置」禁用。

### 3.2 三种整体配置态

> 说明：Core 不直接读取 `yozora-web` 的容器环境变量，因此状态基于 Core 自身已保存记录如实呈现，**不断言**环境变量必然存在。

| 状态枚举 | 判定条件（Core 侧） | 徽标文案 | 说明文案 |
| --- | --- | --- | --- |
| `empty`（未在后台配置） | `repo`、`ref`、`token`、`webhookSecret` 全部为空 | 后台未配置（若已配置环境变量将走兜底） | 后台尚未保存小本子配置；若前台容器已配置 `web.env` 环境变量将自动兜底，否则前台提示读取失败。 |
| `partial`（部分覆盖） | 至少已配 1 项，但 `repo` 与 `token` 未同时配置完成 | 部分配置（未填项将回落环境变量） | 已填写的字段由后台生效，留空字段在已配置环境变量时自动回落兜底。 |
| `configured`（后台已配置） | `repo` 与 `token` 均已在后台保存 | 后台已配置 | GitHub 数据源已由后台接管，保存后通过 Webhook 秒级热生效，无需重启容器。 |

### 3.3 机密字段（PAT / Webhook Secret）三态交互规范

| 操作意图 | 前端展示与交互 | 提交载荷语义 | 保存后状态 |
| --- | --- | --- | --- |
| **保持原密钥（默认）** | 输入框默认空值；上方/右侧展示只读状态标签「已配置 · `github_pat_••••9a3f`」（短密钥全掩码 `••••••••`）；placeholder 提示「留空保持原密钥；输入新值将替换」 | 不传该密钥字段，且不传 `clear*` | 后端保留原加密密钥不变，脱敏摘要不变 |
| **替换为新密钥** | 用户粘贴新值（或点击「生成随机密钥」填入）；保存前支持点击密码框小眼睛核对输入内容，且支持一键复制刚生成的密钥 | 传非空 `token` / `webhookSecret`（`trim` 后），`clear*` 为 `false` / 不传 | 后端校验并加密覆盖，返回新脱敏摘要；前端立即清空输入框与本地临时明文 |
| **显式清空已保存密钥** | 点击「清空已保存密钥」按钮 → 标记为「待清空（保存后清除，若已配环境变量将回落兜底）」状态，输入框禁用并显示「撤销清空」按钮；**绝不因清空输入框文本就误删线上密钥** | 传 `clearToken: true` / `clearWebhookSecret: true`（不传对应明文字段） | 后端将对应加密字段置空，返回 `Configured: false`、`Masked: ""` |

### 3.4 「测试连接」交互态

- **可触发条件**：不在测试中即可点击；后端自动将表单当前填写的 `repo`、`ref`、未保存的新 `token` 与 Core 已保存的值按「表单优先、留空回落已保存值」合并（若表单标记了「待清空 PAT」且未输入新值，则不回落旧 PAT）。
- **加载态**：按钮进入 `loading` 态，文案「测试中…」，禁止重复提交。
- **成功态**：在数据源卡片内展示成功诊断条（绿色语义）：
  - 显示 `连接成功 · 共 N 条已发布记录 · 作者：<authorName> · 耗时 Xms`（若 `index.json` 无 `profile.name` 则省略作者段）。
- **失败态**：在卡片内展示明确、脱敏的失败诊断条（错误/警告语义），按 12 类错误码区分：
  - `missing_repo` / `invalid_repo` / `invalid_ref`：仓库或分支缺失/格式错误提示；
  - `missing_token`：「后台未保存 GitHub PAT，此处无法直接测试；若前台已通过 `web.env` 配置兜底，前台页面仍可能正常」；
  - `auth_failed`（401）：PAT 无效或已过期；
  - `permission_denied`（403）：PAT 权限不足（需单仓 `Contents: Read-only`）或触发 GitHub API 限流；
  - `not_found`（404）：仓库、分支或 `notebook/index.json` 不存在（私有仓无权限时 GitHub 亦返回 404）；
  - `redirect_blocked`（301/302/3xx）：GitHub 返回重定向，仓库可能已改名或迁移，请核对最新 `owner/repo`；
  - `timeout` / `network_error`：连接 GitHub API 超时（8 秒）或网络不可达；
  - `invalid_json` / `invalid_schema`：`notebook/index.json` 内容损坏或不符合 v1 基础结构。
- **安全约束**：测试连接**不落库**、不触发 `OPTION_UPDATE`、任何情况下不回显 PAT 明文。

### 3.5 视觉与设计约束（`apps/admin` UI 基准）

1. **复用后台现有设计语言**：严格使用 `SettingsSection`、`SettingsRow`、Naive UI（`NInput`、`NButton`、`NTag`、`NAlert`）与 UnoCSS 工具类（`neutral-*`、`primary`、`dark:` 变体），浅色/暗色（`html.dark`）双主题对比度清晰，零硬编码独立色板。
2. **克制与对齐**：遵循 4px 网格间距，无卡片套卡片的盒中盒，无营销口号与冗余装饰；等宽字体展示仓库、Webhook URL 与脱敏摘要；窄屏与移动视口（`375×812`）无横向溢出。

---

## 4. 端到端验收标准（Acceptance Checklist）

### 4.1 功能与交互验收
- [ ] `#/setting?group=notebook` 正常加载，准确呈现 `empty`、`partial`、`configured` 三种状态与生效优先级说明。
- [ ] 仅修改 `repo` 或 `ref` 并保存时，已保存的 `token` 与 `webhookSecret` 完好保留（留空保秘）。
- [ ] 输入新 `token` / `webhookSecret` 保存后立即生效且输入框本地明文清零，页面刷新后仅见脱敏状态。
- [ ] 点击「清空已保存密钥」标记待清空、可撤销；保存后对应字段清空，若已配环境变量则回落兜底。
- [ ] 「生成随机密钥」产出 64 位 hex，支持一键复制，保存后前端不再保留明文；Webhook 地址正确拼接 `${webUrl}/api/webhooks/notebook` 并支持一键复制。
- [ ] 「测试连接」在未保存表单草稿、已保存 PAT 复用、缺失 PAT 提示、401/403/404/3xx 重定向/超时/格式非法等场景下返回精确脱敏诊断，且不落库。

### 4.2 权限、脱敏与安全验收
- [ ] 未登录或普通访客调用 `GET/PATCH /options/notebook`、`POST /options/notebook/test` 返回 `401`。
- [ ] 已登录管理员调用 `GET /options`、`GET /options/notebookOptions`、`GET /options/notebook`、`PATCH /options/notebook`，响应体中**均不存在** `token` 或 `webhookSecret` 明文；调用 `PATCH /options/notebookOptions` 返回 `400` 并引导改用 `PATCH /options/notebook`。
- [ ] 内网接口 `GET /internal/notebook-config`：无 `x-yozora-internal-key`、错误密钥、未配置或短 `YOZORA_INTERNAL_KEY`、携带任意转发头（`x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` 等）或公网 socket IP 一律返回 `403`；响应带 `Cache-Control: private, no-store` 且不被 Redis HTTP 缓存。
- [ ] 开启 `MX_ENCRYPT_ENABLE=true` 时，MongoDB `options` 文档与 Redis `config_cache` 中仅存 `$${mx}$$` 密文；保存 `seo` 等其他分组后，`notebookOptions.token` 与 `webhookSecret` 在 DB 与 Redis 中仍保持密文前缀。
- [ ] 测试连接拒绝非法 `repo`/`ref` 与 3xx 重定向（不跟随），封死 SSRF；Core 与 Web 日志及错误响应零密钥明文泄露。

### 4.3 热生效、跨 Chunk 一致性与降级验收
- [ ] 生产 standalone 模式下，通过后台保存新仓库/分支/PAT/Webhook Secret 后，Core 触发 `OPTION_UPDATE (key: 'notebookOptions')` → Web `/api/webhooks/mix-space` 立即清空 `globalThis[Symbol.for('yozora.notebook.store')]` 配置缓存与索引缓存并调用 `revalidateTag('notebook', { expire: 0 })`；Proxy（404 预检）、RSC（`/notebook`）、RSS（`/notebook/feed.xml`）、媒体代理（`/api/notebook/media/[...path]`）与 GitHub Webhook（`/api/webhooks/notebook`）**跨 chunk 同步切换至新配置，无需重启容器**。
- [ ] `CONTENT_REFRESH` 事件同样触发小本子配置与索引缓存清空。
- [ ] Core 短暂不可达时：若进程曾读到有效 Core 配置则安全沿用上次成功配置（5 秒后自动重试）；冷启动未读到时平滑降级到 `web.env` 兜底；设置 `KUONSHIN_LOCAL_DIR` 时始终走本地目录且零 Core 请求。

### 4.4 UI 实机与工程门禁验收
- [ ] 桌面 `1920×991` 与移动 `375×812`、浅色与暗色（`html.dark`）双主题实机截图核验通过，零水平溢出、零控制台报错。
- [ ] `pnpm typecheck`、`pnpm typecheck:core`、`pnpm --filter mx-admin exec tsc --noEmit --ignoreDeprecations 6.0`（相对既有基线零新增报错）、`pnpm lint`、`pnpm --filter mx-admin lint`（核对无范围外改写）、`pnpm --filter @mx-space/core exec vitest run`、`pnpm verify`、`node scripts/verify-notebook-v2.mjs`、新增与既有 E2E 脚本及错开 dev 执行的纯净 `pnpm build` / `pnpm --filter mx-admin build` 全部通过；单文件均 `≤ 1000` 行；全程仅用 `pnpm`。
