import { memo, useEffect, useRef, useState, type KeyboardEventHandler } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from '../i18n'
import { useFilesSearch } from '../store/filesSearch'
import { TokenSearchInput } from '../components/ui/token-search-input'

/**
 * 顶部上下文栏的文件域搜索（BUG-400 / BUG-670 / BUG-1028）。
 *
 * 用户裁定：搜索属于**标题栏**，不属于内容区工具条 —— 与 TG 域
 * `TgGlobalSearch`（BUG-100）同一位置、同一形态（中槽居中搜索框）。
 *
 * 约束（与 TgGlobalSearch 同三条，违反即回归）：
 *  1. **唯一实例** —— 文件 items 视图恒为 1（挂载门控在 ContextBar：
 *     `fmode === 'cat-all' || fileCategoryOf(fmode) !== null`；剧集墙 `lib-series` 同样挂）。
 *  2. **不进 ContextBar 本体订阅** —— `input` 是高频值，只有本叶子订阅；
 *     提交给面板的只有防抖后的 `committed`（AGENTS.md §5）。
 *  3. **切离即清空自己的高频输入** —— unmount 清 store 的 input/committed；
 *     `chips` 投影的唯一写入出口在 `MediaLibraryPanel` 推送 effect（BUG-1392），
 *     这里不写 chips，避免下钻详情→返回时把真源仍在的标签投影清成空（标签丢失、内容锁死）。
 *
 * **BUG-1028（筛选必须在框里有体现，清除只认框里的 X）**：
 *  - 面板把当前筛选（标签 / 内容类型 / 收藏）推成 `chips`，这里内联渲染成一枚枚可移除的标记 ——
 *    「列表被筛了、输入框毫无体现」不成立；
 *  - 只要**有任何筛选**（含 chips），框尾的 X 就出现；点它清空全部筛选。
 *    旧实现 X 只看 `value`（搜索词），只点标签时根本没有 X，于是长出一颗独立的
 *    「清除筛选」按钮代偿 —— 那颗按钮已随本缺陷删除（一个语义一个入口）。
 */
const MAX_VISIBLE_CHIPS = 2

