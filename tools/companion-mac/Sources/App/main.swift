import AppKit
import Foundation

private final class SingleInstanceLock {
	enum AcquireResult {
		case acquired(SingleInstanceLock)
		case alreadyRunning
		case failed(Int32)
	}

	private let fd: Int32

	private init(fd: Int32) {
		self.fd = fd
	}

	deinit {
		_ = flock(fd, LOCK_UN)
		close(fd)
	}

	static func acquire(at lockURL: URL) -> AcquireResult {
		let fd = open(lockURL.path, O_CREAT | O_RDWR | O_NOFOLLOW, mode_t(0o600))
		guard fd >= 0 else {
			return .failed(errno)
		}
		if flock(fd, LOCK_EX | LOCK_NB) != 0 {
			let code = errno
			close(fd)
			return code == EWOULDBLOCK ? .alreadyRunning : .failed(code)
		}
		_ = fchmod(fd, mode_t(0o600))
		return .acquired(SingleInstanceLock(fd: fd))
	}
}

let homeDirectory = FileManager.default.homeDirectoryForCurrentUser
let configDirectory = homeDirectory.appendingPathComponent(".config/yozora-companion", isDirectory: true)
let configURL = configDirectory.appendingPathComponent("config.json")
let lockURL = configDirectory.appendingPathComponent("yozora-pulse.lock")
let launchAgentSpec = LaunchAgentSpec()
let launchAgentURL = homeDirectory
	.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
	.appendingPathComponent("\(launchAgentSpec.label).plist")

do {
	try PulseConfigStore.ensureDirectory(at: configDirectory)
} catch {
	fputs("Yozora Pulse: failed to prepare config directory.\n", stderr)
	exit(1)
}

private let instanceLock: SingleInstanceLock
switch SingleInstanceLock.acquire(at: lockURL) {
case .acquired(let lock):
	instanceLock = lock
case .alreadyRunning:
	exit(0)
case .failed(let code):
	fputs("Yozora Pulse: failed to acquire instance lock (errno \(code)).\n", stderr)
	exit(1)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT] {
	signal(sig, SIG_IGN)
	let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
	source.setEventHandler {
		app.terminate(nil)
	}
	source.resume()
	signalSources.append(source)
}

let delegate = MainActor.assumeIsolated {
	AppDelegate(
		configDirectory: configDirectory,
		configURL: configURL,
		launchAgentManager: LaunchAgentManager(plistURL: launchAgentURL, spec: launchAgentSpec)
	)
}
app.delegate = delegate

withExtendedLifetime((instanceLock, signalSources, delegate)) {
	app.run()
}
