import type { Metadata } from "next";
import { Suspense } from "react";
import PageLoading from "@/components/page-loading";
import { YuujinchouObservatoryStatic, YuujinchouState } from "@/components/yuujinchou-states";
import { getLocale } from "@/lib/i18n/server";
import { yuujinchouIndexMetadata } from "@/lib/page-metadata";
import { getYuujinchouDefaultPage } from "@/lib/yuujinchou-data";

export async function generateMetadata(): Promise<Metadata> {
  return yuujinchouIndexMetadata();
}

// 友人帐观星台入口：默认看按 order 排第一位的公开同行者；没有公开的、没接仓库、这次没读到，各显示一种状态
async function Observatory() {
  const result = await getYuujinchouDefaultPage(await getLocale());
  switch (result.status) {
    case "ok":
      return <YuujinchouObservatoryStatic view={result.view} roster={result.roster} />;
    case "error":
      console.error(`[yuujinchou] failed to load index (code=${result.code})`);
      return <YuujinchouState kind="error" retryHref="/yuujinchou" />;
    default:
      return <YuujinchouState kind={result.status} />;
  }
}

export default function YuujinchouPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Observatory />
    </Suspense>
  );
}
