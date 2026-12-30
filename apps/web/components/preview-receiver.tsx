"use client";

import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { parsePreviewMessage, type PreviewRenderData } from "../lib/preview-protocol";
import { formatDate } from "../lib/date";
import "./post-detail.css";
import "./note-extras.css";

function safeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (/^(?:https?:\/\/|mailto:|\/|#)/i.test(trimmed)) return trimmed;
  return "";
}

type ReceiverStatus = "unauthorized" | "waiting" | "ready" | "disconnected";

export default function PreviewReceiver({
  allowedOrigin,
  previewKey,
}: {
  allowedOrigin: string | null;
  previewKey: string | null;
}) {
  const valid = Boolean(allowedOrigin && previewKey);
  const [connectionState, setConnectionState] = useState<"waiting" | "ready" | "disconnected">("waiting");
  const [payload, setPayload] = useState<PreviewRenderData | null>(null);
  const status: ReceiverStatus = valid ? connectionState : "unauthorized";

  useEffect(() => {
    if (!allowedOrigin || !previewKey) {
      return;
    }
    const openerWindow = window.opener as Window | null;
    if (!openerWindow || openerWindow.closed) {
      queueMicrotask(() => setConnectionState("disconnected"));
      return;
    }

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== allowedOrigin) return;
      if (event.source !== openerWindow) return;
      const parsed = parsePreviewMessage(event.data, previewKey);
      if (!parsed) return;
      setPayload(parsed);
      setConnectionState("ready");
    };

    window.addEventListener("message", handleMessage);
    try {
      openerWindow.postMessage("ok", allowedOrigin);
    } catch {
      queueMicrotask(() => setConnectionState("disconnected"));
    }

    const checkOpener = window.setInterval(() => {
      if (openerWindow.closed) {
        setConnectionState("disconnected");
        window.clearInterval(checkOpener);
      }
    }, 2000);

    return () => {
      window.removeEventListener("message", handleMessage);
      window.clearInterval(checkOpener);
    };
  }, [allowedOrigin, previewKey]);

  if (status === "unauthorized") {
    return (
      <article className="post-detail">
        <header className="page-heading">
          <h1>预览来源未授权</h1>
          <p className="post-meta">请从受信任的后台写作页面点击「预览」按钮打开此页面。</p>
        </header>
      </article>
    );
  }

  if (!payload) {
    return (
      <article className="post-detail">
        <header className="page-heading">
          <h1>{status === "disconnected" ? "预览连接已断开" : "正在连接后台预览…"}</h1>
          <p className="post-meta">
            {status === "disconnected"
              ? "未检测到活跃的后台写作窗口，请回到后台重新点击「预览」。"
              : "正在等待后台写作页同步内容。"}
          </p>
        </header>
      </article>
    );
  }

  return (
    <article className="post-detail">
      {payload.cover && (
        <div className="note-cover">
          {/* eslint-disable-next-line @next/next/no-img-element -- 实时预览封面地址 */}
          <img src={payload.cover} alt="" decoding="async" />
        </div>
      )}
      <header className="page-heading">
        <p className="post-meta" role="status">
          {status === "disconnected" ? "预览模式（后台编辑窗口已关闭，当前显示最后一次同步内容）" : "实时预览模式（未发布，不会被搜索引擎收录）"}
        </p>
        <h1 className="post-detail-title">{payload.title || "无题"}</h1>
        {payload.subtitle && <p className="post-meta">{payload.subtitle}</p>}
        {(payload.created || payload.mood || payload.weather) && (
          <div className="post-meta detail-meta">
            {payload.created && <time dateTime={payload.created}>{formatDate(payload.created)}</time>}
            {payload.mood && <span>心情：{payload.mood}</span>}
            {payload.weather && <span>天气：{payload.weather}</span>}
          </div>
        )}
      </header>
      <div className="post-list-content">
        {payload.banner && (
          <p className="note-banner" data-type={payload.banner.type} role="note">
            <span>{payload.banner.message}</span>
          </p>
        )}
        <div className="article-body">
          {payload.text.trim() ? (
            <Markdown remarkPlugins={[remarkGfm, remarkCjkFriendly]} urlTransform={safeMarkdownUrl}>
              {payload.text}
            </Markdown>
          ) : (
            <p className="post-empty">暂无正文内容</p>
          )}
        </div>
      </div>
    </article>
  );
}
