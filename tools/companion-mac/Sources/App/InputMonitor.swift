import CoreGraphics
import Foundation

struct TapDisabledEvent: Sendable {
	let reason: TapDisabledReason
	let preflightGranted: Bool
	let reenableSucceeded: Bool
	let at: ContinuousClock.Instant
}

private final class TapSession: @unchecked Sendable {
	let generation: UInt64
	let onEvent: @Sendable (InputKind, ContinuousClock.Instant) -> Void
	let onDisabled: @Sendable (TapDisabledEvent) -> Void
	private let lock = NSLock()
	private var runLoop: CFRunLoop?
	private var tap: CFMachPort?
	private var stopped = false

	init(
		generation: UInt64,
		onEvent: @escaping @Sendable (InputKind, ContinuousClock.Instant) -> Void,
		onDisabled: @escaping @Sendable (TapDisabledEvent) -> Void
	) {
		self.generation = generation
		self.onEvent = onEvent
		self.onDisabled = onDisabled
	}

	func attach(runLoop: CFRunLoop, tap: CFMachPort) -> Bool {
		lock.lock()
		defer { lock.unlock() }
		if stopped {
			return false
		}
		self.runLoop = runLoop
		self.tap = tap
		return true
	}

	func currentTap() -> CFMachPort? {
		lock.lock()
		defer { lock.unlock() }
		return stopped ? nil : tap
	}

	func tryEnableExistingTap() -> Bool {
		lock.lock()
		let activeTap = stopped ? nil : tap
		lock.unlock()
		guard let activeTap else {
			return false
		}
		CGEvent.tapEnable(tap: activeTap, enable: true)
		return CGEvent.tapIsEnabled(tap: activeTap)
	}

	func stop() {
		lock.lock()
		stopped = true
		let activeTap = tap
		let activeRunLoop = runLoop
		tap = nil
		runLoop = nil
		lock.unlock()

		if let activeTap {
			CGEvent.tapEnable(tap: activeTap, enable: false)
			CFMachPortInvalidate(activeTap)
		}
		if let activeRunLoop {
			CFRunLoopPerformBlock(activeRunLoop, CFRunLoopMode.commonModes.rawValue) {
				CFRunLoopStop(activeRunLoop)
			}
			CFRunLoopWakeUp(activeRunLoop)
		}
	}

	func handle(type: CGEventType, event: CGEvent) {
		switch type {
		case .keyDown:
			guard event.getIntegerValueField(.keyboardEventAutorepeat) == 0 else {
				return
			}
			onEvent(.keyDown, ContinuousClock.now)
		case .leftMouseDown, .rightMouseDown, .otherMouseDown:
			onEvent(.mouseClick, ContinuousClock.now)
		case .scrollWheel:
			guard event.getIntegerValueField(.scrollWheelEventMomentumPhase) == 0 else {
				return
			}
			onEvent(.scroll, ContinuousClock.now)
		case .tapDisabledByTimeout:
			let capturedAt = ContinuousClock.now
			var enabled = false
			if let tap = currentTap() {
				CGEvent.tapEnable(tap: tap, enable: true)
				enabled = CGEvent.tapIsEnabled(tap: tap)
			}
			if !enabled {
				onDisabled(TapDisabledEvent(
					reason: .userInput,
					preflightGranted: CGPreflightListenEventAccess(),
					reenableSucceeded: false,
					at: capturedAt
				))
			}
		case .tapDisabledByUserInput:
			let capturedAt = ContinuousClock.now
			let granted = CGPreflightListenEventAccess()
			var enabled = false
			if granted, let tap = currentTap() {
				CGEvent.tapEnable(tap: tap, enable: true)
				enabled = CGEvent.tapIsEnabled(tap: tap)
			}
			onDisabled(TapDisabledEvent(
				reason: .userInput,
				preflightGranted: granted,
				reenableSucceeded: enabled,
				at: capturedAt
			))
		default:
			break
		}
	}
}

private let eventTapCallback: CGEventTapCallBack = { _, type, event, userInfo in
	if let userInfo {
		Unmanaged<TapSession>.fromOpaque(userInfo).takeUnretainedValue().handle(type: type, event: event)
	}
	return Unmanaged.passUnretained(event)
}

final class InputMonitor: @unchecked Sendable {
	private let lock = NSLock()
	private var session: TapSession?
	private var generation: UInt64 = 0
	private let onEvent: @Sendable (InputKind, ContinuousClock.Instant) -> Void
	private let onDisabled: @Sendable (TapDisabledEvent) -> Void
	private let onCreationFailed: @Sendable () -> Void

