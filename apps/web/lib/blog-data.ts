import "server-only";
// 缓存分两层（2026-11-09，docs/architecture-cache-plan.md）：带 "use cache" 的是站点级数据和 Next 自己拼出来的东西（时间线、索引、
// 导航面板、AI 摘要等），跟 Webhook 失效；没有 "use cache" 的每次请求现取，用 getLiveApiClient 转发读者 IP，只靠 Core 的 Redis 接口缓存。
// 现取的函数不能被带 "use cache" 的函数调用（那里读不到请求头）。
// 缓存时长一律 revalidate = expire（不留“过期但还能用”的窗口），否则开发期 Next 校验外壳时会当场重取、报 uncached data：见 scripts/verify-cache-life.mjs。
import { cacheLife, cacheTag } from "next/cache";
import { cookies } from "next/headers";
import { cache } from "react";
import { getApiClient, getLiveApiClient } from "./api";
import { safeUrl } from "./safe-url";
import { parseNoteMeta } from "./note-extras";
import { excerpt, readingMinutes } from "./excerpt";
import { socialCards, socialLinks } from "./social";
import { parseSiteContent, siteTranslation } from "./theme-config";
import { parseQuote } from "./thinking";
import { isLanguageCode, type Locale } from "./i18n/config";
import { getI18nBundle } from "./i18n/data";
import { comparePagesOrder, noteHref, notePathSegments, postHref } from "./content-urls";

// 站名读后台“SEO → 网站标题”（2026-11-04 站长定，取代 10-31 的“个人资料名字 + ’s Yozora”），页头、浏览器标题、RSS 一起变；
// 站长名字（首屏问候、页脚落款）仍读后台“个人资料”的昵称；描述读 SEO 的网站描述。
// siteOwnerName、siteName、siteDescription 只是读取失败或没填时的中性通用兜底。
export const siteOwnerName = "Yozora";
export const siteName = "Yozora";
export const siteDescription = "夜空下的个人博客与记录空间";

// "use cache" 函数抛出的错误会丢掉 SDK 附带的 HTTP status，
// 所以 404/403 要在缓存函数内部转成普通返回值，组件据此调用 notFound()。
function httpStatus(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
}

// 富文本正文 JSON（Plate 信封）只在 Plate 格式时缓存，给 Suzuri 渲染器用；Markdown 与旧数据只需要 text。
function richContent(doc: { contentFormat?: string; content?: string }) {
  return doc.contentFormat === "plate" && typeof doc.content === "string" ? { content: doc.content } : {};
}

async function orNotFound<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (httpStatus(error) === 404) return null;
    throw error;
  }
}

async function fetchAllPageSubtitles() {
  const client = getApiClient();
  const first = await client.page.getList(1, 50, { select: ["subtitle"] });
  const totalPage = Math.max(1, first.pagination?.totalPage ?? 1);
  if (totalPage <= 1) return first.data;
  const rest = await Promise.all(
    Array.from({ length: totalPage - 1 }, (_, index) =>
      client.page.getList(index + 2, 50, { select: ["subtitle"] }),
    ),
  );
  return [first, ...rest].flatMap(({ data }) => data);
}

// lang：外文页面传 en / ja，分类名和页面标题换成 Core 里的译文（没有译文的保持中文），见 getLocalizedNames。
export async function getNavigationData(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:navigation", "blog:categories", "blog:pages", "blog:ai");
  // 聚合接口的页面只有标题，副标题（导航“首页”面板里每个页面下面那句）从页面列表分页取全补上；
  // 只取 subtitle 字段避免拉全量正文，且不吞掉 page.getList / getLocalizedNames 的瞬时超时错，避免把残缺结果写进 1 小时 "use cache"
  const [data, names, pages] = await Promise.all([
    getApiClient().aggregate.getAggregateData(),
    lang === "zh" ? Promise.resolve(null) : getLocalizedNames(lang),
    fetchAllPageSubtitles(),
  ]);
  if (!Array.isArray(data.categories) || !Array.isArray(data.pageMeta)) {
    throw new Error("导航数据缺少分类或页面。");
  }
  const subtitles = new Map(pages.map((page) => [page.id, page.subtitle]));
  return {
    categories: data.categories.map(({ name, slug }) => ({ name: names?.categories[slug] ?? name, slug })),
    // 与 Core 保持一致的降序排序（order 降序、modified 降序、id 稳定破平）
    pageMeta: [...data.pageMeta].sort(comparePagesOrder).map(({ id, title, slug }) => {
      const translatedTitle = names?.titles[id];
      const translatedSubtitle = names?.subtitles[id];
      const subtitle = (translatedSubtitle ?? subtitles.get(id))?.trim() || null;
      return {
        title: translatedTitle ?? title,
        titleLang: lang !== "zh" && !translatedTitle ? ("zh-CN" as const) : undefined,
        subtitle,
        subtitleLang: lang !== "zh" && subtitle && !translatedSubtitle ? ("zh-CN" as const) : undefined,
        slug,
      };
    }),
  };
}

// 站点级设置。对外地址取后台“网站地址”（Core 的 url.webUrl），sitemap、RSS 的完整链接都以它为准，不在前端写死域名；
// 评论开关取后台“评论设置”（是否关闭评论、是否允许游客评论）；站名、一句话描述、关键字取后台 SEO 设置，站长名字取“个人资料”的昵称。
export async function getSiteSettings() {
  "use cache";
  // 改个人资料、设置经 OWNER_UPDATE、OPTION_UPDATE 立即失效（后台 Webhook 要勾上这两个事件）；没勾时靠这里的过期时间。
  // stale 至少 300 秒：Next 只把 stale ≥ 5 分钟的缓存放进预渲染外壳，太短的话根布局的 generateMetadata 会被当成动态数据，
  // 整页静态的路由（/debug）会报 “encountered URL data in generateMetadata()”。回归测试 scripts/e2e/dev-issues.mjs。
  cacheLife({ stale: 300, revalidate: 300, expire: 300 });
  cacheTag("blog:navigation");
  const { url, commentOptions, seo, user } = await getApiClient().aggregate.getAggregateData();
  const site = new URL(url.webUrl);
  if (!["http:", "https:"].includes(site.protocol)) throw new Error("后台网站地址必须是 HTTP(S)。");
  return {
    siteUrl: site.href.replace(/\/$/, ""),
    ownerName: user?.name?.trim() || siteOwnerName,
    name: seo?.title?.trim() || siteName,
    description: seo?.description?.trim() || siteDescription,
    keywords: (seo?.keywords ?? []).flatMap((word) => (typeof word === "string" && word.trim() ? [word.trim()] : [])),
    comments: { disabled: Boolean(commentOptions?.disableComment), allowGuest: commentOptions?.allowGuestComment !== false },
  };
}

// 后台“设置 → 账户 → OAuth”里启用的第三方登录（前端接了 GitHub 和 Google）。改动经 OPTION_UPDATE 失效，没勾事件时靠短缓存。
export async function getLoginProviders() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:navigation");
  const { data } = await getApiClient().proxy.auth.providers.get<{ data: string[] }>();
  // 前端目前支持 GitHub 和 Google 两种读者登录
  return Array.isArray(data) ? data.filter((provider): provider is "github" | "google" => provider === "github" || provider === "google") : [];
}

// 邮件订阅：后台开启订阅且配置了邮件服务时才可用；只放行文章、手记两类（Core 的 allow_types）。
export async function getSubscribeOptions() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:navigation");
  const status = await getApiClient().subscribe.check();
  const types = (status.allowTypes ?? []).filter((type): type is "post_c" | "note_c" => type === "post_c" || type === "note_c");
  return { enabled: Boolean(status.enable) && types.length > 0, types };
}

// 首页的自我介绍：后台“个人资料”的名字、头像、一句话介绍，以及“关于我”页面的地址（标题含“关于我”的页面，否则排第一的页面）。
// lang：社交平台名称用哪种语言（首屏、导航面板的悬停提示），默认中文；只用头像、名字的地方不用传
export async function getOwner(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:navigation", "blog:pages");
  const { user, pageMeta } = await getApiClient().aggregate.getAggregateData();
  const pages = Array.isArray(pageMeta) ? [...pageMeta].sort(comparePagesOrder) : [];
  const about = pages.find((page) => page.title.includes("关于我")) ?? pages[0];
  return {
    name: user.name?.trim() || user.username,
    avatar: safeUrl(user.avatar ?? undefined),
    introduce: user.introduce?.trim() || undefined,
    aboutHref: about?.slug ? `/${encodeURIComponent(about.slug)}` : undefined,
    // 能直接跳转的社交链接（首屏、导航面板）和微信、QQ 这类名片（只在首屏，点开看二维码和号码）
    socials: socialLinks(user.socialIds, lang),
    contacts: socialCards(user.socialIds, lang),
  };
}

