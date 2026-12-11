# macOS 菜单栏输入速率小工具需求文档（Yozora Pulse）

状态：已冻结（已吸收 Advisor (a) 全部 11 条必改 R1 至 R11、协调者 S1 与 S2 拍板及建议 A1 至 A10，Orca Item 64）
目标仓库：`SinPersonalSpace`（Yozora，`main` 分支）
存放目录：`tools/companion-mac/`
关联文档与源码：`docs/owner-presence.md`、`docs/companion-prd.md`、`scripts/functions/ps-update.ts`、`scripts/install-ps-function.mjs`、`scripts/lib/core-url.mjs`、`apps/web/lib/presence.ts`、`apps/web/lib/companion-states.ts`

## 1. 背景与目标

`Yohaku Companion` 负责将站长当前使用的应用与播放媒体上报到 Core 云函数 `/fn/ps/update` 的 `process` 与 `media` 通道。本项目不修改或依赖 `Yohaku Companion`，而在 `tools/companion-mac/` 新增一个纯原生 macOS 菜单栏工具 `Yozora Pulse`（打包产物为 `YozoraPulse.app`，Bundle ID 为 `me.sin6626.yozora-pulse`）。

本工具统计本机键盘按下、鼠标按键按下与节流后的滚动频率，将量化后的纯数字 `cps` 实时 POST 到 `/fn/ps/update` 的 `typing` 独立通道，驱动站点右下角状态伴侣按真实输入节奏播放打字帧。

本工具的硬约束如下。

1. 随开源仓库维护，目录内零密钥、零私有人设资产、零 `/Users/sin/...` 本机路径硬编码。运行期配置保存在 `~/.config/yozora-companion/config.json`。
2. 使用纯原生 Swift 编写，只链接系统框架 `Foundation`、`AppKit`、`CoreGraphics` 与 `Carbon`（仅用于 `IsSecureEventInputEnabled`），不引入 Electron、WebView 或第三方包。
3. 状态机对外暴露单一 `nextWakeDeadline` 时刻，App 层只挂一个定时器。静默且已获权限时返回 `nil`，进程停留在 RunLoop 等待事件；活跃期间持有防 App Nap 活动断言，静默时释放（R8）。
4. 仅在本地 `main` 分支推进，不执行 `git push`，也不触碰线上服务或任何既有博客代码。

### 1.1 本机工具链勘察结果（2026-12-11）

以下事实均由当前开发机只读命令核实。

- Swift 编译器：`Apple Swift version 6.4.2 (swiftlang-6.4.2.1.9 clang-2100.4.1.1)`，默认目标 `arm64-apple-macosx27.0.0`。
- 本机系统：`macOS 27.0.1 (26A434)`，`arm64`。
- 系统工具：`/usr/bin/codesign` 可用。构建脚本不写死 SDK 路径，也不调用 `xcrun --show-sdk-version`，直接调用 `swiftc`（A9）。
- 本机代码签名证书：`security find-identity -v -p codesigning` 返回 `0 valid identities found`。默认打包采用 ad-hoc 签名，并支持环境变量 `CODESIGN_IDENTITY` 传入自签名或 Apple 代码签名证书（A3）。
- SDK 头文件声明确认：`CGPreflightListenEventAccess` 与 `CGRequestListenEventAccess` 位于 `CoreGraphics/CGEvent.h`（macOS 10.15+）；`IsSecureEventInputEnabled` 位于 `Carbon/HIToolbox/CarbonEventsCore.h`（macOS 10.3+，且头文件标注为 `Not thread safe`，见 R1）；系统未定义 `NSInputMonitoringUsageDescription`，权限弹窗文案由 macOS 统一提供。
- 最低部署目标：`Info.plist` 的 `LSMinimumSystemVersion` 与 `swiftc -target` 统一设为 `$(uname -m)-apple-macosx14.0`，编译开启 `-swift-version 6` 严格并发检查。

## 2. 服务端与前台协议契约（只读对齐）

本工具严格适配现有的 `scripts/functions/ps-update.ts`（不修改该文件）。

- 鉴权方式：读取 `POST` JSON 请求体顶层 `key` 字段与云函数 `secret.key` 全等比对；缺失或错误时返回 HTTP `401`。`ps-update.ts` 第 185 行在 `ctx.isAuthenticated` 为真时会绕过 `body.key` 校验，因此客户端禁止发送 Cookie、`Authorization` 与 `x-api-key` 头（R9）。
- 分通道隔离规则：`ps-update.ts` 以 `hasTyping = hasOwn(body, 'typing')`、`hasPresence = hasOwn(body, 'process') || hasOwn(body, 'media')` 与 `runPresence = hasPresence || !hasTyping` 决定更新范围。
- **缺键即清空风险**：如果 `POST` 请求体省略顶层 `typing` 键（例如在 Swift 中直接用 `JSONEncoder` 编码 `Optional<TypingPayload>.none`），`runPresence` 会变为 `true`，立即清空 `Yohaku Companion` 写入的 `process` 与 `media` 通道。本工具将线缆负载建模为非可选枚举 `TypingWirePayload`（`.active(cps: Double)` 与 `.clear`），编码 `.active` 前拒绝 `NaN`、`Inf` 与 `<= 0`，编码 `.clear` 时显式调用 `encodeNil(forKey: .typing)`；编码失败直接终止发送，绝不降级（R9）。
- 禁止的字段与方法：`PulseTransport` 仅暴露单一发送入口 `send(_ payload: TypingWirePayload)`，请求方法写死为 `POST`，请求头 `Content-Type: application/json`，不接受方法、自定义请求头或原始请求体参数（R9）。请求体顶层键集合严格等于 `["key", "typing"]`。禁止发送 `process` 或 `media` 字段，禁止发送 `DELETE` 请求。
- 合法请求体只有两种形状：

