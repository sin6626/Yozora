import Foundation

public struct PulseEngine: Sendable {
	public struct Config: Equatable, Sendable {
		public var windowMs: Int64
		public var startWeightThreshold: Double
		public var keyWeight: Double
		public var mouseClickWeight: Double
		public var scrollWeight: Double
		public var scrollThrottleMs: Int64
		public var idleTimeoutMs: Int64
		public var tickIntervalMs: Int64
		public var emaAlpha: Double
		public var maxCps: Double
		public var cpsStep: Double
		public var startDebounceMs: Int64
		public var heartbeatIntervalMs: Int64
		public var minChangeIntervalMs: Int64
		public var fastChangeDelta: Double
		public var remoteTypingTtlMs: Int64
		public var permissionPollIntervalMs: Int64
		public var configErrorBackoffMs: Int64
		public var transientBackoffScheduleMs: [Int64]
		public var normalTimeoutSeconds: TimeInterval
		public var cleanupTimeoutSeconds: TimeInterval

		public init(
			windowMs: Int64 = 4_000,
			startWeightThreshold: Double = 2.0,
			keyWeight: Double = 1.0,
			mouseClickWeight: Double = 1.0,
			scrollWeight: Double = 0.5,
			scrollThrottleMs: Int64 = 250,
			idleTimeoutMs: Int64 = 3_500,
			tickIntervalMs: Int64 = 500,
			emaAlpha: Double = 0.45,
			maxCps: Double = 20.0,
			cpsStep: Double = 0.5,
			startDebounceMs: Int64 = 250,
			heartbeatIntervalMs: Int64 = 2_200,
			minChangeIntervalMs: Int64 = 1_000,
			fastChangeDelta: Double = 1.0,
			remoteTypingTtlMs: Int64 = 10_000,
			permissionPollIntervalMs: Int64 = 3_000,
			configErrorBackoffMs: Int64 = 60_000,
			transientBackoffScheduleMs: [Int64] = [2_000, 4_000, 8_000, 16_000, 30_000],
			normalTimeoutSeconds: TimeInterval = 5.0,
			cleanupTimeoutSeconds: TimeInterval = 1.5
		) {
			self.windowMs = windowMs
			self.startWeightThreshold = startWeightThreshold
			self.keyWeight = keyWeight
			self.mouseClickWeight = mouseClickWeight
			self.scrollWeight = scrollWeight
			self.scrollThrottleMs = scrollThrottleMs
			self.idleTimeoutMs = idleTimeoutMs
			self.tickIntervalMs = tickIntervalMs
			self.emaAlpha = emaAlpha
			self.maxCps = maxCps
			self.cpsStep = cpsStep
			self.startDebounceMs = startDebounceMs
			self.heartbeatIntervalMs = heartbeatIntervalMs
			self.minChangeIntervalMs = minChangeIntervalMs
			self.fastChangeDelta = fastChangeDelta
			self.remoteTypingTtlMs = remoteTypingTtlMs
			self.permissionPollIntervalMs = permissionPollIntervalMs
			self.configErrorBackoffMs = configErrorBackoffMs
			self.transientBackoffScheduleMs = transientBackoffScheduleMs
			self.normalTimeoutSeconds = normalTimeoutSeconds
			self.cleanupTimeoutSeconds = cleanupTimeoutSeconds
		}
	}

	private struct Sample: Sendable {
		let atMs: Int64
		let weight: Double
	}

	private struct InFlightRequest: Sendable {
		let id: UInt64
		let payload: TypingWirePayload
		let reportsTest: Bool
	}

	public let config: Config
	private var configState: PulseConfigState
	private var hasPermission: Bool
	private var isScreenLocked: Bool
	private var highWaterNowMs: Int64
	private var currentDay: LocalDayKey
	private var sessionCounts = InputCounts()
	private var todayCounts = InputCounts()

	private var samples: [Sample] = []
	private var lastAcceptedScrollAtMs: Int64?
	private var lastAcceptedEventMs: Int64?
	private var isActive = false
	private var activatedAtMs: Int64?
	private var activeCycleHasSent = false
	private var smoothedCps = 0.0
	private var quantizedCps = 0.0
	private var lastEmaAtMs: Int64?

