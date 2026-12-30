"use client";

import { useEffect } from "react";
import { parseCommentAnchorId } from "../lib/comment-anchor";

/**
 * 兼容历史回复邮件中的复数锚点 #comments-<id> 与标准 #comment-<id>：
 * 当目标元素在当前 DOM 中时，自动滚动定位并规范化地址栏 hash（不刷新页面）。
 */
export default function CommentAnchorScroll() {
  useEffect(() => {
    const scrollToTarget = () => {
      const targetId = parseCommentAnchorId(window.location.hash);
      if (!targetId) return;
      const el = document.getElementById(targetId);
      if (!el) return;
      if (window.location.hash !== `#${targetId}`) {
        try {
          window.history.replaceState(window.history.state, "", `#${targetId}`);
        } catch {
          // ignore
        }
      }
      requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    };

    scrollToTarget();
    window.addEventListener("hashchange", scrollToTarget);
    return () => window.removeEventListener("hashchange", scrollToTarget);
  }, []);

  return null;
}
