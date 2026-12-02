import "server-only";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import { NotebookError, parseNotebookIndex, type NotebookImage, type NotebookIndex } from "./notebook";

export type NotebookSource =
  | { mode: "local"; dir: string }
  | { mode: "github"; repo: string; ref: string };

type CachedRemoteMedia = { stamp: string; expiresAt: number; map: ReadonlyMap<string, NotebookImage> };
type CachedLocalMedia = { stamp: string; map: ReadonlyMap<string, NotebookImage> };
type RemoteNotebookSnapshot = { index: NotebookIndex; fetchedAt: number };

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]+$/;
const GITHUB_TIMEOUT_MS = 8000;
const REMOTE_CACHE_TTL_MS = 3600 * 1000;

let remoteMediaCache: CachedRemoteMedia | null = null;
let remoteMediaInFlight: { key: string; promise: Promise<ReadonlyMap<string, NotebookImage>> } | null = null;
let localMediaCache: CachedLocalMedia | null = null;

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

function buildMediaMap(index: NotebookIndex): ReadonlyMap<string, NotebookImage> {
  const map = new Map<string, NotebookImage>();
  if (index.profile?.avatar) {
    map.set(index.profile.avatar.path, index.profile.avatar);
  }
  for (const entry of index.entries) {
    for (const image of entry.images) map.set(image.path, image);
  }
  return map;
}

async function readLocalNotebookIndex(dir: string): Promise<NotebookIndex> {
  await connection();
  const indexPath = path.join(/*turbopackIgnore: true*/ dir, "notebook", "index.json");
  let text: string;
  try {
    text = await readFile(indexPath, "utf8");
  } catch {
    throw new NotebookError("local_read_failed", "无法读取本地 notebook/index.json");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new NotebookError("invalid_json", "本地 notebook/index.json 不是合法 JSON");
  }
  return parseNotebookIndex(parsed);
}

// 令牌不作参数传入，避免被序列化进 Next 缓存键；fetchedAt 在拉取前记录以对齐 Next 缓存起算时间
async function loadRemoteNotebookSnapshot(repo: string, ref: string): Promise<RemoteNotebookSnapshot> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("notebook");
  const fetchedAt = Date.now();

  const token = process.env.KUONSHIN_GITHUB_TOKEN?.trim();
  if (!token) throw new NotebookError("source_unconfigured", "Notebook GitHub 令牌未配置");

  const url = `https://api.github.com/repos/${repo}/contents/notebook/index.json?ref=${encodeURIComponent(ref)}`;
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github.raw+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Yozora-Notebook",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new NotebookError("remote_fetch_failed", `GitHub 读取 notebook/index.json 失败 (${response.status})`);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new NotebookError("invalid_json", "远端 notebook/index.json 不是合法 JSON");
  }
  const index = parseNotebookIndex(parsed);
  remoteMediaCache = null;
  return { index, fetchedAt };
}

// 短串信标绑定 notebook 缓存标签，热路径仅解码几十字节并在进程内 O(1) 复用单例 Map
async function loadRemoteMediaStamp(repo: string, ref: string): Promise<string> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("notebook");
  await loadRemoteNotebookSnapshot(repo, ref);
  return `${repo}@${ref}:${randomUUID()}`;
}

export async function loadNotebookIndex(): Promise<NotebookIndex> {
  const source = getNotebookSource();
  if (source.mode === "local") return readLocalNotebookIndex(source.dir);
  return (await loadRemoteNotebookSnapshot(source.repo, source.ref)).index;
}

export async function loadPublishedMediaMap(): Promise<ReadonlyMap<string, NotebookImage>> {
  const source = getNotebookSource();
  if (source.mode === "local") {
    await connection();
    const indexPath = path.join(/*turbopackIgnore: true*/ source.dir, "notebook", "index.json");
    let info: { mtimeNs: bigint; size: bigint; ino: bigint };
    try {
      info = await stat(indexPath, { bigint: true });
    } catch {
      throw new NotebookError("local_read_failed", "无法读取本地 notebook/index.json");
    }
    const stamp = `${source.dir}:${info.mtimeNs}:${info.size}:${info.ino}`;
    if (localMediaCache?.stamp === stamp) return localMediaCache.map;
    const map = buildMediaMap(await readLocalNotebookIndex(source.dir));
    localMediaCache = { stamp, map };
    return map;
  }

  const stamp = await loadRemoteMediaStamp(source.repo, source.ref);
  if (remoteMediaCache !== null && remoteMediaCache.stamp === stamp && Date.now() < remoteMediaCache.expiresAt) {
    return remoteMediaCache.map;
  }
  const key = `${stamp}:${remoteMediaCache?.expiresAt ?? 0}`;
  if (remoteMediaInFlight?.key === key) return remoteMediaInFlight.promise;
  const promise = loadRemoteNotebookSnapshot(source.repo, source.ref)
    .then(({ index, fetchedAt }) => {
      const map = buildMediaMap(index);
      remoteMediaCache = { stamp, expiresAt: fetchedAt + REMOTE_CACHE_TTL_MS, map };
      return map;
    })
    .finally(() => {
      if (remoteMediaInFlight?.key === key) remoteMediaInFlight = null;
    });
  remoteMediaInFlight = { key, promise };
  return promise;
}

export async function lookupPublishedMedia(relPath: string): Promise<NotebookImage | null> {
  return (await loadPublishedMediaMap()).get(relPath) ?? null;
}