```json
{
	"key": "<secret>",
	"typing": {
		"active": true,
		"cps": 4.5
	}
}
```

```json
{
	"key": "<secret>",
	"typing": null
}
```

- 服务端 `typing` 行为与运维边界：
  - 独立 Redis 键 TTL 为 `10` 秒。
  - `cps` 截断至 `[0, 20]` 并按 `0.5` 步长取整（`Math.max(0.5, Math.round(clamped / 0.5) * 0.5)`），多余字段全部丢弃。
  - 仅在无旧值、`|next.cps - before.cps| >= 0.5` 或距上次广播 `>= 4000ms` 时广播 `fn#typing-update`。未触发广播的心跳只续期 `10` 秒 TTL，保留旧的 `cps` 与 `at`。
  - 收到 `typing: null` 时删除 Redis 键并在原本存在旧值时广播 `fn#typing-update: null`。
  - 云函数路由带 `Bypass` 且无外层 `data` 包装，成功响应形如 `{"ok":1,"typingInfo":{"active":true,"cps":4.5,"at":...}}` 或 `{"ok":1,"typingInfo":null}`。客户端仅在 HTTP 状态码属于 `200...299` 且响应 JSON 对象包含非布尔整数 `ok == 1` 时视为成功，防止反代返回 `200` HTML 页面造成误判。
  - 运维提示（A10）：云函数每次调用写入一条 7 天过期的 `serverless_logs`。按 `2.2` 秒心跳估算，日增数千至一万条，心跳间隔不得缩至 `1` 秒以内。
- 前台消费节奏（`apps/web/lib/presence.ts` 与 `apps/web/lib/companion-states.ts`）：
  - WebSocket 接收 `fn#typing-update` 后按本机时钟保持 `12` 秒；`GET /fn/ps/update` 快照保持 `5` 秒（接口缓存 `15` 秒）。
  - 伴侣从 `typing` 退出后进入 `30` 秒 `thinking` 保持期。
  - 帧间隔 `cpsToFrameMs` 锚点为：`<= 1` cps 对应 `220ms`，`4` cps 对应 `150ms`，`8` cps 对应 `90ms`，`>= 12` cps 对应 `65ms`，段间线性插值。

## 3. 架构边界与目录结构

将全部计算、同步状态机、策略纯函数、配置读写与 HTTP 传输放进零 UI 依赖的 `Sources/Core/`，将系统权限、事件监听、生命周期监听、单文件 LaunchAgent 读写与菜单栏界面隔离在 `Sources/App/`。`Sources/Core/` 只允许 `import Foundation`，且不自带 `~/.config` 默认路径，配置路径与锁路径全部由 `Sources/App/` 或测试调用方显式传入（R10）。

```text
tools/companion-mac/
├── README.md                          # 构建、安装、配置、自签名证书建议与已知限制说明
├── Info.plist                         # 应用包元数据（LSUIElement=true）
├── scripts/
│   ├── build.sh                       # swiftc 编译、生成 YozoraPulse.app 并签名，支持 --install
│   ├── test.sh                        # 静态门禁、Core 编译与单测、mock HTTP 集成测试（及后续 M02/M03 检查）
│   ├── mock-server.mjs                # 临时回环 mock HTTP 服务（监听 127.0.0.1:0）
│   └── init-config.mjs                # 仅本机执行的配置生成脚本（零密钥输出）
├── Sources/
│   ├── Core/
│   │   ├── PulseModels.swift          # 事件种类、TypingWirePayload、线缆编解码（显式 encodeNil）、配置与状态快照模型
│   │   ├── PulseEngine.swift          # 滑动窗口、滚轮节流、起手门槛、EMA、0.5 档量化、停手、单飞调度、R11 测试标记、nextWakeDeadline 与内存计数
│   │   ├── PulsePolicies.swift        # LaunchAgent plist 生成与状态判断、顶栏/菜单文案映射、生命周期清窗规则、tap 恢复决策
│   │   ├── PulseConfig.swift          # 显式路径 config.json 编解码、endpoint 校验、0600 权限收紧与原子读写
│   │   └── PulseTransport.swift       # ephemeral URLSession 异步 POST 客户端，仅暴露 send(_: TypingWirePayload)
│   └── App/
│       ├── main.swift                 # 启动入口、.accessory 策略、flock 单例锁、signal(SIG_IGN) 与 SIGTERM/SIGINT 清理
│       ├── AppDelegate.swift          # 组装 Core 与 App 适配层、单定时器驱动、ProcessInfo 活动断言、配置目录热重载
│       ├── StatusBarController.swift  # 固定紧凑宽度状态项、矢量模板图标、等宽数字速率、下拉菜单与动作分发
│       ├── InputMonitor.swift         # 独立 RunLoop 线程 .listenOnly CGEventTap、权限预检门禁、禁用恢复
│       ├── SleepWatcher.swift         # NSWorkspace 与锁屏分布式通知转发至 PulsePolicies
│       └── LaunchAgentManager.swift   # 读取、原子写入与单文件删除 plist（不调用 launchctl）
└── Tests/
    ├── main.swift                     # 零依赖断言入口
    ├── PulseEngineTests.swift         # 速率引擎、起手门槛、2.2s 心跳、单飞竞态、R11 测试标记、退避与 nextWakeDeadline 单测
    ├── PulsePoliciesTests.swift       # LaunchAgent plist、文案映射、生命周期挂起与 tap 恢复纯函数单测
    ├── PulseConfigTests.swift         # endpoint 白名单、0600 收紧、原子写回 paused 与损坏 JSON 单测
    └── PulseTransportTests.swift      # 对本机 127.0.0.1 mock HTTP 服务器的真实报文与异常集成测试
```

