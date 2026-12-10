import { readFile } from "node:fs/promises";
import { join } from "node:path";

// 只给开发环境的 /debug 伴侣预览读本机 .local/companion-assets/（scripts/prepare-companion-assets.mjs 的产物，不进 git）；
// 生产环境一律 404。只认 4 张带 8 位哈希的精灵图和 manifest.json，别的名字（含路径穿越）直接 404。
const allowed = /^(?:(?:typing|idle|thinking|sleep)\.[0-9a-f]{8}\.webp|manifest\.json)$/;

export async function GET(_request: Request, ctx: { params: Promise<{ file: string }> }) {
  if (process.env.NODE_ENV === "production") return new Response("Not Found", { status: 404 });
  const { file } = await ctx.params;
  if (!allowed.test(file)) return new Response("Not Found", { status: 404 });
  try {
    const body = await readFile(join(process.cwd(), "../../.local/companion-assets", file));
    return new Response(new Uint8Array(body), {
      headers: { "Content-Type": file.endsWith(".json") ? "application/json" : "image/webp", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response("Not Found", { status: 404 });
  }
}
