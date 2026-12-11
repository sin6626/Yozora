import Foundation

public enum InputKind: Equatable, Sendable {
	case keyDown
	case mouseClick
	case scroll
}

public struct LocalDayKey: Equatable, Hashable, Sendable {
	public let year: Int
	public let month: Int
	public let day: Int

	public init(year: Int, month: Int, day: Int) {
		self.year = year
		self.month = month
		self.day = day
	}

	public static func from(date: Date, calendar: Calendar = .current) -> LocalDayKey {
		let parts = calendar.dateComponents([.year, .month, .day], from: date)
		return LocalDayKey(year: parts.year ?? 0, month: parts.month ?? 0, day: parts.day ?? 0)
	}
}

public struct InputCounts: Equatable, Sendable {
	public var keys: Int
	public var clicks: Int
	public var scrolls: Int

	public init(keys: Int = 0, clicks: Int = 0, scrolls: Int = 0) {
		self.keys = keys
		self.clicks = clicks
		self.scrolls = scrolls
	}

	public mutating func increment(_ kind: InputKind) {
		switch kind {
		case .keyDown:
			keys += 1
		case .mouseClick:
			clicks += 1
		case .scroll:
			scrolls += 1
		}
	}
}

public enum TypingWirePayload: Equatable, Sendable {
	case active(cps: Double)
	case clear
}

public enum PulseWireCodec {
	public enum WireError: Error, Equatable, Sendable {
		case emptyKey
		case invalidCps
	}

	private struct ActiveBody: Encodable {
		let active: Bool
		let cps: Double
	}

	private struct WireEnvelope: Encodable {
		let key: String
		let payload: TypingWirePayload

		enum CodingKeys: String, CodingKey {
			case key
			case typing
		}

		func encode(to encoder: Encoder) throws {
			var container = encoder.container(keyedBy: CodingKeys.self)
			try container.encode(key, forKey: .key)
			switch payload {
			case .active(let cps):
				try container.encode(ActiveBody(active: true, cps: cps), forKey: .typing)
			case .clear:
				// Explicit null keeps the top-level typing key present for ps-update channel isolation.
				try container.encodeNil(forKey: .typing)
			}
		}
	}

	public static func encode(key: String, payload: TypingWirePayload) throws -> Data {
		guard !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
			throw WireError.emptyKey
		}
		if case .active(let cps) = payload {
			guard cps.isFinite && cps > 0 else {
				throw WireError.invalidCps
			}
		}
		let encoder = JSONEncoder()
		encoder.outputFormatting = [.sortedKeys]
		return try encoder.encode(WireEnvelope(key: key, payload: payload))
	}
}

public struct PulseEndpointTarget: Equatable, Sendable {
	public let endpoint: URL
	public let key: String

	public init(endpoint: URL, key: String) {
		self.endpoint = endpoint
		self.key = key
	}

	public var hostLabel: String {
		endpoint.host() ?? endpoint.absoluteString
	}
}

public struct PulseConfig: Equatable, Sendable {
	public let endpoint: URL
	public let key: String
	public var paused: Bool

	public init(endpoint: URL, key: String, paused: Bool = false) {
		self.endpoint = endpoint
		self.key = key
		self.paused = paused
	}

	public var target: PulseEndpointTarget {
		PulseEndpointTarget(endpoint: endpoint, key: key)
	}
}

public enum PulseConfigError: Error, Equatable, Sendable {
	case invalidJSON
	case missingOrInvalidEndpoint
	case emptyKey
	case ioFailed

	public var summary: String {
		switch self {
		case .invalidJSON:
			return "JSON 格式错误"
		case .missingOrInvalidEndpoint:
			return "endpoint 必须为 https 或本机回环 http"
		case .emptyKey:
			return "缺少有效 key"
		case .ioFailed:
			return "读写配置文件失败"
		}
	}
}

public enum PulseConfigState: Equatable, Sendable {
	case missing
	case invalid(PulseConfigError)
	case loaded(PulseConfig)

	public var config: PulseConfig? {
		if case .loaded(let value) = self {
			return value
		}
		return nil
	}
}

public enum PulseSendResult: Equatable, Sendable {
	case ok(statusCode: Int)
	case unauthorized
	case redirectBlocked(statusCode: Int)
	case configHTTP(statusCode: Int)
	case invalidResponse(statusCode: Int)
	case transientHTTP(statusCode: Int)
	case networkError(code: Int, summary: String)
	case encodingFailed

	public var isSuccess: Bool {
		if case .ok = self {
			return true
		}
		return false
	}

	public var summary: String {
		switch self {
		case .ok(let code):
			return "连接正常 (\(code))"
		case .unauthorized:
			return "密钥无效 (401)"
		case .redirectBlocked(let code):
			return "重定向已拦截 (\(code))"
		case .configHTTP(let code):
			return "请求被拒绝 (\(code))"
		case .invalidResponse(let code):
			return "响应异常 (\(code))"
		case .transientHTTP(let code):
			return "服务端异常 (\(code))"
		case .networkError(_, let summary):
			return summary
		case .encodingFailed:
			return "报文编码失败"
		}
	}
}

public enum SyncHealth: Equatable, Sendable {
	case idle
	case synced(atMs: Int64, statusCode: Int)
	case authBlocked(atMs: Int64)
	case configError(atMs: Int64, summary: String)
	case transientError(atMs: Int64, summary: String)

	public var isAuthBlocked: Bool {
		if case .authBlocked = self {
			return true
		}
		return false
	}

	public var updatedAtMs: Int64? {
		switch self {
		case .idle:
			return nil
		case .synced(let atMs, _), .authBlocked(let atMs), .configError(let atMs, _), .transientError(let atMs, _):
			return atMs
		}
	}
}

public enum TestReport: Equatable, Sendable {
	case testing
	case completed(result: PulseSendResult, atMs: Int64)
	case unconfigured
}

public enum PulseAction: Equatable, Sendable {
	case send(requestId: UInt64, target: PulseEndpointTarget, payload: TypingWirePayload, timeoutSeconds: TimeInterval)
	case sendCleanup(target: PulseEndpointTarget, timeoutSeconds: TimeInterval)
	case pollPermission
}

public struct PulseSnapshot: Equatable, Sendable {
	public let configState: PulseConfigState
	public let hasPermission: Bool
	public let isScreenLocked: Bool
	public let isActive: Bool
	public let quantizedCps: Double
	public let sessionCounts: InputCounts
	public let todayCounts: InputCounts
	public let health: SyncHealth
	public let testReport: TestReport?
	public let remoteMayBeActive: Bool
	public let customNotice: String?

	public init(
		configState: PulseConfigState,
		hasPermission: Bool,
		isScreenLocked: Bool,
		isActive: Bool,
		quantizedCps: Double,
		sessionCounts: InputCounts,
		todayCounts: InputCounts,
		health: SyncHealth,
		testReport: TestReport?,
		remoteMayBeActive: Bool,
		customNotice: String? = nil
	) {
		self.configState = configState
		self.hasPermission = hasPermission
		self.isScreenLocked = isScreenLocked
		self.isActive = isActive
		self.quantizedCps = quantizedCps
		self.sessionCounts = sessionCounts
		self.todayCounts = todayCounts
		self.health = health
		self.testReport = testReport
		self.remoteMayBeActive = remoteMayBeActive
		self.customNotice = customNotice
	}
}
