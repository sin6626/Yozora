import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cacheLife, cacheTag } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import {
  NotebookError,
  parseNotebookIndex,
  parseNotebookQuery,
  type NotebookErrorCode,
  type NotebookImage,
  type NotebookIndex,
} from "./notebook";

export type ResolvedNotebookRuntimeConfig =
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

type CoreNotebookConfigRaw = {
  repo: string;
  ref: string;
  token: string;
  webhookSecret: string;
  updatedAt: string;
};

type NotebookSnapshot = {
  index: NotebookIndex;
  entryIds: ReadonlySet<string>;
  mediaMap: ReadonlyMap<string, NotebookImage>;
};

type SerializedNotebookError = { code: NotebookErrorCode; message: string };
type LocalSnapshotCache = { stamp: string; snapshot: NotebookSnapshot };
type RemoteSnapshotCache = { key: string; expiresAt: number; snapshot: NotebookSnapshot };
type RemoteFailureCache = { key: string; expiresAt: number; error: SerializedNotebookError };
type InFlightRemote = { key: string; generation: number; promise: Promise<NotebookSnapshot> };
type CoreConfigCache = { value: CoreNotebookConfigRaw; expiresAt: number };
type CoreConfigFailureCache = { expiresAt: number };
type InFlightCoreConfig = { generation: number; promise: Promise<CoreNotebookConfigRaw | null> };

type NotebookGlobalStore = {
  generation: number;
  lastSharedEpoch: string | null;
  local: LocalSnapshotCache | null;
  remote: RemoteSnapshotCache | null;
  remoteFailure: RemoteFailureCache | null;
  inFlight: InFlightRemote | null;
  tokenSecret?: Buffer;

  configGeneration: number;
  coreConfigCache: CoreConfigCache | null;
  coreConfigFailure: CoreConfigFailureCache | null;
  lastKnownCoreConfig: CoreNotebookConfigRaw | null;
  inFlightCoreConfig: InFlightCoreConfig | null;
};

export const NOTEBOOK_PROXY_FAILURE_HEADER = "x-yozora-notebook-proxy-token";
const STORE_KEY = Symbol.for("yozora.notebook.store");
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]+$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const GITHUB_TIMEOUT_MS = 5000;
const REMOTE_CACHE_TTL_MS = 3600 * 1000;
const REMOTE_ERROR_COOLDOWN_MS = 3000;
const REQUEST_FAILURE_TTL_MS = 30_000;
const CORE_CONFIG_TIMEOUT_MS = 2500;
const CORE_CONFIG_CACHE_TTL_MS = 60_000;
const CORE_CONFIG_ERROR_COOLDOWN_MS = 5000;
// 与 Core YozoraInternalGuard.MIN_INTERNAL_KEY_LENGTH 保持一致：不足 32 字符不发必败 403 请求
const MIN_INTERNAL_KEY_LENGTH = 32;
const VALID_ERROR_CODES: ReadonlySet<NotebookErrorCode> = new Set([
  "source_unconfigured",
  "source_invalid_config",
  "local_read_failed",
  "remote_fetch_failed",
  "invalid_json",
  "invalid_schema",
  "unknown",
]);
const EXPIRES_RE = /^\d{1,15}$/;
const HMAC_HEX_RE = /^[a-f0-9]{64}$/;