	init(
		onEvent: @escaping @Sendable (InputKind, ContinuousClock.Instant) -> Void,
		onDisabled: @escaping @Sendable (TapDisabledEvent) -> Void,
		onCreationFailed: @escaping @Sendable () -> Void
	) {
		self.onEvent = onEvent
		self.onDisabled = onDisabled
		self.onCreationFailed = onCreationFailed
	}

	var isRunning: Bool {
		lock.lock()
		defer { lock.unlock() }
		return session != nil
	}

	func startIfAllowed(isPaused: Bool, isScreenLocked: Bool) {
		let granted = CGPreflightListenEventAccess()
		lock.lock()
		let allowed = PulsePolicies.shouldCreateTap(
			preflightGranted: granted,
			isPaused: isPaused,
			isScreenLocked: isScreenLocked,
			hasExistingTap: session != nil
		)
		guard granted && allowed else {
			lock.unlock()
			return
		}
		generation &+= 1
		let currentGeneration = generation
		let newSession = TapSession(
			generation: currentGeneration,
			onEvent: { [weak self] kind, at in
				guard let self, self.isCurrent(generation: currentGeneration) else {
					return
				}
				self.onEvent(kind, at)
			},
			onDisabled: { [weak self] event in
				guard let self, self.isCurrent(generation: currentGeneration) else {
					return
				}
				self.onDisabled(event)
			}
		)
		session = newSession
		lock.unlock()

		let thread = Thread { [weak self] in
			guard let monitor = self else {
				return
			}
			Self.runTapThread(
				session: newSession,
				onCreateFailure: {
					if monitor.clearSessionIfCurrent(generation: currentGeneration) {
						monitor.onCreationFailed()
					}
				},
				onExit: {
					_ = monitor.clearSessionIfCurrent(generation: currentGeneration)
				}
			)
		}
		thread.name = "me.sin6626.yozora-pulse.input-tap"
		thread.qualityOfService = .userInteractive
		thread.start()
	}

	func tryEnableIfRunning() -> Bool {
		lock.lock()
		let current = session
		lock.unlock()
		guard let current else {
			return false
		}
		return current.tryEnableExistingTap()
	}

	func stop() {
		lock.lock()
		generation &+= 1
		let current = session
		session = nil
		lock.unlock()
		current?.stop()
	}

	private func isCurrent(generation target: UInt64) -> Bool {
		lock.lock()
		defer { lock.unlock() }
		return session?.generation == target
	}

	private func clearSessionIfCurrent(generation target: UInt64) -> Bool {
		lock.lock()
		defer { lock.unlock() }
		guard session?.generation == target else {
			return false
		}
		session = nil
		return true
	}

	private static func runTapThread(
		session: TapSession,
		onCreateFailure: @escaping @Sendable () -> Void,
		onExit: @escaping @Sendable () -> Void
	) {
		defer { onExit() }
		guard CGPreflightListenEventAccess() else {
			onCreateFailure()
			return
		}

		let mask: CGEventMask =
			(1 << CGEventType.keyDown.rawValue)
			| (1 << CGEventType.leftMouseDown.rawValue)
			| (1 << CGEventType.rightMouseDown.rawValue)
			| (1 << CGEventType.otherMouseDown.rawValue)
			| (1 << CGEventType.scrollWheel.rawValue)

		let retained = Unmanaged.passRetained(session)
		guard let tap = CGEvent.tapCreate(
			tap: .cgSessionEventTap,
			place: .headInsertEventTap,
			options: .listenOnly,
			eventsOfInterest: mask,
			callback: eventTapCallback,
			userInfo: retained.toOpaque()
		) else {
			retained.release()
			onCreateFailure()
			return
		}

		guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
			CFMachPortInvalidate(tap)
			retained.release()
			onCreateFailure()
			return
		}

		let runLoop = CFRunLoopGetCurrent()!
		if session.attach(runLoop: runLoop, tap: tap) {
			CFRunLoopAddSource(runLoop, source, .commonModes)
			CGEvent.tapEnable(tap: tap, enable: true)
			CFRunLoopRun()
			CFRunLoopRemoveSource(runLoop, source, .commonModes)
		}

		CGEvent.tapEnable(tap: tap, enable: false)
		CFMachPortInvalidate(tap)
		retained.release()
	}
}
