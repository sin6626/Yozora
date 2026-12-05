# 「真的小本子」生产上线与运维手册

> **适用环境**：生产前台 `yozora-web`（主机别名 `yozora-vps`，域名 `https://sin6626.me`）  
> **数据真相源**：GitHub 私有仓库 `sin6626/KuonShin`（`notebook/` 目录）  
> **上线状态**：**已上线生效（2026-12-04）** — 公网 7 项验通通过；线上 PAT 已切换为永不过期单仓只读 `yozora-notebook-readonly-perm`（2026-12-05），并支持在后台 `#/setting?group=notebook` 免重启配置与轮换  
> **安全红线**：本文档不含任何真实密钥、Token 或 IP 明文；所有凭据仅加密存放于 Core 数据库（`options.notebookOptions`）或宿主机 `web.env`（`chmod 600`），严禁入库或贴进公开聊天。

---

## 1. 线上现状确认（2026-12-05 更新）

| 检查项 | 当前状态 | 说明 |
| --- | --- | --- |
| `yozora-web` 容器 | 运行 `releases/a7b07cc`（2026-12-04 换成能翻的本子，见 docs/deploy-beta.md 文末；已挂接双网络） | 已加载小本子配置并包含 `fa90214` 之后的小本子全量前端、媒体代理、Webhook 与 40 个 `notebook.*` 词条；新版发布后支持经内网从 Core 热加载配置 |
| `mx-server`（Core） | 持续健康运行 | 已规划/新增 `options.notebookOptions` 加密配置项、管理端脱敏读写与测试连接端点（`/options/notebook`、`/options/notebook/test`）及内网只读配置端点（`/internal/notebook-config`） |
| 公网 7 项验通 | **2026-12-04 全部验通** | `/notebook`、`/en/notebook`、`/ja/notebook`、`/notebook/feed.xml`、媒体代理、非法日期真 `404` 及 Webhook 刷新均已验通（2026-12-03 上线前未配置数据源，呈预期 `LoadError` / `503`） |
| `/root/mx-space/yozora-web/web.env`（`600`） | 已补齐小本子 4 个变量（共 7 个键） | 凭据仅存宿主机 `web.env`（`chmod 600`）；启用后台配置后仍可作为字段级/冷启动兜底，本文档严禁写入任何密钥明文 |
| GitHub Fine-grained PAT | **`yozora-notebook-readonly-perm`**（`No expiration`）已上线生效 | 仅限 `sin6626/KuonShin` 单仓 `Contents: Read-only`，永不过期；原 90 天到期 PAT `yozora-notebook-readonly`（原定 `2027-03-03` 到期）已于 **`2026-12-05` 吊销** |
| GitHub Push Webhook | `id 720179432` 已上线生效 | `sin6626/KuonShin` 推送 `main` 自动回调 `POST https://sin6626.me/api/webhooks/notebook` 触发缓存失效 |

**结论**：2026-12-04 已完成生产点亮与公网 7 项验通；2026-12-05 已将线上 PAT 升级为永不过期单仓只读 `yozora-notebook-readonly-perm` 并吊销旧 PAT `yozora-notebook-readonly`。新版 Core / Admin / Web 部署后，后续 PAT 轮换、仓库切换与 Webhook Secret 变更可直接在后台 **设置 → 真的小本子（`#/setting?group=notebook`）** 免重启完成；下方第 4 节 Step 0 – Step 5 保留作为冷机首次部署或应急重建容器的参考，第 5 节提供后台免重启运维 SOP。

---

## 2. `yozora-web` 容器真实运行参数与关键警示

> [!CAUTION]
> 1. **严禁使用 `docker restart yozora-web` 试图加载新环境变量**：`yozora-web` 由 `docker run --env-file /root/mx-space/yozora-web/web.env` 启动，`docker restart` **不会**重新读取 `web.env`，修改环境变量后**必须重建容器**。
> 2. **重建后必须挂载双网络**：`yozora-web` 同时接入 `bridge` 与 `core_mx-space`。创建新容器后**必须执行 `docker network connect core_mx-space yozora-web`**；漏掉 `core_mx-space` 会导致容器内网 `MIX_SPACE_INTERNAL_API_URL`（`http://mx-server:2333/api/v2`）不通。

以下参数已于 2026-12-03 通过 `docker inspect yozora-web` 只读确认：

| 参数 | 真实值 |
| --- | --- |
| 镜像 / 命令 / 工作目录 | `node:24-alpine` / `node server.js` / `-w /app/apps/web` |
| 代码挂载 | `-v "$(readlink -f /root/mx-space/yozora-web/current):/app"` |
| 重启策略、内存与用户 | `--restart unless-stopped --memory 400m --user 1000:1000` |
| 端口映射 | `-p 127.0.0.1:2324:3000` |
| 网络 | 默认 `bridge` + `docker network connect core_mx-space yozora-web` |
| 敏感环境变量文件 | `--env-file /root/mx-space/yozora-web/web.env` |
| 固定 `-e` 参数 | `NODE_ENV=production`、`HOSTNAME=0.0.0.0`、`PORT=3000`、`TZ=Asia/Shanghai`、`NEXT_TELEMETRY_DISABLED=1`、`MIX_SPACE_API_URL=https://sin6626.me/api/v2`、`NODE_OPTIONS=--max-old-space-size=300` |

