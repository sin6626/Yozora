import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "./locale-provider";
import LockedMark from "./locked-mark";
import { notFound, permanentRedirect, redirect, unstable_rethrow } from "next/navigation";
import { getNote, getNoteBySlugDate } from "../lib/blog-data";
import { noteHref, parseNoteDateParams } from "../lib/content-urls";
import { formatDate } from "../lib/date";
import { localizeHref } from "../lib/i18n/config";
import { Suspense } from "react";
import { getApiUrl } from "../lib/config";
import ArticleBody from "./article-body";
import ArticleAside from "./article-aside";
import { ArticleAiNotes, ArticleLanguages, loadArticleAi } from "./article-ai";
import ArticleStats from "./article-stats";
import Comments from "./comments";
import { ArticleNotifications, ReadCount, ReadingCount } from "./notifications";
import IslandReading from "./island-reading";
import NoteUnlock from "./note-unlock";
import { getLocale, getT } from "../lib/i18n/server";
import "./post-detail.css";
import LoadError from "./load-error";
import { NoteBanner, NoteCover, NoteTimeline, NoteTopicCard } from "./note-extras";
import BackLink from "./back-link";

type LoadedNote = Exclude<Awaited<ReturnType<typeof getNote>>, null | { locked: true }>;

function LockedNoteView({ title, crumbLabel, nid, dateSlug }: {
  title: string;
  crumbLabel: string;
  nid?: number;
  dateSlug?: { year: number; month: number; day: number; slug: string };
}) {
  return (
    <article className="post-detail">
      <header className="page-heading">
        <div className="detail-top">
          <BackLink />
          <nav className="detail-crumb" aria-label={crumbLabel}><Link href="/notes">{title}</Link></nav>
        </div>
      </header>
      <NoteUnlock nid={nid} dateSlug={dateSlug} />
    </article>
  );
}

async function RenderNoteBody({ note, href }: { note: LoadedNote; href: string }) {
  const [ai, t, locale] = await Promise.all([loadArticleAi(note.id), getT(), getLocale()]);
  const body = ai.translation ?? note;
  return (
    <article className="post-detail note-detail">
      <ArticleNotifications id={note.id} kind="note" />
      <IslandReading title={body.title} kind="note" date={formatDate(note.created)} />
      {note.cover && <NoteCover src={note.cover} />}
      <header className="page-heading">
        <div className="detail-top">
          <BackLink />
          <nav className="detail-crumb" aria-label={t.list.crumb}>
            <Link href="/notes">{t.notes.title}</Link>
            {note.topic && <><span aria-hidden="true">/</span><Link href={`/notes?topic=${encodeURIComponent(note.topic.slug)}`}>{note.topic.name}</Link></>}
          </nav>
        </div>
        <h1 className="post-detail-title" lang={ai.original}>{body.title}</h1>
        <div className="post-meta detail-meta">
          <time dateTime={note.created}>{formatDate(note.created)}</time>
          {note.mood && <span>{t.list.mood(note.mood)}</span>}
          {note.weather && <span>{t.list.weather(note.weather)}</span>}
          <ReadCount id={note.id} count={note.count.read} />
          <ReadingCount apiUrl={getApiUrl()} id={note.id} />
          <ArticleLanguages href={href} ai={ai} />
        </div>
      </header>
      <div className="post-list-content">
        {note.banner && <NoteBanner banner={note.banner} lang={locale === "zh" ? undefined : "zh-CN"} />}
        <ArticleAiNotes ai={ai} />
        <div lang={ai.original}><ArticleBody text={body.text} contentFormat={body.contentFormat} content={body.content} emptyText={t.notes.noBody} variant="note" /></div>
        <div className="article-end"><ArticleStats apiUrl={getApiUrl()} id={note.id} type="note" like={note.count.like} /></div>
        {note.topic && <Suspense><NoteTopicCard topic={note.topic} noteId={note.id} /></Suspense>}
        {(note.newer || note.older) && (
          <nav className="neighbor-nav" aria-label={t.notes.neighbors}>
            {note.newer ? <Link href={noteHref(note.newer)}><span className="neighbor-label"><ArrowLeft size={14} aria-hidden="true" />{t.list.newer}</span><span className="neighbor-title">{note.newer.locked && <LockedMark label={t.entry.locked} />}<span lang={note.newer.titleLang}>{note.newer.title}</span></span></Link> : <span />}
            {note.older ? <Link className="is-older" href={noteHref(note.older)}><span className="neighbor-label">{t.list.older}<ArrowRight size={14} aria-hidden="true" /></span><span className="neighbor-title">{note.older.locked && <LockedMark label={t.entry.locked} />}<span lang={note.older.titleLang}>{note.older.title}</span></span></Link> : <span />}
          </nav>
        )}
        <Suspense fallback={<p className="post-meta" role="status">{t.list.loadingComments}</p>}>
          <Comments refId={note.id} refType="Note" allowComment={note.allowComment} />
        </Suspense>
      </div>
      {/* 左侧时间线：宽屏挂在正文左边的留白里，窄屏不显示 */}
      <Suspense><NoteTimeline noteId={note.id} /></Suspense>
      {/* 右侧悬浮栏：目录 + 操作（喜欢、分享、订阅、回到顶部），宽屏悬浮在正文右侧留白里，窄屏隐藏 */}
      <ArticleAside title={body.title} like={{ id: note.id, type: "note", count: note.count.like }} comments={{ refId: note.id, refType: "Note", allowComment: note.allowComment }} />
    </article>
  );
}

