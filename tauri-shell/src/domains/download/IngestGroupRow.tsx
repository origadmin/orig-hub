/* BUG-691 重复 testid 裁定表（互斥分支，保留同名；机器核验见 scripts/verify_bug691_dup_testid.py）
 * - ingest-group-bytes: byteReading.total != null（已 / 共 读数）/ byteReading.total == null
 *   （总量未知，只报「已接收」）两分支互斥，同时只渲染一处。BUG-947 起读数走唯一真源
 *   `ingestByteReading`，不再在本行另算 `itemBytes` 口径。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {formatBytes, formatBytesPair, formatSpeed, formatStamp} from '../../lib/utils'
import { SLOT_UNKNOWN } from '../../components/ui/value-slot'
import { hasLibraryLocator, hasTgLocator } from '../../hooks/useGoLibrary'
import { sourceMessageUrl } from '../../lib/mediaSources'
import type { TgCacheTask } from '../../types'
import {
  ingestActionsFor,
  ingestByteReading,
  ingestDisplayName,
  ingestEntryCounts,
  ingestProgressPct,
  isCacheActive,
  hasPriorityPin,
  type IngestAction,
  type IngestGroup,
} from './ingestGroups'
import { IngestDetailSheet } from './IngestDetailSheet'
import { useTranslation } from '../../i18n'
import { TaskRow, type TaskRowAction, type TaskRowBadgeVariant } from './TaskRow'
import { orderActions } from './actionOrder'

/**
 * TG 入库对象行（BT 类比里的「种子」）。
 *
 * **折叠态**给整体状态：一批内容共 N 条、已入库 M 条；在传时叠加**条目内字节进度** ——
 * 一条 200MB 视频要传几分钟，只报条目数的话进度条全程冻结，观感就是「没有状态」
 * （BUG-181 的教训：长传窗口内必须有一个会动的读数）。
 *
 * **明细**走**底部弹出 Sheet**（DLU-T01，2026-10-16 用户裁定「随 mock 测试那条，
 * 改用底部弹出」）：条目清单 + 历史批次，形态与引擎下载行的 `DownloadDetailSheet`
 * 统一。行内展开区已废除 —— 行内展开会把窗口化列表（BUG-316 段②）的 estimate
 * 打穿（展开行 432px 与折叠行 108px 混排 ⇒ 滚动跳动），Sheet 是 fixed 层。
 *
 * **入口没有独立按钮**（2026-10-20 用户第三次明确「明细按钮删除」；此前两次
 * 2026-10-16「位置样式有问题」、2026-10-19「下载明细不要按钮，只要选择」都只被
 * 改了样式/删了旁边的条目级按钮，诉求本身没被满足）：入口即折叠头整块
 * （`ingest-group-header` 的 onClick + title）。不要再长出任何「明细」控件 ——
 * 按钮形态、装饰 `▸`/`▾`、文字链都不行。
 *
 * **渲染统一（BUG-570，2026-10-30 用户裁定）**：本组件与 `DownloadItem`
 * （普通下载行）**共用唯一的行骨架 `TaskRow`**，两侧都退化为「数据适配器」——
 * 各自把来源数据算成 view-model 后喂给 `TaskRow`，不再自写布局。
 * 差异只允许在**数据**里（计量单位、状态词、可行动词、读数），不允许在**渲染**里。
 *
 * 本文件顶部 2026-10-16 那条「与 DownloadItem **并列而非合并**」的结论（理由：
 * 两侧计量/状态词/动作不同），连同它在 `docs/design/download-unification-
 * assessment-2026-10-16.md` 里的论证，已被 2026-10-30 用户原话推翻：
 * 「列表渲染应该统一才对」。那份文档保留为历史决策记录，**不再约束渲染**。
 *
 * ## 2026-10-15 用户反馈后的补齐（BUG-300 复报）
 *
 * 入库流水线面板（`CacheManagerDialog`）有的能力，这里原先缺三样，现已补齐：
 * ① **跳转查看**（「去媒体库查看」）—— 走共享 hook `useGoLibrary`，与面板同一份实现；
 * ② **优先下载 / 取消优先**（BUG-277）—— 与后端 `cache::prioritizable` 同源判定；
 * ③ **已优先徽标** —— 排序状态必须看得见，否则点了除了顺序变化外无任何反馈。
 * 另：取消/中止不再让行消失 —— 记录留在「全部」档里、可数、可重试（BUG-314 已撤销
 * 曾误设的「已取消」独立树档；用户诉求是记录可见，不是新导航位）。
 *
 * ## 2026-10-15 用户复报（BUG-320 / BUG-315）
 *
 * ① **明细入口必须是个看得见的控件**：原先只是折叠头右上角一个 `▸`/`▾` 装饰字符
 * （`<span>` + 12px `text-muted`，与动作按钮同排），用户原话「展开/收缩根本看不到」。
 * 现为 `<button>` + Chevron 图标 + 「明细 N」文案 + `aria-expanded`，
 * 与 `CacheManagerDialog` 的清单入口同款。折叠头整块仍可点（旧交互不收回），
 * 但**入口自身独立可见、可聚焦** —— 不能让「能不能展开」只靠猜。
 *
 * ② **条目级「下载」是 BT 式选择**（BUG-315「无控制」；2026-10-19 用户裁定
 *    「不需要按钮，只需要选择，只有选中的才下载」）：Sheet 内勾选缺字节条目，
 *    底部一个批量动作 —— 逐条按钮已整体移除。后端幂等（BUG-308）：已入库拦下、
 *    活跃任务复用、缺字节复位重跑。
 *
 * ③ **条目级「停止」刻意不提供**：传输的最小单位是**任务**不是消息（TG 无真续传、
 * 队列不可抢占），条目级停止无法表达 —— 与其做「点了实际取消整批」的假按钮，
 * 不如直说「停止请用整行的取消」。这是「让错误状态不可表达」，不是功能缺失。
 */