---

## 3. 代码级配置与接口契约核对

以下键名、路径与请求头均已与当前 `main` 源码（`apps/web/lib/notebook-data.ts`、`apps/web/app/api/webhooks/notebook/route.ts`、`apps/web/app/api/notebook/media/[...path]/route.ts`）逐项核对：

| 环境变量 | 生产取值 | 校验规则与说明 |
| --- | --- | --- |
| `KUONSHIN_GITHUB_REPO` | `sin6626/KuonShin` | 匹配 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` |
| `KUONSHIN_GITHUB_REF` | `main` | 可选，默认 `main`；匹配 `^[A-Za-z0-9._/-]+$` 且不含 `..` |
| `KUONSHIN_GITHUB_TOKEN` | `<Fine-grained PAT>` | 机密；仅限 `sin6626/KuonShin` 单仓 `Contents: Read-only` |
| `NOTEBOOK_WEBHOOK_SECRET` | `<32 字节 hex>` | 机密；`POST /api/webhooks/notebook` 验签密钥（独立于 `MIX_SPACE_WEBHOOK_SECRET`） |

> 生产环境**禁止设置 `KUONSHIN_LOCAL_DIR`**（设置后会优先走本地文件系统而不访问 GitHub）。

- **Webhook 端点**：`POST https://sin6626.me/api/webhooks/notebook`
  - 签名头：`x-hub-signature-256`（必须严格匹配 `sha256=<64位十六进制>`，否则返回 `401`）；
  - 事件头：`x-github-event`（`ping` 返回 `200 {"event":"ping","revalidated":false}`；`push` 校验 `payload.ref === "refs/heads/main"` 后执行 `invalidateNotebookCache()` + `revalidateTag("notebook", { expire: 0 })`，返回 `200 {"event":"push","revalidated":true}`）；
  - 请求体：必须为 JSON 对象且 `≤ 1 MiB`（`Content-Type` 必须为 `application/json`，`x-www-form-urlencoded` 会返回 `400`）。
- **缓存与媒体代理**：远端 `notebook/index.json` 进程内缓存 1 小时（Webhook 推送即刻失效，失败冷却 3 秒，请求超时 5 秒）；图片代理 `/api/notebook/media/[...path]` 先查 `index.json` 白名单（未收录直接 `404`），落盘 `/tmp/notebook-media`（`64 MiB` LRU 上限、单图 `≤ 15 MiB`），匹配 `?v=<hash>` 时下发 `Cache-Control: public, max-age=31536000, immutable`。

---

## 4. 上线操作步骤（Step 0 – Step 5）

### Step 0：站长拍板现有示例条目

当前 `sin6626/KuonShin` 的 `notebook/index.json` 已有 2 条已发布示例条目与作者头像（`profile/avatar.webp`，`hash=d63ad289`）：

1. `20261201-moonlight-study`：复古黑胶封面插画（单图）；
2. `20261129-330-yuan`：《三百三十块》四页四格漫画（2×2 四格）。

- **保留作为首批公开内容**：直接进入 Step 1。
- **需要撤回或替换**：在本地 `KuonShin` 仓库撤回为草稿或新增条目并推送 `main` 后再执行后续步骤：
  ```bash
  cd /Users/sin/Documents/Project/SinProject/KuonShin
  node scripts/notebook.mjs unpublish <entry-id>
  node scripts/notebook.mjs check
  git add notebook/ && git commit -m "chore(notebook): 调整首批上线条目" && git push origin main
  ```

### Step 1：生成最小权限 GitHub Fine-grained PAT

1. 打开 GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. 按以下最小权限填写：
   - **Token name**：`yozora-notebook-readonly-perm`（建议按用途命名；线上已于 2026-12-05 停用并吊销旧 90 天 token `yozora-notebook-readonly`）
   - **Resource owner**：`sin6626`
   - **Expiration**：可选 `No expiration`（配合单仓只读最小权限）或自定义到期时间（若设过期时间，请同步记录到期前 7 天提醒）
   - **Repository access**：选 **`Only select repositories`** → 仅勾选 **`sin6626/KuonShin`**
   - **Permissions → Repository permissions**：仅将 **`Contents`** 设为 **`Read-only`**（其余全部保持 `No access`；`Metadata` 会随单仓自动附带只读）
3. 点击 **Generate token**，暂存在本地剪贴板，优先直接填入后台 **设置 → 真的小本子（`#/setting?group=notebook`）** 并点击「测试连接」保存（或按 Step 2 写入 `web.env` 作为兜底），**不要写入任何仓库文件或发送进公开聊天**。

### Step 2：生成 `NOTEBOOK_WEBHOOK_SECRET` 并写入 `web.env`

登录 `yozora-vps` 执行（通过 `read -rs` 读入 PAT，避免密钥回显或落入 shell 历史）：

```bash
ssh yozora-vps
```

