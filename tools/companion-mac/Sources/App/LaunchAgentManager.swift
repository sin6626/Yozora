import Foundation

enum LaunchAgentError: Error {
	case appNotInstalled
	case ioFailed
}

struct LaunchAgentManager: Sendable {
	let plistURL: URL
	let spec: LaunchAgentSpec

	init(plistURL: URL, spec: LaunchAgentSpec = LaunchAgentSpec()) {
		self.plistURL = plistURL
		self.spec = spec
	}

	func isEnabled() -> Bool {
		let executableExists = FileManager.default.isExecutableFile(atPath: spec.installedExecutablePath)
		let data = try? Data(contentsOf: plistURL)
		return PulsePolicies.isLaunchAgentEnabled(plistData: data, executableExists: executableExists, spec: spec)
	}

	func setEnabled(_ enabled: Bool) throws {
		if !enabled {
			if unlink(plistURL.path) != 0 && errno != ENOENT {
				throw LaunchAgentError.ioFailed
			}
			return
		}

		guard FileManager.default.isExecutableFile(atPath: spec.installedExecutablePath) else {
			throw LaunchAgentError.appNotInstalled
		}
		let data: Data
		do {
			data = try PulsePolicies.renderLaunchAgentPlist(spec: spec)
		} catch {
			throw LaunchAgentError.ioFailed
		}
		try writePlistAtomically(data)
	}

	private func writePlistAtomically(_ data: Data) throws {
		let directory = plistURL.deletingLastPathComponent()
		do {
			try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
		} catch {
			throw LaunchAgentError.ioFailed
		}

		let tempURL = directory.appendingPathComponent(".\(spec.label).\(UUID().uuidString).tmp")
		let fd = open(tempURL.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o644))
		guard fd >= 0 else {
			throw LaunchAgentError.ioFailed
		}

		var succeeded = false
		defer {
			close(fd)
			if !succeeded {
				_ = unlink(tempURL.path)
			}
		}

		let wroteAll = data.withUnsafeBytes { rawBuffer -> Bool in
			guard let base = rawBuffer.baseAddress else {
				return true
			}
			var offset = 0
			while offset < rawBuffer.count {
				let written = write(fd, base.advanced(by: offset), rawBuffer.count - offset)
				if written < 0 {
					if errno == EINTR {
						continue
					}
					return false
				}
				offset += written
			}
			return true
		}

		guard wroteAll, fchmod(fd, mode_t(0o644)) == 0, fsync(fd) == 0 else {
			throw LaunchAgentError.ioFailed
		}
		guard rename(tempURL.path, plistURL.path) == 0 else {
			throw LaunchAgentError.ioFailed
		}
		succeeded = true
	}
}
