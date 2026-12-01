import { Rss } from "lucide-react";
import { notFound, unstable_rethrow } from "next/navigation";
import { formatDate, formatTime } from "../lib/date";
import { htmlLang } from "../lib/i18n/config";
import { getLocale, getT } from "../lib/i18n/server";
import {
  collectNotebookTags,
  getNotebookErrorCode,
  isNotebookId,
  paginateNotebookEntries,
  type NotebookEntry,
  type NotebookIndex,
} from "../lib/notebook";
import { loadNotebookIndex } from "../lib/notebook-data";
import ImageLightbox from "./image-lightbox";
import { ActiveFilter, Pagination, listHref } from "./list-filters";
import LoadError from "./load-error";
import Link from "./locale-provider";
import NotebookBody from "./notebook-body";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookMedia from "./notebook-media";
import "./details-sidebar.css";
import "./notebook.css";

const PAGE_SIZE = 20;

type SearchParams = Promise<{
  page?: string | string[];
  tag?: string | string[];
  id?: string | string[];
}>;

// 按东八区日期分组（列表本身已按 publishedAt 倒序排列）
function groupEntriesByDay(entries: readonly NotebookEntry[]) {
  const days: { key: string; year: string; entries: NotebookEntry[] }[] = [];
  for (const entry of entries) {
    const key = formatDate(entry.publishedAt);
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, year: key.slice(0, 4), entries: [entry] });
  }
  return days;
}