```bash
set -euo pipefail
ENV_FILE=/root/mx-space/yozora-web/web.env

# 1) 保留权限备份现有 web.env
cp -p "$ENV_FILE" "${ENV_FILE}.before-notebook"

# 2) 防重复追加检查
if grep -qE '^(KUONSHIN_GITHUB_REPO|KUONSHIN_GITHUB_REF|KUONSHIN_GITHUB_TOKEN|NOTEBOOK_WEBHOOK_SECRET)=' "$ENV_FILE"; then
  echo "web.env 已包含部分小本子变量，请先手动核对后再修改" >&2
  exit 1
fi

# 3) 生成 32 字节 Webhook Secret（复制输出值，供 Step 4 填入 GitHub）
WEBHOOK_SECRET="$(openssl rand -hex 32)"
printf 'NOTEBOOK_WEBHOOK_SECRET（仅本次显示，用于 Step 4）：%s\n' "$WEBHOOK_SECRET"

# 4) 交互读取 GitHub Fine-grained PAT（不回显、不入历史）
read -rs -p "粘贴 Step 1 生成的 KUONSHIN_GITHUB_TOKEN 后回车: " GITHUB_TOKEN
echo
test -n "$GITHUB_TOKEN"

# 5) 追加写入并锁定 600 权限
{
  printf 'KUONSHIN_GITHUB_REPO=sin6626/KuonShin\n'
  printf 'KUONSHIN_GITHUB_REF=main\n'
  printf 'KUONSHIN_GITHUB_TOKEN=%s\n' "$GITHUB_TOKEN"
  printf 'NOTEBOOK_WEBHOOK_SECRET=%s\n' "$WEBHOOK_SECRET"
} >> "$ENV_FILE"
chmod 600 "$ENV_FILE"
unset GITHUB_TOKEN WEBHOOK_SECRET

# 6) 仅核对权限与键名（不打印密钥值），预期共 7 个键
ls -l "$ENV_FILE"
grep -o '^[^=]*' "$ENV_FILE"
```

预期键名清单（共 7 个，无重复、无 `KUONSHIN_LOCAL_DIR`）：
`MIX_SPACE_INTERNAL_API_URL`、`MIX_SPACE_WEBHOOK_SECRET`、`YOZORA_INTERNAL_KEY`、`KUONSHIN_GITHUB_REPO`、`KUONSHIN_GITHUB_REF`、`KUONSHIN_GITHUB_TOKEN`、`NOTEBOOK_WEBHOOK_SECRET`。

### Step 3：安全重建 `yozora-web` 容器（含双网络与自动回滚）

在 `yozora-vps` 写入并执行重建脚本 `/root/mx-space/yozora-web/rebuild-notebook.sh`。任何一步（启动、挂接 `core_mx-space`、首页/小本子/RSS 200 验证）失败都会打印失败行号与最近 25 行容器日志，并自动恢复旧容器 `yozora-web-pre-notebook`：

