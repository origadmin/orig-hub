import { memo } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { MediaItem } from '../../api/media'
import type { FileFact } from '../../api/files'
import { kindLabelKey } from '../../api/media'
import { useTranslation } from '../../i18n'
import { resolveDisplayName } from '../../lib/displayName'
import { cn } from '../../lib/utils'
import { Button, TONE_VARIANT } from '../ui/button'
import { RowCheckbox } from '../ui/selection-bar'
import { VirtualList } from '../ui/virtual-list'
// 媒体库组件的格式化/来源工具一律从 mediaSources 取（该文件是唯一 import
// `lib/tgmedia` 的地方，通用工具已在其中 re-export）——与本目录其他组件同一纪律。
import {
  STATUS_BADGE_BASE,
  fileKindIcon,
  fmtDate,
  fmtSize,
  hasMediaBytes,
  sourceLabelKey,
} from '../../lib/mediaSources'

/**
 * **文件列表（Explorer 显示）** —— 文件域父行（全部文件）的唯一呈现形态。
 *
 * 2026-10-15 用户裁定（BUG-299）：「文件管理是列表，是 Explorer 显示，但绝对
 * 不可能是视频」。2026-12-21 二次 NG（BUG-1389）后按 `page-structure-standard.md`
 * P6/P8/P10 重写：
 *
 * - **行内零常驻动作按钮**：动作（打开 / 打开目录 / 删除）全部归详情弹窗承载
 *   （P8：受体是字节的动作不能挂在清单行上；P6：常驻行内动作 ≤1）；
 * - 单击行 = 打开「内容详情」；选中只走复选框（BUG-403 裁定保留）；
 * - 列 = 复选框 + 类型图标（lucide）+ 名称（缺字节用 §1 状态徽标基类）+ 类型 +
 *   大小 + 日期 + 来源；行高 36px（`h-9`），字号 12px，列宽预算
 *   `20+24+minmax(0,1fr)+64+88+104+72` + gap 8（1200×780 基准视口）；
 * - 列头与行共用同一列模板（BUG-399 对齐修复），末列不再是动作列，而是来源列。
 */

/**
 * 排序值（与 `MediaListQuery.sort` 同一枚举；面板持有 state，本组件经列头驱动）。
 */
export type FilesSort = 'recent' | 'oldest' | 'title' | 'duration' | 'size'

/**
 * 列模板唯一常量（BUG-399）：列头与每一行共用，保证 7 列逐像素共线。
 * 宽度预算（1200×780 内容区）：20 + 24 + 1fr + 64 + 88 + 104 + 72，gap 8。
 */
const FILE_ROW_GRID =
  'grid grid-cols-[20px_24px_minmax(0,1fr)_64px_88px_104px_72px] items-center gap-2'

/**
 * 文件域行 = 媒体条目 + 成品事实；`kindLabel` 由 `MediaLibraryPanel.catAllRows`
 * 以 `category.<分类>` 给出（六类：视频/音乐/图片/文档/压缩包/其他）。
 */
export type FileListRow = MediaItem & { kindLabel?: string; fileFact?: FileFact }

export interface FileListViewProps {
  items: FileListRow[]
  /** 选中集（item id）—— 与父面板批量工具栏同一个源。 */
  selected: Set<number>
  onSelectToggle: (id: number, shiftKey: boolean) => void
  /** **单击行**（BUG-403）：打开内容详情。选中只走复选框。 */
  onOpenDetail: (item: MediaItem) => void
  /**
   * BUG-400：排序状态由父面板持有，本组件经**列头点击**驱动（Explorer 语义）。
   */
  sort: FilesSort
  onSortChange: (s: FilesSort) => void
}

/**
 * 单行。`memo` 化（BUG-026 流畅优先）：窗口化后每刻只渲染视口 ± overscan 行。
 */
