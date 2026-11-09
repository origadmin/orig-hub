import { memo, useEffect, useRef } from 'react'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'
import { resolveTgFeatureReady } from '../store/selectors'
import { useTgSearch } from '../store/tgSearch'
import { ClearableInput } from './ui/clearable-input'

/**
 * BUG-594：TG 头部工具栏「同一行控件」的共享高度 token —— 32px（`h-8`）。
 *
 * 搜索框容器、频道头部的返回按钮 / 头像 / 监控下拉过去各挑高度（h-7 / 36px /
 * h-8），同排必然分叉（与 BUG-541 历史坑同型）。统一到这一个常量，不给单个
 * 控件开例外；`TgPanel.tsx` 的同排下拉直接导入复用，保持单一真源。
 */
export const TOOLBAR_FIELD_HEIGHT = 'h-8'

/**
 * 顶部上下文栏的全局监控查找（BUG-100 方案 A）。
 *
 * 位置判定：搜索范围是**全部监控频道**，原先却挂在频道标题栏（单频道语义）或结果视图
 * 头部（只有搜了才出现）—— 语义错位且位置随内容漂移。上移到上下文栏后恒在同一行居中。
 *
 * 三重约束（违反即回归）：
 *  1. **唯一实例** —— 全页 `input[type=search]` 在 TG 视图恒为 1。
 *  2. **不进 ContextBar 本体** —— `input` 是高频值，只能由本叶子订阅；
 *     提交给 `TgPanel` 的只有防抖后的 `committed`（AGENTS.md §5）。
 *  3. **TG 不可用时隐藏** —— 否则会出现「顶部能搜、面板显示配置卡」的边界态。
 */
export const TgGlobalSearch = memo(function TgGlobalSearch() {
  const { t } = useTranslation()
  const ready = useStore((s) => resolveTgFeatureReady(s.tgService))
  const input = useTgSearch((s) => s.input)
  const setInput = useTgSearch((s) => s.setInput)
  const committed = useTgSearch((s) => s.committed)
  const searching = useTgSearch((s) => s.searching)
  const clear = useTgSearch((s) => s.clear)

  /** 防抖 300ms：连续按键不触发查询，也不通知 TgPanel */
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const next = input.trim()
    if (next === committed) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      useTgSearch.getState().commit(next)
    }, 300)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [input, committed])

  /** 切离 TG 视图即清空（拍板：切回时关键词不保留），避免结果视图在别处遗留 */
  useEffect(() => () => useTgSearch.getState().clear(), [])

  if (!ready) return null

  return (
    <div className="col-start-2 flex min-w-0 items-center justify-center">
      <ClearableInput
        value={input}
        onChange={setInput}
        onClear={clear}
        placeholder={t('tg.globalSearchPlaceholder')}
        ariaLabel={t('tg.globalSearchClear')}
        testid="tg-global-search-input"
        clearTestid="tg-global-search-clear"
        containerClassName={`flex ${TOOLBAR_FIELD_HEIGHT} w-80 min-w-0 items-center gap-2 rounded-md border border-border-subtle bg-surface-2/40 px-2`}
        inputClassName="h-full text-[12px]"
        leftAdornment={
          <svg
            className="h-3.5 w-3.5 shrink-0 text-muted"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.8}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="m21 21-4.3-4.3M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z"
            />
          </svg>
        }
        rightAdornment={
          searching ? (
            <span
              className="shrink-0 text-[12px] text-muted"
              data-testid="tg-global-search-searching"
            >
              …
            </span>
          ) : null
        }
      />
    </div>
  )
})
