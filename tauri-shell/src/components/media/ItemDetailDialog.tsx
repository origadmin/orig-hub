import { DialogShell } from '../ui/dialog'
import { Button, TONE_VARIANT } from '../ui/button'
import { useTranslation } from '../../i18n'
import type { MediaItem } from '../../api/media'
import { kindLabelKey, mediaItemUrl } from '../../api/media'
import type { FileFact } from '../../api/files'
import {
  coverFit,
  fileKindIcon,
  fmtDate,
  fmtSize,
  hasMediaBytes,
  sourceLabelKey,
} from '../../lib/mediaSources'
import { resolveDisplayName } from '../../lib/displayName'
import { CoverImage } from './CoverImage'

/**
 * **内容详情**（BUG-403；2026-12-21 二次 NG 后按规则重写）—— 文件管理里单击一行的落地动作。
 *
 * 2026-10-23 用户裁定：「文件管理点击内容应显示详情与可操作功能，而非选中」。
 * 2026-12-21 二次 NG 重写要点（`buttons.md` / `dialog.md` / `page-structure-standard.md`）：
 *
 * - **单条动作唯一承载者**（P8/A1）：打开 / 打开目录 / 删除 只在这里出现，列表行不再挂按钮；
 * - **单一关闭控件**（D3）：只用 `DialogShell` 内置头部 ✕，不再另画「关闭」文字按钮；
 * - **D7 三段式**：header `shrink-0` / body 唯一滚动 / footer `shrink-0`，主按钮恒在视口内；
 * - **共享 `Button` + tone token**：主=primary(default)、次=secondary(outline)、删=danger(destructive)；
 * - **0 字节禁开**：`canOpen=false` 时禁用打开并在 footer 直出原因（不静默）；
 * - **删除死入口**（P10）：不渲染「在 TG 中查看」/「编辑」——文件域受体的动作只有字节本体。
 */
/**
 * 详情里的一行「标签：值」。值缺失时整行不画 —— 空行只会让用户以为字段丢了。
 */
function DetailRow({ label, value, title }: { label: string; value: string; title?: string }) {
  if (!value) return null
  return (
    <div className="flex gap-2 text-[12px]">
      <span className="w-14 shrink-0 text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-all text-fg-strong" title={title ?? value}>
        {value}
      </span>
    </div>
  )
}