跨线程数据流与时钟规则如下。

1. `InputMonitor` 运行在独立低开销 `Thread` 的专属 `CFRunLoop` 上，防止拉下菜单或界面重绘阻塞回调触发 `tapDisabledByTimeout`。
2. 回调完成 2 个生命周期整型标志过滤后，使用 `ContinuousClock.now` 读取单调时间戳，并仅将 `(kind: InputKind, monotonicMs: Int64)` 值类型投递到主线程，绝不把 `CGEvent` 传出回调。
3. 安全输入检查 `IsSecureEventInputEnabled()` 仅在主线程调用（R1）：主线程将事件喂入 `PulseEngine` 之前先调用一次，返回 `true` 时直接丢弃事件；打开下拉菜单时也调用一次用于刷新主状态行。
4. 时钟唯一来源为含睡眠时间的 `ContinuousClock`（R2）。禁止使用睡眠期间停止计时的 `CLOCK_UPTIME_RAW` 或 `CGEvent.timestamp`，确保 `remoteMayBeActive` 的 `10` 秒过期与服务端 Redis TTL 对齐。`PulseEngine` 接收调用方换算后的 `monotonicMs: Int64`；“今日纯本地计数”的跨午夜判断接收注入的日历日期键 `LocalDayKey`。

## 4. 隐私与安全铁律

1. 绝不读取、打印、落盘或上传按键键码（`keyCode`）、输入字符（Unicode 文本）、修饰键状态、鼠标指针坐标、滚动位移与方向、前台应用名或 PID、窗口标题、剪贴板内容。
2. `CGEvent.tapCreate` 订阅的事件掩码严格限定为 5 类事件：`keyDown`、`leftMouseDown`、`rightMouseDown`、`otherMouseDown`、`scrollWheel`。禁止订阅 `mouseMoved`、`leftMouseDragged`、`rightMouseDragged`、`otherMouseDragged` 与 `flagsChanged`。
3. 回调内仅读取 2 个不含内容与位置的事件生命周期整型标志（第 9.1 节裁决保留）：
   - 对 `keyDown`，仅在 `event.getIntegerValueField(.keyboardEventAutorepeat) == 0` 时转发，避免长按退格键或方向键虚高到 `20.0/s`。
   - 对 `scrollWheel`，仅在 `event.getIntegerValueField(.scrollWheelEventMomentumPhase) == 0` 时转发，避免触控板松手后的惯性滚动延长活跃态。
4. 密码输入静默跳过（R1）：主线程在喂入 `PulseEngine` 前调用 `IsSecureEventInputEnabled()`（来自 `Carbon.HIToolbox`）。返回 `true` 时直接丢弃事件，既不写入滑动窗口，也不计入本次或今日本地计数。
5. 本地计数不落盘：本次与今日本地计数（按键次、点击次、节流后滚动次）仅驻留进程内存，不写入文件、日志或网络报文。进程跨本地午夜零点时“今日”计数清零；退出重启后随进程重置。
6. 密钥零回显：错误日志、状态栏菜单文案、标准输出与标准错误均禁止输出 `config.json` 中的 `key`、完整请求 JSON 或服务端未脱敏响应体。菜单仅展示目标 URL 的 `host`（例如 `api.sin6626.me`）与 HTTP 状态码或简短网络错误类别。
7. 自动化静态与二进制门禁（R9、R10）：
   - M01 起 `scripts/test.sh` 对 `Sources/` 扫描协议禁用词，出现 `"DELETE"`、`"process"`、`"media"`、`connectionProxyDictionary`、`httpShouldSetCookies = true` 中任一项即失败。
   - M02 起 `scripts/test.sh` 对 `Sources/` 追加隐私 API 扫描（禁止 `keyboardEventKeycode`、`keyboardGetUnicodeString`、`CGEventKeyboardGetUnicodeString`、`CGEventGetLocation`、`\.location\b`、`CGEventGetFlags`、`flagsChanged`、`mouseMoved`、`MouseDragged`、`NSPasteboard`、`CGWindowList`、`frontmostApplication`、`AXUIElement`、`AXIsProcessTrusted`、`NSAlert`）；断言 `CGRequestListenEventAccess` 全源码恰好出现 `1` 处；断言 `getIntegerValueField` 全源码恰好出现 `2` 处且字段仅限 `keyboardEventAutorepeat` 与 `scrollWheelEventMomentumPhase`；并对编译出的二进制运行 `nm -u`，断言未定义符号不含 `_CGEventGetLocation`、`_CGEventGetFlags`、`_CGEventKeyboardGetUnicodeString`、`_AXIsProcessTrusted`。

## 5. 输入速率数学模型与上报状态机

### 5.1 权重与过滤（S1 拍板保留合并权重）

按 Sin 拍板，键盘按键、鼠标点击与节流滚动合并折算进上报 `cps`，权重集中在 `PulseEngine.Config` 便于后续一键调整。

