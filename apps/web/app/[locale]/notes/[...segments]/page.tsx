import { notFound } from "next/navigation";
import { Suspense } from "react";
import PageLoading from "@/components/page-loading";
import { noteDateMetadata, noteMetadata } from "@/lib/page-metadata";
import NoteDetail, { NoteDateDetail } from "@/components/note-detail";

// 合并 /notes/{nid}（1 段）与 /notes/{year}/{month}/{day}/{slug}（4 段）到单一 catch-all，
// 避免同级动态段 [nid] 与 [year] 命名冲突导致 next start / standalone / next dev 启动崩溃。
export async function generateMetadata({ params }: PageProps<"/[locale]/notes/[...segments]">) {
  const { segments } = await params;
  if (segments.length === 1) {
    return noteMetadata(Promise.resolve({ nid: segments[0] }));
  }
  if (segments.length === 4) {
    const [year, month, day, slug] = segments;
    return noteDateMetadata(Promise.resolve({ year, month, day, slug }));
  }
  return {};
}

async function NoteRouteBody({ params }: { params: Promise<{ segments: string[] }> }) {
  const { segments } = await params;
  if (segments.length === 1) {
    return <NoteDetail params={Promise.resolve({ nid: segments[0] })} />;
  }
  if (segments.length === 4) {
    const [year, month, day, slug] = segments;
    return <NoteDateDetail params={Promise.resolve({ year, month, day, slug })} />;
  }
  notFound();
}

export default async function NoteCatchAllPage({ params }: PageProps<"/[locale]/notes/[...segments]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NoteRouteBody params={params} />
    </Suspense>
  );
}
