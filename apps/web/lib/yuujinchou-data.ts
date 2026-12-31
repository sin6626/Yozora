import { createHash, randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cacheLife, cacheTag } from "next/cache";
import { cookies } from "next/headers";
import { connection } from "next/server";
import type { Locale } from "./i18n/config";
import {
  parseYuujinchouIndex,
  SLUG_RE,
  toCharacterView,
  toRosterEntry,
  YuujinchouError,
  type YuujinchouAsset,
  type YuujinchouCharacterPageResult,
  type YuujinchouCharacterRaw,
  type YuujinchouCharacterView,
  type YuujinchouErrorCode,
  type YuujinchouIndex,
  type YuujinchouRosterEntry,
} from "./yuujinchou";
import { verifyUnlockCookie, yuujinchouCookieName } from "./yuujinchou-auth";

export type ResolvedYuujinchouRuntimeConfig =
  | {
      mode: "local";
      dir: string;
      ref: string;
      webhookSecret: string;
    }
  | {
      mode: "github";
      repo: string;
      ref: string;
      token: string;
      webhookSecret: string;
    };

export type YuujinchouMediaRecord = {
  asset: YuujinchouAsset;
  ownerSlug: string;
  visibility: "public" | "locked";
  passwordHash?: string;
};

type CoreYuujinchouConfigRaw = {
  repo: string;
  ref: string;
  token: string;
  webhookSecret: string;
  updatedAt: string;
};

type YuujinchouSnapshot = {
  index: YuujinchouIndex;
  charactersBySlug: ReadonlyMap<string, YuujinchouCharacterRaw>;
  publicCharacters: readonly YuujinchouCharacterRaw[];
  mediaMap: ReadonlyMap<string, YuujinchouMediaRecord>;
};

type SerializedYuujinchouError = { code: YuujinchouErrorCode; message: string };
type LocalSnapshotCache = { stamp: string; snapshot: YuujinchouSnapshot };
type RemoteSnapshotCache = { key: string; expiresAt: number; snapshot: YuujinchouSnapshot };
type RemoteFailureCache = { key: string; expiresAt: number; error: SerializedYuujinchouError };
type InFlightRemote = { key: string; generation: number; promise: Promise<YuujinchouSnapshot> };
type CoreConfigCache = { value: CoreYuujinchouConfigRaw; expiresAt: number };
type CoreConfigFailureCache = { expiresAt: number };
type InFlightCoreConfig = { generation: number; promise: Promise<CoreYuujinchouConfigRaw | null> };

type YuujinchouGlobalStore = {
  generation: number;
  lastSharedEpoch: string | null;
  local: LocalSnapshotCache | null;
  remote: RemoteSnapshotCache | null;
  remoteFailure: RemoteFailureCache | null;
  inFlight: InFlightRemote | null;

  configGeneration: number;
  coreConfigCache: CoreConfigCache | null;
  coreConfigFailure: CoreConfigFailureCache | null;
  lastKnownCoreConfig: CoreYuujinchouConfigRaw | null;
  inFlightCoreConfig: InFlightCoreConfig | null;
};

const STORE_KEY = Symbol.for("yozora.yuujinchou.store");
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]+$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const GITHUB_TIMEOUT_MS = 8000;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const REMOTE_CACHE_TTL_MS = 3600 * 1000;
const REMOTE_ERROR_COOLDOWN_MS = 3000;
const CORE_CONFIG_TIMEOUT_MS = 2500;
const CORE_CONFIG_CACHE_TTL_MS = 60_000;
const CORE_CONFIG_ERROR_COOLDOWN_MS = 5000;

const VALID_ERROR_CODES: ReadonlySet<YuujinchouErrorCode> = new Set([
  "source_unconfigured",
  "source_invalid_config",
  "local_read_failed",
  "remote_fetch_failed",
  "invalid_json",
  "invalid_schema",
  "unknown",
]);

