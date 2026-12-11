# 站长“正在用 / 在听”

页头左边是头像（首页链接），右边是站名区。站长在电脑前时，站名停 6 秒后向上滚成“正在用的 App 图标 + 音频条”，停 14 秒（一个周期里占七成）再滚回站名，如此轮流。放歌时音频条舒缓地跳，没放歌时是几颗安静的点。这一格始终是站名的宽度，导航不会跟着挪。

鼠标移到图标上（键盘聚焦、触屏点一下也行）弹出一张字条：用首屏的霞鹜文楷写一句话，比如“Sin 正开着 [Chrome 图标] Google Chrome，耳机里是颜人中的《晚安》。”（App 名和歌名加重，主语是后台个人资料里的站长名字）；放歌时下面一行是放歌软件的图标（网易云、Apple Music、Spotify 等，lib/app-icons.ts 认得的；认不得时是一张很小的、在转的唱片）+ 进度线 + “1:20 / 4:49”，播放器没给进度时图标跟在句尾；没放歌时是“……，此刻很安静。”。中日文只在标点处换行。字条和夜航岛胶囊一样，浅色深色主题下都是深色。不显示 App 用了多久（站长明确不要被计时，云函数也不记）。站名区在头像链接外面，悬停它不会点亮头像。岛一开始变形（换状态，或收拢、播报前先淡出内容）卡片就在原地用 0.09 秒淡出，和岛上内容一起收起，不跟着图标飞走；鼠标在卡片上也算在岛上，所以往下读时展开岛、打开卡片再移到卡片上，岛不会收拢。

顶部铺开和往下滚后的深色导航条里都会滚；读文章收成小胶囊时不滚，改成头像外圈的月光慢慢呼吸。没有图标时显示 App 名首字的小方块。调试页“页头站名滚动”有三个写死数据的示例。

## 链路

