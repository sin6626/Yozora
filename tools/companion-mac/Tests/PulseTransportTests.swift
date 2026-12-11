import Foundation

private struct MockRecord: Decodable {
	let method: String
	let path: String
	let headers: [String: String]
	let rawBody: String
	let hasTypingKey: Bool
	let topLevelKeys: [String]
}

private let sentinelKey = "sentinel-pulse-secret-9f8e7d6c"

private func resetMock(baseURL: URL) async throws {
	var request = URLRequest(url: baseURL.appendingPathComponent("__reset"))
	request.httpMethod = "POST"
	_ = try await URLSession.shared.data(for: request)
}

private func fetchRecords(baseURL: URL) async throws -> [MockRecord] {
	let (data, _) = try await URLSession.shared.data(from: baseURL.appendingPathComponent("__records"))
	return try JSONDecoder().decode([MockRecord].self, from: data)
}

func registerTransportTests(_ suite: inout TestSuite) async {
	guard let rawBase = ProcessInfo.processInfo.environment["MOCK_SERVER_URL"],
	      let baseURL = URL(string: rawBase) else {
		suite.run("mock server env present") {
			throw TestFailure.failed("MOCK_SERVER_URL environment variable is required", #filePath, #line)
		}
		return
	}

	await suite.runAsync("transport sends strict POST {key, typing} payloads with no auth or cookie headers") {
		try await resetMock(baseURL: baseURL)
		let target = PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("ok"), key: sentinelKey)
		let transport = PulseTransport(target: target, timeoutSeconds: 2.0)

		try expectEqual(await transport.send(.active(cps: 4.5)), .ok(statusCode: 200))
		try expectEqual(await transport.send(.clear), .ok(statusCode: 200))

		let records = try await fetchRecords(baseURL: baseURL)
		try expectEqual(records.count, 2)
		for record in records {
			try expectEqual(record.method, "POST")
			try expectEqual(record.topLevelKeys, ["key", "typing"])
			try expectEqual(record.hasTypingKey, true)
			try expectEqual(record.headers["cookie"], nil)
			try expectEqual(record.headers["authorization"], nil)
			try expectEqual(record.headers["x-api-key"], nil)
			try expect(record.headers["content-type"]?.hasPrefix("application/json") == true)
			try expect(!record.rawBody.contains("\"process\""))
			try expect(!record.rawBody.contains("\"media\""))
		}
		try expect(records[1].rawBody.contains("\"typing\":null"), "raw clear body was \(records[1].rawBody)")
	}

	await suite.runAsync("transport rejects non-integer ok payloads and blocks HTTP redirects without resending key") {
		try await resetMock(baseURL: baseURL)
		let html = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("html-200"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await html.send(.clear), .invalidResponse(statusCode: 200))

		let boolOk = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("bool-ok"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await boolOk.send(.clear), .invalidResponse(statusCode: 200))

		let zeroOk = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("zero-ok"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await zeroOk.send(.clear), .invalidResponse(statusCode: 200))

		let redirect = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("redirect"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await redirect.send(.clear), .redirectBlocked(statusCode: 307))

		let records = try await fetchRecords(baseURL: baseURL)
		let redirectHits = records.filter { $0.path == "/redirect-target" }
		try expectEqual(redirectHits.count, 0, "redirect target must never receive key")
	}

	await suite.runAsync("transport classifies 401, 404, 429, 502, timeout, encoding failure and never echoes secret") {
		try await resetMock(baseURL: baseURL)

		let badKey = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("ok"), key: "wrong-\(sentinelKey)"), timeoutSeconds: 2.0)
		let unauth = await badKey.send(.clear)
		try expectEqual(unauth, .unauthorized)
		try expect(!unauth.summary.contains(sentinelKey))

		let notFound = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("status-404"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await notFound.send(.clear), .configHTTP(statusCode: 404))

		let rateLimited = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("status-429"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await rateLimited.send(.clear), .transientHTTP(statusCode: 429))

		let gateway = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("status-502"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await gateway.send(.clear), .transientHTTP(statusCode: 502))

		let slow = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("slow"), key: sentinelKey), timeoutSeconds: 0.25)
		let timedOut = await slow.send(.clear)
		if case .networkError(_, let summary) = timedOut {
			try expect(!summary.contains(sentinelKey))
			try expect(!summary.contains("127.0.0.1"))
		} else {
			throw TestFailure.failed("expected networkError on slow endpoint, got \(timedOut)", #filePath, #line)
		}

		let beforeInvalidCount = try await fetchRecords(baseURL: baseURL).count
		let invalidCps = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("ok"), key: sentinelKey), timeoutSeconds: 2.0)
		try expectEqual(await invalidCps.send(.active(cps: .nan)), .encodingFailed)
		let emptyKey = PulseTransport(target: PulseEndpointTarget(endpoint: baseURL.appendingPathComponent("ok"), key: ""), timeoutSeconds: 2.0)
		try expectEqual(await emptyKey.send(.clear), .encodingFailed)
		let afterRecords = try await fetchRecords(baseURL: baseURL)
		try expectEqual(afterRecords.count, beforeInvalidCount, "encoding failure must never send a request")
		try expectEqual(afterRecords.filter { $0.method == "DELETE" }.count, 0)
	}

	await suite.runAsync("engine integrates with live mock server for 401 circuit breaker and 502 backoff") {
		let day = LocalDayKey(year: 2026, month: 12, day: 11)
		let unauthURL = baseURL.appendingPathComponent("ok")
		var authEngine = PulseEngine(
			configState: .loaded(PulseConfig(endpoint: unauthURL, key: "invalid-key")),
			hasPermission: true,
			initialNowMs: 0,
			initialDay: day
		)
		_ = authEngine.recordInput(.keyDown, nowMs: 0, day: day)
		_ = authEngine.recordInput(.keyDown, nowMs: 50, day: day)
		let authActions = authEngine.tick(nowMs: 300, day: day)
		guard case .send(let id, let target, let payload, let timeout) = authActions.first else {
			throw TestFailure.failed("expected send action", #filePath, #line)
		}
		let authResult = await PulseTransport(target: target, timeoutSeconds: timeout).send(payload)
		_ = authEngine.handleResponse(requestId: id, result: authResult, nowMs: 320)
		try expectEqual(authEngine.snapshot.health.isAuthBlocked, true)

		let failURL = baseURL.appendingPathComponent("status-502")
		var retryEngine = PulseEngine(
			configState: .loaded(PulseConfig(endpoint: failURL, key: sentinelKey)),
			hasPermission: true,
			initialNowMs: 0,
			initialDay: day
		)
		_ = retryEngine.recordInput(.keyDown, nowMs: 0, day: day)
		_ = retryEngine.recordInput(.keyDown, nowMs: 50, day: day)
		let retryActions = retryEngine.tick(nowMs: 300, day: day)
		guard case .send(let rId, let rTarget, let rPayload, let rTimeout) = retryActions.first else {
			throw TestFailure.failed("expected retry send action", #filePath, #line)
		}
		let retryResult = await PulseTransport(target: rTarget, timeoutSeconds: rTimeout).send(rPayload)
		_ = retryEngine.handleResponse(requestId: rId, result: retryResult, nowMs: 600)
		try expectEqual(retryEngine.tick(nowMs: 2_599, day: day), [])
		try expectEqual(retryEngine.tick(nowMs: 2_600, day: day).count, 1)
	}
}
