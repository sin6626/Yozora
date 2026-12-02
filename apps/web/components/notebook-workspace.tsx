"use client";

import { Maximize2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { localizeHref } from "../lib/i18n/config";
import {
  notebookHref,
  paginateNotebookEntries,
  parseNotebookSearch,
  toShanghaiDateKey,
  type NotebookActivitySummary,
  type NotebookEntry,
  type NotebookFilterState,
  type NotebookMediaView,
  type NotebookProfile,
} from "../lib/notebook";
import ImageLightbox from "./image-lightbox";
import { useLocale, useT } from "./locale-provider";
import NotebookAside from "./notebook-aside";
import NotebookAvatar from "./notebook-avatar";
import NotebookCopyLink from "./notebook-copy-link";
import { isPlainLeftClick, useGlidingIndicator, type GlideRect } from "./notebook-glide";
import NotebookMedia, { NotebookEntryMediaScope, NotebookGalleryButton } from "./notebook-media";

const PAGE_SIZE = 20;

export type NotebookClientEntry = Omit<NotebookEntry, "content">;

function glideBoxStyle(rect: GlideRect): CSSProperties {
  return {
    transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
}

function sameFilter(a: NotebookFilterState, b: NotebookFilterState): boolean {
  return a.view === b.view && a.tag === b.tag && a.day === b.day && a.id === b.id && a.page === b.page;
}

function filterKeyOf(filter: NotebookFilterState): string {
  return filter.id ? `id:${filter.id}` : `v:${filter.view}|d:${filter.day ?? ""}|t:${filter.tag ?? ""}|p:${filter.page}`;
}

type NavigateOptions = {
  fromKeyboard?: boolean;
  focusTarget?: "single" | "topbar";
};

// 底行右侧轻量操作组（N 张图 / 单条 / 复制直链），共享焦点悬浮微背板
function NotebookActionRow({
  entryId,
  imageCount,
  isSingle,
  onNavigate,
}: {
  entryId: string;
  imageCount: number;
  isSingle: boolean;
  onNavigate: (next: NotebookFilterState, options?: NavigateOptions) => void;
}) {
  const locale = useLocale();
  const { notebook: t } = useT();
  const glide = useGlidingIndicator<HTMLDivElement>({ activeKey: null, returnToActive: false });
  const singleTarget: NotebookFilterState = isSingle
    ? { view: "all", page: 1 }
    : { view: "all", id: entryId, page: 1 };
  const singleHref = localizeHref(notebookHref(singleTarget), locale);

  return (
    <div className="notebook-entry-actions" {...glide.bindContainer()}>
      {glide.focus && (
        <span
          className="notebook-act-hover"
          aria-hidden="true"
          data-gliding={glide.focus.gliding ? "true" : undefined}
          style={glideBoxStyle(glide.focus.rect)}
        />
      )}
      {imageCount > 0 && (
        <span className="notebook-act-slot" {...glide.bindItem("gallery")}>
          <NotebookGalleryButton total={imageCount} />
        </span>
      )}
      <a
        href={singleHref}
        className="notebook-act-btn notebook-single-toggle"
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          onNavigate(singleTarget, {
            fromKeyboard: event.detail === 0,
            focusTarget: singleTarget.id ? "single" : "topbar",
          });
        }}
        {...glide.bindItem("single")}
      >
        <span className="notebook-act-icon" aria-hidden="true">
          <Maximize2 size={14} strokeWidth={1.5} />
        </span>
        <span>{isSingle ? t.backAll : t.singleShort}</span>
      </a>
      <span className="notebook-act-slot" {...glide.bindItem("copy")}>
        <NotebookCopyLink id={entryId} />
      </span>
    </div>
  );
}