function getStore(): YuujinchouGlobalStore {
  const g = globalThis as Record<PropertyKey, unknown>;
  let store = g[STORE_KEY] as Partial<YuujinchouGlobalStore> | undefined;
  if (!store) {
    store = {
      generation: 0,
      lastSharedEpoch: null,
      local: null,
      remote: null,
      remoteFailure: null,
      inFlight: null,
      configGeneration: 0,
      coreConfigCache: null,
      coreConfigFailure: null,
      lastKnownCoreConfig: null,
      inFlightCoreConfig: null,
    };
    g[STORE_KEY] = store;
  } else {
    store.generation ??= 0;
    store.lastSharedEpoch ??= null;
    store.local ??= null;
    store.remote ??= null;
    store.remoteFailure ??= null;
    store.inFlight ??= null;
    store.configGeneration ??= 0;
    store.coreConfigCache ??= null;
    store.coreConfigFailure ??= null;
    store.lastKnownCoreConfig ??= null;
    store.inFlightCoreConfig ??= null;
  }
  return store as YuujinchouGlobalStore;
}

function toSerializedError(err: unknown, fallbackMessage: string): SerializedYuujinchouError {
  if (err instanceof YuujinchouError) return { code: err.code, message: err.message };
  if (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string") {
    const rawCode = (err as { code: string }).code;
    const code: YuujinchouErrorCode = VALID_ERROR_CODES.has(rawCode as YuujinchouErrorCode)
      ? (rawCode as YuujinchouErrorCode)
      : "remote_fetch_failed";
    return {
      code,
      message:
        "message" in err && typeof (err as { message?: unknown }).message === "string"
          ? (err as { message: string }).message
          : fallbackMessage,
    };
  }
  return { code: "remote_fetch_failed", message: fallbackMessage };
}

export function invalidateYuujinchouCache(): void {
  const store = getStore();
  store.generation += 1;
  store.lastSharedEpoch = null;
  store.local = null;
  store.remote = null;
  store.remoteFailure = null;
  store.inFlight = null;
}

export function invalidateYuujinchouConfigAndCache(): void {
  const store = getStore();
  store.configGeneration += 1;
  store.coreConfigCache = null;
  store.coreConfigFailure = null;
  store.lastKnownCoreConfig = null;
  store.inFlightCoreConfig = null;
  invalidateYuujinchouCache();
}

function parseSafeHttpBaseUrl(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// 仅允许向内网 MIX_SPACE_INTERNAL_API_URL 或回环 MIX_SPACE_API_URL 发送内部密钥，严禁 fallback 到公网
function getCoreInternalConfigBaseUrl(): string | null {
  const rawInternal = process.env.MIX_SPACE_INTERNAL_API_URL?.trim();
  if (rawInternal) {
    const internalUrl = parseSafeHttpBaseUrl(rawInternal);
    return internalUrl ? internalUrl.href.replace(/\/$/, "") : null;
  }
  const apiUrl = parseSafeHttpBaseUrl(process.env.MIX_SPACE_API_URL);
  if (apiUrl && LOOPBACK_HOSTS.has(apiUrl.hostname.toLowerCase())) {
    return apiUrl.href.replace(/\/$/, "");
  }
  return null;
}

function parseCoreYuujinchouConfig(raw: unknown): CoreYuujinchouConfigRaw | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const readStr = (key: string): string | null => {
    const value = record[key];
    if (value === undefined) return "";
    return typeof value === "string" ? value.trim() : null;
  };
  const repo = readStr("repo");
  const ref = readStr("ref");
  const token = readStr("token");
  const webhookSecret = readStr("webhookSecret");
  const updatedAt = readStr("updatedAt");
  if (repo === null || ref === null || token === null || webhookSecret === null || updatedAt === null) {
    return null;
  }
  return { repo, ref, token, webhookSecret, updatedAt };
}

// 跨副本共享失效代际令牌：绑定到 Next.js `"use cache"` + `cacheTag("yuujinchou")`。
// - 本副本 Webhook 清理时重置 lastSharedEpoch = null，之后首个 RSC 仅把新 epoch 记为基线而绝不自驱逐；
// - 无 Next cache 上下文（如 proxy.ts / 离线脚本）仅检本进程 generation，绝不改写 lastSharedEpoch；
// - 远端副本观测到 E1 -> E2 时，先清配置与快照并递增代际再记录 E2；若等待期间本进程已被本地失效，丢弃晚到的旧 epoch。
async function cachedYuujinchouSharedEpoch(): Promise<string> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 3600, expire: 3600 });
  cacheTag("yuujinchou");
  return `${Date.now()}:${randomBytes(6).toString("hex")}`;
}

