/**
 * TG 订阅分组区的**唯一派生真源**（BUG-1364）。
 *
 * 用户裁定（2026-12-14）：旧四行「全部订阅 / 未分组 / MyTop / 全网分组中心A」改为
 * **三组 + 收藏**。「未分组」是「全部订阅」的子集（真栈 488 = 538 − 30 − 20），
 * 与 folder 并列本身逻辑冲突，整行连同 `group:__ungrouped__` 通路一并删除
 * （`context-actions.md` A2、`page-structure-standard.md` P10）。
 *
 * 「收藏」不是分组，是 TG Saved Messages 的**单条快捷入口**：不显示计数，
 * 点击直接进 `channel:<savedChatId>`；chatId 只取 `/api/tg/session.user_id`，
 * 拿不到就不渲染（数据未就绪不占位，BUG-318 纪律）。
 */

/** 「全部订阅」内部键（不进 nav 契约）。 */
export const ALL_KEY = '__all__'
/** 「收藏」快捷入口内部键（不是分组，不进 nav 契约）。 */
export const SAVED_KEY = '__saved__'

export interface SubscriptionChannelLike {
  folder?: string | null
}

export interface SubscriptionSection {
  key: string
  title: string
  /** 只有「全部订阅」与真实分组有计数；收藏快捷入口恒 undefined。 */
  count?: number
  kind: 'all' | 'folder' | 'saved'
}

/**
 * 从同一份频道目录派生分组区行序：全部订阅 → 真实 folder（按频道中首次出现顺序）
 * → 收藏快捷入口（savedChatId 有效时）。不改入参。
 */
export function deriveSubscriptionSections<T extends SubscriptionChannelLike>(
  channels: readonly T[],
  labels: { all: string; saved: string },
  savedChatId: number | null | undefined,
): SubscriptionSection[] {
  const folders = new Map<string, number>()
  for (const ch of channels) {
    const folder = ch.folder
    if (folder) folders.set(folder, (folders.get(folder) ?? 0) + 1)
  }
  const out: SubscriptionSection[] = [
    { key: ALL_KEY, title: labels.all, count: channels.length, kind: 'all' },
  ]
  for (const [title, count] of folders) {
    out.push({ key: `f:${title}`, title, count, kind: 'folder' })
  }
  if (typeof savedChatId === 'number' && savedChatId > 0) {
    out.push({ key: SAVED_KEY, title: labels.saved, kind: 'saved' })
  }
  return out
}