export async function getSiteUrl() {
  return (await getSiteSettings()).siteUrl;
}

export async function getCategories(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:categories");
  const { data } = await getApiClient(lang).category.getAllCategories();
  return data.map(({ id, name, slug, type, count, created }) => ({
    id, name, slug, type, count, created,
  }));
}

// 受限并发映射：防止列表摘要补齐与多楼回复续载同时发出数十条并发请求冲击 Core。
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await mapper(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

// 列表里每条的摘要按这个顺序取，保证不冷清（用户 2026-10-29 定）：AI 摘要 → 自己写的摘要 → 正文开头。
// 列表场景只读 AI 摘要，绝不附带请求详情页才需要的可用语言列表（getAvailableLanguages）。
// strict=true 用于 "use cache" 内部（如 getHomeFeed / getFeedItems）：明确 404 返 null，超时/5xx 抛出绝不把缺失摘要写进缓存。
export type ListExcerpt = { text: string; source: "ai" | "summary" | "text" } | null;
async function listExcerpt(
  id: string,
  summary: string | null | undefined,
  text: string | null | undefined,
  lang: ContentLang,
  strict = false,
): Promise<ListExcerpt> {
  const aiSummary = strict ? await cachedArticleSummary(id, lang) : await getArticleSummary(id, lang);
  if (aiSummary) return { text: aiSummary, source: "ai" };
  if (summary?.trim()) return { text: summary.trim(), source: "summary" };
  const body = excerpt(text, 120);
  return body ? { text: body, source: "text" } : null;
}

// 列表里的一篇文章：普通列表（getPosts）和标签、搜索的结果（getMatchedPosts）共用这一种样子
const postSelect = ["title", "summary", "text", "created", "categoryId", "slug", "pin", "tags", "count"] satisfies NonNullable<NonNullable<Parameters<ReturnType<typeof getApiClient>["post"]["getList"]>[2]>["select"]>;
type ListedPost = Awaited<ReturnType<ReturnType<typeof getApiClient>["post"]["getList"]>>["data"][number];

async function postEntry(post: ListedPost, lang: ContentLang, strict = false) {
  return {
    id: post.id,
    title: post.title,
    slug: post.slug,
    summary: post.summary,
    excerpt: await listExcerpt(post.id, post.summary, post.text, lang, strict),
    stats: { minutes: readingMinutes(post.text), reads: post.count?.read ?? 0, likes: post.count?.like ?? 0 },
    tags: (post.tags ?? []).slice(0, 3),
    created: post.created,
    categoryId: post.categoryId,
    // Core 把置顶文章排在最前，页面需要标出来，否则看起来像排序错了。
    pinned: Boolean(post.pin),
    // 外文页面上这篇还没有译文，标题和摘录仍是中文
    original: lang !== "zh" && !(post as { isTranslated?: boolean }).isTranslated,
    category: post.category ? { name: post.category.name, slug: post.category.slug } : null,
  };
}

// 详情页的 generateMetadata、正文、评论悬浮窗在同一次请求里各要一次同一篇：Core 的原始回答用 React cache 按地址去重
// （不按 getPost 的 lang 去重：元数据不带 lang、正文带，向 Core 要的却是同一份）。
const corePost = cache(async (category: string, slug: string) => orNotFound((await getLiveApiClient()).post.getPost(category, slug)));
const coreNote = cache(async (nid: number, password?: string) => orNotFound((await getLiveApiClient()).note.getNoteByNid(nid, { password })));
const coreNoteBySlugDate = cache(async (year: number, month: number, day: number, slug: string, password?: string) =>
  orNotFound((await getLiveApiClient()).note.getNoteBySlugDate(year, month, day, slug, { password })),
);
const corePage = cache(async (slug: string) => orNotFound((await getLiveApiClient()).page.getBySlug(slug)));
const coreCategoryBySlug = cache(async (slug: string) => orNotFound((await getLiveApiClient()).category.getCategoryByIdOrSlug(slug)));
const coreTopicBySlug = cache(async (slug: string) => orNotFound((await getLiveApiClient()).topic.getTopicBySlug(slug)));

// 外文页面（lang 为 en / ja）由 Core 把已有译文换进标题、正文、摘要、标签和分类名，摘录和阅读时长也按译文算。
export async function getPosts(page: number, categoryId?: string, lang: ContentLang = "zh") {
  const { data, pagination } = await (await getLiveApiClient(lang)).post.getList(page, 10, {
    categoryIds: categoryId ? [categoryId] : undefined,
    // text 只在服务端用来算摘录和阅读时长，不返回给页面
    select: postSelect,
  });
  return { data: await mapWithConcurrency(data, 5, (post) => postEntry(post, lang)), pagination: { ...pagination } };
}

// 标签、话题、搜索的结果和普通列表一样每页 10 条（Core 的分页字段同名，列表组件不用区分）
function paginate<T>(items: T[], page: number) {
  const size = 10;
  const totalPage = Math.max(1, Math.ceil(items.length / size));
  return {
    data: items.slice((page - 1) * size, page * size),
    pagination: { total: items.length, size, currentPage: page, totalPage, hasPrevPage: page > 1, hasNextPage: page < totalPage },
  };
}

// Core 的标签、话题、搜索接口只给 id 和标题，结果要完整条目（摘要、统计），所以先取全部文章的轻量投影索引；
// 严禁在全站索引构建期逐篇发 AI 摘要/语言请求，改为筛选分页后仅对当前页候选（<= 10 条）按需限流补全摘要。
async function getPostIndex(lang: ContentLang): Promise<ListedPost[]> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:categories");
  const client = getApiClient(lang);
  const first = await client.post.getList(1, 50, { select: postSelect });
  const rest = await Promise.all(Array.from({ length: Math.max(0, first.pagination.totalPage - 1) }, (_, i) => client.post.getList(i + 2, 50, { select: postSelect })));
  return [first, ...rest].flatMap(({ data }) => data);
}

