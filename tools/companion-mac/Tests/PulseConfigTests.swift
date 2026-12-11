import Foundation

private func withTempDir(_ body: (URL) throws -> Void) throws {
	let dir = FileManager.default.temporaryDirectory
		.appendingPathComponent("yozora-pulse-config-test-\(UUID().uuidString)", isDirectory: true)
	try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
	defer {
		try? FileManager.default.removeItem(at: dir)
	}
	try body(dir)
}

private func posixMode(of url: URL) throws -> mode_t {
	var info = stat()
	guard stat(url.path, &info) == 0 else {
		throw TestFailure.failed("stat failed for \(url.path): errno \(errno)", #filePath, #line)
	}
	return info.st_mode & 0o777
}

func registerConfigTests(_ suite: inout TestSuite) {
	suite.run("endpoint validator accepts https and loopback http only") {
		try expect(PulseConfigStore.validateEndpoint("https://api.sin6626.me/api/v2/fn/ps/update") != nil)
		try expect(PulseConfigStore.validateEndpoint("http://127.0.0.1:2333/fn/ps/update") != nil)
		try expect(PulseConfigStore.validateEndpoint("http://localhost:2333/fn/ps/update") != nil)
		try expect(PulseConfigStore.validateEndpoint("http://[::1]:2333/fn/ps/update") != nil)

		try expectEqual(PulseConfigStore.validateEndpoint("http://api.sin6626.me/api/v2/fn/ps/update"), nil)
		try expectEqual(PulseConfigStore.validateEndpoint("http://192.168.1.2:2333/fn/ps/update"), nil)
		try expectEqual(PulseConfigStore.validateEndpoint("https://user:pass@api.sin6626.me/fn/ps/update"), nil)
		try expectEqual(PulseConfigStore.validateEndpoint("file:///tmp/config.json"), nil)
		try expectEqual(PulseConfigStore.validateEndpoint("ftp://example.com/ps"), nil)
		try expectEqual(PulseConfigStore.validateEndpoint("   "), nil)
	}

	suite.run("config load tightens loose permissions and save writes 0600 atomically") {
		try withTempDir { dir in
			let nestedDir = dir.appendingPathComponent("nested", isDirectory: true)
			let fileURL = nestedDir.appendingPathComponent("config.json")
			try expectEqual(PulseConfigStore.load(from: fileURL), .missing)

			try FileManager.default.createDirectory(at: nestedDir, withIntermediateDirectories: true)
			try Data(#"{"endpoint":"https://api.example.com/fn/ps/update","key":"abc123"}"#.utf8).write(to: fileURL)
			_ = chmod(fileURL.path, 0o644)

			let loaded = PulseConfigStore.load(from: fileURL)
			try expectEqual(loaded, .loaded(PulseConfig(endpoint: URL(string: "https://api.example.com/fn/ps/update")!, key: "abc123", paused: false)))
			try expectEqual(try posixMode(of: fileURL), 0o600, "load must tighten permissions to 0600")

			let updated = PulseConfig(endpoint: URL(string: "https://api.example.com/fn/ps/update")!, key: "abc123", paused: true)
			try PulseConfigStore.save(updated, to: fileURL)
			try expectEqual(try posixMode(of: nestedDir), 0o700)
			try expectEqual(try posixMode(of: fileURL), 0o600)
			try expectEqual(PulseConfigStore.load(from: fileURL), .loaded(updated))

			let items = try FileManager.default.contentsOfDirectory(atPath: nestedDir.path)
			try expectEqual(items, ["config.json"], "no leftover temporary files")
		}
	}

	suite.run("A8 symlinked config loads cleanly and save preserves the symlink") {
		try withTempDir { dir in
			let realFile = dir.appendingPathComponent("dotfiles-config.json")
			let linkFile = dir.appendingPathComponent("config.json")
			try Data(#"{"endpoint":"http://127.0.0.1:2333/fn/ps/update","key":"dotkey"}"#.utf8).write(to: realFile)
			_ = chmod(realFile.path, 0o644)
			try FileManager.default.createSymbolicLink(at: linkFile, withDestinationURL: realFile)

			let updated = PulseConfig(endpoint: URL(string: "http://127.0.0.1:2333/fn/ps/update")!, key: "dotkey", paused: true)
			try PulseConfigStore.save(updated, to: linkFile)

			var linkInfo = stat()
			try expectEqual(lstat(linkFile.path, &linkInfo), 0)
			try expectEqual(linkInfo.st_mode & S_IFMT, S_IFLNK, "symlink must remain intact")
			try expectEqual(PulseConfigStore.load(from: linkFile), .loaded(updated))
			try expectEqual(try posixMode(of: realFile), 0o600)
		}
	}

	suite.run("invalid json, empty key, and non-overwriting placeholder handling") {
		try withTempDir { dir in
			let fileURL = dir.appendingPathComponent("config.json")
			try expectEqual(try PulseConfigStore.writePlaceholderIfMissing(at: fileURL), true)
			try expectEqual(try posixMode(of: fileURL), 0o600)
			try expectEqual(PulseConfigStore.load(from: fileURL), .invalid(.emptyKey))

			let valid = PulseConfig(endpoint: URL(string: "https://api.example.com/fn/ps/update")!, key: "keep-me", paused: false)
			try PulseConfigStore.save(valid, to: fileURL)
			try expectEqual(try PulseConfigStore.writePlaceholderIfMissing(at: fileURL), false)
			try expectEqual(PulseConfigStore.load(from: fileURL), .loaded(valid))

			try Data("{broken".utf8).write(to: fileURL)
			try expectEqual(PulseConfigStore.load(from: fileURL), .invalid(.invalidJSON))

			try Data(#"{"endpoint":"http://remote.invalid/ps","key":"k"}"#.utf8).write(to: fileURL)
			try expectEqual(PulseConfigStore.load(from: fileURL), .invalid(.missingOrInvalidEndpoint))
		}
	}
}
