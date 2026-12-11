import AppKit
import Carbon.HIToolbox
import CoreGraphics
import Foundation

struct MonotonicMillisClock: Sendable {
	private let origin: ContinuousClock.Instant

	init(origin: ContinuousClock.Instant = ContinuousClock.now) {
		self.origin = origin
	}

	func millis(at instant: ContinuousClock.Instant = ContinuousClock.now) -> Int64 {
		let duration = origin.duration(to: instant)
		let (secMs, overflow) = duration.components.seconds.multipliedReportingOverflow(by: 1_000)
		if overflow {
			return duration.components.seconds >= 0 ? Int64.max : 0
		}
		let subMs = duration.components.attoseconds / 1_000_000_000_000_000
		let (total, addOverflow) = secMs.addingReportingOverflow(subMs)
		if addOverflow {
			return secMs >= 0 ? Int64.max : 0
		}
		return max(0, total)
	}
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
	private let configDirectory: URL
	private let configURL: URL
	private let launchAgentManager: LaunchAgentManager
	private let clock = MonotonicMillisClock()

	private var engine: PulseEngine
	private var tapRecoveryState = TapRecoveryState()
	private var isSecureInputEnabled = false
	private var statusBarController: StatusBarController?
	private var inputMonitor: InputMonitor?
	private var sleepWatcher: SleepWatcher?
	private var directoryWatcher: DispatchSourceFileSystemObject?
	private var configReloadTask: Task<Void, Never>?
	private var wakeTimer: DispatchSourceTimer?
	private var inFlightTask: Task<Void, Never>?
	private var inFlightRequestId: UInt64?
	private var cleanupTasks: [UUID: Task<Void, Never>] = [:]
	private var activityToken: NSObjectProtocol?
	private var isTerminating = false
	private var didReplyToTerminate = false

	init(configDirectory: URL, configURL: URL, launchAgentManager: LaunchAgentManager) {
		self.configDirectory = configDirectory
		self.configURL = configURL
		self.launchAgentManager = launchAgentManager
		let initialConfig = PulseConfigStore.load(from: configURL)
		let initialPermission = CGPreflightListenEventAccess()
		self.engine = PulseEngine(
			configState: initialConfig,
			hasPermission: initialPermission,
			isScreenLocked: false,
			initialNowMs: 0,
			initialDay: LocalDayKey.from(date: Date())
		)
		super.init()
	}

	func applicationDidFinishLaunching(_ notification: Notification) {
		isSecureInputEnabled = IsSecureEventInputEnabled()

		statusBarController = StatusBarController(handlers: StatusBarController.Handlers(
			onMenuWillOpen: { [weak self] in self?.handleMenuWillOpen() },
			onTogglePause: { [weak self] in self?.handleTogglePause() },
			onTestConnection: { [weak self] in self?.handleTestConnection() },
			onToggleLaunchAtLogin: { [weak self] in self?.handleToggleLaunchAtLogin() },
			onOpenConfig: { [weak self] in self?.handleOpenConfig() },
			onReloadConfig: { [weak self] in self?.handleReloadConfig(forceResetErrors: true) },
			onRequestPermission: { [weak self] in self?.handleRequestPermission() },
			onQuit: { NSApp.terminate(nil) }
		))

		inputMonitor = InputMonitor(
			onEvent: { [weak self] kind, instant in
				DispatchQueue.main.async {
					MainActor.assumeIsolated {
						self?.handleRawInput(kind: kind, instant: instant)
					}
				}
			},
			onDisabled: { [weak self] disabled in
				DispatchQueue.main.async {
					MainActor.assumeIsolated {
						self?.handleTapDisabled(disabled)
					}
				}
			},
			onCreationFailed: { [weak self] in
				DispatchQueue.main.async {
					MainActor.assumeIsolated {
						self?.handleTapCreationFailed()
					}
				}
			}
		)

		sleepWatcher = SleepWatcher { [weak self] event in
			self?.handleLifecycleEvent(event)
		}

		startConfigDirectoryWatcher()
		syncInputMonitor()
		let nowMs = clock.millis()
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
		if isTerminating {
			return .terminateLater
		}
		isTerminating = true
		stopBackgroundComponents()

		guard case .sendCleanup(let target, let timeout) = engine.prepareForTermination() else {
			return .terminateNow
		}

		DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(1_500)) { [weak self] in
			MainActor.assumeIsolated {
				self?.finishTerminate()
			}
		}

