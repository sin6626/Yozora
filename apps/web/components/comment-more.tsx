"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseCommentAnchorId } from "../lib/comment-anchor";
import CommentItems, { type FormOptions, type Thread } from "./comment-items";
import { loadMoreCommentsAction, type LoadMoreCommentsResult } from "./comment-load-more-action";
import { useT } from "./locale-provider";

export type CommentPageSuccess = Extract<LoadMoreCommentsResult, { ok: true }>;

export type CommentMoreState = {
  extraThreads: Thread[];
  loadedCount: number;
  total: number;
  nextPage: number | null;
  hasMore: boolean;
};

export type CommentPageCursor = {
  nextPage: number | null;
  hasMore: boolean;
};

// 去重合并后续主楼（防止期间新评论导致页边界重复主楼）
export function mergeCommentPages(state: CommentMoreState, page: CommentPageSuccess, initialIds: ReadonlySet<string>): CommentMoreState {
  const seen = new Set<string>(initialIds);
  for (const thread of state.extraThreads) seen.add(thread.id);
  const appended = page.data.filter((thread) => !seen.has(thread.id));
  const extraThreads = appended.length ? [...state.extraThreads, ...appended] : state.extraThreads;
  return {
    extraThreads,
    loadedCount: state.loadedCount + appended.length,
    total: Math.max(state.total, page.total),
    nextPage: page.nextPage,
    hasMore: page.hasMore && page.nextPage !== null,
  };
}

/**
 * 共享在途 Promise 的分页加载器：
 * 并发触发（如 React Strict Mode 双挂载或点击与锚点续载叠加）时复用在途 Promise 并等待结果，
 * 绝不返回 null 误导锚点续载提前中止，同时保证同一页不重复发网络请求。
 */
export function createCommentPageLoader(options: {
  fetchPage: (page: number) => Promise<LoadMoreCommentsResult>;
  onPageLoaded?: (page: CommentPageSuccess) => void;
  onLoadingChange?: (loading: boolean) => void;
  onErrorChange?: (failed: boolean) => void;
}) {
  let inFlight: Promise<CommentPageSuccess | null> | null = null;
  return (pageToLoad: number): Promise<CommentPageSuccess | null> => {
    if (inFlight) return inFlight;
    options.onLoadingChange?.(true);
    options.onErrorChange?.(false);
    const task = (async () => {
      try {
        const result = await options.fetchPage(pageToLoad);
        if (!result.ok) {
          options.onErrorChange?.(true);
          return null;
        }
        options.onPageLoaded?.(result);
        return result;
      } catch {
        options.onErrorChange?.(true);
        return null;
      } finally {
        inFlight = null;
        options.onLoadingChange?.(false);
      }
    })();
    inFlight = task;
    return task;
  };
}

/**
 * 评论锚点续载循环：
 * 若 URL 指向 #comment-<id> / #comments-<id> 且目标评论尚未在 DOM 中，则逐页续载直到命中或到达页尾；
 * 复用共享在途 Promise，因此在 Strict Mode 下首轮 cleanup 后二轮挂载重入仍可无缝接续拉取后续页。
 */
export async function seekCommentAnchor(options: {
  getHash: () => string;
  hasElement: (id: string) => boolean;
  getCursor: () => CommentPageCursor;
  loadPage: (page: number) => Promise<CommentPageSuccess | null>;
  onFound: (targetId: string) => void;
  isCancelled: () => boolean;
  maxPages?: number;
}) {
  const targetId = parseCommentAnchorId(options.getHash());
  if (!targetId || options.hasElement(targetId)) return;
  const limit = options.maxPages ?? 30;
  let guard = 0;
  while (!options.isCancelled() && guard < limit) {
    if (options.hasElement(targetId)) {
      options.onFound(targetId);
      return;
    }
    const cursor = options.getCursor();
    if (!cursor.hasMore || cursor.nextPage === null) return;
    guard += 1;
    const pageResult = await options.loadPage(cursor.nextPage);
    if (!pageResult || options.isCancelled()) return;
    const found = pageResult.data.some(
      (thread) => `comment-${thread.id}` === targetId || thread.replies.some((reply) => `comment-${reply.id}` === targetId),
    );
    if (found) {
      options.onFound(targetId);
      return;
    }
  }
}

export default function CommentMore({
  refId,
  initialIds,
  initialNextPage,
  initialHasMore,
  initialLoadedCount,
  total,
  form,
  canReply,
}: {
  refId: string;
  initialIds: string[];
  initialNextPage: number | null;
  initialHasMore: boolean;
  initialLoadedCount: number;
  total: number;
  form: FormOptions;
  canReply: boolean;
}) {
  const t = useT();
  const initialIdSetRef = useRef<Set<string>>(new Set(initialIds));
  const [state, setState] = useState<CommentMoreState>({
    extraThreads: [],
    loadedCount: initialLoadedCount,
    total,
    nextPage: initialNextPage,
    hasMore: initialHasMore,
  });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const cursorRef = useRef<CommentPageCursor>({
    nextPage: initialNextPage,
    hasMore: initialHasMore,
  });
  const loaderRef = useRef<{ refId: string; load: (page: number) => Promise<CommentPageSuccess | null> } | null>(null);

  const loadNextPage = useCallback((pageToLoad: number) => {
    if (!loaderRef.current || loaderRef.current.refId !== refId) {
      loaderRef.current = {
        refId,
        load: createCommentPageLoader({
          fetchPage: (page) => loadMoreCommentsAction(refId, page),
          onPageLoaded: (result) => {
            cursorRef.current = {
              nextPage: result.nextPage,
              hasMore: result.hasMore && result.nextPage !== null,
            };
            setState((prev) => mergeCommentPages(prev, result, initialIdSetRef.current));
          },
          onLoadingChange: setLoading,
          onErrorChange: setFailed,
        }),
      };
    }
    return loaderRef.current.load(pageToLoad);
  }, [refId]);

  // 如果地址栏带有 #comment-<id> / #comments-<id> 且目标评论还在未加载的后续页里，自动续载直到命中并滚动定位
  useEffect(() => {
    let cancelled = false;
    const scrollToAnchor = (targetId: string) => {
      requestAnimationFrame(() => {
        const el = document.getElementById(targetId);
        if (!el) return;
        if (window.location.hash !== `#${targetId}`) {
          try {
            window.history.replaceState(window.history.state, "", `#${targetId}`);
          } catch {
            // ignore
          }
        }
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    };
    const run = () => {
      void seekCommentAnchor({
        getHash: () => window.location.hash,
        hasElement: (id) => Boolean(document.getElementById(id)),
        getCursor: () => cursorRef.current,
        loadPage: loadNextPage,
        onFound: scrollToAnchor,
        isCancelled: () => cancelled,
      });
    };
    run();
    window.addEventListener("hashchange", run);
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", run);
    };
  }, [loadNextPage]);

  return (
    <>
      {state.extraThreads.length > 0 && (
        <CommentItems threads={state.extraThreads} form={form} canReply={canReply} t={t} />
      )}
      {(state.hasMore || failed) && (
        <div className="comment-more">
          <p className="comment-more-meta">{t.comments.loadedCount(state.loadedCount, state.total)}</p>
          {state.hasMore && state.nextPage !== null && (
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => { if (state.nextPage !== null) void loadNextPage(state.nextPage); }}
            >
              {loading ? t.comments.loadingMore : t.comments.loadMore}
            </button>
          )}
          {failed && <p className="comment-more-error" role="alert">{t.comments.loadMoreFailed}</p>}
        </div>
      )}
    </>
  );
}
