"use client";

import { Suspense, type ReactNode } from "react";
import { CommentRefreshProvider } from "./comment-refresh-context";
import { useT } from "./locale-provider";
// 首屏那位关着评论、切到开着评论的同行者时，评论区的样式也要在：这里显式带上
import "./comments.css";

// 观星台的“回应”标签：服务端渲染好的 <Comments>（首屏是页面直出的，切人后是 Server Action 带回来的）。
// 包一层局部 Suspense：Action 带回的评论还在流式到达时只在这里等，不把整页的小火箭顶出来。
// onRefresh：发评论、回复、站长置顶成功后由 CommentForm / CommentPin 调用，换成刷新当前这位的评论，不走 router.refresh()。
export default function YuujinchouReplies({ comments, onRefresh }: { comments: ReactNode; onRefresh: () => void | Promise<void> }) {
  const t = useT().list;
  return (
    <CommentRefreshProvider onRefresh={onRefresh}>
      <Suspense fallback={<p className="post-meta">{t.loadingComments}</p>}>{comments}</Suspense>
    </CommentRefreshProvider>
  );
}
