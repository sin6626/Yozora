import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import BackLink from "@/components/back-link";
import Link from "@/components/locale-provider";
import LoadError from "@/components/load-error";
import PageLoading from "@/components/page-loading";
import { ThinkingLog } from "@/components/thinking-list";
import { getCategories, getRecentlyById } from "@/lib/blog-data";
import { excerpt } from "@/lib/excerpt";
import { getT } from "@/lib/i18n/server";

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/thinking/[id]">): Promise<Metadata> {
  const { id } = await params;
  const t = await getT();
  if (!OBJECT_ID_RE.test(id)) {
    return { title: t.thinking.title };
  }
  try {
    const item = await getRecentlyById(id);
    if (!item) return { title: t.thinking.title };
    const summary = excerpt(item.content, 80);
    return {
      title: summary ? `${summary} - ${t.thinking.title}` : t.thinking.title,
      description: summary || t.thinking.note,
    };
  } catch (error) {
    unstable_rethrow(error);
    return { title: t.thinking.title };
  }
}

async function ThinkingDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getT();
  if (!OBJECT_ID_RE.test(id)) notFound();
  let item: Awaited<ReturnType<typeof getRecentlyById>>;
  let categories: Awaited<ReturnType<typeof getCategories>>;
  try {
    [item, categories] = await Promise.all([getRecentlyById(id), getCategories()]);
  } catch (error) {
    unstable_rethrow(error);
    return <LoadError what={t.thinking.title} href={`/thinking/${id}`} />;
  }
  if (!item) notFound();

  return (
    <>
      <header className="page-heading">
        <div className="detail-top">
          <BackLink />
          <nav className="detail-crumb" aria-label={t.list.crumb}>
            <Link href="/thinking">{t.thinking.title}</Link>
          </nav>
        </div>
        <h1>{t.thinking.title}</h1>
        <p className="post-meta">{t.thinking.note}</p>
      </header>
      <div className="post-list-content">
        <ThinkingLog items={[item]} categories={categories} defaultOpenComments />
      </div>
    </>
  );
}

export default function ThinkingDetailPage({
  params,
}: PageProps<"/[locale]/thinking/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <ThinkingDetail params={params} />
    </Suspense>
  );
}
