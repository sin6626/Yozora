import Foundation

private let testDay = LocalDayKey(year: 2026, month: 12, day: 11)
private let nextDay = LocalDayKey(year: 2026, month: 12, day: 12)
private let primaryURL = URL(string: "https://api.example.com/api/v2/fn/ps/update")!
private let secondaryURL = URL(string: "https://backup.example.com/api/v2/fn/ps/update")!

private func makeReadyEngine(
	endpoint: URL = primaryURL,
	key: String = "secret-a",
	paused: Bool = false,
	hasPermission: Bool = true,
	initialNowMs: Int64 = 0
) -> PulseEngine {
	PulseEngine(
		configState: .loaded(PulseConfig(endpoint: endpoint, key: key, paused: paused)),
		hasPermission: hasPermission,
		initialNowMs: initialNowMs,
		initialDay: testDay
	)
}

private func extractSend(_ actions: [PulseAction]) throws -> (id: UInt64, target: PulseEndpointTarget, payload: TypingWirePayload, timeout: TimeInterval) {
	try expectEqual(actions.count, 1, "expected single send action")
	guard case .send(let id, let target, let payload, let timeout) = actions[0] else {
		throw TestFailure.failed("expected .send, got \(actions[0])", #filePath, #line)
	}
	return (id, target, payload, timeout)
}

func registerEngineTests(_ suite: inout TestSuite) {
	suite.run("wire codec writes explicit null typing key and rejects invalid cps") {
		let clearData = try PulseWireCodec.encode(key: "k1", payload: .clear)
		let clearText = String(decoding: clearData, as: UTF8.self)
		try expectEqual(clearText, #"{"key":"k1","typing":null}"#, "clear JSON bytes must keep explicit null")

		let activeData = try PulseWireCodec.encode(key: "k1", payload: .active(cps: 4.5))
		let activeObj = try JSONSerialization.jsonObject(with: activeData) as? [String: Any]
		try expectEqual(activeObj?.keys.sorted(), ["key", "typing"], "top-level keys")
		let typingObj = activeObj?["typing"] as? [String: Any]
		try expectEqual(typingObj?["active"] as? Bool, true)
		try expectApprox(typingObj?["cps"] as? Double ?? -1, 4.5)

		for bad in [Double.nan, Double.infinity, -Double.infinity, 0.0, -1.5] {
			var threw = false
			do {
				_ = try PulseWireCodec.encode(key: "k1", payload: .active(cps: bad))
			} catch let error as PulseWireCodec.WireError {
				threw = (error == .invalidCps)
			}
			try expect(threw, "expected invalidCps for \(bad)")
		}

		var emptyKeyThrew = false
		do {
			_ = try PulseWireCodec.encode(key: "   ", payload: .clear)
		} catch let error as PulseWireCodec.WireError {
			emptyKeyThrew = (error == .emptyKey)
		}
		try expect(emptyKeyThrew, "expected emptyKey rejection")
	}

	suite.run("quantization matches server 0.5 step rounding and [0.5, 20] clamping") {
		try expectEqual(PulseEngine.quantizeCps(4.5, isActive: false), 0)
		try expectEqual(PulseEngine.quantizeCps(0, isActive: true), 0)
		try expectEqual(PulseEngine.quantizeCps(.nan, isActive: true), 0)
		try expectEqual(PulseEngine.quantizeCps(0.1, isActive: true), 0.5)
		try expectEqual(PulseEngine.quantizeCps(0.25, isActive: true), 0.5)
		try expectEqual(PulseEngine.quantizeCps(0.75, isActive: true), 1.0)
		try expectEqual(PulseEngine.quantizeCps(1.24, isActive: true), 1.0)
		try expectEqual(PulseEngine.quantizeCps(1.25, isActive: true), 1.5)
		try expectEqual(PulseEngine.quantizeCps(25.0, isActive: true), 20.0)
	}

	suite.run("R6 start weight threshold >= 2.0 gates activation without waking idle timer") {
		var engine = makeReadyEngine()
		try expectEqual(engine.nextWakeDeadline(nowMs: 0), nil, "idle ready engine sleeps with nil deadline")

		try expectEqual(engine.recordInput(.keyDown, nowMs: 100, day: testDay), [])
		try expectEqual(engine.snapshot.isActive, false, "single keypress weight 1.0 stays idle")
		try expectEqual(engine.snapshot.sessionCounts, InputCounts(keys: 1))
		try expectEqual(engine.nextWakeDeadline(nowMs: 100), nil, "below threshold must not schedule timer")

		// Expire first key at 100 + 4_000 = 4_100; a single click still sits at 1.0.
		try expectEqual(engine.recordInput(.mouseClick, nowMs: 4_100, day: testDay), [])
		try expectEqual(engine.snapshot.isActive, false, "expired prior sample does not contribute")
		try expectEqual(engine.nextWakeDeadline(nowMs: 4_100), nil)

		// Second click brings combined weight to 2.0 and activates with 250ms start debounce.
		try expectEqual(engine.recordInput(.mouseClick, nowMs: 4_200, day: testDay), [])
		try expectEqual(engine.snapshot.isActive, true)
		try expectEqual(engine.snapshot.quantizedCps, 0.5, "fixed 4s window yields 2.0 / 4.0 = 0.5")
		try expectEqual(engine.nextWakeDeadline(nowMs: 4_200), 4_450)
	}

	suite.run("S1 scroll throttling counts 0.5 every 250ms and combines with keys and clicks") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.scroll, nowMs: 0, day: testDay)     // +0.5 -> 0.5
		_ = engine.recordInput(.scroll, nowMs: 100, day: testDay)   // throttled
		_ = engine.recordInput(.scroll, nowMs: 249, day: testDay)   // throttled
		_ = engine.recordInput(.scroll, nowMs: 250, day: testDay)   // +0.5 -> 1.0
		try expectEqual(engine.snapshot.sessionCounts.scrolls, 2)
		try expectEqual(engine.snapshot.isActive, false)

		_ = engine.recordInput(.mouseClick, nowMs: 300, day: testDay) // +1.0 -> 2.0
		try expectEqual(engine.snapshot.isActive, true)
		try expectEqual(engine.snapshot.sessionCounts, InputCounts(keys: 0, clicks: 1, scrolls: 2))
	}

	suite.run("active state exits only on 3.5s idle timeout even if window drops below 2.0") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 200, day: testDay)
		let first = try extractSend(engine.tick(nowMs: 450, day: testDay))
		try expectEqual(first.payload, .active(cps: 0.5))
		_ = engine.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 500)

		// Tap once at 3_000 (also triggers the 2_200ms heartbeat since 450); by 4_300 only 1.0 weight remains.
		let midHeartbeat = try extractSend(engine.recordInput(.keyDown, nowMs: 3_000, day: testDay))
		try expectEqual(midHeartbeat.payload, .active(cps: 0.5))
		_ = engine.handleResponse(requestId: midHeartbeat.id, result: .ok(statusCode: 200), nowMs: 3_050)
		let lateHeartbeat = try extractSend(engine.tick(nowMs: 5_200, day: testDay))
		_ = engine.handleResponse(requestId: lateHeartbeat.id, result: .ok(statusCode: 200), nowMs: 5_250)
		try expectEqual(engine.snapshot.isActive, true)

		// At 6_499 still active; at 6_500 (3_000 + 3_500) becomes idle and sends explicit clear.
		_ = engine.tick(nowMs: 6_499, day: testDay)
		try expectEqual(engine.snapshot.isActive, true)
		let clearSend = try extractSend(engine.tick(nowMs: 6_500, day: testDay))
		try expectEqual(clearSend.payload, .clear)
		try expectEqual(engine.snapshot.isActive, false)
		try expectEqual(engine.snapshot.quantizedCps, 0)
		_ = engine.handleResponse(requestId: clearSend.id, result: .ok(statusCode: 200), nowMs: 6_550)
		try expectEqual(engine.snapshot.remoteMayBeActive, false)
		try expectEqual(engine.nextWakeDeadline(nowMs: 6_550), nil)
	}

	suite.run("R7 heartbeat runs every 2200ms and fast rate delta >= 1.0 sends at 1000ms") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 100, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 200, day: testDay)
		// At 100 + 250 = 350, rawCps = 3 / 4 = 0.75 -> quantized 1.0.
		let first = try extractSend(engine.tick(nowMs: 350, day: testDay))
		try expectEqual(first.payload, .active(cps: 1.0))
		_ = engine.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 400)

		// Keep steady rate around 1.0/s before 350 + 2_200 = 2_550.
		_ = engine.recordInput(.keyDown, nowMs: 1_500, day: testDay)
		try expectEqual(engine.tick(nowMs: 2_549, day: testDay), [])
		let second = try extractSend(engine.tick(nowMs: 2_550, day: testDay))
		try expectEqual(second.payload, .active(cps: 1.0))
		_ = engine.handleResponse(requestId: second.id, result: .ok(statusCode: 200), nowMs: 2_600)

		// Burst 20 keys right after 3_100; EMA sampled at 3_100 updates on the next 500ms tick at 3_600.
		for i in 0..<20 {
			_ = engine.recordInput(.keyDown, nowMs: 3_100 + Int64(i * 10), day: testDay)
		}
		try expectEqual(engine.tick(nowMs: 3_549, day: testDay), [], "minChangeIntervalMs 1000ms caps rate")
		let burst = try extractSend(engine.tick(nowMs: 3_600, day: testDay))
		if case .active(let cps) = burst.payload {
			try expect(cps >= 2.0, "expected accelerated cps >= 2.0, got \(cps)")
		} else {
			throw TestFailure.failed("expected .active burst send", #filePath, #line)
		}
	}

	suite.run("A2 EMA resets directly to rawCps when tick gap exceeds two intervals") {
		var engine = makeReadyEngine()
		for i in 0..<16 {
			_ = engine.recordInput(.keyDown, nowMs: Int64(i * 10), day: testDay)
		}
		// Activated at 10ms, debounce completes at 260ms -> 16 / 4.0 = 4.0 cps.
		let first = try extractSend(engine.tick(nowMs: 260, day: testDay))
		try expectEqual(first.payload, .active(cps: 4.0))
		_ = engine.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 280)

		// Single tick jump of 500ms at 760ms applies EMA alpha=0.45 against still-full 4.0 window.
		_ = engine.tick(nowMs: 760, day: testDay)
		try expectEqual(engine.snapshot.quantizedCps, 4.0)

		// Keep active at 3_000 and jump to 4_150 (> 150 + 4_000) so only the 3_000 key remains in the window.
		let heartbeat = try extractSend(engine.recordInput(.keyDown, nowMs: 3_000, day: testDay))
		_ = engine.handleResponse(requestId: heartbeat.id, result: .ok(statusCode: 200), nowMs: 3_020)
		_ = engine.tick(nowMs: 4_150, day: testDay)
		try expectEqual(engine.snapshot.quantizedCps, 0.5, "gap > 2 ticks resets directly to rawCps 0.25 -> 0.5")
	}

	suite.run("single-flight coalesces stop while active request is in flight") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		let first = try extractSend(engine.tick(nowMs: 300, day: testDay))
		try expectEqual(first.payload, .active(cps: 0.5))

		// Stop happens while first active request is still in flight; no concurrent request fires.
		try expectEqual(engine.tick(nowMs: 3_550, day: testDay), [])
		let followUp = try extractSend(engine.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 3_600))
		try expectEqual(followUp.payload, .clear)
	}

	suite.run("pausing within 250ms start debounce discards pending activation without sending active") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		try expectEqual(engine.setPaused(true, nowMs: 150), [])
		try expectEqual(engine.tick(nowMs: 500, day: testDay), [])
		try expectEqual(engine.snapshot.remoteMayBeActive, false)
	}

	suite.run("R11 test connection result survives active overwrite in pending slot") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		let inflightActive = try extractSend(engine.tick(nowMs: 300, day: testDay))

		// User triggers test connection while an older active request is in flight.
		try expectEqual(engine.requestTestConnection(nowMs: 400), [])
		try expectEqual(engine.snapshot.testReport, .testing)

		// User immediately resumes typing so pendingIntent (.clear) gets overwritten with .active.
		_ = engine.recordInput(.keyDown, nowMs: 420, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 450, day: testDay)
		try expectEqual(engine.tick(nowMs: 700, day: testDay), [])

		// Finishing the pre-test active request dispatches the queued .active carrying reportsTest = true.
		let queued = try extractSend(engine.handleResponse(requestId: inflightActive.id, result: .ok(statusCode: 200), nowMs: 750))
		try expectEqual(queued.payload, .active(cps: 0.5))
		try expectEqual(engine.snapshot.testReport, .testing, "pre-test completion must not resolve new test")

		_ = engine.handleResponse(requestId: queued.id, result: .ok(statusCode: 200), nowMs: 800)
		try expectEqual(engine.snapshot.testReport, .completed(result: .ok(statusCode: 200), atMs: 800))

		// Idle test connection sends explicit clear even when paused.
		let pauseClear = try extractSend(engine.setPaused(true, nowMs: 900))
		try expectEqual(pauseClear.payload, .clear)
		_ = engine.handleResponse(requestId: pauseClear.id, result: .ok(statusCode: 200), nowMs: 920)
		let pausedTest = try extractSend(engine.requestTestConnection(nowMs: 1_000))
		try expectEqual(pausedTest.payload, .clear)
		_ = engine.handleResponse(requestId: pausedTest.id, result: .ok(statusCode: 200), nowMs: 1_050)
		try expectEqual(engine.snapshot.testReport, .completed(result: .ok(statusCode: 200), atMs: 1_050))
	}

	suite.run("401 blocks automatic retries until key changes or user retries test") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		let first = try extractSend(engine.tick(nowMs: 300, day: testDay))
		try expectEqual(engine.handleResponse(requestId: first.id, result: .unauthorized, nowMs: 350), [])
		try expectEqual(engine.snapshot.health.isAuthBlocked, true)
		try expectEqual(engine.snapshot.remoteMayBeActive, false)
		try expectEqual(engine.nextWakeDeadline(nowMs: 350), nil)

		_ = engine.recordInput(.keyDown, nowMs: 1_000, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 1_050, day: testDay)
		try expectEqual(engine.tick(nowMs: 5_000, day: testDay), [])
		try expectEqual(engine.snapshot.sessionCounts.keys, 4, "local counts still record input")

		// A6 identical reload keeps authBlocked intact.
		let sameConfig = PulseConfig(endpoint: primaryURL, key: "secret-a", paused: false)
		try expectEqual(engine.applyConfig(.loaded(sameConfig), nowMs: 5_100), [])
		try expectEqual(engine.snapshot.health.isAuthBlocked, true)

		// Manual force reload or key change clears authBlocked.
		let rotatedConfig = PulseConfig(endpoint: primaryURL, key: "secret-b", paused: false)
		try expectEqual(engine.applyConfig(.loaded(rotatedConfig), nowMs: 5_200), [])
		try expectEqual(engine.snapshot.health.isAuthBlocked, false)
	}

	suite.run("transient errors follow 2/4/8/16/30s backoff and allow one idle clear bypass") {
		var engine = makeReadyEngine()
		let expectedDelays: [Int64] = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		var pendingActions = engine.tick(nowMs: 300, day: testDay)
		var sentAt: Int64 = 300

		for (idx, delay) in expectedDelays.enumerated() {
			let sent = try extractSend(pendingActions)
			try expectEqual(sent.payload, .active(cps: 0.5), "attempt \(idx)")
			// Fail 300ms after send so the initial 2_000ms backoff exceeds the 2_200ms heartbeat floor.
			let failAt = sentAt + 300
			_ = engine.handleResponse(requestId: sent.id, result: .transientHTTP(statusCode: 502), nowMs: failAt)
			let retryAt = failAt + delay
			var cursor = failAt + 2_000
			while cursor < retryAt {
				try expectEqual(engine.recordInput(.keyDown, nowMs: cursor, day: testDay), [])
				cursor += 2_000
			}
			try expectEqual(engine.tick(nowMs: retryAt - 1, day: testDay), [], "must wait full backoff \(delay)ms")
			pendingActions = engine.recordInput(.keyDown, nowMs: retryAt, day: testDay)
			sentAt = retryAt
		}

		// Stop during backoff: send exactly one clear bypassing the 30s backoff, then sleep if it fails.
		let sentBeforeStop = try extractSend(pendingActions)
		_ = engine.handleResponse(requestId: sentBeforeStop.id, result: .transientHTTP(statusCode: 502), nowMs: sentAt)
		let idleClear = try extractSend(engine.tick(nowMs: sentAt + 3_500, day: testDay))
		try expectEqual(idleClear.payload, .clear)
		try expectEqual(engine.handleResponse(requestId: idleClear.id, result: .transientHTTP(statusCode: 502), nowMs: sentAt + 3_600), [])
		try expectEqual(engine.snapshot.remoteMayBeActive, false)
		try expectEqual(engine.nextWakeDeadline(nowMs: sentAt + 3_600), nil)
	}

	suite.run("endpoint switch emits cleanup for old endpoint and key rotation ignores stale 401") {
		var engine = makeReadyEngine(endpoint: primaryURL, key: "old-key")
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		let inflight = try extractSend(engine.tick(nowMs: 300, day: testDay))

		// Key rotation invalidates in-flight request so a late 401 does not block the new key.
		_ = engine.applyConfig(.loaded(PulseConfig(endpoint: primaryURL, key: "new-key")), nowMs: 350)
		_ = engine.handleResponse(requestId: inflight.id, result: .unauthorized, nowMs: 400)
		try expectEqual(engine.snapshot.health.isAuthBlocked, false)

		// Switching endpoint while remoteMayBeActive emits a 1.5s cleanup against the old target.
		let actions = engine.applyConfig(.loaded(PulseConfig(endpoint: secondaryURL, key: "sec-key")), nowMs: 450)
		try expectEqual(actions.first, .sendCleanup(target: PulseEndpointTarget(endpoint: primaryURL, key: "new-key"), timeoutSeconds: 1.5))
	}

	suite.run("remoteMayBeActive expires after 10s continuous clock TTL and day roll resets today counts") {
		var engine = makeReadyEngine()
		_ = engine.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 50, day: testDay)
		let first = try extractSend(engine.tick(nowMs: 300, day: testDay))
		// Stay responsive without sending a clear by going unauthorized-free across simulated sleep recovery.
		_ = engine.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 320)
		try expectEqual(engine.snapshot.remoteMayBeActive, true)

		// Jump past 300 + 10_000 = 10_300 into the next local calendar day; no stale clear is sent.
		let afterTtl = engine.tick(nowMs: 10_300, day: nextDay)
		try expectEqual(afterTtl, [], "expired remote TTL does not need trailing clear")
		try expectEqual(engine.snapshot.remoteMayBeActive, false)
		try expectEqual(engine.snapshot.sessionCounts.keys, 2)
		try expectEqual(engine.snapshot.todayCounts.keys, 0)
		try expectEqual(engine.nextWakeDeadline(nowMs: 10_300), nil)
	}

	suite.run("lifecycle clear, termination cleanup, permission polling, and monotonic deadline progress") {
		var engine = makeReadyEngine(hasPermission: false, initialNowMs: 1_000)
		try expectEqual(engine.nextWakeDeadline(nowMs: 1_000), 4_000)
		try expectEqual(engine.tick(nowMs: 4_000, day: testDay), [.pollPermission])
		try expectEqual(engine.nextWakeDeadline(nowMs: 4_000), 7_000)

		_ = engine.setPermissionGranted(true, nowMs: 4_500)
		try expectEqual(engine.nextWakeDeadline(nowMs: 4_500), nil)

		// Out-of-order lower timestamp is clamped safely.
		_ = engine.recordInput(.keyDown, nowMs: 2_000, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: 4_510, day: testDay)
		var now: Int64 = 4_510
		var steps = 0
		while let deadline = engine.nextWakeDeadline(nowMs: now), steps < 30 {
			now = deadline
			let actions = engine.tick(nowMs: now, day: testDay)
			for action in actions {
				if case .send(let id, _, _, _) = action {
					_ = engine.handleResponse(requestId: id, result: .ok(statusCode: 200), nowMs: now)
				}
			}
			if let next = engine.nextWakeDeadline(nowMs: now) {
				try expect(next > now, "nextWakeDeadline must advance strictly past \(now), got \(next)")
			}
			steps += 1
		}
		try expectEqual(engine.nextWakeDeadline(nowMs: now), nil, "engine settles cleanly back to idle")

		// Screen lock clears typing immediately and ignores events while locked.
		_ = engine.recordInput(.keyDown, nowMs: now + 10, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: now + 20, day: testDay)
		_ = engine.tick(nowMs: now + 270, day: testDay)
		let locked = engine.applyLifecycleEvent(.screenIsLocked, nowMs: now + 300)
		try expectEqual(locked.actions, [.sendCleanup(target: PulseEndpointTarget(endpoint: primaryURL, key: "secret-a"), timeoutSeconds: 1.5)])
		try expectEqual(locked.shouldEnsureTapEnabled, false)
		let beforeKeys = engine.snapshot.sessionCounts.keys
		_ = engine.recordInput(.keyDown, nowMs: now + 400, day: testDay)
		try expectEqual(engine.snapshot.sessionCounts.keys, beforeKeys)

		let unlocked = engine.applyLifecycleEvent(.screenIsUnlocked, nowMs: now + 500)
		try expectEqual(unlocked.shouldEnsureTapEnabled, true)

		// Termination emits single cleanup when remote may be active.
		_ = engine.recordInput(.keyDown, nowMs: now + 510, day: testDay)
		_ = engine.recordInput(.keyDown, nowMs: now + 520, day: testDay)
		_ = engine.tick(nowMs: now + 770, day: testDay)
		try expectEqual(
			engine.prepareForTermination(),
			.sendCleanup(target: PulseEndpointTarget(endpoint: primaryURL, key: "secret-a"), timeoutSeconds: 1.5)
		)
		try expectEqual(engine.prepareForTermination(), nil)
	}

	suite.run("R11 manual test clear dispatches immediately when prior in-flight request fails with 404 or 502") {
		// In-flight .active returns 404 while manual test .clear is queued with no further typing.
		var engine404 = makeReadyEngine()
		_ = engine404.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine404.recordInput(.keyDown, nowMs: 50, day: testDay)
		let active404 = try extractSend(engine404.tick(nowMs: 300, day: testDay))
		try expectEqual(engine404.requestTestConnection(nowMs: 400), [])
		try expectEqual(engine404.snapshot.testReport, .testing)

		let testAfter404 = try extractSend(engine404.handleResponse(requestId: active404.id, result: .configHTTP(statusCode: 404), nowMs: 450))
		try expectEqual(testAfter404.payload, .clear)
		_ = engine404.handleResponse(requestId: testAfter404.id, result: .ok(statusCode: 200), nowMs: 500)
		try expectEqual(engine404.snapshot.testReport, .completed(result: .ok(statusCode: 200), atMs: 500))

		// In-flight .clear returns 502 while manual test .clear is queued.
		var engine502 = makeReadyEngine()
		_ = engine502.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = engine502.recordInput(.keyDown, nowMs: 50, day: testDay)
		let first = try extractSend(engine502.tick(nowMs: 300, day: testDay))
		_ = engine502.handleResponse(requestId: first.id, result: .ok(statusCode: 200), nowMs: 350)
		let priorClear = try extractSend(engine502.tick(nowMs: 3_550, day: testDay))
		try expectEqual(priorClear.payload, .clear)
		try expectEqual(engine502.requestTestConnection(nowMs: 3_600), [])

		let testAfter502 = try extractSend(engine502.handleResponse(requestId: priorClear.id, result: .transientHTTP(statusCode: 502), nowMs: 3_650))
		try expectEqual(testAfter502.payload, .clear)
		_ = engine502.handleResponse(requestId: testAfter502.id, result: .ok(statusCode: 200), nowMs: 3_700)
		try expectEqual(engine502.snapshot.testReport, .completed(result: .ok(statusCode: 200), atMs: 3_700))

		// Slow non-test .active exceeding 3.5s queues idle clear, then fails with 404: clear is dropped with nil deadline.
		var idle404 = makeReadyEngine()
		_ = idle404.recordInput(.keyDown, nowMs: 0, day: testDay)
		_ = idle404.recordInput(.keyDown, nowMs: 50, day: testDay)
		let slowActive = try extractSend(idle404.tick(nowMs: 300, day: testDay))
		try expectEqual(idle404.tick(nowMs: 3_550, day: testDay), [])
		try expectEqual(idle404.handleResponse(requestId: slowActive.id, result: .configHTTP(statusCode: 404), nowMs: 3_600), [])
		try expectEqual(idle404.snapshot.remoteMayBeActive, false)
		try expectEqual(idle404.nextWakeDeadline(nowMs: 3_600), nil)

		// Queued test overwritten by typing and then paused falls back to .clear instead of hanging in .testing.
		var pauseTest = makeReadyEngine()
		let baseClear = try extractSend(pauseTest.requestTestConnection(nowMs: 0))
		try expectEqual(pauseTest.requestTestConnection(nowMs: 10), [])
		_ = pauseTest.recordInput(.keyDown, nowMs: 20, day: testDay)
		_ = pauseTest.recordInput(.keyDown, nowMs: 30, day: testDay)
		try expectEqual(pauseTest.tick(nowMs: 280, day: testDay), [])
		try expectEqual(pauseTest.setPaused(true, nowMs: 300), [])
		let fallbackClear = try extractSend(pauseTest.handleResponse(requestId: baseClear.id, result: .ok(statusCode: 200), nowMs: 350))
		try expectEqual(fallbackClear.payload, .clear)
		_ = pauseTest.handleResponse(requestId: fallbackClear.id, result: .ok(statusCode: 200), nowMs: 400)
		try expectEqual(pauseTest.snapshot.testReport, .completed(result: .ok(statusCode: 200), atMs: 400))
	}

	suite.run("testReport resets across lifecycle cancel, termination, config load, key rotation, and force reload") {
		// Path A: screen lock cancels in-flight test and clears .testing.
		var lockEngine = makeReadyEngine()
		_ = try extractSend(lockEngine.requestTestConnection(nowMs: 100))
		try expectEqual(lockEngine.snapshot.testReport, .testing)
		_ = lockEngine.applyLifecycleEvent(.screenIsLocked, nowMs: 150)
		try expectEqual(lockEngine.snapshot.testReport, nil)

		// Termination also clears .testing.
		var termEngine = makeReadyEngine()
		_ = try extractSend(termEngine.requestTestConnection(nowMs: 100))
		try expectEqual(termEngine.snapshot.testReport, .testing)
		_ = termEngine.prepareForTermination()
		try expectEqual(termEngine.snapshot.testReport, nil)

		// Path B: loading valid config after .unconfigured test clears testReport.
		var missingEngine = PulseEngine(configState: .missing, hasPermission: true, initialNowMs: 0, initialDay: testDay)
		try expectEqual(missingEngine.requestTestConnection(nowMs: 100), [])
		try expectEqual(missingEngine.snapshot.testReport, .unconfigured)
		let validCfg = PulseConfig(endpoint: primaryURL, key: "secret-a", paused: false)
		_ = missingEngine.applyConfig(.loaded(validCfg), nowMs: 200)
		try expectEqual(missingEngine.snapshot.testReport, nil)

		// Path C: key rotation and force reload (both same-config and pause-only change) clear stale 401 testReport.
		var reloadEngine = makeReadyEngine()
		let badTest = try extractSend(reloadEngine.requestTestConnection(nowMs: 100))
		_ = reloadEngine.handleResponse(requestId: badTest.id, result: .unauthorized, nowMs: 150)
		try expectEqual(reloadEngine.snapshot.testReport, .completed(result: .unauthorized, atMs: 150))

		_ = reloadEngine.applyConfig(.loaded(validCfg), forceResetErrors: true, nowMs: 200)
		try expectEqual(reloadEngine.snapshot.testReport, nil)
		try expectEqual(reloadEngine.snapshot.health, .idle)

		let badTest2 = try extractSend(reloadEngine.requestTestConnection(nowMs: 250))
		_ = reloadEngine.handleResponse(requestId: badTest2.id, result: .unauthorized, nowMs: 300)
		let pausedSameCreds = PulseConfig(endpoint: primaryURL, key: "secret-a", paused: true)
		_ = reloadEngine.applyConfig(.loaded(pausedSameCreds), forceResetErrors: true, nowMs: 350)
		try expectEqual(reloadEngine.snapshot.testReport, nil)
		try expectEqual(reloadEngine.snapshot.health, .idle)

		let badTest3 = try extractSend(reloadEngine.requestTestConnection(nowMs: 400))
		_ = reloadEngine.handleResponse(requestId: badTest3.id, result: .unauthorized, nowMs: 450)
		let rotatedCreds = PulseConfig(endpoint: primaryURL, key: "secret-b", paused: true)
		_ = reloadEngine.applyConfig(.loaded(rotatedCreds), nowMs: 500)
		try expectEqual(reloadEngine.snapshot.testReport, nil)
		try expectEqual(reloadEngine.snapshot.health, .idle)
	}
}