function pick<T extends { id: string }>(index: T[], ids: string[]) {
  const byId = new Map(index.map((entry) => [entry.id, entry]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

function normalizePagination(
  pagination: { total?: number; size?: number; currentPage?: number; totalPage?: number; hasPrevPage?: boolean; hasNextPage?: boolean } | undefined,
  page: number,
  fallbackCount: number,
) {
  const size = pagination?.size ?? 10;
  const total = pagination?.total ?? fallbackCount;
  const currentPage = pagination?.currentPage ?? page;
  const totalPage = Math.max(1, pagination?.totalPage ?? Math.ceil(total / size));
  return {
    total,
    size,
    currentPage,
    totalPage,
    hasPrevPage: pagination?.hasPrevPage ?? currentPage > 1,
    hasNextPage: pagination?.hasNextPage ?? currentPage < totalPage,
  };
}

// 文章的筛选：标签或搜索（分类走 getPosts，同一时间只生效一个）。标签名按中文原名原样传给 Core（有的带空格），
// 没有文章时 Core 返回 404，当作没有结果；外文页面显示译文条目。
// 搜索直接按 Core 真实分页请求，避免 50 条截断并保留权威 total / totalPage。
export type PostMatch = { tag: string } | { keyword: string };
export async function getMatchedPosts(match: PostMatch, page: number, lang: ContentLang = "zh") {
  if ("tag" in match) {
    const [ids, index] = await Promise.all([
      orNotFound((await getLiveApiClient()).category.getTagByName(match.tag)).then((result) => (result?.data ?? []).map(({ id }) => id)),
      getPostIndex(lang),
    ]);
    const sliced = paginate(pick(index, ids), page);
    return {
      data: await mapWithConcurrency(sliced.data, 5, (post) => postEntry(post, lang)),
      pagination: sliced.pagination,
    };
  }

  const [{ data, pagination }, index, names] = await Promise.all([
    (await getLiveApiClient()).search.search("post", match.keyword, { page, size: 10 }),
    getPostIndex(lang),
    localizedNames(lang),
  ]);
  const byId = new Map(index.map((entry) => [entry.id, entry]));
  const items = await mapWithConcurrency(data, 5, async (post) => {
    const cached = byId.get(post.id);
    if (cached) return postEntry(cached, lang);
    const translatedTitle = names?.titles[post.id];
    return {
      id: post.id,
      title: translatedTitle ?? post.title,
      slug: post.slug,
      summary: null,
      excerpt: await listExcerpt(post.id, null, null, lang),
      stats: { minutes: 0, reads: 0, likes: 0 },
      tags: [] as string[],
      created: post.created,
      categoryId: post.category?.id ?? "",
      pinned: false,
      original: lang !== "zh" && !translatedTitle,
      category: post.category ? { name: names?.categories[post.category.slug] ?? post.category.name, slug: post.category.slug } : null,
    };
  });
  return {
    data: items,
    pagination: normalizePagination(pagination, page, items.length),
  };
}

// 详情的正文译文由页面另取（getArticleTranslation），这里是中文原文；lang 只把面包屑里的分类名换成译文。
export async function getPost(category: string, slug: string, lang: ContentLang = "zh") {
  const [post, names, timeline] = await Promise.all([
    corePost(category, slug),
    localizedNames(lang),
    getTimeline(lang).catch(() => []),
  ]);
  if (!post) return null;
  // 后台“关联阅读”：保持后台的先后顺序，标题和地址从时间线（只有已发布文章）换算，所以草稿和已删除的不会露出来
  const published = new Map(timeline.flatMap((item) => item.kind === "post" ? [[item.id, item]] : []));
  const related = ((post as { related?: { id: string }[] }).related ?? []).flatMap(({ id }) => {
    const item = published.get(id);
    return item
      ? [{ id, title: item.title, titleLang: item.titleLang, href: `/posts/${encodeURIComponent(item.category.slug)}/${encodeURIComponent(item.slug)}` }]
      : [];
  });
  return {
    related,
    copyright: post.copyright !== false,
    modified: (post as { modified?: string | null }).modified ?? null,
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary,
    text: post.text,
    contentFormat: post.contentFormat,
    allowComment: post.allowComment !== false,
    count: { read: post.count?.read ?? 0, like: post.count?.like ?? 0 },
    ...richContent(post),
    created: post.created,
    category: post.category ? { name: names?.categories[post.category.slug] ?? post.category.name, slug: post.category.slug } : null,
  };
}

// 列表里的一篇手记：普通列表（getNotes）和话题、搜索的结果（getMatchedNotes）共用。手记没有手写摘要字段：AI 摘要 → 正文开头
const noteSelect = ["nid", "slug", "title", "created", "modified", "mood", "weather", "topicId", "bookmark", "text", "count"] satisfies NonNullable<NonNullable<Parameters<ReturnType<typeof getApiClient>["note"]["getList"]>[2]>["select"]>;
type ListedNote = Awaited<ReturnType<ReturnType<typeof getApiClient>["note"]["getList"]>>["data"][number];

// 带密码的手记（2026-11-15 站长定“标题加锁”）：Core 的访客列表、话题、时间线、前后手记里照常列出，但只给标题等几项并标 locked: true，
// 正文要到详情页输密码才能读。SDK 的类型里没有这个字段。RSS、站点地图不收它们。
const isLocked = (note: object) => (note as { locked?: boolean }).locked === true;

async function noteEntry(note: ListedNote, lang: ContentLang, strict = false) {
  const locked = isLocked(note);
  return {
    id: note.id,
    nid: note.nid,
    slug: locked ? undefined : (note.slug ?? undefined),
    title: note.title,
    created: note.created,
    mood: note.mood,
    weather: note.weather,
    topic: note.topic?.name ?? null,
    // 后台“回忆项”：列表里用和置顶文章一样的北极星卡片，但不挪位置
    bookmark: Boolean(note.bookmark),
    original: lang !== "zh" && !(note as { isTranslated?: boolean }).isTranslated,
    // 上锁的不给摘要（AI 摘要也不去读）和阅读时长（会透露篇幅）
    locked,
    excerpt: locked ? null : await listExcerpt(note.id, null, note.text, lang, strict),
    stats: locked ? null : { minutes: readingMinutes(note.text), reads: note.count?.read ?? 0, likes: note.count?.like ?? 0 },
  };
}

// 外文页面由 Core 把已有译文换进标题、正文、心情、天气和话题名。
export async function getNotes(page: number, lang: ContentLang = "zh") {
  const { data, pagination } = await (await getLiveApiClient(lang)).note.getList(page, 10, { select: noteSelect });
  return { data: await mapWithConcurrency(data, 5, (note) => noteEntry(note, lang)), pagination: { ...pagination } };
}

// RSS（feed.xml）：最新 10 篇文章 + 手记按发布时间合并取 10 条（和 Shiro 读的 Core /aggregate/feed 同样多）。
// 正文 text 是 Markdown：富文本保存时 Core 会同步生成 Markdown 版（populateText），所以两种格式都用它。
// 手记查询通过 excludeLocked 在数据库层排除加锁和未到期手记，并在必要时按页补足 10 篇公开手记，避免前 10 篇全锁把较新公开手记挤出订阅。
// 文章按 created 排，不让置顶的旧文章占位。描述同列表摘要：AI 摘要 → 手写摘要 → 正文开头。
export async function getFeedItems() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:notes", "blog:categories", "blog:ai");
  const client = getApiClient();
  const loadUnlockedNotes = async () => {
    const collected: ListedNote[] = [];
    const maxPages = 10;
    for (let page = 1; page <= maxPages && collected.length < 10; page++) {
      const result = await client.note.getList(page, 10, {
        select: ["nid", "slug", "title", "text", "contentFormat", "content", "created"],
        excludeLocked: true,
      });
      for (const note of result.data) {
        if (!isLocked(note)) {
          collected.push(note);
          if (collected.length >= 10) break;
        }
      }
      const totalPage = result.pagination?.totalPage ?? 1;
      if (page >= totalPage || result.data.length === 0) break;
    }
    return collected;
  };
  const [posts, unlockedNotes] = await Promise.all([
    client.post.getList(1, 10, { select: ["title", "summary", "text", "contentFormat", "content", "created", "categoryId", "slug"], sortBy: "created", sortOrder: -1 }),
    loadUnlockedNotes(),
  ]);
  const plateFields = (doc: { contentFormat?: string; content?: string }) =>
    doc.contentFormat === "plate" && typeof doc.content === "string"
      ? { contentFormat: "plate" as const, content: doc.content }
      : { contentFormat: doc.contentFormat };
  const items = [
    ...posts.data.flatMap((post) => post.category
      ? [{ id: post.id, summary: post.summary, text: post.text, ...plateFields(post), title: post.title, path: ["posts", post.category.slug, post.slug], guidPath: ["posts", post.category.slug, post.slug], created: post.created, category: post.category.name }]
      : []),
    ...unlockedNotes.map((note) => ({
      id: note.id,
      summary: null,
      text: note.text,
      ...plateFields(note),
      title: note.title,
      path: notePathSegments({ nid: note.nid, slug: note.slug, created: note.created }),
      // 保持 RSS <guid> 向后稳定，不因新增/修改 slug 把旧条目重新推送给订阅器
      guidPath: ["notes", String(note.nid)],
      created: note.created,
      category: "手记",
    })),
  ].sort((a, b) => Date.parse(b.created) - Date.parse(a.created)).slice(0, 10);
  return Promise.all(items.map(async ({ id, summary, text, ...item }) => ({
    ...item,
    text: text ?? "",
    // getFeedItems 在 "use cache" 内：传 strict=true 防止临时超时/5xx 把缺 AI 摘要写进 5 分钟缓存
    description: (await listExcerpt(id, summary, text, "zh", true))?.text ?? "",
  })));
}

// 同 getPostIndex：公开列表里的全部手记轻量投影（绝不在全站索引期发 AI 请求）。
async function getNoteIndex(lang: ContentLang): Promise<ListedNote[]> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:notes");
  const client = getApiClient(lang);
  const first = await client.note.getList(1, 50, { select: noteSelect });
  const rest = await Promise.all(Array.from({ length: Math.max(0, first.pagination.totalPage - 1) }, (_, i) => client.note.getList(i + 2, 50, { select: noteSelect })));
  return [first, ...rest].flatMap(({ data }) => data);
}

// 手记的筛选：话题或搜索（同一时间只生效一个）。均直接按 Core 真实分页请求，避免 50 条截断并保留权威 total / totalPage。
export type NoteMatch = { topicId: string } | { keyword: string };
export async function getMatchedNotes(match: NoteMatch, page: number, lang: ContentLang = "zh") {
  const client = await getLiveApiClient();
  if ("topicId" in match) {
    const [{ data, pagination }, index] = await Promise.all([
      client.note.getNoteByTopicId(match.topicId, page, 10, { sortBy: "created", sortOrder: -1, lang: lang === "zh" ? undefined : lang }),
      getNoteIndex(lang),
    ]);
    const byId = new Map(index.map((entry) => [entry.id, entry]));
    const items = await mapWithConcurrency(data, 5, (note) => {
      // 现取条目已上锁时直接使用 Core 脱敏条目，严禁由 300s 缓存全站索引补填旧 slug / 摘要 / 统计或触发 AI 摘要
      if (isLocked(note)) return noteEntry(note, lang);
      const cached = byId.get(note.id);
      // 仅当缓存索引条目同样处于公开态时才用于丰富字段；若旧缓存仍残存锁定态（刚解锁），直接使用现取公开条目避免反向误锁
      return noteEntry(cached && !isLocked(cached) ? cached : note, lang);
    });
    return {
      data: items,
      pagination: normalizePagination(pagination, page, items.length),
    };
  }

  const [{ data, pagination }, index, names] = await Promise.all([
    client.search.search("note", match.keyword, { page, size: 10 }),
    getNoteIndex(lang),
    localizedNames(lang),
  ]);
  const byId = new Map(index.map((entry) => [entry.id, entry]));
  const items = await mapWithConcurrency(data, 5, async (note) => {
    const locked = isLocked(note);
    if (!locked) {
      const cached = byId.get(note.id);
      if (cached && !isLocked(cached)) return noteEntry(cached, lang);
    }
    const translatedTitle = names?.titles[note.id];
    return {
      id: note.id,
      nid: note.nid,
      slug: locked ? undefined : ((note as { slug?: string | null }).slug ?? undefined),
      title: translatedTitle ?? note.title,
      created: note.created,
      mood: undefined,
      weather: undefined,
      topic: null,
      bookmark: false,
      original: lang !== "zh" && !translatedTitle,
      locked,
      excerpt: locked ? null : await listExcerpt(note.id, null, null, lang),
      stats: null,
    };
  });
  return {
    data: items,
    pagination: normalizePagination(pagination, page, items.length),
  };
}

// 加密手记解锁后，密码存在这个浏览器的会话 Cookie 里（httpOnly，关掉浏览器就没了；note-unlock-action.ts 写入），
// 之后这篇和普通手记走同一条路渲染：标题、心情、目录、评论、相邻手记都有，刷新也不用再输。
export const noteUnlockCookie = (nid: number) => `note-unlock-${nid}`;
export const noteDateUnlockCookie = (year: number, month: number, day: number, slug: string) =>
  `note-unlock-date-${year}-${month}-${day}-${Buffer.from(slug).toString("base64url").slice(0, 48)}`;

const strictIsoTimestamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;

// 严格校验 ISO 8601 时间戳与日历日期真实存在，拒绝 JS Date.parse 对 2025-02-30 等非法日期的静默滚月，
// 并使用 setUTCFullYear 保留公元 0..99 原始年份（避免 Date.UTC 将 0..99 静默映射为 1900..1999）。
function parseStrictIsoTimestamp(raw: string): number | null {
  const match = strictIsoTimestamp.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const offHour = Number(match[10]);
    const offMin = Number(match[11]);
    if (offHour > 23 || offMin > 59) return null;
    offsetMinutes = (match[9] === "+" ? 1 : -1) * (offHour * 60 + offMin);
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.getTime() - offsetMinutes * 60_000;
}

function hasUnpublishedPublicAt(note: object): boolean {
  const value = (note as { publicAt?: string | Date | null }).publicAt;
  if (value === undefined || value === null || value === "") return false;
  if (value instanceof Date) {
    const ts = value.getTime();
    return !Number.isFinite(ts) || ts > Date.now();
  }
  if (typeof value !== "string") return true;
  const ts = parseStrictIsoTimestamp(value);
  // 任何不合规/滚月字符串或尚未到期的定时发布时间，按安全侧一律视为未公开。
  return ts === null || ts > Date.now();
}

async function loadNoteFromResult(
  fetchNote: () => ReturnType<typeof coreNote>,
  lang: ContentLang,
  options?: { requirePublicAtPassed?: boolean },
) {
  const names = await localizedNames(lang);
  let result;
  try {
    result = await fetchNote();
  } catch (error) {
    // Core 对设置了密码的手记返回 403（没带密码、密码不对或站长改了密码）。
    if (httpStatus(error) === 403) return { locked: true as const };
    throw error;
  }
  if (!result) return null;
  const { data: note, prev, next } = result;
  if ((note as { isPublished?: boolean }).isPublished === false || hasUnpublishedPublicAt(note)) {
    return null;
  }
  if (options?.requirePublicAtPassed && isLocked(note)) {
    return null;
  }
  const hasPassword = Boolean((note as { password?: string | null }).password);
  // Mix Space 的 prev 是更新的一篇，next 是更早的一篇。
  const link = (item?: { id?: string; nid?: number; slug?: string; created?: string; title?: string }) => {
    if (!item?.nid || !item.title) return null;
    const translatedTitle = item.id ? names?.titles[item.id] : undefined;
    return {
      nid: item.nid,
      slug: isLocked(item) ? undefined : (item.slug ?? undefined),
      created: item.created,
      title: translatedTitle || item.title,
      titleLang: lang !== "zh" && !translatedTitle ? ("zh-CN" as const) : undefined,
      locked: isLocked(item),
    };
  };
  return {
    locked: false as const,
    hasPassword,
    id: note.id,
    nid: note.nid,
    slug: hasPassword ? undefined : (note.slug ?? undefined),
    title: note.title,
    text: note.text,
    contentFormat: note.contentFormat,
    allowComment: note.allowComment !== false,
    count: { read: note.count?.read ?? 0, like: note.count?.like ?? 0 },
    ...richContent(note),
    created: note.created,
    mood: (note.mood && names?.moods[note.mood]) || note.mood,
    weather: (note.weather && names?.weathers[note.weather]) || note.weather,
    topic: note.topic ? { id: note.topic.id, name: names?.topics[note.topic.id] ?? note.topic.name, slug: note.topic.slug } : null,
    // 后台“日记设置”的封面图（meta.cover）与附加字段“横幅信息”（meta.banner），规则见 lib/note-extras.ts
    ...parseNoteMeta(note.meta),
    newer: link(prev),
    older: link(next),
  };
}

// 严格匿名的公开手记读取（绝不读取访客解锁 Cookie，且拒绝未来定时 publicAt 手记），供 /api/og 等公共分享出口使用。
export async function getPublicNote(nid: number, lang: ContentLang = "zh") {
  return loadNoteFromResult(() => coreNote(nid, undefined), lang, { requirePublicAtPassed: true });
}

export async function getPublicNoteBySlugDate(year: number, month: number, day: number, slug: string, lang: ContentLang = "zh") {
  return loadNoteFromResult(() => coreNoteBySlugDate(year, month, day, slug, undefined), lang, { requirePublicAtPassed: true });
}

// 正文译文由页面另取；lang 只把心情、天气、话题和相邻手记的标题换成译文。
export async function getNote(nid: number, lang: ContentLang = "zh") {
  const password = (await cookies()).get(noteUnlockCookie(nid))?.value;
  return loadNoteFromResult(() => coreNote(nid, password), lang);
}

export async function getNoteBySlugDate(year: number, month: number, day: number, slug: string, lang: ContentLang = "zh") {
  const password = (await cookies()).get(noteDateUnlockCookie(year, month, day, slug))?.value;
  return loadNoteFromResult(() => coreNoteBySlugDate(year, month, day, slug, password), lang);
}

// lang：外文页面用后台“AI i18n”翻好的作品名和介绍（Core GET /ai/i18n/:lang 的 projects），没有的保持中文并标出原文语言。
export async function getProjects(lang: ContentLang = "zh") {
  const [{ data }, { projects: translated }] = await Promise.all([(await getLiveApiClient()).project.getAll(), getI18nBundle(lang)]);
  // 名字和介绍可以只译一项：各自没有译文时显示中文、单独标 zh-CN
  const original = (text: string | undefined) => (lang !== "zh" && !text ? ("zh-CN" as const) : undefined);
  return data.map(({ id, created, name, description, avatar, projectUrl, previewUrl, docUrl }) => ({
    id,
    created,
    name: translated[id]?.name ?? name,
    nameLang: original(translated[id]?.name),
    description: translated[id]?.description ?? description,
    descriptionLang: original(translated[id]?.description),
    avatar, projectUrl, previewUrl, docUrl,
  }));
}

// 站点那句话（后台 SEO 描述）：外文页面用后台“AI i18n”翻好的译文（位置 seo.description，中文要一致），没有时用中文。
export async function getSiteDescription(lang: ContentLang = "zh") {
  const [settings, { site }] = await Promise.all([getSiteSettings().catch(() => null), getI18nBundle(lang)]);
  const source = (settings?.description ?? siteDescription).trim();
  const translated = lang === "zh" ? undefined : siteTranslation(site, "seo.description", source);
  return { text: translated ?? source, original: lang !== "zh" && !translated };
}

// 站长维护的站点内容（首屏标题与说明、页脚那句话、萌备、星带账号、文章版权说明），都在配置片段 theme/yozora 里，规则见 lib/theme-config.ts
export async function getSiteContent(lang: ContentLang = "zh") {
  const [config, { site }] = await Promise.all([getThemeConfig().catch(() => null), getI18nBundle(lang)]);
  return parseSiteContent(config, lang, site);
}

// 站点主题配置（后台配置片段 theme/yozora，格式见 lib/theme-config.ts）。保存片段经 SNIPPET_* 事件立即失效，没勾时靠短缓存；
// 片段还没建时返回 null，页面用写死的默认值。SDK 返回的对象带方法，缓存前转成普通 JSON。
// stale 至少 300：留着给根布局 generateMetadata 用（2026-11-05 前经 getSiteDescription 读它），Next 只把 stale ≥ 5 分钟的缓存放进预渲染外壳，
// 短了 metadata 会被当成动态，整页静态的 /en/debug 就报 “encountered URL data in generateMetadata()”（e2e dev-issues.mjs）。
export async function getThemeConfig(): Promise<unknown> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 300, expire: 300 });
  cacheTag("blog:theme");
  const data = await orNotFound(getApiClient().snippet.getByReferenceAndName<unknown>("theme", "yozora"));
  return data === null ? null : JSON.parse(JSON.stringify(data));
}

