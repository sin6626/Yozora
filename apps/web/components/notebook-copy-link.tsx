"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { localizeHref } from "../lib/i18n/config";
import { notebookHref } from "../lib/notebook";
import { useLocale, useT } from "./locale-provider";

// 页脚的“复制这页的链接”，复制后文字换成结果，2 秒后换回来
export default function NotebookCopyLink({ id }: { id: string }) {
  const locale = useLocale();
  const t = useT().notebook;
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  // 结果的字比原来短：这 2 秒里按钮占的宽度不变，自己不会缩到鼠标外面，旁边的标签也不会跟着挪
  const [width, setWidth] = useState<number>();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    setWidth(event.currentTarget.getBoundingClientRect().width);
    const href = localizeHref(notebookHref(id), locale);
    const fullUrl = `${window.location.origin}${href}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(fullUrl);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setStatus("idle");
      setWidth(undefined);
    }, 2000);
  };

  const label = status === "copied" ? t.copied : status === "failed" ? t.copyFailed : t.copyLink;

  return (
    <button type="button" className="notebook-copy" data-status={status === "idle" ? undefined : status} style={{ minWidth: width }} onClick={copy} aria-live="polite">
      {label}
    </button>
  );
}
