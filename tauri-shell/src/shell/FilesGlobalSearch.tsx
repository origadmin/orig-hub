import { memo, useEffect, useRef, useState } from 'react'
import { useTranslation } from '../i18n'
import { useFilesSearch } from '../store/filesSearch'
import { ClearableInput } from '../components/ui/clearable-input'

/**
 * 顶部上下文栏的文件域搜索（BUG-400 / BUG-670）。
 *
 * 用户裁定：搜索属于**标题栏**，不属于内容区工具条 —— 与 TG 域
 * `TgGlobalSearch`（BUG-100）同一位置、同一形态（中槽居中搜索框）。
 *
 * 约束（与 TgGlobalSearch 同三条，违反即回归）：
 *  1. **唯一实例** —— 文件 items 视图恒为 1（挂载门控在 ContextBar：
 *     `fmode === 'cat-all' || fileCategoryOf(fmode) !== null`；剧集视图
 *     `lib-series` 不挂 —— 搜索对剧集墙无效，恒渲染但恒无效等于撒谎，BUG-131）。
 *  2. **不进 ContextBar 本体订阅** —— `input` 是高频值，只有本叶子订阅；
 *     提交给面板的只有防抖后的 `committed`（AGENTS.md §5）。
 *  3. **切离即清空** —— unmount 清 store（input+committed），关键词不跨视图遗留
 *     （与 TgGlobalSearch 同一拍板口径）。
 */
export const FilesGlobalSearch = memo(function FilesGlobalSearch() {
  const { t } = useTranslation()
  const input = useFilesSearch((s) => s.input)
  const setInput = useFilesSearch((s) => s.setInput)
  const clear = useFilesSearch((s) => s.clear)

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

  /** 外部（如面板「清除筛选」）清 store.input 时同步本地值，避免输入框残留文字。 */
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
  /** 清空：本地值 + store(input/committed) 全部归零，不留残留过滤条件。 */
  const onFilterViewSearchClear = () => {
    setFilterViewSearchQuery('')
    clear()
  }

  /** 切离 items 视图即清空（关键词不过滤视图遗留），committed 一并归零。 */
  useEffect(() => () => useFilesSearch.getState().clear(), [])

  return (
    <div className="col-start-2 flex min-w-0 items-center justify-center">
      <ClearableInput
        value={filterViewSearchQuery}
        onChange={onFilterViewSearchChange}
        onClear={onFilterViewSearchClear}
        placeholder={t('media.search')}
        ariaLabel={t('media.clearFilter')}
        testid="media-search-input"
        clearTestid="files-global-search-clear"
        containerClassName="flex h-7 w-80 min-w-0 items-center gap-2 rounded-md border border-border-subtle bg-surface-2/40 px-2"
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
      />
    </div>
  )
})
