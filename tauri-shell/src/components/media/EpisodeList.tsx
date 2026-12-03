import { useEffect, useMemo, useRef } from 'react'
import type { MediaEpisode } from '../../api/media'
import { mediaItemUrl } from '../../api/media'
import { cn } from '../../lib/utils'
import { coverFit, fmtDuration } from '../../lib/tgmedia'
import { CoverImage } from './CoverImage'
import { useTranslation } from '../../i18n'
import { sortEpisodes } from '../../hooks/useSeriesDetail'
import { seriesLabel } from '../../lib/displayTitle'
import { resolveDisplayName } from '../../lib/displayName'
import { EpisodePlayStateDot, episodePlayState } from './episodePlayState'
import type { CacheTaskMap, TranscodeFailMap } from './episodePlayState'

/**
 * 播放/浏览中的分集列表侧栏（纯展示）。
 *
 * 数据由调用方经 `useSeriesDetail` 取得后传入 —— 保持单一数据源，
 * 播放器的「即将播放 第 N 集」标注与这里的高亮来自同一份 episodes。
 *
 * **按媒体类型区分呈现**（剧集可以是混合内容）：
 *   视频/音频 → 集号 + 时长，点击 = 播放
 *   图片      → 类型图标 + 「图片」标签，点击 = 浏览（不进播放序列）
 * 若不做区分，图片会以「第 N 集 · --:--」的形态混在电影的分集里 ——
 * 用户报的「图片被当视频播放」正是这种呈现造成的。
 *
 * 点击某集 → 回调 `onSelect(itemId)`，由调用方定位。
 * 若目标项不在当前列表内，通过 `isSelectable` 判定为**显式禁用**：
 * 点了没反应的控件比禁用态更让人困惑。
 *
 * 行尾**不挂任何播放图标**：当前集已由「强调色底 + 强调色标题 + 序号徽标反色」表达，
 * 再挂一个 ▶ 只会让人以为那是「点这里播放本集」的按钮 —— 而当前集本来就在播，
 * 点它什么也不会发生。看得见却按不动的控件是纯误导，故不表达。
 */
export interface EpisodeListProps {
  /** 剧集标题 */
  title: string
  episodes: MediaEpisode[]
  /** 当前播放/浏览的条目 id：用于高亮与自动滚动 */
  currentItemId: number
  loading?: boolean
  error?: string | null
  /** 剧集已被删除/合并（后端 404），用于给出语义化提示而非裸报错 */
  notFound?: boolean
  onSelect: (itemId: number) => void
  /** 该项是否在当前列表内（否则禁用） */
  isSelectable?: (itemId: number) => boolean
  /** BUG-459：嵌在播放页侧栏的「列表」TAB 内 —— 宽度与边框由外层 300px 容器承担 */
  embedded?: boolean
  /**
   * BUG-721（用户 2026-11-02 第 4 条）：「播放页面列表缺少之前提出的可播放状态.
   * 严重疏漏问题.」—— 剧集详情每行有状态灯（`episode-play-state`），播放页列表没有，
   * 同一份事实两处两个答案。这里补上，且**判据与渲染都用 `./episodePlayState` 的
   * 唯一实现**（不另写一套判断）。
   *
   * 两份数据由调用方喂进来（`transcodeFail` / `cacheTasks`）；都不传时不渲染灯 ——
   * 拿不到事实就不假装知道（缺省渲染 `missing` 会把「未知」说成「待处理」）。
   */
  transcodeFail?: TranscodeFailMap
  cacheTasks?: CacheTaskMap
  /**
   * ★ BUG-732（用户 2026-11-03 第 3 批第 2 条）：「出问题处理没有提醒和处理方式.」
   *
   * 剧集详情里早有 `episode-transcode-banner`（原因 + 第 N 次 + 重试时间 + 「重建缓存」），
   * 播放页右栏一个都没有 —— 同一份事实两处两种能力（N5 不可达）。
   * 这里给**动作**；原因原文留在灯/芯片的 `title` 与顶栏提醒条（右栏只有 300px，
   * 把详情页那整条横幅搬进来会把每行撑成三行，列表就不再能一行扫完）。
   *
   * 不传 ⇒ 不渲染动作（拿不到事实就不假装能修）。
   */
  onFix?: (ep: MediaEpisode) => void
  className?: string
}

