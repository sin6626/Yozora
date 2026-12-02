"use client";

import { Rss } from "lucide-react";
import type { CSSProperties, MouseEvent } from "react";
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
import { isPlainLeftClick, useGlidingIndicator, type GlideRect } from "./notebook-glide";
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

function glideBoxStyle(rect: GlideRect): CSSProperties {
  return {
    transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
}

function glideCenterStyle(rect: GlideRect): CSSProperties {
  const cx = Math.round((rect.x + rect.width / 2) * 100) / 100;
  const cy = Math.round((rect.y + rect.height / 2) * 100) / 100;
  return {
    transform: `translate3d(${cx}px, ${cy}px, 0)`,
  };
}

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

  const viewGlide = useGlidingIndicator<HTMLElement>({
    activeKey: activeViewKey,
    returnToActive: false,
  });
  const skyGlide = useGlidingIndicator<HTMLDivElement>({
    activeKey: activeDayKey,
    returnToActive: true,
    layoutDeps: `${activity.days.length}:${activity.activeDays}`,
  });
  const tagGlide = useGlidingIndicator<HTMLElement>({
    activeKey: activeTagKey,
    returnToActive: true,
    layoutDeps: `${allTags.length}`,
  });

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
          <a className="notebook-rss-link notebook-rss-compact" href="/notebook/feed.xml" aria-label={t.rssLabel}>
            <span className="notebook-icon-box" aria-hidden="true">
              <Rss size={15} strokeWidth={1.5} />
            </span>
            <span>{t.rss}</span>
          </a>
        </div>

        <p className="notebook-profile-bio" lang={profile?.bio ? "zh-CN" : undefined}>
          {profile?.bio ?? t.note}
        </p>

        <div className="notebook-profile-foot">
          <dl className="notebook-stats">
            <div className="notebook-stat">
              <dt>{t.statsEntries}</dt>
              <dd className="notebook-tnum">{viewCounts.all}</dd>
            </div>
            <div className="notebook-stat">
              <dt>{t.statsMedia}</dt>
              <dd className="notebook-tnum">{viewCounts.media}</dd>
            </div>
            <div className="notebook-stat">
              <dt>{t.statsComic}</dt>
              <dd className="notebook-tnum">{viewCounts.comic}</dd>
            </div>
          </dl>

          <a className="notebook-rss-link notebook-rss-wide" href="/notebook/feed.xml" aria-label={t.rssLabel}>
            <span className="notebook-icon-box" aria-hidden="true">
              <Rss size={14} strokeWidth={1.5} />
            </span>
            <span>{t.rss}</span>
          </a>
        </div>
      </section>

      <section className="notebook-aside-section">
        <h2 className="notebook-section-label">
          <span>{t.viewLabel}</span>
        </h2>
        <nav
          className="notebook-view-switch"
          aria-label={t.viewLabel}
          data-glide-ready={viewGlide.active ? "" : undefined}
          {...viewGlide.bindContainer()}
        >
          {viewGlide.focus && (
            <span
              className="notebook-view-hover"
              aria-hidden="true"
              data-gliding={viewGlide.focus.gliding ? "true" : undefined}
              style={glideBoxStyle(viewGlide.focus.rect)}
            />
          )}
          {viewGlide.active && (
            <span
              className="notebook-view-bar"
              aria-hidden="true"
              data-gliding={viewGlide.active.gliding ? "true" : undefined}
              style={{
                transform: `translate3d(${viewGlide.active.rect.x}px, 0, 0)`,
                width: `${viewGlide.active.rect.width}px`,
              }}
            />
          )}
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
          {...skyGlide.bindContainer()}
        >
          {skyGlide.focus && (
            <span
              className="notebook-sky-focus"
              aria-hidden="true"
              data-mode={skyGlide.focus.mode}
              data-gliding={skyGlide.focus.gliding ? "true" : undefined}
              style={glideCenterStyle(skyGlide.focus.rect)}
            />
          )}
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
            data-glide-ready={tagGlide.active ? "" : undefined}
            {...tagGlide.bindContainer()}
          >
            {tagGlide.focus && (
              <span
                className="notebook-tag-focus"
                aria-hidden="true"
                data-mode={tagGlide.focus.mode}
                data-gliding={tagGlide.focus.gliding ? "true" : undefined}
                style={glideBoxStyle(tagGlide.focus.rect)}
              />
            )}
            {tagGlide.active && (
              <span
                className="notebook-tag-bar"
                aria-hidden="true"
                data-gliding={tagGlide.active.gliding ? "true" : undefined}
                style={glideBoxStyle(tagGlide.active.rect)}
              />
            )}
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
