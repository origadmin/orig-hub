import type { MediaEpisode } from '../api/media'
import { bakeMediaItem, resetMediaStream } from '../api/media'
import { episodeRecacheCandidates, recacheFromSource } from './mediaSources'

/**
 * ★ BUG-732（用户 2026-11-03 第 3 批第 2 条）：「出问题处理没有提醒和处理方式.」
 *
 * 「修一集」这个动作只有**两种**成因，各走一条路 —— 不要给用户一个猜的动作：
 *
 * | 成因 | 事实来源 | 动作 |
 * |---|---|---|
 * | 转码失败 | `transcodeFail[itemId]` | `resetMediaStream` 删代理产物与失败标记 → `bakeMediaItem` 立刻重烤 |
 * | 缓存失败/中断/已取消/完成却无字节 | 缓存任务记录 | `recacheFromSource` 按这一集的来源坐标重新入队 |
 *
 * 顺序与 `SeriesDetail.rebuildTranscode` 逐字一致（删完必须**立刻**重烤，
 * 否则界面看起来好了、实际要等下次播放才动 —— BUG-653）。
 *
 * 为什么不把 `SeriesDetail` 那份也并进来：那边还有「多来源先选源」的弹窗流程
 * （`sourcePick`），是**同一个动作的另一种入口**，不是第二份实现。这里只服务
 * 播放页右栏/顶栏这类「一行一个处置」的场景（单来源、无弹窗）。
 */
export type RepairOutcome = 'rebuilt' | 'requeued' | 'no-source' | 'failed'

export async function repairEpisode(
  ep: MediaEpisode,
  transcodeFailed: boolean,
): Promise<RepairOutcome> {
  if (transcodeFailed) {
    const r = await resetMediaStream(ep.itemId)
    if (!r.ok) return 'failed'
    void bakeMediaItem(ep.itemId)
    return 'rebuilt'
  }
  const cand = episodeRecacheCandidates(ep)[0]
  if (!cand) return 'no-source'
  try {
    await recacheFromSource(cand.ref, cand.source)
    return 'requeued'
  } catch {
    return 'failed'
  }
}
