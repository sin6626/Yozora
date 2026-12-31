import { createHmac, timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { invalidateProxyLocalesCache } from "../../../../lib/i18n/config";
import { invalidateNotebookConfigAndCache } from "../../../../lib/notebook-data";
import { invalidateYuujinchouConfigAndCache } from "../../../../lib/yuujinchou-data";
import { allTags, eventTags, idlessEvents } from "../../../../lib/webhook-events";

const maxBodyBytes = 4 * 1024 * 1024;

function revalidate(event: string, tags: readonly string[]) {
  try {
    for (const tag of tags) revalidateTag(tag, { expire: 0 });
  } catch (error) {
    unstable_rethrow(error);
    return Response.json({ error: "缓存失效失败" }, { status: 500 });
  }
  return Response.json({ event, revalidated: true });
}

export async function POST(request: Request) {
  const secret = process.env.MIX_SPACE_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Webhook 未配置" }, { status: 503 });

  const signature = request.headers.get("x-webhook-signature256");
  if (!signature || !/^[a-f\d]{64}$/i.test(signature)) {
    return Response.json({ error: "签名无效" }, { status: 401 });
  }

  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "请求体无效" }, { status: 400 });
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        return Response.json({ error: "请求体过大" }, { status: 413 });
      }
      chunks.push(value);
    }
  } catch {
    return Response.json({ error: "请求体读取失败" }, { status: 400 });
  } finally {
    reader.releaseLock();
  }

  const body = Buffer.concat(chunks);
  const expected = createHmac("sha256", secret).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    return Response.json({ error: "签名无效" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return Response.json({ error: "JSON 无效" }, { status: 400 });
  }
  const event = request.headers.get("x-webhook-event");
  if (event === "CONTENT_REFRESH") {
    invalidateNotebookConfigAndCache();
    invalidateYuujinchouConfigAndCache();
    invalidateProxyLocalesCache();
    return revalidate(event, allTags);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return Response.json({ error: "请求体必须是对象" }, { status: 400 });
  }
  if (event === "health_check") return Response.json({ event, revalidated: false });
  const tags = event ? eventTags.get(event) : undefined;
  if (!event || !tags) {
    return Response.json({ error: "不支持的事件" }, { status: 400 });
  }
  const objectIdRe = /^[a-f\d]{24}$/i;
  const isValidObjectId = (value: unknown): value is string =>
    typeof value === "string" && objectIdRe.test(value);
  const batchEvents = new Set(["PAGE_UPDATE", "NOTE_UPDATE"]);
  const id = "id" in payload ? payload.id : "_id" in payload ? payload._id : undefined;
  const ids = "ids" in payload ? payload.ids : undefined;
  const hasValidSingleId = isValidObjectId(id);
  const hasValidBatchIds =
    batchEvents.has(event) &&
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.every(isValidObjectId);
  if (!idlessEvents.has(event) && !hasValidSingleId && !hasValidBatchIds) {
    return Response.json({ error: "内容 ID 无效" }, { status: 400 });
  }
  if (event === "OPTION_UPDATE" && "key" in payload && payload.key === "notebookOptions") {
    invalidateNotebookConfigAndCache();
    return revalidate(event, ["notebook"]);
  }
  if (event === "OPTION_UPDATE" && "key" in payload && payload.key === "yuujinchouOptions") {
    invalidateYuujinchouConfigAndCache();
    return revalidate(event, ["yuujinchou"]);
  }
  if (event === "OPTION_UPDATE" || event === "I18N_UPDATE") {
    invalidateProxyLocalesCache();
  }
  // 原文修改或删除时同步失效对应文档的 AI 摘要与译文标签（blog:ai:<id>），避免旧摘要滞留 1 小时。
  const aiContentMutationEvents = new Set([
    "POST_UPDATE",
    "POST_DELETE",
    "NOTE_UPDATE",
    "NOTE_DELETE",
    "PAGE_UPDATE",
    "PAGE_DELETE",
  ]);
  const extraTags: string[] = [];
  if (aiContentMutationEvents.has(event)) {
    if (hasValidSingleId) {
      extraTags.push(`blog:ai:${id}`);
    } else if (hasValidBatchIds) {
      for (const docId of ids as string[]) {
        extraTags.push(`blog:ai:${docId}`);
      }
    }
  }
  return revalidate(event, extraTags.length ? [...tags, ...extraTags] : tags);
}
