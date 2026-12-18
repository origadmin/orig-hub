import { memo } from 'react'
import { History, Radar } from 'lucide-react'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'
import { formatTgHistoryCount } from '../domains/tg/historyCount'
import { useStore } from '../store/useStore'
import { Button, TONE_VARIANT } from './ui/button'

/**
 * BUG-1387 / `toolbar-content-standard.md` §2–§3：TG 域两枚可变按钮的唯一落位。
 *
 * 「监控频道」携带开合态，「收集规则历史」携带动态计数，二者都不是固定按钮，
 * 因此不进 `context-bar-header`；它们在本组件（TG 次级工具栏）各占一个固定宽度槽。
 * 计数显示封顶 `999+`，精确值仍在 `data-exact` / `title`，避免 1000+ 时撑破动作行。
 */
export const TgDomainActions = memo(function TgDomainActions() {
  const { t } = useTranslation()
  const monitorOpen = useStore((s) => s.tgMonitorMenuOpen)
  const setMonitorOpen = useStore((s) => s.setTgMonitorMenuOpen)
  const historyOpen = useStore((s) => s.tgHistoryMenuOpen)
  const setHistoryOpen = useStore((s) => s.setTgHistoryMenuOpen)
  const doneCount = useStore((s) => s.tgDoneFilterCount)

  return (
    <div
      className="flex h-10 shrink-0 items-center justify-end gap-2 border-b border-border-subtle/60 px-3"
      data-testid="tg-actions-row"
    >
      <Button
        type="button"
        data-testid="tg-monitor-menu"
        aria-expanded={monitorOpen}
        aria-controls="tg-monitor-list"
        title={t('tg.monitorMenuHint')}
        onClick={() => {
          setMonitorOpen(!monitorOpen)
          setHistoryOpen(false)
        }}
        variant={TONE_VARIANT.subtle}
        size="sm"
        className={cn('shrink-0 gap-1.5', monitorOpen && 'text-accent')}
      >
        <Radar className="h-3.5 w-3.5" aria-hidden="true" />
        {t('tg.navMonitor')}
      </Button>
      <Button
        type="button"
        data-testid="tg-history-menu"
        aria-expanded={historyOpen}
        aria-controls="tg-history-list"
        title={doneCount > 0 ? `${t('tg.historyRuleHint')} · ${doneCount}` : t('tg.historyRuleHint')}
        onClick={() => {
          setHistoryOpen(!historyOpen)
          setMonitorOpen(false)
        }}
        variant={TONE_VARIANT.subtle}
        size="sm"
        className={cn('shrink-0 gap-1.5', historyOpen && 'text-accent')}
      >
        <History className="h-3.5 w-3.5" aria-hidden="true" />
        {t('tg.historyRule')}
        {doneCount > 0 ? (
          <span
            className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white"
            data-testid="tg-history-count"
            data-exact={doneCount}
          >
            {formatTgHistoryCount(doneCount)}
          </span>
        ) : null}
      </Button>
    </div>
  )
})