	private var nextRequestId: UInt64 = 1
	private var inFlight: InFlightRequest?
	private var pendingIntent: TypingWirePayload?
	private var bypassBackoffForClear = false
	private var pendingTestReport = false
	private var remoteMayBeActive = false
	private var lastActiveSentAtMs: Int64?
	private var lastSentActiveCps: Double?
	private var clearAttemptedSinceLastActive = false

	private var authBlocked = false
	private var consecutiveTransientFailures = 0
	private var nextRetryAtMs: Int64?
	private var nextPermissionPollAtMs: Int64?
	private var health: SyncHealth = .idle
	private var testReport: TestReport?
	private var customNotice: String?

	public init(
		config: Config = Config(),
		configState: PulseConfigState = .missing,
		hasPermission: Bool = false,
		isScreenLocked: Bool = false,
		initialNowMs: Int64 = 0,
		initialDay: LocalDayKey
	) {
		self.config = config
		self.configState = configState
		self.hasPermission = hasPermission
		self.isScreenLocked = isScreenLocked
		self.highWaterNowMs = initialNowMs
		self.currentDay = initialDay
		if !hasPermission && !isScreenLocked && !(configState.config?.paused ?? false) {
			self.nextPermissionPollAtMs = initialNowMs + config.permissionPollIntervalMs
		}
	}

	public static func quantizeCps(_ value: Double, isActive: Bool, step: Double = 0.5, maxCps: Double = 20.0) -> Double {
		guard isActive, value.isFinite, value > 0, step > 0, maxCps > 0 else {
			return 0
		}
		let clamped = min(value, maxCps)
		let rounded = (clamped / step).rounded(.toNearestOrAwayFromZero) * step
		return min(maxCps, max(step, rounded))
	}

	public var snapshot: PulseSnapshot {
		PulseSnapshot(
			configState: configState,
			hasPermission: hasPermission,
			isScreenLocked: isScreenLocked,
			isActive: isActive,
			quantizedCps: quantizedCps,
			sessionCounts: sessionCounts,
			todayCounts: todayCounts,
			health: health,
			testReport: testReport,
			remoteMayBeActive: remoteMayBeActive,
			customNotice: customNotice
		)
	}

	public mutating func setCustomNotice(_ notice: String?) {
		customNotice = notice
	}

	public mutating func recordInput(_ kind: InputKind, nowMs: Int64, day: LocalDayKey) -> [PulseAction] {
		let now = clampNow(nowMs)
		rollDayIfNeeded(day)
		var actions: [PulseAction] = []
		advanceActivityState(now: now)

		guard !isPaused, !isScreenLocked, hasPermission else {
			return dispatchIfReady(now: now)
		}

		if kind == .scroll {
			if let lastScroll = lastAcceptedScrollAtMs, now - lastScroll < config.scrollThrottleMs {
				return dispatchIfReady(now: now)
			}
			lastAcceptedScrollAtMs = now
		}

		sessionCounts.increment(kind)
		todayCounts.increment(kind)

		guard canSendActive else {
			return dispatchIfReady(now: now)
		}

		pruneSamples(now: now)
		samples.append(Sample(atMs: now, weight: weight(for: kind)))
		lastAcceptedEventMs = now

		if !isActive {
			let totalWeight = currentWindowWeight()
			if totalWeight >= config.startWeightThreshold {
				isActive = true
				activatedAtMs = now
				activeCycleHasSent = false
				smoothedCps = rawCps(windowWeight: totalWeight)
				lastEmaAtMs = now
				quantizedCps = Self.quantizeCps(smoothedCps, isActive: true, step: config.cpsStep, maxCps: config.maxCps)
			}
		}

		actions.append(contentsOf: dispatchIfReady(now: now))
		return actions
	}

	public mutating func tick(nowMs: Int64, day: LocalDayKey) -> [PulseAction] {
		let now = clampNow(nowMs)
		rollDayIfNeeded(day)
		var actions: [PulseAction] = []

		if shouldPollPermission, let pollAt = nextPermissionPollAtMs, now >= pollAt {
			nextPermissionPollAtMs = now + config.permissionPollIntervalMs
			actions.append(.pollPermission)
		}

		advanceActivityState(now: now)
		actions.append(contentsOf: dispatchIfReady(now: now))
		return actions
	}

