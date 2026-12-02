import { Maximize2 } from "lucide-react";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { notFound, unstable_rethrow } from "next/navigation";
import { formatTime } from "../lib/date";
import { htmlLang } from "../lib/i18n/config";
import { getLocale, getT } from "../lib/i18n/server";
import {
  NOTEBOOK_PAGE_SIZE,
  collectNotebookTags,
  computeNotebookActivity,
  countNotebookViews,
  getNotebookErrorCode,
  notebookHref,
  paginateNotebookEntries,
  parseNotebookStrictQuery,
  toShanghaiDateKey,
  type NotebookEntry,
  type NotebookIndex,
  type NotebookMediaView,
  type NotebookProfile,
} from "../lib/notebook";
import {
  NOTEBOOK_PROXY_FAILURE_HEADER,
  loadNotebookIndex,
  verifyNotebookProxyFailureToken,
} from "../lib/notebook-data";
import ImageLightbox from "./image-lightbox";
import LoadError from "./load-error";
import Link from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";
import NotebookBody from "./notebook-body";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookMedia, { NotebookEntryMediaScope, NotebookGalleryButton } from "./notebook-media";
import NotebookWorkspace, { type NotebookClientEntry } from "./notebook-workspace";
import "./details-sidebar.css";
import "./notebook.css";

const PAGE_SIZE = NOTEBOOK_PAGE_SIZE;

export { notebookHref };

type SearchParams = Promise<{
  page?: string | string[];
  tag?: string | string[];
  id?: string | string[];
  view?: string | string[];
  day?: string | string[];
}>;

function formatEntryTimeMap(entries: readonly NotebookEntry[], lang: string, currentYear: string): Record<string, string> {
  const sameYearDate = new Intl.DateTimeFormat(lang, {
    month: "short",
    day: "numeric",
    timeZone: "Asia/Shanghai",
  });
  const fullDate = new Intl.DateTimeFormat(lang, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Shanghai",
  });
  const times: Record<string, string> = {};
  for (const entry of entries) {
    const dayKey = toShanghaiDateKey(entry.publishedAt);
    const entryYear = dayKey.slice(0, 4);
    const date = new Date(entry.publishedAt);
    const formattedDate = entryYear === currentYear ? sameYearDate.format(date) : fullDate.format(date);
    times[entry.id] = `${formattedDate} ${formatTime(entry.publishedAt)}`;
  }
  return times;
}