// 时间线：全部已发布文章与公开手记（带密码的手记也在，标 locked），只取标题、日期和拼链接的字段，按发布时间倒序合并。
// stale 要 ≥ 300：首页缓存 getHomeFeed 用它换算文章地址，里层短于 5 分钟会把外层也拉成“短期”，Next 就不把首页下面那块放进页面骨架（getLocalizedNames 同理）。
export async function getTimeline(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 300, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:notes", "blog:categories", "blog:ai");
  const [{ data }, names] = await Promise.all([
    getApiClient().aggregate.getTimeline({ sort: "desc" }),
    strictLocalizedNames(lang),
  ]);
  const title = (id: string, original: string) => names?.titles[id] ?? original;
  // 外文页面没有译文、仍是中文原题的条目标 zh-CN（展示组件放到 lang 上）
  const titleLang = (id: string) => (lang !== "zh" && !names?.titles[id] ? ("zh-CN" as const) : undefined);
  const posts = (data.posts ?? []).flatMap((post) => post.category
    ? [{ kind: "post" as const, id: post.id, title: title(post.id, post.title), titleLang: titleLang(post.id), created: post.created, modified: post.modified ?? null, category: { name: names?.categories[post.category.slug] ?? post.category.name, slug: post.category.slug }, slug: post.slug }]
    : []);
  const notes = (data.notes ?? []).map((note) => {
    const locked = isLocked(note);
    return {
      kind: "note" as const,
      id: note.id,
      title: title(note.id, note.title),
      titleLang: titleLang(note.id),
      created: note.created,
      modified: note.modified ?? null,
      nid: note.nid,
      slug: locked ? undefined : ((note as { slug?: string | null }).slug ?? undefined),
      locked,
    };
  });
  return [...posts, ...notes].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

// 首屏“喜欢本站”的计数（Core 的 GET /like_this）。点赞由浏览器直接 POST 给 Core（按访客 IP 每天一次），这里只读计数，每次现取。
export async function getSiteLikes() {
  const value = await (await getLiveApiClient()).proxy.like_this.get<number>();
  return typeof value === "number" ? value : Number(value) || 0;
}

// 首页“最近发生的事”（同 Shiro）：Core 的 /activity/recent 返回评论、点赞、新文章、新手记、新碎碎念、新思考六类（没有一言），
// 这里只放五类：碎碎念首页上面有自己的一栏，不在这里重复（2026-11-04 用户要求）。
// 评论只含已公开、非悄悄话的。每次现取。文章只给了 slug，借时间线换算出带分类的地址。
export type RecentActivity = {
  key: string;
  kind: "comment" | "like" | "post" | "note" | "recent";
  created: string;
  title?: string;
  titleLang?: "zh-CN";
  href: string | null;
  author?: string;
  avatar?: string;
  text?: string;
  onThinking?: boolean;
  deleted?: boolean;
};

// lang：文章、手记、页面的标题按 (类型, 文档 ID) 精确映射译文，未译条目保留 zh-CN 标注，绝不按下标或中文标题猜测。
export async function getRecentActivity(lang: ContentLang = "zh") {
  return activityItems(await (await getLiveApiClient()).activity.getRecentActivities(), lang);
}

// Core /activity/recent 的回答整理成“最近发生的事”（现取的 getRecentActivity 和首页缓存的 getHomeFeed 共用）
// strict=true 用于 getHomeFeed ("use cache")：译名表临时超时/5xx 不吞错，防止中文残缺态写入 5 分钟首页缓存。
async function activityItems(data: unknown, lang: ContentLang, strict = false) {
  const [timeline, names] = await Promise.all([
    getTimeline(lang),
    strict ? strictLocalizedNames(lang) : localizedNames(lang),
  ]);
  const postById = new Map<string, Extract<(typeof timeline)[number], { kind: "post" }>>();
  const postBySlug = new Map<string, Extract<(typeof timeline)[number], { kind: "post" }>>();
  const publicNoteById = new Map<string, Extract<(typeof timeline)[number], { kind: "note" }>>();
  const publicNoteByNid = new Map<number, Extract<(typeof timeline)[number], { kind: "note" }>>();
  for (const item of timeline) {
    if (item.kind === "post") {
      postById.set(item.id, item);
      postBySlug.set(item.slug, item);
    } else if (!item.locked) {
      publicNoteById.set(item.id, item);
      publicNoteByNid.set(item.nid, item);
    }
  }
  const record = data as unknown as Record<string, Array<Record<string, unknown>>>;
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  const docId = (item: Record<string, unknown>, preferRefId = false) =>
    (preferRefId ? text(item.refId) : undefined) ?? text(item.id) ?? text(item._id);
  const thinkingHref = (id: unknown) => {
    const raw = text(id);
    return raw && /^[a-f\d]{24}$/i.test(raw) ? `/thinking/${raw}` : "/thinking";
  };
  const fallbackTitleLang = (hasTitle: boolean) => (lang !== "zh" && hasTitle ? ("zh-CN" as const) : undefined);

  const resolveTarget = (
    type: unknown,
    item: Record<string, unknown>,
    options: { preferRefId?: boolean; isInteraction?: boolean } = {},
  ): { title?: string; titleLang?: "zh-CN"; href: string | null } => {
    const { preferRefId = false, isInteraction = false } = options;
    const kind = String(type ?? "").toLowerCase();
    const rawTitle = text(item.title);
    const targetId = docId(item, preferRefId);

    if (kind.startsWith("post")) {
      const target = (targetId ? postById.get(targetId) : undefined) ?? (text(item.slug) ? postBySlug.get(text(item.slug)!) : undefined);
      if (target) {
        return {
          title: target.title,
          titleLang: target.titleLang,
          href: postHref(target.category.slug, target.slug),
        };
      }
      return { title: rawTitle, titleLang: fallbackTitleLang(Boolean(rawTitle)), href: null };
    }

    if (kind.startsWith("note")) {
      const nid = Number(item.nid);
      const validNid = Number.isSafeInteger(nid) && nid >= 1 ? nid : null;
      const target = (targetId ? publicNoteById.get(targetId) : undefined) ?? (validNid !== null ? publicNoteByNid.get(validNid) : undefined);
      if (target) {
        return {
          title: target.title,
          titleLang: target.titleLang,
          href: noteHref(target),
        };
      }
      // 互动事件（comment / like）里的 item.created 是互动发生时间而非手记创建日期：
      // 仅在携带真实 noteCreated 时拼规范日期路径，否则回退稳定 /notes/{nid}（绝不用互动时间伪造跨日 404 链接）。
      const noteCreated = isInteraction ? text(item.noteCreated) : (text(item.noteCreated) ?? text(item.created));
      const fallbackHref = validNid !== null
        ? (noteCreated ? noteHref({ nid: validNid, slug: text(item.slug), created: noteCreated }) : noteHref({ nid: validNid }))
        : null;
      return { title: rawTitle, titleLang: fallbackTitleLang(Boolean(rawTitle)), href: fallbackHref };
    }

    if (kind.startsWith("page")) {
      const slug = text(item.slug);
      const translated = targetId ? names?.titles[targetId] : undefined;
      return {
        title: translated ?? rawTitle,
        titleLang: lang !== "zh" && !translated && Boolean(rawTitle) ? "zh-CN" : undefined,
        href: slug ? `/${encodeURIComponent(slug)}` : null,
      };
    }

    if (kind.startsWith("recent")) {
      return { title: undefined, titleLang: undefined, href: thinkingHref(targetId) };
    }

    return { title: rawTitle, titleLang: fallbackTitleLang(Boolean(rawTitle)), href: null };
  };

  const items: RecentActivity[] = [
    ...(record.comment ?? []).map((item) => {
      const resolved = resolveTarget(item.type, item, { isInteraction: true });
      return {
        key: `comment-${item.id ?? item._id}-${item.created}`,
        kind: "comment" as const,
        created: String(item.created),
        title: resolved.title,
        titleLang: resolved.titleLang,
        // 评论在思考下面时 Core 不给标题，组件显示“一条思考”
        onThinking: String(item.type).toLowerCase().startsWith("recent"),
        href: resolved.href,
        author: text(item.author),
        avatar: safeUrl(text(item.avatar)),
        text: excerpt(text(item.text), 80),
      };
    }),
    ...(record.like ?? []).map((item) => {
      const resolved = resolveTarget(item.type, item, { preferRefId: true, isInteraction: true });
      return {
        key: `like-${item.id ?? item._id}`,
        kind: "like" as const,
        created: String(item.created),
        title: resolved.title,
        titleLang: resolved.titleLang,
        deleted: !text(item.title),
        href: resolved.href,
      };
    }),
    ...(record.post ?? []).flatMap((item) => {
      const resolved = resolveTarget("posts", item);
      if (!resolved.href) return [];
      return [{
        key: `post-${docId(item) ?? item.slug ?? item.created}`,
        kind: "post" as const,
        created: String(item.created),
        title: resolved.title,
        titleLang: resolved.titleLang,
        href: resolved.href,
      }];
    }),
    ...(record.note ?? []).flatMap((item) => {
      const targetId = docId(item);
      const nid = Number(item.nid);
      const validNid = Number.isSafeInteger(nid) && nid >= 1 ? nid : null;
      const target = (targetId ? publicNoteById.get(targetId) : undefined) ?? (validNid !== null ? publicNoteByNid.get(validNid) : undefined);
      if (!target) return [];
      return [{
        key: `note-${target.id}`,
        kind: "note" as const,
        created: String(item.created),
        title: target.title,
        titleLang: target.titleLang,
        href: noteHref(target),
      }];
    }),
    ...(record.recent ?? []).map((item) => ({
      key: `recent-${item.id ?? item._id}`,
      kind: "recent" as const,
      created: String(item.created),
      href: thinkingHref(item.id ?? item._id),
      text: excerpt(text(item.content), 80),
    })),
  ];
  return items.sort((a, b) => Date.parse(b.created) - Date.parse(a.created)).slice(0, 12);
}

// 友链：Core 对访客只返回已通过、已失联、已封禁三种状态（审核中、已拒绝不返回）。
// 每次现取。
export async function getLinks() {
  const data = await (await getLiveApiClient()).link.getAll();
  return data.data.map(({ id, name, url, avatar, description, type, state, hide }) => ({
    id, name, url, avatar, description, type, state, hide: Boolean(hide),
  }));
}

// 后台“友链设置”里是否开放申请，每次现取。
export async function getLinkApplyOpen() {
  return Boolean(await (await getLiveApiClient()).link.canApplyLink());
}

// 一言：一次读全部（条数不多），按人看、抽一句都要用到全部；页面上再按 20 条分页
export async function getAllSays() {
  const { data } = await (await getLiveApiClient()).say.getAll();
  return data.map(({ id, text, author, source, created }) => ({ id, text, author: author || undefined, source: source || undefined, created: String(created) }));
}

// 碎碎念：站长随手记的闲话（Core /murmurs），按页读，每页 20 条，从新到旧。
// 首页第一屏下面那块（最新 5 篇文章、5 篇手记、6 条碎碎念、最近发生的事）：Next 拼出来的，放 Next 缓存，和首屏一起进页面骨架。
// 原来这几块各自现取，总比首屏晚到一点，往下滑时还在读（2026-11-14 站长：首屏好了下面也该好了）。
// 文章、手记、碎碎念、评论、思考、AI 摘要与译文的 Webhook 事件立即作废；点赞没有事件，最多晚 5 分钟。
// stale 要 ≥ 300，否则 Next 不把它放进页面骨架；某一块读不到就抛错、不缓存，首页退回各块现取。
export async function getHomeFeed(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 300, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:notes", "blog:murmurs", "blog:comments", "blog:recently", "blog:ai", "blog:categories");
  const [posts, notes, murmurs, activity] = await Promise.all([
    getApiClient(lang).post.getList(1, 5, { select: postSelect }).then(({ data }) => mapWithConcurrency(data, 5, (post) => postEntry(post, lang, true))),
    getApiClient(lang).note.getList(1, 5, { select: noteSelect }).then(({ data }) => mapWithConcurrency(data, 5, (note) => noteEntry(note, lang, true))),
    getApiClient().murmur.getList(1, 6).then(({ data }) => data.map(murmurEntry)),
    getApiClient().activity.getRecentActivities().then((data) => activityItems(data, lang, true)),
  ]);
  return { posts, notes, murmurs, activity };
}

const murmurEntry = ({ id, content, created, modified }: { id: string; content: string; created: string; modified?: string | null }) => ({ id, content, created, modified: modified ?? null });

export async function getMurmurs(page = 1) {
  const { data, pagination } = await (await getLiveApiClient()).murmur.getList(page, 20);
  return { data: data.map(murmurEntry), pagination: { ...pagination } };
}

function mapRecentlyItem(item: Awaited<ReturnType<ReturnType<typeof getApiClient>["recently"]["getList"]>>["data"][number]) {
  const ref = (refType: unknown, value: unknown): {
    type: string;
    title: string;
    slug?: string;
    created?: string;
    nid?: number;
    categoryId?: string;
  } | null => {
    const doc = typeof value === "object" && value ? value as Record<string, unknown> : null;
    if (!doc || typeof doc.title !== "string") return null;
    const text = (key: string) => typeof doc[key] === "string" ? doc[key] as string : undefined;
    return {
      type: String(refType),
      title: doc.title,
      slug: text("slug"),
      created: text("created"),
      nid: typeof doc.nid === "number" ? doc.nid : undefined,
      categoryId: text("categoryId") ?? text("category"),
    };
  };
  return {
    id: item.id,
    content: item.content,
    created: item.created,
    ref: ref(item.refType, item.ref),
    quote: parseQuote(item.type, item.metadata),
    up: item.up ?? 0,
    down: item.down ?? 0,
    comments: (item as { comments?: number }).comments ?? 0,
    allowComment: item.allowComment !== false,
  };
}

// 思考（Core 的速记）按 id 游标分页：before 取上一页最后一条的 id。
// 多取 1 条作为哨兵（展示前 20 条并以第 20 条为游标），避免总数恰为 20 的整数倍时末页仍显示通向 404 的「更早」。
export async function getRecently(before?: string) {
  const size = 20;
  const { data } = await (await getLiveApiClient()).recently.getList({ before, size: size + 1 });
  return {
    data: data.slice(0, size).map(mapRecentlyItem),
    hasMore: data.length > size,
  };
}

export async function getRecentlyById(id: string) {
  const item = await orNotFound((await getLiveApiClient()).recently.getById(id));
  if (!item) return null;
  return mapRecentlyItem(item);
}

// 评论：Core 对访客只返回已公开、非悄悄话的评论，邮箱已换成头像，IP/UA 不返回。
// 每次现取（2026-11-09 起只靠 Core 的接口缓存，Core 改评论时会清）。
// 单页拉取（含该页每楼被折叠的楼中楼回复），供首屏加载与超过首屏上限后的「加载更多」复用。
type RawCommentPage = Awaited<ReturnType<ReturnType<typeof getApiClient>["comment"]["getByRefId"]>>;
type RawCommentThread = RawCommentPage["data"][number];
type RawCommentReply = RawCommentThread["replies"][number];
type CommentReadersMap = Record<string, { name?: string; image?: string | null; role?: string }>;

function mapCommentView(item: RawCommentThread | RawCommentReply, readers: CommentReadersMap) {
  const reader = item.readerId ? readers[item.readerId] : undefined;
  return {
    id: item.id,
    author: reader?.name || item.author || "匿名",
    avatar: reader?.image || item.avatar,
    url: item.url,
    text: item.text,
    created: item.created,
    location: item.location,
    pinned: Boolean(item.pin),
    deleted: Boolean(item.isDeleted),
    parentId: item.parentCommentId ?? null,
    // 站长在后台或以站长身份登录发的评论，评论悬浮窗里放在右侧
    owner: reader?.role === "owner",
  };
}

async function hydrateCommentThreads(
  comment: ReturnType<typeof getApiClient>["comment"],
  pages: RawCommentThread[],
  readers: CommentReadersMap,
) {
  // 限制同时续载折叠楼中楼的并发数，并记录 seenCursors + 空页即停防环。
  const threads = await mapWithConcurrency(pages, 6, async (thread) => {
    const replies: RawCommentReply[] = [...thread.replies];
    const seenCursors = new Set<string>();
    for (let cursor = thread.replyWindow?.hiddenCount ? thread.replyWindow.nextCursor : undefined; cursor && !seenCursors.has(cursor);) {
      seenCursors.add(cursor);
      const more = await comment.getThreadReplies(thread.id, { cursor, size: 50 });
      if (!more.replies.length) break;
      replies.push(...(more.replies as RawCommentReply[]));
      Object.assign(readers, more.readers);
      cursor = more.done ? undefined : more.nextCursor;
    }
    const seen = new Set<string>();
    const ordered = replies.filter(({ id }) => !seen.has(id) && seen.add(id)).sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    return { thread, replies: ordered };
  });
  return threads.map(({ thread, replies }) => ({
    ...mapCommentView(thread, readers),
    replies: replies.map((reply) => mapCommentView(reply, readers)),
  }));
}

export async function getCommentsPage(refId: string, page = 1, size = 50) {
  const comment = (await getLiveApiClient()).comment;
  const result = await comment.getByRefId(refId, { page, size });
  const readers: CommentReadersMap = { ...result.readers };
  const data = await hydrateCommentThreads(comment, result.data, readers);
  const totalPage = result.pagination.totalPage;
  const total = result.pagination.total;
  const hasMore = page < totalPage;
  return {
    data,
    total,
    page,
    totalPage,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
  };
}

async function loadComments(refId: string, options?: { maxPages?: number; pageSize?: number }) {
  const comment = (await getLiveApiClient()).comment;
  const maxPages = Math.max(1, options?.maxPages ?? 20);
  const pageSize = Math.max(1, Math.min(50, options?.pageSize ?? 50));
  const readers: CommentReadersMap = {};
  const pages: RawCommentThread[] = [];
  let total = 0;
  let totalPage = 1;
  let loadedPage = 0;
  for (let page = 1; page <= Math.min(totalPage, maxPages); page++) {
    const result = await comment.getByRefId(refId, { page, size: pageSize });
    pages.push(...result.data);
    Object.assign(readers, result.readers);
    totalPage = result.pagination.totalPage;
    total = result.pagination.total;
    loadedPage = page;
    if (result.data.length === 0) break;
  }
  const data = await hydrateCommentThreads(comment, pages, readers);
  const hasMore = loadedPage < totalPage;
  return {
    data,
    total,
    loadedPage,
    totalPage,
    hasMore,
    nextPage: hasMore ? loadedPage + 1 : null,
  };
}
export const getComments = cache((refId: string) => loadComments(refId));
export { loadComments as loadCommentsWithLimit };

// AI 摘要与翻译：只读取后台已生成的内容（onlyDb），前端从不触发生成，费用完全由后台控制。
// 摘要与可用语言拆分成独立缓存函数（均挂 blog:ai 与 blog:ai:${id}）：
// - 列表只读摘要，不发多余的 availableLanguages 请求；
// - 缓存内部只将明确的 404 归一为 null / []，上游超时或 5xx 直接抛出绝不落入 1 小时负缓存，由外层安全降级。
export type TranslationLanguage = Locale;
const isTranslationLanguage = (value: unknown): value is TranslationLanguage => isLanguageCode(value) && value !== "zh";

async function cachedArticleSummary(id: string, lang: ContentLang = "zh"): Promise<string | null> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:ai", `blog:ai:${id}`);
  const summary = await orNotFound(getApiClient().ai.getSummary({ articleId: id, lang, onlyDb: true }));
  return typeof summary?.summary === "string" && summary.summary.trim() ? summary.summary.trim() : null;
}