| 输入类型 | 事件来源 | 过滤条件 | 默认权重 |
| --- | --- | --- | --- |
| 键盘按键 | `keyDown` | 非自动连发（`autorepeat == 0`） | `1.0` |
| 鼠标点击 | `leftMouseDown`、`rightMouseDown`、`otherMouseDown` | 无额外过滤 | `1.0` |
| 滚轮 / 触控板滚动 | `scrollWheel` | 非松手惯性阶段（`momentumPhase == 0`），且距上次计入滚动 `>= 250ms` | `0.5` |
| 光标移动 / 拖拽 / 修饰键 | 不订阅 | 直接排除 | `0` |

暂停中、锁屏中（`isScreenLocked == true`）或 `IsSecureEventInputEnabled()` 为 `true` 时，事件一律丢弃。

### 5.2 滑动窗口、起手门槛、平滑与停手判定

以下常量集中在 `PulseEngine.Config`（默认内置，MVP 不暴露冗余 JSON 调参键）。

- 窗口长度：`windowMs = 4_000`（4.0 秒）。每次处理事件或求值前淘汰满足 `sample.atMs <= nowMs - 4_000` 的过期样本。
- 起手门槛（R6 / 第 9.2 节裁决）：`startWeightThreshold = 2.0`。静默态下，仅当有效样本加入后 `4.0` 秒窗口累计权重 `>= 2.0` 才进入活跃态（有效事件仍计入本次与今日本地内存计数）。未达门槛时不启动定时器，依赖下次事件到达时淘汰过期样本。进入活跃态后不再以 `2.0` 退出，只由 `3.5` 秒停手退出，避免在门槛附近抖动切换。
- 瞬时窗口速率：`rawCps = sum(sample.weight) / 4.0`。固定除以完整窗口长度 `4.0` 秒，防止刚激活时因分母极小虚高到 `20.0/s`。权重与窗口长度均为 2 的幂次，窗口求和与除法无二进制小数误差。
- 停手阈值：`idleTimeoutMs = 3_500`（3.5 秒）。当 `nowMs - lastAcceptedEventMs >= 3_500` 时，本地立即退出活跃态，清空样本队列，将 `smoothedCps` 与 `quantizedCps` 归 `0`，并按需触发 `typing: null`。
- EMA 平滑（A2）：采样周期 `tickIntervalMs = 500`。从静默激活的瞬间以及本次活跃周期首次上报前，直接令 `smoothedCps = rawCps`；稳态下每隔 `500ms` 更新 `smoothedCps = 0.45 * rawCps + 0.55 * smoothedCps`。若距上次采样超过 `2` 拍（`nowMs - lastEmaAtMs > 1_000`），直接令 `smoothedCps = rawCps`，不做多步补算。若 `nowMs < lastEmaAtMs`，忽略倒退时间差。
- 量化输出：与 `ps-update.ts` 对齐。静默态或 `value <= 0` 或非有限值返回 `0.0`；活跃态先截断至上限 `20.0`，再计算 `max(0.5, (clamped / 0.5).rounded(.toNearestOrAwayFromZero) * 0.5)`。客户端直接发送量化后的 `Double`，与本地菜单栏显示及服务端二次量化一致。

### 5.3 上报节奏、单飞合并、测试连接与退避

- 活跃态上报触发条件：
  1. 从静默进入活跃后等待 `startDebounceMs = 250` 发起首报，合并连续输入的最初几下操作；若用户在 `250ms` 内点击暂停或测试连接，待发活跃态直接丢弃。
  2. 持续活跃期间，距上次请求发出满 `heartbeatIntervalMs = 2_200` 上报一次（R7：每 2 次心跳间隔 `4.4` 秒，相对服务端 `4000ms` 续播条件留出 `400ms` 抖动余量，避免落回 `6` 秒导致 5 秒快照闪烁，同时在 10 秒 TTL 内可容忍连续丢失 3 次心跳）。
  3. 持续活跃期间，若 `quantizedCps` 与上次已发送 `.active` 的 `cps` 差值 `>= 1.0` 且距上次请求发出满 `minChangeIntervalMs = 1_000`，提前上报以响应变速，同时限制常规请求峰值不超过每秒 1 次。
- `remoteMayBeActive` 追踪：
  - 发出任意 `.active` 请求的瞬间（不等待响应）置为 `true`，记录 `lastActiveSentAtMs = nowMs` 并复位 `clearAttemptedSinceLastActive = false`。
  - 收到 `.clear` 成功响应、`401`、`400`/`404`/`405`、重定向拦截、`clear` 用完 1 次尽力清理预算后失败，或 `nowMs - lastActiveSentAtMs >= 10_000`（服务端 Redis 键自然过期）时置为 `false`。
- 单飞串行与最新意图槽位：
  - 同一时刻最多 1 个常规请求在飞（`inFlight != nil`）。
  - 请求飞行期间产生的新目标写入单槽 `pendingIntent: TypingWirePayload?`（后到覆盖先到，仅 `.active(cps)` 或 `.clear`），当前请求完成后立即派发槽位内容，消除早发 `.active` 晚到覆盖后发 `.clear` 的乱序竞态。