```bash
cat <<'EOF' > /root/mx-space/yozora-web/rebuild-notebook.sh
#!/usr/bin/env bash
set -euo pipefail

W=/root/mx-space/yozora-web
ENV_FILE="$W/web.env"
BACKUP=yozora-web-pre-notebook
CURRENT="$(readlink -f "$W/current")"

# 前置核查
test -d "$CURRENT/apps/web"
test -f "$ENV_FILE"
docker container inspect yozora-web >/dev/null
if docker container inspect "$BACKUP" >/dev/null 2>&1; then
  echo "[ERR] 备份容器 $BACKUP 已存在，请先确认并处理" >&2
  exit 1
fi
docker network inspect core_mx-space >/dev/null
for key in KUONSHIN_GITHUB_REPO KUONSHIN_GITHUB_REF KUONSHIN_GITHUB_TOKEN NOTEBOOK_WEBHOOK_SECRET; do
  grep -q "^${key}=." "$ENV_FILE" || { echo "[ERR] web.env 缺少 $key" >&2; exit 1; }
done
if grep -q '^KUONSHIN_LOCAL_DIR=' "$ENV_FILE"; then
  echo "[ERR] 生产 web.env 不得设置 KUONSHIN_LOCAL_DIR" >&2
  exit 1
fi

stopped=0
renamed=0
rollback() {
  local line="${1:-?}"
  local rc="${2:-?}"
  echo "[ERR] 第 ${line} 行重建或验通失败（exit=${rc}），最近 25 行容器日志：" >&2
  docker logs --tail 25 yozora-web >&2 || true
  echo "[ERR] 开始自动回滚到 $BACKUP..." >&2
  if [ "$renamed" -eq 1 ]; then
    docker rm -f yozora-web >/dev/null 2>&1 || true
    docker rename "$BACKUP" yozora-web
    docker start yozora-web
  elif [ "$stopped" -eq 1 ]; then
    docker start yozora-web
  fi
  echo "[OK] 已回滚至旧容器 yozora-web" >&2
  exit 1
}
trap 'rollback $LINENO $?' ERR

# 1) 停止旧容器并改名留作回滚
docker stop yozora-web
stopped=1
docker rename yozora-web "$BACKUP"
renamed=1

# 2) 按线上真实参数重建容器
docker run -d --name yozora-web \
  --restart unless-stopped \
  --memory 400m \
  --user 1000:1000 \
  -p 127.0.0.1:2324:3000 \
  --env-file "$ENV_FILE" \
  -e NODE_ENV=production \
  -e HOSTNAME=0.0.0.0 \
  -e PORT=3000 \
  -e TZ=Asia/Shanghai \
  -e NEXT_TELEMETRY_DISABLED=1 \
  -e MIX_SPACE_API_URL=https://sin6626.me/api/v2 \
  -e NODE_OPTIONS=--max-old-space-size=300 \
  -v "$CURRENT:/app" \
  -w /app/apps/web \
  node:24-alpine node server.js

# 3) 关键：接入 core_mx-space 内网（缺少会导致 http://mx-server:2333/api/v2 不通）
docker network connect core_mx-space yozora-web

# 确认双网络均已挂接（使用纯 bash 子串判断，避免 set -euo pipefail 下 grep -q 提前退出触发 SIGPIPE 141）
NETS="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' yozora-web)"
echo "[INFO] 容器网络: $NETS"
if ! [[ " $NETS " == *" bridge "* ]] || ! [[ " $NETS " == *" core_mx-space "* ]]; then
  echo "[ERR] 容器双网络未挂接完整: $NETS" >&2
  false
fi

# 4) 等待 loopback 首页就绪（最多 30 秒）
ready=0
for _ in $(seq 1 30); do
  if [ "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:2324/ || true)" = "200" ]; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" -eq 1 ]

# 5) 核验 /notebook 与 /notebook/feed.xml 均返回 200
#    使用纯 bash [[ ... == *...* ]] 替代 `... | grep -q`，避免 set -euo pipefail 下 grep -q 提前退出触发 SIGPIPE 141 误回滚
#    （若 PAT/配置有误，feed.xml 返回 503 并自动回滚）
NB_HTML="$(curl -fsS http://127.0.0.1:2324/notebook)"
if [[ "$NB_HTML" == *'真的小本子读取失败'* ]]; then
  echo "[ERR] /notebook 页面出现 LoadError" >&2
  false
fi
FEED_HEADERS="$(curl -fsSI http://127.0.0.1:2324/notebook/feed.xml)"
shopt -s nocasematch
if ! [[ "$FEED_HEADERS" == *'content-type: application/rss+xml'* ]]; then
  echo "[ERR] /notebook/feed.xml 响应头缺少 application/rss+xml" >&2
  false
fi
shopt -u nocasematch
FEED_XML="$(curl -fsS http://127.0.0.1:2324/notebook/feed.xml)"
if ! [[ "$FEED_XML" == *'<rss version="2.0"'* ]]; then
  echo "[ERR] /notebook/feed.xml 响应体缺少 <rss version=\"2.0\"" >&2
  false
fi

trap - ERR
echo "[OK] yozora-web 重建并验通成功（release: $(basename "$CURRENT")）"
echo "[INFO] 旧容器 $BACKUP 已保留作应急回滚；确认公网验收稳定后再手动执行: docker rm $BACKUP"
EOF
chmod 700 /root/mx-space/yozora-web/rebuild-notebook.sh
bash /root/mx-space/yozora-web/rebuild-notebook.sh
```

> 确认第 6 节公网 7 项全部验通并观察稳定后，再手动清理备份容器：`docker rm yozora-web-pre-notebook`。

### Step 4：在 `sin6626/KuonShin` 配置 GitHub Push Webhook

1. 打开 `https://github.com/sin6626/KuonShin` → **Settings** → **Webhooks** → **Add webhook**。
2. 按下表精确填写：
   - **Payload URL**：`https://sin6626.me/api/webhooks/notebook`
   - **Content type**：**`application/json`**（**必须修改**！GitHub 默认是 `application/x-www-form-urlencoded`，不改会被接收端以 `400 JSON 无效` 拒收）
   - **Secret**：填入 Step 2 生成的 `NOTEBOOK_WEBHOOK_SECRET`
   - **SSL verification**：保持 `Enable SSL verification`
   - **Which events would you like to trigger this webhook?**：选 **`Just the push event`**
   - **Active**：保持勾选
3. 点击 **Add webhook** 后，点开 **Recent Deliveries** 查看自动发出的第一条 `ping` 投递：
   - 预期状态码：`200`
   - 预期响应体：`{"event":"ping","revalidated":false}`

### Step 5：线上 i18n 核验与英/日文标题润色

`apps/web/lib/i18n/messages/zh.ts` 中的 40 个 `notebook.*` 词条与 `nav.notebook` 已随 `98f270c` 推送上线，当前 Core AI 机翻把 `notebook.title`（`真的小本子`）译为 EN `Zhen's Notebook`、JA `真的の小さなノート`。

1. **按需复跑原文同步**（仅在确认或更新 `zh.ts` 时需要，依赖本机 `.local/publish.json` 的 `prod` 配置）：
   ```bash
   cd /Users/sin/Documents/Project/SinProject/SinPersonalSpace
   node scripts/push-i18n-source.mjs --prod
   ```
