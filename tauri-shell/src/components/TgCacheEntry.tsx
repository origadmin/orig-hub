import { memo } from 'react'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'

/**
 * 底栏「入库流水线」**入口**（纯入口，不带任何状态数字）。
 *
 * ## BUG-682 第二次复报（2026-11-02 21:58，用户原话）
 *
 * 「底栏 入库流水线 流水线显示仍然有问题, 显示了 TG 的内部详情. **按钮显示状态(X)**,
 *  弹窗不应该显示任何涉外数据. 状态应该是 **TG 传输 → 状态接口 → 显示**.」
 *
 * 判错的是「入口按钮上挂 TG 的三档计数」这件事本身：
 *
 * - 那三个数是 **TG 模块的内部队列档位**（在传 / 待处理 / 已完成），不是全局事实；
 *   把它印在**每一页**都看得到的底栏上，等于把模块状态冒充全局状态；
 * - 它还和浮层里那份状态**重复**：同一个数出现两次，改一次口径就要改两处（BUG-533 同型）。
 *
 * 所以入口只留「图标 + 名称」：状态在**点开之后**由浮层显示，浮层的数据只从
 * **状态接口**（daemon 的 `/api/activity` 聚合）来，不直连 TG 的私有列表接口。
 *
 * 保留的旧判据：服务没在跑（`running=false`）时整颗入口不渲染 —— 一个点了只会
 * 报「连不上」的按钮不该常驻（BUG-131）。
 */
export interface TgCacheEntryProps {
  /**
   * 点击展开**上部右侧面板**（`IngestPopover`），**不是**模态弹窗
   * （BUG-701 / BUG-682 C2，用户原话「入库流水线的弹窗这个设计属于完全错误」）。
   */
  onOpen: () => void
}

export const TgCacheEntry = memo(function TgCacheEntry({ onOpen }: TgCacheEntryProps) {
  const { t } = useTranslation()
  const up = useStore(
    // 服务层判据（BUG-178）：进程在不在只由 daemon 回答，前端不再自己探 orig-tg。
    (s) => s.tgService.running,
  )
  if (!up) return null

  return (
    <button
      type="button"
      onClick={onOpen}
      title={t('tg.cacheManagerHint')}
      className="flex h-7 shrink-0 items-center gap-1 rounded border border-border-subtle px-2 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg-strong"
      data-testid="tg-cache-manager-entry"
      data-slot="slot.ingest.entry"
      data-slot-order={4}
    >
      <svg
        className="h-3.5 w-3.5"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={1.5}
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M20 7.5 12 12 4 7.5m8 4.5v9M4 7.5C4 5.015 7.582 3 12 3s8 2.015 8 4.5M4 7.5v9C4 18.985 7.582 21 12 21s8-2.015 8-4.5v-9"
        />
      </svg>
      {t('tg.cacheManager')}
    </button>
  )
})
