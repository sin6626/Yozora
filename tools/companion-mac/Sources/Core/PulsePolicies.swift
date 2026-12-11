import Foundation

public struct LaunchAgentSpec: Equatable, Sendable {
	public let label: String
	public let installedExecutablePath: String

	public init(
		label: String = "me.sin6626.yozora-pulse",
		installedExecutablePath: String = "/Applications/YozoraPulse.app/Contents/MacOS/YozoraPulse"
	) {
		self.label = label
		self.installedExecutablePath = installedExecutablePath
	}
}

public enum SystemLifecycleEvent: Equatable, Sendable {
	case willSleep
	case willPowerOff
	case sessionDidResignActive
	case screenIsLocked
	case screenIsUnlocked
	case didWake
	case sessionDidBecomeActive
}

public struct LifecycleDecision: Equatable, Sendable {
	public let nextIsScreenLocked: Bool
	public let shouldClearTyping: Bool
	public let shouldEnsureTapEnabled: Bool

	public init(nextIsScreenLocked: Bool, shouldClearTyping: Bool, shouldEnsureTapEnabled: Bool) {
		self.nextIsScreenLocked = nextIsScreenLocked
		self.shouldClearTyping = shouldClearTyping
		self.shouldEnsureTapEnabled = shouldEnsureTapEnabled
	}
}

public enum TapDisabledReason: Equatable, Sendable {
	case timeout
	case userInput
}

public struct TapRecoveryState: Equatable, Sendable {
	public var consecutiveRebuilds: Int
	public var lastRebuildAtMs: Int64?

	public init(consecutiveRebuilds: Int = 0, lastRebuildAtMs: Int64? = nil) {
		self.consecutiveRebuilds = consecutiveRebuilds
		self.lastRebuildAtMs = lastRebuildAtMs
	}
}

public enum TapRecoveryDecision: Equatable, Sendable {
	case reEnable
	case rebuild
	case enterMissingPermission
	case giveUpTemporarily
}

public struct PulsePresentation: Equatable, Sendable {
	public let statusTitle: String
	public let dimmedIcon: Bool
	public let primaryStatusLine: String
	public let secondaryStatusLine: String
	public let sessionCountsLine: String
	public let todayCountsLine: String
	public let togglePauseTitle: String
	public let canTestConnection: Bool
	public let permissionLine: String
	public let permissionActionEnabled: Bool
	public let permissionHintLine: String?
	public let shouldHoldActivityAssertion: Bool

	public init(
		statusTitle: String,
		dimmedIcon: Bool,
		primaryStatusLine: String,
		secondaryStatusLine: String,
		sessionCountsLine: String,
		todayCountsLine: String,
		togglePauseTitle: String,
		canTestConnection: Bool,
		permissionLine: String,
		permissionActionEnabled: Bool,
		permissionHintLine: String?,
		shouldHoldActivityAssertion: Bool
	) {
		self.statusTitle = statusTitle
		self.dimmedIcon = dimmedIcon
		self.primaryStatusLine = primaryStatusLine
		self.secondaryStatusLine = secondaryStatusLine
		self.sessionCountsLine = sessionCountsLine
		self.todayCountsLine = todayCountsLine
		self.togglePauseTitle = togglePauseTitle
		self.canTestConnection = canTestConnection
		self.permissionLine = permissionLine
		self.permissionActionEnabled = permissionActionEnabled
		self.permissionHintLine = permissionHintLine
		self.shouldHoldActivityAssertion = shouldHoldActivityAssertion
	}
}

public enum PulsePolicies {
	public static let minTapRebuildIntervalMs: Int64 = 1_000
	public static let maxConsecutiveTapRebuilds = 3
	public static let statusWidthSampleText = "20.0/s"

	public static func renderLaunchAgentPlist(spec: LaunchAgentSpec = LaunchAgentSpec()) throws -> Data {
		let plist: [String: Any] = [
			"Label": spec.label,
			"ProgramArguments": [spec.installedExecutablePath],
			"RunAtLoad": true,
			"KeepAlive": ["Crashed": true],
			"LimitLoadToSessionType": ["Aqua"],
			"ProcessType": "Interactive",
			"StandardOutPath": "/dev/null",
			"StandardErrorPath": "/dev/null",
		]
		return try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
	}