async function cachedArticleLanguages(id: string): Promise<TranslationLanguage[]> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:ai", `blog:ai:${id}`);
  const languages = await orNotFound(getApiClient().ai.getAvailableLanguages(id));
  if (!languages) return [];
  // Core 返回 { data: [...] }，SDK 类型写的是数组，两种都兼容。
  const list: unknown = Array.isArray(languages) ? languages : (languages as { data?: unknown })?.data;
  return Array.isArray(list) ? list.filter(isTranslationLanguage) : [];
}

export async function getArticleSummary(id: string, lang: ContentLang = "zh"): Promise<string | null> {
  return cachedArticleSummary(id, lang).catch(() => null);
}

export async function getArticleAi(id: string, lang: ContentLang = "zh") {
  const [summary, languages] = await Promise.all([
    cachedArticleSummary(id, lang).catch(() => null),
    cachedArticleLanguages(id).catch((): TranslationLanguage[] => []),
  ]);
  return { summary, languages };
}

// 站点内容的语言：中文是原文，后台“i18n 语言”里开着的语言读 Core 里已有的译文。
export type ContentLang = Locale;

// 外文页面的“名字对照表”：文章、手记、页面的标题（AI 翻译），分类名、话题名、心情、天气（Core 的翻译条目）。
// 时间线、导航面板、搜索结果、相邻文章这些 Core 不按语言返回的地方，用它把中文换成译文；没有译文的保持中文。
// 唯一来源是 Core：列表接口带 ?lang= 时 Core 已把译文换进去，这里只是收集起来按 id 查。
export type LocalizedNames = {
  titles: Record<string, string>;
  subtitles: Record<string, string>;
  categories: Record<string, string>;
  topics: Record<string, string>;
  moods: Record<string, string>;
  weathers: Record<string, string>;
};

