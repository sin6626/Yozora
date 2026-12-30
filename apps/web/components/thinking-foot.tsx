"use client";

import { MessageCircle } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { parseCommentAnchorId } from "../lib/comment-anchor";
import { useT } from "./locale-provider";

// 一条思考的底部：赞、踩、评论三个小图标排成一行，点评论在下面展开这条的评论区（服务端已渲染好，这里只管显隐）。
// 当地址锚点指向折叠区内的 #comment-<id> 或旧邮件 #comments-<id> 时，自动展开并滚动到目标评论。
export default function ThinkingFoot({
  attitude,
  count,
  defaultOpen = false,
  children,
}: {
  attitude: ReactNode;
  count: number;
  defaultOpen?: boolean;
  children?: ReactNode;
}) {
  const t = useT().thinking;
  const [open, setOpen] = useState(defaultOpen);
  const containerRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const syncHash = () => {
      const targetId = parseCommentAnchorId(window.location.hash);
      if (!targetId || !containerRef.current) return;
      const target = containerRef.current.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
      if (!target) return;
      setOpen(true);
      requestAnimationFrame(() => {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    };

    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  return (
    <div className="thinking-foot">
      <div className="thinking-actions">
        {attitude}
        {children && (
          <button className="thinking-action" type="button" aria-label={t.comments(count)} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <MessageCircle size={15} aria-hidden="true" />
            {count > 0 && count}
          </button>
        )}
      </div>
      {children && <div ref={containerRef} className="thinking-comments" id={id} hidden={!open}>{children}</div>}
    </div>
  );
}
