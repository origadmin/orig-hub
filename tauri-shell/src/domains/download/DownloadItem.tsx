import { useState } from 'react'
import {
  formatBytes,
  formatBytesPair,
  formatEta,
  formatSpeed,
  formatStamp,
} from '../../lib/utils'
import type { DownloadStatus } from '../../types'
import { useStore } from '../../store/useStore'
import { DownloadDetailSheet } from './DownloadDetailSheet'
import { isTauri } from '../../lib/env'
import { useTranslation } from '../../i18n'
import { TaskRow, type TaskRowAction, type TaskRowBadgeVariant } from './TaskRow'
import { SLOT_UNKNOWN } from '../../components/ui/value-slot'

const statusMeta: Record<
  string,
  { key: string; variant: TaskRowBadgeVariant }
> = {
  downloading: { key: 'download.item.status.downloading', variant: 'default' },
  queued: { key: 'download.item.status.queued', variant: 'secondary' },
  idle: { key: 'download.item.status.idle', variant: 'secondary' },
  paused: { key: 'download.item.status.paused', variant: 'warning' },
  completed: { key: 'download.item.status.completed', variant: 'success' },
  error: { key: 'download.item.status.error', variant: 'danger' },
  cancelled: { key: 'download.item.status.cancelled', variant: 'secondary' },
  // BUG-319 持久化引入的状态：进程消失留下的行。缺了它就会落进 `?? statusMeta.idle`
  // 而被渲染成「空闲」—— 那不是空闲，是没人再跑它了。
  interrupted: { key: 'download.item.status.interrupted', variant: 'warning' },
  // BUG-567：添加下载两阶段的占位态（记录已落、URL 探测在后台）。
  resolving: { key: 'download.item.status.resolving', variant: 'default' },
}