/** 入库各状态词 → i18n key + 徽标色调（`status` 是 orig-tg **原生**词，不做跨侧归一化）。 */
const cacheStatusMeta: Record<string, { key: string; variant: TaskRowBadgeVariant }> = {
  queued: { key: 'download.ingest.status.queued', variant: 'secondary' },
  running: { key: 'download.ingest.status.running', variant: 'default' },
  done: { key: 'download.ingest.status.done', variant: 'success' },
  cancelled: { key: 'download.ingest.status.cancelled', variant: 'secondary' },
  failed: { key: 'download.ingest.status.failed', variant: 'danger' },
  interrupted: { key: 'download.ingest.status.interrupted', variant: 'warning' },
}

const actionMeta: Record<IngestAction, { key: string; hintKey: string }> = {
  cancel: { key: 'download.ingest.action.cancel', hintKey: 'download.ingest.action.cancelHint' },
  retry: { key: 'download.ingest.action.retry', hintKey: 'download.ingest.action.retryHint' },
  // 优先下载（BUG-277）：语义写在 hint 里 —— 不抢占，只决定「当前任务跑完后接哪一条」。
  prefer: { key: 'download.ingest.action.prefer', hintKey: 'download.ingest.action.preferHint' },
  unprefer: { key: 'download.ingest.action.unprefer', hintKey: 'download.ingest.action.unpreferHint' },
}

interface Props {
  group: IngestGroup
  onAction: (task: TgCacheTask, action: IngestAction) => void
  onRemove: (task: TgCacheTask) => void
  /** 「去媒体库查看」：就地起播成品并把焦点交给媒体库（共享 hook，见 `useGoLibrary`） */
  onGoLibrary: (task: TgCacheTask) => void
  /**
   * BUG-550：「来源消息」跳转（应用内切到 TG 插件并定位到该频道该消息）。
   *
   * 由 `DownloadPanel` 接线（`setPendingTgFocus` + MainLayout 的 `onOpenTg`），
   * 与媒体库的 `viewInTg`（BUG-305）同一套坐标与消费端 —— TgPanel 只认
   * `pendingTgFocus` 一个信号源。宿主没给时只显示来源文本、不渲染链接。
   */
  onViewInTg?: (coords: { chatId: number; messageId: number }) => void
  /**
   * 批量下载**勾选的**条目（BT 式选择，2026-10-19 用户裁定）。
   *
   * 只承载勾选项的 messageId 列表；逐条按钮已在 Sheet 内移除。后端幂等
   * （BUG-308）：已入库拦下、活跃任务复用、缺字节复位重跑 —— 不会重复下载字节。
   * **条目级「停止」没有对应回调**，因为传输的最小单位是任务不是消息（见文件头 BUG-320 ③）。
   */
  onDownloadSelected?: (chatId: number, messageIds: number[]) => void
  /**
   * BUG-353：**选中**是下载域的控制面（2026-10-19 裁定「只有选中的才下载」同一条
   * 原则的反向：选中的 = 被操作的）。此前在传/待处理行只有行内按钮、没有任何
   * 选中能力 ⇒ 既不能批量干预，也没有「这些是我正在关注的内容」的表达 ——
   * 用户原话「下载中内容，没有选中，无法过滤取消下载」。
   */
  selected?: boolean
  onToggleSelect?: (key: string) => void
}

