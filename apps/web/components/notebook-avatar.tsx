"use client";

import { useState } from "react";
import { notebookMediaUrl, type NotebookProfileAvatar } from "../lib/notebook";

// 来自真相源 index.json 的圆形头像，图片失效时优雅降级为中性首字圆标，绝不硬编码本地资源
export default function NotebookAvatar({
  avatar,
  name,
  className,
}: {
  avatar: NotebookProfileAvatar;
  name: string;
  className: string;
}) {
  const src = notebookMediaUrl(avatar);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;

  if (failed) {
    const initial = Array.from(name.trim())[0] ?? "";
    return (
      <span className={`${className} notebook-avatar-fallback`} aria-hidden="true" lang="zh-CN">
        {initial}
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- 走站点私有仓白名单流式代理 /api/notebook/media
    <img
      className={className}
      src={src}
      alt={name}
      width={avatar.width}
      height={avatar.height}
      decoding="async"
      onError={() => setFailedSrc(src)}
    />
  );
}
