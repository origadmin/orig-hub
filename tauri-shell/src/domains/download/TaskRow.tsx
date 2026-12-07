import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, FileWarning } from 'lucide-react'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Progress, taskProgressTone } from '../../components/ui/progress'
import { RowCheckbox } from '../../components/ui/selection-bar'
import { SLOT_UNKNOWN, ValueSlot } from '../../components/ui/value-slot'
import { copyToClipboard } from '../../lib/env'

/**
 * 下载列表的**唯一行骨架**（BUG-570）。
 *
 * 「全部下载」是一张列表，里面的行有两个来源（引擎下载 / TG 入库），但**来源不同
 * 不等于形态可以不同**：
 * - 之前 `DownloadItem` 与 `IngestGroupRow` 各写一遍相同的卡片结构（容器 / 头部 /
 *   复选框 / 标题+徽标 / 次级来源行 / 进度条 / 元信息行 / 明细 Sheet），两边各自演化
 *   ⇒ 同一张列表两种观感，且没有任何机制阻止继续漂移
 *   （历史实证 BUG-556：按钮一颗带图标、一颗纯文字）。
 * - 现在的约定：**骨架只有这一份**，两个来源退化为「数据适配器」，把自己算好的
 *   值（名称、状态、进度、读数、可行动词、明细 Sheet）喂进来。
 *   差异只允许出现在**数据**里，不允许出现在**渲染**里。
 *
 * 因此本文件是列表行的形态真源：要改行的样式，改这里，两来源一起变。
 */

export type TaskRowBadgeVariant =
  | 'success'
  | 'warning'
  | 'danger'
  | 'default'
  | 'secondary'

export interface TaskRowAction {
  key: string
  label: string
  title?: string
  testId?: string
  onClick: () => void
}

export interface TaskRowProps {
  /** 行容器 testid（来源自报：`download-item` / `ingest-group-row`） */
  testId: string
  status: string
  selected: boolean
  /** 来源自报的附加 data 属性（如入库行的 `data-key` / `data-runs`） */
  attrs?: Record<string, string | number>
  selectTestId: string
  selectAria: string
  selectTitle: string
  /** 已完成的行：复选框走「已下载」态 */
  downloaded?: boolean
  onToggleSelect?: () => void
  /** 整行点击 = 打开明细**（两来源同交互：入口是行本身，不是按钮） */
  onOpenDetail: () => void
  detailTitle: string
  name: string
  nameTitle?: string
  nameTestId?: string
  badge: { text: string; variant: TaskRowBadgeVariant }
  /** 名称行尾部的附加徽标（优先 / 轮次…）—— 数据差异只能从这里进 */
  badgesExtra?: ReactNode
  /** 次级来源行（右侧信息：URL / 来源消息 + 外链） */
  source: ReactNode
  sourceTestId?: string
  progress: number
  active: boolean
  /**
   * 右侧速度读数 —— **固定值槽**（BUG-922，用户 2026-11-11 强制标准）。
   * 槽位恒在，给不出读数就传 `—` 或原因文案，绝不再整段隐藏。
   * 见 `docs/standards/value-slot-standard.md`。
   */
  speedText: string
  /** 速度槽的静态标题（i18n；与值恒成对出现）。 */
  speedLabel: string
  speedTestId: string
  /** 元信息行读数集合（位置、字号全仓统一；内容由来源自己定） */
  meta: ReactNode
  /**
   * 动作按钮。**常驻可见**（不藏 hover）——在途行的「取消」恰恰是用户最需要时
   * 才找的入口（2026-10-15 TG 侧同型诉求；BUG-320：入口存在但看不见 = 等于没有）。
   */
  actions: TaskRowAction[]
  actionsTestId?: string
  /**
   * 失败行的**唯一报告出口**（BUG-975）。
   *
   * 行是常驻视图，**不陈述错误内容** —— 原文不行，换成中文摘要也不行：
   * 那仍然是把系统内部失败原因推给用户，还会把单行任务行撑成两行（用户
   * 2026-11-13「5 行变成了常规，把部分问题改成全部出问题」）。
   *
   * 这里只渲染一枚图标按钮（零文字）：点一下把完整报告写进剪贴板，
   * 要**读**原因就打开明细（`onOpenDetail`，用户主动索取）。
   */
  errorReport?: { raw: string; title: string; testId?: string }
  /** 明细 Sheet（来源各自的明细；关闭由调用方控制） */
  sheet?: ReactNode
}

