import Foundation

public enum PulseConfigStore {
	private struct RawConfig: Decodable {
		let endpoint: String?
		let key: String?
		let paused: Bool?
	}

	private struct StoredConfig: Encodable {
		let endpoint: String
		let key: String
		let paused: Bool
	}

	private static let loopbackHosts: Set<String> = ["127.0.0.1", "localhost", "::1"]

	public static func validateEndpoint(_ raw: String) -> URL? {
		let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !trimmed.isEmpty, let components = URLComponents(string: trimmed) else {
			return nil
		}
		guard components.user == nil, components.password == nil else {
			return nil
		}
		guard let scheme = components.scheme?.lowercased() else {
			return nil
		}
		guard let rawHost = components.host?.lowercased(), !rawHost.isEmpty else {
			return nil
		}
		let normalizedHost = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
		guard !normalizedHost.isEmpty else {
			return nil
		}
		switch scheme {
		case "https":
			break
		case "http":
			guard loopbackHosts.contains(normalizedHost) else {
				return nil
			}
		default:
			return nil
		}
		return components.url
	}

	public static func ensureDirectory(at directoryURL: URL) throws {
		do {
			try FileManager.default.createDirectory(
				at: directoryURL,
				withIntermediateDirectories: true,
				attributes: [.posixPermissions: 0o700]
			)
		} catch {
			throw PulseConfigError.ioFailed
		}
		var info = stat()
		if stat(directoryURL.path, &info) == 0 && (info.st_mode & S_IFMT) == S_IFDIR && (info.st_mode & 0o077) != 0 {
			_ = chmod(directoryURL.path, 0o700)
		}
	}

	public static func load(from configURL: URL) -> PulseConfigState {
		var info = stat()
		guard stat(configURL.path, &info) == 0 else {
			return errno == ENOENT ? .missing : .invalid(.ioFailed)
		}
		if (info.st_mode & S_IFMT) == S_IFREG && (info.st_mode & 0o077) != 0 {
			_ = chmod(configURL.path, 0o600)
		}

		let data: Data
		do {
			data = try Data(contentsOf: configURL)
		} catch {
			return .invalid(.ioFailed)
		}

		let raw: RawConfig
		do {
			raw = try JSONDecoder().decode(RawConfig.self, from: data)
		} catch {
			return .invalid(.invalidJSON)
		}

		guard let endpointString = raw.endpoint, let endpoint = validateEndpoint(endpointString) else {
			return .invalid(.missingOrInvalidEndpoint)
		}
		guard let key = raw.key, !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
			return .invalid(.emptyKey)
		}
		return .loaded(PulseConfig(endpoint: endpoint, key: key, paused: raw.paused ?? false))
	}

	public static func save(_ config: PulseConfig, to configURL: URL) throws {
		let stored = StoredConfig(endpoint: config.endpoint.absoluteString, key: config.key, paused: config.paused)
		let data = try encodeFormatted(stored)
		try writeAtomically(data, to: resolveWritableURL(configURL))
	}

	@discardableResult
	public static func writePlaceholderIfMissing(at configURL: URL) throws -> Bool {
		var info = stat()
		if stat(configURL.path, &info) == 0 {
			return false
		}
		guard errno == ENOENT else {
			throw PulseConfigError.ioFailed
		}
		let placeholder = StoredConfig(endpoint: "https://example.com/api/v2/fn/ps/update", key: "", paused: false)
		let data = try encodeFormatted(placeholder)
		try writeAtomically(data, to: resolveWritableURL(configURL))
		return true
	}

	private static func resolveWritableURL(_ configURL: URL) -> URL {
		var linkInfo = stat()
		if lstat(configURL.path, &linkInfo) == 0 && (linkInfo.st_mode & S_IFMT) == S_IFLNK {
			return configURL.resolvingSymlinksInPath()
		}
		return configURL
	}

	private static func encodeFormatted(_ value: StoredConfig) throws -> Data {
		let encoder = JSONEncoder()
		encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
		do {
			var data = try encoder.encode(value)
			data.append(0x0A)
			return data
		} catch {
			throw PulseConfigError.ioFailed
		}
	}

	private static func writeAtomically(_ data: Data, to targetURL: URL) throws {
		let directoryURL = targetURL.deletingLastPathComponent()
		try ensureDirectory(at: directoryURL)

		let tempURL = directoryURL.appendingPathComponent(".yozora-pulse.\(UUID().uuidString).tmp")
		let fd = open(tempURL.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o600))
		guard fd >= 0 else {
			throw PulseConfigError.ioFailed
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

		guard wroteAll, fchmod(fd, mode_t(0o600)) == 0, fsync(fd) == 0 else {
			throw PulseConfigError.ioFailed
		}
		guard rename(tempURL.path, targetURL.path) == 0 else {
			throw PulseConfigError.ioFailed
		}
		succeeded = true
	}
}