export async function getLocalizedNames(lang: TranslationLanguage): Promise<LocalizedNames> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:notes", "blog:categories", "blog:pages", "blog:ai");
  const client = getApiClient(lang);
  const all = async <T>(load: (page: number) => Promise<{ data: T[]; pagination?: { totalPage?: number } }>) => {
    const first = await load(1);
    const totalPage = first.pagination?.totalPage ?? 1;
    const rest = await Promise.all(Array.from({ length: Math.max(0, totalPage - 1) }, (_, index) => load(index + 2)));
    return [first, ...rest].flatMap((result) => result.data);
  };
  const [posts, notes, sourceNotes, { data: categories }, pages] = await Promise.all([
    all((page) => client.post.getList(page, 50, { select: ["title", "summary", "tags", "meta", "modified", "created", "text"], truncate: 1 })),
    all((page) => client.note.getList(page, 50, { select: ["title", "mood", "weather", "topicId", "meta", "modified", "created", "text"] })),
    all((page) => getApiClient().note.getList(page, 50, { select: ["mood", "weather"] })),
    client.category.getAllCategories(),
    all((page) => getApiClient().page.getList(page, 50, { select: ["title", "subtitle"] })),
  ]);
  // getArticleTranslation 仅把 404 转成 null，5xx/超时继续抛出以防把残缺译名表写进缓存；外层 localizedNames 负责降级。
  const pageTranslations = await mapWithConcurrency(pages, 5, async (page) => ({
    page,
    translation: await getArticleTranslation(page.id, lang),
  }));
  // 仅登记确认已翻译的标题/副标题：未翻译条目不写入 titles，让外文页面准确标出 lang="zh-CN"。
  const translatedArticles = [...posts, ...notes].flatMap((item) =>
    (item as { isTranslated?: boolean }).isTranslated === true && item.title ? [[item.id, item.title] as const] : [],
  );
  const pageTitles = pageTranslations.flatMap(({ page, translation }) =>
    translation?.title ? [[page.id, translation.title] as const] : [],
  );
  const source = new Map(sourceNotes.map((note) => [note.id, note]));
  const pairs = (field: "mood" | "weather") => Object.fromEntries(notes.flatMap((note) => {
    const original = source.get(note.id)?.[field];
    return original && note[field] ? [[original, note[field]]] : [];
  }));
  return {
    titles: Object.fromEntries([...translatedArticles, ...pageTitles]),
    subtitles: Object.fromEntries(pageTranslations.flatMap(({ page, translation }) => {
      const subtitle = translation?.subtitle;
      return subtitle ? [[page.id, subtitle]] : [];
    })),
    categories: Object.fromEntries(categories.map((category) => [category.slug, category.name])),
    topics: Object.fromEntries(notes.flatMap((note) => (note.topic ? [[note.topic.id, note.topic.name]] : []))),
    moods: pairs("mood"),
    weathers: pairs("weather"),
  };
}

