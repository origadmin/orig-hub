import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'

/**
 * BUG-679：TG 插件在底栏的**常驻状态点 + 一键重启**入口。
 *
 * C1 状态：running / stopped / error / unknown（读 `tgService`，真源 daemon）。
 * C2 重启：复用 store 的 `restartTg`（→ `POST /api/tg/restart`，由 daemon 托管重启
 *    子进程；不新造进程 kill）。
 * C3 任务不丢：重启走 daemon 托管路径，orig-tg 的数据目录由引擎层既有配置决定，
 *    界面层不触碰任何引擎 / db 路径。
 *
 * 注意：状态监控的「总览」职责在 `EngineStatusPopover`（连接点展开），本组件只给 TG
 * 一个一眼可见的状态点 + 一个可点的重启（BUG-679 C1/C2 的常驻化要求）。
 */
type TgPillStatus = 'running' | 'stopped' | 'error' | 'unknown' | 'engine-offline'

const PILL_DOT: Record<TgPillStatus, string> = {
  running: 'bg-emerald-500',
  stopped: 'bg-border',
  error: 'bg-danger',
  unknown: 'bg-amber-500',
  'engine-offline': 'bg-danger',
}

const PILL_LABEL: Record<TgPillStatus, { key: string; def: string }> = {
  running: { key: 'plugins.tgStatusRunning', def: '运行中' },
  stopped: { key: 'plugins.tgStatusStopped', def: '已停止' },
  error: { key: 'plugins.tgStatusError', def: '错误' },
  unknown: { key: 'plugins.tgStatusUnknown', def: '检测中' },
  'engine-offline': { key: 'plugins.engineOffline', def: '引擎离线' },
}

export function PluginStatusPill() {
  const { t } = useTranslation()
  const tgService = useStore((s) => s.tgService)
  const connected = useStore((s) => s.connected)
  const restartTg = useStore((s) => s.restartTg)
  const refreshTgState = useStore((s) => s.refreshTgState)
  const [busy, setBusy] = useState(false)

  // [BUG-679] pluginStatusPill：根据 tgService 推导 TG 插件当前状态档。
  // [BUG-586] engineOfflineState：引擎（daemon）断连时底栏必须显式示「引擎离线」，
  // 不得让 TG 状态伪装成「检测中」——BUG-586 的痛点正是「引擎死了前端没有任何提示」。
  const status: TgPillStatus = !connected
    ? 'engine-offline'
    : !tgService.known
      ? 'unknown'
      : tgService.running && !tgService.lastError
        ? 'running'
        : tgService.enabled && tgService.lastError
          ? 'error'
          : 'stopped'

  const onRestart = async () => {
    setBusy(true)
    try {
      // 复用 daemon 托管的 TG 重启（store.restartTg），数据目录不变 ⇒ 任务不丢。
      await restartTg()
      await refreshTgState()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="flex shrink-0 items-center gap-1.5 rounded px-1 hover:bg-surface-2"
      data-testid="plugin-status-pill"
      data-slot="slot.plugin.tg"
      data-slot-order={3}
      title={
        tgService.lastError
          ? tgService.lastError
          : t(PILL_LABEL[status].key, undefined, PILL_LABEL[status].def)
      }
    >
      {/*
        [BUG-679] restartPluginAction：底栏常驻的一键重启 TG 插件入口，
        复用 store.restartTg（daemon 托管），不新造进程 kill 路径。
      */}
      <span
        className={cn('h-1.5 w-1.5 shrink-0 rounded-full', PILL_DOT[status])}
        aria-hidden="true"
      />
      <span className="whitespace-nowrap text-[11px] text-fg-mid">
        {t('plugins.tgLabel', undefined, 'TG')}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onRestart}
        disabled={busy}
        title={t('plugins.tgRestart', undefined, '重启 TG 插件')}
        aria-label={t('plugins.tgRestart', undefined, '重启 TG 插件')}
        data-testid="restart-plugin-action"
      >
        <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} aria-hidden="true" />
      </Button>
    </div>
  )
}
