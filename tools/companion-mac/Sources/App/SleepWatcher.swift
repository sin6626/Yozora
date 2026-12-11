import AppKit
import Foundation

@MainActor
final class SleepWatcher {
	private var workspaceObservers: [NSObjectProtocol] = []
	private var distributedObservers: [NSObjectProtocol] = []
	private let onEvent: @MainActor (SystemLifecycleEvent) -> Void

	init(onEvent: @escaping @MainActor (SystemLifecycleEvent) -> Void) {
		self.onEvent = onEvent
		let workspaceCenter = NSWorkspace.shared.notificationCenter
		let workspacePairs: [(NSNotification.Name, SystemLifecycleEvent)] = [
			(NSWorkspace.willSleepNotification, .willSleep),
			(NSWorkspace.didWakeNotification, .didWake),
			(NSWorkspace.willPowerOffNotification, .willPowerOff),
			(NSWorkspace.sessionDidResignActiveNotification, .sessionDidResignActive),
			(NSWorkspace.sessionDidBecomeActiveNotification, .sessionDidBecomeActive),
		]
		for (name, event) in workspacePairs {
			let token = workspaceCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
				MainActor.assumeIsolated {
					self?.onEvent(event)
				}
			}
			workspaceObservers.append(token)
		}

		let distributedCenter = DistributedNotificationCenter.default()
		let distributedPairs: [(NSNotification.Name, SystemLifecycleEvent)] = [
			(NSNotification.Name("com.apple.screenIsLocked"), .screenIsLocked),
			(NSNotification.Name("com.apple.screenIsUnlocked"), .screenIsUnlocked),
		]
		for (name, event) in distributedPairs {
			let token = distributedCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
				MainActor.assumeIsolated {
					self?.onEvent(event)
				}
			}
			distributedObservers.append(token)
		}
	}

	func stop() {
		let workspaceCenter = NSWorkspace.shared.notificationCenter
		for token in workspaceObservers {
			workspaceCenter.removeObserver(token)
		}
		workspaceObservers.removeAll()

		let distributedCenter = DistributedNotificationCenter.default()
		for token in distributedObservers {
			distributedCenter.removeObserver(token)
		}
		distributedObservers.removeAll()
	}
}
