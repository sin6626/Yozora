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
for required_sym in _CGEventTapCreate _CGPreflightListenEventAccess _CGRequestListenEventAccess _IsSecureEventInputEnabled; do
	if ! printf '%s\n' "$UNDEFINED_SYMBOLS" | grep -qx "$required_sym"; then
		echo "Binary guard failed: expected undefined symbol $required_sym not found" >&2
		exit 1
	fi
done
for sym in _CGEventGetLocation _CGEventGetFlags _CGEventKeyboardGetUnicodeString _AXIsProcessTrusted _AXUIElementCreateSystemWide; do
	if printf '%s\n' "$UNDEFINED_SYMBOLS" | grep -qx "$sym"; then
		echo "Binary guard failed: forbidden undefined symbol $sym" >&2
		exit 1
	fi
done

echo "Binary and bundle guard passed."

node --input-type=module - "$SCRIPT_DIR/init-config.mjs" <<'EOF'
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scriptPath = process.argv[2];
const tempRoot = mkdtempSync(join(tmpdir(), "yozora-pulse-init-test-"));
const adminToken = "sentinel-admin-token-do-not-leak-111";
const localKey = "sentinel-local-key-222";
const prodKey = "sentinel-prod-key-333";
const fakeHome = join(tempRoot, "home");

function runInit(args) {
	return spawnSync(process.execPath, [scriptPath, ...args], {
		encoding: "utf8",
		env: { ...process.env, HOME: fakeHome },
	});
}

function assertNoSecrets(output, secrets) {
	for (const secret of secrets) {
		assert.equal(output.includes(secret), false, `Output leaked secret ${secret}`);
	}
}

try {
	const repoDir = join(tempRoot, "repo");
	const localDir = join(repoDir, ".local");
	mkdirSync(localDir, { recursive: true });
	const publishPath = join(localDir, "publish.json");
	const presencePath = join(localDir, "presence.json");
	writeFileSync(
		publishPath,
		JSON.stringify({
			local: { api: "http://127.0.0.1:2333", admin: "http://127.0.0.1:2334", token: adminToken },
			prod: { api: "https://api.sin6626.me/api/v2", admin: "https://admin.example.com", token: adminToken },
		}),
		{ mode: 0o600 },
	);
	writeFileSync(
		presencePath,
		JSON.stringify({
			local: { key: localKey },
			prod: { key: prodKey },
		}),
		{ mode: 0o600 },
	);

	const outDir = join(tempRoot, "out", "nested");
	const outPath = join(outDir, "config.json");

	const dryRun = runInit(["--prod", "--dry-run", "--root", repoDir, "--out", outPath]);
	assert.equal(dryRun.status, 0, dryRun.stderr);
	assert.equal(existsSync(outPath), false, "--dry-run must not write config");
	assert.equal(dryRun.stdout.includes("https://api.sin6626.me/api/v2/fn/ps/update"), true);
	assertNoSecrets(dryRun.stdout + dryRun.stderr, [adminToken, localKey, prodKey]);

	const writeLocal = runInit(["--root", repoDir, "--out", outPath]);
	assert.equal(writeLocal.status, 0, writeLocal.stderr);
	assertNoSecrets(writeLocal.stdout + writeLocal.stderr, [adminToken, localKey, prodKey]);
	assert.equal(statSync(outDir).mode & 0o777, 0o700, "parent directory mode must be 0700");
	assert.equal(statSync(outPath).mode & 0o777, 0o600, "config file mode must be 0600");
	assert.deepEqual(readdirSync(outDir), ["config.json"], "no temp files left behind");
	const localRaw = readFileSync(outPath, "utf8");
	assertNoSecrets(localRaw, [adminToken]);
	assert.deepEqual(JSON.parse(localRaw), {
		endpoint: "http://127.0.0.1:2333/fn/ps/update",
		key: localKey,
		paused: false,
	});

	const refuseOverwrite = runInit(["--prod", "--root", repoDir, "--out", outPath]);
	assert.notEqual(refuseOverwrite.status, 0, "must refuse overwrite without --force");
	assertNoSecrets(refuseOverwrite.stdout + refuseOverwrite.stderr, [adminToken, localKey, prodKey]);
	assert.equal(JSON.parse(readFileSync(outPath, "utf8")).key, localKey);

	writeFileSync(outPath, `${JSON.stringify({ endpoint: "http://127.0.0.1:2333/fn/ps/update", key: localKey, paused: true }, null, 2)}\n`, { mode: 0o644 });
	const writeProd = runInit(["--prod", "--force", "--publish", publishPath, "--presence", presencePath, "--out", outPath]);
	assert.equal(writeProd.status, 0, writeProd.stderr);
	assertNoSecrets(writeProd.stdout + writeProd.stderr, [adminToken, localKey, prodKey]);
	assert.equal(statSync(outPath).mode & 0o777, 0o600, "overwritten config mode must be 0600");
	const prodRaw = readFileSync(outPath, "utf8");
	assertNoSecrets(prodRaw, [adminToken]);
	assert.deepEqual(JSON.parse(prodRaw), {
		endpoint: "https://api.sin6626.me/api/v2/fn/ps/update",
		key: prodKey,
		paused: true,
	});

	const bothTargets = runInit(["--local", "--prod", "--root", repoDir, "--out", outPath]);
	assert.notEqual(bothTargets.status, 0);

	const missingKeyPath = join(tempRoot, "empty-presence.json");
	writeFileSync(missingKeyPath, JSON.stringify({ local: {} }));
	const missingKey = runInit(["--prod", "--publish", publishPath, "--presence", missingKeyPath, "--out", join(tempRoot, "unused.json")]);
	assert.notEqual(missingKey.status, 0);
	assert.equal(missingKey.stderr.includes("install-ps-function.mjs --prod"), true);

	const insecurePublishPath = join(tempRoot, "insecure-publish.json");
	writeFileSync(insecurePublishPath, JSON.stringify({ prod: { api: "http://remote.example.com/api/v2", token: adminToken } }));
	const insecureOut = join(tempRoot, "insecure.json");
	const insecureRun = runInit(["--prod", "--publish", insecurePublishPath, "--presence", presencePath, "--out", insecureOut]);
	assert.notEqual(insecureRun.status, 0);
	assert.equal(existsSync(insecureOut), false);

	const brokenPublishPath = join(tempRoot, "broken-publish.json");
	writeFileSync(brokenPublishPath, `{"prod":{"token":"${adminToken}"`);
	const brokenRun = runInit(["--prod", "--publish", brokenPublishPath, "--presence", presencePath, "--out", insecureOut]);
	assert.notEqual(brokenRun.status, 0);
	assertNoSecrets(brokenRun.stdout + brokenRun.stderr, [adminToken]);

	assert.equal(existsSync(join(fakeHome, ".config")), false, "isolated --out must not touch ~/.config");
	console.log("init-config guard passed.");
} finally {
	rmSync(tempRoot, { recursive: true, force: true });
}
EOF