2. **润色标题为 `Shin's Notebook` / `真の小さなノート`**（二选一，保存后 Core 会标为 `manual: true`，原文不变时 AI 不会覆盖，并经 `I18N_UPDATE` 自动刷新前台）：
   - **方式 A（后台界面，推荐）**：登录线上后台 → **AI → i18n**（`#/ai/i18n`）→ 左侧选择 `notebook` 分组 → 找到 `notebook.title`，将 `en` 改为 `Shin's Notebook`、`ja` 改为 `真の小さなノート` 后保存（顺手核对 `notebook.rssLabel` 与 `nav` 分组中的 `nav.notebook`）。
   - **方式 B（本机脚本直调 Core `PUT /ai/i18n/entries`）**：复用 `.local/publish.json` 中 `prod` 的 `api` 与 `token`（不在命令行暴露 token）：
     ```bash
     cd /Users/sin/Documents/Project/SinProject/SinPersonalSpace
     node --input-type=module -e '
       import { readFileSync } from "node:fs";
       import { coreUrl } from "./scripts/lib/core-url.mjs";
       const { prod } = JSON.parse(readFileSync(".local/publish.json", "utf8"));
       const updates = [
         { lang: "en", text: "Shin'\''s Notebook" },
         { lang: "ja", text: "真の小さなノート" },
       ];
       for (const u of updates) {
         const res = await fetch(coreUrl(prod.api, "/ai/i18n/entries"), {
           method: "PUT",
           headers: { "x-api-key": prod.token, "content-type": "application/json" },
           body: JSON.stringify({ keyPath: "ui.text", lookupKey: "notebook.title", ...u }),
         });
         console.log(u.lang, res.status, await res.text());
       }
     '
     ```

---

## 5. 后台免重启配置、轮换与内网安全规范

新版 Core / Admin / Web 上线后，小本子运行时配置按**字段级优先级**生效：

> **本地开发 `KUONSHIN_LOCAL_DIR`（生产禁用） ＞ 后台配置 `options.notebookOptions` ＞ 前台 `web.env` 环境变量 ＞ 默认值（`ref = "main"`）**

### 5.1 从 `web.env` 平滑迁移到后台配置（免重启 PAT 轮换）

1. **确认前置条件**：后台 **系统 → Webhook** 中指向 `https://sin6626.me/api/webhooks/mix-space` 的记录已勾选 **`OPTION_UPDATE`**（以及 `CONTENT_REFRESH`）。
2. **后台填写并预检**：登录后台 → **设置 → 真的小本子（`#/setting?group=notebook`）**，填写仓库 `sin6626/KuonShin`、分支 `main`、以及新签发的最小权限 PAT（如 `yozora-notebook-readonly-perm`）。
3. **保存前测试连接**：点击 **测试连接**，确认返回绿色成功条（显示已发布条目数、作者名与耗时）后再点击 **保存配置**。
   - 保存后 Core 会将密钥以 `$${mx}$$` 密文写入 MongoDB 与 Redis，并触发 `OPTION_UPDATE (key: "notebookOptions")` Webhook；
   - 前台 `POST /api/webhooks/mix-space` 收到后立即调用 `invalidateNotebookConfigAndCache()` + `revalidateTag("notebook", { expire: 0 })`，Proxy 404 预检、`/notebook` 页面、`/notebook/feed.xml`、媒体代理与 `/api/webhooks/notebook` 在数秒内同步切至新配置，**无需重启 `yozora-web`**。
4. **前台核对**：刷新 `https://sin6626.me/notebook`、`/notebook/feed.xml` 与一条图片代理链接确认 200 正常，并检查容器日志无 `[notebook] failed to fetch runtime config from Core`。
5. **`web.env` 留作兜底还是清理（二选一）**：
   - **推荐（保留作应急兜底）**：保留 `web.env` 中原有 4 个变量不动。正常情况下后台配置优先级更高；仅在冷启动时 Core 不可达、或运维手动清空后台密钥回滚时自动回落 `web.env`；
   - **彻底迁出（单点维护）**：若希望完全不在宿主机留存旧 PAT，可在确认后台接管稳定后吊销旧 PAT、从 `web.env` 删除 `KUONSHIN_*` / `NOTEBOOK_WEBHOOK_SECRET` 并在下次发布窗口重建容器（注意：清理后若冷启动时 Core 宕机，小本子会短暂降级显示 `LoadError`，待 Core 恢复 5 秒内自动恢复）。

### 5.2 Webhook Secret 轮换顺序与中间窗口说明

轮换 `POST /api/webhooks/notebook` 的签名密钥时，严格遵循以下顺序：

1. 在后台 `#/setting?group=notebook` 点击 **生成随机密钥**（生成 64 位 hex，保存前临时明文可见），**先点「复制」留存剪贴板**；
2. 点击 **保存配置**，等待前台经 `OPTION_UPDATE` 立即切换至新 Secret；
3. **立即**打开 `https://github.com/sin6626/KuonShin` → **Settings → Webhooks** → 编辑现有 Webhook，粘贴相同的新 Secret 并保存；
4. **中间窗口说明**：在「后台保存完成」到「GitHub 端保存完成」之间的数秒到数十秒窗口期内，若恰好有 `push` 事件投递，GitHub 仍会用旧 Secret 签名并收到 `401`（属预期保护行为）。补救方式：完成第 3 步后在 GitHub Webhook **Recent Deliveries** 对该次失败投递点击 **Redeliver** 即可秒级补刷；即使未手动重投，前台远端索引最坏在 1 小时 TTL 到期后也会自动刷新。

### 5.3 一键回滚至 `web.env`（零容器重启）

若后台新填写的 PAT / Secret 异常需要立刻回退到 `web.env` 兜底：