// 中文不需要对照表；"use cache" 内部必须用不吞错的 strictLocalizedNames，避免超时把中文原题写进外文缓存。
const strictLocalizedNames = (lang: ContentLang) => (lang === "zh" ? Promise.resolve(null) : getLocalizedNames(lang));
const localizedNames = (lang: ContentLang) => (lang === "zh" ? Promise.resolve(null) : getLocalizedNames(lang).catch(() => null));

export async function getArticleTranslation(id: string, lang: TranslationLanguage) {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:ai", `blog:ai:${id}`);
  const translation = await orNotFound(getApiClient().ai.getTranslation({ articleId: id, lang }));
  if (!translation) return null;
  const doc = translation as typeof translation & { contentFormat?: string; content?: string };
  return {
    title: doc.title,
    subtitle: doc.subtitle,
    summary: doc.summary,
    text: doc.text,
    contentFormat: doc.contentFormat,
    ...richContent(doc),
    sourceLang: doc.sourceLang,
    aiModel: doc.aiModel,
  };
}

// 页面（关于我等）的正文译文由页面另取（getArticleTranslation），这里是中文原文。
export async function getPage(slug: string) {
  const page = await corePage(slug);
  if (!page) return null;
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    subtitle: page.subtitle,
    text: page.text,
    contentFormat: page.contentFormat,
    allowComment: page.allowComment !== false,
    ...richContent(page),
  };
}