- 立即测试连接（R11）：
  - 不使用与 `.active` 互斥的第三种槽位变体。触发测试连接时：清零 `authBlocked` 与错误退避、清空本地活跃窗口与活跃态、向槽位放入 `.clear`（若当前空闲则直接发出），并立起独立的布尔标记 `pendingTestReport = true`（槽位派发时转移至在飞请求的 `reportsTest = true`）。
  - 即使点击测试连接后紧跟着输入并把 `pendingIntent` 覆盖为 `.active(cps)`，独立的 `pendingTestReport` / `reportsTest` 标记也不会被清除，下一条发出的请求完成时必然向菜单汇报结果。若配置在等待期间变为缺失或损坏，立即复位标记并回报未配置错误。
  - 测试连接仅将结果（`连接正常 (200)`、`密钥无效 (401)`、`响应异常`、`重定向已拦截` 或脱敏网络错误）写入菜单副状态行，不弹模态 `NSAlert`。
- 请求超时与错误退避：
  - 常规上报与测试连接 `URLRequest` 超时 `5.0` 秒；休眠、锁屏、切离会话、关机与切换端点的清理超时 `1.5` 秒（退出另配独立主线程 `asyncAfter` 1.5 秒兜底，见 R5）。
  - HTTP `401`：置为 `authBlocked = true` 并停止自动上报，直到 `endpoint`/`key` 变更或用户执行测试连接。
  - HTTP `400`/`404`/`405`、重定向被拦截（`3xx`）或 `2xx` 响应非 `{"ok":1}`：置为 `configError`，固定退避 `60` 秒；`endpoint`/`key` 变更或测试连接立即清零退避。
  - 网络错误、超时、HTTP `429` 或 `5xx`：置为 `transientError`，按 `2s、4s、8s、16s、30s` 指数退避；任一请求成功立即归零。退避期间若停手且 `remoteMayBeActive == true` 且 `clearAttemptedSinceLastActive == false`，绕过活跃退避尽力发送 `1` 次 `typing: null`；若失败则置 `remoteMayBeActive = false`，交由服务端 10 秒 TTL 收敛。
- 切换端点：配置变更导致合法 `endpoint` 变化且旧端点 `remoteMayBeActive == true` 时，对旧端点异步发出 1 次超时 `1.5` 秒的尽力 `.clear`（使用旧 `key`、不重试），并重置新端点的状态与退避。
- `nextWakeDeadline(nowMs:)`：统一返回活跃 EMA 采样、停手阈值、上报与退避调度、远程活跃 10 秒自然过期、缺失权限 3 秒预检轮询中的最早时刻；全部不需要时返回 `nil`。

## 6. macOS 系统集成规格

### 6.1 菜单栏显示与下拉菜单（S2 固定紧凑宽度）

- 占位宽度（S2）：状态项使用**固定紧凑宽度**，启动时按 `18pt` 模板图标、标准图文间距与 `"20.0/s"` 在等宽数字字体下的测量宽度加上少量留白一次性计算 `statusItem.length`。静默、暂停、锁屏、缺权限、未配置或错误态时标题置为空字符串 `""`，仅显示图标，顶栏宽度始终恒定，左侧其他图标绝不跳动。
- 图标：由 `NSImage(size: NSSize(width: 18, height: 18), flipped: false)` 纯矢量绘制单色模板图（`isTemplate = true`），适配浅色与深色菜单栏。异常、暂停、锁屏、缺权限或未配置态降低轮廓对比度或绘制细斜杠区分。
- 顶栏标题：仅在活跃且可同步（已配置、已获权限、未暂停、未锁屏、非 `authBlocked`）且 `quantizedCps >= 0.5` 时显示 `String(format: "%.1f/s", quantizedCps)`，字体为 `NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize(for: .small), weight: .regular)`。
- 下拉菜单项（打开菜单时先在主线程查询一次 `IsSecureEventInputEnabled()` 再刷新）：
  1. 主状态行（禁用文本）：按状态展示 `状态：输入中 · 4.5/s`、`状态：静默`、`状态：已暂停`、`状态：已锁屏`、`状态：等待输入监控权限`、`状态：密码安全输入中（已跳过）`、`状态：未配置`、`状态：配置无效`、`状态：密钥无效 (401)`、`状态：配置或端点异常`、`状态：网络异常（退避重试中）`。
  2. 副状态行（禁用小字）：展示目标 URL 的 `host` 与最近同步或测试连接结果（绝不含 `key`）。
  3. 分隔线。
  4. `本次：按键 0 · 点击 0 · 滚动 0`（禁用文本，等宽数字）。
  5. `今日：按键 0 · 点击 0 · 滚动 0（仅本地）`（禁用文本，等宽数字）。
  6. 分隔线。
  7. `暂停上报` / `恢复上报`（切换时清窗口；进入暂停且 `remoteMayBeActive == true` 时发 `.clear`；若配置已加载则原子写回 `paused`）。
  8. `立即测试连接`（未配置或配置无效时禁用）。
  9. 分隔线。
  10. `开机自动启动`（勾选态由 `PulsePolicies.isLaunchAgentEnabled` 计算）。
  11. `打开配置文件`（若 `config.json` 不存在，写入 `0600` 占位模板后调用 `NSWorkspace.shared.open`；已存在时不覆盖）。
  12. `重新加载配置`（手动触发配置读取并清零 `authBlocked` 与错误退避）。
  13. 分隔线。
  14. 权限行：已授权时为禁用项 `输入监控权限：已授权`；未授权时为可点击项 `输入监控权限：未授权，前往开启…`（点击后调用唯一一处 `CGRequestListenEventAccess()` 并打开 `x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent`），下方附禁用提示 `勾选后如未自动恢复，请退出并重新打开`。
  15. 分隔线。
  16. `退出 Yozora Pulse`（快捷键 `⌘Q`）。

