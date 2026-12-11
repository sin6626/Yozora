import Foundation

enum TestFailure: Error, CustomStringConvertible {
	case failed(String, StaticString, UInt)

	var description: String {
		switch self {
		case .failed(let message, let file, let line):
			return "\(file):\(line): \(message)"
		}
	}
}

func expect(_ condition: Bool, _ message: String = "assertion failed", file: StaticString = #filePath, line: UInt = #line) throws {
	if !condition {
		throw TestFailure.failed(message, file, line)
	}
}

func expectEqual<T: Equatable>(
	_ actual: T,
	_ expected: T,
	_ message: String = "",
	file: StaticString = #filePath,
	line: UInt = #line
) throws {
	if actual != expected {
		let prefix = message.isEmpty ? "" : "\(message): "
		throw TestFailure.failed("\(prefix)expected \(expected), got \(actual)", file, line)
	}
}

func expectApprox(
	_ actual: Double,
	_ expected: Double,
	tolerance: Double = 1e-9,
	_ message: String = "",
	file: StaticString = #filePath,
	line: UInt = #line
) throws {
	if abs(actual - expected) > tolerance {
		let prefix = message.isEmpty ? "" : "\(message): "
		throw TestFailure.failed("\(prefix)expected \(expected) (±\(tolerance)), got \(actual)", file, line)
	}
}

struct TestSuite {
	private var passed = 0
	private var failed = 0

	mutating func run(_ name: String, _ body: () throws -> Void) {
		do {
			try body()
			passed += 1
			print("PASS \(name)")
		} catch {
			failed += 1
			fputs("FAIL \(name): \(error)\n", stderr)
		}
	}

	mutating func runAsync(_ name: String, _ body: () async throws -> Void) async {
		do {
			try await body()
			passed += 1
			print("PASS \(name)")
		} catch {
			failed += 1
			fputs("FAIL \(name): \(error)\n", stderr)
		}
	}

	func finish() -> Int32 {
		print("Summary: \(passed) passed, \(failed) failed")
		return failed == 0 ? 0 : 1
	}
}

Task {
	var suite = TestSuite()
	registerEngineTests(&suite)
	registerPolicyTests(&suite)
	registerConfigTests(&suite)
	await registerTransportTests(&suite)
	exit(suite.finish())
}

dispatchMain()
