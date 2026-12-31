import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import NotebookList from "@/components/notebook-list";
import { getT } from "@/lib/i18n/server";
import { isNotebookConfigured } from "@/lib/notebook-data";

// 在 cacheComponents 模式下允许发流前校验 searchParams 与数据，使无效 ?id= 或非法/超界 ?page= 返回真实 HTTP 404
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const [{ notebook: t }, configured] = await Promise.all([
    getT(),
    isNotebookConfigured().catch((error) => { unstable_rethrow(error); return false; }),
  ]);
  return {
    title: t.title,
    description: t.note,
    ...(configured
      ? {
          alternates: {
            types: {
              "application/rss+xml": [{ url: "/notebook/feed.xml", title: t.title }],
            },
          },
        }
      : {}),
  };
}

export default async function NotebookPage({ searchParams }: PageProps<"/[locale]/notebook">) {
  return <NotebookList searchParams={searchParams} />;
}