export default async function NoteDetail({ params }: { params: Promise<{ nid: string }> }) {
  const { nid: rawNid } = await params;
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  if (!/^[1-9]\d*$/.test(rawNid) || !Number.isSafeInteger(Number(rawNid))) notFound();
  const nid = Number(rawNid);
  const href = `/notes/${nid}`;
  let note: Awaited<ReturnType<typeof getNote>>;
  try {
    note = await getNote(nid, locale);
  } catch (error) {
    unstable_rethrow(error);
    return <LoadError what={t.notes.title} href={href} />;
  }
  if (!note) notFound();
  // Core 对加密手记返回 403，标题与 slug 均不可见；绝不在可见性/密码检查前重定向。
  if (note.locked) {
    return <LockedNoteView title={t.notes.title} crumbLabel={t.list.crumb} nid={nid} />;
  }
  const canonicalPath = note.hasPassword ? href : noteHref(note);
  if (canonicalPath !== href) {
    permanentRedirect(localizeHref(canonicalPath, locale));
  }
  return <RenderNoteBody note={note} href={canonicalPath} />;
}

export async function NoteDateDetail({ params }: { params: Promise<{ year: string; month: string; day: string; slug: string }> }) {
  const raw = await params;
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const parsed = parseNoteDateParams(raw);
  if (!parsed) notFound();

  let note: Awaited<ReturnType<typeof getNoteBySlugDate>>;
  try {
    note = await getNoteBySlugDate(parsed.year, parsed.month, parsed.day, parsed.slug, locale);
  } catch (error) {
    unstable_rethrow(error);
    return <LoadError what={t.notes.title} href={parsed.rawPath} />;
  }
  if (!note) notFound();
  if (note.locked) {
    return (
      <LockedNoteView
        title={t.notes.title}
        crumbLabel={t.list.crumb}
        dateSlug={{ year: parsed.year, month: parsed.month, day: parsed.day, slug: parsed.slug }}
      />
    );
  }

  // 已解锁的密码手记绝不能发 308 永久重定向（日后取消密码时会导致浏览器永久 308 双向死循环），改用临时 307 重定向到 /notes/{nid}
  if (note.hasPassword) {
    redirect(localizeHref(`/notes/${note.nid}`, locale));
  }

  const canonicalPath = noteHref(note);
  if (canonicalPath !== parsed.rawPath) {
    permanentRedirect(localizeHref(canonicalPath, locale));
  }
  return <RenderNoteBody note={note} href={canonicalPath} />;
}
