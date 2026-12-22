import type { SuzuriAiDialogueParticipants } from '@suzuri/editor/schema'
import type { ShallowRef } from 'vue'

import { getActivePinia } from 'pinia'
import { shallowRef, watchEffect } from 'vue'

import { API_URL } from '~/constants/env'
import { useUserStore } from '~/stores/user'

import {
  buildSiteAiDialogueParticipants,
  DEFAULT_AI_DIALOGUE_PARTICIPANTS,
  parseThemeAiDialogueSpeakers,
  serializeAiDialogueParticipants,
  type AiDialogueSpeakerPreset,
} from '../../../../../../shared/ai-dialogue-participants'

export {
  buildSiteAiDialogueParticipants,
  DEFAULT_AI_DIALOGUE_PARTICIPANTS,
}

const themeSpeakersRef = shallowRef<readonly AiDialogueSpeakerPreset[]>([])
let themeSpeakersKey = ''
let themeFetchInFlight: Promise<void> | null = null

function refreshThemeSpeakersSilently(): void {
  if (typeof fetch !== 'function' || !API_URL || themeFetchInFlight) return
  const baseUrl = API_URL.replace(/\/$/, '')
  themeFetchInFlight = fetch(`${baseUrl}/snippets/theme/yozora`, {
    credentials: 'include',
  })
    .then(async (res) => {
      if (!res.ok) return
      const payload: unknown = await res.json().catch(() => null)
      const parsed = parseThemeAiDialogueSpeakers(payload)
      const nextKey = JSON.stringify(parsed)
      if (nextKey !== themeSpeakersKey) {
        themeSpeakersKey = nextKey
        themeSpeakersRef.value = parsed
      }
    })
    .catch(() => {
      // 片段尚未创建或离线时静默忽略，不弹错误提示
    })
    .finally(() => {
      themeFetchInFlight = null
    })
}

/**
 * 返回引用稳定的站点 AI 对话参与者配置：
 * - user 动态取当前站长昵称与头像（兜底「站长」）；
 * - speakers 按需读取 theme/yozora 片段中的 aiDialogue.speakers；
 * - 仅在内容真正变化时更新引用，避免无关重渲染触发 SuzuriEditor 刷新。
 */
export function useAiDialogueParticipants(): ShallowRef<SuzuriAiDialogueParticipants> {
  const participants = shallowRef<SuzuriAiDialogueParticipants>(
    DEFAULT_AI_DIALOGUE_PARTICIPANTS,
  )

  if (!getActivePinia()) {
    return participants
  }

  const userStore = useUserStore()
  refreshThemeSpeakersSilently()

  let lastKey = serializeAiDialogueParticipants(DEFAULT_AI_DIALOGUE_PARTICIPANTS)

  watchEffect(() => {
    const owner = userStore.user
    const next = buildSiteAiDialogueParticipants({
      ownerName: owner?.name?.trim() || owner?.username?.trim() || undefined,
      ownerAvatar: owner?.avatar,
      speakers: themeSpeakersRef.value,
    })
    const nextKey = serializeAiDialogueParticipants(next)
    if (nextKey !== lastKey) {
      lastKey = nextKey
      participants.value = next
    }
  })

  return participants
}
