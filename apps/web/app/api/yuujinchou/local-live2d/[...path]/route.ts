import { open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { unstable_rethrow } from "next/navigation";

const MAX_LIVE2D_ASSET_BYTES = 5 * 1024 * 1024;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ALLOWED_EXT_MIME = new Map<string, string>([
  [".json", "application/json; charset=utf-8"],
  [".webp", "image/webp"],
]);

function errorResponse(status: number, message: string, headOnly: boolean) {
  return new Response(headOnly ? null : message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function parseLocalLive2dPath(segments: string[] | undefined): { segments: string[]; mime: string } | null {
  if (!Array.isArray(segments) || segments.length === 0 || segments.length > 6) return null;
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.includes("..") || !SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = last.slice(dot).toLowerCase();
  const mime = ALLOWED_EXT_MIME.get(ext);
  if (!mime) return null;
  return { segments, mime };
}

async function handleLocalLive2d(
  _request: Request,
  ctx: RouteContext<"/api/yuujinchou/local-live2d/[...path]">,
  headOnly: boolean,
): Promise<Response> {
  // 生产 / GitHub 模式（未设 SHIN_FRIENDS_LOCAL_DIR）一律返回 404
  const localDir = process.env.SHIN_FRIENDS_LOCAL_DIR?.trim();
  if (!localDir) return errorResponse(404, "Not Found", headOnly);

  const { path: rawSegments } = await ctx.params;
  const parsed = parseLocalLive2dPath(rawSegments);
  if (!parsed) return errorResponse(400, "Invalid local live2d path", headOnly);

  const rootDir = path.join(/*turbopackIgnore: true*/ path.resolve(localDir), ".local-live2d");
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = await realpath(rootDir);
    realTarget = await realpath(path.resolve(/*turbopackIgnore: true*/ realRoot, ...parsed.segments));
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
    if (info.size > MAX_LIVE2D_ASSET_BYTES) return errorResponse(413, "Asset exceeds size limit", headOnly);
    const headers = {
      "Content-Type": parsed.mime,
      "Content-Length": String(info.size),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (headOnly) return new Response(null, { status: 200, headers });
    const bytes = await fh.readFile();
    return new Response(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), { status: 200, headers });
  } catch (error) {
    unstable_rethrow(error);
    return errorResponse(404, "Not Found", headOnly);
  } finally {
    await fh.close().catch(() => {});
  }
}

export function GET(request: Request, ctx: RouteContext<"/api/yuujinchou/local-live2d/[...path]">) {
  return handleLocalLive2d(request, ctx, false);
}

export function HEAD(request: Request, ctx: RouteContext<"/api/yuujinchou/local-live2d/[...path]">) {
  return handleLocalLive2d(request, ctx, true);
}
