"use client";

import { useEffect, useRef, useState } from "react";
import { localizeHref } from "../lib/i18n/config";
import { notebookHref } from "../lib/notebook";
import { useLocale, useT } from "./locale-provider";

// 页脚的“复制这页的链接”，复制后文字换成结果，2 秒后换回来
export default function NotebookCopyLink({ id }: { id: string }) {
  const locale = useLocale();
  const t = useT().notebook;
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copy = async () => {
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
    timerRef.current = setTimeout(() => setStatus("idle"), 2000);
  };

  const label = status === "copied" ? t.copied : status === "failed" ? t.copyFailed : t.copyLink;

  return (
    <button type="button" className="notebook-copy" data-status={status === "idle" ? undefined : status} onClick={copy} aria-live="polite">
      {label}
    </button>
  );
}
