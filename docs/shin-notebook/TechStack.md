# 「真的小本子」技术架构与方案定稿（TechStack · 定稿）

> **文档状态**：Step 1 已定稿（已全部吸收 Advisor v2 审查的 5 项硬伤修复与 3 项去肿）  
> **适用仓库**：消费端 `SinPersonalSpace`（仅改 `apps/web`、`scripts/` 与 `.env.example`） · 真相源 `sin6626/KuonShin`（私有仓）  
> **查证说明**：以下所有仓库路径、配置与门禁规则均已针对 `SinPersonalSpace` 与 `KuonShin` 真实代码实读核验。

---

## 1. 两仓真实架构摸底

### 1.1 `SinPersonalSpace`（Yozora 消费端现状）

- **框架与运行时**：pnpm workspace（`pnpm@12.6.0`、Node `>=24.21.0 <25`）；`apps/web` 使用 Next.js `16.4.2`（App Router、`output: "standalone"`、`cacheComponents: true`、`partialPrefetching: true`）、React `19.3.0`、Tailwind CSS `4`、Base UI `1.9.0`、Motion `14.6.0`、`lucide-react` `0.574.0`、`react-markdown` `10.1.0` + `remark-gfm` + `remark-cjk-friendly`。
- **关键既有门禁与运行约束（直接决定本设计）**：
  1. **API 路由与 i18n 中间件**：`apps/web/proxy.ts:80` 配置 `matcher: ["/((?!api|_next).*)"]`，所有 `/api/*` 路由天然跳过语言前缀改写；`.xml` 扩展名由 `proxy.ts:12` 直接放行。
  2. **`cacheComponents: true` 构建期 Route Handler 静态执行**：无请求上下文的 GET Route Handler 在 `next build` 时可能被尝试预执行；因此 `/notebook/feed.xml` 的 `GET()` 开头**必须显式调用 `await connection()`**，避免构建机无 `KUONSHIN_*` 环境变量时炸毁 `pnpm build` / `build-web.mjs`。
  3. **`cacheLife` 严格门禁（`scripts/verify-cache-life.mjs:29–49`）**：静态扫描 `apps/web/{lib,components,app}/**/*.ts(x)` 中每一处 `cacheLife(...)`——对象参数必须满足 **`revalidate === expire && expire >= 300`**。
  4. **单文件 1000 行与 `blog-data.ts` 解耦**：`apps/web/lib/blog-data.ts` 已有 878 行且受 `scripts/verify-blog-cache.mjs` Core 缓存规则约束。小本子数据层完全不走 Core SDK，独立落在 **`apps/web/lib/notebook-data.ts`**（与纯函数 `apps/web/lib/notebook.ts`），零污染 `blog-data.ts`。
  5. **容器内存约束（`AGENTS.md` & `docs/deploy-beta.md`）**：线上 `yozora-web` Docker 容器（`node:24-alpine`）内存限制仅 **`400m`**（常驻约 205MB）。图片代理必须流式透传（Web `ReadableStream`）+ 单图大小上限 + 有界 `/tmp` 缓存，绝不把多张高清大图堆入 Node 内存。
  6. **构建与开发互斥（`AGENTS.md`）**：`pnpm dev` 运行期间严禁执行 `pnpm build`；`next build` 依赖 Core 在线预渲染根布局和现有静态外壳。
- **零侵入边界**：本次**完全不修改** `apps/core`、`apps/admin`、`packages/api-client` 及 MongoDB / Redis。

### 1.2 `KuonShin`（唯一真相源现状，只读核查）

本机路径 `/Users/sin/Documents/Project/SinProject/KuonShin`，对应 GitHub 私有仓库 `sin6626/KuonShin`（`isPrivate: true`，默认分支 `main`）。当前目录混存 `setting.md`、`CLAUDE.md`、`story/`（含草稿与 `x-posts.md`）、`art/`（含 `comics/` 与 `drafts/`）、`research/`、`archive/`。公开消费面必须物理锁死在 **`KuonShin/notebook/`** 子树下。

---

## 2. 总体架构与双源读取设计

