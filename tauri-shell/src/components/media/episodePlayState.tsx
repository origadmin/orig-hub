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
 *
 * ★ BUG-724（用户 2026-11-03 第 2 条）：「播放的视频状态提出无数遍了,仍然没有修复.」
 *
 * 上一版只有一颗 **6px 圆点**，状态词全在 `title` 里 —— 不悬停就等于没有。用户连着三轮
 * 报同一件事，根因不是判据错，而是**看不见**。同一时期剧集详情里「无字节」行本来就
 * 有文字（未缓存 / 排队中 / 缓存失败），只有「有字节」行退化成一个点 —— 同一页两种
 * 表达，用户自然读作「没有状态」。
 *
 * 现在 `withLabel` 打开时圆点后面直接跟状态词，与详情页那套文字同一种语言。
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
  /** BUG-724：圆点后面跟状态词（默认不跟，详情行已有自己的文字出口） */
  withLabel?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const { ep, transcodeFail, cacheTasks, anchor, itemId, withLabel, className } = props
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
  const hint = playStateWord(st, transcodeFail[ep.itemId] !== undefined, t)
  const dot = `h-1.5 w-1.5 shrink-0 rounded-full ${tone}`
  const common = {
    title: hint,
    'aria-label': hint,
    'data-state': st,
    'data-cached': cached,
  }
  const body = withLabel ? (
    <>
      <span className={dot} />
      <span className="whitespace-nowrap">{hint}</span>
    </>
  ) : (
    <span className={dot} />
  )
  const wrap = `inline-flex items-center gap-1 ${withLabel ? 'text-[10px]' : ''} ${className ?? ''}`
  if (anchor === 'detail')
    return (
      <span className={wrap} {...common} data-testid="episode-play-state">
        {body}
      </span>
    )
  return (
    <span
      className={wrap}
      {...common}
      data-testid={`episode-list-play-state-${itemId ?? ep.itemId}`}
    >
      {body}
    </span>
  )
}

/** 四档 → 状态词。**唯一实现**：灯与播放页顶栏芯片都读它（不各写一份 switch）。 */
export function playStateWord(
  st: EpPlayState,
  transcodeFailed: boolean,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (st === 'playable') return t('media.episode.statePlayable', undefined, '可直接播放')
  if (st === 'processing') return t('media.episode.stateProcessing', undefined, '处理中')
  if (st === 'error')
    return transcodeFailed
      ? t('media.episode.transcodeFailed', undefined, '转码失败')
      : t('media.episode.stateError', undefined, '出问题')
  return t('media.episode.stateMissing', undefined, '待处理')
}

/**
 * 播放页顶栏的「此刻这一集」状态芯片（BUG-724）。
 *
 * 与列表里的灯是**同一判据、同一份词**，区别只在受体：列表说「每一集能不能播」，
 * 这里说「你正在看的这一条是什么状态」。播放页右栏默认停在「介绍」TAB，列表根本
 * 不在视野里 —— 用户报的「播放的视频状态」正是这一刻看不到的东西。
 */
export function EpisodePlayStateChip(props: {
  ep: MediaEpisode
  transcodeFail: TranscodeFailMap
  cacheTasks: CacheTaskMap
}) {
  const { t } = useTranslation()
  const { ep, transcodeFail, cacheTasks } = props
  const st = episodePlayState(ep, transcodeFail, cacheTasks)
  const word = playStateWord(st, transcodeFail[ep.itemId] !== undefined, t)
  const tone =
    st === 'playable'
      ? 'text-emerald-500'
      : st === 'processing'
        ? 'text-blue-400'
        : st === 'error'
          ? 'text-destructive'
          : 'text-muted'
  const dot =
    st === 'playable'
      ? 'bg-emerald-500'
      : st === 'processing'
        ? 'bg-blue-400 animate-pulse'
        : st === 'error'
          ? 'bg-destructive'
          : 'bg-border'
  return (
    <span
      data-testid="viewer-play-state"
      data-state={st}
      data-cached={hasMediaBytes(ep) ? '1' : '0'}
      title={word}
      className={`inline-flex shrink-0 items-center gap-1 rounded bg-surface-2/70 px-1.5 py-0.5 text-[10px] ${tone}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="whitespace-nowrap">{word}</span>
    </span>
  )
}
