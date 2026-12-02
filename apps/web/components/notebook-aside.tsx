"use client";

import { Rss } from "lucide-react";
import type { MouseEvent } from "react";
import { localizeHref } from "../lib/i18n/config";
import type { Messages } from "../lib/i18n/messages/zh";
import type {
  NotebookActivitySummary,
  NotebookFilterState,
  NotebookMediaView,
  NotebookProfile,
} from "../lib/notebook";
import { useLocale } from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";
import { glideProps, isPlainLeftClick, useGlidingIndicator } from "./notebook-glide";
import "./notebook-aside.css";

const ALL_TAG_KEY = "all";
const tagItemKey = (name: string) => `tag:${name}`;

type NotebookHrefFn = (params: {
  tag?: string;
  view?: NotebookMediaView;
  day?: string;
  id?: string;
  page?: number;
}) => string;

// 方向 C 左侧吸顶星图档案栏：筛选切换期间 DOM 实例恒定不重绘，视图/星点/标签均配 GPU 焦点悬浮动效
export default function NotebookAside({
  profile,
  allTags,
  viewCounts,
  activity,
  activeView,
  activeTag,
  activeDay,
  entryId,
  href,
  onNavigate,
  t,
  clearFilterTitle,
}: {
  profile?: NotebookProfile;
  allTags: readonly { name: string; count: number }[];
  viewCounts: Readonly<Record<NotebookMediaView, number>>;
  activity: NotebookActivitySummary;
  activeView: NotebookMediaView;
  activeTag?: string;
  activeDay?: string;
  entryId?: string;
  href: NotebookHrefFn;
  onNavigate?: (next: NotebookFilterState) => void;
  t: Messages["notebook"];
  clearFilterTitle: string;
}) {
  const locale = useLocale();
  const views: readonly { key: NotebookMediaView; label: string; count: number }[] = [
    { key: "all", label: t.viewAll, count: viewCounts.all },
    { key: "media", label: t.viewMedia, count: viewCounts.media },
    { key: "comic", label: t.viewComic, count: viewCounts.comic },
  ];

  const activeViewKey = entryId ? null : activeView;
  const activeDayKey = entryId ? null : activeDay ?? null;
  const activeTagKey = entryId ? null : activeTag !== undefined ? tagItemKey(activeTag) : ALL_TAG_KEY;

  const viewGlide = useGlidingIndicator<HTMLElement>({ activeKey: activeViewKey });
  const skyGlide = useGlidingIndicator<HTMLDivElement>({
    activeKey: activeDayKey,
    layoutDeps: `${activity.days.length}:${activity.activeDays}`,
  });
  const tagGlide = useGlidingIndicator<HTMLElement>({
    activeKey: activeTagKey,
    layoutDeps: `${allTags.length}`,
  });
  const firstDay = activity.days[0]?.date;
  const lastDay = activity.days.at(-1)?.date;

  const inspectedDayKey = skyGlide.hoveredKey ?? activeDayKey;
  const inspectedDay = inspectedDayKey
    ? activity.days.find((day) => day.date === inspectedDayKey && day.count > 0)
    : undefined;

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>, next: NotebookFilterState) => {
    if (!onNavigate || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(next);
  };

  return (
    <aside className="notebook-aside" aria-label={t.asideLabel}>
      <section className="notebook-profile-card">
        <div className="notebook-profile-row">
          {profile?.avatar && (
            <NotebookAvatar avatar={profile.avatar} name={profile.name} className="notebook-aside-avatar" />
          )}
          <div className="notebook-profile-identity">
            <h1 className="notebook-title">{t.title}</h1>
            {profile && (
              <p className="notebook-profile-meta">
                <span className="notebook-profile-name" lang="zh-CN">
                  {profile.name}
                </span>
                {profile.handle && <span className="notebook-profile-handle">{profile.handle}</span>}
              </p>
            )}
          </div>
          <a className="notebook-rss-link" href="/notebook/feed.xml" aria-label={t.rssLabel}>
            <span className="notebook-icon-box" aria-hidden="true">
              <Rss size={14} strokeWidth={1.5} />
            </span>
            <span>{t.rss}</span>
          </a>
        </div>

        <p className="notebook-profile-bio" lang={profile?.bio ? "zh-CN" : undefined}>
          {profile?.bio ?? t.note}
        </p>

      </section>

      <section className="notebook-aside-section">
        <h2 className="notebook-section-label">
          <span>{t.viewLabel}</span>
        </h2>
        <nav
          className="notebook-view-switch"
          aria-label={t.viewLabel}
          data-glide-ready={viewGlide.ready ? "" : undefined}
          {...viewGlide.bindContainer()}
        >
          <span className="notebook-glide notebook-view-hover" {...glideProps(viewGlide.hover)} />
          <span className="notebook-glide notebook-view-active" {...glideProps(viewGlide.active)} />
          {views.map((item) => {
            const selected = !entryId && activeView === item.key;
            const nextState: NotebookFilterState = {
              view: item.key,
              tag: activeTag,
              day: activeDay,
              page: 1,
            };
            const targetHref = localizeHref(href(nextState), locale);
            return (
              <a
                key={item.key}
                href={targetHref}
                className="notebook-view-btn"
                aria-current={selected ? "page" : undefined}
                onClick={(event) => handleLinkClick(event, nextState)}
                {...viewGlide.bindItem(item.key)}
              >
                <span>{item.label}</span>
                <span className="notebook-tnum notebook-view-count">{item.count}</span>
              </a>
            );
          })}
        </nav>
      </section>

      <section className="notebook-aside-section">
        <h2 className="notebook-section-label">
          <span>{t.activityTitle}</span>
          <span
            className="notebook-tnum notebook-section-meta"
            data-active={inspectedDay ? "" : undefined}
          >
            {inspectedDay
              ? t.activityDayCount(inspectedDay.date.slice(5), inspectedDay.count)
              : t.activityLit(activity.activeDays)}
          </span>
        </h2>
        <div
          className="notebook-sky-grid"
          role="group"
          aria-label={t.activityLabel}
          data-glide-ready={skyGlide.ready ? "" : undefined}
          {...skyGlide.bindContainer()}
        >
          <span className="notebook-glide notebook-sky-active" {...glideProps(skyGlide.active, "dot")} />
          <span className="notebook-glide notebook-sky-hover" {...glideProps(skyGlide.hover, "dot")} />
          {activity.days.map((day) => {
            if (day.count === 0) {
              return (
                <span
                  key={day.date}
                  className="notebook-sky-cell"
                  data-empty=""
                  title={t.activityDayEmpty(day.date)}
                  aria-hidden="true"
                />
              );
            }
            const selected = !entryId && activeDay === day.date;
            const nextState: NotebookFilterState = {
              view: activeView,
              tag: activeTag,
              day: selected ? undefined : day.date,
              page: 1,
            };
            const targetHref = localizeHref(href(nextState), locale);
            return (
              <a
                key={day.date}
                href={targetHref}
                className="notebook-sky-cell"
                data-lit=""
                data-comic={day.hasComic ? "" : undefined}
                data-multi={day.count > 1 ? "" : undefined}
                data-selected={selected ? "" : undefined}
                aria-current={selected ? "date" : undefined}
                title={selected ? clearFilterTitle : t.activityDayCount(day.date, day.count)}
                aria-label={t.activityDayFilter(day.date, day.count)}
                onClick={(event) => handleLinkClick(event, nextState)}
                {...skyGlide.bindItem(day.date)}
              />
            );
          })}
        </div>
        {firstDay && lastDay && (
          <p className="notebook-sky-axis notebook-tnum" aria-hidden="true">
            <span>{firstDay.slice(5)}</span>
            <span>{lastDay.slice(5)}</span>
          </p>
        )}
      </section>

      {allTags.length > 0 && (
        <section className="notebook-aside-section">
          <h2 className="notebook-section-label">
            <span>{t.tagsTitle}</span>
            <span className="notebook-tnum notebook-section-meta">{allTags.length}</span>
          </h2>
          <nav
            className="notebook-tags"
            aria-label={t.tagsLabel}
            data-glide-ready={tagGlide.ready ? "" : undefined}
            {...tagGlide.bindContainer()}
          >
            <span className="notebook-glide notebook-tag-hover" {...glideProps(tagGlide.hover)} />
            <span className="notebook-glide notebook-tag-active" {...glideProps(tagGlide.active)} />
            <a
              href={localizeHref(href({ view: activeView, day: activeDay, page: 1 }), locale)}
              className="notebook-tag-chip"
              aria-current={!entryId && !activeTag ? "page" : undefined}
              onClick={(event) =>
                handleLinkClick(event, { view: activeView, day: activeDay, page: 1 })
              }
              {...tagGlide.bindItem(ALL_TAG_KEY)}
            >
              <span>{t.allEntries}</span>
              <span className="tag-count notebook-tnum">{viewCounts.all}</span>
            </a>
            {allTags.map((item) => {
              const selected = !entryId && activeTag === item.name;
              const nextState: NotebookFilterState = {
                view: activeView,
                day: activeDay,
                tag: selected ? undefined : item.name,
                page: 1,
              };
              const targetHref = localizeHref(href(nextState), locale);
              return (
                <a
                  key={item.name}
                  href={targetHref}
                  className="notebook-tag-chip"
                  aria-current={selected ? "page" : undefined}
                  title={selected ? clearFilterTitle : undefined}
                  onClick={(event) => handleLinkClick(event, nextState)}
                  {...tagGlide.bindItem(tagItemKey(item.name))}
                >
                  <span className="notebook-tag-name" lang="zh-CN">
                    #{item.name}
                  </span>
                  <span className="tag-count notebook-tnum">{item.count}</span>
                </a>
              );
            })}
          </nav>
        </section>
      )}
    </aside>
  );
}