```
[久遠真本地工作流（KuonShin 仓库）]
  1. Orca 对话起草 → 站长审阅同意
  2. KuonShin 写入脚本：隐私禁词预检 → 静态 PNG/JPG 转高画质 WebP (宽≤1600, q85) 落 notebook/assets/
     → 写入 notebook/entries/<id>.md（文件名去 .md 即 id）→ 重建纯已发布清单 notebook/index.json
  3. git commit & push sin6626/KuonShin (main)
        │
        ├─ GitHub push Webhook (application/json) 或 CLI 带签名 POST
        ▼
[Yozora Web (apps/web · Next.js 16 Standalone · 400MB Docker)]
  ├─ POST /api/webhooks/notebook（正则校验 sha256=<64hex> + timingSafeEqual → 核对 ref → revalidateTag("notebook", { expire: 0 })）
  ├─ lib/notebook-data.ts（双源适配器：极简单一模块，不碰 blog-data.ts）
  │    ├─ 本地模式：设 KUONSHIN_LOCAL_DIR → connection() 后直读 <dir>/notebook/index.json
  │    └─ 线上模式：设 KUONSHIN_GITHUB_REPO + KUONSHIN_GITHUB_TOKEN → "use cache" 单次拉取 index.json
  ├─ GET/HEAD /api/notebook/media/[...path]
  │    └─ 先查缓存 index.json 已发布白名单 (O(1) 拒未发布/伪造路径) → 1..3 段光栅校验
  │       → 本地 realpath + createReadStream(绑 request.signal) / 线上 /tmp/notebook-media (64 MiB LRU) + 流式拉取
  ├─ /[locale]/notebook（顶部一级星座导航 + MobileMenu + ⌘K，?tag= / ?id= / ?page=，四格/竖条漫 + 灯箱滑读）
  └─ /notebook/feed.xml（await connection() + 复用缓存 index.json + 正文与绝对地址 images[] <img>）
```

### 2.1 环境变量契约（示例补进 `.env.example`）

| 环境变量 | 适用环境 | 说明 |
| --- | --- | --- |
| `KUONSHIN_LOCAL_DIR` | 本地开发 / 本地预览 / E2E | 指向本机 `KuonShin` 根目录或测试夹具目录。**设置后优先走本地文件系统，不发 GitHub 请求**。 |
| `KUONSHIN_GITHUB_REPO` | 线上生产 | 私有仓库名，格式匹配 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`（如 `sin6626/KuonShin`）。 |
| `KUONSHIN_GITHUB_REF` | 线上生产（可选） | 分支名，默认 `main`（匹配 `^[A-Za-z0-9._/-]+$` 且不含 `..`）。 |
| `KUONSHIN_GITHUB_TOKEN` | 线上生产（机密） | 最小权限 Fine-grained PAT，仅授权 `sin6626/KuonShin` 单仓 `Contents: Read-only`；仅服务端使用。 |
| `NOTEBOOK_WEBHOOK_SECRET` | 线上生产 / 本地测试（机密） | `POST /api/webhooks/notebook` 的 HMAC-SHA256 签名密钥（独立于 `MIX_SPACE_WEBHOOK_SECRET`）。 |

**显式错误原则（反吞错）**：若 `KUONSHIN_LOCAL_DIR` 未设置且 `KUONSHIN_GITHUB_REPO` 或 `KUONSHIN_GITHUB_TOKEN` 缺失，数据层立即抛出明确 `Error("Notebook 数据源未配置")`，严禁返回空数组伪装成“还没有记录”。

---

## 3. `KuonShin/notebook/` 唯一真相源数据契约（已去肿）

> 本契约由 `SinPersonalSpace`（消费端）与 `KuonShin`（生产端）共同遵守；`KuonShin` 仓初始化与写入脚本由独立 `KuonShin` worker 按此契约落地。

### 3.1 目录结构

```text
KuonShin/
  notebook/
    index.json                            # 自动编译的纯已发布只读清单（Web 唯一数据入口）
    entries/
      20261129-official-email.md          # 文件名去 .md 即唯一 id（不再在 frontmatter 重复手写 id）
    assets/
      20261129-official-email/
        page-1.webp                       # 静态 PNG/JPG 默认转高画质 WebP (宽≤1600, q85)
        page-2.webp
        page-3.webp
        page-4.webp
