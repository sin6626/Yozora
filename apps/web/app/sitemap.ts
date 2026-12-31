import type { MetadataRoute } from "next";
import { unstable_rethrow } from "next/navigation";
import { getCategories, getNavigationData, getSiteUrl, getTimeline } from "@/lib/blog-data";
import { noteHref, postHref } from "@/lib/content-urls";
import { htmlLang, localizeHref, type Locale } from "@/lib/i18n/config";
import { getSiteLocales } from "@/lib/i18n/data";
import { isNotebookConfigured } from "@/lib/notebook-data";
import { getPublicYuujinchouRoster } from "@/lib/yuujinchou-data";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [site, navigation, categories, timeline, locales, yuujinchouPages, notebookEnabled] = await Promise.all([
    getSiteUrl(),
    getNavigationData(),
    getCategories(),
    // 全部已发布文章与公开手记一次取完（Next 缓存，内容事件经 Webhook 失效）
    getTimeline(),
    getSiteLocales(),
    // 友人帐名册异常/未配置时吞掉错误，只少收友人帐条目，绝不让整张 sitemap 返回 500；严格仅收 public 角色
    getPublicYuujinchouRoster("zh")
      .then((res) =>
        res.status === "ok"
          ? [{ url: "/yuujinchou" }, ...res.roster.map((c) => ({ url: `/yuujinchou/${encodeURIComponent(c.slug)}` }))]
          : [],
      )
      .catch(() => []),
    isNotebookConfigured().catch((error) => { unstable_rethrow(error); return false; }),
  ]);
  const path = (...segments: string[]) => `/${segments.map(encodeURIComponent).join("/")}`;
  const pages: { url: string; lastModified?: string }[] = [
    { url: "/" },
    { url: path("posts") },
    { url: path("notes") },
    { url: path("projects") },
    { url: path("timeline") },
    { url: path("timeline", "posts") },
    { url: path("timeline", "notes") },
    { url: path("friends") },
    { url: path("says") },
    { url: path("murmurs") },
    ...(notebookEnabled ? [{ url: path("notebook") }] : []),
    { url: path("thinking") },
    ...yuujinchouPages,
    ...navigation.pageMeta.map((page) => ({ url: path(page.slug) })),
    ...categories.map((category) => ({ url: path("categories", category.slug) })),
    // 带密码的手记（时间线里标 locked）不收：正文要密码，页面上只有一把锁；lastModified 优先取 modified
    ...timeline.filter((item) => !(item.kind === "note" && item.locked)).map((item) => item.kind === "post"
      ? { url: postHref(item.category.slug, item.slug), lastModified: item.modified || item.created }
      : { url: noteHref(item), lastModified: item.modified || item.created }),
  ];
  // 每个页面都有中文（不加前缀）和后台开着的每种外文（/en 等）版本，各自列出并互相标注 hreflang（文章正文有翻译时跟着换，没有时显示中文原文）
  const absolute = (url: string, locale: Locale) => `${site}${localizeHref(url, locale)}`.replace(/\/$/, "") || site;
  return pages.flatMap((page) => {
    const languages = Object.fromEntries([...locales.map((locale) => [htmlLang(locale), absolute(page.url, locale)]), ["x-default", absolute(page.url, "zh")]]);
    return locales.map((locale) => ({ ...page, url: absolute(page.url, locale), alternates: { languages } }));
  });
}