// 供 /debug 样本与单测复用的方向 B 微流卡片时间线
export async function NotebookStream({
  entries,
  profile,
  activeTag,
  activeView = "all",
  activeDay,
  singleId,
  referenceYear,
  sampleImageSrcs,
}: {
  entries: readonly NotebookEntry[];
  profile?: NotebookProfile;
  activeTag?: string;
  activeView?: NotebookMediaView;
  activeDay?: string;
  singleId?: string;
  referenceYear?: string;
  sampleImageSrcs?: Readonly<Record<string, readonly string[]>>;
}) {
  const [locale, { notebook: t }] = await Promise.all([getLocale(), getT()]);
  const lang = htmlLang(locale);
  const currentYear = referenceYear ?? (entries[0] ? toShanghaiDateKey(entries[0].publishedAt).slice(0, 4) : "");
  const times = formatEntryTimeMap(entries, lang, currentYear);
  const hasAvatar = Boolean(profile?.avatar);

  return (
    <ImageLightbox itemSelector=".notebook-zoom" groupSelector=".notebook-entry">
      <ol className="notebook-stream">
        {entries.map((entry) => {
          const dayKey = toShanghaiDateKey(entry.publishedAt);
          const isSingle = singleId === entry.id;

          return (
            <li key={entry.id} className="notebook-entry-item" data-entry-date={dayKey}>
              <article
                id={`entry-${entry.id}`}
                className="notebook-entry"
                data-has-avatar={hasAvatar ? "" : undefined}
              >
                {profile?.avatar && (
                  <NotebookAvatar avatar={profile.avatar} name={profile.name} className="notebook-row-avatar" />
                )}
                <NotebookEntryMediaScope>
                  <div className="notebook-entry-main">
                    <header className="notebook-entry-head">
                      {profile && (
                        <>
                          <span className="notebook-author" lang="zh-CN">
                            {profile.name}
                          </span>
                          {profile.handle && <span className="notebook-handle">{profile.handle}</span>}
                          <span className="notebook-head-dot" aria-hidden="true">
                            ·
                          </span>
                        </>
                      )}
                      <Link href={`/notebook?id=${encodeURIComponent(entry.id)}`} className="notebook-time">
                        <time dateTime={entry.publishedAt}>{times[entry.id]}</time>
                      </Link>
                    </header>

                    <NotebookBody content={entry.content} />
                    <NotebookMedia images={entry.images} overrideSrcs={sampleImageSrcs?.[entry.id]} />

                    <footer className="notebook-entry-foot">
                      {entry.tags.length > 0 ? (
                        <ul className="notebook-entry-tags" aria-label={t.tagsLabel}>
                          {entry.tags.map((tag) => {
                            const selected = activeTag === tag;
                            return (
                              <li key={tag}>
                                <Link
                                  href={notebookHref({
                                    view: activeView,
                                    day: activeDay,
                                    tag: selected ? undefined : tag,
                                    page: 1,
                                  })}
                                  className="notebook-entry-tag"
                                  aria-current={selected ? "page" : undefined}
                                  lang="zh-CN"
                                >
                                  #{tag}
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <span />
                      )}

                      <div className="notebook-entry-actions">
                        {entry.images.length > 0 && <NotebookGalleryButton total={entry.images.length} />}
                        <Link
                          href={isSingle ? "/notebook" : `/notebook?id=${encodeURIComponent(entry.id)}`}
                          className="notebook-act-btn"
                        >
                          <span className="notebook-act-icon" aria-hidden="true">
                            <Maximize2 size={14} strokeWidth={1.5} />
                          </span>
                          <span>{isSingle ? t.backAll : t.singleShort}</span>
                        </Link>
                        <NotebookCopyLink id={entry.id} />
                      </div>
                    </footer>
                  </div>
                </NotebookEntryMediaScope>
              </article>
            </li>
          );
        })}
      </ol>
    </ImageLightbox>
  );
}

export default async function NotebookList({ searchParams }: { searchParams: SearchParams }) {
  const [rawSearch, reqHeaders, locale, { notebook: t }] = await Promise.all([
    searchParams,
    headers(),
    getLocale(),
    getT(),
  ]);
  const parsed = parseNotebookStrictQuery(rawSearch);
  if (!parsed) notFound();

  const { page, id: entryId, view: effectiveView, day: effectiveDay, tag: activeTag } = parsed;

  const pageHref = (number: number) =>
    notebookHref({
      id: entryId,
      view: effectiveView,
      day: effectiveDay,
      tag: activeTag,
      page: number,
    });

  let index: NotebookIndex;
  try {
    const proxyFailure = verifyNotebookProxyFailureToken(reqHeaders.get(NOTEBOOK_PROXY_FAILURE_HEADER));
    if (proxyFailure) throw proxyFailure;
    index = await loadNotebookIndex();
  } catch (error) {
    unstable_rethrow(error);
    console.error(`[notebook] failed to load index (code=${getNotebookErrorCode(error)})`);
    return <LoadError what={t.title} href={pageHref(page)} />;
  }

  const now = new Date();
  const currentYear = toShanghaiDateKey(now).slice(0, 4);
  const allTags = collectNotebookTags(index.entries);
  const viewCounts = countNotebookViews(index.entries);
  const activity = computeNotebookActivity(index.entries, { days: 14, endDate: now });
  const { data: initialEntries, pagination } = paginateNotebookEntries(index.entries, {
    page,
    size: PAGE_SIZE,
    tag: activeTag,
    view: effectiveView,
    day: effectiveDay,
    id: entryId,
  });

  if (entryId && initialEntries.length === 0) notFound();
  if (!entryId && page > pagination.totalPage) notFound();

  const lang = htmlLang(locale);
  const formattedTimes = formatEntryTimeMap(index.entries, lang, currentYear);
  const renderedBodies: Record<string, ReactNode> = {};
  const clientEntries: NotebookClientEntry[] = index.entries.map((entry) => {
    renderedBodies[entry.id] = <NotebookBody content={entry.content} />;
    return {
      id: entry.id,
      publishedAt: entry.publishedAt,
      ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      tags: entry.tags,
      images: entry.images,
    };
  });

  return (
    <NotebookWorkspace
      profile={index.profile}
      allEntries={clientEntries}
      renderedBodies={renderedBodies}
      formattedTimes={formattedTimes}
      allTags={allTags}
      viewCounts={viewCounts}
      activity={activity}
      initialFilter={{
        view: effectiveView,
        ...(activeTag ? { tag: activeTag } : {}),
        ...(effectiveDay ? { day: effectiveDay } : {}),
        ...(entryId ? { id: entryId } : {}),
        page,
      }}
    />
  );
}