async function syncYuujinchouSharedEpoch(store: YuujinchouGlobalStore): Promise<void> {
  const genBefore = store.generation;
  const cfgGenBefore = store.configGeneration;
  let shared: string;
  try {
    shared = await cachedYuujinchouSharedEpoch();
  } catch {
    return;
  }
  if (typeof shared !== "string" || !shared) return;
  if (store.generation !== genBefore || store.configGeneration !== cfgGenBefore) return;
  if (store.lastSharedEpoch === null) {
    store.lastSharedEpoch = shared;
    return;
  }
  if (store.lastSharedEpoch !== shared) {
    invalidateYuujinchouConfigAndCache();
    store.lastSharedEpoch = shared;
  }
}

async function fetchCoreYuujinchouConfig(): Promise<CoreYuujinchouConfigRaw | null> {
  const internalBase = getCoreInternalConfigBaseUrl();
  const internalKey = process.env.YOZORA_INTERNAL_KEY?.trim();
  if (!internalBase || !internalKey) return null;

  const store = getStore();
  await syncYuujinchouSharedEpoch(store);
  const now = performance.now();
  if (store.coreConfigCache && now < store.coreConfigCache.expiresAt) {
    return store.coreConfigCache.value;
  }
  if (store.coreConfigFailure && now < store.coreConfigFailure.expiresAt) {
    return store.lastKnownCoreConfig;
  }
  if (store.inFlightCoreConfig && store.inFlightCoreConfig.generation === store.configGeneration) {
    return store.inFlightCoreConfig.promise;
  }

  const startGen = store.configGeneration;
  let settled = false;
  const entry: InFlightCoreConfig = {
    generation: startGen,
    promise: null as unknown as Promise<CoreYuujinchouConfigRaw | null>,
  };

  entry.promise = (async (): Promise<CoreYuujinchouConfigRaw | null> => {
    try {
      const fetchedAt = performance.now();
      const response = await fetch(`${internalBase}/internal/yuujinchou-config`, {
        headers: { "x-yozora-internal-key": internalKey },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(CORE_CONFIG_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`status_${response.status}`);
      const parsed = parseCoreYuujinchouConfig(await response.json());
      if (!parsed) throw new Error("invalid_payload");
      if (store.configGeneration === startGen) {
        store.coreConfigCache = { value: parsed, expiresAt: fetchedAt + CORE_CONFIG_CACHE_TTL_MS };
        store.lastKnownCoreConfig = parsed;
        store.coreConfigFailure = null;
      }
      return parsed;
    } catch (error) {
      const reason =
        error instanceof Error && /^status_\d+$|^invalid_payload$/.test(error.message)
          ? error.message
          : (error as { name?: string } | null)?.name === "TimeoutError"
            ? "timeout"
            : "fetch_failed";
      console.warn(`[yuujinchou] failed to fetch runtime config from Core (reason=${reason})`);
      if (store.configGeneration === startGen) {
        store.coreConfigFailure = { expiresAt: performance.now() + CORE_CONFIG_ERROR_COOLDOWN_MS };
      }
      return store.lastKnownCoreConfig;
    } finally {
      settled = true;
      if (store.inFlightCoreConfig === entry) store.inFlightCoreConfig = null;
    }
  })();

  if (!settled) store.inFlightCoreConfig = entry;
  return entry.promise;
}

export async function resolveYuujinchouRuntimeConfig(): Promise<ResolvedYuujinchouRuntimeConfig> {
  const localDir = process.env.SHIN_FRIENDS_LOCAL_DIR?.trim();
  if (localDir) {
    return {
      mode: "local",
      dir: path.resolve(localDir),
      ref: process.env.SHIN_FRIENDS_GITHUB_REF?.trim() || "main",
      webhookSecret: process.env.YUUJINCHOU_WEBHOOK_SECRET?.trim() || "",
    };
  }

  const core = await fetchCoreYuujinchouConfig();
  const repo = core?.repo || process.env.SHIN_FRIENDS_GITHUB_REPO?.trim() || "";
  const ref = core?.ref || process.env.SHIN_FRIENDS_GITHUB_REF?.trim() || "main";
  const token = core?.token || process.env.SHIN_FRIENDS_GITHUB_TOKEN?.trim() || "";
  const webhookSecret = core?.webhookSecret || process.env.YUUJINCHOU_WEBHOOK_SECRET?.trim() || "";
  return { mode: "github", repo, ref, token, webhookSecret };
}

function isValidGitHubRepo(repo: string): boolean {
  if (!repo || repo.length > 200 || !GITHUB_REPO_RE.test(repo)) return false;
  const [owner, name] = repo.split("/");
  return Boolean(owner && name && owner !== "." && owner !== ".." && name !== "." && name !== "..");
}

function isValidGitHubRef(ref: string): boolean {
  return Boolean(
    ref &&
      ref.length <= 128 &&
      GITHUB_REF_RE.test(ref) &&
      !ref.startsWith("/") &&
      !ref.endsWith("/") &&
      !ref.includes("..") &&
      !ref.includes("//"),
  );
}

function assertValidRemoteSource(config: Extract<ResolvedYuujinchouRuntimeConfig, { mode: "github" }>): void {
  if (!config.repo || !config.token) {
    throw new YuujinchouError("source_unconfigured", "友人帐数据源未配置");
  }
  if (!isValidGitHubRepo(config.repo) || !isValidGitHubRef(config.ref)) {
    throw new YuujinchouError("source_invalid_config", "友人帐 GitHub 仓库或分支配置无效");
  }
}

function buildSnapshot(index: YuujinchouIndex): YuujinchouSnapshot {
  const charactersBySlug = new Map<string, YuujinchouCharacterRaw>();
  const publicCharacters: YuujinchouCharacterRaw[] = [];
  const mediaMap = new Map<string, YuujinchouMediaRecord>();

  const registerMedia = (character: YuujinchouCharacterRaw, asset: YuujinchouAsset) => {
    mediaMap.set(asset.path, {
      asset,
      ownerSlug: character.slug,
      visibility: character.visibility,
      ...(character.passwordHash ? { passwordHash: character.passwordHash } : {}),
    });
  };

  for (const character of index.characters) {
    charactersBySlug.set(character.slug, character);
    if (character.visibility === "public") {
      publicCharacters.push(character);
    }
    registerMedia(character, character.avatar);
    if (character.stage.kind === "live2d") {
      registerMedia(character, character.stage.poster);
    } else {
      registerMedia(character, character.stage.image);
    }
    for (const memory of character.memories) {
      for (const img of memory.images) {
        registerMedia(character, img);
      }
    }
  }

  publicCharacters.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
  return { index, charactersBySlug, publicCharacters, mediaMap };
}

async function readTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new YuujinchouError("invalid_schema", "friends/index.json 超过 2 MiB 上限");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new YuujinchouError("invalid_schema", "friends/index.json 超过 2 MiB 上限");
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new YuujinchouError("invalid_schema", "friends/index.json 超过 2 MiB 上限");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readLocalSnapshot(dir: string): Promise<YuujinchouSnapshot> {
  const store = getStore();
  const startGen = store.generation;
  const indexPath = path.join(/*turbopackIgnore: true*/ dir, "friends", "index.json");

  let info: { mtimeNs: bigint; size: bigint; ino: bigint };
  try {
    info = await stat(indexPath, { bigint: true });
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new YuujinchouError("local_read_failed", "无法读取本地 friends/index.json");
  }

  if (info.size > BigInt(MAX_INDEX_BYTES)) {
    if (store.generation === startGen) store.local = null;
    throw new YuujinchouError("invalid_schema", "本地 friends/index.json 超过 2 MiB 上限");
  }

  const stamp = `${indexPath}:${info.mtimeNs}:${info.size}:${info.ino}`;
  if (store.local?.stamp === stamp) return store.local.snapshot;

  let text: string;
  try {
    text = await readFile(indexPath, "utf8");
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new YuujinchouError("local_read_failed", "无法读取本地 friends/index.json");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new YuujinchouError("invalid_json", "本地 friends/index.json 不是合法 JSON");
  }

  let snapshot: YuujinchouSnapshot;
  try {
    snapshot = buildSnapshot(parseYuujinchouIndex(parsed));
  } catch (err) {
    if (store.generation === startGen) store.local = null;
    throw err;
  }

  if (store.generation === startGen) store.local = { stamp, snapshot };
  return snapshot;
}

async function readRemoteSnapshot(repo: string, ref: string, token: string): Promise<YuujinchouSnapshot> {
  const key = `${repo}@${ref}:${createHash("sha256").update(token).digest("hex").slice(0, 8)}`;
  const store = getStore();
  await syncYuujinchouSharedEpoch(store);
  const now = performance.now();
  if (store.remote && store.remote.key === key && now < store.remote.expiresAt) {
    return store.remote.snapshot;
  }
  if (store.remoteFailure && store.remoteFailure.key === key && now < store.remoteFailure.expiresAt) {
    throw new YuujinchouError(store.remoteFailure.error.code, store.remoteFailure.error.message);
  }
  if (store.inFlight && store.inFlight.key === key && store.inFlight.generation === store.generation) {
    return store.inFlight.promise;
  }

  const startGen = store.generation;
  let settled = false;
  const entry: InFlightRemote = {
    key,
    generation: startGen,
    promise: null as unknown as Promise<YuujinchouSnapshot>,
  };

  const [owner, name] = repo.split("/");

  entry.promise = (async (): Promise<YuujinchouSnapshot> => {
    try {
      const fetchedAt = performance.now();
      const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/friends/index.json?ref=${encodeURIComponent(ref)}`;
      let response: Response;
      try {
        response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github.raw+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "Yozora-Yuujinchou",
          },
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        });
      } catch {
        throw new YuujinchouError("remote_fetch_failed", "GitHub 读取 friends/index.json 失败或超时");
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        throw new YuujinchouError("remote_fetch_failed", "GitHub 返回了重定向响应");
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new YuujinchouError("remote_fetch_failed", `GitHub 读取 friends/index.json 失败 (${response.status})`);
      }

      const rawText = await readTextWithLimit(response, MAX_INDEX_BYTES);
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new YuujinchouError("invalid_json", "远端 friends/index.json 不是合法 JSON");
      }
      const snapshot = buildSnapshot(parseYuujinchouIndex(parsed));
      if (store.generation === startGen) {
        store.remote = { key, expiresAt: fetchedAt + REMOTE_CACHE_TTL_MS, snapshot };
        store.remoteFailure = null;
      }
      return snapshot;
    } catch (err) {
      const serialized = toSerializedError(err, "GitHub 读取 friends/index.json 失败");
      if (store.generation === startGen) {
        store.remoteFailure = { key, expiresAt: performance.now() + REMOTE_ERROR_COOLDOWN_MS, error: serialized };
      }
      throw new YuujinchouError(serialized.code, serialized.message);
    } finally {
      settled = true;
      if (store.inFlight === entry) store.inFlight = null;
    }
  })();

  if (!settled) store.inFlight = entry;
  return entry.promise;
}

async function readYuujinchouSnapshotWithConfig(): Promise<{
  snapshot: YuujinchouSnapshot;
  config: ResolvedYuujinchouRuntimeConfig;
}> {
  const config = await resolveYuujinchouRuntimeConfig();
  if (config.mode === "local") {
    return { snapshot: await readLocalSnapshot(config.dir), config };
  }
  assertValidRemoteSource(config);
  return {
    snapshot: await readRemoteSnapshot(config.repo, config.ref, config.token),
    config,
  };
}

function classifyError(err: unknown): { status: "unconfigured" } | { status: "error"; code: YuujinchouErrorCode } {
  const serialized = toSerializedError(err, "友人帐数据读取失败");
  if (serialized.code === "source_unconfigured") {
    return { status: "unconfigured" };
  }
  return { status: "error", code: serialized.code };
}

/** 仅返回 public 角色名册（严禁包含 locked 或 draft） */
export async function getPublicYuujinchouRoster(
  locale: Locale,
): Promise<
  | { status: "ok"; roster: YuujinchouRosterEntry[] }
  | { status: "unconfigured" }
  | { status: "error"; code: YuujinchouErrorCode }
> {
  await connection();
  try {
    const { snapshot } = await readYuujinchouSnapshotWithConfig();
    return {
      status: "ok",
      roster: snapshot.publicCharacters.map((c) => toRosterEntry(c, locale)),
    };
  } catch (err) {
    return classifyError(err);
  }
}

/** 严格匿名读取单个 public 角色（绝不读 Cookie，locked/不存在均返回 null），供 OG、Sitemap 与切人 Server Action 使用 */
export async function getPublicYuujinchouCharacter(
  slug: string,
  locale: Locale,
): Promise<YuujinchouCharacterView | null> {
  if (!SLUG_RE.test(slug)) return null;
  await connection();
  try {
    const { snapshot, config } = await readYuujinchouSnapshotWithConfig();
    const character = snapshot.charactersBySlug.get(slug);
    if (!character || character.visibility !== "public") return null;
    return toCharacterView(character, locale, { useLocalLive2d: config.mode === "local" });
  } catch {
    return null;
  }
}

/** 仅服务端单请求页面使用：按解锁 Cookie 校验 locked 状态并返回严格 5 态结果 */
export async function getYuujinchouCharacterForRequest(
  slug: string,
  locale: Locale,
): Promise<YuujinchouCharacterPageResult> {
  await connection();
  if (!SLUG_RE.test(slug)) return { status: "not_found" };

  let snapshot: YuujinchouSnapshot;
  let config: ResolvedYuujinchouRuntimeConfig;
  try {
    ({ snapshot, config } = await readYuujinchouSnapshotWithConfig());
  } catch (err) {
    return classifyError(err);
  }

  const character = snapshot.charactersBySlug.get(slug);
  if (!character) return { status: "not_found" };

  const roster = snapshot.publicCharacters.map((c) => toRosterEntry(c, locale));
  const useLocalLive2d = config.mode === "local";

  if (character.visibility === "public") {
    return {
      status: "ok",
      view: toCharacterView(character, locale, { useLocalLive2d }),
      roster,
    };
  }

  const cookieStore = await cookies();
  const cookieVal = cookieStore.get(yuujinchouCookieName(character.slug))?.value;
  if (
    character.passwordHash &&
    verifyUnlockCookie(cookieVal, character.slug, character.passwordHash)
  ) {
    return {
      status: "ok",
      view: toCharacterView(character, locale, { useLocalLive2d }),
      roster,
    };
  }

  return {
    status: "locked",
    slug: character.slug,
    ...(character.lockHint ? { lockHint: character.lockHint } : {}),
  };
}

/** 观星台首页 `/yuujinchou` 读取首位公开角色；无公开角色时返回 empty */
export async function getYuujinchouDefaultPage(
  locale: Locale,
): Promise<
  | { status: "ok"; view: YuujinchouCharacterView; roster: YuujinchouRosterEntry[] }
  | { status: "empty" }
  | { status: "unconfigured" }
  | { status: "error"; code: YuujinchouErrorCode }
> {
  await connection();
  try {
    const { snapshot, config } = await readYuujinchouSnapshotWithConfig();
    const first = snapshot.publicCharacters[0];
    if (!first) return { status: "empty" };
    return {
      status: "ok",
      view: toCharacterView(first, locale, { useLocalLive2d: config.mode === "local" }),
      roster: snapshot.publicCharacters.map((c) => toRosterEntry(c, locale)),
    };
  } catch (err) {
    return classifyError(err);
  }
}

/** 仅限解锁 Server Action 内部使用，用于校验 locked 角色口令 */
export async function lookupYuujinchouLockedForUnlock(
  slug: string,
): Promise<
  | { status: "locked"; slug: string; passwordHash: string }
  | { status: "not_found" }
  | { status: "error"; code: YuujinchouErrorCode }
> {
  if (!SLUG_RE.test(slug)) return { status: "not_found" };
  await connection();
  try {
    const { snapshot } = await readYuujinchouSnapshotWithConfig();
    const character = snapshot.charactersBySlug.get(slug);
    if (!character || character.visibility !== "locked" || !character.passwordHash) {
      return { status: "not_found" };
    }
    return { status: "locked", slug: character.slug, passwordHash: character.passwordHash };
  } catch (err) {
    const serialized = toSerializedError(err, "友人帐数据读取失败");
    return { status: "error", code: serialized.code };
  }
}

/** 供 Y04b 媒体代理读取资产记录与运行时配置 */
export async function lookupYuujinchouMediaWithConfig(
  relPath: string,
): Promise<{ media: YuujinchouMediaRecord | null; config: ResolvedYuujinchouRuntimeConfig }> {
  await connection();
  const { snapshot, config } = await readYuujinchouSnapshotWithConfig();
  return { media: snapshot.mediaMap.get(relPath) ?? null, config };
}
