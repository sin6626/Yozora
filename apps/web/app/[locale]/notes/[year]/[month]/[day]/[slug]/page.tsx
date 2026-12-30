import { Suspense } from "react";
import PageLoading from "@/components/page-loading";
import { noteDateMetadata } from "@/lib/page-metadata";
import { NoteDateDetail } from "@/components/note-detail";

export function generateMetadata({ params }: PageProps<"/[locale]/notes/[year]/[month]/[day]/[slug]">) {
  return noteDateMetadata(params);
}

export default async function NoteDatePage({ params }: PageProps<"/[locale]/notes/[year]/[month]/[day]/[slug]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NoteDateDetail params={params} />
    </Suspense>
  );
}