// 分类/话题改名后的旧 slug 历史回退解析（Core 通过 SlugTracker 返回当前最新分类/话题）。
export async function resolveCategoryBySlug(slug: string) {
  const cat = await coreCategoryBySlug(slug);
  if (!cat || !cat.slug) return null;
  return { id: cat.id, name: cat.name, slug: cat.slug };
}

export async function resolveTopicBySlug(slug: string) {
  const topic = await coreTopicBySlug(slug);
  if (!topic || !topic.slug) return null;
  return { id: topic.id, name: topic.name, slug: topic.slug };
}

// 搜索关键词由访客输入；结果只含公开字段，每次现取。
// Core 搜索默认返回第一页 10 条。
// 搜索在中文原文里匹配；外文页面把结果的标题和分类名换成译文。
export async function searchPosts(keyword: string, lang: ContentLang = "zh") {
  const [{ data, pagination }, names] = await Promise.all([(await getLiveApiClient()).search.search("post", keyword, { page: 1, size: 10 }), localizedNames(lang)]);
  return {
    total: pagination.total,
    data: data.map((post) => ({
      id: post.id,
      title: names?.titles[post.id] ?? post.title,
      titleLang: lang !== "zh" && !names?.titles[post.id] ? ("zh-CN" as const) : undefined,
      created: post.created,
      slug: post.slug,
      category: post.category ? { name: names?.categories[post.category.slug] ?? post.category.name, slug: post.category.slug } : null,
    })),
  };
}

export async function searchNotes(keyword: string, lang: ContentLang = "zh") {
  const [{ data, pagination }, names] = await Promise.all([(await getLiveApiClient()).search.search("note", keyword, { page: 1, size: 10 }), localizedNames(lang)]);
  return {
    total: pagination.total,
    data: data.map((note) => {
      const locked = isLocked(note);
      return {
        id: note.id,
        nid: note.nid,
        slug: locked ? undefined : ((note as { slug?: string | null }).slug ?? undefined),
        title: names?.titles[note.id] ?? note.title,
        titleLang: lang !== "zh" && !names?.titles[note.id] ? ("zh-CN" as const) : undefined,
        created: note.created,
        locked,
      };
    }),
  };
}

// 标签来自文章，文章变动（blog:posts）时一起失效。
export async function getTags() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:posts");
  const { data } = await getApiClient().category.getAllTags();
  return data
    .map(({ name, count }) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// 后台“话题”：名字、图标、简介、详细描述。话题本身没有篇数，用每个话题第一页的分页总数统计；话题很少，请求数可以接受。
export async function getTopics(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 300, revalidate: 3600, expire: 3600 });
  cacheTag("blog:notes");
  // 带 ?lang= 时 Core 已把话题名和简介换成译文（后台“翻译条目”）；详细描述 Core 不翻译，外文页面显示中文原文
  const client = getApiClient(lang);
  const { data } = await client.topic.getAll();
  const counts = await Promise.all(data.map((topic) => client.note.getNoteByTopicId(topic.id, 1, 1)));
  return data
    .map((topic, index) => ({
      id: topic.id,
      name: topic.name,
      slug: topic.slug,
      icon: safeUrl(topic.icon ?? undefined),
      introduce: topic.introduce?.trim() || undefined,
      description: topic.description?.trim() || undefined,
      count: counts[index].pagination.total,
    }))
    .filter((topic) => topic.count > 0)
    .sort((a, b) => b.count - a.count);
}

// ponytail: 一次取 50 条不分页，话题下手记超过 50 篇时再加分页。
export async function getNotesByTopic(topicId: string, lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:notes", "blog:ai");
  const [{ data, pagination }, names] = await Promise.all([
    getApiClient().note.getNoteByTopicId(topicId, 1, 50, { sortBy: "created", sortOrder: -1 }),
    strictLocalizedNames(lang),
  ]);
  return {
    total: pagination.total,
    data: data.map((note) => {
      const locked = isLocked(note);
      return {
        id: note.id,
        nid: note.nid,
        slug: locked ? undefined : ((note as { slug?: string | null }).slug ?? undefined),
        title: names?.titles[note.id] ?? note.title,
        titleLang: lang !== "zh" && !names?.titles[note.id] ? ("zh-CN" as const) : undefined,
        created: note.created,
        locked,
      };
    }),
  };
}

// 顶部导航悬停面板（navigation-menu.tsx）的数据，全部复用已有缓存：
// 首页面板的“此间”三个数字取 Core 的 /aggregate/site_info（文章数、手记数、全站字数、第一篇发布日期；SDK 会把字段转成驼峰），
// 文章面板按分类列出篇数和各分类最近 5 篇，手记面板按话题列出篇数和各话题最近 5 篇，时间线面板列出近期文章与手记。
// 建站天数在缓存函数里按当时时间算，最多晚一个缓存周期（1 小时）变化，跨零点那一会儿可能差一天。
export type NavigationEntry = { id: string; title: string; titleLang?: "zh-CN"; created: string; href: string; kind: "post" | "note"; locked?: boolean };

export async function getNavigationPanels(lang: ContentLang = "zh") {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 300 });
  cacheTag("blog:posts", "blog:notes", "blog:categories", "blog:navigation", "blog:ai");
  // 不在 "use cache" 内部吞掉 getTopics / getNotesByTopic 异常，避免把缺话题的残缺面板写进 5 分钟缓存（外层 navigation.tsx 已有降级）。
  const [site, categories, timeline, topics] = await Promise.all([
    getApiClient().proxy.aggregate.site_info.get<{ postCount?: number; noteCount?: number; totalWordCount?: number; firstPublishDate?: string }>(),
    getCategories(lang),
    getTimeline(lang),
    getTopics(lang),
  ]);
  const entry = (item: Awaited<ReturnType<typeof getTimeline>>[number]): NavigationEntry => ({
    id: item.id,
    title: item.title,
    titleLang: item.titleLang,
    created: item.created,
    kind: item.kind,
    href: item.kind === "post"
      ? postHref(item.category.slug, item.slug)
      : noteHref(item),
    locked: item.kind === "note" && item.locked,
  });
  const posts = timeline.filter((item) => item.kind === "post");
  const notes = timeline.filter((item) => item.kind === "note");
  const topicNotes = await Promise.all(topics.map((topic) => getNotesByTopic(topic.id, lang)));
  const first = Date.parse(site.firstPublishDate ?? "");
  return {
    stats: {
      // 前台导航计数与公开时间线/列表保持一致，排除未发布与未到期内容
      writings: posts.length + notes.length,
      words: site.totalWordCount ?? 0,
      days: Number.isFinite(first) ? Math.max(1, Math.ceil((Date.now() - first) / 86_400_000)) : null,
    },
    postCount: posts.length,
    noteCount: notes.length,
    categories: categories.filter((category) => category.type === 0).map((category) => ({
      name: category.name,
      href: `/categories/${encodeURIComponent(category.slug)}`,
      count: category.count ?? 0,
      recent: posts.filter((item) => item.kind === "post" && item.category.slug === category.slug).slice(0, 5).map(entry),
    })),
    // 手记页按话题的 slug 筛选（和页内“按话题”抽屉一致），不能用名字
    topics: topics.map((topic, index) => ({
      name: topic.name,
      icon: topic.icon,
      count: topic.count,
      href: `/notes?topic=${encodeURIComponent(topic.slug)}`,
      recent: topicNotes[index].data.slice(0, 5).map((note): NavigationEntry => ({
        id: note.id,
        title: note.title,
        titleLang: note.titleLang,
        created: note.created,
        kind: "note",
        href: noteHref(note),
        locked: note.locked,
      })),
    })),
    recentNotes: notes.slice(0, 5).map(entry),
    recentPosts: posts.slice(0, 5).map(entry),
    recent: timeline.slice(0, 5).map(entry),
  };
}