export function TaskRow({
  testId,
  status,
  selected,
  attrs,
  selectTestId,
  selectAria,
  selectTitle,
  downloaded = false,
  onToggleSelect,
  onOpenDetail,
  detailTitle,
  name,
  nameTitle,
  nameTestId,
  badge,
  badgesExtra,
  source,
  sourceTestId,
  progress,
  active,
  speedText,
  speedLabel,
  speedTestId,
  meta,
  actions,
  actionsTestId,
  errorReport,
  sheet,
}: TaskRowProps) {
  /**
   * BUG-1213：进度条颜色跟随**结果状态**（失败红 / 中断取消琥珀 / 在途绿）。
   * 两来源状态词表在此一处收敛：引擎行用 `error|cancelled|interrupted`，
   * TG 入库行用 `failed|interrupted|cancelled`。数值仍只表达传输量，
   * 不把失败原因混进条内文案（错误内容只在主动索取的容器里）。
   */
  const progressTone = taskProgressTone(status)
  return (
    <div
      data-testid={testId}
      data-status={status}
      data-progress-tone={progressTone}
      data-selected={selected ? '1' : '0'}
      {...(attrs ?? {})}
      className={
        'cursor-pointer rounded-lg border bg-surface p-4 transition-all duration-200 hover:border-accent/40 hover:bg-surface/80 ' +
        /* BUG-919 / value-slot-standard §5：选中态用中性描边，不用 accent 绿框。 */
        (selected ? 'border-border-subtle bg-surface-2' : 'border-border-subtle')
      }
      onClick={onOpenDetail}
      title={detailTitle}
    >
      <div className="flex items-start justify-between gap-3">
        {/* 行级选中（BUG-353）：点击只切换选中态、不打开明细 Sheet。 */}
        <div
          className="mt-0.5 flex shrink-0 cursor-pointer items-center pl-2 pr-3"
          onClick={(e) => e.stopPropagation()}
          title={selectTitle}
        >
          {/* BUG-393：行选择框走全仓标准组件（4 态：选中 / 未选 / 已下载 / 已下载+选中）。 */}
          <RowCheckbox
            checked={!!selected}
            downloaded={downloaded}
            onChange={() => onToggleSelect?.()}
            testId={selectTestId}
            ariaLabel={selectAria}
          />
        </div>

        {/* 名称 + 状态徽标 + 附加徽标 / 次级来源行 */}
        <div className="min-w-0 flex-1">
          <div className="flex h-8 min-w-0 items-center gap-2">
            {/* M15：`min-w-0` 是这里的关键。flex item 默认 `min-width:auto`，
                长标题不会收缩到内容以下 ⇒ `truncate` 形同虚设，被挤掉的是右边的
                状态徽章（用户实测「完成」被压成竖排）。`flex-1` 让标题吃掉
                剩余宽度并真正截断，徽章由自身的 `shrink-0` 兜底。 */}
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-fg-strong" title={nameTitle ?? name} data-testid={nameTestId}>
              {name}
            </p>
            {/*
             * BUG-1297 NG 回滚（2026-12-07 用户：「完成外框样式变圆了，破坏样式」）：
             * 上一版用 `className="h-8"` 从外部把 Badge 拉到 32px —— Badge 是
             * `rounded-full` 定尺寸原子（badge.tsx M15 注释明写「任何父容器都不许
             * 把它压窄/变形」），外部强加 h-8 会把 22px 胶囊撑成大圆角外框，破坏
             * 既有视觉。这是典型的「对齐问题用拉伸元素解决」反模式。
             *
             * 正解：徽标保持自身契约（22px 紧凑胶囊），由**容器**承担对齐 ——
             * 标题行 `h-8 items-center` 与右侧 Button(size="sm"=h-8) 等高，
             * 徽标在行内垂直居中，两者中线自然重合。改容器不改原子。
             */}
            <Badge variant={badge.variant}>{badge.text}</Badge>
            {badgesExtra}
          </div>
          <div
            className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted"
            data-testid={sourceTestId}
          >
            {source}
          </div>
        </div>

        {/* 动作按钮（纯文字；stopPropagation 避免触发明细 Sheet） */}
        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
          data-testid={actionsTestId}
        >
          {/* BUG-975：失败行只此一枚图标（零文字）；错误内容不进布局流。 */}
          {errorReport ? <ErrorReportButton {...errorReport} /> : null}
          {actions.map((a) => (
            <Button key={a.key} size="sm" variant="ghost" onClick={a.onClick} title={a.title} data-testid={a.testId}>
              {a.label}
            </Button>
          ))}
        </div>
      </div>

      {/* 进度条 + 速度槽（同一行：条占满，速度独立一列）。
          BUG-922：槽位**恒在**——非活跃时显示「速度 —」，不再整段隐藏。
          旧条款「非活跃时整段隐藏」已由 docs/standards/value-slot-standard.md 覆盖。 */}
      <div className="mt-3 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <Progress value={progress} animated={active} tone={progressTone} />
        </div>
        <ValueSlot
          label={speedLabel}
          value={speedText || SLOT_UNKNOWN}
          tone={active && speedText && speedText !== SLOT_UNKNOWN ? 'accent' : 'muted'}
          testId={speedTestId}
        />
      </div>

      {/* 元信息读数（全仓同一位置、同一字号） */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {meta}
      </div>

      {sheet}
    </div>
  )
}

/**
 * 错误报告的**唯一**行内入口（BUG-975）。
 *
 * 刻意只做「复制」不做「显示」：错误内容属系统内部信息，界面不陈述。
 * 复制成功用图标切换（`FileWarning` → `Check`）反馈，不新增任何文字节点 ——
 * 一旦这里出现文案，列表行就又变回「每行一段错误说明」。
 */
function ErrorReportButton({ raw, title, testId }: { raw: string; title: string; testId?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current)
    },
    [],
  )
  return (
    <Button
      size="xs"
      variant="ghost"
      className="h-7 w-7 p-0 text-muted hover:text-fg-mid"
      title={title}
      aria-label={title}
      data-testid={testId}
      onClick={async () => {
        if (!(await copyToClipboard(raw))) return
        setCopied(true)
        if (timer.current) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1600)
      }}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <FileWarning className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </Button>
  )
}
