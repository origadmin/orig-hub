import type { MediaEpisode } from '../../api/media'
import type { TgCacheTask } from '../../types'
import { useTranslation } from '../../i18n'
import { episodeCacheStatus, episodeRecacheCandidates } from '../../lib/mediaSources'
import { hasMediaBytes } from '../../lib/tgmedia'

/**
 * 分集播放状态灯 —— **唯一实现**（BUG-697 立项，BUG-721 抽公用）。
 *
 * 立项原话（用户 2026-11-02 第 4 条）：「视频针对播放应该有状态灯(后端好像有转码?),
 * 可直接播放, 处理中, 完成, 出问题了. 这些状态都需要评估.」
 *
 * 为什么必须抽出来（BUG-721）：同一部剧的分集列表出现在**两个地方** ——
 * 剧集详情左栏（`SeriesDetail`）与播放页右栏（`EpisodeList`）。上一版只在剧集详情
 * 实现了灯，播放页列表没有，用户 2026-11-02 第 4 条复报「播放页面列表缺少之前提出的
 * 可播放状态. 严重疏漏问题.」—— 同一份事实在两处出现不同答案，根因就是**两份实现**。
 * 现在灯与判据只此一份，两处共用（与 BUG-490「播放只有一个入口」同一条纪律）。
 *
 * 四档，`data-state` 可核：
 * - `playable` **可直接播放**：有字节且无失败记录；
 * - `processing` **处理中**：该集有排队/在跑的缓存任务（字节还没落地）；
 * - `error` **出问题**：转码失败过（`transcodeFail`），或缓存任务失败/中断/完成却无字节；
 * - `missing` **待处理**：无字节、无任务、无失败 —— 还没轮到它。
 *
 * 「完成」为什么不单独占一档：它的**可观测结果就是「能播」**，与 `playable` 是同一事实的
 * 两个说法；另起一档会出现「既能播又是完成」的双灯。这一档的原始事实改用
 * `data-cached="1|0"` 暴露（字节是否已落地），需要区分时读它。
 */
export type EpPlayState = 'playable' | 'processing' | 'error' | 'missing'

/** 转码失败记录（`probeMediaStream` 探到的内容级事实） */
export type TranscodeFailInfo = {
  reason: string | null
  attempts: number
  retryAt: number
  /** BUG-710：自动重试用尽（终态）。此时不再显示「N 分钟后自动重试」。 */
  exhausted: boolean
}

export type TranscodeFailMap = Record<number, TranscodeFailInfo>
export type CacheTaskMap = Record<string, TgCacheTask | null>

export function episodePlayState(
  ep: MediaEpisode,
  transcodeFail: TranscodeFailMap,
  cacheTasks: CacheTaskMap,
): EpPlayState {
  const failedTranscode = transcodeFail[ep.itemId] !== undefined
  const ref = episodeRecacheCandidates(ep)[0]?.ref ?? null
  const st = episodeCacheStatus(ref ? (cacheTasks[ref] ?? null) : null)
  const cacheBad =
    st.kind === 'failed' || st.kind === 'interrupted' || st.kind === 'done-no-bytes'
  if (failedTranscode || cacheBad) return 'error'
  if (st.kind === 'queued' || st.kind === 'running') return 'processing'
  if (hasMediaBytes(ep)) return 'playable'
  return 'missing'
}

/**
 * 状态灯本体。行内只放「灯」不放文字（列表要能一行扫完），完整说法进 `title`。
 * `data-state` / `data-cached` 是验收锚点，别改语义。
 */
export function EpisodePlayStateDot(props: {
  ep: MediaEpisode
  transcodeFail: TranscodeFailMap
  cacheTasks: CacheTaskMap
  /**
   * 锚点归属：`detail` = 剧集详情选集行（`episode-play-state`）；
   * `list` = 播放页右栏列表（`episode-list-play-state-<itemId>`）。
   *
   * 为什么不直接传 `testId` 字符串：门禁 `check_ui_entries.py` 只认**字面量**写法
   * （属性值直接写字符串），经 prop 传入会变成「登记了但代码里找不到」的假 warn。
   * 两个分支只有 testid 不同，其余（颜色/标题/`data-state`/`data-cached`）共用同一份。
   */
  anchor: 'detail' | 'list'
  /** `anchor='list'` 时必填 —— 逐行锚点要能唯一定位到某一条 */
  itemId?: number
  className?: string
}) {
  const { t } = useTranslation()
  const { ep, transcodeFail, cacheTasks, anchor, itemId, className } = props
  const st = episodePlayState(ep, transcodeFail, cacheTasks)
  const cached = hasMediaBytes(ep) ? '1' : '0'
  const tone =
    st === 'playable'
      ? 'bg-emerald-500'
      : st === 'processing'
        ? 'bg-blue-400 animate-pulse'
        : st === 'error'
          ? 'bg-destructive'
          : 'bg-border'
  const hint =
    st === 'playable'
      ? t('media.episode.statePlayable', undefined, '可直接播放')
      : st === 'processing'
        ? t('media.episode.stateProcessing', undefined, '处理中')
        : st === 'error'
          ? transcodeFail[ep.itemId] !== undefined
            ? t('media.episode.transcodeFailed', undefined, '转码失败')
            : t('media.episode.stateError', undefined, '出问题')
          : t('media.episode.stateMissing', undefined, '待处理')
  const dot = `h-1.5 w-1.5 shrink-0 rounded-full ${tone} ${className ?? ''}`
  const common = {
    className: dot,
    title: hint,
    'aria-label': hint,
    'data-state': st,
    'data-cached': cached,
  }
  if (anchor === 'detail') return <span data-testid="episode-play-state" {...common} />
  return <span data-testid={`episode-list-play-state-${itemId ?? ep.itemId}`} {...common} />
}
