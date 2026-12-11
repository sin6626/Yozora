import Foundation

public struct PulseTransport: Sendable {
	private final class RedirectBlocker: NSObject, URLSessionTaskDelegate, Sendable {
		func urlSession(
			_ session: URLSession,
			task: URLSessionTask,
			willPerformHTTPRedirection response: HTTPURLResponse,
			newRequest request: URLRequest,
			completionHandler: @escaping @Sendable (URLRequest?) -> Void
		) {
			completionHandler(nil)
		}
	}

	private static let redirectBlocker = RedirectBlocker()
	private static let sharedSession: URLSession = {
		let configuration = URLSessionConfiguration.ephemeral
		configuration.httpShouldSetCookies = false
		configuration.httpCookieAcceptPolicy = .never
		configuration.httpCookieStorage = nil
		configuration.urlCache = nil
		configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
		configuration.httpAdditionalHeaders = nil
		return URLSession(configuration: configuration, delegate: redirectBlocker, delegateQueue: nil)
	}()

	public let target: PulseEndpointTarget
	public let timeoutSeconds: TimeInterval

	public init(target: PulseEndpointTarget, timeoutSeconds: TimeInterval = 5.0) {
		self.target = target
		self.timeoutSeconds = timeoutSeconds
	}

	public func send(_ payload: TypingWirePayload) async -> PulseSendResult {
		let body: Data
		do {
			body = try PulseWireCodec.encode(key: target.key, payload: payload)
		} catch {
			return .encodingFailed
		}

		var request = URLRequest(
			url: target.endpoint,
			cachePolicy: .reloadIgnoringLocalAndRemoteCacheData,
			timeoutInterval: timeoutSeconds
		)
		request.httpMethod = "POST"
		request.httpShouldHandleCookies = false
		request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		request.setValue("application/json", forHTTPHeaderField: "Accept")
		request.httpBody = body

		do {
			let (data, response) = try await Self.sharedSession.data(for: request)
			guard let http = response as? HTTPURLResponse else {
				return .invalidResponse(statusCode: 0)
			}
			return Self.classifyResponse(statusCode: http.statusCode, data: data)
		} catch let error as URLError {
			return .networkError(code: error.code.rawValue, summary: Self.describeURLError(error.code))
		} catch {
			return .networkError(code: -1, summary: "网络请求失败")
		}
	}

	private static func classifyResponse(statusCode: Int, data: Data) -> PulseSendResult {
		switch statusCode {
		case 200...299:
			return isOkAck(data) ? .ok(statusCode: statusCode) : .invalidResponse(statusCode: statusCode)
		case 300...399:
			return .redirectBlocked(statusCode: statusCode)
		case 401:
			return .unauthorized
		case 429, 500...599:
			return .transientHTTP(statusCode: statusCode)
		default:
			return .configHTTP(statusCode: statusCode)
		}
	}

	private static func isOkAck(_ data: Data) -> Bool {
		guard let raw = try? JSONSerialization.jsonObject(with: data, options: []),
		      let dict = raw as? [String: Any],
		      let number = dict["ok"] as? NSNumber else {
			return false
		}
		if CFGetTypeID(number) == CFBooleanGetTypeID() {
			return false
		}
		return number.intValue == 1 && number.doubleValue == 1.0
	}

	private static func describeURLError(_ code: URLError.Code) -> String {
		switch code {
		case .timedOut:
			return "请求超时"
		case .cannotConnectToHost:
			return "无法连接服务器"
		case .cannotFindHost, .dnsLookupFailed:
			return "域名解析失败"
		case .notConnectedToInternet, .networkConnectionLost:
			return "网络未连接或中断"
		case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
		     .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid:
			return "TLS 证书校验失败"
		case .cancelled:
			return "请求已取消"
		default:
			return "网络错误 (\(code.rawValue))"
		}
	}
}