### 6.2 输入监控权限、EventTap 恢复与 App Nap 防护

- 权限预检门禁（R3）：
  1. `CGPreflightListenEventAccess()` 为 `false` 时，严禁调用 `CGEvent.tapCreate`（否则可能触发系统权限弹窗或返回只收鼠标事件的残缺 tap）。
  2. 仅当 `CGPreflightListenEventAccess()` 从 `false` 变为 `true`（或启动时已为 `true`）且未暂停、未锁屏时，才创建 `.cgSessionEventTap` + `.listenOnly` tap。
  3. 创建后若仍收不到按键（常见于 ad-hoc 重编导致 CDHash 变化），在 `README.md` 说明移除旧授权、重新添加并重启应用。
- 回调返回 `Unmanaged.passUnretained(event)`，不得使用 `passRetained`。
- 缺失权限轮询：仅当 `!hasPermission && !isPaused && !isScreenLocked` 时，按状态机 `3` 秒 deadline 调用只读 `CGPreflightListenEventAccess()`。
- Tap 被禁用时的恢复决策（A5，纯函数在 `PulsePolicies` 中实现）：
  - `.tapDisabledByTimeout`：立即调用 `CGEvent.tapEnable(tap: tap, enable: true)` 恢复。
  - `.tapDisabledByUserInput`：先检查 `CGPreflightListenEventAccess()`。若为 `false`，销毁 tap、转入未授权态、清窗口并按需发 `.clear`；若为 `true`，先尝试 `CGEvent.tapEnable`，确认仍未启用时再按退避（间隔 `>= 1` 秒、连续最多 `3` 次）重建。
- 防 App Nap（R8）：当 `PulsePresentation.shouldHoldActivityAssertion` 为 `true` 时，调用 `ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Keep typing rate heartbeat timely")` 并持有 token；变为 `false` 时立即 `endActivity` 释放。该选项不阻止系统空闲睡眠。

### 6.3 休眠、锁屏、退出清理与单例锁

- 生命周期监听（A1，简化为事件清窗加 `isScreenLocked` 布尔值，规则纯函数在 `PulsePolicies`）：
  - 收到 `NSWorkspace.willSleepNotification`、`NSWorkspace.willPowerOffNotification`、`NSWorkspace.sessionDidResignActiveNotification` 时，立即清空窗口并在 `remoteMayBeActive == true` 时发出超时 `1.5` 秒的 `.clear`。
  - 收到 `DistributedNotificationCenter` 的 `com.apple.screenIsLocked` 时，置 `isScreenLocked = true`，清空窗口并按需发出 `.clear`；锁屏期间丢弃输入事件。
  - 收到 `com.apple.screenIsUnlocked` 时，置 `isScreenLocked = false` 并检查 tap 是否仍启用。
  - 收到 `NSWorkspace.didWakeNotification` 或 `NSWorkspace.sessionDidBecomeActiveNotification` 时，若当前未锁屏则检查 tap 是否仍启用。唤醒后不补发休眠前速率。
- 优雅退出（R5）：
  1. 进程启动注册 `SIGTERM` 与 `SIGINT` 的 `DispatchSource.makeSignalSource` 之前，必须先调用 `signal(sig, SIG_IGN)`，避免默认处理器先杀掉进程；信号到达后转调 `NSApp.terminate(nil)`。
  2. `applicationShouldTerminate(_:)` 停止接收新事件并释放 App Nap 断言。若 `remoteMayBeActive == true`，返回 `.terminateLater`，发起一条尽力 `.clear` 请求（取消在飞任务后直接发出；若被取消的旧 `.active` 偶发晚到，服务端 `typing` 最多残留 10 秒且不触碰 `Yohaku Companion` 通道）。
  3. 退出 `1.5` 秒硬上限必须使用独立的 `DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(1500))` 兜底（不得使用默认模式的 `Timer`，因为 `.terminateLater` 期间主 RunLoop 运行在 `NSModalPanelRunLoopMode`；也不得依赖 `URLRequest.timeoutInterval` 空闲超时），通过布尔守卫确保 `NSApp.reply(toApplicationShouldTerminate: true)` 只调用一次。
- 单例锁：进程启动早期确保配置父目录 `~/.config/yozora-companion/` 以权限 `0700` 存在，并以非阻塞 `flock(fd, LOCK_EX | LOCK_NB)` 锁定其中的 `yozora-pulse.lock`。锁被占用时以退出码 `0` 静默退出。

### 6.4 配置文件、安全约束与本机生成脚本

- 路径：`Sources/App/` 传入 `~/.config/yozora-companion/config.json`（目录已在启动建锁时按 `0700` 创建，A7；文件权限 `0600`）。`Sources/Core/` 不包含 `~/.config` 默认路径。
- 格式：

```json
{
	"endpoint": "https://api.sin6626.me/api/v2/fn/ps/update",
	"key": "<ps-update-secret-key>",
	"paused": false
}
```