1. 进入后台 `#/setting?group=notebook`；
2. 对需要回退的密钥点击 **清空已保存密钥**（进入「待清空」状态，保存前可随时点「撤销清空」），如需同时回落仓库/分支也可将对应文本框清空；
3. 点击 **保存配置** → `OPTION_UPDATE` 立即通知前台刷新，清空的字段会在数秒内回落至 `web.env` 对应值，无需 SSH 登录服务器或重启容器。

### 5.4 容器网络与环境变量前提及排查

`yozora-web` 能从 Core 内网读取后台配置，**必须同时满足以下 3 项前提**：

1. 容器已同时挂接 **`bridge`** 与 **`core_mx-space`** 双网络；
2. `web.env` 已配置内网地址 **`MIX_SPACE_INTERNAL_API_URL=http://mx-server:2333/api/v2`**；
3. `web.env` 与 Core 容器两端配置了一致且长度 `≥ 32` 字符的 **`YOZORA_INTERNAL_KEY`**。

> [!WARNING]
> **缺少任何一项前提时，前台严禁向公网 `MIX_SPACE_API_URL` 发送 `x-yozora-internal-key`**，而是静默回落到 `web.env`（仅本地回环 `127.0.0.1` / `localhost` / `::1` 允许在未配 `MIX_SPACE_INTERNAL_API_URL` 时回退直连）。

排查当前到底走的是后台 Core 配置还是降级/静默回落：

```bash
ssh yozora-vps 'bash -s' <<'EOF'
set -euo pipefail
# 1) 确认 yozora-web 已挂接 bridge + core_mx-space 双网络
docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' yozora-web

# 2) 仅核对环境变量键名是否齐全（绝不打印密钥值）
grep -oE "^(MIX_SPACE_INTERNAL_API_URL|YOZORA_INTERNAL_KEY|MIX_SPACE_WEBHOOK_SECRET)=" /root/mx-space/yozora-web/web.env

# 3) 查看前台日志是否出现 Core 配置拉取告警（完全脱敏，仅打 reason）
docker logs --tail 100 yozora-web 2>&1 | grep -F "[notebook] failed to fetch runtime config from Core" || echo "OK: 最近 100 行日志无 Core 配置拉取告警"
EOF
```

常见脱敏日志 `reason` 含义：
- `reason=status_403`：两端 `YOZORA_INTERNAL_KEY` 不一致、长度 `< 32`、请求经过反向代理带了转发头，或 Core 侧来源 IP 不在私网/回环网段；
- `reason=status_503` / `reason=status_502` / `reason=timeout` / `reason=fetch_failed`：Core 正在重启或 `core_mx-space` 网络未连通。若此前已成功拉取过配置，前台会沿用 `lastKnownCoreConfig` 零中断撑过故障并进入 5 秒冷却，Core 恢复后自动同步；若为冷启动首次失败，则平滑回落 `web.env`；
- `reason=invalid_payload`：Core 返回结构不符（检查 Core 是否已升级到包含 `/internal/notebook-config` 的版本）。

### 5.5 `YOZORA_INTERNAL_KEY` 权限升级与安全边界

> [!IMPORTANT]
> **权限级别已升级**：早期 `YOZORA_INTERNAL_KEY` 仅用于让 `yozora-web` 服务端缓存重建跳过 Core 接口限流；启用本功能后，持有该密钥在内网可调用 `GET /internal/notebook-config` 读取小本子 GitHub PAT 与 Webhook Secret 明文。请按**与数据库/图床主密钥同等的高敏唯一凭据**保管。

- **真实纵深防线**：生产环境 OpenResty（Nginx）与 `mx-server` 同在 Docker 网桥内，不能仅凭源 IP 属于私网就视为可信。`YozoraInternalGuard` 强制叠加四重防线：
  1. `YOZORA_INTERNAL_KEY` 已配置且长度 `≥ 32` 字符，且 `x-yozora-internal-key` 常量时间（`timingSafeEqual`）完全一致；
  2. **拒绝携带任意代理转发头**（`x-forwarded-for`、`x-real-ip`、`cf-connecting-ip`、`x-client-ip`、`true-client-ip`、`forwarded` 等），彻底阻断任何经 OpenResty / Cloudflare 转发的公网流量；
  3. 读取底层 TCP **`req.raw.socket.remoteAddress`**（不受 Fastify `trustProxy: true` 影响），仅放行回环与 RFC1918/ULA 私网网段；
  4. 响应叠加 `@HttpCache.disable` + `@HTTPDecorators.Bypass` + `Cache-Control: private, no-store, no-cache, must-revalidate`、`CDN-Cache-Control: no-store`、`Vary: x-yozora-internal-key`，杜绝 Redis HTTP 缓存与 CDN 旁路缓存。
- **保管与轮换要求**：`web.env` 与 Core 环境变量文件必须锁定 `chmod 600`；怀疑泄露时必须同步在 Core 与 `yozora-web` 两端轮换新 64 位随机 hex，并同步在 GitHub 与后台轮换小本子 PAT 与 Webhook Secret。
- **云函数安全附注**：Mix Space 云函数运行时可通过 `config.get` 读取 Core 配置，但云函数仅站长本人有权限编写；**严禁在任何公开可访问的云函数中读取、打印或透出 `notebookOptions`**。

---

## 6. 上线后 7 项验通命令

以下前 6 项可在本机直接执行，第 7 项检验 Webhook 实时刷新：

