/**
 * BUG-1331：TG 卡片标题的**唯一真源**（用户 2026-12-10 裁定）。
 *
 * 用户原文：「标题来源只有一个消息组的标题、内容。不存在使用视频名称的情况。
 * 没有数据就是纯视频或者图片消息。这和 TG 消息展示是一致的。」
 *
 * 因此标题只认两样：
 *   1. `caption` 首个非空行（消息组的标题/内容，零清洗、零拼接）；
 *   2. 无 caption ⇒ 该消息的类型词（视频 / 图片 / 音频 / 文件），与 TG 消息展示同口径。
 *
 * 文件名（`fileName` / `filePath`）与消息号 `#<id>` 一律**不进标题槽** ——
 * 二者是定位/存储信息，不是内容标题。此前 BUG-220 以「大量视频只有文件名」为由
 * 把文件名塞进标题，与 TG 原生展示不一致，已被本次裁定推翻。
 *
 * 纯函数、无 React 依赖，可被静态判据与单测直接驱动。
 */
import { t as defaultT } from '../../i18n'
import { cardTypeWord } from './TgMediaCard'

export function contentTitleOf(
  caption: string | null | undefined,
  type: string | undefined,
  t: (key: string) => string = defaultT,
): string {
  const head = (caption ?? '').split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0)
  if (head) return head
  return cardTypeWord(type, t)
}
