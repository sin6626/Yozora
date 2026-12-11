# Yozora Pulse (`tools/companion-mac`)

`Yozora Pulse` 是一个纯原生 macOS 菜单栏输入速率工具，使用 Swift 6 与系统框架 `Foundation`、`AppKit`、`CoreGraphics`、`Carbon` 编写，无第三方依赖。它与 `Yohaku Companion` 独立运行，互不修改配置，仅向 `/fn/ps/update` 的 `typing` 独立通道发送纯数字速率，驱动站点右下角状态伴侣按真实节奏播放打字帧。

需求与完整状态机规格见 [docs/companion-mac-prd.md](../../docs/companion-mac-prd.md)。

## 隐私与协议边界

- 仅订阅 5 类只读事件：`keyDown`（权重 `1.0`）、`leftMouseDown` / `rightMouseDown` / `otherMouseDown`（权重 `1.0`）、`scrollWheel`（每 `250ms` 节流计 `0.5`）。不订阅鼠标移动、拖拽或修饰键事件。
- 回调仅读取 `keyboardEventAutorepeat`（过滤长按自动连发）与 `scrollWheelEventMomentumPhase`（过滤触控板松手惯性）两个生命周期标志。绝不读取、存储或上传键码、字符、修饰键状态、鼠标坐标、滚动位移、前台应用名、窗口标题或剪贴板。
- 密码输入框开启安全输入时，主线程通过 `IsSecureEventInputEnabled()` 直接丢弃事件，不计入速率与本地计数。
- 本次与今日计数仅保存在进程内存，跨本地零点清零今日计数，退出后重置，不写入磁盘或网络。
- 4.0 秒滑窗累计权重达到 `2.0` 后进入活跃态，停手 `3.5` 秒立即发送 `{"key":"...","typing":null}`；持续活跃时每 `2.2` 秒心跳一次，变速达 `1.0/s` 且距上次上报满 `1.0` 秒提前上报。
- 所有请求写死为 `POST`，使用 `URLSessionConfiguration.ephemeral`，不携带 Cookie、`Authorization` 或 `x-api-key`，拦截全部 HTTP 重定向，默认继承 macOS 系统代理。请求体顶层键严格限定为 `["key", "typing"]`，清空时显式编码 `"typing": null`，绝不触碰 `Yohaku Companion` 的 `process` 与 `media` 通道。
- `endpoint` 仅允许 `https://` 或本机回环 `http://`（`127.0.0.1`、`localhost`、`::1`）。

## 目录结构

```text
tools/companion-mac/
├── Info.plist
├── README.md
├── Sources/
│   ├── Core/    # 仅 import Foundation，无默认用户目录路径
│   └── App/     # AppKit 菜单栏壳层、独立 RunLoop 线程 EventTap、生命周期监听、单文件 LaunchAgent
├── Tests/       # 零依赖 Core 单元测试与回环 mock HTTP 集成测试
└── scripts/
    ├── build.sh         # 编译、组装 tools/companion-mac/dist/YozoraPulse.app 并签名
    ├── init-config.mjs  # 从本机 .local 凭据生成 ~/.config/yozora-companion/config.json
    ├── mock-server.mjs  # 仅 test.sh 使用的临时 127.0.0.1 回环测试服务
    └── test.sh          # 静态门禁、Core 单测、mock HTTP 集成测试、打包、二进制与配置脚本校验
```

## 构建与安装

仅构建到 `tools/companion-mac/dist/YozoraPulse.app`（要求 macOS 14.0+ 与 Swift 6）：

```bash
bash tools/companion-mac/scripts/build.sh
```

构建并安装到 `/Applications/YozoraPulse.app`：

```bash
bash tools/companion-mac/scripts/build.sh --install
```

### 推荐：使用自签名代码签名证书（避免重编丢授权）

本机无代码签名证书时，`build.sh` 默认使用 ad-hoc 签名（`-`）。ad-hoc 签名下每次重新编译都会改变二进制 CDHash，导致 macOS 输入监控授权失效。

推荐先在 **钥匙串访问** 中创建一次本地代码签名证书：

1. 打开 **钥匙串访问**，进入菜单 **证书助理 > 创建证书**。
2. 填写名称（例如 `YozoraPulse Local`），**身份类型** 选 **自签名根证书**，**证书类型** 选 **代码签名**。
3. 使用该证书构建并安装：