```bash
# 1) /notebook 返回 200，包含头像代理地址与首批条目，且无读取失败提示
NB_HTML="$(curl -fsS https://sin6626.me/notebook)"
printf '%s' "$NB_HTML" | grep -oE '/api/notebook/media/profile/avatar\.webp\?v=[a-f0-9]+|20261201-moonlight-study|20261129-330-yuan' | sort -u
printf '%s' "$NB_HTML" | grep -q '真的小本子读取失败' && echo "FAIL: 出现 LoadError" || echo "OK: HTTP 200 且无 LoadError"

# 2) /en/notebook 返回 200 并核对 <title>
EN_HTML="$(curl -fsS https://sin6626.me/en/notebook)"
printf '%s' "$EN_HTML" | grep -o '<title>[^<]*</title>'

# 3) /ja/notebook 返回 200 并核对 <title>
JA_HTML="$(curl -fsS https://sin6626.me/ja/notebook)"
printf '%s' "$JA_HTML" | grep -o '<title>[^<]*</title>'

# 4) /notebook/feed.xml 返回 200 + application/rss+xml，且含合法 RSS 条目
curl -fsSI https://sin6626.me/notebook/feed.xml | grep -iE '^(http/|content-type:)'
curl -fsS https://sin6626.me/notebook/feed.xml | grep -E '<rss version="2\.0"|<item>' | head -n 3

# 5) 媒体代理头像返回 200 + image/webp + immutable（若 Step 0 更换过头像，替换 v= 后的 hash）
curl -fsSI 'https://sin6626.me/api/notebook/media/profile/avatar.webp?v=d63ad289' \
  | grep -iE '^(http/|content-type:|cache-control:|accept-ranges:|x-content-type-options:)'

# 6) 非法日期参数返回真实 HTTP 404（非 200 软 404）
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' 'https://sin6626.me/notebook?day=2026-02-30'
```

**第 7 项：Webhook push 触发秒级缓存刷新**

- **方式 A（真实推送闭环）**：在 `sin6626/KuonShin` 推送一次真实提交到 `main` → 在 GitHub `Settings → Webhooks → Recent Deliveries` 确认该次 `push` 返回 `200` 且响应体为 `{"event":"push","revalidated":true}` → 刷新 `https://sin6626.me/notebook` 确认秒级生效。
- **方式 B（不产生 Git 提交的签名自测，在 `yozora-vps` 执行）**：从 `web.env` 在内存中读取 `NOTEBOOK_WEBHOOK_SECRET` 签发一条 `push` 请求，顺带验证错签名被 `401` 拦截：

```bash
ssh yozora-vps 'bash -s' <<'EOF'
set -euo pipefail
SECRET="$(sed -n 's/^NOTEBOOK_WEBHOOK_SECRET=//p' /root/mx-space/yozora-web/web.env)"
BODY='{"ref":"refs/heads/main"}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')"

echo "=== 合法签名（预期 200 {\"event\":\"push\",\"revalidated\":true}）==="
curl -sS -w '\nHTTP %{http_code}\n' -X POST https://sin6626.me/api/webhooks/notebook \
  -H 'Content-Type: application/json' \
  -H 'X-GitHub-Event: push' \
  -H "X-Hub-Signature-256: $SIG" \
  --data "$BODY"

echo "=== 错误签名（预期 401）==="
curl -sS -w '\nHTTP %{http_code}\n' -X POST https://sin6626.me/api/webhooks/notebook \
  -H 'Content-Type: application/json' \
  -H 'X-GitHub-Event: push' \
  -H 'X-Hub-Signature-256: sha256=0000000000000000000000000000000000000000000000000000000000000000' \
  --data "$BODY"
EOF
```

最后顺手检查容器日志与内存占用（`yozora-vps`）：

```bash
ssh yozora-vps 'docker logs --tail 30 yozora-web && docker stats --no-stream yozora-web'
```

预期无 `[notebook] failed to load index`，容器内存远低于 `400MiB` 上限。

---

## 7. 日常发布 SOP 与应急回滚

### 7.1 日常发布 SOP（零重建、零重启容器）

1. **起草与审批**：久遠真先在对话中起草正文、标签与配图方案，展示给站长（Sin）审阅确认。
2. **预检与写入（`KuonShin` 本地仓）**：
   ```bash
   cd /Users/sin/Documents/Project/SinProject/KuonShin

   # 1) --dry-run 预检（自动执行隐私禁词拦截与图片 WebP 压缩预览）
   node scripts/notebook.mjs new \
     --slug <short-slug> \
     --content "<正文>" \
     --tag <标签1> --tag <标签2> \
     --image /path/to/pic.png --alt "<图注>" \
     --dry-run

   # 2) 确认无误后正式写入并编译 notebook/index.json
   #    （或省略 --publish 先落草稿，审完再执行 node scripts/notebook.mjs publish <id>）
   node scripts/notebook.mjs new \
     --slug <short-slug> \
     --content "<正文>" \
     --tag <标签1> --tag <标签2> \
     --image /path/to/pic.png --alt "<图注>" \
     --publish

   # 3) 整库一致性与隐私禁词复检
   node scripts/notebook.mjs check
   ```