export function ItemDetailDialog(props: {
  item: MediaItem & { fileFact?: FileFact }
  onClose: () => void
  /** 播放（媒体）/ 交给系统默认程序打开（受管成品）。 */
  onOpen: (item: MediaItem) => void
  /** 打开所在目录并选中文件。 */
  onReveal: (item: MediaItem) => void
  onDelete: (item: MediaItem) => void
}) {
  const { item, onClose, onOpen, onReveal, onDelete } = props
  const { t } = useTranslation()
  const fact = item.fileFact
  const name = fact?.name ?? resolveDisplayName({ item })
  const fullPath = fact?.path ?? item.absolutePath ?? item.filePath ?? ''
  const hasBytes = hasMediaBytes(item)
  // 0 字节成品 / 无字节媒体条目：打开按钮禁用并在 footer 直出原因（style.md §4.2）。
  const canOpen = hasBytes
  const Icon = fileKindIcon(fact?.kind ?? item.kind)
  // BUG-1389：成品行按分类六类展示类型（与列表一致），来源按 origin 展示。
  const factCatKey = fact ? `category.${fact.category}` : ''
  const factCatLabel = factCatKey ? t(factCatKey) : ''
  const kindText = fact
    ? factCatLabel && factCatLabel !== factCatKey
      ? factCatLabel
      : fact.ext
        ? fact.ext.toUpperCase()
        : fact.category
    : t(kindLabelKey(item.kind) ?? 'media.kindFile')
  const factOriginKey =
    fact?.origin === 'legacy'
      ? 'media.fileList.originLegacy'
      : fact?.origin === 'managed'
        ? 'media.fileList.originManaged'
        : null
  const seriesText = item.seriesTitle
    ? `${item.seriesTitle}${
        item.seriesEpisodeNo
          ? ` S${item.seriesSeason ?? 1}E${item.seriesEpisodeNo}${
              item.seriesEpisodeNoEnd && item.seriesEpisodeNoEnd !== item.seriesEpisodeNo
                ? `-${item.seriesEpisodeNoEnd}`
                : ''
            }`
          : ''
      }`
    : ''

  return (
    <DialogShell
      title={name}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-lg"
      testId="item-detail-overlay"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg"
        data-testid="item-detail-dialog"
        role="dialog"
        aria-modal="true"
      >
        {/* D7 header：shrink-0，不含可变高度列表；右侧留出 DialogShell ✕ 的位置。 */}
        <div className="shrink-0 border-b border-border-subtle px-4 py-3 pr-12">
          <h2 className="min-w-0 truncate text-base font-semibold text-fg-strong" data-testid="item-detail-name">
            {name}
          </h2>
        </div>

        {/* D7 body：唯一滚动体。 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex gap-3">
            <div className="h-24 w-40 shrink-0 overflow-hidden rounded-md bg-surface-2">
              {fact ? (
                <span
                  className="flex h-full w-full items-center justify-center text-muted"
                  data-testid="item-detail-fact-icon"
                  data-kind={fact.kind}
                >
                  <Icon className="h-10 w-10" aria-hidden />
                </span>
              ) : item.kind === 'photo' ? (
                <CoverImage
                  src={mediaItemUrl(item.id)}
                  kind="photo"
                  fit="object-contain"
                  className="h-full w-full"
                />
              ) : item.poster ? (
                <CoverImage
                  src={item.poster}
                  kind={item.kind}
                  fit={coverFit(item.kind)}
                  className="h-full w-full"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-muted">
                  <Icon className="h-10 w-10" aria-hidden />
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <DetailRow label={t('media.item.kind')} value={kindText} />
              <DetailRow label={t('media.itemDetail.size')} value={fmtSize(fact ? fact.size : item.size)} />
              <DetailRow
                label={t('media.itemDetail.date')}
                value={fmtDate(fact ? fact.modified_at : item.addedAt)}
              />
              <DetailRow
                label={t('media.itemDetail.source')}
                value={
                  fact
                    ? factOriginKey
                      ? t(factOriginKey)
                      : t('media.itemDetail.fact')
                    : t(sourceLabelKey(item.source))
                }
              />
              <DetailRow
                label={t('media.itemDetail.bytes')}
                value={hasBytes ? t('media.itemDetail.bytesPresent') : t('media.itemDetail.bytesMissing')}
              />
              {seriesText ? <DetailRow label={t('media.itemDetail.series')} value={seriesText} /> : null}
              {!fact && item.tags.length > 0 ? (
                <DetailRow
                  label={t('media.itemDetail.tags')}
                  value={item.tags.map((tag) => `#${tag.name}`).join(' ')}
                />
              ) : null}
              <DetailRow
                label={t('media.itemDetail.path')}
                value={fullPath || t('media.itemDetail.noPath')}
                title={fullPath}
              />
            </div>
          </div>
        </div>

        {/* D7 footer：shrink-0，主按钮恒在视口内；动作走共享 Button + tone token。 */}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-4 py-3">
          {!canOpen ? (
            <span className="mr-auto text-[12px] text-muted" data-testid="item-detail-open-reason">
              {t('media.itemDetail.bytesMissing')}
            </span>
          ) : null}
          <Button
            variant={TONE_VARIANT.primary}
            size="sm"
            onClick={() => onOpen(item)}
            disabled={!canOpen}
            title={!canOpen ? t('media.itemDetail.bytesMissing') : undefined}
            data-testid="item-detail-open"
          >
            {fact ? t('media.fileList.open') : t('media.itemDetail.play')}
          </Button>
          <Button
            variant={TONE_VARIANT.secondary}
            size="sm"
            onClick={() => onReveal(item)}
            disabled={!fullPath}
            data-testid="item-detail-reveal"
          >
            {t('media.fileList.openDir')}
          </Button>
          <Button
            variant={TONE_VARIANT.danger}
            size="sm"
            onClick={() => onDelete(item)}
            data-testid="item-detail-delete"
          >
            {t('media.delete')}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}
