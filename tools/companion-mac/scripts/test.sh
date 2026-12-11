#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$ROOT_DIR/.build"
TEST_BIN="$BUILD_DIR/yozora-pulse-tests"
APP_BUNDLE="$ROOT_DIR/dist/YozoraPulse.app"
APP_PLIST="$APP_BUNDLE/Contents/Info.plist"
APP_BIN="$APP_BUNDLE/Contents/MacOS/YozoraPulse"
ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx14.0"

node --input-type=module - "$ROOT_DIR" <<'EOF'
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const rootDir = process.argv[2];
const sourcesDir = join(rootDir, "Sources");
const coreDir = join(sourcesDir, "Core");

function walkSwift(dir) {
	const result = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) result.push(...walkSwift(full));
		else if (entry.endsWith(".swift")) result.push(full);
	}
	return result.sort();
}

const forbiddenLiterals = [
	'"DELETE"',
	'"process"',
	'"media"',
	"connectionProxyDictionary",
	"httpShouldSetCookies = true",
	'"Cookie"',
	'"cookie"',
	'"Authorization"',
	'"authorization"',
	'"x-api-key"',
	'"X-API-Key"',
];

const forbiddenPatterns = [
	/httpShouldSetCookies\s*=\s*true/,
	/\bkeyboardEventKeycode\b/,
	/\bkeyboardGetUnicodeString\b/,
	/\bCGEventKeyboardGetUnicodeString\b/,
	/\bCGEventGetLocation\b/,
	/\.location\b/,
	/\bCGEventGetFlags\b/,
	/\bflagsChanged\b/,
	/\bmouseMoved\b/,
	/MouseDragged/,
	/\bNSPasteboard\b/,
	/\bCGWindowList/,
	/\bfrontmostApplication\b/,
	/\bAXUIElement/,
	/\bAXIsProcessTrusted\b/,
	/\bNSAlert\b/,
	/\blaunchctl\b/,
	/\bCLOCK_UPTIME_RAW\b/,
	/\.timestamp\b/,
];

const failures = [];
let requestAccessCount = 0;
const integerFieldArgs = [];

for (const file of walkSwift(sourcesDir)) {
	const text = readFileSync(file, "utf8");
	const base = basename(file);
	for (const token of forbiddenLiterals) {
		if (text.includes(token)) {
			failures.push(`${file}: forbidden literal ${token}`);
		}
	}
	for (const pattern of forbiddenPatterns) {
		if (pattern.test(text)) {
			failures.push(`${file}: forbidden pattern ${pattern}`);
		}
	}
	const reqMatches = [...text.matchAll(/\bCGRequestListenEventAccess\b/g)];
	requestAccessCount += reqMatches.length;

	for (const match of text.matchAll(/\bgetIntegerValueField\s*\(\s*\.([A-Za-z0-9_]+)\s*\)/g)) {
		integerFieldArgs.push(match[1]);
	}
	const rawFieldCalls = [...text.matchAll(/\bgetIntegerValueField\b/g)].length;
	const parsedFieldCalls = [...text.matchAll(/\bgetIntegerValueField\s*\(\s*\.([A-Za-z0-9_]+)\s*\)/g)].length;
	if (rawFieldCalls !== parsedFieldCalls) {
		failures.push(`${file}: getIntegerValueField must pass an explicit enum dot literal`);
	}

	if (base === "InputMonitor.swift" && /\bIsSecureEventInputEnabled\b/.test(text)) {
		failures.push(`${file}: IsSecureEventInputEnabled must only be called on the main thread outside InputMonitor`);
	}
	if (text.includes("tapCreate")) {
		const preflightIdx = text.indexOf("CGPreflightListenEventAccess");
		const createIdx = text.indexOf("tapCreate");
		if (preflightIdx === -1 || preflightIdx > createIdx) {
			failures.push(`${file}: CGPreflightListenEventAccess must guard CGEvent.tapCreate`);
		}
	}
}

if (requestAccessCount !== 1) {
	failures.push(`Sources: expected CGRequestListenEventAccess count === 1, found ${requestAccessCount}`);
}

const expectedFields = ["keyboardEventAutorepeat", "scrollWheelEventMomentumPhase"];
if (
	integerFieldArgs.length !== expectedFields.length ||
	JSON.stringify([...integerFieldArgs].sort()) !== JSON.stringify(expectedFields)
) {
	failures.push(`Sources: expected getIntegerValueField allowlist ${JSON.stringify(expectedFields)}, found ${JSON.stringify(integerFieldArgs)}`);
}