export function IngestGroupRow({
  group,
  onAction,
  onRemove,
  onGoLibrary,
  onViewInTg,
  onDownloadSelected,
  selected = false,
  onToggleSelect,
}: Props) {
  const { t } = useTranslation()
  const { latest, runs } = group
  /** 明细 Sheet 开关（DLU-T01：底部弹出，替代原行内展开区）。 */
  const [sheetOpen, setSheetOpen] = useState(false)

  const meta = cacheStatusMeta[latest.status] ?? {
    key: latest.status,
    variant: 'secondary' as const,
  }
  const isActive = isCacheActive(latest.status)
  /** BUG-793：条数与明细 Sheet 走同一个 `ingestEntryCounts`；折叠行没有逐条清单，
      只报总数，不再用 `latest.done/total` 冒充「已下载几条」（详见该函数注释）。 */
  const counts = ingestEntryCounts(latest, null)
  /**
   * BUG-922：折叠行的速度槽**恒在**。速度与明细 Sheet 同一真源口径 —— 两次
   * `itemBytes / progressAt` 采样的差分；算不出就给原因或 `—`，绝不整段隐藏。
   */
  const rowSpeedSample = useRef<{ bytes: number; at: number } | null>(null)
  const [rowSpeedBps, setRowSpeedBps] = useState(0)
  useEffect(() => {
    const bytes = latest.itemBytes
    const at = latest.progressAt
    if (!isActive || typeof bytes !== 'number' || typeof at !== 'number') {
      rowSpeedSample.current = null
      setRowSpeedBps(0)
      return
    }
    const prev = rowSpeedSample.current
    rowSpeedSample.current = { bytes, at }
    if (!prev || at <= prev.at) return
    const dtSec = (at - prev.at) / 1000
    const dBytes = bytes - prev.bytes
    if (dtSec <= 0 || dBytes <= 0) return
    setRowSpeedBps(dBytes / dtSec)
  }, [latest.itemBytes, latest.progressAt, isActive])
  const rowSpeedFresh =
    typeof latest.progressAt === 'number' && Date.now() - latest.progressAt < 15_000
  const rowSpeedText = !isActive
    ? SLOT_UNKNOWN
    : rowSpeedFresh && rowSpeedBps > 0
      ? formatSpeed(rowSpeedBps)
      : t('download.ingest.speedStaleWaiting')
  /**
   * BUG-947：绿条与字节文字读数都走 `ingestGroups.ts` 的唯一真源，本行不再另算一遍。
   *
   * 原表达式 `byteProgress ?? latest.total > 0 ? (done/total)*100 : 0` 因 `??` 优先级
   * 高于 `?:`，实际被解析成 `(byteProgress ?? (total > 0)) ? (done/total)*100 : 0` ——
   * `byteProgress` 只要有值（正值 truthy）条件就恒真，字节百分比被整个丢弃，
   * 条子改画 `done/total`（任务计数口径，排队时常 0/9）⇒ 用户看到的「明细快完成、
   * 全部下载列表条一小截且不动」。明细 Sheet 另有自己的 `progressBytes` 表达式，
   * 两处各算一遍也是分叉来源，现统一到 `ingestProgressPct`。
   */
  const byteReading = ingestByteReading(latest)
  const progress = ingestProgressPct(latest)

  /**
   * 动作集合：传输动词（cancel/retry）的唯一决定权在 daemon 的 `actions`
   * （与引擎行 `DownloadRow.actions` 同口径，types.ts 明令「不许按 status 自己推」），
   * 优先下载（prefer/unprefer）是队列排序态，仍由 `ingestActionsFor` 按 status+priority 派生。
   * 二者并集即本行可执行的全部动作 —— BUG-744 / BUG-500 收口「取消不按来源归因」。
   *
   * BUG-1363：daemon 数组顺序**不再决定渲染顺序**。此前这里直接继承 `actions` 的
   * 顺序（`interrupted|error` 给 `[Retry, Cancel]`），而引擎行按 push 顺序给
   * 「取消 重试」，同一动作集排出两种顺序。现在两行都走
   * `actionOrder.ts::orderActions` 的三段律，daemon 数组只贡献「同段内谁先谁后」。
   */
  const daemonActions = (latest.actions ?? []) as IngestAction[]
  const transferActions = daemonActions.filter((a) => a === 'cancel' || a === 'retry')
  const priorityActions = ingestActionsFor(latest.status, latest.priority ?? 0).filter(
    (a) => a === 'prefer' || a === 'unprefer',
  )
  const rawActions: TaskRowAction[] = Array.from(
    new Set<IngestAction>([...transferActions, ...priorityActions]),
  ).map((a) => ({
    key: a,
    label: t(actionMeta[a]?.key ?? a),
    title: t(actionMeta[a]?.hintKey ?? actionMeta[a]?.key ?? a),
    testId: `ingest-group-action-${a}`,
    onClick: () => onAction(latest, a),
  }))
  /**
   * 「去媒体库查看」（2026-10-15 用户反馈「入库流水线里面没有跳转查看」）：
   * 一次入库的终点是媒体库里的成品，出口就该通向成品。只在**已完成**且拿得到
   * 定位坐标时出现 —— 没入库完成就给这个按钮，点了播不出东西。
   */
  if (latest.status === 'done' && hasLibraryLocator(latest)) {
    rawActions.push({
      key: 'golibrary',
      label: t('download.ingest.goLibrary'),
      title: t('download.ingest.goLibraryTitle'),
      testId: 'ingest-group-golibrary',
      onClick: () => onGoLibrary(latest),
    })
  }
  rawActions.push({
    key: 'remove',
    label: t('download.ingest.remove'),
    title: t('download.ingest.removeTitle'),
    testId: 'ingest-group-remove',
    onClick: () => onRemove(latest),
  })
  const actions = orderActions(rawActions)

  /**
   * BUG-550：**来源行（第二行）**—— 与 `DownloadItem` 的 URL 行同一位置同一
   * 字号（`TaskRow` 骨架保证）：普通下载行第二行是「从哪个 URL 来」，TG 入库行
   * 第二行就是「从哪条 TG 消息来」。左侧固定标「TG 入库」（这行卡的身份），
   * 右侧可点的「来源消息」跳到 TG 插件并定位到该频道该消息
   * （`pendingTgFocus`，BUG-305 同一消费端）。解析不出坐标（chatId=0 / 无消息号）
   * ⇒ 只留身份标签、不渲染死链接。
   */
  const msgId = latest.messageIds[0]
  const canLocate = hasTgLocator(latest) && msgId != null
  // BUG-558：外链（t.me 深链）=「频道链接」的可见实现。深链形状封在
  // `lib/mediaSources`（全仓唯一吐 `t.me/c/...` 的地方），这里只调函数、不自拼。
  const extUrl = canLocate ? sourceMessageUrl('tg', `${latest.chatId}:${msgId}`) : null
  const source: ReactNode = (
    <>
      <span className="shrink-0">{t('download.ingest.tgBadge')}</span>
      {canLocate ? (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onViewInTg?.({ chatId: latest.chatId, messageId: msgId })
            }}
            className="min-w-0 truncate text-left hover:text-fg-mid hover:underline"
            title={t('download.ingest.sourceJumpTitle', {
              chat: String(latest.chatId),
              msg: String(msgId),
            })}
            data-testid="ingest-group-origin"
          >
            {t('download.ingest.viewSource')} · {latest.chatId}#{msgId}
          </button>
          {extUrl ? (
            <a
              href={extUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 underline-offset-2 hover:text-fg-mid hover:underline"
              title={extUrl}
              data-testid="ingest-group-origin-ext"
            >
              {t('download.ingest.openInBrowser')}
            </a>
          ) : null}
        </>
      ) : null}
    </>
  )

  /** 名称行尾部的附加徽标：优先 / 轮次 —— 都是数据差异，不动骨架。 */
  const badgesExtra: ReactNode = (
    <>
      {/* 优先下载徽标（BUG-277）：这一行的**排序状态**必须看得见 ——
          否则用户点了优先下载，除了列表顺序以外没有任何反馈可核对。
          BUG-396：判据走唯一源 `hasPriorityPin`（终态任务没有优先状态）。 */}
      {hasPriorityPin(latest.status, latest.priority ?? 0) && (
        <span
          className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent"
          title={t('download.ingest.prioritizedTitle')}
          data-testid="ingest-group-prioritized"
        >
          {t('download.ingest.prioritized')}
        </span>
      )}
      {runs > 1 && (
        <span
          className="shrink-0 text-[10px] text-muted"
          title={t('download.ingest.runsTitle')}
          data-testid="ingest-group-runs"
        >
          {t('download.ingest.runs', { n: runs })}
        </span>
      )}
    </>
  )

  return (
    <TaskRow
      testId="ingest-group-row"
      status={latest.status}
      selected={selected}
      attrs={{ 'data-key': group.key, 'data-runs': runs }}
      selectTestId="ingest-group-select"
      selectAria={t('download.ingest.selectAria')}
      selectTitle={t('download.ingest.selectTitle')}
      onToggleSelect={() => onToggleSelect?.(group.key)}
      onOpenDetail={() => setSheetOpen(true)}
      detailTitle={t('download.ingest.headerTitle')}
      name={ingestDisplayName(latest)}
      nameTitle={latest.title || latest.itemKey}
      nameTestId="ingest-group-name"
      badge={{ text: t(meta.key), variant: meta.variant }}
      badgesExtra={badgesExtra}
      source={source}
      progress={progress}
      active={isActive}
      speedText={rowSpeedText}
      speedLabel={t('download.slot.speed')}
      speedTestId="ingest-group-speed-slot"
      meta={
        <>
          {/* BUG-793：只报**条目总数**（与明细 Sheet 同一真源）。完成数的唯一出口
              是明细 Sheet 的逐条清单字节事实；这里不再输出 `done/total` 第二个口径，
              否则排队中的任务会在行上显示「0/9」而 Sheet 显示「已下载 8」。 */}
          <span className="font-mono text-fg-mid" data-testid="ingest-group-progress">
            {t('download.ingest.countTotal', { total: counts.total })}
          </span>
          {byteReading?.total != null && (
            <span className="font-mono text-accent" data-testid="ingest-group-bytes">
              {/* BUG-691: 互斥分支，保留同名 */}
              {/* BUG-575 / BUG-947：共享单位紧凑形态，与明细 Sheet 同一读数契约 */}
              {formatBytesPair(byteReading.bytes, byteReading.total)}
            </span>
          )}
          {byteReading != null && byteReading.total == null && (
            <span className="font-mono text-accent" data-testid="ingest-group-bytes">
              {/* BUG-691: 互斥分支，保留同名 */}
              {t('download.ingest.bytesReceived', { size: formatBytes(byteReading.bytes) })}
            </span>
          )}
          <span className="font-mono">{formatStamp(latest.updatedAt)}</span>
          {/*
            BUG-975：**行内不陈述错误内容**（原文和摘要都不行）。
            上一版在这里铺了 `w-full` 的摘要行 ⇒ 每一条失败任务都多一行文字，
            用户裁定「5 行变成了常规，把部分问题改成全部出问题」。
            现在错误只走行尾一枚图标（`errorReport` = 复制报告）与明细 Sheet（主动索取）。
          */}
          {/*
            BUG-295：重启把 running 降级成 interrupted 这件事必须说出来。后端大多数
            情况已把原因写进 error（上面那条），但老记录 / 迁移前的中断行可能是空的
            —— 空着就等于「无缘无故停了」，用户没法判断该重试还是该删。
          */}
          {latest.status === 'interrupted' && !latest.error && (
            <span className="truncate text-warning" data-testid="ingest-group-interrupted-reason">
              {t('tg.reasonRestarted')}
            </span>
          )}
        </>
      }
      actions={actions}
      actionsTestId="ingest-group-actions"
      /*
        BUG-975：只给**当前确实是失败/中断**的任务报告入口。
        历史残留 `error`（比如取消后 error 字段没清）不再让行看起来在报错 ——
        「失败过」不是「现在失败」，把两者混起来正是上一版「全部行都出问题」的来源。
      */
      errorReport={
        latest.error && (latest.status === 'failed' || latest.status === 'interrupted')
          ? {
              raw: latest.error,
              title: t('download.ingest.copyErrorReport'),
              testId: 'ingest-group-error-report',
            }
          : undefined
      }
      sheet={
        sheetOpen ? (
          <IngestDetailSheet
            group={group}
            onDownloadSelected={onDownloadSelected}
            onClose={() => setSheetOpen(false)}
          />
        ) : undefined
      }
    />
  )
}
