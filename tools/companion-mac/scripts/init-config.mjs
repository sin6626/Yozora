import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	fchmodSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { coreUrl } from "../../../scripts/lib/core-url.mjs";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function printUsage() {
	console.log(`Usage: node tools/companion-mac/scripts/init-config.mjs [options]

Options:
  --local            Use the local target (default)
  --prod             Use the prod target
  --force            Overwrite an existing config file while keeping its paused flag
  --dry-run          Print the resolved plan without creating or writing files
  --root <dir>       Repository root containing .local/publish.json and .local/presence.json
  --publish <path>   Explicit path to publish.json (overrides --root)
  --presence <path>  Explicit path to presence.json (overrides --root)
  --out <path>       Output path (default: ~/.config/yozora-companion/config.json)
  -h, --help         Show this help message`);
}

function parseArgs(argv) {
	let target = null;
	let force = false;
	let dryRun = false;
	let rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
	let publishPath = null;
	let presencePath = null;
	let outPath = join(homedir(), ".config", "yozora-companion", "config.json");

	const requireValue = (flag, index) => {
		const value = argv[index + 1];
		if (!value || value.startsWith("-")) {
			throw new Error(`Missing value for ${flag}`);
		}
		return value;
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		switch (arg) {
			case "--local":
				if (target === "prod") throw new Error("Cannot pass both --local and --prod");
				target = "local";
				break;
			case "--prod":
				if (target === "local") throw new Error("Cannot pass both --local and --prod");
				target = "prod";
				break;
			case "--force":
				force = true;
				break;
			case "--dry-run":
				dryRun = true;
				break;
			case "--root":
				rootDir = resolve(requireValue(arg, i));
				i += 1;
				break;
			case "--publish":
				publishPath = resolve(requireValue(arg, i));
				i += 1;
				break;
			case "--presence":
				presencePath = resolve(requireValue(arg, i));
				i += 1;
				break;
			case "--out":
				outPath = resolve(requireValue(arg, i));
				i += 1;
				break;
			case "-h":
			case "--help":
				printUsage();
				process.exit(0);
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	const resolvedTarget = target ?? "local";
	return {
		target: resolvedTarget,
		force,
		dryRun,
		publishPath: publishPath ?? join(rootDir, ".local", "publish.json"),
		presencePath: presencePath ?? join(rootDir, ".local", "presence.json"),
		outPath,
	};
}

function readJsonObject(filePath, { optional = false } = {}) {
	let raw;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch (error) {
		if (optional && error && error.code === "ENOENT") return null;
		if (error && error.code === "ENOENT") {
			throw new Error(`Missing file: ${filePath}`);
		}
		throw new Error(`Failed to read file: ${filePath}`);
	}

	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(`Invalid JSON in file: ${filePath}`);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`Expected JSON object in file: ${filePath}`);
	}
	return parsed;
}

function validateEndpoint(rawEndpoint) {
	let parsed;
	try {
		parsed = new URL(rawEndpoint);
	} catch {
		throw new Error("Resolved endpoint is not a valid URL");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Resolved endpoint must not include embedded credentials");
	}
	const protocol = parsed.protocol.toLowerCase();
	const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (!host) {
		throw new Error("Resolved endpoint is missing a hostname");
	}
	if (protocol === "https:") {
		return parsed.toString();
	}
	if (protocol === "http:" && LOOPBACK_HOSTS.has(host)) {
		return parsed.toString();
	}
	throw new Error("Resolved endpoint must use https or loopback http (127.0.0.1, localhost, ::1)");
}

function fileExistsFollowingLinks(filePath) {
	try {
		statSync(filePath);
		return true;
	} catch (error) {
		if (error && error.code === "ENOENT") return false;
		throw new Error(`Failed to inspect target path: ${filePath}`);
	}
}

function resolveWritablePath(filePath) {
	let linkStat;
	try {
		linkStat = lstatSync(filePath);
	} catch (error) {
		if (error && error.code === "ENOENT") return filePath;
		throw new Error(`Failed to inspect target path: ${filePath}`);
	}
	if (!linkStat.isSymbolicLink()) return filePath;
	try {
		return realpathSync(filePath);
	} catch {
		return resolve(dirname(filePath), readlinkSync(filePath));
	}
}