const FileRow = memo(function FileRow(props: {
  item: FileListRow
  selected: boolean
  onSelectToggle: (id: number, shiftKey: boolean) => void
  onOpenDetail: (item: MediaItem) => void
}) {
  const { t } = useTranslation()
  const { item, selected, onSelectToggle, onOpenDetail } = props
  // BUG-240：空标题兜底，与卡片同源。
  const resolved = resolveDisplayName({ item })
  const name = resolved.trim() || `${t('player.untitled')} · #${item.id}`
  const fullPath = item.absolutePath ?? item.filePath ?? ''
  const hasBytes = hasMediaBytes(item)
  // BUG-1389：图标/类型/来源都以成品事实（fileFact）为准；非成品行退回媒体口径。
  const Icon = fileKindIcon(item.fileFact?.kind ?? item.kind)
  const typeText = item.kindLabel
    ? t(item.kindLabel)
    : t(kindLabelKey(item.kind) ?? 'media.kindFile')
  const originKey =
    item.fileFact?.origin === 'legacy'
      ? 'media.fileList.originLegacy'
      : item.fileFact?.origin === 'managed'
        ? 'media.fileList.originManaged'
        : null

  return (
    <div
      role="row"
      data-testid="file-list-row"
      data-item-id={item.id}
      // 可证伪锚点：来源真实语义落在 DOM 上（受管目录 / 旧版下载）。
      data-origin={item.fileFact?.origin || undefined}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        FILE_ROW_GRID,
        'h-9 cursor-pointer select-none border-b border-border-subtle/40 px-2 text-[12px]',
        selected ? 'bg-accent/10' : 'hover:bg-surface-2/60',
      )}
      // BUG-403：单击 = 看详情（不是选中）。选中只由复选框改；「双击打开」已撤销。
      onClick={() => onOpenDetail(item)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onOpenDetail(item)
        }
      }}
      tabIndex={0}
      title={fullPath || undefined}
    >
      {/* 复选框常驻可见（BUG-040：禁纯 hover 显形）；共享 RowCheckbox 唯一实现。 */}
      <span className="flex items-center justify-center">
        <RowCheckbox
          checked={selected}
          onChange={() => onSelectToggle(item.id, false)}
          testId={`file-list-check-${item.id}`}
          ariaLabel={t('media.fileList.select', { name })}
        />
      </span>
      <Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden />
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate text-fg-strong" title={name}>
          {name}
        </span>
        {!hasBytes ? (
          <span className={cn(STATUS_BADGE_BASE, 'border-border-subtle bg-surface-2 text-muted')}>
            {t('media.fileList.missing')}
          </span>
        ) : null}
      </span>
      <span className="truncate text-muted">{typeText}</span>
      <span className="text-right tabular-nums text-muted">{fmtSize(item.size)}</span>
      <span className="tabular-nums text-muted">{fmtDate(item.addedAt)}</span>
      <span className="truncate text-muted">
        {originKey ? t(originKey) : t(sourceLabelKey(item.source))}
      </span>
    </div>
  )
})

/**
 * 列头排序按钮（BUG-400：Explorer 语义 —— 排序即列头交互）。
 * 走共享 `Button`（`toolbar` 语义 + `xs` 尺寸），箭头用 lucide 图标，
 * 不用 Unicode 字形（`page-structure-standard.md` §4）。
 */
const SortHeader = memo(function SortHeader(props: {
  label: string
  active: boolean
  /** 仅日期列给方向箭头（recent=↓ 最新在前 / oldest=↑ 最旧在前） */
  arrow?: 'asc' | 'desc'
  onClick: () => void
  testId: string
  className?: string
}) {
  const { label, active, arrow, onClick, testId, className } = props
  return (
    <Button
      variant={TONE_VARIANT.toolbar}
      size="xs"
      onClick={onClick}
      data-testid={testId}
      aria-pressed={active}
      className={cn('w-full px-1 font-medium', className)}
      title={label}
    >
      <span className="truncate">{label}</span>
      {arrow === 'desc' ? (
        <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : arrow === 'asc' ? (
        <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : null}
    </Button>
  )
})

export function FileListView(props: FileListViewProps) {
  const { t } = useTranslation()
  const { items, selected, onSelectToggle, onOpenDetail, sort, onSortChange } = props

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="file-list">
      {/*
        列头（Explorer 明细视图的列名行）。BUG-399 两处对齐修复保留：
        1. 列模板与行**同一常量**（FILE_ROW_GRID）；
        2. `overflow-y-scroll [scrollbar-gutter:stable]` 让列头与行滚动容器同宽轨道。
      */}
      <div
        role="row"
        data-testid="file-list-header"
        className={cn(
          FILE_ROW_GRID,
          'h-8 overflow-y-scroll [scrollbar-gutter:stable] border-b border-border-subtle px-2 text-[12px] font-medium text-muted',
        )}
      >
        <span />
        <span />
        <SortHeader
          label={t('media.fileList.name')}
          active={sort === 'title'}
          onClick={() => onSortChange('title')}
          testId="file-sort-title"
          className="justify-start"
        />
        <span>{t('media.fileList.kind')}</span>
        <SortHeader
          label={t('media.fileList.size')}
          active={sort === 'size'}
          onClick={() => onSortChange('size')}
          testId="file-sort-size"
          className="justify-end"
        />
        <SortHeader
          label={t('media.fileList.date')}
          active={sort === 'recent' || sort === 'oldest'}
          arrow={sort === 'oldest' ? 'asc' : sort === 'recent' ? 'desc' : undefined}
          onClick={() => onSortChange(sort === 'recent' ? 'oldest' : 'recent')}
          testId="file-sort-date"
          className="justify-start"
        />
        <span className="truncate">{t('media.fileList.source')}</span>
      </div>
      {/*
        窗口化（BUG-316 段②）：行高实测 36px（`h-9`），estimate 取实测值；
        overscan 10 行 ≈ 360px 快滚缓冲。契约：容器 data-total = items.length。
      */}
      <VirtualList
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        testId="file-list-scroll"
        items={items}
        estimate={36}
        overscan={10}
        keyOf={(item) => item.id}
        renderItem={(item) => (
          <FileRow
            item={item}
            selected={selected.has(item.id)}
            onSelectToggle={onSelectToggle}
            onOpenDetail={onOpenDetail}
          />
        )}
      />
    </div>
  )
}