	public mutating func handleResponse(requestId: UInt64, result: PulseSendResult, nowMs: Int64) -> [PulseAction] {
		let now = clampNow(nowMs)
		guard let current = inFlight, current.id == requestId else {
			return []
		}
		inFlight = nil

		if current.reportsTest {
			testReport = .completed(result: result, atMs: now)
		}

		switch result {
		case .ok(let statusCode):
			consecutiveTransientFailures = 0
			nextRetryAtMs = nil
			health = .synced(atMs: now, statusCode: statusCode)
			if case .clear = current.payload {
				remoteMayBeActive = false
				clearAttemptedSinceLastActive = false
				dropRedundantPendingClear()
			}
		case .unauthorized:
			consecutiveTransientFailures = 0
			nextRetryAtMs = nil
			authBlocked = true
			remoteMayBeActive = false
			clearAttemptedSinceLastActive = false
			bypassBackoffForClear = false
			pendingIntent = nil
			if pendingTestReport {
				pendingTestReport = false
				testReport = .completed(result: result, atMs: now)
			}
			clearLocalActivity()
			health = .authBlocked(atMs: now)
		case .redirectBlocked, .configHTTP:
			consecutiveTransientFailures = 0
			nextRetryAtMs = now + config.configErrorBackoffMs
			remoteMayBeActive = false
			clearAttemptedSinceLastActive = false
			dropRedundantPendingClear()
			health = .configError(atMs: now, summary: result.summary)
		case .invalidResponse, .encodingFailed:
			consecutiveTransientFailures = 0
			nextRetryAtMs = now + config.configErrorBackoffMs
			if case .clear = current.payload {
				remoteMayBeActive = false
				dropRedundantPendingClear()
			}
			health = .configError(atMs: now, summary: result.summary)
		case .transientHTTP, .networkError:
			let schedule = config.transientBackoffScheduleMs
			let index = min(consecutiveTransientFailures, max(0, schedule.count - 1))
			let delay = schedule.isEmpty ? 30_000 : schedule[index]
			consecutiveTransientFailures += 1
			nextRetryAtMs = now + delay
			if case .clear = current.payload {
				remoteMayBeActive = false
				dropRedundantPendingClear()
			}
			health = .transientError(atMs: now, summary: result.summary)
		}

		advanceActivityState(now: now)
		return dispatchIfReady(now: now)
	}

	public mutating func requestTestConnection(nowMs: Int64) -> [PulseAction] {
		let now = clampNow(nowMs)
		guard configState.config != nil else {
			pendingTestReport = false
			testReport = .unconfigured
			return []
		}
		authBlocked = false
		consecutiveTransientFailures = 0
		nextRetryAtMs = nil
		customNotice = nil
		clearLocalActivity()
		pendingIntent = .clear
		bypassBackoffForClear = true
		pendingTestReport = true
		testReport = .testing
		return dispatchIfReady(now: now)
	}

	public mutating func setPaused(_ paused: Bool, nowMs: Int64) -> [PulseAction] {
		guard var loaded = configState.config, loaded.paused != paused else {
			return []
		}
		loaded.paused = paused
		return applyConfig(.loaded(loaded), forceResetErrors: false, nowMs: nowMs)
	}

	public mutating func setPermissionGranted(_ granted: Bool, nowMs: Int64) -> [PulseAction] {
		let now = clampNow(nowMs)
		if hasPermission == granted {
			syncPermissionPollDeadline(now: now)
			return []
		}
		hasPermission = granted
		syncPermissionPollDeadline(now: now)
		if !granted {
			clearLocalActivity()
			enqueueClearIfRemoteActive()
			return dispatchIfReady(now: now)
		}
		return []
	}