```

### 3.2 单条 Markdown 源文件格式（`entries/<id>.md`）

- 约定**文件名去除 `.md` 后缀即为唯一 `id`**（必须匹配 `^[a-z0-9][a-z0-9-]{2,63}$`），frontmatter **不再重复手写 `id`**，`updatedAt` 省略或按需可选：

```markdown
---
status: published                 # draft | published（draft 不会写入 index.json）
publishedAt: 2026-11-29T02:18:00+08:00
tags:
  - 四格漫画
  - 复盘
images:
  - path: 20261129-official-email/page-1.webp    # 相对 notebook/assets/ 的路径（1..3 层）
    alt: 第一格：收到官方采纳邮件
    width: 1024
    height: 1024
    hash: a1b2c3d4                                # 文件 sha256 前 8 位，用于 ?v= 匹配与缓存键
---

画了个以前的小故事：《三、邮件》。
```

### 3.3 编译清单 Schema（`notebook/index.json`）

```ts
export type NotebookImage = {
  path: string        // 相对 notebook/assets/ 的安全路径（1..3 层），无前导 / 与 ..
  alt?: string        // 可选图注（≤ 200 字）
  width?: number      // 正整数，用于自动判断长竖条比例与防 CLS
  height?: number     // 正整数
  hash: string        // 必填 sha256 短哈希（^[a-f0-9]{8,16}$），用于 ?v= 匹配与 /tmp 缓存文件名
}

export type NotebookEntry = {
  id: string          // 来自 entries/<id>.md 文件名，^[a-z0-9][a-z0-9-]{2,63}$
  publishedAt: string // ISO 8601 带时区时间戳，按此倒序排列
  updatedAt?: string  // 可选
  tags: string[]      // 去重、trim 后的短标签数组
  content: string     // Markdown 正文
  images: NotebookImage[]
}

export type NotebookProfileAvatar = Pick<NotebookImage, "path" | "hash" | "width" | "height">

export type NotebookProfile = {
  name: string                  // 必填非空字符串，trim().length 为 1..60（不含控制字符），100% 来自真相源，前端不硬编码
  handle?: string               // 可选非空字符串，匹配 /^@[a-zA-Z0-9._-]{1,40}$/（统一带 @，最大总长 41）
  bio?: string                  // 可选非空字符串，trim().length 为 1..200（拒绝控制字符）
  avatar?: NotebookProfileAvatar // 可选头像（path 遵守 1..3 层安全光栅白名单，如 profile/avatar.webp）
}

