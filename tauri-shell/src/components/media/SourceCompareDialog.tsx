import { X } from 'lucide-react'
import { Button } from '../ui/button'
import { formatBytes } from '../../lib/utils'
import { t } from '../../i18n'
import { watermarkVerdictLabelKey } from '../../api/media'

/**
 * 入库冲突对比选择（2026-11-06 新需求）。
 *
 * ## 触发时机
 * 在剧集详情里把一条「未归属视频」挂到**已经有主版本视频**的分集上时，两条内容争同一槽位
 * （同一集只能有一个主版本）。此时不直接挂，而是先把「当前主源」与「候选源」按用户点名的
 * 可文字对照维度并排摆出来：
 *   - 是否带水印（hasWatermark）
 *   - 视频大小（size）
 *   - 码流（bitrate kbps，由 size/duration 派生）
 *   - 清晰度（短边分辨率，如 1080p）
 * 让用户据此挑「哪个更优」作为主源。
 *
 * ## 不新造端点
 * 对比数据全部来自既有的 `MediaEpisode`（主源质量：`width/height/size/bitrateKbps/hasWatermark`）
 * 与候选 `MediaItem`（同字段）；本组件只做并排渲染与动作分发，动作复用
 * `attachEpisodeSource` + `switchEpisodeSource`（后者把候选从备源提升为主源）。
 */
export interface CompareRow {
  title: string
  width?: number | null
  height?: number | null
  size?: number | null
  duration?: number | null
  bitrateKbps?: number | null
  hasWatermark?: boolean | null
  /** BUG-1085：人工水印判定（0 未标 / 1 原厂优质 / 2 第三方脏）。 */
  watermarkVerdict?: number | null
  contentHash?: string | null
}

function shortEdgeLabel(row: CompareRow): string {
  const { width, height } = row
  if (width && height && width > 0 && height > 0) {
    const edge = Math.min(width, height)
    return `${width}×${height}（${edge}p）`
  }
  if (height && height > 0) return `${height}p`
  return t('media.compare.unknownRes')
}

function bitrateLabel(row: CompareRow): string {
  const bps = row.bitrateKbps
  if (bps && bps > 0) return bps >= 1000 ? `${(bps / 1000).toFixed(2)} Mbps` : `${bps} kbps`
  if (row.size && row.duration && row.duration > 0) {
    const k = Math.round((row.size * 8) / row.duration / 1000)
    if (k > 0) return k >= 1000 ? `${(k / 1000).toFixed(2)} Mbps` : `${k} kbps`
  }
  return t('media.compare.unknownBitrate')
}

function watermarkLabel(row: CompareRow): string {
  if (row.hasWatermark === true) return t('media.compare.watermarkYes')
  if (row.hasWatermark === false) return t('media.compare.watermarkNo')
  return t('media.compare.watermarkUnknown')
}

function verdictLabel(row: CompareRow): string {
  return t(watermarkVerdictLabelKey(row.watermarkVerdict))
}

function hashLabel(row: CompareRow): string {
  const h = row.contentHash
  if (h && h.length > 0) return `${h.slice(0, 8)}…`
  return t('media.compare.unknownHash')
}

function Row({ label, main, candidate }: { label: string; main: string; candidate: string }) {
  return (
    <div className="grid grid-cols-2 gap-2 border-t border-border-subtle/50 px-3 py-1.5 text-[11px]">
      <span className="text-muted">{label}</span>
      <span className="flex justify-between gap-2">
        <span className="text-fg-mid">{main}</span>
        <span className="text-fg-strong">{candidate}</span>
      </span>
    </div>
  )
}

export function SourceCompareDialog(props: {
  /** 当前主源（分集既有主版本） */
  main: CompareRow
  /** 候选源（待挂入的未归属视频） */
  candidate: CompareRow
  /** 用候选替换当前主源（挂为备源后切换为主） */
  onUseCandidateAsMain: () => void
  /** 两者都保留，候选仅作为备源挂上 */
  onKeepBoth: () => void
  /** 取消本次挂载 */
  onCancel: () => void
}) {
  const { main, candidate, onUseCandidateAsMain, onKeepBoth, onCancel } = props
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-6"
      data-testid="source-compare-dialog"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-lg border border-border-subtle bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border-subtle/60 px-4 py-3">
          <h4 className="text-[13px] font-semibold text-fg-strong">{t('media.compare.title')}</h4>
          <button
            type="button"
            onClick={onCancel}
            className="rounded p-1 text-muted hover:bg-surface-2"
            aria-label={t('media.cancel')}
          >
            <X size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* 列头：当前主源 | 候选源 */}
          <div className="grid grid-cols-2 gap-2 bg-surface-2/50 px-3 py-2 text-[11px] font-medium">
            <span className="text-muted">
              {t('media.compare.colMain')}
              <span className="ml-1 block truncate text-[10px] text-fg-mid">{main.title}</span>
            </span>
            <span className="text-fg-strong">
              {t('media.compare.colCandidate')}
              <span className="ml-1 block truncate text-[10px] text-fg-mid">{candidate.title}</span>
            </span>
          </div>

          <Row label={t('media.compare.resolution')} main={shortEdgeLabel(main)} candidate={shortEdgeLabel(candidate)} />
          <Row label={t('media.compare.bitrate')} main={bitrateLabel(main)} candidate={bitrateLabel(candidate)} />
          <Row
            label={t('media.compare.size')}
            main={main.size ? formatBytes(main.size, 1) : t('media.compare.unknownSize')}
            candidate={candidate.size ? formatBytes(candidate.size, 1) : t('media.compare.unknownSize')}
          />
          <Row label={t('media.compare.watermark')} main={watermarkLabel(main)} candidate={watermarkLabel(candidate)} />
          <Row
            label={t('media.compare.watermarkVerdict')}
            main={verdictLabel(main)}
            candidate={verdictLabel(candidate)}
          />
          <Row label={t('media.compare.contentHash')} main={hashLabel(main)} candidate={hashLabel(candidate)} />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle/60 px-4 py-3">
          <span className="text-[10px] text-muted/80">{t('media.compare.hint')}</span>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onCancel}>
              {t('media.cancel')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={onKeepBoth}
              data-testid="source-compare-keep-both"
            >
              {t('media.compare.keepBoth')}
            </Button>
            <Button size="sm" className="h-8 px-3 text-xs" onClick={onUseCandidateAsMain} data-testid="source-compare-use-main">
              {t('media.compare.useAsMain')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
