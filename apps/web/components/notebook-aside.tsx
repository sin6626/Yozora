import { Rss } from "lucide-react";
import type { Messages } from "../lib/i18n/messages/zh";
import type { NotebookActivitySummary, NotebookMediaView, NotebookProfile } from "../lib/notebook";
import Link from "./locale-provider";
import NotebookAvatar from "./notebook-avatar";

type NotebookHrefFn = (params: {
  tag?: string;
  view?: NotebookMediaView;
  day?: string;
  id?: string;
  page?: number;
}) => string;

// 方向 C 左侧吸顶星图档案栏（桌面吸顶，窄屏/移动端自然收敛为顶部紧凑区，整页仅保留单一 <h1>）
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
  t: Messages["notebook"];
  clearFilterTitle: string;
}) {
  const views: readonly { key: NotebookMediaView; label: string; count: number }[] = [
    { key: "all", label: t.viewAll, count: viewCounts.all },
    { key: "media", label: t.viewMedia, count: viewCounts.media },
    { key: "comic", label: t.viewComic, count: viewCounts.comic },
  ];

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
              <Rss size={16} strokeWidth={1.5} />
            </span>
            <span>{t.rss}</span>
          </a>
        </div>

        <p className="notebook-profile-bio" lang={profile?.bio ? "zh-CN" : undefined}>
          {profile?.bio ?? t.note}
        </p>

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
            <Rss size={16} strokeWidth={1.5} />
          </span>
          <span>{t.rssSubscribe}</span>
        </a>
      </section>

      <section className="notebook-aside-section">
        <h2 className="notebook-section-label">
          <span>{t.viewLabel}</span>
        </h2>
        <nav className="notebook-view-switch" aria-label={t.viewLabel}>
          {views.map((item) => {
            const selected = !entryId && activeView === item.key;
            return (
              <Link
                key={item.key}
                href={href({ view: item.key, tag: activeTag, day: activeDay, page: 1 })}
                className="notebook-view-btn"
                aria-current={selected ? "page" : undefined}
              >
                <span>{item.label}</span>
                <span className="notebook-tnum notebook-view-count">{item.count}</span>
              </Link>
            );
          })}
        </nav>
      </section>

      <section className="notebook-aside-section">
        <h2 className="notebook-section-label">
          <span>{t.activityTitle}</span>
          <span className="notebook-tnum">{t.activityLit(activity.activeDays)}</span>
        </h2>
        <div className="notebook-constellation-box">
          <div className="notebook-sky-grid" role="group" aria-label={t.activityLabel}>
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
              return (
                <Link
                  key={day.date}
                  href={href({
                    view: activeView,
                    tag: activeTag,
                    day: selected ? undefined : day.date,
                    page: 1,
                  })}
                  className="notebook-sky-cell"
                  data-lit=""
                  data-comic={day.hasComic ? "" : undefined}
                  aria-current={selected ? "date" : undefined}
                  title={selected ? clearFilterTitle : t.activityDayCount(day.date, day.count)}
                  aria-label={t.activityDayFilter(day.date, day.count)}
                />
              );
            })}
          </div>
        </div>
      </section>

      {allTags.length > 0 && (
        <section className="notebook-aside-section">
          <h2 className="notebook-section-label">
            <span>{t.tagsTitle}</span>
            <span className="notebook-tnum">{allTags.length}</span>
          </h2>
          <nav className="notebook-tags" aria-label={t.tagsLabel}>
            <Link
              href={href({ view: activeView, day: activeDay, page: 1 })}
              className="notebook-tag-chip"
              aria-current={!entryId && !activeTag ? "page" : undefined}
            >
              <span>{t.allEntries}</span>
              <span className="tag-count notebook-tnum">{viewCounts.all}</span>
            </Link>
            {allTags.map((item) => {
              const selected = !entryId && activeTag === item.name;
              return (
                <Link
                  key={item.name}
                  href={href({
                    view: activeView,
                    day: activeDay,
                    tag: selected ? undefined : item.name,
                    page: 1,
                  })}
                  className="notebook-tag-chip"
                  aria-current={selected ? "page" : undefined}
                  title={selected ? clearFilterTitle : undefined}
                >
                  <span className="notebook-tag-name" lang="zh-CN">
                    #{item.name}
                  </span>
                  <span className="tag-count notebook-tnum">{item.count}</span>
                </Link>
              );
            })}
          </nav>
        </section>
      )}
    </aside>
  );
}