	public mutating func applyConfig(_ newState: PulseConfigState, forceResetErrors: Bool = false, nowMs: Int64) -> [PulseAction] {
		let now = clampNow(nowMs)
		let oldState = configState

		if newState == oldState {
			guard forceResetErrors else {
				return []
			}
			resetErrors()
			if testReport != .testing {
				testReport = nil
			}
			return dispatchIfReady(now: now)
		}

		var actions: [PulseAction] = []
		let oldConfig = oldState.config
		let newConfig = newState.config
		let endpointChanged = oldConfig?.endpoint != newConfig?.endpoint
		let keyChanged = oldConfig?.key != newConfig?.key
		let cancelledTest = (inFlight?.reportsTest ?? false) || pendingTestReport

		if let old = oldConfig, remoteMayBeActive, endpointChanged {
			actions.append(.sendCleanup(target: old.target, timeoutSeconds: config.cleanupTimeoutSeconds))
			resetRemoteTracking()
		}

		configState = newState
		syncPermissionPollDeadline(now: now)

		switch newState {
		case .missing, .invalid:
			clearLocalActivity()
			resetRemoteTracking()
			resetErrors()
			if cancelledTest {
				pendingTestReport = false
				testReport = .unconfigured
			} else {
				testReport = nil
			}
		case .loaded(let loaded):
			if endpointChanged || keyChanged {
				inFlight = nil
				resetErrors()
				if cancelledTest {
					pendingIntent = .clear
					bypassBackoffForClear = true
					pendingTestReport = true
					testReport = .testing
				} else {
					testReport = nil
				}
				if endpointChanged {
					activeCycleHasSent = false
					lastSentActiveCps = nil
				}
			} else {
				if forceResetErrors {
					resetErrors()
					if !cancelledTest {
						testReport = nil
					}
				} else if !cancelledTest && testReport == .unconfigured {
					testReport = nil
				}
			}
			if loaded.paused {
				clearLocalActivity()
				enqueueClearIfRemoteActive()
			}
		}

		actions.append(contentsOf: dispatchIfReady(now: now))
		return actions
	}

	public mutating func applyLifecycleEvent(_ event: SystemLifecycleEvent, nowMs: Int64) -> (actions: [PulseAction], shouldEnsureTapEnabled: Bool) {
		let now = clampNow(nowMs)
		let decision = PulsePolicies.reduceLifecycleEvent(isScreenLocked: isScreenLocked, event: event)
		isScreenLocked = decision.nextIsScreenLocked
		syncPermissionPollDeadline(now: now)

		var actions: [PulseAction] = []
		if decision.shouldClearTyping {
			clearLocalActivity()
			if let target = configState.config?.target, remoteMayBeActive {
				actions.append(.sendCleanup(target: target, timeoutSeconds: config.cleanupTimeoutSeconds))
				clearAttemptedSinceLastActive = true
			}
			remoteMayBeActive = false
			inFlight = nil
			pendingIntent = nil
			bypassBackoffForClear = false
			pendingTestReport = false
			if testReport == .testing {
				testReport = nil
			}
		}
		return (actions, decision.shouldEnsureTapEnabled)
	}

	public mutating func prepareForTermination() -> PulseAction? {
		clearLocalActivity()
		pendingIntent = nil
		bypassBackoffForClear = false
		pendingTestReport = false
		if testReport == .testing {
			testReport = nil
		}
		inFlight = nil
		guard let target = configState.config?.target, remoteMayBeActive else {
			return nil
		}
		remoteMayBeActive = false
		return .sendCleanup(target: target, timeoutSeconds: config.cleanupTimeoutSeconds)
	}

