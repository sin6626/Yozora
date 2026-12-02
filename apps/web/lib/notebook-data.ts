import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { connection } from "next/server";
import {
  NOTEBOOK_PAGE_SIZE,
  NotebookError,
  paginateNotebookEntries,
  parseNotebookIndex,
  parseNotebookStrictQuery,
  type NotebookErrorCode,
  type NotebookImage,
  type NotebookIndex,
} from "./notebook";

export type NotebookSource =
  | { mode: "local"; dir: string }
  | { mode: "github"; repo: string; ref: string };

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

type NotebookGlobalStore = {
  generation: number;
  local: LocalSnapshotCache | null;
  remote: RemoteSnapshotCache | null;
  remoteFailure: RemoteFailureCache | null;
  inFlight: InFlightRemote | null;
  tokenSecret?: Buffer;
};

export const NOTEBOOK_PROXY_FAILURE_HEADER = "x-yozora-notebook-proxy-token";
const STORE_KEY = Symbol.for("yozora.notebook.store");
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]+$/;
const GITHUB_TIMEOUT_MS = 5000;
const REMOTE_CACHE_TTL_MS = 3600 * 1000;
const REMOTE_ERROR_COOLDOWN_MS = 3000;
const REQUEST_FAILURE_TTL_MS = 30_000;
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
// 通过 globalThis[Symbol.for(...)] 共享唯一进程内数据源、失效代际与无状态 HMAC 密钥，杜绝缓存分裂、双重超时与并发令牌淘汰。
function getStore(): NotebookGlobalStore {
  const g = globalThis as Record<PropertyKey, unknown>;
  let store = g[STORE_KEY] as NotebookGlobalStore | undefined;
  if (!store) {
    store = {
      generation: 0,
      local: null,
      remote: null,
      remoteFailure: null,
      inFlight: null,
      tokenSecret: randomBytes(32),
    };
    g[STORE_KEY] = store;
  }
  return store;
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
  store.local = null;
  store.remote = null;
  store.remoteFailure = null;
  store.inFlight = null;
}

export function getNotebookSource(): NotebookSource {
  const localDir = process.env.KUONSHIN_LOCAL_DIR?.trim();
  if (localDir) return { mode: "local", dir: path.resolve(localDir) };

  const repo = process.env.KUONSHIN_GITHUB_REPO?.trim();
  const ref = process.env.KUONSHIN_GITHUB_REF?.trim() || "main";
  const token = process.env.KUONSHIN_GITHUB_TOKEN?.trim();
  if (!repo || !token) throw new NotebookError("source_unconfigured", "Notebook 数据源未配置");
  if (!GITHUB_REPO_RE.test(repo) || !GITHUB_REF_RE.test(ref) || ref.includes("..")) {
    throw new NotebookError("source_invalid_config", "Notebook GitHub 仓库或分支配置无效");
  }
  return { mode: "github", repo, ref };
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

async function readRemoteSnapshot(repo: string, ref: string): Promise<NotebookSnapshot> {
  const token = process.env.KUONSHIN_GITHUB_TOKEN?.trim();
  if (!token) throw new NotebookError("source_unconfigured", "Notebook GitHub 令牌未配置");

  const key = `${repo}@${ref}:${createHash("sha256").update(token).digest("hex").slice(0, 8)}`;
  const store = getStore();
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

  entry.promise = (async (): Promise<NotebookSnapshot> => {
    try {
      const fetchedAt = performance.now();
      const url = `https://api.github.com/repos/${repo}/contents/notebook/index.json?ref=${encodeURIComponent(ref)}`;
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

async function readNotebookSnapshot(): Promise<NotebookSnapshot> {
  const source = getNotebookSource();
  return source.mode === "local"
    ? readLocalSnapshot(source.dir)
    : readRemoteSnapshot(source.repo, source.ref);
}

export async function loadNotebookIndex(): Promise<NotebookIndex> {
  await connection();
  return (await readNotebookSnapshot()).index;
}

export async function loadPublishedMediaMap(): Promise<ReadonlyMap<string, NotebookImage>> {
  await connection();
  return (await readNotebookSnapshot()).mediaMap;
}

export async function lookupPublishedMedia(relPath: string): Promise<NotebookImage | null> {
  return (await loadPublishedMediaMap()).get(relPath) ?? null;
}

async function evaluateNotebookProxyRequest(
  searchParams: URLSearchParams,
  recordFailure: boolean,
): Promise<{ notFound: boolean; failureToken?: string }> {
  if ([...searchParams.keys()].length === 0) return { notFound: false };
  const parsed = parseNotebookStrictQuery(searchParams);
  if (!parsed) return { notFound: true };
  if (!parsed.id && parsed.page === 1) return { notFound: false };

  try {
    const { index, entryIds } = await readNotebookSnapshot();
    if (parsed.id) return { notFound: !entryIds.has(parsed.id) };
    const { pagination } = paginateNotebookEntries(index.entries, {
      page: parsed.page,
      size: NOTEBOOK_PAGE_SIZE,
      tag: parsed.tag,
      view: parsed.view,
      day: parsed.day,
    });
    return { notFound: parsed.page > pagination.totalPage };
  } catch (err) {
    if (!recordFailure) return { notFound: false };
    const serialized = toSerializedError(err, "Notebook 数据读取失败");
    return { notFound: false, failureToken: signNotebookProxyFailureToken(serialized.code) };
  }
}

// 供 Next 16 proxy.ts 在 PPR 壳发流前拦截非法/超界/不存在条目的 /notebook 查询参数，并在读取失败时透传同请求一次性失败凭据
export async function checkNotebookProxyRequest(
  searchParams: URLSearchParams,
): Promise<{ notFound: boolean; failureToken?: string }> {
  return evaluateNotebookProxyRequest(searchParams, true);
}

export async function shouldNotFoundNotebookRequest(searchParams: URLSearchParams): Promise<boolean> {
  return (await evaluateNotebookProxyRequest(searchParams, false)).notFound;
}