	public static func isLaunchAgentEnabled(
		plistData: Data?,
		executableExists: Bool,
		spec: LaunchAgentSpec = LaunchAgentSpec()
	) -> Bool {
		guard executableExists, let plistData else {
			return false
		}
		guard let raw = try? PropertyListSerialization.propertyList(from: plistData, options: [], format: nil),
		      let dict = raw as? [String: Any] else {
			return false
		}
		guard let label = dict["Label"] as? String, label == spec.label else {
			return false
		}
		guard let args = dict["ProgramArguments"] as? [String], args == [spec.installedExecutablePath] else {
			return false
		}
		guard let runAtLoad = dict["RunAtLoad"] as? Bool, runAtLoad else {
			return false
		}
		return true
	}

	public static func reduceLifecycleEvent(isScreenLocked: Bool, event: SystemLifecycleEvent) -> LifecycleDecision {
		switch event {
		case .willSleep, .willPowerOff, .sessionDidResignActive:
			return LifecycleDecision(nextIsScreenLocked: isScreenLocked, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		case .screenIsLocked:
			return LifecycleDecision(nextIsScreenLocked: true, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		case .screenIsUnlocked:
			return LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: false, shouldEnsureTapEnabled: true)
		case .didWake, .sessionDidBecomeActive:
			return LifecycleDecision(nextIsScreenLocked: isScreenLocked, shouldClearTyping: false, shouldEnsureTapEnabled: !isScreenLocked)
		}
	}

	public static func shouldCreateTap(
		preflightGranted: Bool,
		isPaused: Bool,
		isScreenLocked: Bool,
		hasExistingTap: Bool
	) -> Bool {
		preflightGranted && !isPaused && !isScreenLocked && !hasExistingTap
	}

	public static func decideTapRecovery(
		reason: TapDisabledReason,
		preflightGranted: Bool,
		reenableSucceeded: Bool,
		nowMs: Int64,
		state: inout TapRecoveryState
	) -> TapRecoveryDecision {
		switch reason {
		case .timeout:
			return .reEnable
		case .userInput:
			guard preflightGranted else {
				state = TapRecoveryState()
				return .enterMissingPermission
			}
			if reenableSucceeded {
				state = TapRecoveryState()
				return .reEnable
			}
			if state.consecutiveRebuilds >= maxConsecutiveTapRebuilds {
				return .giveUpTemporarily
			}
			if let lastRebuild = state.lastRebuildAtMs, nowMs - lastRebuild < minTapRebuildIntervalMs {
				return .giveUpTemporarily
			}
			state.consecutiveRebuilds += 1
			state.lastRebuildAtMs = nowMs
			return .rebuild
		}
	}

	public static func formatRate(_ cps: Double) -> String {
		String(format: "%.1f/s", locale: Locale(identifier: "en_US_POSIX"), cps)
	}

	public static func buildPresentation(snapshot: PulseSnapshot, isSecureInputEnabled: Bool) -> PulsePresentation {
		let loadedConfig = snapshot.configState.config
		let isPaused = loadedConfig?.paused ?? false
		let isAuthBlocked = snapshot.health.isAuthBlocked
		let canDisplayActive = loadedConfig != nil
			&& snapshot.hasPermission
			&& !isPaused
			&& !snapshot.isScreenLocked
			&& !isAuthBlocked
			&& !isSecureInputEnabled
			&& snapshot.isActive
			&& snapshot.quantizedCps >= 0.5

		let rateText = formatRate(snapshot.quantizedCps)
		let statusTitle = canDisplayActive ? rateText : ""

		let primary: String
		let dimmed: Bool
		if case .missing = snapshot.configState {
			primary = "状态：未配置"
			dimmed = true
		} else if case .invalid = snapshot.configState {
			primary = "状态：配置无效"
			dimmed = true
		} else if isPaused {
			primary = "状态：已暂停"
			dimmed = true
		} else if snapshot.isScreenLocked {
			primary = "状态：已锁屏"
			dimmed = true
		} else if !snapshot.hasPermission {
			primary = "状态：等待输入监控权限"
			dimmed = true
		} else if isSecureInputEnabled {
			primary = "状态：密码安全输入中（已跳过）"
			dimmed = false
		} else if isAuthBlocked {
			primary = "状态：密钥无效 (401)"
			dimmed = true
		} else if case .configError = snapshot.health {
			primary = "状态：配置或端点异常"
			dimmed = true
		} else if case .transientError = snapshot.health {
			primary = canDisplayActive ? "状态：输入中 · \(rateText)（重试中）" : "状态：网络异常（退避重试中）"
			dimmed = true
		} else if canDisplayActive {
			primary = "状态：输入中 · \(rateText)"
			dimmed = false
		} else {
			primary = "状态：静默"
			dimmed = false
		}

		let secondary = buildSecondaryLine(snapshot: snapshot)
		let session = "本次：按键 \(snapshot.sessionCounts.keys) · 点击 \(snapshot.sessionCounts.clicks) · 滚动 \(snapshot.sessionCounts.scrolls)"
		let today = "今日：按键 \(snapshot.todayCounts.keys) · 点击 \(snapshot.todayCounts.clicks) · 滚动 \(snapshot.todayCounts.scrolls)（仅本地）"
		let togglePauseTitle = isPaused ? "恢复上报" : "暂停上报"
		let permissionLine = snapshot.hasPermission ? "输入监控权限：已授权" : "输入监控权限：未授权，前往开启…"
		let permissionHint = snapshot.hasPermission ? nil : "勾选后如未自动恢复，请退出并重新打开"
		let shouldHoldActivity = loadedConfig != nil
			&& snapshot.hasPermission
			&& !isPaused
			&& !snapshot.isScreenLocked
			&& !isAuthBlocked
			&& snapshot.isActive

		return PulsePresentation(
			statusTitle: statusTitle,
			dimmedIcon: dimmed,
			primaryStatusLine: primary,
			secondaryStatusLine: secondary,
			sessionCountsLine: session,
			todayCountsLine: today,
			togglePauseTitle: togglePauseTitle,
			canTestConnection: loadedConfig != nil,
			permissionLine: permissionLine,
			permissionActionEnabled: !snapshot.hasPermission,
			permissionHintLine: permissionHint,
			shouldHoldActivityAssertion: shouldHoldActivity
		)
	}

	private static func buildSecondaryLine(snapshot: PulseSnapshot) -> String {
		if let notice = snapshot.customNotice, !notice.isEmpty {
			return notice
		}
		switch snapshot.configState {
		case .missing:
			return "目标：未设置"
		case .invalid(let error):
			return "配置错误：\(error.summary)"
		case .loaded(let config):
			let host = config.target.hostLabel
			let detail: String
			if let report = snapshot.testReport, shouldPreferTestReport(report, over: snapshot.health) {
				switch report {
				case .testing:
					detail = "正在测试连接…"
				case .completed(let result, _):
					detail = result.summary
				case .unconfigured:
					detail = "未配置"
				}
			} else {
				switch snapshot.health {
				case .idle:
					detail = "尚未同步"
				case .synced:
					detail = "同步正常"
				case .authBlocked:
					detail = "请检查 config.json 密钥"
				case .configError(_, let summary), .transientError(_, let summary):
					detail = summary
				}
			}
			return "目标：\(host) · \(detail)"
		}
	}

	private static func shouldPreferTestReport(_ report: TestReport, over health: SyncHealth) -> Bool {
		switch report {
		case .testing:
			return true
		case .unconfigured:
			return false
		case .completed(_, let testedAtMs):
			guard let healthAtMs = health.updatedAtMs else {
				return true
			}
			return testedAtMs >= healthAtMs
		}
	}
}
