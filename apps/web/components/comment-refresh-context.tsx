"use client";

import { createContext, useContext, type ReactNode } from "react";

type CommentRefreshFn = () => void | Promise<void>;

const CommentRefreshContext = createContext<CommentRefreshFn | null>(null);

export function CommentRefreshProvider({
  onRefresh,
  children,
}: {
  onRefresh: CommentRefreshFn;
  children: ReactNode;
}) {
  return (
    <CommentRefreshContext.Provider value={onRefresh}>
      {children}
    </CommentRefreshContext.Provider>
  );
}

export function useCommentRefresh(): CommentRefreshFn | null {
  return useContext(CommentRefreshContext);
}
