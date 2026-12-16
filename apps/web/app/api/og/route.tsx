import { ImageResponse } from "next/og";
import ShareCover, { type Cover } from "@/components/share-cover";
import type { NextRequest } from "next/server";
import { getArticleTranslation, getOwner, getPage, getPost, getPublicNote, getSiteDescription, getSiteSettings, siteName } from "@/lib/blog-data";
import { formatDate } from "@/lib/date";
import { defaultLocale, isLanguageCode } from "@/lib/i18n/config";
import { getI18nBundle } from "@/lib/i18n/data";
import { zh } from "@/lib/i18n/messages";
import { localize } from "@/lib/i18n/msg";
import { loadCoverFont, loadImage, ogSize } from "@/lib/og";
import { createOgCache, matchesIfNoneMatch, ogCacheKey, ogEtag, ogRenderKey } from "@/lib/og-cache";
import { getPublicYuujinchouCharacter } from "@/lib/yuujinchou-data";

const ogCache = createOgCache();
// 稳定 URL 的 OG 图要求共享代理每次回源校验可见性与 ETag，防止内容改为加密/定时/删除/改名后仍被代理缓存交付旧图。
const ogCacheControl = "public, max-age=0, must-revalidate";

function textError(status: 404 | 500, body: string, headOnly: boolean) {
  return new Response(headOnly ? null : body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Cache-Control": "no-store",
    },
  });
}

// 外文页面用 Core 里的译文（没有译文时用中文原文）
async function translated(id: string, lang: string, fallback: { title: string; description?: string | null }) {
  const doc = lang === defaultLocale ? null : await getArticleTranslation(id, lang).catch(() => null);
  return doc ? { title: doc.title, description: doc.summary ?? doc.subtitle ?? fallback.description } : fallback;
}

const kicker = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

async function loadCard(query: URLSearchParams, lang: string): Promise<Cover | null | undefined> {
  const type = query.get("type");
  if (!type) return undefined; // 首页
  if (type === "post") {
    const category = query.get("category"), slug = query.get("slug");
    const post = category && slug ? await getPost(encodeURIComponent(category), encodeURIComponent(slug), lang) : null;
    if (!post) return null;
    return { kind: "post", title: (await translated(post.id, lang, { title: post.title })).title, caption: post.category?.name ?? "", date: formatDate(post.created), seed: post.id };
  }
  if (type === "note") {
    const nid = query.get("nid") ?? "";
    if (!/^[1-9]\d*$/.test(nid) || !Number.isSafeInteger(Number(nid))) return null;
    // 使用严格匿名的 getPublicNote（不读访客解锁 Cookie），避免加密手记被缓存泄露给匿名访客。
    const note = await getPublicNote(Number(nid), lang);
    if (!note || note.locked) return null;
    const label = lang === defaultLocale ? zh.nav.notes : localize(zh, (await getI18nBundle(lang)).messages).nav.notes;
    return { kind: "note", title: (await translated(note.id, lang, { title: note.title })).title, caption: kicker(label, note.mood, note.weather), date: formatDate(note.created), seed: note.id };
  }
  if (type === "page") {
    const slug = query.get("slug");
    const page = slug ? await getPage(encodeURIComponent(slug)) : null;
    if (!page) return null;
    const content = await translated(page.id, lang, { title: page.title, description: page.subtitle });
    return { kind: "page", title: content.title, caption: content.description ?? "", seed: page.id };
  }
  if (type === "yuujinchou") {
    const entry = lang === defaultLocale ? zh.nav.moreLinks.yuujinchou : localize(zh, (await getI18nBundle(lang)).messages).nav.moreLinks.yuujinchou;
    const slug = query.get("slug");
    if (!slug) {
      return { kind: "page", title: entry.label, caption: entry.note, seed: "yuujinchou:index" };
    }
    // 严格调用匿名 getPublicYuujinchouCharacter（绝不读解锁 Cookie），locked / draft / 缺失一律返回 null -> 404
    const character = await getPublicYuujinchouCharacter(slug, lang);
    if (!character) return null;
    return {
      kind: "page",
      title: character.name,
      caption: kicker(entry.label, character.worldRole, character.summary),
      seed: `yuujinchou:${character.slug}`,
    };
  }
  return null;
}

async function resolvePublicRenderSpec(query: URLSearchParams, lang: string) {
  const [card, settings, owner] = await Promise.all([loadCard(query, lang), getSiteSettings().catch(() => null), getOwner().catch(() => null)]);
  if (card === null) return null;
  const site = settings?.name ?? siteName;
  const cover: Cover = card ?? { kind: "home", title: site, caption: (await getSiteDescription(lang)).text, seed: site };
  return { cover, byline: card ? site : owner?.name || site, avatarUrl: owner?.avatar || null };
}

async function renderPng(cover: Cover, byline: string, avatarUrl: string | null): Promise<Uint8Array<ArrayBuffer>> {
  const [font, avatar] = await Promise.all([loadCoverFont(), avatarUrl ? loadImage(avatarUrl).catch(() => null) : null]);
  // 物化 PNG 字节以提供精确 Content-Length（Twitterbot HEAD 预检需要）并支持缓存复用。
  const image = new ImageResponse(<ShareCover cover={cover} byline={byline} avatar={avatar} />, {
    ...ogSize,
    fonts: [{ name: "Yozora", data: font, weight: 400, style: "normal" }],
  });
  return new Uint8Array(await image.arrayBuffer());
}

async function respond(request: NextRequest, headOnly: boolean) {
  const query = request.nextUrl.searchParams;
  const lang = query.get("lang") ?? defaultLocale;
  if (!isLanguageCode(lang) || !ogCacheKey(query, lang)) {
    return textError(404, "Not Found", headOnly);
  }
  try {
    // 每次请求先经过匿名公开内容解析与可见性核验，再从缓存取得实际 PNG 字节并基于实际字节计算强 ETag。
    const spec = await resolvePublicRenderSpec(query, lang);
    if (!spec) return textError(404, "Not Found", headOnly);
    const bytes = await ogCache.getOrLoad(ogRenderKey(spec), () => renderPng(spec.cover, spec.byline, spec.avatarUrl));
    if (!bytes) return textError(404, "Not Found", headOnly);
    const etag = ogEtag(bytes);
    if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          "Cache-Control": ogCacheControl,
          ETag: etag,
        },
      });
    }
    const headers = {
      "Content-Type": "image/png",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": ogCacheControl,
      ETag: etag,
    };
    return new Response(headOnly ? null : bytes, { status: 200, headers });
  } catch (error) {
    console.error("分享图生成失败", error);
    return textError(500, "Failed to generate the image", headOnly);
  }
}

export async function GET(request: NextRequest) {
  return respond(request, false);
}

export async function HEAD(request: NextRequest) {
  return respond(request, true);
}