	public func nextWakeDeadline(nowMs: Int64) -> Int64? {
		let now = max(nowMs, highWaterNowMs)
		var earliest: Int64?

		func consider(_ candidate: Int64) {
			if let current = earliest {
				if candidate < current {
					earliest = candidate
				}
			} else {
				earliest = candidate
			}
		}

		if shouldPollPermission, let pollAt = nextPermissionPollAtMs {
			consider(max(now, pollAt))
		}

		if isActive {
			if let lastEvent = lastAcceptedEventMs {
				consider(max(now, lastEvent + config.idleTimeoutMs))
			}
			if !activeCycleHasSent, let activatedAt = activatedAtMs {
				let debounceAt = activatedAt + config.startDebounceMs
				if now < debounceAt {
					consider(debounceAt)
				} else if let lastEma = lastEmaAtMs, inFlight != nil || nextRetryAtMs != nil {
					consider(max(now, lastEma + config.tickIntervalMs))
				}
			} else if let lastEma = lastEmaAtMs {
				consider(max(now, lastEma + config.tickIntervalMs))
			}
		}

		if remoteMayBeActive && inFlight == nil && pendingIntent != .clear, let lastSent = lastActiveSentAtMs {
			consider(max(now, lastSent + config.remoteTypingTtlMs))
		}

		if configState.config != nil && inFlight == nil && !authBlocked {
			if let pending = pendingIntent {
				switch pending {
				case .clear:
					if bypassBackoffForClear || pendingTestReport {
						consider(now)
					} else {
						consider(max(now, nextRetryAtMs ?? now))
					}
				case .active:
					if canSendActive {
						let desired = pendingTestReport ? now : desiredActiveSendTime(now: now)
						let gated = pendingTestReport ? desired : max(desired, nextRetryAtMs ?? desired)
						consider(max(now, gated))
					} else if pendingTestReport {
						consider(now)
					}
				}
			} else if isActive && canSendActive {
				let desired = desiredActiveSendTime(now: now)
				consider(max(now, max(desired, nextRetryAtMs ?? desired)))
			}
		}

		return earliest
	}

	private var isPaused: Bool {
		configState.config?.paused ?? false
	}

	private var shouldPollPermission: Bool {
		!hasPermission && !isPaused && !isScreenLocked
	}

	private var canSendActive: Bool {
		configState.config != nil && !isPaused && !isScreenLocked && hasPermission && !authBlocked
	}

	private mutating func clampNow(_ nowMs: Int64) -> Int64 {
		if nowMs < highWaterNowMs {
			return highWaterNowMs
		}
		highWaterNowMs = nowMs
		return nowMs
	}

	private mutating func rollDayIfNeeded(_ day: LocalDayKey) {
		if day != currentDay {
			currentDay = day
			todayCounts = InputCounts()
		}
	}

	private func weight(for kind: InputKind) -> Double {
		switch kind {
		case .keyDown:
			return config.keyWeight
		case .mouseClick:
			return config.mouseClickWeight
		case .scroll:
			return config.scrollWeight
		}
	}

	private mutating func pruneSamples(now: Int64) {
		let cutoff = now - config.windowMs
		samples.removeAll { $0.atMs <= cutoff }
	}

	private func currentWindowWeight() -> Double {
		samples.reduce(0.0) { $0 + $1.weight }
	}

	private func rawCps(windowWeight: Double) -> Double {
		guard config.windowMs > 0 else {
			return 0
		}
		return windowWeight / (Double(config.windowMs) / 1_000.0)
	}

	private mutating func clearLocalActivity() {
		samples.removeAll(keepingCapacity: true)
		lastAcceptedEventMs = nil
		isActive = false
		activatedAtMs = nil
		activeCycleHasSent = false
		smoothedCps = 0
		quantizedCps = 0
		lastEmaAtMs = nil
	}

	private mutating func enqueueClearIfRemoteActive() {
		if (remoteMayBeActive && !clearAttemptedSinceLastActive) || pendingTestReport {
			pendingIntent = .clear
			bypassBackoffForClear = true
		} else if case .active = pendingIntent {
			pendingIntent = nil
		}
	}

	private mutating func dropRedundantPendingClear() {
		if !pendingTestReport, pendingIntent == .clear {
			pendingIntent = nil
			bypassBackoffForClear = false
		}
	}

	private mutating func resetRemoteTracking() {
		inFlight = nil
		pendingIntent = nil
		bypassBackoffForClear = false
		remoteMayBeActive = false
		lastActiveSentAtMs = nil
		lastSentActiveCps = nil
		clearAttemptedSinceLastActive = false
		activeCycleHasSent = false
	}

	private mutating func resetErrors() {
		authBlocked = false
		consecutiveTransientFailures = 0
		nextRetryAtMs = nil
		customNotice = nil
		switch health {
		case .authBlocked, .configError, .transientError:
			health = .idle
		case .idle, .synced:
			break
		}
	}

