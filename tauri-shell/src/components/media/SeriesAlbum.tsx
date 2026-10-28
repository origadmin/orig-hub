import type { AlbumGroupView, MediaEpisode } from '../../api/media'
import { mediaItemUrl } from '../../api/media'
import { coverFit } from '../../lib/tgmedia'
import { episodeSlotLabel } from '../../lib/episodePresentation'
import { useTranslation } from '../../i18n'

/**
 * 剧集图册 = **按归属分组**的浏览面（BUG-060 ③）。
 *
 * 为什么不是一条平铺行：合并两个「1 视频 + N 图」的剧集之后，平铺行把两组图混在
 * 一起，用户无法分辨哪几张属于哪个视频（BUG-060 现象）。分组头是归属的唯一可读
 * 出口 —— 没有它，图片只是一堆缩略图。
 *
 * 分组**由引擎派生**（`series.album`，设计 §4 ②），本组件只负责画：前端再算一遍
 * 归属就会在「纯图批次 / 同批跨集 / 无批次」这些边界上与引擎分叉，而且分叉了
 * 界面上看不出来谁对。这里唯一的本地计算是把 `ownerEpisodeId` 映射成槽位标签。
 *
 * 为什么不复用 `series-gallery` 这个 testid：那个节点在 PRD R6（2026-09-28 重排）里
 * 被**刻意删除**，`verify_series_detail_layout.cjs` / `verify_series_detail_rows.cjs`
 * 都断言它「节点数 == 0」。复用同名 testid 会把那条判据做成假绿。
 */
export function SeriesAlbum(props: {
  groups: AlbumGroupView[]
  episodes: MediaEpisode[]
  /** 点组内第 index 张（index 是**本组内**序号）开灯箱 —— 范围收敛到该组 */
  onOpen: (group: AlbumGroupView, index: number) => void
}) {
  const { t } = useTranslation()
  const { groups, episodes } = props
  const total = groups.reduce((n, g) => n + g.images.length, 0)

  if (total === 0) return null

  const epById = new Map(episodes.map((e) => [e.id, e]))

  return (
    <div
      className="flex flex-col gap-2 border-t border-border-subtle/60 pt-2.5"
      data-testid="series-album"
      data-groups={groups.length}
      data-images={total}
    >
      <span className="text-[11px] font-medium text-fg-strong">{t('media.gallery.section', { n: total })}</span>
      {groups.map((g) => (
        <div
          key={g.key}
          className="flex flex-col gap-1"
          data-testid="series-album-group"
          data-kind={g.kind}
          data-album-group={g.albumGroup ?? ''}
          data-count={g.images.length}
          data-owner-episode={g.ownerEpisodeId ?? ''}
          data-holder-episode={g.holderEpisodeId ?? ''}
        >
          <div className="flex items-center gap-1.5 text-[10.5px] leading-none">
            <span className="min-w-0 truncate font-medium text-fg-mid" data-testid="series-album-group-head">
              {groupLabel(g, epById, t)}
            </span>
            <span className="shrink-0 font-mono text-muted" data-testid="series-album-group-count">
              · {g.images.length}
            </span>
          </div>
          <div className="flex gap-1 overflow-x-auto pb-1" data-testid="series-album-group-row">
            {g.images.map((img, i) => (
              <button
                key={img.itemId}
                type="button"
                onClick={() => props.onOpen(g, i)}
                title={t('media.episode.viewImage')}
                data-testid="series-album-item"
                data-item-id={img.itemId}
                className="relative h-14 w-14 shrink-0 overflow-hidden rounded border border-border-subtle bg-surface-2"
              >
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] text-muted" aria-hidden>
                  {t('media.gallery.noPreview')}
                </span>
                <img
                  src={img.poster ?? mediaItemUrl(img.itemId)}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none'
                  }}
                  className={`relative h-full w-full ${coverFit('photo')}`}
                />
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * 分组头文案（每条都必须能**唯一**指认一组）：
 * - `episode` ⇒ 「S1E2 标题」（归属视频；标题缺失只给槽位）
 * - `batch`   ⇒ 「同批图片 · S1E1」（有批次、无同批视频 ⇒ 用**挂载集**做定位符；
 *   只写「同批图片」的话，一部剧里两批都无同批视频时会出现两个一模一样的组头，
 *   用户分不清哪批是哪批 —— 这正是 BUG-060 要消灭的那类「看不出归属」）
 * - `ungrouped` ⇒ 「未分组」（无批次信息 ⇒ 不编造归属）
 */
function groupLabel(
  g: AlbumGroupView,
  epById: Map<number, MediaEpisode>,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (g.kind === 'ungrouped') return t('media.gallery.groupUngrouped')
  const owner = g.ownerEpisodeId != null ? epById.get(g.ownerEpisodeId) : undefined
  if (g.kind === 'episode' && owner) {
    const slot = episodeSlotLabel(owner)
    const title = (g.ownerTitle ?? owner.title ?? '').trim()
    return title && title !== slot ? `${slot} ${title}` : slot
  }
  const base = t('media.gallery.groupBatch')
  const holder = g.holderEpisodeId != null ? epById.get(g.holderEpisodeId) : undefined
  // 定位符用槽位标签（`S1E1`），不用条目 id：id 对用户没有意义，槽位他能对上选集器。
  return holder ? `${base} · ${episodeSlotLabel(holder)}` : base
}
