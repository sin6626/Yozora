import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, realpath, rename, stat, unlink, utimes, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { parseYuujinchouAssetPath, type YuujinchouAsset } from "@/lib/yuujinchou";
import { verifyUnlockCookie, yuujinchouCookieName } from "@/lib/yuujinchou-auth";
import {
  lookupYuujinchouMediaWithConfig,
  type ResolvedYuujinchouRuntimeConfig,
  type YuujinchouMediaRecord,
} from "@/lib/yuujinchou-data";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const DEFAULT_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 64 * 1024;
const GITHUB_MEDIA_TIMEOUT_MS = 15_000;
const SHORT_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const PRIVATE_CACHE_CONTROL = "private, no-store";

class MediaHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type OpenFileEntry = { key: string; size: number; refs: number };
type CacheLedger = {
  inFlightBytes: number;
  activeTmpNames: Set<string>;
  openFiles: Map<string, OpenFileEntry>;
  fileGens: Map<string, number>;
  nextGen: number;
  chain: Promise<void>;
};

const ledgers = new Map<string, CacheLedger>();
const inFlightDownloads = new Map<string, Promise<void>>();

function getCacheDir(): string {
  return process.env.YUUJINCHOU_MEDIA_CACHE_DIR?.trim() || "/tmp/yuujinchou-media";
}

function getCacheMaxBytes(): number {
  const raw = Number(process.env.YUUJINCHOU_MEDIA_CACHE_MAX_BYTES);
  if (Number.isInteger(raw) && raw > 0 && raw <= DEFAULT_CACHE_MAX_BYTES) return raw;
  return DEFAULT_CACHE_MAX_BYTES;
}

function getLedger(cacheDir: string): CacheLedger {
  let ledger = ledgers.get(cacheDir);
  if (!ledger) {
    ledger = {
      inFlightBytes: 0,
      activeTmpNames: new Set(),
      openFiles: new Map(),
      fileGens: new Map(),
      nextGen: 0,
      chain: Promise.resolve(),
    };
    ledgers.set(cacheDir, ledger);
  }
  return ledger;
}

function withLedger<T>(cacheDir: string, task: (ledger: CacheLedger) => Promise<T>): Promise<T> {
  const ledger = getLedger(cacheDir);
  const run = ledger.chain.then(() => task(ledger));
  ledger.chain = run.then(() => {}, () => {});
  return run;
}

function makeFileKey(ledger: CacheLedger, fullPath: string, info: { dev?: number; ino?: number }): string {
  if (typeof info.ino === "number" && info.ino > 0) return `ino:${info.dev ?? 0}:${info.ino}`;
  let gen = ledger.fileGens.get(fullPath);
  if (gen === undefined) {
    gen = ++ledger.nextGen;
    ledger.fileGens.set(fullPath, gen);
  }
  return `path:${fullPath}@${gen}`;
}

function errorResponse(status: number, message: string, headOnly: boolean, cacheControl = PRIVATE_CACHE_CONTROL) {
  return new Response(headOnly ? null : message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function mediaHeaders(mime: string, size: number, immutable: boolean, isPrivate: boolean): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": mime,
    "Content-Length": String(size),
    "Cache-Control": isPrivate ? PRIVATE_CACHE_CONTROL : immutable ? IMMUTABLE_CACHE_CONTROL : SHORT_CACHE_CONTROL,
    "Accept-Ranges": "none",
    "X-Content-Type-Options": "nosniff",
  };
  if (isPrivate) headers.Vary = "Cookie";
  return headers;
}

async function verifyLocalHandle(fh: FileHandle, expectedHash: string, signal: AbortSignal): Promise<number> {
  const hasher = createHash("sha256");
  const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let position = 0;

  while (true) {
    if (signal.aborted) throw new MediaHttpError(499, "Client disconnected");
    const { bytesRead } = await fh.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    if (position > MAX_IMAGE_BYTES) throw new MediaHttpError(413, "Media exceeds size limit");
    hasher.update(buffer.subarray(0, bytesRead));
  }

  const digest = hasher.digest("hex");
  if (!digest.startsWith(expectedHash)) {
    throw new MediaHttpError(503, "Media hash mismatch with published index");
  }
  return position;
}

