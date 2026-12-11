import Foundation

func registerPolicyTests(_ suite: inout TestSuite) {
	suite.run("launch agent plist renders expected keys and checks installed state") {
		let spec = LaunchAgentSpec()
		let data = try PulsePolicies.renderLaunchAgentPlist(spec: spec)
		let raw = try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any]
		try expectEqual(raw?["Label"] as? String, "me.sin6626.yozora-pulse")
		try expectEqual(raw?["ProgramArguments"] as? [String], ["/Applications/YozoraPulse.app/Contents/MacOS/YozoraPulse"])
		try expectEqual(raw?["RunAtLoad"] as? Bool, true)
		let keepAlive = raw?["KeepAlive"] as? [String: Bool]
		try expectEqual(keepAlive, ["Crashed": true])
		try expectEqual(raw?["LimitLoadToSessionType"] as? [String], ["Aqua"])
		try expectEqual(raw?["ProcessType"] as? String, "Interactive")
		try expectEqual(raw?["StandardOutPath"] as? String, "/dev/null")
		try expectEqual(raw?["StandardErrorPath"] as? String, "/dev/null")

		try expectEqual(PulsePolicies.isLaunchAgentEnabled(plistData: data, executableExists: true, spec: spec), true)
		try expectEqual(PulsePolicies.isLaunchAgentEnabled(plistData: data, executableExists: false, spec: spec), false)
		try expectEqual(PulsePolicies.isLaunchAgentEnabled(plistData: nil, executableExists: true, spec: spec), false)

		let wrongSpec = LaunchAgentSpec(label: "me.sin6626.other", installedExecutablePath: spec.installedExecutablePath)
		try expectEqual(PulsePolicies.isLaunchAgentEnabled(plistData: data, executableExists: true, spec: wrongSpec), false)
		try expectEqual(PulsePolicies.isLaunchAgentEnabled(plistData: Data("not-a-plist".utf8), executableExists: true, spec: spec), false)
	}

	suite.run("A1 lifecycle reducer clears before sleep/lock and guards wake behind isScreenLocked") {
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: false, event: .willSleep),
			LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: false, event: .willPowerOff),
			LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: false, event: .sessionDidResignActive),
			LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: false, event: .screenIsLocked),
			LifecycleDecision(nextIsScreenLocked: true, shouldClearTyping: true, shouldEnsureTapEnabled: false)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: true, event: .didWake),
			LifecycleDecision(nextIsScreenLocked: true, shouldClearTyping: false, shouldEnsureTapEnabled: false)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: false, event: .didWake),
			LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: false, shouldEnsureTapEnabled: true)
		)
		try expectEqual(
			PulsePolicies.reduceLifecycleEvent(isScreenLocked: true, event: .screenIsUnlocked),
			LifecycleDecision(nextIsScreenLocked: false, shouldClearTyping: false, shouldEnsureTapEnabled: true)
		)
	}

	suite.run("R3 and A5 tap creation gate and recovery backoff") {
		try expectEqual(PulsePolicies.shouldCreateTap(preflightGranted: false, isPaused: false, isScreenLocked: false, hasExistingTap: false), false)
		try expectEqual(PulsePolicies.shouldCreateTap(preflightGranted: true, isPaused: true, isScreenLocked: false, hasExistingTap: false), false)
		try expectEqual(PulsePolicies.shouldCreateTap(preflightGranted: true, isPaused: false, isScreenLocked: true, hasExistingTap: false), false)
		try expectEqual(PulsePolicies.shouldCreateTap(preflightGranted: true, isPaused: false, isScreenLocked: false, hasExistingTap: true), false)
		try expectEqual(PulsePolicies.shouldCreateTap(preflightGranted: true, isPaused: false, isScreenLocked: false, hasExistingTap: false), true)

		var state = TapRecoveryState()
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .timeout, preflightGranted: true, reenableSucceeded: false, nowMs: 100, state: &state), .reEnable)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: true, nowMs: 200, state: &state), .reEnable)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: false, nowMs: 1_000, state: &state), .rebuild)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: false, nowMs: 1_500, state: &state), .giveUpTemporarily)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: false, nowMs: 2_000, state: &state), .rebuild)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: false, nowMs: 3_000, state: &state), .rebuild)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: true, reenableSucceeded: false, nowMs: 4_000, state: &state), .giveUpTemporarily)
		try expectEqual(PulsePolicies.decideTapRecovery(reason: .userInput, preflightGranted: false, reenableSucceeded: false, nowMs: 5_000, state: &state), .enterMissingPermission)
		try expectEqual(state, TapRecoveryState(), "revoked permission clears rebuild budget")
	}

	suite.run("presentation maps status title, activity assertion, secret redaction, and fresher errors") {
		let secret = "super-secret-value-xyz"
		let cfg = PulseConfig(endpoint: URL(string: "https://api.sin6626.me/api/v2/fn/ps/update")!, key: secret, paused: false)
		try expectEqual(PulsePolicies.statusWidthSampleText, "20.0/s")

		let active = PulsePolicies.buildPresentation(
			snapshot: PulseSnapshot(
				configState: .loaded(cfg),
				hasPermission: true,
				isScreenLocked: false,
				isActive: true,
				quantizedCps: 4.5,
				sessionCounts: InputCounts(keys: 12, clicks: 3, scrolls: 4),
				todayCounts: InputCounts(keys: 50, clicks: 8, scrolls: 9),
				health: .synced(atMs: 500, statusCode: 200),
				testReport: nil,
				remoteMayBeActive: true
			),
			isSecureInputEnabled: false
		)
		try expectEqual(active.statusTitle, "4.5/s")
		try expectEqual(active.dimmedIcon, false)
		try expectEqual(active.shouldHoldActivityAssertion, true)
		try expectEqual(active.canTestConnection, true)
		try expectEqual(active.permissionActionEnabled, false)
		try expect(!active.secondaryStatusLine.contains(secret))

		let secure = PulsePolicies.buildPresentation(
			snapshot: PulseSnapshot(
				configState: .loaded(cfg),
				hasPermission: true,
				isScreenLocked: false,
				isActive: true,
				quantizedCps: 4.5,
				sessionCounts: InputCounts(),
				todayCounts: InputCounts(),
				health: .idle,
				testReport: nil,
				remoteMayBeActive: false
			),
			isSecureInputEnabled: true
		)
		try expectEqual(secure.statusTitle, "")
		try expect(secure.primaryStatusLine.contains("安全输入"))

		let newerError = PulsePolicies.buildPresentation(
			snapshot: PulseSnapshot(
				configState: .loaded(cfg),
				hasPermission: true,
				isScreenLocked: false,
				isActive: false,
				quantizedCps: 0,
				sessionCounts: InputCounts(),
				todayCounts: InputCounts(),
				health: .transientError(atMs: 2_000, summary: "服务端异常 (502)"),
				testReport: .completed(result: .ok(statusCode: 200), atMs: 1_000),
				remoteMayBeActive: false
			),
			isSecureInputEnabled: false
		)
		try expectEqual(newerError.statusTitle, "")
		try expectEqual(newerError.shouldHoldActivityAssertion, false)
		try expect(newerError.secondaryStatusLine.contains("502"), "newer sync error must override older test success")

		let loadedWithUnconfiguredReport = PulsePolicies.buildPresentation(
			snapshot: PulseSnapshot(
				configState: .loaded(cfg),
				hasPermission: true,
				isScreenLocked: false,
				isActive: false,
				quantizedCps: 0,
				sessionCounts: InputCounts(),
				todayCounts: InputCounts(),
				health: .synced(atMs: 3_000, statusCode: 200),
				testReport: .unconfigured,
				remoteMayBeActive: false
			),
			isSecureInputEnabled: false
		)
		try expect(loadedWithUnconfiguredReport.secondaryStatusLine.contains("同步正常"), "loaded config must not display stale unconfigured testReport")
	}
}
