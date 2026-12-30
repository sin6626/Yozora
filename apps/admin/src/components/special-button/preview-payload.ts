// 仅提取桌面预览渲染所需字段，避免通过 postMessage 发送密码、定位等敏感字段。

export function sanitizePreviewPayload(
  rawData: Record<string, any>,
  renderedText: string,
): Record<string, unknown> {
  const safeMeta: Record<string, unknown> = {}
  if (rawData.meta && typeof rawData.meta === 'object') {
    if (typeof rawData.meta.cover === 'string' && rawData.meta.cover.trim()) {
      safeMeta.cover = rawData.meta.cover.trim()
    }
    if (rawData.meta.banner && typeof rawData.meta.banner === 'object') {
      safeMeta.banner = rawData.meta.banner
    }
  }

  return {
    id: `preview-${rawData.id ?? 'new'}`,
    title: typeof rawData.title === 'string' ? rawData.title : '',
    subtitle: typeof rawData.subtitle === 'string' ? rawData.subtitle : undefined,
    text: renderedText,
    created:
      rawData.created instanceof Date
        ? rawData.created.toISOString()
        : typeof rawData.created === 'string'
          ? rawData.created
          : undefined,
    mood: typeof rawData.mood === 'string' ? rawData.mood : undefined,
    weather: typeof rawData.weather === 'string' ? rawData.weather : undefined,
    meta: Object.keys(safeMeta).length > 0 ? safeMeta : undefined,
  }
}