- `paused` 为可选布尔值，缺省为 `false`。不拒绝符号链接（兼容 `stow`、`chezmoi` 等 dotfiles 管理工具，A8）。读取时若 `stat` 显示目标为普通文件且存在组或其他用户权限位（`mode & 0o077 != 0`），自动 `chmod 0600`。写回 `paused` 时写入规范的 `endpoint`、`key`、`paused` 三字段，在目标文件真实所在目录创建 `0600` 临时文件、`fsync` 关闭后 `rename` 原子替换（若目标为符号链接，写入前解析真实路径以防打断符号链接）。
- `endpoint` 校验：必须为绝对 URL 且不含内嵌用户名或密码，仅放行任意有效主机的 `https://` URL，以及主机为 `127.0.0.1`、`localhost` 或 `::1` 的 `http://` URL（已验证 macOS ATS 不拦截回环明文 HTTP，无需 ATS 例外）。
- 网络会话配置：`PulseTransport` 共享一个 `URLSessionConfiguration.ephemeral` 会话，设置 `httpShouldSetCookies = false`、`httpCookieAcceptPolicy = .never`、`httpCookieStorage = nil`、`urlCache = nil`、`requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData`，不设置 `connectionProxyDictionary` 以默认继承 macOS 系统代理（兼顾 Clash 系统代理与 TUN 模式）。Delegate 在 `willPerformHTTPRedirection` 中调用 `completionHandler(nil)` 拦截所有重定向。
- 配置热重载（A6、A7）：启动建锁创建父目录后即挂载 `DispatchSource.makeFileSystemObjectSource` 监听该目录，防抖 `300ms` 重载配置。若重载解析出的 `PulseConfigState` 与当前状态完全相等，执行空操作（避免自身写回 `paused` 误清退避与状态）。菜单保留“重新加载配置”用于强制清零 `authBlocked` 与退避。
- 本机便捷配置生成脚本 `tools/companion-mac/scripts/init-config.mjs`（零外部依赖 Node ESM，复用 `scripts/lib/core-url.mjs` 的 `coreUrl`）：
  - 用法：`node tools/companion-mac/scripts/init-config.mjs [--local | --prod] [--force] [--root <dir>] [--out <path>]`（默认 `--local`、`--root` 为仓库根、`--out` 为 `~/.config/yozora-companion/config.json`）。
  - 解析 `.local/publish.json` 时仅取 `<target>.api` 并通过 `coreUrl(api, "/fn/ps/update")` 拼接端点，**不使用、不输出**其中的后台管理 `token`（A9）。
  - 解析 `.local/presence.json` 的 `<target>.key` 作为云函数密钥；缺失时报错退出并引导运行 `node scripts/install-ps-function.mjs [--prod]`。
  - 目标文件已存在且未传 `--force` 时拒绝覆盖并退出非零；写入使用目录 `0700`、文件 `0600` 原子替换。终端只打印目标路径与 `endpoint`，绝不输出 `key` 原文。

### 6.5 构建、打包、签名与 LaunchAgent

- 构建脚本 `tools/companion-mac/scripts/build.sh`：
  - 不写死 SDK 路径，不调用 `xcrun --show-sdk-version`（A9）。直接执行 `swiftc -O -swift-version 6 -target "$(uname -m)-apple-macosx14.0"` 编译 `Sources/Core/*.swift` 与 `Sources/App/*.swift`，链接 `-framework Foundation -framework AppKit -framework CoreGraphics -framework Carbon`。
  - 组装 `tools/companion-mac/dist/YozoraPulse.app`，内含 `Contents/MacOS/YozoraPulse` 与 `Contents/Info.plist`（`CFBundleIdentifier = me.sin6626.yozora-pulse`、`CFBundleExecutable = YozoraPulse`、`CFBundleDisplayName = Yozora Pulse`、`CFBundleName = Yozora Pulse`、`CFBundlePackageType = APPL`、`CFBundleShortVersionString = 0.1.0`、`CFBundleVersion = 1`、`LSMinimumSystemVersion = 14.0`、`LSUIElement = true`、`NSHighResolutionCapable = true`）。
  - 签名：`SIGN_ID="${CODESIGN_IDENTITY:--}"`。ad-hoc 签名执行 `codesign --force --sign - --identifier me.sin6626.yozora-pulse`；传入真实或自签名证书时附加 `--options runtime`。随后校验 `plutil -lint` 与 `codesign --verify --deep --strict`。
  - 可选参数 `--install`：供站长手工安装到 `/Applications/YozoraPulse.app`（Agent 在开发与审查阶段禁止传 `--install`）。若以 ad-hoc 方式安装，脚本末尾打印提醒：重编后若提示未授权，执行 `tccutil reset ListenEvent me.sin6626.yozora-pulse` 后重新添加并重开；推荐在钥匙串创建自签名代码签名证书并通过 `CODESIGN_IDENTITY="<证书名>"` 打包（A3）。
- 开机自动启动（`LaunchAgent`，R4）：
  - Plist 路径：`~/Library/LaunchAgents/me.sin6626.yozora-pulse.plist`（由 `Sources/App/` 传入）。
  - 内容由 `PulsePolicies.renderLaunchAgentPlist` 用 `PropertyListSerialization` 生成：`Label = me.sin6626.yozora-pulse`、`ProgramArguments = ["/Applications/YozoraPulse.app/Contents/MacOS/YozoraPulse"]`、`RunAtLoad = true`、`KeepAlive = { Crashed = true }`、`LimitLoadToSessionType = ["Aqua"]`、`ProcessType = "Interactive"`、`StandardOutPath = "/dev/null"`、`StandardErrorPath = "/dev/null"`。
  - 开启前先确认 `/Applications/YozoraPulse.app/Contents/MacOS/YozoraPulse` 存在；不存在时不写入 plist 并在菜单副状态行提示先执行 `bash tools/companion-mac/scripts/build.sh --install`。
  - 开启时原子写入 `0644` plist 供下次登录生效，不调用 `launchctl bootstrap`。
  - **关闭时只删除该 plist 单个文件，绝不调用 `launchctl bootout`**（R4：若当前实例由 launchd 启动，`bootout` 会向自身发送 `SIGTERM` 导致取消勾选后应用直接退出）。整个应用不调用 `launchctl` 子进程。