export const FilesGlobalSearch = memo(function FilesGlobalSearch() {
  const { t } = useTranslation()
  const input = useFilesSearch((s) => s.input)
  const setInput = useFilesSearch((s) => s.setInput)
  const clear = useFilesSearch((s) => s.clear)
  const chips = useFilesSearch((s) => s.chips)
  const removeChip = useFilesSearch((s) => s.removeChip)
  const clearAllFilters = useFilesSearch((s) => s.clearAllFilters)

  /**
   * BUG-670：filterViewSearchQuery —— 过滤视图下真正传给「过滤列表过滤条件」
   * （`useFilesSearch.committed`，即面板 `loadItems` 的 `q=` / 剧集墙 `wallQuery`）
   * 的查询值。旧实现 onChange 只写 store.input，committed 全靠匿名局部 `next` +
   * 300ms 防抖隐式桥接，链路被短路（过滤态）时输入框就留着文字而列表毫无反应。
   *
   * 现在把查询值收口成显式符号并作为提交唯一真源：
   *   onChange → filterViewSearchQuery → committed（过滤条件），数据链可见可查；
   * 清空 / 外部 clear / 切离视图时它与 committed 一并归零，绝不残留过滤条件。
   */
  const [filterViewSearchQuery, setFilterViewSearchQuery] = useState('')

  /** 外部（如面板「清除筛选」/ 切换筛选 chip）清 store.input 时同步本地值，避免输入框残留文字。 */
  useEffect(() => {
    if (input !== filterViewSearchQuery) setFilterViewSearchQuery(input)
  }, [input, filterViewSearchQuery])

  /** 防抖 300ms：以 filterViewSearchQuery 为唯一真源提交到 committed（过滤条件）。 */
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const next = filterViewSearchQuery.trim()
    if (useFilesSearch.getState().committed === next) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      useFilesSearch.getState().commit(next)
    }, 300)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [filterViewSearchQuery])

  /** 接过滤视图 onChange：查询值 → filterViewSearchQuery → committed（过滤条件）。 */
  const onFilterViewSearchChange = (v: string) => {
    setFilterViewSearchQuery(v)
    setInput(v) // 与 store.input 同步，保证 clear / 外部读者口径一致
  }

  /**
   * 清除钮 = **清空全部筛选**（关键词 + 标签 + 内容类型 + 收藏）。
   *
   * 这是本视图唯一的清除入口：只要有任何筛选，X 就存在；不存在「清了一半」的中间态。
   */
  const onClearAll = () => {
    setFilterViewSearchQuery('')
    clear()
    clearAllFilters?.()
  }

  /** 切离只清本框的高频输入；chips 归面板推送 effect 单一出口（BUG-1392）。 */
  useEffect(
    () => () => {
      useFilesSearch.getState().clear()
    },
    [],
  )

  const shown = chips.slice(0, MAX_VISIBLE_CHIPS)
  const hidden = chips.length - shown.length

  /**
   * BUG-1334：输入框为空时按 Backspace（←）删除**最后一枚**筛选标签，逐次退格逐个删。
   * 只在 `value` 为空时接管 —— 有文字时退格是删字，不抢。
   * chips 顺序 = 面板推送顺序（tag → type → watermark → favorites），
   * 故「前面的标签」= 末枚可见筛选，删它即回到上一个筛选态。
   */
  const onSearchKeyDown: KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (e.key !== 'Backspace') return
    if (filterViewSearchQuery.length > 0) return
    if (chips.length === 0) return
    e.preventDefault()
    const last = chips[chips.length - 1]
    removeChip?.(last.key)
  }

  return (
    <div className="col-start-2 flex min-w-0 items-center justify-center">
      <TokenSearchInput
        value={filterViewSearchQuery}
        onChange={onFilterViewSearchChange}
        onClear={onClearAll}
        /* 有筛选（哪怕没有搜索词）就必须有清除入口，BUG-1028。 */
        showClear={chips.length > 0}
        clearLabel={t('media.clearFilter')}
        /*
         * BUG-1129：placeholder 只提示「这里还没内容」。点击标签筛选后 chip 已显示，
         * 若仍留「搜索标题…」会与 chip 叠成「有五个姐姐的我搜索标题…」，且让人误判
         * 输入框处于「未输入」态。故只要有搜索词或任一筛选生效就隐藏 placeholder。
         */
        placeholder={filterViewSearchQuery.trim() || chips.length > 0 ? '' : t('media.search')}
        aria-label={t('media.search')}
        testid="media-search-input"
        clearTestid="files-global-search-clear"
        onKeyDown={onSearchKeyDown}
        containerClassName="w-full max-w-[30rem] min-w-[15rem]"
        leftAdornment={
          <>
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
            {chips.length > 0 ? (
              <span
                className="flex min-w-0 shrink items-center gap-1"
                data-testid="files-search-chips"
              >
                {shown.map((c) => (
                  <span
                    key={c.key}
                    data-chip={c.key}
                    className="inline-flex max-w-[8.5rem] shrink items-center gap-0.5 rounded bg-accent/15 px-1.5 text-[13px] leading-[20px] text-accent"
                  >
                    <span className="min-w-0 truncate" title={c.label}>
                      {c.label}
                    </span>
                    <button
                      type="button"
                      aria-label={`${t('media.clearFilter')} ${c.label}`}
                      onClick={() => removeChip?.(c.key)}
                      data-testid={`files-filter-chip-remove-${c.key}`}
                      className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-accent/70 hover:bg-accent/20 hover:text-accent"
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
                {hidden > 0 ? (
                  <span className="shrink-0 text-[13px] text-muted">{`+${hidden}`}</span>
                ) : null}
              </span>
            ) : null}
          </>
        }
      />
    </div>
  )
})