1. 站长 Mac 上的 [Yohaku Companion](https://github.com/Innei/YohakuCompanion)（菜单栏小工具，Apple Silicon、macOS 15 以上）读系统的“最前面的 App”和“正在播放”，按它自己的隐私规则过滤后，每隔几秒（默认 10 秒）用“MixSpace 兼容通道”POST 给 Core。输入速率由本仓库独立的纯原生 macOS 菜单栏工具 `Yozora Pulse`（`tools/companion-mac/`，详见 [companion-mac-prd.md](./companion-mac-prd.md) 与 [tools/companion-mac/README.md](../tools/companion-mac/README.md)）向同一端点仅 POST `typing` 独立通道（只传 `{"active": true, "cps": <number>}` 或 `null`，不传任何按键字符或窗口标题，也不触碰 `process` / `media`）。
2. Core 的云函数 `/fn/ps/update`（源码 `scripts/functions/ps-update.ts`）校验密钥后按通道隔离写入 Redis，互不覆盖或续期对方键：
   - `process` / `media` 通道：只留 App 名、https 图标，以及歌名、歌手、播放器、时长、进度和采样时间（不记 App 用了多久），存进 Redis（两分钟过期）。换了 App、换了歌或进度比推算的差 5 秒以上（拖动了进度）时广播 `fn#ps-update` / `fn#media-update`。窗口标题不存不播。心跳时“同一首歌、进度数字没变”沿用第一次收到它的时间。
   - `typing` 通道：独立 Redis 键，TTL 为 **10 秒**；`cps` 截断至 `[0, 20]` 并取整到 `0.5` 一档，剥离其余任何多余字段。非法形状保持原状不动；仅显式 `typing: null`、`active: false` 或 `cps <= 0` 删除 `typing` 键并广播 `fn#typing-update: null`。不触发广播的心跳只续 Redis TTL、不覆写上次广播基准，保证匀速打字每 `<= 4` 秒稳定续播一次，速率累计变化 `>= 0.5` 立即广播 `fn#typing-update`。`DELETE /fn/ps/update` 同时清空三键；`GET /fn/ps/update` 聚合返回 `{ processInfo, mediaInfo, typingInfo }`。
3. 前台由 `apps/web/lib/presence-store.ts` 在 `Notifications` 下单源拉取与监听广播（页面加载仅发 1 次 `GET /fn/ps/update`，带 `credentials: "omit"`、不加 `?t=`，每分钟及 `visibilitychange` 重读；按本机接收时刻计打字寿命：WebSocket 12 秒、GET 快照 5 秒，未过期 WebSocket 不被 15 秒接口缓存快照 `null` 覆盖；单 `setTimeout` 到期重算）。
   - 页头 `components/owner-presence.tsx`（根布局 `SiteName`）只订阅 `app` 和 `media`，保持原有 6s/14s 滚动、悬停卡片、读屏（`aria-describedby`）与阅读胶囊光圈呼吸逻辑不变。
   - 右下角全站状态伴侣（`components/companion.tsx` + `components/companion-host.tsx`，方向 C 小夜灯，详见 [companion-prd.md](./companion-prd.md)）消费同一共享 store，通过 `lib/companion-states.ts` 派生 `typing / thinking / idle / sleep` 四态（听歌氛围仅叠加在 `idle` 上，仅显示泛化文案、绝不露出具体 App 名或歌名），摆放统一由 `lib/companion-layout.ts` 计算：
     - **桌面端（宽度 ≥ 640px）一直完整坐在右下角**（站长 2026-12-11 定，取代冻结 PRD 2.4 节 D1 的“右边空隙不够就收进 32px 细带”）。不量正文右沿、不会因为侧栏、首页两栏、页脚、小本子、一言星空自动收起；只有访客自己点右下角的小夜灯才收起，偏好照旧存在 `localStorage` 的 `yozora.companion.collapsed`。
     - 人物和文案不接鼠标（`pointer-events: none`），压在她身后的链接、目录、点赞 / 评论 / 分享照常点得到；鼠标移到她身上（人物那一块，不含小夜灯）时 `companion-host.tsx` 用一个 `pointermove` 监听判断，只在“在不在她身上”翻转时更新一次，给根加 `data-yield`，人物淡到 0.2 让出视线（180ms），移开或移到小夜灯上就回来，移到小夜灯上时清晰并显示文案。
     - 照旧让开底部固定的东西：窄屏（< 90rem）文章页的阅读工具条（上沿 +12px，滚动收起时落回）。
     - **手机竖屏（< 640px）不变**：默认收起成 32px 小夜灯；`/notebook` 收进索引贴空档（窄屏、英文退回页码上沿 +12px），`/notebook`、`/says` 点小夜灯只临时探头（点外面或 Esc 收回）；一言弹卡、小本子页码同帧让开（一下子挪 80px 以上时熄灯换位）。

Mac 睡眠、锁屏、关机或 Companion 退出后，打字态最多约 12 秒回落，App/音乐最多约三分钟离线，伴侣切为 `sleep` 留在右下角。

## 开源开关与伴侣图集配置（`theme/yozora.companion`）

全站状态伴侣默认关闭，不在公开仓库提交私有角色图集。离线素材规范化由 `scripts/prepare-companion-assets.mjs` 将 4 组原图归一化至 `384×384`（桌底基线 `y = 380`）并输出带 8 位内容哈希的 WebP 到 `.local/companion-assets/`（已 `.gitignore`），上传图床后在后台“配置与云函数”的 `theme/yozora` 片段加入：

```json
{
  "companion": {
    "typing": "https://img.sin6626.me/companion/typing.<hash8>.webp",
    "idle": "https://img.sin6626.me/companion/idle.<hash8>.webp",
    "thinking": "https://img.sin6626.me/companion/thinking.<hash8>.webp",
    "sleep": "https://img.sin6626.me/companion/sleep.<hash8>.webp"
  }
}
```

- 4 个地址须齐全且为 `https://`（或开发期同源安全路径），设为 `null` 或 `enabled: false` 即关闭，全站零渲染、零图集请求；
- 开发环境 `/debug` 面板在未配置时自动通过 `/api/debug/companion/[file]` 读取本机 `.local/companion-assets/` 预览（生产环境该路由固定返回 404）。

## 上线顺序

发布伴侣与 `typing` 通道时按冻结 PRD（[companion-prd.md](./companion-prd.md) 8.3 节）的顺序操作（本轮禁止触碰线上，待站长明确放行后执行）：

1. 先构建并部署前台代码（兼容线上云函数尚未返回 `typingInfo` 的阶段，且因 `theme/yozora.companion` 未配置默认关闭）；
2. 再用 `--prod` 更新线上云函数 `ps-update.ts`（`NODE_USE_ENV_PROXY=1 node scripts/install-ps-function.mjs --prod`），并执行 `NODE_USE_ENV_PROXY=1 node scripts/push-i18n-source.mjs --prod` 推送 `companion.*` 中文源、人工核对英日译文；
3. 最后上传 `.local/companion-assets/*.webp` 至 R2 并在后台 `theme/yozora` 片段填入 `companion` 四个图床地址开启展示。

第 3 步之前和执行时有两条红线（2026-12-11 Advisor 终审补录）：

- **图床必须允许跨域。** 伴侣的屏幕光和月光描边（`.companion-light` / `.companion-moon`）把精灵图当 CSS `mask` 用，浏览器按 CORS 方式取遮罩图；线上图在 `img.sin6626.me`、站点在 `sin6626.me`，是跨域。图床没有返回 `Access-Control-Allow-Origin` 时角色照常显示，但光效全部失效（方向 C 就是“光是状态”）。同一张图还会被背景图以非 CORS 方式请求，Cloudflare 缓存不按 `Origin` 区分，所以在 Cloudflare 上给 `img.sin6626.me` 加一条**固定响应头**的 Transform Rule（`Access-Control-Allow-Origin: *` 或站点域名），不要只靠 R2 的 CORS 规则。开启前用 `curl -sI` 对同一张图分别带 `Origin: https://sin6626.me` 和不带各请求一次，两次都要有这个响应头。开发预览和 `scripts/e2e/companion.mjs` 用的是同源的 `/api/debug/companion/`，测不到这条。
- **传完图 60 分钟内写片段。** `NODE_USE_ENV_PROXY=1 node scripts/prepare-companion-assets.mjs --upload --prod` 走的是 Core 的 `POST /files/upload?type=image`（不是直接传 R2），Core 每小时清理上传超过 60 分钟、还没被引用的图；后台保存片段时 Core 才把里面的 `https` 地址登记为已引用。所以上传后 **60 分钟内**把脚本最后打印的 `companion` 四个实际地址原样写进后台 `theme/yozora` 片段（地址前缀由线上图床设置决定，以脚本打印为准），超时就重新上传。

## 安装云函数

```bash
node scripts/install-ps-function.mjs
```

第一次运行会生成密钥，存在 `.local/presence.json`（不进 git，权限 600）。重复运行只更新函数代码、密钥不变；`--rotate-key` 换新密钥；`--prod` 装到线上（读 `.local/publish.json` 的 prod 配置）；`--dry-run` 只看不写。

2026-11-03 已装到线上（`NODE_USE_ENV_PROXY=1 node scripts/install-ps-function.mjs --prod`，本机直连线上常被断开所以走系统代理），线上密钥是 `.local/presence.json` 的 `prod.key`，和本地的分开。复制线上密钥（不显示在终端里）：`node -e 'process.stdout.write(require("./.local/presence.json").prod.key)' | pbcopy`。Companion 只能填一个地址，改成线上后本地开发的页头就收不到状态了。

## 配置 Yohaku Companion

在 Companion 的 Settings → Destinations → MixSpace 里填：

- Endpoint：`http://127.0.0.1:2333/fn/ps/update`（线上是 `https://api.sin6626.me/api/v2/fn/ps/update`，注意带 `/api/v2`；Companion 只允许本机用 http）
- API Token：`.local/presence.json` 里对应环境的 `key`
- Request Method：POST

建议：General 里开 Applications 和 Media Playback，关掉 Window Titles；不想公开的 App（微信、游戏等）在 Privacy & Rules 里设成 Hide，或用 Alias 改个名字。

App 图标由 Companion 传到图床（Destinations → Application Icon Hosting），和后台“设置 → 存储 → 图床设置”用同一个 S3：

- Bucket `blog-images`，Region `auto`，Access Key / Secret Key 用站长建的 R2 令牌（站长自己填）
- Advanced：S3 Endpoint `https://0465a84ddda4391f76e6230e4953407c.r2.cloudflarestorage.com`（Cloudflare R2），Object Path `app-icons`，Public URL Prefix `https://img.sin6626.me`；Bucket `blog-images`，Access/Secret Key 用站长建的 R2 令牌（2026-11-10 从 MinIO 换到 R2，原来是 `https://s3.sin6626.me` + `mx-images`）
- 保存后打开 Enabled 再保存，用 Upload Test Icon… 验证公开地址能访问

Companion 传的图标是 32×32 的 PNG（它读 macOS 图标时用的默认尺寸，改不了），放大会糊。所以常见 App 改用离线图标集里的矢量标志：`apps/web/lib/app-icons.ts` 是“App 名 → 图标”对照表（Chrome、Edge、Safari、VS Code、Cursor、Claude、微信、QQ、网易云音乐等 30 多个，中英文名都列），`/api/app-icon/<key>`（`app/api/app-icon/[key]/route.ts`）在服务端把标志画到 macOS 风格的圆角白底上，返回 SVG（地址带版本号，缓存一年）。认不得的 App 仍用 Companion 的小图标，按原大小放在玻璃底上，不拉大；都没有时显示首字。新 App 在对照表里加一行即可。Core 每小时的孤儿图片清理只删通过 Core 上传、有记录的文件，Companion 直接传的图标不会被删。

## macOS 输入速率采集器（Yozora Pulse）

本仓库在 `tools/companion-mac/` 维护独立的纯原生 Swift 6 菜单栏工具 `Yozora Pulse`（Bundle ID 为 `me.sin6626.yozora-pulse`），运行期配置保存在 `~/.config/yozora-companion/config.json`（目录 `0700`，文件 `0600`），与 `Yohaku Companion` 互不干扰。

- 仅构建到 `tools/companion-mac/dist/YozoraPulse.app`：`bash tools/companion-mac/scripts/build.sh`
- 构建并安装到 `/Applications/YozoraPulse.app`：`bash tools/companion-mac/scripts/build.sh --install`（推荐用钥匙串自签名代码签名证书并传 `CODESIGN_IDENTITY="<证书名>"` 避免重编丢授权；ad-hoc 重装排查与已知限制见 [tools/companion-mac/README.md](../tools/companion-mac/README.md)）
- 生成本机配置文件：`node tools/companion-mac/scripts/init-config.mjs --prod`（默认 `--local`；支持 `--dry-run` 预览与 `--force` 更新并保留既有 `paused`；脚本复用 `scripts/lib/core-url.mjs` 拼接 `.local/publish.json` 的 `api` 并取 `.local/presence.json` 的 `key`，不使用也不输出后台管理 `token`，终端不回显密钥）

## 测试

- `node scripts/verify-presence.mjs`：云函数的密钥、分通道隔离与独立 TTL（10s/120s）、0.5 档清洗与隐私剥离、4s 匀速续播与缓升节流、非法形状不动、`DELETE` 全清，前台解析（`pnpm verify`）
- `node scripts/verify-companion.mjs`：伴侣 4 态纯函数状态机、本机寿命时钟（WS 12s / 快照 5s）、单 `setTimeout` 调度、`ready` 防闪、播报 30s 限流、听歌仅叠 `idle`、`cpsToFrameMs` 曲线、全路由×视口 `computeCompanionPlacement` 与 `lang="zh-CN"` 回退（`pnpm verify`）
- `node scripts/verify-companion-assets.mjs`：离线图集归一化换算、体积预算（`1 KB = 1000 字节`）与两次运行幂等性校验
- `pnpm e2e:companion`（`scripts/e2e/companion.mjs` + `companion-motion.mjs`）：开源默认关闭、图集 200 与像素非空、伴侣子树隐私零泄露、12/1 cps 步进比、`idle` 5 秒 rAF=0、桌面端各页面一直展开且点击穿透、1440 鼠标移上淡开让路、手机避让与间距、View Transition 换页（含 flushSync 警告即失败）、503 稳态 `sleep` 与单次加载 GET 计数；`companion-motion.mjs` 在调试页测抬升快落回慢、熄灯换位、文案垫底对比度、换座不跳、停手收尾同步、读屏冒号、淡开让路
- `node scripts/e2e/owner-presence.mjs`：调试页示例的 6/14 秒节奏、宽度不变、图标/首字/跳动音频条/安静的点、字条的句子与文楷字体、矢量图标、小唱片在转和进度线、“此刻很安静。”不断行、悬停不点亮头像、卡片开着不滚、减少动态效果；真实页头在浏览器里拦截 GET、断开 WebSocket（不受站长实时上报干扰，也不写 Core）检查滚动、导航不挪、读屏描述、胶囊里光圈呼吸（`pnpm e2e`，需要 `pnpm dev`）
- Core：`apps/core/test/src/modules/serverless/serverless.service.spec.ts` 里 `throws` 保留状态码、`cache.del` 真的删除两条
- `node scripts/e2e/header-smooth.mjs`：夜航岛切换时头像大小不变、外框不冲过头（`pnpm e2e`）
- `bash tools/companion-mac/scripts/test.sh`：`Yozora Pulse` 无头门禁（R9 协议与隐私 API 静态扫描、Core 单测与 `127.0.0.1` 回环 mock HTTP 集成测试、应用打包签名与 `plutil`/`codesign`/`otool -L`/`nm -u` 检查、`init-config.mjs` 隔离临时目录测试；不拉起 GUI、不弹权限窗）