export function EpisodeList({
  title,
  episodes,
  currentItemId,
  loading,
  error,
  notFound,
  onSelect,
  isSelectable,
  embedded,
  transcodeFail,
  cacheTasks,
  onFix,
  className,
}: EpisodeListProps) {
  const { t } = useTranslation()
  const activeRef = useRef<HTMLButtonElement | null>(null)

  const sorted = useMemo(() => sortEpisodes(episodes ?? []), [episodes])

  /**
   * 同类序列内的序号：视频与图片**各自从 1 起**。
   *
   * 不直接用 episodeNo —— 图片在加入剧集时也会占用集号（实测某剧集
   * 视频集号为 1、2、6、7、8，因为 3、4、5 被图片占了），直接显示会跳号。
   * 侧栏的作用是导航，按「连着播第几个」呈现更符合心智；
   * 原始集号在副行以 `E<n>` 标出，避免与数据脱节。
   */
  const seqNo = useMemo(() => {
    const m = new Map<number, { pos: number; isPhoto: boolean }>()
    let v = 0
    let p = 0
    for (const e of sorted) {
      const isPhoto = e.kind === 'photo'
      m.set(e.itemId, { pos: isPhoto ? ++p : ++v, isPhoto })
    }
    return m
  }, [sorted])

  const videoCount = useMemo(() => sorted.filter((e) => e.kind !== 'photo').length, [sorted])
  const photoCount = sorted.length - videoCount

  // 切集后把当前项滚进可视区（长剧集不滚动会看不到高亮在哪）
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [currentItemId, sorted.length])

  /**
   * 当前项在「同类型序列」内的位置 —— 与播放器返回行同源。
   * 不用 episodeNo：混合剧集里图片会被编出「第 4 集」这种误导性编号，
   * 且 episodeNo 本身会断档（实测某剧集为 4、5、7），直接显示会错位。
   */
  const seqInfo = useMemo(() => {
    const c = sorted.find((e) => e.itemId === currentItemId)
    if (!c) return null
    const isPhoto = c.kind === 'photo'
    const seq = sorted.filter((e) => (e.kind === 'photo') === isPhoto)
    return { pos: seq.findIndex((e) => e.itemId === currentItemId) + 1, total: seq.length }
  }, [sorted, currentItemId])

  const empty = !loading && (error || sorted.length === 0)

  /** 两份事实都没喂 ⇒ 不渲染状态灯（不把「未知」渲染成「待处理」） */
  const showPlayState = transcodeFail !== undefined || cacheTasks !== undefined

  /** 头部计数：混合剧集把两类都标出来，避免「8 集」实为 5 视频 + 3 图片的误导 */
  const headerCount = (() => {
    if (empty) return null
    if (videoCount > 0 && photoCount > 0)
      return t('player.mixedCount', { v: videoCount, p: photoCount })
    if (!seqInfo) return `${sorted.length}`
    return `${seqInfo.pos}/${seqInfo.total}`
  })()

  return (
    <aside
      className={cn(
        // BUG-459：独立挂载时仍是 300px + 左边框（契约不变）；嵌进播放页 TAB 时
        // 交出宽度与边框，由外层 300px 容器统一承担（避免双线/双宽）。
        embedded
          ? 'flex min-h-0 w-full flex-1 flex-col bg-transparent'
          : 'flex w-[300px] shrink-0 flex-col border-l border-border-subtle/60 bg-surface/30',
        className,
      )}
      aria-label={t('player.episodes')}
    >
      {/* BUG-636（用户 2026-10-31 第 3 条）：「播放页面菜单 ICON 不要」。
          此处原有一枚 `ListVideo` 装饰图标（横线 + 播放三角，看起来像「菜单」），
          而紧挨着的标题已经写明了这是什么列表 ⇒ 纯噪声，删掉图标、标题左移占位。 */}
      <div
        className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 px-3 py-2.5"
        data-testid="episode-list-header"
      >
        <span
          className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg-strong"
          title={title}
        >
          {title || t('player.episodes')}
        </span>
        {headerCount && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted">{headerCount}</span>
        )}
      </div>

      {loading && <div className="p-3 text-[11px] text-muted">{t('player.episodesLoading')}</div>}

      {empty && (
        <div className="p-3 text-[11px] text-muted">
          {notFound
            ? t('media.seriesGone')
            : error
              ? t('player.episodesFailed')
              : t('player.episodesEmpty')}
        </div>
      )}

      {!loading && !empty && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {sorted.map((ep) => {
            const active = ep.itemId === currentItemId
            const enabled = isSelectable ? isSelectable(ep.itemId) : true
            const isPhoto = ep.kind === 'photo'
            const seq = seqNo.get(ep.itemId)
            // 显名（D24-A / BUG-310）：行标签走**唯一**解析函数
            // 「用户自定义集名 ＞ 剧名+集号（单集用剧名）＞ 来源原文」。
            // 此前是裸 `ep.title` 加自造兜底链，与文件域卡片各说各话。
            const label =
              resolveDisplayName({
                episode: {
                  season: ep.season,
                  episodeNo: ep.episodeNo,
                  episodeNoEnd: ep.episodeNoEnd,
                  title: ep.title,
                },
                series: { title },
                seriesEpisodeCount: sorted.length,
              }) ||
              (isPhoto ? t('player.photoEp', { n: seq?.pos ?? 1 }) : '') ||
              t('player.untitled')
            /* BUG-732：处置入口的显隐读**同一份判据**（不另写一套 if） */
            const playState = showPlayState
              ? episodePlayState(ep, transcodeFail ?? {}, cacheTasks ?? {})
              : null
            const fixable = playState === 'error' || playState === 'cancelled'
            const fixWord = transcodeFail?.[ep.itemId]
              ? t('media.episode.transcodeRebuild', undefined, '重建缓存')
              : t('media.recache', undefined, '重新缓存')
            return (
              <button
                key={ep.id}
                ref={active ? activeRef : undefined}
                type="button"
                disabled={!enabled}
                data-testid={`episode-list-item-${ep.itemId}`}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  if (!active && enabled) onSelect(ep.itemId)
                }}
                className={cn(
                  'flex w-full items-start gap-2.5 border-b border-border-subtle/30 px-3 py-2 text-left transition-colors',
                  active ? 'bg-accent/10' : enabled ? 'hover:bg-surface-2/60' : 'opacity-45',
                  !enabled && 'cursor-not-allowed',
                )}
              >
                {/* 徽标：视频给集号，图片给**真实缩略图**（64×48）。
                    此前图片只给一个 24×24 的类型图标 —— 图标不区分是哪一张，
                    在「找某一张图」的导航场景里等于没有信息。 */}
                {isPhoto ? (
                  <span
                    className={cn(
                      'relative mt-0.5 h-12 w-16 shrink-0 overflow-hidden rounded',
                      active ? 'bg-accent/20 ring-1 ring-accent/60' : 'bg-surface-2',
                    )}
                    title={t('player.photoLabel')}
                  >
                    {/* BUG-1243：裸 <img> 换成 CoverImage —— 加载失败落统一占位，
                        不再把浏览器破图图标裸露在剧集列表里。 */}
                    <CoverImage
                      src={ep.poster ?? mediaItemUrl(ep.itemId)}
                      alt={ep.title || t('player.photoLabel')}
                      kind={ep.kind}
                      /* 图片完整显示、不裁切（coverFit：photo → object-contain） */
                      fit={coverFit(ep.kind)}
                      className="h-full w-full"
                    />
                  </span>
                ) : (
                  <span
                    className={cn(
                      'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-[11px] font-semibold tabular-nums',
                      active ? 'bg-accent text-white' : 'bg-surface-2 text-fg-mid',
                    )}
                  >
                    {seq?.pos ?? ep.episodeNo}
                  </span>
                )}

                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block truncate text-[12px] leading-snug',
                      active ? 'font-medium text-accent' : 'text-fg-strong',
                    )}
                    title={ep.title || ''}
                  >
                    {label}
                  </span>
                  <span className="mt-0.5 block text-[11px] tabular-nums text-muted">
                    {/* BUG-721：可播放状态灯（与剧集详情同一实现、同一四档语义）。
                        BUG-724（用户 2026-11-03 第 2 条「播放的视频状态提出无数遍了」）：
                        **必须带状态词**。上一版只有一颗 6px 圆点、说法全在 `title` 里，
                        不悬停等于没有 —— 剧集详情里「无字节」行本来就有文字（未缓存 /
                        排队中 / 缓存失败），只有这里退化成一个点，于是同一页两种表达，
                        读作「没有状态」。现在与详情页同一种语言：`● 已缓存`（BUG-762：词随
                        `episodePlayState` 唯一实现，不再自称「可直接播放」）。 */}
                    {showPlayState ? (
                      <EpisodePlayStateDot
                        ep={ep}
                        transcodeFail={transcodeFail ?? {}}
                        cacheTasks={cacheTasks ?? {}}
                        anchor="list"
                        itemId={ep.itemId}
                        withLabel
                        className="mr-1 align-middle"
                      />
                    ) : null}
                    {showPlayState ? <span className="mr-1">·</span> : null}
                    {isPhoto ? (
                      t('player.photoLabel')
                    ) : (
                      <>
                        {/* 集号与「第几个」不一致时（图片占用了集号）标出原始集号，避免与数据脱节 */}
                        {ep.episodeNo !== seq?.pos ? `E${ep.episodeNo} · ` : ''}
                        {fmtDuration(ep.duration ?? undefined) || '--:--'}
                      </>
                    )}
                    {!enabled && ` · ${t('player.notInPlaylist')}`}
                    {/* ★ BUG-732：出问题/已取消的行必须给**处置**。
                        行本身是 <button>，这里用 `span role=button`（与
                        `episode-nobytes-cache` 同一模式），并 `stopPropagation`
                        —— 点「重建缓存」不能顺手把这一集切走。 */}
                    {fixable && onFix ? (
                      <span
                        role="button"
                        tabIndex={0}
                        data-testid={`episode-list-fix-${ep.itemId}`}
                        title={fixWord}
                        onClick={(e) => {
                          e.stopPropagation()
                          onFix(ep)
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return
                          e.preventDefault()
                          e.stopPropagation()
                          onFix(ep)
                        }}
                        className="ml-1.5 inline-block rounded bg-destructive/10 px-1.5 py-0.5 align-middle text-[10.5px] text-destructive hover:bg-destructive/20"
                      >
                        {fixWord}
                      </span>
                    ) : null}
                    {/* 合并溯源：集号重编过，必须让人知道「这条原来属于哪部剧、是第几集」——
                        否则合并后与目标原有的同号分集分不清谁是谁 */}
                    {(ep.originSeriesTitle || ep.originEpisodeNo != null) && (
                      <span className="block text-[10px] text-muted">
                        {ep.originSeriesTitle
                          ? t('media.episodeList.mergedFrom', { series: seriesLabel(ep.originSeriesTitle) })
                          : t('media.episodeList.mergedFromOther')}
                        {ep.originEpisodeNo != null
                          ? t('media.episodeList.originEpisode', { ep: ep.originEpisodeNo })
                          : ''}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </aside>
  )
}
