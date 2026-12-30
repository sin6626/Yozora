import type { SuzuriLinkCardMeta } from '@suzuri/editor/react'
import { normalizeHexColor } from '@suzuri/editor/schema'

import { $api } from '~/utils/request'

export const helperApi = {
  async linkMeta(
    url: string,
    signal?: AbortSignal,
  ): Promise<SuzuriLinkCardMeta | null> {
    try {
      const data = await $api<SuzuriLinkCardMeta>('/helper/link-meta', {
        method: 'POST',
        body: { url },
        signal,
        // LinkCard 元数据解析失败时静默退回域名/手动填写，不弹全局错误 toast 打断写作
        onResponseError: () => {},
      })
      if (!data || typeof data !== 'object') return null
      const themeColor = normalizeHexColor(data.themeColor)
      return {
        ...(typeof data.title === 'string' && data.title
          ? { title: data.title }
          : {}),
        ...(typeof data.description === 'string' && data.description
          ? { description: data.description }
          : {}),
        ...(typeof data.image === 'string' && data.image
          ? { image: data.image }
          : {}),
        ...(typeof data.favicon === 'string' && data.favicon
          ? { favicon: data.favicon }
          : {}),
        ...(typeof data.siteName === 'string' && data.siteName
          ? { siteName: data.siteName }
          : {}),
        ...(themeColor ? { themeColor } : {}),
      }
    } catch {
      return null
    }
  },
}
