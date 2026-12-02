import { Maximize2 } from "lucide-react";
import { notFound, unstable_rethrow } from "next/navigation";
import { formatTime } from "../lib/date";
import { htmlLang } from "../lib/i18n/config";
import { getLocale, getT } from "../lib/i18n/server";
import {
  collectNotebookTags,
  computeNotebookActivity,
  countNotebookViews,
  getNotebookErrorCode,
  isNotebookId,
  paginateNotebookEntries,
  parseNotebookDay,
  parseNotebookMediaView,
  toShanghaiDateKey,
  type NotebookEntry,
  type NotebookIndex,
  type NotebookMediaView,
  type NotebookProfile,
} from "../lib/notebook";
import { loadNotebookIndex } from "../lib/notebook-data";
import ImageLightbox from "./image-lightbox";
import { ActiveFilter, Pagination, listHref } from "./list-filters";
import LoadError from "./load-error";
import Link from "./locale-provider";
import NotebookAside from "./notebook-aside";
import NotebookAvatar from "./notebook-avatar";
import NotebookBody from "./notebook-body";
import NotebookCopyLink from "./notebook-copy-link";
import NotebookMedia, { NotebookEntryMediaScope, NotebookGalleryButton } from "./notebook-media";
import "./details-sidebar.css";
import "./notebook.css";

const PAGE_SIZE = 20;

type SearchParams = Promise<{
  page?: string | string[];
  tag?: string | string[];
  id?: string | string[];
  view?: string | string[];
  day?: string | string[];
}>;

export function notebookHref({
  tag,
  view,
  day,
  id,
  page = 1,
}: {
  tag?: string;
  view?: NotebookMediaView;
  day?: string;
  id?: string;
  page?: number;
}) {
  if (id) return `/notebook?id=${encodeURIComponent(id)}`;
  const filter: Record<string, string> = {};
  if (view && view !== "all") filter.view = view;
  if (day) filter.day = day;
  if (tag) filter.tag = tag;
  return listHref("/notebook", filter, page);
}

// 供真实页面与 /debug 样本复用的方向 B 微流卡片时间线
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

  const hasAvatar = Boolean(profile?.avatar);

  return (
    <ImageLightbox itemSelector=".notebook-zoom" groupSelector=".notebook-entry">
      <ol className="notebook-stream">
        {entries.map((entry) => {
          const dayKey = toShanghaiDateKey(entry.publishedAt);
          const entryYear = dayKey.slice(0, 4);
          const date = new Date(entry.publishedAt);
          const formattedDate = entryYear === currentYear ? sameYearDate.format(date) : fullDate.format(date);
          const formattedTime = `${formattedDate} ${formatTime(entry.publishedAt)}`;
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
                        <time dateTime={entry.publishedAt}>{formattedTime}</time>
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
  const [
    { page: rawPage = "1", tag: rawTag, id: rawId, view: rawView, day: rawDay },
    { notebook: t, list },
  ] = await Promise.all([searchParams, getT()]);

  if (typeof rawPage !== "string" || !/^[1-9]\d*$/.test(rawPage)) notFound();
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page)) notFound();

  let entryId: string | undefined;
  if (rawId !== undefined) {
    if (typeof rawId !== "string" || !isNotebookId(rawId) || page !== 1) notFound();
    entryId = rawId;
  }

  let activeView: NotebookMediaView = "all";
  if (rawView !== undefined) {
    if (typeof rawView !== "string" || !rawView) notFound();
    const parsedView = parseNotebookMediaView(rawView);
    if (!parsedView) notFound();
    activeView = parsedView;
  }

  let activeDay: string | undefined;
  if (rawDay !== undefined) {
    if (typeof rawDay !== "string") notFound();
    const parsedDay = parseNotebookDay(rawDay);
    if (!parsedDay) notFound();
    activeDay = parsedDay;
  }

  // 标签按原名匹配不做截断；显式出现空/纯空白或重复参数（数组）一律 404，不静默回落
  let parsedTag: string | undefined;
  if (rawTag !== undefined) {
    if (typeof rawTag !== "string" || !rawTag.trim()) notFound();
    parsedTag = rawTag.trim();
  }
  const activeTag = entryId ? undefined : parsedTag;
  const effectiveView: NotebookMediaView = entryId ? "all" : activeView;
  const effectiveDay = entryId ? undefined : activeDay;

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
  const { data: entries, pagination } = paginateNotebookEntries(index.entries, {
    page,
    size: PAGE_SIZE,
    tag: activeTag,
    view: effectiveView,
    day: effectiveDay,
    id: entryId,
  });

  if (entryId && entries.length === 0) notFound();
  if (!entryId && page > pagination.totalPage) notFound();

  const viewLabel = effectiveView === "media" ? t.viewMedia : effectiveView === "comic" ? t.viewComic : t.allEntries;
  const activeFilterCount = Number(Boolean(effectiveDay)) + Number(Boolean(activeTag)) + Number(effectiveView !== "all");
  const hasFilters = Boolean(entryId || activeFilterCount > 0);

  return (
    <div className="notebook-shell">
      <NotebookAside
        profile={index.profile}
        allTags={allTags}
        viewCounts={viewCounts}
        activity={activity}
        activeView={effectiveView}
        activeTag={activeTag}
        activeDay={effectiveDay}
        entryId={entryId}
        href={notebookHref}
        t={t}
        clearFilterTitle={list.clearFilter}
      />

      <div className="notebook-main">
        <div className="notebook-topbar">
          <h2 className="notebook-topbar-title">{entryId ? t.singleEntry : viewLabel}</h2>
          <span className="notebook-topbar-count notebook-tnum">
            {entryId ? t.singleEntry : t.showing(pagination.total, index.entries.length)}
          </span>
        </div>

        {hasFilters && (
          <div className="notebook-active-filters">
            {entryId && <ActiveFilter label={t.singleEntry} clearHref="/notebook" />}
            {!entryId && effectiveView !== "all" && (
              <ActiveFilter
                label={`${t.viewPrefix}${viewLabel}`}
                clearHref={notebookHref({ tag: activeTag, day: effectiveDay, page: 1 })}
              />
            )}
            {!entryId && effectiveDay && (
              <ActiveFilter
                label={`${t.dayPrefix}${effectiveDay}`}
                clearHref={notebookHref({ view: effectiveView, tag: activeTag, page: 1 })}
              />
            )}
            {!entryId && activeTag && (
              <ActiveFilter
                label={
                  <>
                    {t.tagPrefix}
                    <span lang="zh-CN">{activeTag}</span>
                  </>
                }
                clearHref={notebookHref({ view: effectiveView, day: effectiveDay, page: 1 })}
              />
            )}
            {!entryId && activeFilterCount > 1 && (
              <Link href="/notebook" className="notebook-clear-all">
                {t.clearAll}
              </Link>
            )}
          </div>
        )}

        {entries.length > 0 ? (
          <NotebookStream
            entries={entries}
            profile={index.profile}
            activeTag={activeTag}
            activeView={effectiveView}
            activeDay={effectiveDay}
            singleId={entryId}
            referenceYear={currentYear}
          />
        ) : (
          <p className="post-empty">{activeFilterCount > 0 ? (activeTag && activeFilterCount === 1 ? t.tagEmpty : t.filterEmpty) : t.empty}</p>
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
    </div>
  );
}
