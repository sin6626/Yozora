import type { getComments } from "../lib/blog-data";
import { formatDate } from "../lib/date";
import type { Messages } from "../lib/i18n/messages/zh";
import { safeUrl } from "../lib/safe-url";
import CommentForm from "./comment-form";
import CommentMarkdown from "./comment-markdown";
import CommentPin from "./comment-pin";
import ImageLightbox from "./image-lightbox";
import type { LoginProvider } from "./reader-session";

export type Thread = Awaited<ReturnType<typeof getComments>>["data"][number];
export type Comment = Omit<Thread, "replies">;
export type FormOptions = { apiUrl: string; allowGuest: boolean; providers: LoginProvider[] };

// 评论图片放大按钮的读屏文字（和碎碎念共用那两句）
export const zoomLabel = (t: Messages) => (alt: string) => (alt ? t.murmurs.zoomOf(alt) : t.murmurs.zoom);

// top：主评论（不是楼中楼里的回复），站长登录时旁边有“置顶 / 取消置顶”
function CommentBody({ comment, replyTo, top, form, canReply, t }: { comment: Comment; replyTo?: string; top?: boolean; form: FormOptions; canReply: boolean; t: Messages }) {
  const avatar = safeUrl(comment.avatar);
  const site = safeUrl(comment.url);
  return (
    <article className="comment" id={`comment-${comment.id}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- 头像来自 Gravatar 或第三方登录，不走 next/image 白名单 */}
      {avatar ? <img className="comment-avatar" src={avatar} alt="" width={36} height={36} loading="lazy" /> : <span className="comment-avatar" aria-hidden="true" />}
      <div className="comment-main">
        <p className="comment-meta">
          <strong>{site ? <a href={site} target="_blank" rel="noopener noreferrer nofollow ugc">{comment.author}</a> : comment.author}</strong>
          {replyTo && <span>{t.comments.replyTo(replyTo)}</span>}
          <time dateTime={comment.created}>{formatDate(comment.created)}</time>
          {comment.location && <span>{t.comments.from(comment.location)}</span>}
          {comment.pinned && <span>{t.list.pinned}</span>}
          {top && !comment.deleted && <CommentPin apiUrl={form.apiUrl} id={comment.id} pinned={comment.pinned} />}
        </p>
        {comment.deleted ? (
          <p className="comment-deleted">{t.comments.deleted}</p>
        ) : (
          <div className="comment-text" lang="zh-CN">
            <CommentMarkdown text={comment.text} zoom={zoomLabel(t)} />
          </div>
        )}
        {canReply && !comment.deleted && <CommentForm {...form} replyTo={{ id: comment.id, author: comment.author }} />}
      </div>
    </article>
  );
}

// 评论楼中楼列表的纯展示组件：文末首屏评论区（服务端）与超分页“加载更多”（客户端）共用同一套 DOM 结构。
export default function CommentItems({ threads, form, canReply, t }: { threads: Thread[]; form: FormOptions; canReply: boolean; t: Messages }) {
  return (
    <ImageLightbox itemSelector=".comment-zoom" groupSelector=".comment-text">
      <ol className="comment-list">
        {threads.map((thread) => {
          const authors = new Map([thread, ...thread.replies].map((item) => [item.id, item.author]));
          return (
            <li key={thread.id}>
              <CommentBody comment={thread} top form={form} canReply={canReply} t={t} />
              {thread.replies.length > 0 && (
                <ol className="comment-replies">
                  {thread.replies.map((reply) => (
                    <li key={reply.id}>
                      <CommentBody comment={reply} replyTo={reply.parentId && reply.parentId !== thread.id ? authors.get(reply.parentId) : undefined} form={form} canReply={canReply} t={t} />
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ol>
    </ImageLightbox>
  );
}
