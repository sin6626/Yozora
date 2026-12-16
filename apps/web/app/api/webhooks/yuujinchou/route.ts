import { createHmac, timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { invalidateYuujinchouCache, resolveYuujinchouRuntimeConfig } from "@/lib/yuujinchou-data";

const MAX_BODY_BYTES = 1024 * 1024;
const SIGNATURE_RE = /^sha256=([a-f\d]{64})$/i;

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const config = await resolveYuujinchouRuntimeConfig();
  const secret = config.webhookSecret;
  if (!secret) return json({ error: "Webhook 未配置" }, 503);

  const signature = request.headers.get("x-hub-signature-256");
  const match = signature ? SIGNATURE_RE.exec(signature) : null;
  if (!match) return json({ error: "签名无效" }, 401);

  const reader = request.body?.getReader();
  if (!reader) return json({ error: "请求体无效" }, 400);

  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return json({ error: "请求体过大" }, 413);
      }
      chunks.push(value);
    }
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  } finally {
    reader.releaseLock();
  }

  const body = Buffer.concat(chunks);
  const expected = createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(match[1], "hex");
  if (!timingSafeEqual(expected, actual)) return json({ error: "签名无效" }, 401);

  let payload: unknown;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return json({ error: "JSON 无效" }, 400);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return json({ error: "请求体必须是对象" }, 400);
  }

  const githubEvent = request.headers.get("x-github-event");
  const event = githubEvent ?? "manual";
  if (githubEvent === "ping") return json({ event, revalidated: false });
  if (githubEvent && githubEvent !== "push") return json({ event, revalidated: false });

  const targetRef = `refs/heads/${config.ref || "main"}`;
  const ref = "ref" in payload ? payload.ref : undefined;
  if (githubEvent === "push") {
    if (typeof ref !== "string") return json({ error: "push 事件缺少 ref" }, 400);
    if (ref !== targetRef) return json({ event, revalidated: false });
  } else if (typeof ref === "string" && ref !== targetRef) {
    return json({ event, revalidated: false });
  }

  try {
    invalidateYuujinchouCache();
    revalidateTag("yuujinchou", { expire: 0 });
  } catch (error) {
    unstable_rethrow(error);
    return json({ error: "缓存失效失败" }, 500);
  }
  return json({ event, revalidated: true });
}