function readExistingPaused(filePath) {
	try {
		const existing = readJsonObject(filePath, { optional: true });
		return existing && typeof existing.paused === "boolean" ? existing.paused : false;
	} catch {
		return false;
	}
}

function writeAtomicPrivate(targetPath, content) {
	const parentDir = dirname(targetPath);
	mkdirSync(parentDir, { recursive: true, mode: 0o700 });
	if ((statSync(parentDir).mode & 0o077) !== 0) {
		chmodSync(parentDir, 0o700);
	}

	const tempPath = join(parentDir, `.yozora-pulse.${randomUUID()}.tmp`);
	const buffer = Buffer.from(content, "utf8");
	const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
	let fd = -1;
	let renamed = false;

	try {
		fd = openSync(tempPath, flags, 0o600);
		let offset = 0;
		while (offset < buffer.length) {
			offset += writeSync(fd, buffer, offset, buffer.length - offset);
		}
		fchmodSync(fd, 0o600);
		fsyncSync(fd);
		closeSync(fd);
		fd = -1;
		renameSync(tempPath, targetPath);
		renamed = true;
	} finally {
		if (fd >= 0) {
			try {
				closeSync(fd);
			} catch {
				// Ignore secondary close failure while unwinding.
			}
		}
		if (!renamed) {
			try {
				unlinkSync(tempPath);
			} catch {
				// Ignore cleanup failure if temp file was never created.
			}
		}
	}
}

function main() {
	const options = parseArgs(process.argv.slice(2));
	const publish = readJsonObject(options.publishPath);
	const publishEntry = publish[options.target];
	const api = publishEntry && typeof publishEntry === "object" ? publishEntry.api : undefined;
	if (typeof api !== "string" || !api.trim()) {
		throw new Error(`Missing ${options.target}.api in ${options.publishPath}`);
	}

	const endpoint = validateEndpoint(coreUrl(api.trim(), "/fn/ps/update"));

	const presence = readJsonObject(options.presencePath);
	const presenceEntry = presence[options.target];
	const key = presenceEntry && typeof presenceEntry === "object" ? presenceEntry.key : undefined;
	const installHint = options.target === "prod"
		? "node scripts/install-ps-function.mjs --prod"
		: "node scripts/install-ps-function.mjs";
	if (typeof key !== "string" || !key.trim()) {
		throw new Error(`Missing ${options.target}.key in ${options.presencePath}. Run: ${installHint}`);
	}

	const exists = fileExistsFollowingLinks(options.outPath);
	const paused = exists ? readExistingPaused(options.outPath) : false;

	if (options.dryRun) {
		console.log(`[yozora-pulse] target=${options.target} mode=dry-run`);
		console.log(`[yozora-pulse] endpoint=${endpoint}`);
		console.log(`[yozora-pulse] out=${options.outPath}`);
		console.log(`[yozora-pulse] exists=${exists}${exists && !options.force ? " (pass --force to update)" : ""}`);
		console.log(`[yozora-pulse] paused=${paused}`);
		console.log("[yozora-pulse] key=present (redacted)");
		return;
	}

	if (exists && !options.force) {
		throw new Error(`Config already exists at ${options.outPath}. Pass --force to update while keeping paused.`);
	}

	const payload = `${JSON.stringify({ endpoint, key, paused }, null, 2)}\n`;
	writeAtomicPrivate(resolveWritablePath(options.outPath), payload);

	console.log(`[yozora-pulse] target=${options.target} mode=write`);
	console.log(`[yozora-pulse] endpoint=${endpoint}`);
	console.log(`[yozora-pulse] out=${options.outPath}`);
	console.log(`[yozora-pulse] paused=${paused}`);
	console.log("[yozora-pulse] key=written (redacted)");
}

try {
	main();
} catch (error) {
	const message = error instanceof Error ? error.message : "Failed to initialize config";
	console.error(`[yozora-pulse] error: ${message}`);
	process.exit(1);
}
