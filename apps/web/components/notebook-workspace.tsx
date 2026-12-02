"use client";

import { Maximize2, Minimize2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { realHref } from "../lib/address-typing";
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
import { glideProps, isPlainLeftClick, useGlidingIndicator } from "./notebook-glide";
import NotebookMedia, { NotebookEntryMediaScope, NotebookGalleryButton } from "./notebook-media";

const PAGE_SIZE = 20;

export type NotebookClientEntry = Omit<NotebookEntry, "content">;

function sameFilter(a: NotebookFilterState, b: NotebookFilterState): boolean {
  return a.view === b.view && a.tag === b.tag && a.day === b.day && a.id === b.id && a.page === b.page;
}

// 当前页面的真实地址：从别的页面进来的约 0.4 秒里地址栏在播「删旧打新」，location 读到的是中间帧
const currentUrl = () => new URL(realHref(), window.location.origin);

// 同路由换筛选时 Next 会在过渡里同步地址，React 随之起一次整页视图过渡（页面内容其实没变）。
// 先在 <html> 上做标记：notebook.css 让这次过渡不播 page-leave / page-enter，page-transition.tsx 在过渡就绪时跳过并清掉标记。
// 万一这次没有起过渡，1 秒后自己清掉，不影响之后真正的换页。
let shallowTimer: ReturnType<typeof setTimeout> | undefined;
function markShallowNavigation() {
  document.documentElement.setAttribute("data-notebook-shallow", "");
  clearTimeout(shallowTimer);
  shallowTimer = setTimeout(() => document.documentElement.removeAttribute("data-notebook-shallow"), 1000);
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
  const glide = useGlidingIndicator<HTMLDivElement>({ activeKey: null });
  const singleTarget: NotebookFilterState = isSingle
    ? { view: "all", page: 1 }
    : { view: "all", id: entryId, page: 1 };
  const singleHref = localizeHref(notebookHref(singleTarget), locale);

  return (
    <div className="notebook-entry-actions" {...glide.bindContainer()}>
      <span className="notebook-glide notebook-act-hover" {...glideProps(glide.hover)} />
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
          {isSingle ? <Minimize2 size={14} strokeWidth={1.5} /> : <Maximize2 size={14} strokeWidth={1.5} />}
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
    if (!sameFilter(filter, initialFilter)) setFilter(initialFilter);
  }

  // 每换一次筛选计一次数，用来交替右侧落定动画与键盘焦点落点。由筛选结果在渲染期推导，
  // 不在 setFilter 的更新函数里再 setState（开发模式严格模式会把更新函数跑两遍，计数会一次加 2）
  const filterKey = filterKeyOf(filter);
  const [switchState, setSwitchState] = useState({ key: filterKey, seq: 0 });
  if (switchState.key !== filterKey) setSwitchState({ key: filterKey, seq: switchState.seq + 1 });
  const switchSeq = switchState.seq;

  useEffect(() => {
    const syncFromLocation = (event?: PopStateEvent) => {
      const url = currentUrl();
      if (!/(?:^|\/)notebook$/.test(url.pathname)) return;
      if (event?.type === "popstate") markShallowNavigation();
      const next = parseNotebookSearch(url.search, validIds);
      setFilter((current) => (sameFilter(current, next) ? current : next));
    };

    const scheduleExternalSync = () => {
      if (internalPushRef.current) return;
      queueMicrotask(() => syncFromLocation());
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
    // 挂载时（含 Next 用 <Activity> 藏起再显示本页）按真实地址对齐一次：从别的页面点「小本子」回来时，
    // Activity 保留着离开前的筛选，而服务端初始筛选与上次相同不会触发同步，地址已是 /notebook 右侧却还是旧筛选
    syncFromLocation();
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
      const here = currentUrl();
      const currentPath = `${here.pathname}${here.search}`;
      if (targetPath !== currentPath) {
        // Next 官方浅路由：state 传 null，由 App Router 的 pushState 补丁复制 __NA 并同步内部 canonicalUrl。
        // 若把带 __NA 的 history.state 原样传回，Next 会当成自己的跳转直接放行、不更新 canonicalUrl，
        // 之后任何 router.refresh() 都会把地址改回旧筛选。整页过渡由 page-transition.tsx 的同路由旁路跳过。
        internalPushRef.current = true;
        markShallowNavigation();
        try {
          window.history.pushState(null, "", targetPath);
        } finally {
          internalPushRef.current = false;
        }
      }

      setFilter((current) => (sameFilter(current, next) ? current : next));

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
  // 视图已经写在标题里，左栏也高亮着，不再重复成一枚筛选片；只为日期、标签出筛选片
  const hasFilterChips = !entryId && Boolean(effectiveDay || activeTag);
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
          {/* 单条模式的「返回全部」就在卡片底行，这里不再重复 */}
          {!entryId && (
            <span className="notebook-topbar-count notebook-tnum">{t.showing(pagination.total, allEntries.length)}</span>
          )}
        </div>

        {hasFilterChips && (
          <div className="notebook-active-filters">
            {effectiveDay &&
              renderActiveFilter("day", `${t.dayPrefix}${effectiveDay}`, {
                view: effectiveView,
                tag: activeTag,
                page: 1,
              })}
            {activeTag &&
              renderActiveFilter(
                "tag",
                <>
                  {t.tagPrefix}
                  <span lang="zh-CN">{activeTag}</span>
                </>,
                { view: effectiveView, day: effectiveDay, page: 1 },
              )}
            {activeFilterCount > 1 && (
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