3. **推送即生效**：核对 `git diff` 无误后提交并推送 `git push origin main`。GitHub Webhook 自动回调 `POST https://sin6626.me/api/webhooks/notebook` 清空 `yozora-web` 缓存，新条目秒级上线（即便 Webhook 偶发抖动，1 小时 TTL 也会自动刷新）。
4. **单条撤回**：如需下架单条已发布动态，无需操作服务器，直接执行 `node scripts/notebook.mjs unpublish <id>` 并推送 `KuonShin/main` 即可；该条目及其配图将立即从 `index.json` 与媒体白名单移除。

### 7.2 30 秒应急回滚（容器 / 环境变量级）

若仅需回退后台刚修改的小本子配置，优先直接按 **第 5.3 节** 在后台点击「清空已保存密钥」并保存（秒级回落 `web.env`，零容器重启）。仅在需要回滚容器镜像或整套环境变量时使用下方方案：

- **方案 A：备份容器 `yozora-web-pre-notebook` 仍在（约 5 秒切回）**
  ```bash
  ssh yozora-vps 'set -euo pipefail
    docker container inspect yozora-web-pre-notebook >/dev/null
    docker stop yozora-web
    docker rm yozora-web
    docker rename yozora-web-pre-notebook yozora-web
    docker start yozora-web
    for _ in $(seq 1 15); do
      [ "$(curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:2324/ || true)" = "200" ] && echo "OK: HTTP 200" && exit 0
      sleep 1
    done
    exit 1'
  ```
- **方案 B：备份容器已清理，从 `web.env` 移除 4 个小本子变量并重建（约 20 秒）**
  ```bash
  ssh yozora-vps 'set -euo pipefail
    W=/root/mx-space/yozora-web
    # 恢复上线前 web.env（或手动移除 KUONSHIN_* 与 NOTEBOOK_WEBHOOK_SECRET 四行）
    cp -p "$W/web.env.before-notebook" "$W/web.env"
    chmod 600 "$W/web.env"
    CURRENT="$(readlink -f "$W/current")"
    docker stop yozora-web && docker rm yozora-web
    docker run -d --name yozora-web --restart unless-stopped --memory 400m --user 1000:1000 \
      -p 127.0.0.1:2324:3000 --env-file "$W/web.env" \
      -e NODE_ENV=production -e HOSTNAME=0.0.0.0 -e PORT=3000 -e TZ=Asia/Shanghai -e NEXT_TELEMETRY_DISABLED=1 \
      -e MIX_SPACE_API_URL=https://sin6626.me/api/v2 -e NODE_OPTIONS=--max-old-space-size=300 \
      -v "$CURRENT:/app" -w /app/apps/web node:24-alpine node server.js
    docker network connect core_mx-space yozora-web
    for _ in $(seq 1 30); do
      [ "$(curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:2324/ || true)" = "200" ] && echo "OK: HTTP 200" && exit 0
      sleep 1
    done
    exit 1'
  ```

### 7.3 常见故障速查

| 现象 | 最常见原因 | 处理方式 |
| --- | --- | --- |
| 日志仍报 `code=source_unconfigured` | 后台未配置且 `web.env` 未生效（或改了 `web.env` 后只执行了 `docker restart`） | 优先在后台 `#/setting?group=notebook` 填写并测试保存；若依赖 `web.env` 兜底，必须按 Step 3 重建容器，不可用 `docker restart` |
| 日志报 `remote_fetch_failed (401/403/404)` | PAT 过期/吊销、未授权 `sin6626/KuonShin` 或缺 `Contents: Read-only` | 在 GitHub 重新签发单仓只读 PAT → 进入后台 `#/setting?group=notebook` 替换 PAT → 点击「测试连接」确认成功 → 保存即秒级生效（无需重启容器）；若仍沿用 `web.env` 兜底再同步更新 |
| 后台保存后前台未生效，仍用旧 `web.env` | 未在后台 Webhook 勾选 `OPTION_UPDATE`，或 `yozora-web` 缺少 `core_mx-space` / `MIX_SPACE_INTERNAL_API_URL` / `YOZORA_INTERNAL_KEY` | 先按第 5.4 节核查双网络、环境变量与日志 `reason=`；再确认后台 Webhook 已勾选 `OPTION_UPDATE` 与 `CONTENT_REFRESH` |
| 日志报 `failed to fetch runtime config from Core (reason=status_503/timeout)` 但前台仍正常 | Core 正在重启或瞬时抖动，前台已自动沿用 `lastKnownCoreConfig` 降级 | 等待 Core 恢复即可，5 秒冷却到期后自动重新同步；如持续出现请检查 `mx-server` 健康状态与 `core_mx-space` 网络 |
| 小本子正常但主站文章/手记异常 | 重建容器后漏连 `core_mx-space` 网络 | 补执行 `docker network connect core_mx-space yozora-web` |
| Webhook 投递返回 `400` | GitHub Content type 未改为 `application/json` | 到 GitHub Webhook 设置切换为 `application/json` |
| Webhook 投递返回 `401` | GitHub Secret 与当前生效的 Secret（后台配置优先于 `web.env`）不一致，或轮换窗口期内的旧投递 | 核对后台 `#/setting?group=notebook` 与 GitHub Webhook 两端 Secret（按第 5.2 节轮换顺序操作），并在 GitHub Recent Deliveries 重投 |
