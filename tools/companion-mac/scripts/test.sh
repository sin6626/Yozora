#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$ROOT_DIR/.build"
TEST_BIN="$BUILD_DIR/yozora-pulse-tests"
ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx14.0"

node --input-type=module - "$ROOT_DIR" <<'EOF'
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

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
];

const failures = [];
for (const file of walkSwift(sourcesDir)) {
	const text = readFileSync(file, "utf8");
	for (const token of forbiddenLiterals) {
		if (text.includes(token)) {
			failures.push(`${file}: forbidden literal ${token}`);
		}
	}
	if (/httpShouldSetCookies\s*=\s*true/.test(text)) {
		failures.push(`${file}: forbidden httpShouldSetCookies = true`);
	}
	for (const header of ['"Cookie"', '"cookie"', '"Authorization"', '"authorization"', '"x-api-key"', '"X-API-Key"']) {
		if (text.includes(header)) {
			failures.push(`${file}: forbidden header literal ${header}`);
		}
	}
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
