import "server-only";
import type { SuzuriAiDialogueParticipants } from "@suzuri/editor/schema";
import {
  buildSiteAiDialogueParticipants,
  DEFAULT_AI_DIALOGUE_PARTICIPANTS,
  parseThemeAiDialogueSpeakers,
  serializeAiDialogueParticipants,
} from "../../../shared/ai-dialogue-participants";
import { getOwner, getThemeConfig } from "./blog-data";

export {
  buildSiteAiDialogueParticipants,
  DEFAULT_AI_DIALOGUE_PARTICIPANTS,
  serializeAiDialogueParticipants,
};

// 站点 AI 对话参与者配置（与后台共用 shared/ai-dialogue-participants.ts）：
// 站长昵称与头像读自已缓存的 getOwner()（兜底「站长」），角色预设按需读自已缓存的 theme/yozora 片段。
export async function getAiDialogueParticipants(): Promise<SuzuriAiDialogueParticipants> {
  const [owner, themeConfig] = await Promise.all([
    getOwner().catch(() => null),
    getThemeConfig().catch(() => null),
  ]);
  return buildSiteAiDialogueParticipants({
    ownerName: owner?.name,
    ownerAvatar: owner?.avatar,
    speakers: parseThemeAiDialogueSpeakers(themeConfig),
  });
}