// Proxy、Route Handler 与 App Page RSC 在 Next.js standalone 下可能位于不同 compiled chunk，
// 通过 globalThis[Symbol.for(...)] 共享唯一进程内数据源、运行时配置缓存、失效代际与无状态 HMAC 密钥，
// 杜绝缓存分裂、双重超时与并发令牌淘汰；所有新增字段均以 ??= 补默认，兼容长跑 next dev HMR。
function getStore(): NotebookGlobalStore {
  const g = globalThis as Record<PropertyKey, unknown>;
  let store = g[STORE_KEY] as Partial<NotebookGlobalStore> | undefined;
  if (!store) {
    store = {
      generation: 0,
      lastSharedEpoch: null,
      local: null,
      remote: null,
      remoteFailure: null,
      inFlight: null,
      tokenSecret: undefined,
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
  return store as NotebookGlobalStore;
}

function getTokenSecret(store: NotebookGlobalStore): Buffer {
  if (!store.tokenSecret) store.tokenSecret = randomBytes(32);
  return store.tokenSecret;
}

function toSerializedError(err: unknown, fallbackMessage: string): SerializedNotebookError {
  if (err instanceof NotebookError) return { code: err.code, message: err.message };
  if (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string") {
    const rawCode = (err as { code: string }).code;
    const code: NotebookErrorCode = VALID_ERROR_CODES.has(rawCode as NotebookErrorCode)
      ? (rawCode as NotebookErrorCode)
      : "remote_fetch_failed";
    return {
      code,
      message: "message" in err && typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : fallbackMessage,
    };
  }
  return { code: "remote_fetch_failed", message: fallbackMessage };
}

function signNotebookProxyFailureToken(code: NotebookErrorCode): string {
  const expiresAtPerfMs = Math.floor(performance.now()) + REQUEST_FAILURE_TTL_MS;
  const payload = `${code}:${expiresAtPerfMs}`;
  const sig = createHmac("sha256", getTokenSecret(getStore())).update(payload).digest("hex");
  return `${payload}:${sig}`;
}

export function verifyNotebookProxyFailureToken(token: string | null | undefined): NotebookError | null {
  if (!token || token.length > 160) return null;
  const parts = token.split(":");
  if (parts.length !== 3) return null;
  const [code, expRaw, sigHex] = parts;
  if (!VALID_ERROR_CODES.has(code as NotebookErrorCode) || !EXPIRES_RE.test(expRaw) || !HMAC_HEX_RE.test(sigHex)) {
    return null;
  }
  const expiresAtPerfMs = Number(expRaw);
  if (!Number.isSafeInteger(expiresAtPerfMs)) return null;
  const expected = createHmac("sha256", getTokenSecret(getStore())).update(`${code}:${expRaw}`).digest();
  const actual = Buffer.from(sigHex, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (performance.now() > expiresAtPerfMs) return null;
  return new NotebookError(code as NotebookErrorCode, "Notebook 数据读取失败");
}

export function invalidateNotebookCache(): void {
  const store = getStore();
  store.generation += 1;
  store.lastSharedEpoch = null;
  store.local = null;
  store.remote = null;
  store.remoteFailure = null;
  store.inFlight = null;
}

export function invalidateNotebookConfigAndCache(): void {
  const store = getStore();
  store.configGeneration += 1;
  store.coreConfigCache = null;
  store.coreConfigFailure = null;
  store.lastKnownCoreConfig = null;
  store.inFlightCoreConfig = null;
  invalidateNotebookCache();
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

function parseCoreNotebookConfig(raw: unknown): CoreNotebookConfigRaw | null {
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

// 跨副本共享失效代际令牌：绑定到 Next.js `"use cache"` + `cacheTag("notebook")`。
// 将本进程 generation 与跨副本观测到的 lastSharedEpoch 解耦：
// - 本副本 Webhook 清理时重置 lastSharedEpoch = null，之后首个 RSC 仅把新 epoch 记为基线而绝不自驱逐；
// - 无 Next cache 上下文（如 proxy.ts / 离线脚本）仅检本进程 generation，绝不改写 lastSharedEpoch；
// - 远端副本观测到 E1 -> E2 时，先清配置与快照并递增代际再记录 E2；若等待期间本进程已被本地失效，丢弃晚到的旧 epoch。
async function cachedNotebookSharedEpoch(): Promise<string> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 3600, expire: 3600 });
  cacheTag("notebook");
  return `${Date.now()}:${randomBytes(6).toString("hex")}`;
}

async function syncNotebookSharedEpoch(store: NotebookGlobalStore): Promise<void> {
  const genBefore = store.generation;
  const cfgGenBefore = store.configGeneration;
  let shared: string;
  try {
    shared = await cachedNotebookSharedEpoch();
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
    invalidateNotebookConfigAndCache();
    store.lastSharedEpoch = shared;
  }
}

function getCoreInternalKey(): string | null {
  const key = process.env.YOZORA_INTERNAL_KEY?.trim();
  return key && key.length >= MIN_INTERNAL_KEY_LENGTH ? key : null;
}

async function fetchCoreNotebookConfig(): Promise<CoreNotebookConfigRaw | null> {
  const internalBase = getCoreInternalConfigBaseUrl();
  const internalKey = getCoreInternalKey();
  if (!internalBase || !internalKey) return null;

  const store = getStore();
  await syncNotebookSharedEpoch(store);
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
    promise: null as unknown as Promise<CoreNotebookConfigRaw | null>,
  };

  entry.promise = (async (): Promise<CoreNotebookConfigRaw | null> => {
    try {
      const fetchedAt = performance.now();
      const response = await fetch(`${internalBase}/internal/notebook-config`, {
        headers: { "x-yozora-internal-key": internalKey },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(CORE_CONFIG_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`status_${response.status}`);
      }
      const parsed = parseCoreNotebookConfig(await response.json());
      if (!parsed) {
        throw new Error("invalid_payload");
      }
      if (store.configGeneration === startGen) {
        store.coreConfigCache = {
          value: parsed,
          expiresAt: fetchedAt + CORE_CONFIG_CACHE_TTL_MS,
        };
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
      console.warn(`[notebook] failed to fetch runtime config from Core (reason=${reason})`);
      if (store.configGeneration === startGen) {
        store.coreConfigFailure = {
          expiresAt: performance.now() + CORE_CONFIG_ERROR_COOLDOWN_MS,
        };
      }
      return store.lastKnownCoreConfig;
    } finally {
      settled = true;
      if (store.inFlightCoreConfig === entry) {
        store.inFlightCoreConfig = null;
      }
    }
  })();

  if (!settled) store.inFlightCoreConfig = entry;
  return entry.promise;
}

export async function resolveNotebookRuntimeConfig(): Promise<ResolvedNotebookRuntimeConfig> {
  const localDir = process.env.KUONSHIN_LOCAL_DIR?.trim();
  if (localDir) {
    // 本地开发 / E2E 最高优先级：ref 与 webhookSecret 仅读环境变量，彻底零 Core 请求
    return {
      mode: "local",
      dir: path.resolve(localDir),
      ref: process.env.KUONSHIN_GITHUB_REF?.trim() || "main",
      webhookSecret: process.env.NOTEBOOK_WEBHOOK_SECRET?.trim() || "",
    };
  }

  const core = await fetchCoreNotebookConfig();
  const repo = core?.repo || process.env.KUONSHIN_GITHUB_REPO?.trim() || "";
  const ref = core?.ref || process.env.KUONSHIN_GITHUB_REF?.trim() || "main";
  const token = core?.token || process.env.KUONSHIN_GITHUB_TOKEN?.trim() || "";
  const webhookSecret = core?.webhookSecret || process.env.NOTEBOOK_WEBHOOK_SECRET?.trim() || "";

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

function assertValidRemoteSource(config: Extract<ResolvedNotebookRuntimeConfig, { mode: "github" }>): void {
  if (!config.repo || !config.token) {
    throw new NotebookError("source_unconfigured", "Notebook 数据源未配置");
  }
  if (!isValidGitHubRepo(config.repo) || !isValidGitHubRef(config.ref)) {
    throw new NotebookError("source_invalid_config", "Notebook GitHub 仓库或分支配置无效");
  }
}

function buildSnapshot(index: NotebookIndex): NotebookSnapshot {
  const entryIds = new Set<string>();
  const mediaMap = new Map<string, NotebookImage>();
  if (index.profile?.avatar) {
    mediaMap.set(index.profile.avatar.path, index.profile.avatar);
  }
  for (const entry of index.entries) {
    entryIds.add(entry.id);
    for (const image of entry.images) mediaMap.set(image.path, image);
  }
  return { index, entryIds, mediaMap };
}

async function readLocalSnapshot(dir: string): Promise<NotebookSnapshot> {
  const store = getStore();
  const startGen = store.generation;
  const indexPath = path.join(/*turbopackIgnore: true*/ dir, "notebook", "index.json");

  let info: { mtimeNs: bigint; size: bigint; ino: bigint };
  try {
    info = await stat(indexPath, { bigint: true });
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new NotebookError("local_read_failed", "无法读取本地 notebook/index.json");
  }

  const stamp = `${indexPath}:${info.mtimeNs}:${info.size}:${info.ino}`;
  if (store.local?.stamp === stamp) return store.local.snapshot;

  let text: string;
  try {
    text = await readFile(indexPath, "utf8");
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new NotebookError("local_read_failed", "无法读取本地 notebook/index.json");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (store.generation === startGen) store.local = null;
    throw new NotebookError("invalid_json", "本地 notebook/index.json 不是合法 JSON");
  }

  let snapshot: NotebookSnapshot;
  try {
    snapshot = buildSnapshot(parseNotebookIndex(parsed));
  } catch (err) {
    if (store.generation === startGen) store.local = null;
    throw err;
  }

  if (store.generation === startGen) store.local = { stamp, snapshot };
  return snapshot;
}

async function readRemoteSnapshot(repo: string, ref: string, token: string): Promise<NotebookSnapshot> {
  const key = `${repo}@${ref}:${createHash("sha256").update(token).digest("hex").slice(0, 8)}`;
  const store = getStore();
  await syncNotebookSharedEpoch(store);
  const now = performance.now();
  if (store.remote && store.remote.key === key && now < store.remote.expiresAt) {
    return store.remote.snapshot;
  }
  if (store.remoteFailure && store.remoteFailure.key === key && now < store.remoteFailure.expiresAt) {
    throw new NotebookError(store.remoteFailure.error.code, store.remoteFailure.error.message);
  }
  if (store.inFlight && store.inFlight.key === key && store.inFlight.generation === store.generation) {
    return store.inFlight.promise;
  }

  const startGen = store.generation;
  let settled = false;
  const entry: InFlightRemote = {
    key,
    generation: startGen,
    promise: null as unknown as Promise<NotebookSnapshot>,
  };

  const [owner, name] = repo.split("/");

  entry.promise = (async (): Promise<NotebookSnapshot> => {
    try {
      const fetchedAt = performance.now();
      const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/notebook/index.json?ref=${encodeURIComponent(ref)}`;
      let response: Response;
      try {
        response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github.raw+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "Yozora-Notebook",
          },
          cache: "no-store",
          signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        });
      } catch {
        throw new NotebookError("remote_fetch_failed", "GitHub 读取 notebook/index.json 失败或超时");
      }
      if (!response.ok) {
        throw new NotebookError("remote_fetch_failed", `GitHub 读取 notebook/index.json 失败 (${response.status})`);
      }
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new NotebookError("invalid_json", "远端 notebook/index.json 不是合法 JSON");
      }
      const snapshot = buildSnapshot(parseNotebookIndex(parsed));
      if (store.generation === startGen) {
        store.remote = { key, expiresAt: fetchedAt + REMOTE_CACHE_TTL_MS, snapshot };
        store.remoteFailure = null;
      }
      return snapshot;
    } catch (err) {
      const serialized = toSerializedError(err, "GitHub 读取 notebook/index.json 失败");
      if (store.generation === startGen) {
        store.remoteFailure = { key, expiresAt: performance.now() + REMOTE_ERROR_COOLDOWN_MS, error: serialized };
      }
      throw new NotebookError(serialized.code, serialized.message);
    } finally {
      settled = true;
      if (store.inFlight === entry) store.inFlight = null;
    }
  })();

  if (!settled) store.inFlight = entry;
  return entry.promise;
}

async function readNotebookSnapshotWithConfig(): Promise<{
  snapshot: NotebookSnapshot;
  config: ResolvedNotebookRuntimeConfig;
}> {
  const config = await resolveNotebookRuntimeConfig();
  if (config.mode === "local") {
    return { snapshot: await readLocalSnapshot(config.dir), config };
  }
  assertValidRemoteSource(config);
  return {
    snapshot: await readRemoteSnapshot(config.repo, config.ref, config.token),
    config,
  };
}

export async function loadNotebookIndex(): Promise<NotebookIndex> {
  await connection();
  return (await readNotebookSnapshotWithConfig()).snapshot.index;
}

export type NotebookLoadState =
  | { status: "ok"; index: NotebookIndex }
  | { status: "unconfigured" }
  | { status: "error"; code: NotebookErrorCode };

function hasEnvNotebookRemoteConfig(): boolean {
  const repo = process.env.KUONSHIN_GITHUB_REPO?.trim() || "";
  const token = process.env.KUONSHIN_GITHUB_TOKEN?.trim() || "";
  return Boolean(repo && token);
}

function hasFallbackNotebookConfig(): boolean {
  const lastKnown = getStore().lastKnownCoreConfig;
  const repo = lastKnown?.repo || process.env.KUONSHIN_GITHUB_REPO?.trim() || "";
  const token = lastKnown?.token || process.env.KUONSHIN_GITHUB_TOKEN?.trim() || "";
  return Boolean(repo && token);
}

// 专用于预渲染外壳 / generateMetadata / 导航 / 搜索 / sitemap 的脱敏布尔探测：
// - 绑定 cacheLife({ stale: 300, revalidate: 3600, expire: 3600 }) 与 cacheTag("notebook")，满足 Next.js 16 PPR 静态外壳要求；
// - 严禁返回或序列化 /internal/notebook-config 中的明文 token / webhookSecret，仅返回脱敏布尔值；
// - 短密钥（< 32）前置跳过，401/403/404 与 next build 阶段不可达优雅降级到环境变量判断（不炸构建）；
// - 运行期瞬时 5xx/超时照常抛错，绝不把临时故障缓存 1 小时成「未配置」。
export async function cachedCoreNotebookConfigured(): Promise<boolean> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("notebook");
  const internalBase = getCoreInternalConfigBaseUrl();
  const internalKey = getCoreInternalKey();
  if (!internalBase || !internalKey) return hasEnvNotebookRemoteConfig();
  const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";
  let response: Response;
  try {
    response = await fetch(`${internalBase}/internal/notebook-config`, {
      headers: { "x-yozora-internal-key": internalKey },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(CORE_CONFIG_TIMEOUT_MS),
    });
  } catch (error) {
    unstable_rethrow(error);
    if (isBuildPhase) return hasEnvNotebookRemoteConfig();
    throw error;
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    return hasEnvNotebookRemoteConfig();
  }
  if (!response.ok) {
    if (isBuildPhase) return hasEnvNotebookRemoteConfig();
    throw new Error(`status_${response.status}`);
  }
  let parsed: CoreNotebookConfigRaw | null;
  try {
    parsed = parseCoreNotebookConfig(await response.json());
  } catch (error) {
    unstable_rethrow(error);
    if (isBuildPhase) return hasEnvNotebookRemoteConfig();
    throw error;
  }
  if (!parsed) {
    if (isBuildPhase) return hasEnvNotebookRemoteConfig();
    throw new Error("invalid_payload");
  }
  const repo = parsed.repo || process.env.KUONSHIN_GITHUB_REPO?.trim() || "";
  const token = parsed.token || process.env.KUONSHIN_GITHUB_TOKEN?.trim() || "";
  return Boolean(repo && token);
}

// 轻量判断小本子是否已配置（本地目录、环境变量或内网 Core 脱敏布尔缓存），
// 供导航、搜索、站点地图与 notebook/page.tsx generateMetadata 隐藏未启用入口（冷启动零 randomBytes）。
export async function isNotebookConfigured(): Promise<boolean> {
  if (process.env.KUONSHIN_LOCAL_DIR?.trim()) return true;
  if (hasEnvNotebookRemoteConfig()) return true;

  const internalBase = getCoreInternalConfigBaseUrl();
  const internalKey = getCoreInternalKey();
  if (!internalBase || !internalKey) return false;

  try {
    return await cachedCoreNotebookConfigured();
  } catch (error) {
    unstable_rethrow(error);
    return hasFallbackNotebookConfig();
  }
}

export async function loadNotebookState(): Promise<NotebookLoadState> {
  try {
    const index = await loadNotebookIndex();
    return { status: "ok", index };
  } catch (error) {
    const code = toSerializedError(error, "Notebook 数据读取失败").code;
    if (code === "source_unconfigured") return { status: "unconfigured" };
    return { status: "error", code };
  }
}

export async function loadPublishedMediaMap(): Promise<ReadonlyMap<string, NotebookImage>> {
  await connection();
  return (await readNotebookSnapshotWithConfig()).snapshot.mediaMap;
}

export async function lookupPublishedMedia(relPath: string): Promise<NotebookImage | null> {
  return (await loadPublishedMediaMap()).get(relPath) ?? null;
}

export async function lookupPublishedMediaWithConfig(
  relPath: string,
): Promise<{ media: NotebookImage | null; config: ResolvedNotebookRuntimeConfig }> {
  await connection();
  const { snapshot, config } = await readNotebookSnapshotWithConfig();
  return { media: snapshot.mediaMap.get(relPath) ?? null, config };
}

async function evaluateNotebookProxyRequest(
  searchParams: URLSearchParams,
  recordFailure: boolean,
): Promise<{ notFound: boolean; failureToken?: string }> {
  const parsed = parseNotebookQuery(searchParams);
  if (!parsed) return { notFound: true };
  if (!parsed.id) return { notFound: false };

  try {
    return { notFound: !(await readNotebookSnapshotWithConfig()).snapshot.entryIds.has(parsed.id) };
  } catch (err) {
    if (!recordFailure) return { notFound: false };
    const serialized = toSerializedError(err, "Notebook 数据读取失败");
    if (serialized.code === "source_unconfigured") {
      return { notFound: false };
    }
    return { notFound: false, failureToken: signNotebookProxyFailureToken(serialized.code) };
  }
}

// 供 Next 16 proxy.ts 在 PPR 壳发流前拦截 /notebook?id= 写错或不存在的条目，并在读取失败时透传同请求一次性失败凭据
export async function checkNotebookProxyRequest(
  searchParams: URLSearchParams,
): Promise<{ notFound: boolean; failureToken?: string }> {
  return evaluateNotebookProxyRequest(searchParams, true);
}

export async function shouldNotFoundNotebookRequest(searchParams: URLSearchParams): Promise<boolean> {
  return (await evaluateNotebookProxyRequest(searchParams, false)).notFound;
}