export function DownloadItem({
  item,
  selected = false,
  onToggleSelect,
}: {
  item: DownloadStatus
  /** 行级选中（BUG-353 下载域控制面） */
  selected?: boolean
  onToggleSelect?: (id: string) => void
}) {
  const { t } = useTranslation()
  const pause = useStore((s) => s.pause)
  const resume = useStore((s) => s.resume)
  const cancel = useStore((s) => s.cancel)
  const retry = useStore((s) => s.retry)
  const redownload = useStore((s) => s.redownload)
  const remove = useStore((s) => s.remove)
  const setError = useStore((s) => s.setError)
  const [sheetOpen, setSheetOpen] = useState(false)
  const isActive = item.status === 'downloading'
  const meta = statusMeta[item.status] ?? statusMeta.idle
  /**
   * 传输控制动词**只认后端下发的 `actions`**，不按 status 自己推。
   *
   * 为什么要这样：按 status 推等于把「哪个状态有哪些能力」这条契约复制进 UI，
   * 每加一个来源（未来的第 N 个协议/插件）就得改一遍这里；按 actions 渲染，
   * 新来源只在后端 `actions_for` 声明一次，本文件零改动。
   */
  const can = (a: string) => (item.actions ?? []).includes(a)
  /**
   * 停住的行（已中断 / 错误 / 已取消）：动作按钮**常驻可见**，不藏在 hover 后面。
   *
   * BUG-570 统一：两来源行走同一个 `TaskRow`，按钮显隐也只有一条规则 ——
   * **全部常驻**。此前本行是「在途 hover 才显形」、TG 入库行是「全部常驻」，
   * 两条相反规则同时生效本身就是「同一张列表两种形态」的一部分；取常驻一侧
   * （正在跑的行正是用户可能最想立刻停掉的那一行，藏起来的入口等于没有）。
   */

  /** 用默认应用打开文件本身（completed 任务可用） */
  const handleReveal = async () => {
    if (!item.dest_path) {
      setError(t('download.item.errPathMissingOpen'))
      return
    }
    // BUG-286：纯浏览器里 plugin-shell 的 IPC 桥是 undefined，裸调会把 raw 异常上屏。
    if (!isTauri()) {
      setError(t('download.item.errOpenNonTauri'))
      return
    }
    try {
      // shell:allow-open（与 daemon sidecar 同套授权，已验证可用）——直接打开文件本体，无需解析路径
      const { open } = await import('@tauri-apps/plugin-shell')
      await open(item.dest_path)
    } catch (e) {
      console.error('open file failed', e)
      setError(t('download.item.errOpenFailed', { msg: e instanceof Error ? e.message : String(e) }))
    }
  }

  /** 在资源管理器中打开文件所在目录（completed 任务可用） */
  const handleOpenDir = async () => {
    if (!item.dest_path) {
      setError(t('download.item.errPathMissingDir'))
      return
    }
    // BUG-286：同上 —— 没有 opener 通道时不调 revealItemInDir。
    if (!isTauri()) {
      setError(t('download.item.errOpenDirNonTauri'))
      return
    }
    try {
      // revealItemInDir 直接吃完整文件路径、打开其所在文件夹并选中文件，
      // 完全不需要手写的 slice/regex 去解析父目录（那正是上一版在分隔符/尾斜杠/空格目录下算错、导致 open 失败的根因）。
      // 权限 allow-reveal-item-in-dir 已确认嵌进二进制且「打开文件」按钮一直用它、从未报坏。
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
      await revealItemInDir(item.dest_path)
    } catch (e) {
      console.error('open dir failed', e)
      setError(t('download.item.errOpenDirFailed', { msg: e instanceof Error ? e.message : String(e) }))
    }
  }

  /**
   * 动 = 「契约给的动词 × 本来源的语义」的最后一步：把 `actions` 翻译成按钮。
   * 删除**不属于** `actions` 契约（删下载 = 删用户资产，与传输控制不是一类事），
   * 故删除/打开仍按状态判定 —— 但必须覆盖 `interrupted`，否则中断的行既不能
   * 重试也删不掉，成了卡在列表里的死行。
   */
  const actions: TaskRowAction[] = []
  // BUG-556：按钮一律**纯文字**（骨架统一后两侧同形同宽的必然结果）。
  if (can('pause')) {
    actions.push({ key: 'pause', label: t('download.item.pause'), title: t('download.item.pause'), onClick: () => pause(item.id) })
  }
  if (can('resume')) {
    actions.push({ key: 'resume', label: t('download.item.resume'), title: t('download.item.resume'), onClick: () => resume(item.id) })
  }
  if (can('cancel')) {
    actions.push({ key: 'cancel', label: t('download.item.cancel'), title: t('download.item.cancel'), onClick: () => cancel(item.id) })
  }
  // BUG-322：停住的行（错误 / 已取消 / 已中断）的重试入口，title 明说「整任务重跑」。
  if (can('retry')) {
    actions.push({ key: 'retry', label: t('download.item.retry'), title: t('download.item.retryTitle'), testId: 'download-retry', onClick: () => retry(item.id) })
  }
  // BUG-1325：重新下载 —— 后端 actions 契约对 completed 下发 redownload；
  // 作废旧字节从头重下，供损坏文件（如 WinRust.exe）恢复。按 actions 渲染，不按 status 推。
  if (can('redownload')) {
    actions.push({ key: 'redownload', label: t('download.item.redownload'), title: t('download.item.redownloadTitle'), testId: 'download-redownload', onClick: () => redownload(item.id) })
  }
  if (item.status === 'completed') {
    if (isTauri() && item.dest_path) {
      actions.push({ key: 'open', label: t('download.item.openFile'), title: t('download.item.revealTitle'), onClick: () => { void handleReveal() } })
      actions.push({ key: 'opendir', label: t('download.item.openDir'), title: t('download.item.openDirTitle'), onClick: () => { void handleOpenDir() } })
    }
    actions.push({ key: 'remove', label: t('download.item.delete'), title: t('download.item.delete'), onClick: () => remove(item.id) })
  } else if (item.status === 'error' || item.status === 'cancelled' || item.status === 'interrupted') {
    actions.push({ key: 'remove', label: t('download.item.delete'), title: t('download.item.delete'), onClick: () => remove(item.id) })
  }

  return (
    <TaskRow
      testId="download-item"
      status={item.status}
      selected={selected}
      selectTestId="download-item-select"
      selectAria={t('download.item.ariaSelect')}
      selectTitle={t('download.item.titleSelect')}
      downloaded={item.status === 'completed'}
      onToggleSelect={() => onToggleSelect?.(item.id)}
      onOpenDetail={() => setSheetOpen(true)}
      detailTitle={t('download.item.titleDetail')}
      name={item.filename || t('download.detail.unknownFile')}
      nameTitle={item.filename || undefined}
      badge={{ text: t(meta.key), variant: meta.variant }}
      source={
        <>
          {/*
           * BUG-948：链路身份标签。用户裁定「标签应该是用来标识是正常下载还是哪个
           * 插件的下载，毕竟逻辑完全不一样」—— TG 入库行的 `source` 首段已有
           * 「TG 入库」（用户说「TG 显示正确」，不动），普通下载行此前只有裸 URL，
           * 两条链路在行上无从区分。这里补一个同形态的 `shrink-0` 标签，
           * 差异只落在数据里（BUG-570 唯一行骨架），状态 Badge 位置与语义不变
           * （download-row.md §4 状态/进度/细节三带分离）。
           */}
          <span className="shrink-0">{t('download.item.engineBadge')}</span>
          <p className="min-w-0 truncate" title={item.url}>{item.url}</p>
        </>
      }
      progress={item.progress}
      active={isActive}
      /* BUG-922：速度槽恒在；非活跃给 `—`，不再整段隐藏。 */
      speedText={isActive ? formatSpeed(item.speed) : SLOT_UNKNOWN}
      speedLabel={t('download.slot.speed')}
      speedTestId="download-item-speed-slot"
      meta={
        <>
          <span className="font-mono text-fg-mid">
            {item.status === 'completed'
              ? formatBytes(item.total_size || item.downloaded)
              : (
                <>
                  {/* BUG-575：共享单位紧凑形态，与入库行同一读数契约（BUG-570 同口径） */}
                  {formatBytesPair(item.downloaded, item.total_size > 0 ? item.total_size : 0)}
                </>
              )}
          </span>
          {isActive && item.eta > 0 && (
            <span className="font-mono">{t('download.detail.remaining', { eta: formatEta(item.eta) })}</span>
          )}
          {item.connections > 0 && (
            <span className="font-mono">{item.connections}{t('download.item.connectionsUnit')}</span>
          )}
          {item.blocks_total ? (
            <span className="font-mono">{item.blocks_done ?? 0}/{item.blocks_total}{t('download.item.blocksUnit')}</span>
          ) : null}
          {item.status === 'completed' && item.avg_speed > 0 && (
            <span className="font-mono">{t('download.item.avgSpeed', { speed: formatSpeed(item.avg_speed) })}</span>
          )}
          {/**
           * BUG-570：时间戳是行的固定列 —— 此前只有入库行有、引擎行没有，
           * 同一张列表两套读数集合。两来源同一列、同一格式化函数（`formatStamp`）。
           */}
          <span className="font-mono" data-testid="download-item-stamp">
            {formatStamp(item.updated_at ?? item.added_at)}
          </span>
          {/*
            BUG-975：这里原先铺了一行 `w-full` 摘要（BUG-974）—— 每一条失败下载都多一行
            错误文字，用户裁定违规被「常态化」。行内不陈述错误内容，错误只在
            `errorReport` 图标（复制报告）与明细 Sheet（主动打开）里出现。
          */}
        </>
      }
      actions={actions}
      /*
        BUG-975：与入库行同一规则 —— 行内不陈述错误内容，只在当前确实失败/中断时
        给一枚复制报告图标。历史残留 error 挂在 cancelled/completed 行上不再呈现，
        否则整张列表看起来「每一行都出问题」。
      */
      errorReport={
        item.error && (item.status === 'error' || item.status === 'interrupted')
          ? {
              raw: item.error,
              title: t('download.ingest.copyErrorReport'),
              testId: 'download-item-error-report',
            }
          : undefined
      }
      sheet={sheetOpen ? <DownloadDetailSheet item={item} onClose={() => setSheetOpen(false)} /> : undefined}
    />
  )
}
