// 评论锚点解析：统一单数为 #comment-<id>，同时向后兼容旧回复邮件中的 #comments-<id>。

export function parseCommentAnchorId(hash: string | null | undefined): string | null {
  if (!hash || typeof hash !== "string") return null;
  const trimmed = hash.trim();
  const match = /^#comments?-([A-Za-z0-9_-]+)$/.exec(trimmed);
  return match ? `comment-${match[1]}` : null;
}