	private mutating func syncPermissionPollDeadline(now: Int64) {
		if shouldPollPermission {
			if nextPermissionPollAtMs == nil {
				nextPermissionPollAtMs = now + config.permissionPollIntervalMs
			}
		} else {
			nextPermissionPollAtMs = nil
		}
	}

	private mutating func advanceActivityState(now: Int64) {
		if remoteMayBeActive && inFlight == nil && pendingIntent != .clear,
		   let lastSent = lastActiveSentAtMs,
		   now - lastSent >= config.remoteTypingTtlMs {
			remoteMayBeActive = false
			clearAttemptedSinceLastActive = false
		}

		guard isActive else {
			return
		}

		if let lastEvent = lastAcceptedEventMs, now - lastEvent >= config.idleTimeoutMs {
			clearLocalActivity()
			enqueueClearIfRemoteActive()
			return
		}

		pruneSamples(now: now)
		let currentRaw = rawCps(windowWeight: currentWindowWeight())

		if !activeCycleHasSent {
			if let activatedAt = activatedAtMs, now - activatedAt >= config.startDebounceMs {
				smoothedCps = currentRaw
				lastEmaAtMs = now
				quantizedCps = Self.quantizeCps(smoothedCps, isActive: true, step: config.cpsStep, maxCps: config.maxCps)
			}
			return
		}

		if let lastEma = lastEmaAtMs, now - lastEma >= config.tickIntervalMs {
			if now - lastEma > config.tickIntervalMs * 2 {
				smoothedCps = currentRaw
			} else {
				smoothedCps = config.emaAlpha * currentRaw + (1.0 - config.emaAlpha) * smoothedCps
			}
			lastEmaAtMs = now
			quantizedCps = Self.quantizeCps(smoothedCps, isActive: true, step: config.cpsStep, maxCps: config.maxCps)
		}
	}

	private func desiredActiveSendTime(now: Int64) -> Int64 {
		if !activeCycleHasSent, let activatedAt = activatedAtMs {
			return activatedAt + config.startDebounceMs
		}
		guard let lastSent = lastActiveSentAtMs else {
			return now
		}
		if let previousCps = lastSentActiveCps, abs(quantizedCps - previousCps) >= config.fastChangeDelta {
			return lastSent + config.minChangeIntervalMs
		}
		return lastSent + config.heartbeatIntervalMs
	}

	private mutating func dispatchIfReady(now: Int64) -> [PulseAction] {
		if isActive && canSendActive {
			let desired = desiredActiveSendTime(now: now)
			if now >= desired && quantizedCps > 0 {
				pendingIntent = .active(cps: quantizedCps)
				bypassBackoffForClear = false
			}
		}

		guard let loaded = configState.config, inFlight == nil, !authBlocked else {
			return []
		}
		guard let payload = pendingIntent else {
			return []
		}

		var payloadToSend = payload
		switch payloadToSend {
		case .clear:
			if !bypassBackoffForClear && !pendingTestReport, let retryAt = nextRetryAtMs, now < retryAt {
				return []
			}
			clearAttemptedSinceLastActive = true
		case .active:
			if !canSendActive {
				if pendingTestReport {
					payloadToSend = .clear
					clearAttemptedSinceLastActive = true
				} else {
					pendingIntent = nil
					return []
				}
			} else {
				if !pendingTestReport, let retryAt = nextRetryAtMs, now < retryAt {
					return []
				}
				activeCycleHasSent = true
				remoteMayBeActive = true
				lastActiveSentAtMs = now
				clearAttemptedSinceLastActive = false
				if case .active(let cps) = payloadToSend {
					lastSentActiveCps = cps
				}
			}
		}

		let requestId = nextRequestId
		nextRequestId &+= 1
		let reportsTest = pendingTestReport
		pendingTestReport = false
		pendingIntent = nil
		bypassBackoffForClear = false
		inFlight = InFlightRequest(id: requestId, payload: payloadToSend, reportsTest: reportsTest)
		return [.send(requestId: requestId, target: loaded.target, payload: payloadToSend, timeoutSeconds: config.normalTimeoutSeconds)]
	}
}