// 供真实页面与 /debug 样本复用的纯渲染时间线组件
export async function NotebookStream({
  entries,
  activeTag,
  sampleImageSrcs,
}: {
  entries: readonly NotebookEntry[];
  activeTag?: string;
  sampleImageSrcs?: Readonly<Record<string, readonly string[]>>;
}) {
  const days = groupEntriesByDay(entries);
  const [locale, { notebook: t }] = await Promise.all([getLocale(), getT()]);
  const dayFormatter = new Intl.DateTimeFormat(htmlLang(locale), {
    month: "long",
    day: "numeric",
    timeZone: "Asia/Shanghai",
  });
  const weekdayFormatter = new Intl.DateTimeFormat(htmlLang(locale), {
    weekday: "short",
    timeZone: "Asia/Shanghai",
  });

  return (
    <ImageLightbox itemSelector=".notebook-zoom" groupSelector=".notebook-entry">
      <div className="notebook-stream">
        {days.map((day, dayIndex) => {
          const date = new Date(day.entries[0].publishedAt);
          const showYear = dayIndex === 0 || days[dayIndex - 1].year !== day.year;
          return (
            <section key={day.key} className="notebook-day" aria-label={t.day(day.year, dayFormatter.format(date))}>
              <h2 className="notebook-date">
                {showYear && <span className="notebook-year">{day.year}</span>}
                <span>{dayFormatter.format(date)}</span>
                <small>{weekdayFormatter.format(date)}</small>
              </h2>
              <ol className="notebook-entries">
                {day.entries.map((entry) => (
                  <li key={entry.id} className="notebook-entry-item">
                    <article id={`entry-${entry.id}`} className="notebook-entry">
                      <header className="notebook-entry-meta">
                        <Link
                          href={`/notebook?id=${encodeURIComponent(entry.id)}`}
                          className="notebook-time"
                        >
                          <time dateTime={entry.publishedAt}>{formatTime(entry.publishedAt)}</time>
                        </Link>
                        <NotebookCopyLink id={entry.id} />
                      </header>
                      <NotebookBody content={entry.content} />
                      <NotebookMedia images={entry.images} overrideSrcs={sampleImageSrcs?.[entry.id]} />
                      {entry.tags.length > 0 && (
                        <ul className="notebook-entry-tags" aria-label={t.tagsLabel}>
                          {entry.tags.map((tag) => (
                            <li key={tag}>
                              <Link
                                href={listHref("/notebook", { tag }, 1)}
                                className="notebook-entry-tag"
                                aria-current={activeTag === tag ? "page" : undefined}
                                lang="zh-CN"
                              >
                                #{tag}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </article>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>
    </ImageLightbox>
  );
}

export default async function NotebookList({ searchParams }: { searchParams: SearchParams }) {
  const [{ page: rawPage = "1", tag: rawTag, id: rawId }, { notebook: t, list }] = await Promise.all([searchParams, getT()]);

  if (typeof rawPage !== "string" || !/^[1-9]\d*$/.test(rawPage)) notFound();
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page)) notFound();

  let entryId: string | undefined;
  if (rawId !== undefined) {
    if (typeof rawId !== "string" || !isNotebookId(rawId) || page !== 1) notFound();
    entryId = rawId;
  }

  // 标签按原名匹配不做截断，确保清单内任意合法标签生成的筛选链接均可准确命中
  const activeTag = !entryId && typeof rawTag === "string" && rawTag.trim() ? rawTag.trim() : undefined;

  const pageHref = (number: number) =>
    entryId
      ? `/notebook?id=${encodeURIComponent(entryId)}`
      : listHref("/notebook", activeTag ? { tag: activeTag } : {}, number);

  let index: NotebookIndex;
  try {
    index = await loadNotebookIndex();
  } catch (error) {
    unstable_rethrow(error);
    console.error(`[notebook] failed to load index (code=${getNotebookErrorCode(error)})`);
    return <LoadError what={t.title} href={pageHref(page)} />;
  }

  const allTags = collectNotebookTags(index.entries);
  const { data: entries, pagination } = paginateNotebookEntries(index.entries, {
    page,
    size: PAGE_SIZE,
    tag: activeTag,
    id: entryId,
  });

  if (entryId && entries.length === 0) notFound();
  if (!entryId && page > pagination.totalPage) notFound();

  return (
    <>
      <header className="page-heading notebook-heading">
        <div className="notebook-heading-row">
          <h1>{t.title}</h1>
          <a className="notebook-rss-link" href="/notebook/feed.xml" aria-label={t.rssLabel}>
            <span className="notebook-icon-box" aria-hidden="true">
              <Rss size={18} strokeWidth={1.5} />
            </span>
            <span>{t.rss}</span>
          </a>
        </div>
        <p className="post-meta">{entryId ? t.singleEntry : t.count(pagination.total)}</p>
      </header>
      <div className="post-list-content notebook-content">
        {!entryId && allTags.length > 0 && (
          <nav className="notebook-tags" aria-label={t.tagsLabel}>
            <Link href="/notebook" className="notebook-tag-chip" aria-current={!activeTag ? "page" : undefined}>
              {t.all}
            </Link>
            {allTags.map((item) => {
              const selected = activeTag === item.name;
              return (
                <Link
                  key={item.name}
                  href={selected ? "/notebook" : listHref("/notebook", { tag: item.name }, 1)}
                  className="notebook-tag-chip"
                  aria-current={selected ? "page" : undefined}
                  title={selected ? list.clearFilter : undefined}
                >
                  <span lang="zh-CN">{item.name}</span>
                  <span className="tag-count">{item.count}</span>
                </Link>
              );
            })}
          </nav>
        )}

        {activeTag && (
          <div className="notebook-active-filter">
            <ActiveFilter
              label={
                <>
                  {t.tagPrefix}
                  <span lang="zh-CN">{activeTag}</span>
                </>
              }
              clearHref="/notebook"
            />
          </div>
        )}

        {entryId && (
          <div className="notebook-active-filter">
            <ActiveFilter label={t.singleEntry} clearHref="/notebook" />
          </div>
        )}

        {entries.length > 0 ? (
          <NotebookStream entries={entries} activeTag={activeTag} />
        ) : (
          <p className="post-empty">{activeTag ? t.tagEmpty : t.empty}</p>
        )}

        {!entryId && (
          <Pagination
            label={t.title}
            page={page}
            totalPage={pagination.totalPage}
            href={pageHref}
            prevText={t.newer}
            nextText={t.older}
          />
        )}
      </div>
    </>
  );
}
