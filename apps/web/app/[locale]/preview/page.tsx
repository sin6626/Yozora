import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import PageLoading from "@/components/page-loading";
import PreviewReceiver from "@/components/preview-receiver";
import { getSiteUrl } from "@/lib/blog-data";
import { isAllowedPreviewOrigin, resolveAllowedPreviewOrigins } from "@/lib/preview-protocol";

export const metadata: Metadata = {
  title: "实时预览",
  robots: { index: false, follow: false },
};

async function PreviewContent({
  searchParams,
}: {
  searchParams: Promise<{ origin?: string | string[]; key?: string | string[] }>;
}) {
  // 预览页严禁进入静态或公共缓存，每次请求动态校验来源白名单。
  await connection();
  const [params, siteUrl] = await Promise.all([
    searchParams,
    getSiteUrl().catch(() => null),
  ]);
  const origin = typeof params.origin === "string" ? params.origin : null;
  const key = typeof params.key === "string" && params.key.trim() ? params.key.trim() : null;
  const allowedOrigins = resolveAllowedPreviewOrigins(process.env, siteUrl);
  const authorizedOrigin = isAllowedPreviewOrigin(origin, allowedOrigins) ? origin : null;
  return <PreviewReceiver allowedOrigin={authorizedOrigin} previewKey={authorizedOrigin ? key : null} />;
}

export default function PreviewPage({
  searchParams,
}: PageProps<"/[locale]/preview">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <PreviewContent searchParams={searchParams} />
    </Suspense>
  );
}
