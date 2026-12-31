"use server";

import { searchNotes, searchPosts } from "../lib/blog-data";
import { noteHref, postHref } from "../lib/content-urls";
import { getSiteLocales } from "../lib/i18n/data";

export type SearchHit = { id: string; href: string; title: string; titleLang?: "zh-CN"; created: string; meta?: string };
export type SearchResult = { posts: SearchHit[]; notes: SearchHit[]; postTotal: number; noteTotal: number };

// ⌘K 搜索弹窗的服务端部分：文章和手记一起搜（Core 的搜索接口，复用 blog-data 的 60 秒缓存），
// 外文页面把标题和分类名换成译文。读取失败返回 null，由弹窗显示“搜索失败”。
export async function quickSearch(keyword: string, lang: string): Promise<SearchResult | null> {
  const query = typeof keyword === "string" ? keyword.trim().slice(0, 100) : "";
  if (!query) return { posts: [], notes: [], postTotal: 0, noteTotal: 0 };
  // 语言来自浏览器，只认后台开着的，免得随便一个值都去 Core 读一遍、占一份缓存
  const contentLang = (await getSiteLocales()).includes(lang) ? lang : "zh";
  try {
    const [posts, notes] = await Promise.all([searchPosts(query, contentLang), searchNotes(query, contentLang)]);
    return {
      posts: posts.data.flatMap((post) => post.category && post.slug
        ? [{ id: post.id, href: postHref(post.category.slug, post.slug), title: post.title, titleLang: post.titleLang, created: post.created, meta: post.category.name }]
        : []),
      notes: notes.data.map((note) => ({ id: note.id, href: noteHref(note), title: note.title, titleLang: note.titleLang, created: note.created })),
      postTotal: posts.total,
      noteTotal: notes.total,
    };
  } catch {
    return null;
  }
}