for (const file of walkSwift(coreDir)) {
	const text = readFileSync(file, "utf8");
	for (const match of text.matchAll(/^\s*import\s+([A-Za-z0-9_.]+)/gm)) {
		if (match[1] !== "Foundation") {
			failures.push(`${file}: Core may only import Foundation, found ${match[1]}`);
		}
	}
	for (const pattern of [/\.config\//, /~\/\.config/, /"[^"\n]*\.config[^"\n]*"/, /yozora-companion/, /homeDirectoryForCurrentUser/, /NSHomeDirectory/]) {
		if (pattern.test(text)) {
			failures.push(`${file}: Core must not embed default path pattern ${pattern}`);
		}
	}
}

if (failures.length > 0) {
	console.error("Static guard failed:\n" + failures.join("\n"));
	process.exit(1);
}
console.log("Static guard passed.");
EOF

mkdir -p "$BUILD_DIR"

swiftc \
	-swift-version 6 \
	-target "$TARGET" \
	-framework Foundation \
	"$ROOT_DIR"/Sources/Core/*.swift \
	"$ROOT_DIR"/Tests/*.swift \
	-o "$TEST_BIN"

PORT_FILE="$(mktemp "${TMPDIR:-/tmp}/yozora-pulse-mock-port.XXXXXX")"
MOCK_PID=""

cleanup() {
	if [[ -n "$MOCK_PID" ]]; then
		kill "$MOCK_PID" 2>/dev/null || true
		wait "$MOCK_PID" 2>/dev/null || true
	fi
	if [[ -f "$PORT_FILE" ]]; then
		rm -- "$PORT_FILE"
	fi
}
trap cleanup EXIT INT TERM

node "$SCRIPT_DIR/mock-server.mjs" >"$PORT_FILE" &
MOCK_PID=$!

MOCK_PORT=""
for _ in $(seq 1 50); do
	if [[ -s "$PORT_FILE" ]]; then
		MOCK_PORT="$(node -e 'const fs = require("node:fs"); const raw = fs.readFileSync(process.argv[1], "utf8").trim(); if (raw) console.log(JSON.parse(raw).port ?? "");' "$PORT_FILE" 2>/dev/null || true)"
		if [[ -n "$MOCK_PORT" ]]; then
			break
		fi
	fi
	sleep 0.1
done

if [[ -z "$MOCK_PORT" ]]; then
	echo "Failed to start loopback mock server." >&2
	exit 1
fi

MOCK_SERVER_URL="http://127.0.0.1:${MOCK_PORT}" "$TEST_BIN"

bash "$SCRIPT_DIR/build.sh"

LSUI="$(plutil -extract LSUIElement raw -o - "$APP_PLIST")"
if [[ "$LSUI" != "true" && "$LSUI" != "1" ]]; then
	echo "Binary guard failed: expected LSUIElement true/1, got '$LSUI'" >&2
	exit 1
fi

CODESIGN_INFO="$(codesign -dv "$APP_BUNDLE" 2>&1)"
if ! printf '%s\n' "$CODESIGN_INFO" | grep -qx 'Identifier=me.sin6626.yozora-pulse'; then
	echo "Binary guard failed: unexpected codesign identifier" >&2
	printf '%s\n' "$CODESIGN_INFO" >&2
	exit 1
fi

NON_SYSTEM_LIBS="$(otool -L "$APP_BIN" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/System/Library/|/usr/lib/)' || true)"
if [[ -n "$NON_SYSTEM_LIBS" ]]; then
	echo "Binary guard failed: non-system dynamic libraries linked:" >&2
	printf '%s\n' "$NON_SYSTEM_LIBS" >&2
	exit 1
fi

UNDEFINED_SYMBOLS="$(nm -u "$APP_BIN")"
for sym in _CGEventGetLocation _CGEventGetFlags _CGEventKeyboardGetUnicodeString _AXIsProcessTrusted _AXUIElementCreateSystemWide; do
	if printf '%s\n' "$UNDEFINED_SYMBOLS" | grep -qx "$sym"; then
		echo "Binary guard failed: forbidden undefined symbol $sym" >&2
		exit 1
	fi
done

echo "Binary and bundle guard passed."
