import { headers } from "next/headers";
import { notFound, unstable_rethrow } from "next/navigation";
import { htmlLang } from "../lib/i18n/config";
import { getLocale, getT } from "../lib/i18n/server";
import {
  getNotebookErrorCode,
  isNotebookComicEntry,
  notebookEntryTitle,
  notebookHref,
  notebookMediaUrl,
  parseNotebookQuery,
  type NotebookEntry,
  type NotebookIndex,
  type NotebookProfile,
} from "../lib/notebook";
import { NOTEBOOK_PROXY_FAILURE_HEADER, loadNotebookIndex, verifyNotebookProxyFailureToken } from "../lib/notebook-data";
import LoadError from "./load-error";
import NotebookBody from "./notebook-body";
import NotebookBook, { type NotebookBookEntry } from "./notebook-book";

const timeZone = "Asia/Shanghai";

// 把索引里的条目（从新到旧）整理成本子要的样子（从早到晚，像真的一页页往后写）。sampleSrcs 只给 /debug 示例用，不走媒体代理
function toBookEntries(entries: readonly NotebookEntry[], lang: string, sampleSrcs?: Readonly<Record<string, readonly string[]>>): NotebookBookEntry[] {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang, { timeZone, ...options });
  const year = format({ year: "numeric" });
  const monthDay = format({ month: "long", day: "numeric" });
  const fullDate = format({ year: "numeric", month: "long", day: "numeric" });
  const clock = format({ hour: "numeric", minute: "2-digit", hour12: true, dayPeriod: "short" });
  const short = format({ month: "numeric", day: "numeric" });
  const newest = entries[0] && year.format(new Date(entries[0].publishedAt));
  return entries.toReversed().map((entry) => {
    const at = new Date(entry.publishedAt);
    return {
      id: entry.id,
      title: notebookEntryTitle(entry),
      publishedAt: entry.publishedAt,
      date: (year.format(at) === newest ? monthDay : fullDate).format(at),
      shortDate: short.format(at),
      time: clock.format(at),
      tags: entry.tags,
      comic: isNotebookComicEntry(entry),
      images: entry.images.map((image, index) => ({
        src: sampleSrcs?.[entry.id]?.[index] ?? notebookMediaUrl(image),
        alt: image.alt ?? "",
        width: image.width,
        height: image.height,
      })),
      body: <NotebookBody content={entry.content} />,
    };
  });
}

export async function NotebookVolume({ entries, profile, openId, sampleSrcs }: {
  entries: readonly NotebookEntry[];
  profile?: NotebookProfile;
  openId?: string;
  sampleSrcs?: Readonly<Record<string, readonly string[]>>;
}) {
  const lang = htmlLang(await getLocale());
  // 封面内侧写的“从哪天写起”：最早那一条的日期
  const first = entries.at(-1);
  const since = first && new Intl.DateTimeFormat(lang, { timeZone, year: "numeric", month: "numeric", day: "numeric" }).format(new Date(first.publishedAt));
  // key：站内换到另一条的链接时，从那一条重新打开
  return <NotebookBook key={openId ?? ""} entries={toBookEntries(entries, lang, sampleSrcs)} profile={profile} since={since} openId={openId} />;
}

export default async function NotebookList({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const [query, requestHeaders, { notebook: t }] = await Promise.all([searchParams.then(parseNotebookQuery), headers(), getT()]);
  if (!query) notFound();

  let index: NotebookIndex;
  try {
    const proxyFailure = verifyNotebookProxyFailureToken(requestHeaders.get(NOTEBOOK_PROXY_FAILURE_HEADER));
    if (proxyFailure) throw proxyFailure;
    index = await loadNotebookIndex();
  } catch (error) {
    unstable_rethrow(error);
    const code = getNotebookErrorCode(error);
    if (code === "source_unconfigured") {
      return (
        <section className="page-heading" aria-label={t.title}>
          <h1>{t.unconfiguredHeading}</h1>
          <p className="post-empty">{t.unconfiguredBody}</p>
        </section>
      );
    }
    console.error(`[notebook] failed to load index (code=${code})`);
    return <LoadError what={t.title} href={notebookHref(query.id)} />;
  }
  if (query.id && !index.entries.some((entry) => entry.id === query.id)) notFound();

  return (
    <>
      <h1 className="sr-only">{t.title}</h1>
      <NotebookVolume entries={index.entries} profile={index.profile} openId={query.id} />
    </>
  );
}
