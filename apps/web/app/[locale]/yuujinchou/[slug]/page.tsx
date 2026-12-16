import type { Metadata } from "next";
import { notFound } from "next/navigation";
import YuujinchouSeal from "@/components/yuujinchou-seal";
import { YuujinchouObservatoryStatic, YuujinchouState } from "@/components/yuujinchou-states";
import { getLocale } from "@/lib/i18n/server";
import { yuujinchouCharacterMetadata } from "@/lib/page-metadata";
import { getYuujinchouCharacterForRequest } from "@/lib/yuujinchou-data";

// 发流前就把数据读完：不存在的、草稿的同行者返回真实的 404（同 notebook/page.tsx）
export const instant = false;

export async function generateMetadata({ params }: { params: Promise<{ locale: string; slug: string }> }): Promise<Metadata> {
  return yuujinchouCharacterMetadata(params);
}

export default async function YuujinchouCharacterPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { slug } = await params;
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    notFound();
  }
  const result = await getYuujinchouCharacterForRequest(decoded, await getLocale());
  switch (result.status) {
    case "ok":
      return <YuujinchouObservatoryStatic view={result.view} roster={result.roster} />;
    case "locked":
      // 没解锁：只把 slug 和站长写的提示交给封印页，名字、立绘、记忆、commentRefId 都不进页面
      return <YuujinchouSeal slug={result.slug} lockHint={result.lockHint} />;
    case "not_found":
      notFound();
    case "unconfigured":
      return <YuujinchouState kind="unconfigured" />;
    case "error":
      console.error(`[yuujinchou] failed to load character (code=${result.code})`);
      return <YuujinchouState kind="error" retryHref={`/yuujinchou/${encodeURIComponent(decoded)}`} />;
  }
}