async function createVerifiedLocalSnapshot(
  localFh: FileHandle,
  expectedHash: string,
  ext: string,
  signal: AbortSignal,
): Promise<{ fh: FileHandle; size: number; release: () => Promise<void> }> {
  const cacheDir = getCacheDir();
  const maxCacheBytes = getCacheMaxBytes();
  const ledger = getLedger(cacheDir);
  const snapName = `.tmp-local-${expectedHash}-${randomUUID()}${ext}`;
  const snapPath = path.join(/*turbopackIgnore: true*/ cacheDir, snapName);
  ledger.activeTmpNames.add(snapName);

  let writeHandle: FileHandle | null = null;
  let reservedBytes = 0;
  let position = 0;
  let handedOff = false;
  const hasher = createHash("sha256");
  const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

  try {
    await mkdir(cacheDir, { recursive: true });
    writeHandle = await open(snapPath, "wx");
  } catch {
    ledger.activeTmpNames.delete(snapName);
    throw new MediaHttpError(503, "Failed to open local media snapshot");
  }

  try {
    while (true) {
      if (signal.aborted) throw new MediaHttpError(499, "Client disconnected");
      const { bytesRead } = await localFh.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      if (position > MAX_IMAGE_BYTES) throw new MediaHttpError(413, "Media exceeds size limit");
      await reserveBytesInLedger(cacheDir, maxCacheBytes, bytesRead);
      reservedBytes += bytesRead;
      hasher.update(buffer.subarray(0, bytesRead));
      let offset = 0;
      while (offset < bytesRead) {
        const result = await writeHandle.write(buffer, offset, bytesRead - offset);
        offset += result.bytesWritten;
      }
    }
    await writeHandle.close();
    writeHandle = null;

    const digest = hasher.digest("hex");
    if (!digest.startsWith(expectedHash)) {
      throw new MediaHttpError(503, "Media hash mismatch with published index");
    }

    return await withLedger(cacheDir, async (currentLedger) => {
      const snapFh = await open(snapPath, "r");
      try {
        const info = await snapFh.stat();
        if (!info.isFile() || info.size !== position) {
          await snapFh.close().catch(() => {});
          throw new MediaHttpError(503, "Local media snapshot corrupted");
        }
        const fileKey = makeFileKey(currentLedger, snapPath, info);
        const existing = currentLedger.openFiles.get(fileKey);
        if (existing) existing.refs += 1;
        else currentLedger.openFiles.set(fileKey, { key: fileKey, size: position, refs: 1 });
        currentLedger.inFlightBytes = Math.max(0, currentLedger.inFlightBytes - reservedBytes);
        reservedBytes = 0;
        currentLedger.activeTmpNames.delete(snapName);
        handedOff = true;

        let closePromise: Promise<void> | null = null;
        const release = () => {
          if (!closePromise) {
            closePromise = snapFh
              .close()
              .catch(() => {})
              .then(() => unlink(snapPath).catch(() => {}))
              .then(() =>
                withLedger(cacheDir, async (relLedger) => {
                  relLedger.fileGens.delete(snapPath);
                  const entry = relLedger.openFiles.get(fileKey);
                  if (!entry) return;
                  entry.refs -= 1;
                  if (entry.refs <= 0) relLedger.openFiles.delete(fileKey);
                }),
              );
          }
          return closePromise;
        };
        return { fh: snapFh, size: position, release };
      } catch (error) {
        await snapFh.close().catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    if (writeHandle) {
      await writeHandle.close().catch(() => {});
      writeHandle = null;
    }
    if (!handedOff) {
      await unlink(snapPath).catch(() => {});
      await withLedger(cacheDir, async (currentLedger) => {
        currentLedger.inFlightBytes = Math.max(0, currentLedger.inFlightBytes - reservedBytes);
        currentLedger.activeTmpNames.delete(snapName);
      });
      reservedBytes = 0;
    }
    if (error instanceof MediaHttpError) throw error;
    throw new MediaHttpError(503, "Failed to snapshot local media");
  }
}

function fileHandleToWebStream(
  fh: FileHandle,
  maxBytes: number,
  signal: AbortSignal,
  release: () => Promise<void>,
): ReadableStream<Uint8Array> {
  let closed = false;
  let position = 0;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const finish = () => {
    if (closed) return release();
    closed = true;
    signal.removeEventListener("abort", onAbort);
    return release();
  };

  function onAbort() {
    const ctrl = streamController;
    void finish();
    if (ctrl) {
      try {
        ctrl.error(signal.reason ?? new Error("Client disconnected"));
      } catch {}
    }
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    },
    async pull(controller) {
      if (closed) return;
      if (position >= maxBytes) {
        await finish();
        controller.close();
        return;
      }
      try {
        const chunkLen = Math.min(STREAM_CHUNK_BYTES, maxBytes - position);
        const buffer = Buffer.allocUnsafe(chunkLen);
        const { bytesRead } = await fh.read(buffer, 0, chunkLen, position);
        if (closed) return;
        if (bytesRead === 0) {
          await finish();
          controller.close();
          return;
        }
        position += bytesRead;
        controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
        if (position >= maxBytes) {
          await finish();
          controller.close();
        }
      } catch (error) {
        if (closed) return;
        await finish();
        controller.error(error);
      }
    },
    async cancel() {
      await finish();
    },
  });
}

async function reserveBytesInLedger(cacheDir: string, maxBytes: number, delta: number): Promise<void> {
  await withLedger(cacheDir, async (ledger) => {
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") names = [];
      else throw new MediaHttpError(503, "Failed to inspect media cache");
    }
    const linkedKeys = new Set<string>();
    const files: { fullPath: string; fileKey: string; size: number; mtimeMs: number; name: string }[] = [];
    let diskBytes = 0;

    for (const name of names) {
      if (ledger.activeTmpNames.has(name)) continue;
      const fullPath = path.join(/*turbopackIgnore: true*/ cacheDir, name);
      let info;
      try {
        info = await stat(fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
        throw new MediaHttpError(503, "Failed to stat cached media");
      }
      if (!info.isFile()) continue;
      const fileKey = makeFileKey(ledger, fullPath, info);
      if ((name.startsWith(".tmp") || name.endsWith(".tmp")) && !ledger.openFiles.has(fileKey)) {
        try {
          await unlink(fullPath);
          continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
        }
      }
      diskBytes += info.size;
      linkedKeys.add(fileKey);
      files.push({ fullPath, fileKey, size: info.size, mtimeMs: info.mtimeMs, name });
    }

    let orphanOpenBytes = 0;
    for (const entry of ledger.openFiles.values()) {
      if (!linkedKeys.has(entry.key)) orphanOpenBytes += entry.size;
    }

    let projected = diskBytes + orphanOpenBytes + ledger.inFlightBytes + delta;
    if (projected > maxBytes) {
      files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
      for (const file of files) {
        if (projected <= maxBytes) break;
        if (ledger.openFiles.has(file.fileKey)) continue;
        try {
          await unlink(file.fullPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") continue;
        }
        if (!ledger.openFiles.has(file.fileKey)) {
          projected -= file.size;
        }
      }
    }
    if (projected > maxBytes) {
      throw new MediaHttpError(503, "Media cache budget exhausted");
    }
    ledger.inFlightBytes += delta;
  });
}

async function releaseReservedBytes(cacheDir: string, bytes: number): Promise<void> {
  if (bytes <= 0) return;
  await withLedger(cacheDir, async (ledger) => {
    ledger.inFlightBytes = Math.max(0, ledger.inFlightBytes - bytes);
  });
}

async function downloadGitHubMediaToCache(
  repo: string,
  ref: string,
  token: string,
  relPath: string,
  expectedHash: string,
  cacheDir: string,
  cacheName: string,
  cacheFile: string,
): Promise<void> {
  if (!token) throw new MediaHttpError(503, "Yuujinchou GitHub token missing");

  const maxCacheBytes = getCacheMaxBytes();
  const [owner, name] = repo.split("/");
  const encoded = relPath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/friends/assets/${encoded}?ref=${encodeURIComponent(ref)}`;
  const upstreamAbort = new AbortController();

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.raw+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Yozora-Yuujinchou",
      },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([upstreamAbort.signal, AbortSignal.timeout(GITHUB_MEDIA_TIMEOUT_MS)]),
    });
  } catch {
    throw new MediaHttpError(502, "Upstream media fetch failed");
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new MediaHttpError(502, "Upstream media redirect rejected");
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new MediaHttpError(404, "Not Found");
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new MediaHttpError(502, "Upstream media unavailable");
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
    upstreamAbort.abort();
    await response.body.cancel().catch(() => {});
    throw new MediaHttpError(413, "Media exceeds size limit");
  }

  const ledger = getLedger(cacheDir);
  const tmpName = `.tmp-${cacheName}-${randomUUID()}`;
  const tmpFile = path.join(/*turbopackIgnore: true*/ cacheDir, tmpName);
  ledger.activeTmpNames.add(tmpName);

  let tmpHandle: FileHandle | null = null;
  let reservedBytes = 0;
  let written = 0;
  const hasher = createHash("sha256");

  try {
    await mkdir(cacheDir, { recursive: true });
    tmpHandle = await open(tmpFile, "wx");
  } catch {
    ledger.activeTmpNames.delete(tmpName);
    upstreamAbort.abort();
    await response.body.cancel().catch(() => {});
    throw new MediaHttpError(502, "Failed to open media cache file");
  }

  const reader = response.body.getReader();
  let committed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      written += value.byteLength;
      if (written > MAX_IMAGE_BYTES) {
        upstreamAbort.abort();
        await reader.cancel().catch(() => {});
        throw new MediaHttpError(413, "Media exceeds size limit");
      }
      await reserveBytesInLedger(cacheDir, maxCacheBytes, value.byteLength);
      reservedBytes += value.byteLength;
      hasher.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const result = await tmpHandle.write(value, offset, value.byteLength - offset);
        offset += result.bytesWritten;
      }
    }
    await tmpHandle.close();
    tmpHandle = null;

    const digest = hasher.digest("hex");
    if (!digest.startsWith(expectedHash)) {
      throw new MediaHttpError(503, "Media hash mismatch with published index");
    }

    await withLedger(cacheDir, async (currentLedger) => {
      await rename(tmpFile, cacheFile);
      currentLedger.fileGens.set(cacheFile, ++currentLedger.nextGen);
      currentLedger.inFlightBytes = Math.max(0, currentLedger.inFlightBytes - reservedBytes);
      reservedBytes = 0;
      committed = true;
    });
  } catch (error) {
    upstreamAbort.abort();
    await reader.cancel().catch(() => {});
    if (tmpHandle) {
      await tmpHandle.close().catch(() => {});
      tmpHandle = null;
    }
    if (!committed) {
      await unlink(tmpFile).catch(() => {});
      await releaseReservedBytes(cacheDir, reservedBytes);
      reservedBytes = 0;
    }
    if (error instanceof MediaHttpError) throw error;
    throw new MediaHttpError(502, "Failed to persist media cache");
  } finally {
    reader.releaseLock();
    ledger.activeTmpNames.delete(tmpName);
  }
}

async function openFileIfValid(filePath: string): Promise<{ fh: FileHandle; size: number; dev?: number; ino?: number } | null> {
  let fh: FileHandle;
  try {
    fh = await open(filePath, "r");
  } catch {
    return null;
  }
  try {
    const info = await fh.stat();
    if (!info.isFile() || info.size > MAX_IMAGE_BYTES) {
      await fh.close().catch(() => {});
      return null;
    }
    return { fh, size: info.size, dev: info.dev, ino: info.ino };
  } catch {
    await fh.close().catch(() => {});
    return null;
  }
}

async function openCachedRemoteMedia(
  repo: string,
  ref: string,
  token: string,
  relPath: string,
  mediaAsset: YuujinchouAsset,
  ext: string,
): Promise<{ fh: FileHandle; size: number; release: () => Promise<void> }> {
  const cacheDir = getCacheDir();
  const cacheName = `${mediaAsset.hash}${ext}`;
  const cacheFile = path.join(/*turbopackIgnore: true*/ cacheDir, cacheName);

  for (let attempt = 0; attempt < 2; attempt++) {
    const hit = await withLedger(cacheDir, async (ledger) => {
      const opened = await openFileIfValid(cacheFile);
      if (!opened) return null;
      const fileKey = makeFileKey(ledger, cacheFile, opened);
      const existing = ledger.openFiles.get(fileKey);
      if (existing) existing.refs += 1;
      else ledger.openFiles.set(fileKey, { key: fileKey, size: opened.size, refs: 1 });
      const now = new Date();
      await utimes(cacheFile, now, now).catch(() => {});
      let closePromise: Promise<void> | null = null;
      const release = () => {
        if (!closePromise) {
          closePromise = opened.fh.close().catch(() => {}).then(() => {
            const entry = ledger.openFiles.get(fileKey);
            if (!entry) return;
            entry.refs -= 1;
            if (entry.refs <= 0) ledger.openFiles.delete(fileKey);
          });
        }
        return closePromise;
      };
      return { fh: opened.fh, size: opened.size, release };
    });
    if (hit) return hit;

    const key = `${cacheDir}:${cacheName}`;
    let download = inFlightDownloads.get(key);
    if (!download) {
      download = downloadGitHubMediaToCache(repo, ref, token, relPath, mediaAsset.hash, cacheDir, cacheName, cacheFile).finally(() => {
        if (inFlightDownloads.get(key) === download) inFlightDownloads.delete(key);
      });
      inFlightDownloads.set(key, download);
    }
    await download;
  }

  throw new MediaHttpError(503, "Cached media evicted before open");
}

async function respondWithHandle(
  fh: FileHandle,
  size: number,
  mime: string,
  immutable: boolean,
  isPrivate: boolean,
  signal: AbortSignal,
  headOnly: boolean,
  release: () => Promise<void>,
): Promise<Response> {
  const headers = mediaHeaders(mime, size, immutable, isPrivate);
  if (headOnly) {
    await release();
    return new Response(null, { status: 200, headers });
  }
  return new Response(fileHandleToWebStream(fh, size, signal, release), { status: 200, headers });
}

async function handleMediaRequest(
  request: Request,
  ctx: RouteContext<"/api/yuujinchou/media/[...path]">,
  headOnly: boolean,
): Promise<Response> {
  const { path: rawSegments } = await ctx.params;
  const asset = parseYuujinchouAssetPath(rawSegments);
  if (!asset) return errorResponse(400, "Invalid media path", headOnly);

  let media: YuujinchouMediaRecord | null;
  let source: ResolvedYuujinchouRuntimeConfig;
  try {
    const resolved = await lookupYuujinchouMediaWithConfig(asset.relPath);
    media = resolved.media;
    source = resolved.config;
  } catch (error) {
    unstable_rethrow(error);
    return errorResponse(503, "Yuujinchou source unavailable", headOnly);
  }
  if (!media) return errorResponse(404, "Not Found", headOnly);

  // 归属 locked 角色的资产强验解锁 Cookie；未通过返回与不存在完全一致的 404，放行时强制 private, no-store。
  const isPrivate = media.visibility === "locked";
  if (isPrivate) {
    const cookieStore = await cookies();
    const rawCookie = cookieStore.get(yuujinchouCookieName(media.ownerSlug))?.value;
    if (!media.passwordHash || !verifyUnlockCookie(rawCookie, media.ownerSlug, media.passwordHash)) {
      return errorResponse(404, "Not Found", headOnly, PRIVATE_CACHE_CONTROL);
    }
  }

  const version = new URL(request.url).searchParams.get("v");
  const immutable = !isPrivate && version === media.asset.hash;

  if (source.mode === "local") {
    const assetsRoot = path.join(/*turbopackIgnore: true*/ source.dir, "friends", "assets");
    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = await realpath(assetsRoot);
      realTarget = await realpath(path.resolve(/*turbopackIgnore: true*/ realRoot, ...asset.relPath.split("/")));
    } catch {
      return errorResponse(404, "Not Found", headOnly);
    }
    if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
      return errorResponse(404, "Not Found", headOnly);
    }
    let fh: FileHandle;
    try {
      fh = await open(realTarget, "r");
    } catch {
      return errorResponse(404, "Not Found", headOnly);
    }
    try {
      const info = await fh.stat();
      if (!info.isFile()) return errorResponse(404, "Not Found", headOnly);
      if (info.size > MAX_IMAGE_BYTES) return errorResponse(413, "Media exceeds size limit", headOnly);
      if (headOnly) {
        const size = await verifyLocalHandle(fh, media.asset.hash, request.signal);
        return new Response(null, { status: 200, headers: mediaHeaders(asset.mime, size, immutable, isPrivate) });
      }
      const { fh: snapFh, size, release } = await createVerifiedLocalSnapshot(fh, media.asset.hash, asset.ext, request.signal);
      return await respondWithHandle(snapFh, size, asset.mime, immutable, isPrivate, request.signal, false, release);
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof MediaHttpError) return errorResponse(error.status, error.message, headOnly);
      return errorResponse(404, "Not Found", headOnly);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  try {
    const { fh, size, release } = await openCachedRemoteMedia(source.repo, source.ref, source.token, asset.relPath, media.asset, asset.ext);
    return await respondWithHandle(fh, size, asset.mime, immutable, isPrivate, request.signal, headOnly, release);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof MediaHttpError) return errorResponse(error.status, error.message, headOnly);
    return errorResponse(502, "Upstream media unavailable", headOnly);
  }
}

export function GET(request: Request, ctx: RouteContext<"/api/yuujinchou/media/[...path]">) {
  return handleMediaRequest(request, ctx, false);
}

export function HEAD(request: Request, ctx: RouteContext<"/api/yuujinchou/media/[...path]">) {
  return handleMediaRequest(request, ctx, true);
}
