import { unstable_rethrow } from "next/navigation";
import { getComments, getLoginProviders, getSiteSettings } from "../lib/blog-data";
import { getApiUrl } from "../lib/config";
import CommentAnchorScroll from "./comment-anchor-scroll";
import CommentForm, { type CommentRefType } from "./comment-form";
import CommentItems, { zoomLabel, type FormOptions, type Thread } from "./comment-items";
import CommentMore from "./comment-more";
import type { LoginProvider } from "./reader-session";
import { getT } from "../lib/i18n/server";
import "./comments.css";

export { zoomLabel, type FormOptions, type Thread };

// 评论列表、表单参数和“为什么不能评论”：文末评论区与文章侧栏的评论悬浮窗（comment-chat.tsx）共用，getComments 用 React cache，同一次渲染只向 Core 取一次。
// count：已知这条下面有几条评论（思考列表每条都挂评论区，Core 的列表接口带了条数）；为 0 时不向 Core 取，免得一页 20 条各请求一次。
export async function loadComments(refId: string, allowComment: boolean, count?: number) {
  const empty = { data: [] as Thread[], total: 0, loadedPage: 0, totalPage: 0, hasMore: false, nextPage: null as number | null };
  const [result, { comments: settings }, providers, { comments: t }] = await Promise.all([count === 0 ? empty : getComments(refId), getSiteSettings(), getLoginProviders().catch((): LoginProvider[] => []), getT()]);
  const form: FormOptions = { apiUrl: getApiUrl(), allowGuest: settings.allowGuest, providers };
  // 关闭游客评论但启用了第三方登录时，表单里只给登录按钮；两者都没有才算无法评论。
  const closedReason = settings.disabled || !allowComment ? t.closed : !settings.allowGuest && !providers.length ? t.noGuests : null;
  return { ...result, form, closedReason };
}

// 文章、手记、页面详情底部的评论区。allowComment 是这篇内容自己的“允许评论”开关。
export default async function Comments({ refId, refType, allowComment, count }: { refId: string; refType: CommentRefType; allowComment: boolean; count?: number }) {
  const t = await getT();
  let loaded: Awaited<ReturnType<typeof loadComments>>;
  try {
    loaded = await loadComments(refId, allowComment, count);
  } catch (error) {
    unstable_rethrow(error);
    return <section className="comments" aria-label={t.comments.label}><p className="post-empty" role="alert">{t.comments.failed}</p></section>;
  }
  const { data, total, hasMore, nextPage, form, closedReason } = loaded;
  const canReply = !closedReason;

  return (
    <section className="comments" id="comments" aria-labelledby="comments-heading">
      <h2 id="comments-heading">{t.comments.heading}{total > 0 && ` ${total}`}</h2>
      {closedReason ? <p className="post-meta">{closedReason}</p> : <CommentForm {...form} refId={refId} refType={refType} />}
      {data.length ? (
        <>
          <CommentList threads={data} form={form} canReply={canReply} />
          {hasMore && nextPage !== null && (
            <CommentMore
              refId={refId}
              initialIds={data.map((thread) => thread.id)}
              initialNextPage={nextPage}
              initialHasMore={hasMore}
              initialLoadedCount={data.length}
              total={total}
              form={form}
              canReply={canReply}
            />
          )}
          <CommentAnchorScroll />
        </>
      ) : !closedReason && <p className="post-empty">{t.comments.empty}</p>}
    </section>
  );
}

// 评论列表（楼中楼）。文末评论区用它，调试页拿示例数据也用它；图片点了在 ImageLightbox 里放大（同一条评论里的几张可左右切换）。
export async function CommentList({ threads, form, canReply }: { threads: Thread[]; form: FormOptions; canReply: boolean }) {
  const t = await getT();
  return <CommentItems threads={threads} form={form} canReply={canReply} t={t} />;
}
