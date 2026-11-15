import { create } from 'zustand'

/**
 * 文件域搜索 / 筛选的状态（BUG-400：搜索框从面板工具条上移到顶部上下文栏）。
 *
 * 与 `tgSearch.ts` 同构（BUG-100 同一模式）：搜索框渲染在 `ContextBar`
 * （`MainLayout` 子树），过滤消费在 `MediaLibraryPanel` —— 两者不在同一棵
 * 子树里，只能靠共享状态传值。
 *
 * 拆 `input` / `committed` 两个字段的理由同 tgSearch：`input` 是高频值
 * （每次按键变化），只有搜索框叶子订阅；`committed` 防抖后才写入，
 * 只有面板订阅（驱动 `loadItems` 的 `q=`）。
 *
 * **chips（BUG-1028）**：筛选态真源在面板（标签 / 内容类型 / 收藏），搜索框
 * 只订阅 `committed`，于是「点了标签、列表被筛了、输入框毫无体现」。
 * 面板把当前筛选推成 chips 进来，搜索框渲染它们、并把每一枚的「移除」与
 * 「全部清除」委托回面板 —— 单向数据流不变，只是把**可见性**补上。
 * 清除入口因此收敛到输入框自己的 X，不再需要工具条上那颗独立按钮。
 */

export interface FilterChip {
  /** 与面板筛选维度一一对应的稳定键：`tag` / `type` / `favorites`。 */
  key: string
  /** 给人看的一枚字（`#标签名` / `视频` / `收藏`）。 */
  label: string
}

interface FilesSearchState {
  /** 输入框原文（高频，仅搜索框叶子订阅） */
  input: string
  /** 已提交关键词（防抖后写入；面板只订阅这个） */
  committed: string
  /** 面板当前生效的非关键词筛选（低频，搜索框与面板都订阅） */
  chips: FilterChip[]
  /** 移除单枚筛选（由面板注册；`null` = 当前没有面板挂载）。 */
  removeChip: ((key: string) => void) | null
  /** 清除**全部**筛选（含标签 / 类型 / 收藏 / 关键词），由面板注册。 */
  clearAllFilters: (() => void) | null
  setInput: (v: string) => void
  /** 提交关键词（等值短路：不变则不通知订阅者） */
  commit: (v: string) => void
  /** 面板推送筛选快照 + 两个回调用（面板卸载时传空数组清掉）。 */
  setChips: (
    chips: FilterChip[],
    handlers?: { removeChip: (key: string) => void; clearAllFilters: () => void } | null,
  ) => void
  /** 清空（切离 items 视图 / 点清除 / 面板「清除筛选」） */
  clear: () => void
}

export const useFilesSearch = create<FilesSearchState>((set) => ({
  input: '',
  committed: '',
  chips: [],
  removeChip: null,
  clearAllFilters: null,
  setInput: (v) => set({ input: v }),
  commit: (v) => set((s) => (s.committed === v ? s : { committed: v })),
  setChips: (chips, handlers) =>
    set({
      chips,
      removeChip: handlers?.removeChip ?? null,
      clearAllFilters: handlers?.clearAllFilters ?? null,
    }),
  clear: () => set({ input: '', committed: '' }),
}))
