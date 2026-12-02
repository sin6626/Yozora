"use client";

import { Check, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { localizeHref } from "../lib/i18n/config";
import { useLocale, useT } from "./locale-provider";

// 单条永久直链复制按钮（底行右侧轻量次级按钮，复制后展示 2s 瞬态反馈）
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
    const href = localizeHref(`/notebook?id=${encodeURIComponent(id)}`, locale);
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
    <button
      type="button"
      className="notebook-act-btn notebook-copy-btn"
      data-status={status !== "idle" ? status : undefined}
      onClick={copy}
      aria-label={label}
      title={label}
    >
      <span className="notebook-act-icon" aria-hidden="true">
        {status === "copied" ? <Check size={15} strokeWidth={1.5} /> : <Link2 size={15} strokeWidth={1.5} />}
      </span>
      <span className="notebook-copy-text" aria-live="polite">
        {label}
      </span>
    </button>
  );
}
