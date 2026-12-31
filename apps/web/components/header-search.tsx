import { unstable_rethrow } from "next/navigation";
import { getNavigationData } from "../lib/blog-data";
import { getLocale, getT } from "../lib/i18n/server";
import { isNotebookConfigured } from "../lib/notebook-data";
import CommandSearch from "./command-search";

// ⌘K 搜索弹窗的服务端部分：输入框空着时列出的“去处”——导航里的各个角落和后台页面（页面读不到时只列导航）。
export default async function HeaderSearch() {
  const [{ nav: t }, locale, notebookEnabled] = await Promise.all([
    getT(),
    getLocale(),
    isNotebookConfigured().catch((error) => { unstable_rethrow(error); return false; }),
  ]);
  let pages: { label: string; labelLang?: "zh-CN"; href: string; note?: string; noteLang?: "zh-CN" }[] = [];
  try {
    const data = await getNavigationData(locale);
    pages = data.pageMeta.map((page) => ({
      label: page.title,
      labelLang: page.titleLang,
      href: `/${encodeURIComponent(page.slug)}`,
      note: page.subtitle ?? undefined,
      noteLang: page.subtitleLang,
    }));
  } catch (error) {
    unstable_rethrow(error);
  }
  return (
    <CommandSearch
      links={[
        { label: t.home, href: "/" },
        { label: t.posts, href: "/posts" },
        { label: t.notes, href: "/notes" },
        { label: t.timeline, href: "/timeline" },
        { label: t.murmurs, href: "/murmurs" },
        ...(notebookEnabled ? [{ label: t.notebook, href: "/notebook" }] : []),
        ...(["yuujinchou", "projects", "friends", "says", "thinking"] as const).map((key) => ({ label: t.moreLinks[key].label, href: `/${key}`, note: t.moreLinks[key].note })),
        ...pages,
      ]}
    />
  );
}