## 7. 验证策略与防抢屏红线

开发与审查全程遵守三条红线：

- 严禁拉起 GUI 应用（不执行 `open YozoraPulse.app`、不运行 `YozoraPulse` 可执行文件、不通过 `launchctl` 加载）。
- 严禁触发系统权限弹窗（自动化命令与测试不调用 `CGRequestListenEventAccess()`，不操作 TCC）。
- 严禁读写本机真实用户目录（`~/.config/yozora-companion/`、`~/Library/LaunchAgents/`、`/Applications/YozoraPulse.app`）或访问真实本地/线上 Core。测试临时目录全部通过 `mktemp -d` 创建并由代码精确清理自身临时目录（禁止使用 `rm -rf`）。

`bash tools/companion-mac/scripts/test.sh` 按里程碑累积为单一无头门禁：

1. M01：R9 静态禁用词扫描（`Sources/`） + `swiftc -swift-version 6` 仅编译链接 `Foundation` 的 `Sources/Core/*.swift` 与 `Tests/*.swift` + 运行单元测试（含 `PulseEngine`、`PulsePolicies`、`PulseConfig` 与显式 `"typing":null` 字节检查）+ 启动 `scripts/mock-server.mjs`（监听 `127.0.0.1:0`，`trap` 退出即停）运行 `PulseTransportTests`。
2. M02：追加隐私 API 扫描、`CGRequestListenEventAccess` 计数等于 `1`、`getIntegerValueField` 计数等于 `2` 且字段白名单仅限 `keyboardEventAutorepeat` 与 `scrollWheelEventMomentumPhase`、零 `NSAlert`；执行 `bash tools/companion-mac/scripts/build.sh`（不带 `--install`）后检查 `plutil -extract LSUIElement` 为真、`codesign -dv` 标识符为 `me.sin6626.yozora-pulse`、`otool -L` 无第三方动态库、`nm -u` 不含禁用未定义符号。
3. M03：追加 `scripts/init-config.mjs` 在隔离临时目录的测试（`--local`、`--prod` 保留 `/api/v2`、拒覆盖与 `--force`、`0700`/`0600` 权限、stdout/stderr 与输出文件零泄露 `token` 且 stdout/stderr 零泄露 `key`）。

## 8. 禁碰清单与已知限制

### 8.1 禁碰清单

- `apps/web/`、`apps/core/`、`apps/admin/`、`packages/api-client/` 全部源码与配置
- `scripts/functions/ps-update.ts` 与 `scripts/install-ps-function.mjs`
- `Yohaku Companion` 及其配置文件
- 线上与本地真实 Core 服务、Redis、MongoDB、`.local/` 真实凭据及真实用户目录

### 8.2 本轮不做

- 不采集应用名、窗口标题或正在播放媒体（继续由 `Yohaku Companion` 负责）。
- 不做全局热键、独立偏好窗口、图表、历史热力图或磁盘持久化计数。
- 不做多端点并发上报、Sparkle 自动更新、App Store 沙盒或 notarization。

### 8.3 已知限制（同步写入 `tools/companion-mac/README.md`，A4）

1. 终端启用 Secure Keyboard Entry 时，该终端位于前台期间不计数。
2. macOS 13 及以上系统写入 `LaunchAgent` 时会弹出“已添加后台项目”通知；若站长在**系统设置 > 通用 > 登录项与扩展**中手动关闭，菜单内的勾选态仍反映 plist 文件存在。
3. 自动化 Agent 或文本展开器合成的按键事件会被计入输入频率；若实机需要区分，后续再追加 `eventSourceStateID` 过滤。

## 9. 站长实机联调步骤（M03 交付后由站长亲自执行）

1. 安装应用：`bash tools/companion-mac/scripts/build.sh --install`（若已创建自签名代码签名证书，前加 `CODESIGN_IDENTITY="<证书名>"`）。
2. 生成线上配置：`node tools/companion-mac/scripts/init-config.mjs --prod`。
3. 启动应用：`open /Applications/YozoraPulse.app`。
4. 打开菜单栏图标，点击 **输入监控权限：未授权，前往开启…**，在系统设置中勾选 `Yozora Pulse`（若未自动恢复或为重编覆盖，移除旧条目或运行 `tccutil reset ListenEvent me.sin6626.yozora-pulse` 后重新添加并重开）。
5. 点击 **立即测试连接**，确认副状态行显示 `连接正常 (200)` 且页头原有“正在用 / 在听”状态未被清空。
6. 打开 `https://sin6626.me`，连续输入（达到权重 `2.0` 起手）与停手：确认顶栏宽度固定不抖动、仅活跃时显示速率、伴侣随节奏变速、停手约 4 秒切入思考态，并按需验证暂停、退出清理与 **开机自动启动**。

## 10. 提交规范

实现阶段每条任务经 Reviewer 通过后在本地 `main` 以英文 Conventional Commits 独立提交，不附加 `Co-Authored-By: Claude` 署名，不执行 `git push`。