		let taskId = UUID()
		cleanupTasks[taskId] = Task { [weak self] in
			_ = await PulseTransport(target: target, timeoutSeconds: timeout).send(.clear)
			_ = self?.cleanupTasks.removeValue(forKey: taskId)
			self?.finishTerminate()
		}
		return .terminateLater
	}

	private func finishTerminate() {
		guard !didReplyToTerminate else {
			return
		}
		didReplyToTerminate = true
		for task in cleanupTasks.values {
			task.cancel()
		}
		cleanupTasks.removeAll()
		NSApp.reply(toApplicationShouldTerminate: true)
	}

	private func stopBackgroundComponents() {
		wakeTimer?.cancel()
		wakeTimer = nil
		configReloadTask?.cancel()
		configReloadTask = nil
		directoryWatcher?.cancel()
		directoryWatcher = nil
		sleepWatcher?.stop()
		sleepWatcher = nil
		inputMonitor?.stop()
		inFlightTask?.cancel()
		inFlightTask = nil
		inFlightRequestId = nil
		endActivityAssertion()
	}

	private func handleRawInput(kind: InputKind, instant: ContinuousClock.Instant) {
		guard !isTerminating else {
			return
		}
		let secure = IsSecureEventInputEnabled()
		if secure {
			if !isSecureInputEnabled {
				isSecureInputEnabled = true
				refreshPresentation()
			}
			return
		}
		isSecureInputEnabled = false
		let nowMs = clock.millis(at: instant)
		let actions = engine.recordInput(kind, nowMs: nowMs, day: LocalDayKey.from(date: Date()))
		applyActions(actions, nowMs: nowMs)
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleTapDisabled(_ disabled: TapDisabledEvent) {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis(at: disabled.at)
		let decision = PulsePolicies.decideTapRecovery(
			reason: disabled.reason,
			preflightGranted: disabled.preflightGranted,
			reenableSucceeded: disabled.reenableSucceeded,
			nowMs: nowMs,
			state: &tapRecoveryState
		)
		switch decision {
		case .reEnable:
			engine.setCustomNotice(nil)
		case .rebuild:
			inputMonitor?.stop()
			syncInputMonitor()
		case .enterMissingPermission:
			inputMonitor?.stop()
			let actions = engine.setPermissionGranted(false, nowMs: nowMs)
			applyActions(actions, nowMs: nowMs)
		case .giveUpTemporarily:
			inputMonitor?.stop()
			engine.setCustomNotice("输入监控已中断，请点击重新加载配置或重开")
		}
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleTapCreationFailed() {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		let granted = CGPreflightListenEventAccess()
		if !granted {
			let actions = engine.setPermissionGranted(false, nowMs: nowMs)
			applyActions(actions, nowMs: nowMs)
		} else {
			engine.setCustomNotice("无法创建输入监控，请移除旧授权后重新添加并重开")
		}
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleLifecycleEvent(_ event: SystemLifecycleEvent) {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		let outcome = engine.applyLifecycleEvent(event, nowMs: nowMs)
		applyActions(outcome.actions, nowMs: nowMs)
		if outcome.shouldEnsureTapEnabled {
			tapRecoveryState = TapRecoveryState()
			ensureTapEnabled(nowMs: nowMs)
		} else if engine.snapshot.isScreenLocked {
			inputMonitor?.stop()
		}
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleMenuWillOpen() {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		isSecureInputEnabled = IsSecureEventInputEnabled()
		let granted = CGPreflightListenEventAccess()
		let actions = engine.setPermissionGranted(granted, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		syncInputMonitor()
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleTogglePause() {
		guard !isTerminating, var config = engine.snapshot.configState.config else {
			return
		}
		let nowMs = clock.millis()
		config.paused.toggle()
		do {
			try PulseConfigStore.save(config, to: configURL)
		} catch {
			engine.setCustomNotice("保存暂停状态失败")
			refreshPresentation()
			return
		}
		engine.setCustomNotice(nil)
		let actions = engine.setPaused(config.paused, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		if !config.paused {
			tapRecoveryState = TapRecoveryState()
		}
		syncInputMonitor()
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleTestConnection() {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		let actions = engine.requestTestConnection(nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleToggleLaunchAtLogin() {
		guard !isTerminating else {
			return
		}
		let nextEnabled = !launchAgentManager.isEnabled()
		do {
			try launchAgentManager.setEnabled(nextEnabled)
			engine.setCustomNotice(nil)
		} catch LaunchAgentError.appNotInstalled {
			engine.setCustomNotice("请先运行 bash tools/companion-mac/scripts/build.sh --install")
		} catch {
			engine.setCustomNotice(nextEnabled ? "写入开机自启配置失败" : "移除开机自启配置失败")
		}
		refreshPresentation()
	}

	private func handleOpenConfig() {
		guard !isTerminating else {
			return
		}
		do {
			_ = try PulseConfigStore.writePlaceholderIfMissing(at: configURL)
		} catch {
			engine.setCustomNotice("无法创建配置文件")
			refreshPresentation()
			return
		}
		if !NSWorkspace.shared.open(configURL) {
			engine.setCustomNotice("无法打开配置文件")
			refreshPresentation()
		}
	}

	private func handleReloadConfig(forceResetErrors: Bool) {
		guard !isTerminating else {
			return
		}
		let loaded = PulseConfigStore.load(from: configURL)
		if !forceResetErrors && loaded == engine.snapshot.configState {
			return
		}
		let nowMs = clock.millis()
		let actions = engine.applyConfig(loaded, forceResetErrors: forceResetErrors, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		if forceResetErrors {
			tapRecoveryState = TapRecoveryState()
			ensureTapEnabled(nowMs: nowMs)
		} else {
			syncInputMonitor()
		}
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func handleRequestPermission() {
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		let granted = CGRequestListenEventAccess()
		if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent") {
			NSWorkspace.shared.open(url)
		}
		tapRecoveryState = TapRecoveryState()
		let actions = engine.setPermissionGranted(granted, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		syncInputMonitor()
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func ensureTapEnabled(nowMs: Int64) {
		let granted = CGPreflightListenEventAccess()
		let actions = engine.setPermissionGranted(granted, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		let snap = engine.snapshot
		let isPaused = snap.configState.config?.paused ?? false
		guard granted && !isPaused && !snap.isScreenLocked else {
			inputMonitor?.stop()
			return
		}
		if let monitor = inputMonitor, monitor.isRunning {
			if !monitor.tryEnableIfRunning() {
				monitor.stop()
				monitor.startIfAllowed(isPaused: isPaused, isScreenLocked: snap.isScreenLocked)
			}
		} else {
			inputMonitor?.startIfAllowed(isPaused: isPaused, isScreenLocked: snap.isScreenLocked)
		}
	}

	private func syncInputMonitor() {
		let snap = engine.snapshot
		let isPaused = snap.configState.config?.paused ?? false
		if !snap.hasPermission || isPaused || snap.isScreenLocked {
			inputMonitor?.stop()
		} else {
			inputMonitor?.startIfAllowed(isPaused: isPaused, isScreenLocked: snap.isScreenLocked)
		}
	}

	private func startConfigDirectoryWatcher() {
		let fd = open(configDirectory.path, O_EVTONLY)
		guard fd >= 0 else {
			return
		}
		let source = DispatchSource.makeFileSystemObjectSource(
			fileDescriptor: fd,
			eventMask: [.write, .rename, .delete, .extend, .attrib],
			queue: .main
		)
		source.setEventHandler { [weak self] in
			MainActor.assumeIsolated {
				self?.scheduleConfigReload()
			}
		}
		source.setCancelHandler {
			close(fd)
		}
		source.resume()
		directoryWatcher = source
	}

	private func scheduleConfigReload() {
		configReloadTask?.cancel()
		configReloadTask = Task { [weak self] in
			try? await Task.sleep(for: .milliseconds(300))
			guard !Task.isCancelled else {
				return
			}
			self?.handleReloadConfig(forceResetErrors: false)
		}
	}

	private func handleWakeTimer() {
		wakeTimer?.cancel()
		wakeTimer = nil
		guard !isTerminating else {
			return
		}
		let nowMs = clock.millis()
		let actions = engine.tick(nowMs: nowMs, day: LocalDayKey.from(date: Date()))
		applyActions(actions, nowMs: nowMs)
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func rescheduleWakeTimer(nowMs: Int64) {
		wakeTimer?.cancel()
		wakeTimer = nil
		guard !isTerminating, let deadlineMs = engine.nextWakeDeadline(nowMs: nowMs) else {
			return
		}
		let delayMs = max(0, deadlineMs - nowMs)
		let clampedMs = Int(min(delayMs, Int64(Int.max)))
		let timer = DispatchSource.makeTimerSource(queue: .main)
		timer.schedule(deadline: .now() + .milliseconds(clampedMs), repeating: .never, leeway: .milliseconds(25))
		timer.setEventHandler { [weak self] in
			MainActor.assumeIsolated {
				self?.handleWakeTimer()
			}
		}
		timer.resume()
		wakeTimer = timer
	}

	private func applyActions(_ actions: [PulseAction], nowMs: Int64) {
		for action in actions {
			switch action {
			case .send(let requestId, let target, let payload, let timeout):
				inFlightTask?.cancel()
				inFlightRequestId = requestId
				inFlightTask = Task { [weak self] in
					let result = await PulseTransport(target: target, timeoutSeconds: timeout).send(payload)
					self?.handleSendCompletion(requestId: requestId, result: result)
				}
			case .sendCleanup(let target, let timeout):
				inFlightTask?.cancel()
				inFlightTask = nil
				inFlightRequestId = nil
				let taskId = UUID()
				cleanupTasks[taskId] = Task { [weak self] in
					_ = await PulseTransport(target: target, timeoutSeconds: timeout).send(.clear)
					_ = self?.cleanupTasks.removeValue(forKey: taskId)
				}
			case .pollPermission:
				let granted = CGPreflightListenEventAccess()
				let followUp = engine.setPermissionGranted(granted, nowMs: nowMs)
				syncInputMonitor()
				if !followUp.isEmpty {
					applyActions(followUp, nowMs: nowMs)
				}
			}
		}
	}

	private func handleSendCompletion(requestId: UInt64, result: PulseSendResult) {
		guard !isTerminating, inFlightRequestId == requestId else {
			return
		}
		inFlightTask = nil
		inFlightRequestId = nil
		let nowMs = clock.millis()
		let actions = engine.handleResponse(requestId: requestId, result: result, nowMs: nowMs)
		applyActions(actions, nowMs: nowMs)
		refreshPresentation()
		rescheduleWakeTimer(nowMs: nowMs)
	}

	private func refreshPresentation() {
		let presentation = PulsePolicies.buildPresentation(
			snapshot: engine.snapshot,
			isSecureInputEnabled: isSecureInputEnabled
		)
		syncActivityAssertion(active: presentation.shouldHoldActivityAssertion)
		statusBarController?.update(
			presentation: presentation,
			launchAtLoginEnabled: launchAgentManager.isEnabled()
		)
	}

	private func syncActivityAssertion(active: Bool) {
		if active {
			if activityToken == nil {
				activityToken = ProcessInfo.processInfo.beginActivity(
					options: .userInitiatedAllowingIdleSystemSleep,
					reason: "Keep typing rate heartbeat timely"
				)
			}
		} else {
			endActivityAssertion()
		}
	}

	private func endActivityAssertion() {
		if let token = activityToken {
			ProcessInfo.processInfo.endActivity(token)
			activityToken = nil
		}
	}
}