```bash
CODESIGN_IDENTITY="YozoraPulse Local" bash tools/companion-mac/scripts/build.sh --install
```

### ad-hoc 重装后的授权排查

若使用默认 ad-hoc 签名重装后应用提示未授权，或系统设置已勾选却收不到按键：

1. 先退出正在运行的 `Yozora Pulse`。
2. 在终端重置该应用的输入监控记录：

```bash
tccutil reset ListenEvent me.sin6626.yozora-pulse
```

3. 打开 **系统设置 > 隐私与安全性 > 输入监控**，移除残留的旧 `Yozora Pulse` 条目（如有）。
4. 重新运行 `open /Applications/YozoraPulse.app`，通过菜单点击 **输入监控权限：未授权，前往开启…** 重新添加 `/Applications/YozoraPulse.app`。
5. 若勾选后状态未自动恢复，退出并重新打开一次应用。

## 配置

运行期配置文件位于 `~/.config/yozora-companion/config.json`（目录权限 `0700`，文件权限 `0600`）。

### 本机仓库一键生成

脚本复用 `scripts/lib/core-url.mjs` 读取 `.local/publish.json` 的 `<target>.api`（保留线上 `/api/v2` 前缀，不使用也不输出后台管理 `token`）与 `.local/presence.json` 的 `<target>.key`，终端不回显密钥原文。

先预览线上配置：

```bash
node tools/companion-mac/scripts/init-config.mjs --prod --dry-run
```

写入线上配置（不传 `--prod` 时默认写入 `--local`）：

```bash
node tools/companion-mac/scripts/init-config.mjs --prod
```

配置已存在时脚本默认拒绝覆盖。加 `--force` 可更新 `endpoint` 与 `key` 并保留现有的 `paused` 状态：

```bash
node tools/companion-mac/scripts/init-config.mjs --prod --force
```

### 手动编写（独立使用）

```bash
mkdir -p -m 700 ~/.config/yozora-companion
cat <<'EOF' > ~/.config/yozora-companion/config.json
{
	"endpoint": "https://api.example.com/api/v2/fn/ps/update",
	"key": "<your-ps-update-secret-key>",
	"paused": false
}
EOF
chmod 600 ~/.config/yozora-companion/config.json
```

不要把 Core 后台管理 `token` 填入 `key`。`key` 必须是云函数 `/fn/ps/update` 自身的 `secret.key`。

## 启动、联调与开机自启

1. 始终从固定路径启动：`open /Applications/YozoraPulse.app`。
2. 打开状态栏图标并授权输入监控权限。顶栏宽度按 `20.0/s` 等宽数字固定预留，静默时仅显示模板图标，避免左侧图标左右跳动。
3. 点击 **立即测试连接**，确认副状态行显示 `连接正常 (200)` 且站点页头原有“正在用 / 在听”状态未被清空。
4. 勾选 **开机自动启动** 会写入 `~/Library/LaunchAgents/me.sin6626.yozora-pulse.plist`（要求 `/Applications/YozoraPulse.app` 已安装）。取消勾选只会删除该 plist 文件，不调用 `launchctl`，避免终止正在运行的实例。

## 已知限制与运维提示

- 终端应用开启 Secure Keyboard Entry（安全键盘输入）后，该终端位于前台期间不统计输入速率与本地计数。
- macOS 13 及以上系统写入 `LaunchAgent` 会弹出“已添加后台项目”通知。若在 **系统设置 > 通用 > 登录项与扩展** 中手动关闭，菜单栏勾选态仍仅反映 plist 文件是否存在。
- 自动化 Agent 或文本展开器合成的按键事件会被计入输入频率。
- 云函数 `/fn/ps/update` 每次请求会写入一条保留 7 天的 `serverless_logs`。按 `2.2` 秒心跳估算每日约数千至一万条，调参时不要将心跳间隔缩到 `1` 秒以内。

## 无头验证

以下命令不拉起 GUI、不触发系统权限弹窗，也不读写 `~/.config/yozora-companion/` 或 `/Applications/`：

```bash
bash tools/companion-mac/scripts/test.sh
```