// 左稳右动客户端工作区：左侧档案/星图/视图/标签基于全量条目恒定不动，右侧内容流随筛选平滑瞬切
export default function NotebookWorkspace({
  profile,
  allEntries,
  renderedBodies,
  formattedTimes,
  allTags,
  viewCounts,
  activity,
  initialFilter,
}: {
  profile?: NotebookProfile;
  allEntries: readonly NotebookClientEntry[];
  renderedBodies: Readonly<Record<string, ReactNode>>;
  formattedTimes: Readonly<Record<string, string>>;
  allTags: readonly { name: string; count: number }[];
  viewCounts: Readonly<Record<NotebookMediaView, number>>;
  activity: NotebookActivitySummary;
  initialFilter: NotebookFilterState;
}) {
  const locale = useLocale();
  const { notebook: t, list } = useT();
  const [filter, setFilter] = useState<NotebookFilterState>(initialFilter);
  const [switchSeq, setSwitchSeq] = useState(0);
  const initialKey = filterKeyOf(initialFilter);
  const [syncedInitialKey, setSyncedInitialKey] = useState(initialKey);
  const streamTopRef = useRef<HTMLDivElement | null>(null);
  const topbarTitleRef = useRef<HTMLHeadingElement | null>(null);
  const internalPushRef = useRef(false);
  const pendingFocusRef = useRef<{ mode: "single" | "topbar"; entryId?: string } | null>(null);

  const validIds = useMemo(() => new Set(allEntries.map((entry) => entry.id)), [allEntries]);

  // 真实跨页导航回到 /notebook 时同步服务端初始筛选，不卸载左栏
  if (syncedInitialKey !== initialKey) {
    setSyncedInitialKey(initialKey);
    if (!sameFilter(filter, initialFilter)) {
      setFilter(initialFilter);
      setSwitchSeq((seq) => seq + 1);
    }
  }

  useEffect(() => {
    const syncFromLocation = () => {
      if (!/(?:^|\/)notebook$/.test(window.location.pathname)) return;
      const next = parseNotebookSearch(window.location.search, validIds);
      setFilter((current) => {
        if (sameFilter(current, next)) return current;
        setSwitchSeq((seq) => seq + 1);
        return next;
      });
    };

    const scheduleExternalSync = () => {
      if (internalPushRef.current) return;
      queueMicrotask(syncFromLocation);
    };

    // 监听浏览器前进/后退以及 Next App Router 顶栏 <Link href="/notebook"> 触发的 history.pushState/replaceState
    const origPush = window.history.pushState;
    const origReplace = window.history.replaceState;
    const patchedNotebookPush: History["pushState"] = (...args) => {
      const result = origPush.apply(window.history, args);
      scheduleExternalSync();
      return result;
    };
    const patchedNotebookReplace: History["replaceState"] = (...args) => {
      const result = origReplace.apply(window.history, args);
      scheduleExternalSync();
      return result;
    };
    window.history.pushState = patchedNotebookPush;
    window.history.replaceState = patchedNotebookReplace;

    window.addEventListener("popstate", syncFromLocation);
    return () => {
      window.removeEventListener("popstate", syncFromLocation);
      if (window.history.pushState === patchedNotebookPush) {
        window.history.pushState = origPush;
      }
      if (window.history.replaceState === patchedNotebookReplace) {
        window.history.replaceState = origReplace;
      }
    };
  }, [validIds]);

  // 键盘切换视图或单条模式导致原聚焦控件脱离文档时，将焦点稳妥落到新视图内有效落点（鼠标点击不强加焦点框）
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;

    const active = document.activeElement;
    const lostFocus = !active || active === document.body || !active.isConnected;
    if (!lostFocus && pending.mode !== "single") return;

    if (pending.mode === "single" && pending.entryId) {
      const toggle = streamTopRef.current?.querySelector<HTMLElement>(
        `#entry-${CSS.escape(pending.entryId)} .notebook-single-toggle`,
      );
      if (toggle) {
        if (document.activeElement !== toggle) toggle.focus({ preventScroll: true });
        return;
      }
    }
    if (lostFocus) {
      topbarTitleRef.current?.focus({ preventScroll: true });
    }
  }, [switchSeq]);

  const navigateFilter = useCallback(
    (rawNext: NotebookFilterState, options?: NavigateOptions) => {
      const next: NotebookFilterState = rawNext.id
        ? { view: "all", id: rawNext.id, page: 1 }
        : {
            view: rawNext.view,
            ...(rawNext.tag ? { tag: rawNext.tag } : {}),
            ...(rawNext.day ? { day: rawNext.day } : {}),
            page: rawNext.page >= 1 ? rawNext.page : 1,
          };

      if (options?.fromKeyboard) {
        pendingFocusRef.current = {
          mode: options.focusTarget ?? (next.id ? "single" : "topbar"),
          entryId: next.id,
        };
      } else {
        pendingFocusRef.current = null;
      }

      const targetPath = localizeHref(notebookHref(next), locale);
      const currentPath = `${window.location.pathname}${window.location.search}`;
      if (targetPath !== currentPath) {
        // 保留 Next.js 现有 history.state（含 __NA），避免触发 App Router startTransition / 整页 ViewTransition 闪烁
        internalPushRef.current = true;
        try {
          window.history.pushState(window.history.state, "", targetPath);
        } finally {
          internalPushRef.current = false;
        }
      }

      setFilter((current) => {
        if (sameFilter(current, next)) return current;
        setSwitchSeq((seq) => seq + 1);
        return next;
      });

      // 翻页或单条切入时，如页面已大幅下滚则温和回到主内容顶栏，保持阅读焦点自然
      const topEl = streamTopRef.current;
      if (topEl) {
        const rect = topEl.getBoundingClientRect();
        if (rect.top < 0) {
          topEl.scrollIntoView({ behavior: "auto", block: "nearest" });
        }
      }
    },
    [locale],
  );

  const handleLink = (
    event: MouseEvent<HTMLAnchorElement>,
    next: NotebookFilterState,
    focusTarget?: "single" | "topbar",
  ) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigateFilter(next, { fromKeyboard: event.detail === 0, focusTarget });
  };

  const entryId = filter.id;
  const effectiveView: NotebookMediaView = entryId ? "all" : filter.view;
  const activeTag = entryId ? undefined : filter.tag;
  const effectiveDay = entryId ? undefined : filter.day;

  const { data: entries, pagination } = useMemo(() => {
    const raw = paginateNotebookEntries(allEntries as readonly NotebookEntry[], {
      page: filter.page,
      size: PAGE_SIZE,
      tag: activeTag,
      view: effectiveView,
      day: effectiveDay,
      id: entryId,
    });
    if (!entryId && filter.page > raw.pagination.totalPage) {
      return paginateNotebookEntries(allEntries as readonly NotebookEntry[], {
        page: 1,
        size: PAGE_SIZE,
        tag: activeTag,
        view: effectiveView,
        day: effectiveDay,
      });
    }
    return raw;
  }, [allEntries, filter.page, activeTag, effectiveView, effectiveDay, entryId]);

  const viewLabel = effectiveView === "media" ? t.viewMedia : effectiveView === "comic" ? t.viewComic : t.allEntries;
  const activeFilterCount = Number(Boolean(effectiveDay)) + Number(Boolean(activeTag)) + Number(effectiveView !== "all");
  const hasFilters = Boolean(entryId || activeFilterCount > 0);
  const hasAvatar = Boolean(profile?.avatar);

  const pageTarget = (number: number): NotebookFilterState => ({
    id: entryId,
    view: effectiveView,
    day: effectiveDay,
    tag: activeTag,
    page: number,
  });

  const renderActiveFilter = (key: string, label: ReactNode, clearTarget: NotebookFilterState) => (
    <p key={key} className="active-filter">
      <span>{label}</span>
      <a
        href={localizeHref(notebookHref(clearTarget), locale)}
        aria-label={list.removeFilter}
        title={list.removeFilter}
        onClick={(event) => handleLink(event, clearTarget)}
      >
        <X size={13} aria-hidden="true" />
      </a>
    </p>
  );

  return (
    <div className="notebook-shell">
      <NotebookAside
        profile={profile}
        allTags={allTags}
        viewCounts={viewCounts}
        activity={activity}
        activeView={effectiveView}
        activeTag={activeTag}
        activeDay={effectiveDay}
        entryId={entryId}
        href={notebookHref}
        onNavigate={navigateFilter}
        t={t}
        clearFilterTitle={list.clearFilter}
      />

      <div className="notebook-main" ref={streamTopRef}>
        <div className="notebook-topbar">
          <h2 className="notebook-topbar-title" ref={topbarTitleRef} tabIndex={-1}>
            {entryId ? t.singleEntry : viewLabel}
          </h2>
          <span className="notebook-topbar-count notebook-tnum">
            {entryId ? t.singleEntry : t.showing(pagination.total, allEntries.length)}
          </span>
        </div>

        {hasFilters && (
          <div className="notebook-active-filters">
            {entryId && renderActiveFilter("single", t.singleEntry, { view: "all", page: 1 })}
            {!entryId &&
              effectiveView !== "all" &&
              renderActiveFilter("view", `${t.viewPrefix}${viewLabel}`, {
                view: "all",
                tag: activeTag,
                day: effectiveDay,
                page: 1,
              })}
            {!entryId &&
              effectiveDay &&
              renderActiveFilter("day", `${t.dayPrefix}${effectiveDay}`, {
                view: effectiveView,
                tag: activeTag,
                page: 1,
              })}
            {!entryId &&
              activeTag &&
              renderActiveFilter(
                "tag",
                <>
                  {t.tagPrefix}
                  <span lang="zh-CN">{activeTag}</span>
                </>,
                { view: effectiveView, day: effectiveDay, page: 1 },
              )}
            {!entryId && activeFilterCount > 1 && (
              <a
                href={localizeHref("/notebook", locale)}
                className="notebook-clear-all"
                onClick={(event) => handleLink(event, { view: "all", page: 1 })}
              >
                {t.clearAll}
              </a>
            )}
          </div>
        )}

        <div
          className="notebook-stage"
          data-switch={switchSeq > 0 ? (switchSeq % 2 === 0 ? "a" : "b") : undefined}
        >
          {entries.length > 0 ? (
            <ImageLightbox itemSelector=".notebook-zoom" groupSelector=".notebook-entry">
              <ol className="notebook-stream">
                {entries.map((entry) => {
                  const dayKey = toShanghaiDateKey(entry.publishedAt);
                  const isSingle = entryId === entry.id;
                  const entryPermalink: NotebookFilterState = { view: "all", id: entry.id, page: 1 };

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
                              <a
                                href={localizeHref(notebookHref(entryPermalink), locale)}
                                className="notebook-time"
                                onClick={(event) => handleLink(event, entryPermalink, "single")}
                              >
                                <time dateTime={entry.publishedAt}>{formattedTimes[entry.id]}</time>
                              </a>
                            </header>

                            {renderedBodies[entry.id]}
                            <NotebookMedia images={entry.images} />

                            <footer className="notebook-entry-foot">
                              {entry.tags.length > 0 ? (
                                <ul className="notebook-entry-tags" aria-label={t.tagsLabel}>
                                  {entry.tags.map((tag) => {
                                    const selected = activeTag === tag;
                                    const tagTarget: NotebookFilterState = {
                                      view: effectiveView,
                                      day: effectiveDay,
                                      tag: selected ? undefined : tag,
                                      page: 1,
                                    };
                                    return (
                                      <li key={tag}>
                                        <a
                                          href={localizeHref(notebookHref(tagTarget), locale)}
                                          className="notebook-entry-tag"
                                          aria-current={selected ? "page" : undefined}
                                          lang="zh-CN"
                                          onClick={(event) => handleLink(event, tagTarget)}
                                        >
                                          #{tag}
                                        </a>
                                      </li>
                                    );
                                  })}
                                </ul>
                              ) : (
                                <span />
                              )}

                              <NotebookActionRow
                                entryId={entry.id}
                                imageCount={entry.images.length}
                                isSingle={isSingle}
                                onNavigate={navigateFilter}
                              />
                            </footer>
                          </div>
                        </NotebookEntryMediaScope>
                      </article>
                    </li>
                  );
                })}
              </ol>
            </ImageLightbox>
          ) : (
            <p className="post-empty">
              {activeFilterCount > 0 ? (activeTag && activeFilterCount === 1 ? t.tagEmpty : t.filterEmpty) : t.empty}
            </p>
          )}

          {!entryId && pagination.totalPage > 1 && (
            <nav className="post-pagination" aria-label={list.pagination(t.title)}>
              {pagination.currentPage > 1 ? (
                <a
                  href={localizeHref(notebookHref(pageTarget(pagination.currentPage - 1)), locale)}
                  rel="prev"
                  onClick={(event) => handleLink(event, pageTarget(pagination.currentPage - 1))}
                >
                  {t.newer}
                </a>
              ) : (
                <span />
              )}
              <span>{list.page(pagination.currentPage, pagination.totalPage)}</span>
              {pagination.currentPage < pagination.totalPage ? (
                <a
                  href={localizeHref(notebookHref(pageTarget(pagination.currentPage + 1)), locale)}
                  rel="next"
                  onClick={(event) => handleLink(event, pageTarget(pagination.currentPage + 1))}
                >
                  {t.older}
                </a>
              ) : (
                <span />
              )}
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