export type NotebookIndex = {
  version: 1
  generatedAt: string
  profile?: NotebookProfile     // 可选顶层作者档案；缺失时前端优雅隐藏头像与 handle
  entries: NotebookEntry[]      // 仅含 status === 'published'，按 publishedAt 倒序
}
```

> **跨仓硬校验与媒体路径一致性约束**：`KuonShin` 写入端与 Yozora `parseNotebookIndex()` 共同强制执行以上 `profile` 字段约束（`name` `trim().length` `1..60`、`handle` `/^@[a-zA-Z0-9._-]{1,40}$/`、`bio` `trim().length` `1..200`）；同时整个清单（含 `profile.avatar` 与所有 `entries[].images[]`）中相同 `path` 的 `hash` 必须一致，若同一路径出现不同 `hash` 立即抛出 `invalid_schema`，杜绝白名单 Map 覆盖冲突。

### 3.4 `KuonShin` 侧写入脚本与图片压缩规则

1. **隐私禁词预检（含 `--dry-run`）**：内置 `/\bplate\b/i` 并合并读取本机未入 Git 的私密禁词配置（如 `KuonShin/.local/privacy-deny.json`），扫描 `content`、`tags`、`images[].alt`，命中立即非零退出中止；
2. **图片 WebP 压缩规范**：
   - 静态 `.png` / `.jpg` / `.jpeg` 拷贝入 `notebook/assets/<entryId>/` 时，默认用 `sharp` 按 EXIF 旋正并转为高画质 WebP（**宽上限 `1600px`，`withoutEnlargement: true`，`quality: 85`**），大幅压低四格漫画体积、减轻线上代理与带宽压力；
   - `.webp` / `.gif` / `.avif` 按原格式入库（动图不破帧）；
   - 如需留存无损原图，保留在 `KuonShin/art/` 私有区，**`notebook/assets/` 仅存放供小本子公开展示的成品图**；
3. **索引原子重建**：扫描 `notebook/entries/*.md`，以文件名去 `.md` 作 `id`，仅收录 `status === "published"`，校验图片均在 `notebook/assets/` 且存在并计算 `sha256` 前 8 位（`new` / `add` 新导入图片自动写入 `width`/`height`，`check` / `build` 允许手工编辑的条目保留省略 `width`/`height`），按 `publishedAt` 倒序写出 `notebook/index.json`。

---

## 4. 数据拉取、安全白名单代理、有界 `/tmp` 缓存与 Webhook

### 4.1 线上 GitHub 拉取与运行时校验（`apps/web/lib/notebook-data.ts`）

- **拉取 `notebook/index.json`**：
  - `GET https://api.github.com/repos/${repo}/contents/notebook/index.json?ref=${encodeURIComponent(ref)}`
  - 请求头：`Authorization: Bearer ${token}`、`Accept: application/vnd.github.raw+json`、`X-GitHub-Api-Version: 2022-11-28`、`User-Agent: Yozora-Notebook`；
  - 超时：`AbortSignal.timeout(8000)`，`cache: "no-store"`；
  - 解析后严格校验 `version === 1`、`Array.isArray(entries)` 及所有必填字段（含 `id`、`publishedAt`、每张图的 `path` 与 `hash`），损坏立即抛错。
- **双源缓存策略（严格通过 `verify-cache-life.mjs`）**：
  - **本地模式（设 `KUONSHIN_LOCAL_DIR`）**：调用 `await connection()` 后直读本地 `notebook/index.json`，修改立即可见；
  - **线上模式**：调用内部带 `"use cache"` 的 `loadRemoteNotebookIndex()`：
    ```ts
    async function loadRemoteNotebookIndex(): Promise<NotebookIndex> {
      "use cache";
      cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
      cacheTag("notebook");
      return fetchGitHubNotebookIndex();
    }
    ```
  - 提供辅助函数 `loadPublishedMediaMap()`：基于同一 `loadNotebookIndex()` 构建 `Map<string, NotebookImage>`（`path -> { hash, ... }`），**同时收录 `profile.avatar` 与全部已发布条目的 `images[]`**，供媒体代理做 O(1) 已发布白名单拦截（使 `/api/notebook/media/profile/avatar.webp?v=<hash>` 无缝享受同等的 64 MiB 账本、SHA-256 校验与 `immutable` 缓存）。
- **v2 纯函数扩展（`apps/web/lib/notebook.ts`）**：
  - `compareNotebookTimestamps(a, b)`：将带时区 ISO 8601 时间戳解析为 `(epochSec, fracNs)` 纳秒级精度比较，用于索引倒序排序与同日最新条目选择，仅当精确纳秒相等时回退按 `id` 排序；
  - `toShanghaiDateKey(value)` & `computeNotebookActivity(entries, { days = 14, endDate })`：`endDate` 仅接受 `YYYY-MM-DD`（东八区自然日）、带时区 ISO 8601 字符串、`Date` 或 epoch 毫秒（拒绝依赖宿主时区的无时区日期时间字符串），纯 UTC+8 日历算术按东八区日期聚合近 `days` 日活跃度，输出每日 `{ date, count, hasMedia, hasComic, latestEntryId? }` 及窗口汇总 `activeDays` / `totalEntries`；
  - `NotebookMediaView`（`"all" | "media" | "comic"`）、`isTallVerticalStrip()`、`parseNotebookMediaView()`、`isNotebookComicEntry()`、`matchesNotebookMediaView()`、`filterNotebookByView()`、`countNotebookViews()`：纯图片形态判定（`media`: `images.length > 0`；`comic`: 仅严格 4 张图四格或 `index.json` 含 `width`/`height` 的单张长竖条漫 `height / width > 2`，5 张及以上普通配图不计入 `comic`；`KuonShin` CLI 通过 `new` / `add` 新导入图片路径自动写入 `width`/`height`，而 `check` / `build` 允许手工编辑的条目保留省略 `width`/`height`，此类省略宽高的单张图仅在客户端 `onLoad` 按自然比例自动切换竖条漫排版与灯箱纵向滑读，不计入服务端 `comic` 统计与筛选），并与 `paginateNotebookEntries({ page, size, tag, view, day, id })` 无缝协同。

### 4.2 严格白名单流式媒体代理（`apps/web/app/api/notebook/media/[...path]/route.ts`）

同时导出 **`GET`** 与 **`HEAD`**，严格按以下顺序执行防线：

1. **路径段数与字符校验（收紧至 `1..3` 层）**：
   - `params.path` 长度必须为 **`1..3`**；
   - 每段必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` 且不含 `..`；
   - 仅放行光栅扩展名白名单：`.png` (`image/png`)、`.jpg`/`.jpeg` (`image/jpeg`)、`.webp` (`image/webp`)、`.gif` (`image/gif`)、`.avif` (`image/avif`)，**严格拒绝 `.svg` 及非图片扩展名**；不合法直接返回 `400`（带 `Cache-Control: no-store`）。
2. **已发布 `index.json` O(1) 白名单拦截（P0 防线）**：
   - 调用 `loadPublishedMediaMap()` 查找规范化后的相对路径；
   - **未出现在 `index.json` 中的路径立即返回 `404`（`Cache-Control: no-store`）**，不触发磁盘读取也不触发任何 GitHub API 请求，彻底封死草稿图泄露与恶意扫描打爆 5,000 req/h 配额。
   - 若数据源加载失败返回 `503`（`Cache-Control: no-store`）。
3. **缓存控制头严格绑定 `?v=<hash>`**：
   - 读取查询参数 `v`：仅当 `200 OK` 且 **`v === media.hash`** 时下发 `Cache-Control: public, max-age=31536000, immutable`；
   - 未传 `v` 或 `v !== media.hash` 时下发短缓存 `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`；
   - 所有错误响应（`400`/`404`/`413`/`502`/`503`）一律下发 **`Cache-Control: no-store`**；
   - 正常响应一律携带 `X-Content-Type-Options: nosniff`、`Accept-Ranges: none`、`Content-Type: <白名单 MIME>`（已知文件大小时附 `Content-Length`）。
4. **本地模式流式直出与 FD 泄漏防护**：
   - 通过 `realpath(path.resolve(localDir, "notebook", "assets"))` 与 `realpath(targetPath)` 断言 `realTarget.startsWith(realAssetsRoot + path.sep)` 且 `stat.isFile()`；
   - `HEAD` 直接返回头部（无 body）；
   - `GET` 用 `fs.createReadStream(realTarget)` 转 Web `ReadableStream`，**绑定 `request.signal` 的 `abort` 监听与 `ReadableStream.cancel()`，客户端断连立即调用 `stream.destroy()`** 防止 FD 泄漏。
5. **线上模式有界 `/tmp/notebook-media/` LRU 缓存（硬上限 `64 MiB`）**：
   - 缓存文件命名：`/tmp/notebook-media/${media.hash}.${ext}`（按内容哈希寻址，内容变更自动换文件名，天然免脏缓存）；
   - **缓存命中**：更新文件 `mtime`（`utimes` 刷新 LRU 热度），`HEAD` 返回头，`GET` 用本地 `createReadStream`（同样绑定 `request.signal` 断连 `destroy()`）**零 GitHub API 配额直出**；
   - **缓存未命中**：发 GitHub Contents API raw 请求（`Accept: application/vnd.github.raw+json`，`AbortSignal.timeout(15000)`），校验上游 `Content-Length` 与实际字节上限 `15 MiB`（超限返回 `413` + `no-store`）；
   - 流式落盘至临时文件 `/tmp/notebook-media/.tmp-${random}` 并原子 `rename` 到 `${media.hash}.${ext}`，随后执行异步/串行容量巡检：扫描 `/tmp/notebook-media/` 总字节数，**一旦超过 `64 MiB` 按 `mtime` 从旧到新逐个 `unlink` 淘汰直至回落到上限以内**（`GET` 同步流式返回或落盘后直出，绝不堆入 Node 堆内存）。

### 4.3 按需即时刷新 Webhook（`apps/web/app/api/webhooks/notebook/route.ts`）

参照 `apps/web/app/api/webhooks/mix-space/route.ts` 极简实现（已去肿，砍掉 `commits` 路径过滤）：

- 读取 `NOTEBOOK_WEBHOOK_SECRET`，未配置返回 `503`；限制请求体最大 `1 MiB`（超限返回 `413`）；
- 读取 `x-hub-signature-256`：**必须先用 `/^sha256=([a-f\d]{64})$/i` 校验并提取 64 位 hex**，未匹配直接返回 `401`（杜绝 `timingSafeEqual` 长度不等抛 `RangeError` 500）；再以 `createHmac("sha256", secret).update(rawBody).digest()` 与 `Buffer.from(hex, "hex")` 执行 `timingSafeEqual`，不通过返回 `401`；
- 解析 JSON（非法返回 `400`）：
  - `x-github-event === "ping"` → 返回 `200 { event: "ping", revalidated: false }`；
  - 若带 `ref` 字段且不等于 `refs/heads/${configuredRef}`（默认 `refs/heads/main`）→ 返回 `200 { event, revalidated: false }`；
  - 其余合法推送或手动触发 → **无条件调用 `revalidateTag("notebook", { expire: 0 })`**（双参数，与 `mix-space/route.ts:10` 对齐），返回 `200 { event, revalidated: true }`。

---

## 5. Web 前台路由、组件、导航与联动清单

### 5.1 复用现有资产（严禁重复造轮子）

| 现有文件 | 复用内容 |
| --- | --- |
| `apps/web/app/globals.css` | 语义颜色、4px 网格间距（`--space-*`）、圆角（`--radius-*`）、字号、阴影与三套配色 |
| `apps/web/components/image-lightbox.tsx` | 全屏灯箱（扩展支持长竖图纵向滚动阅读） |
| `apps/web/components/list-filters.tsx` | `Pagination`、`ActiveFilter`、`listHref` |
| `apps/web/components/load-error.tsx` | 显式错误提示与整页重试 |
| `apps/web/components/page-loading.tsx` | `<Suspense>` 骨架加载态 |
| `apps/web/lib/date.ts` | `formatDate`、`formatTime`（`Asia/Shanghai`） |
| `apps/web/lib/safe-url.ts` | `safeUrl`（仅放行 `http:` / `https:`） |
| `apps/web/lib/feed.ts` | `escapeXml`、`cdata`、`markdownToFeedHtml` |

### 5.2 完整新增与变更文件清单（全部位于 `SinPersonalSpace` 仓内）

- **数据与工具层（不改 `blog-data.ts`）**：
  - 新增 `apps/web/lib/notebook.ts`（路径/扩展名校验、媒体 URL 构造、自动排版判定、标签聚合与分页、RSS 标题与 `images[]` HTML 拼装）
  - 新增 `apps/web/lib/notebook-data.ts`（本地 `fs` / 线上 GitHub `"use cache"` 双源加载、已发布图片 Map、显式抛错）
- **API 路由与独立 RSS**：
  - 新增 `apps/web/app/api/notebook/media/[...path]/route.ts`（`GET` + `HEAD` 白名单流式代理 + `64 MiB` `/tmp` LRU 缓存）
  - 新增 `apps/web/app/api/webhooks/notebook/route.ts`（HMAC-SHA256 验签 + `revalidateTag("notebook", { expire: 0 })`）
  - 新增 `apps/web/app/notebook/feed.xml/route.ts`（**开头 `await connection()`** 防构建期静态执行炸裂；`<link>`/`<guid>` 为 `${site}/notebook?id=${id}`；`content:encoded` 追加 `images[]` 绝对地址 `<img>`；故障返回 `503`）
- **公开页面与组件**：
  - 新增 `apps/web/app/[locale]/notebook/page.tsx`（`generateMetadata` 含 `/notebook/feed.xml` alternates，正文包 `<Suspense fallback={<PageLoading />}>`）
  - 新增 `apps/web/components/notebook-list.tsx`、`notebook-body.tsx`、`notebook-media.tsx`、`notebook-copy-link.tsx`、`notebook.css`
  - 升级 `apps/web/components/image-lightbox.tsx` & `image-lightbox.css`（支持 `naturalHeight / naturalWidth > 2.2` / `data-tall` 长竖图 `overflow-y: auto` 纵向滚动阅读，按钮 `position: fixed`）
- **7 项导航联动、i18n、Sitemap、调试页与环境示例**：
  - 微调 `apps/web/lib/i18n/messages/zh.ts`（新增 `nav.notebook` 与 `notebook.*`；外文路由下中文正文与所有中文 `tags` 均标 `lang="zh-CN"`）
  - 微调 `apps/web/components/navigation-menu.tsx`（顶部一级星座导航与 `MobileMenu` 加入 `/notebook`，必要时微调 `navigation-menu.css` 窄桌面间距以兼容开发态 8 项在 `1024px` 下的英/日排版）
  - 微调 `apps/web/components/header-search.tsx`（`⌘K` 快捷入口同步添加 `{ label: t.notebook, href: "/notebook" }`）
  - 微调 `apps/web/app/sitemap.ts`（新增 `/notebook`）
  - 微调 `apps/web/app/[locale]/debug/page.tsx`（新增小本子多形态样本）
  - 微调 `.env.example`（补充 `KUONSHIN_*` 与 `NOTEBOOK_WEBHOOK_SECRET` 注释）
- **验证与 E2E 回归联动**：
  - 新增 `scripts/verify-notebook.mjs`（纳入根 `package.json` `"verify"`）
  - 新增 `scripts/e2e/notebook.mjs`（纳入根 `package.json` `"e2e"`）
  - 更新 `scripts/e2e/navigation-panels.mjs`（7 项一级导航顺序断言）、`scripts/e2e/mobile-menu.mjs`（7 项一级分组顺序断言）、`scripts/e2e/i18n-content.mjs`（加入 `/en/notebook`）、`scripts/e2e/dev-issues.mjs`（加入 `/notebook`）

---

## 6. 本地开发夹具、i18n 门禁与工程约束

1. **本地开发与 E2E 夹具方案**：
   - 将 `/notebook` 加入 `scripts/e2e/dev-issues.mjs` 后，本地运行 `pnpm dev` / E2E 必须提供有效 `KUONSHIN_LOCAL_DIR`（否则 `/notebook` 会显式展示 `LoadError`）：
     - 独立单元测试与 `scripts/e2e/notebook.mjs` 可使用临时夹具目录（含合法 `notebook/index.json` + 样例四格/长竖条 WebP + 未收录草稿图，跑完即清），不依赖本机真实 `KuonShin` 内容；
     - 日常开发与整套 `dev-issues.mjs` / `i18n-content.mjs` 运行时，在 `.env.local` 配置 `KUONSHIN_LOCAL_DIR=/Users/sin/Documents/Project/SinProject/KuonShin`（验收前确保 `KuonShin/notebook/index.json` 已由 `KuonShin` 侧初始化为空表或样例）。
2. **外文词条前置条件**：
   - 跑 `scripts/e2e/header-fit.mjs`（实测开发态含 `Debug` 共 8 项在 `1024px` 下的中/英/日排版）与 `scripts/e2e/i18n-content.mjs` 前，须确认已推送 `zh.ts` 并由本地 Core `/ai/i18n/en` 与 `/ja` 返回 `nav.notebook` 等新词条译文。
3. **工程红线**：
   - 零 `apps/core` / `apps/admin` / `packages/api-client` 改动；单文件 `≤ 1000` 行；全程仅用 `pnpm`；禁止批量删除；`pnpm dev` 与 `pnpm build` 严格互斥；验证完毕关闭所有自启服务与浏览器。

---

## 7. 首次上线前置清单（零 Core / DB / Admin 变更）

1. 在 `KuonShin` 仓初始化 `notebook/index.json`、`entries/`、`assets/` 并推送 `main`；
2. 在服务器 `/root/mx-space/yozora-web/web.env`（权限 600）新增：`KUONSHIN_GITHUB_REPO=sin6626/KuonShin`、`KUONSHIN_GITHUB_REF=main`、`KUONSHIN_GITHUB_TOKEN=<单仓 Contents: Read-only PAT>`、`NOTEBOOK_WEBHOOK_SECRET=<随机 32 字节 hex>`；
3. 按常规 standalone 流程更新一次 `yozora-web` 前端容器；
4. 在 GitHub `sin6626/KuonShin` 仓库 Settings → Webhooks 新建 `push` Webhook：
   - Payload URL：`https://sin6626.me/api/webhooks/notebook`
   - Content type：**必须选择 `application/json`**（切勿使用默认的 `application/x-www-form-urlencoded`）
   - Secret：与 `NOTEBOOK_WEBHOOK_SECRET` 一致
   - Events：仅选 `Just the push event`
   - 完成后日常发动态只需 `git push KuonShin`，秒级刷新、零重建部署。
