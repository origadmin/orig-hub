/**
 * 选择条 + 行选择框：**全仓唯一标准形态**（BUG-393）。
 *
 * 为什么抽这一个组件：此前「选中之后的那条栏」每个域各写一份 ——
 * 剧集墙是底部居中的胶囊条（`items-selection-bar`，`rounded-full` +
 * `bg-surface/95 backdrop-blur`），下载域是顶部的方块条（`dl-batch-bar`，
 * `rounded-lg bg-accent/5`），文案与按钮尺寸也各不相同（`text-[11px]` vs
 * `text-sm`、`h-7 px-2` vs `size="sm"`）。用户 2026-10-23 裁定：
 * 「全部下载的选择又出现了样式不一致情况，应该和剧集一样，样式就应该统一」。
 *
 * 标准形态（与剧集墙逐项对齐，见 `docs/standards/style.md` §选择条）：
 *   - 位置：**右栏内容区**底部居中浮层（`absolute bottom-4 left-1/2 -translate-x-1/2`）；
 *     定位锚点由调用方提供（下载域 = `PageTemplate` 根，剧集墙/items =
 *     `MediaLibraryPanel` 主区），不是整个视口 —— BUG-1367 用户裁定「是右栏正下方，
 *     不是 APP 正下方」。`fixed` 视口居中会横跨左导航、压住状态栏，正是被推翻的形态。
 *   - 容器：`w-max max-w-[calc(100%-2rem)] rounded-3xl border border-accent/40 bg-surface/95 shadow-lg backdrop-blur-md`；
 *     BUG-1404：`left-1/2` + `width:auto` 的绝对定位 shrink-to-fit 只给包含块 50% 可用宽度，
 *     760px 右栏下会把 9 个控件挤成两行（第二行只剩 2 个按钮）；显式 `w-max` 按内容取宽 +
 *     `max-w` 留边，正常右栏宽恒单行，窄容器才换行。
 *     BUG-1402：用有界圆角 24px（而非无界胶囊圆角）——按钮换行成两行时，无界圆角会被
 *     CSS 钳到容器高度一半（82px→41px），拉伸成椭圆端帽挤压边角按钮；24px 单行仍近胶囊、
 *     两行仍为方正圆角矩形。
 *   - 计数：`countLabel` 语义文案（`text-[11px] font-medium text-fg-strong`）；
 *   - 按钮：`size="sm"`，`h-7 px-2 text-[11px]`（次要动作 `variant="ghost"`）。
 *
 * 计数**必须带语义文案**（BUG-406）：BUG-393 统一形态时把它渲染成裸数字「2」，
 * 用户看不懂这个孤立数字是什么（剧集合并流程里尤其突兀）。文案由调用方经
 * `countLabel` 传入 —— 各域量词不同（items「项」/ 剧集「条」/ 下载「项」），
 * 组件不猜；prop 设为必填，漏传即 TS 报错，不会静默退回裸数字。
 *
 * 只做容器与计数，**批量动作由调用方以 children 传入**（各域动作不同，
 * 塞进组件里就会长出「一批用不上的按钮」）。
 */
import type { ReactNode } from 'react'
import { Button } from './button'
import { cn } from '../../lib/utils'

export function SelectionBar({
  count,
  countLabel,
  testId,
  countTestId,
  children,
}: {
  /**
   * 已选数量。传 0 时不渲染整条（「没选东西却挂着一条栏」= 噪音）。
   * BUG-1367 起**可选**：动作条（下载域）只承载真实动作、不显示计数，调用方
   * 不传 count 即得到纯动作条；剧集墙/items 仍传 count 走原来的带计数形态。
   */
  count?: number
  /**
   * 计数节点的语义文案（如「已选 2 项」），由调用方用 i18n 生成。
   * 只在传了 count 时渲染；一旦渲染就必须带语义文案，绝不退回裸数字（BUG-406）。
   */
  countLabel?: string
  /** 容器 testid（各域沿用既有契约，避免打断验收脚本） */
  testId: string
  countTestId?: string
  children?: ReactNode
}) {
  if (count === 0) return null
  return (
    <div
      data-testid={testId}
      /* BUG-1367：`absolute` 相对调用方的 right-column 内容区锚点（`relative`），
         不再 `fixed` 到整个视口。BUG-393 曾用 fixed 是为了「两域视口落点一致」，
         但那正是用户推翻的形态 —— 横跨左导航、压住状态栏。现在两域各有自己的
         内容区锚点（PageTemplate 根 / MediaLibraryPanel 主区），absolute 相对各自
         锚点才是「右栏正下方」；几何一致性由 verify_bug1367 的实测判据保证。 */
      /* BUG-1404：w-max + max-w 解除 left-1/2 shrink-to-fit 的 50% 宽度上限，正常右栏宽单行排列；
         BUG-1402：有界圆角 rounded-3xl（24px），窄容器折成两行时圆角不随高度膨胀成椭圆 */
      className="absolute bottom-4 left-1/2 z-40 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-3xl border border-accent/40 bg-surface/95 px-3 py-2 shadow-lg backdrop-blur-md"
    >
      {count !== undefined && countLabel ? (
        <span data-testid={countTestId} className="text-[11px] font-medium text-fg-strong">
          {countLabel}
        </span>
      ) : null}
      {children}
    </div>
  )
}

/**
 * 全选 / 全不选：**成对出现**（只有「全选」没有「全不选」= 用户勾错一条后
 * 只能逐条取消，BUG-155 后的既有纪律）。
 */
export function SelectAllButtons({
  onSelectAll,
  onSelectNone,
  allLabel,
  noneLabel,
  allTestId,
  noneTestId,
}: {
  onSelectAll: () => void
  onSelectNone: () => void
  allLabel: string
  noneLabel: string
  allTestId: string
  noneTestId: string
}) {
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 text-[11px]"
        data-testid={allTestId}
        onClick={onSelectAll}
      >
        {allLabel}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-[11px]"
        data-testid={noneTestId}
        onClick={onSelectNone}
      >
        {noneLabel}
      </Button>
    </>
  )
}

/**
 * 行级选择框：全仓唯一标准形态（BUG-393），支持 4 态（选中 / 未选 / 已下载 / 已下载+选中）。
 *
 * 4 态语义（用户 2026-10-29 裁定）：
 *   - 未选择且未下载 ⇒ 空心框（透明填充 + 边框），**无 √**；绝不用灰底方块冒充禁用/取消态
 *     （此前原生 `accent-accent` 未选中=浏览器默认浅灰方块，与禁用/取消灰不可区分，即「灰=选/没选」歧义源）。
 *   - 已选中 ⇒ accent 填充 + 白 √。
 *   - 已下载（status=completed）⇒ success(绿) 填充 + 白 √（下载完成即拥为己有，肉眼可辨）。
 *   - 已下载 + 已选中 ⇒ 绿填充 + 白 √ + accent 外环（标记「同时被选中」）。
 *
 * 判据：`checked`(选中) 与 `downloaded`(已完成) 是两个**正交维度**；√ 出现 ⇔ 任一为真。
 * `downloaded` 缺省 false ⇒ 仅做选择的场景（剧集拆分 / 入库组）仍维持 2 态、零改动。
 *
 * BUG-932 选项 B（2026-11-12 裁定：**换统一 ICON 样式**）：**边框恒一致**。
 * 旧的 `active → border-transparent` 让「已下载/已选」的填充框**没有边框**，
 * 而「未选」空框有边框 ⇒ 视频（多为已下载/在传，填充无边框）与图片（多为未选，空框有边框）
 * 看起来像两种组件（用户原话「视频选中框没有边框、图片框有边框」）。
 * 现在两种态都带 `border-border-subtle`：边框是统一外框，内部填充 + √ 图标表达状态，
 * 视频/图片不再有边界差异。
 */
export function RowCheckbox({
  checked,
  downloaded = false,
  indeterminate = false,
  onChange,
  testId,
  ariaLabel,
  disabled,
}: {
  checked: boolean
  downloaded?: boolean
  /**
   * 半选（部分选中）。原生 `<input>` 的 `indeterminate` 只能写 DOM 属性，
   * 这里作为一等受控 prop 表达 —— 「全选」框在部分选中时**必须**看起来既不是全选
   * 也不是全不选，否则它是个说谎的开关（BUG-524 ①：Sheet 全选曾是原生 input）。
   * 仅当 `!checked` 时生效（已勾满就是勾满，不是半选）。
   */
  indeterminate?: boolean
  onChange: () => void
  testId: string
  ariaLabel: string
  disabled?: boolean
}) {
  const partial = indeterminate && !checked && !downloaded
  const active = checked || downloaded || partial
  const fill = downloaded ? 'bg-success' : partial ? 'bg-accent/55' : 'bg-accent'
  const ring = downloaded && checked ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={partial ? 'mixed' : checked}
      aria-label={ariaLabel}
      disabled={disabled}
      data-testid={testId}
      data-indeterminate={partial ? '1' : '0'}
      onClick={(e) => {
        e.stopPropagation()
        onChange()
      }}
      className={cn(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors',
        // BUG-932：边框恒为 border-border-subtle（两种态统一外框），状态只由填充 + √ 图标表达
        active
          ? `${fill} border-border-subtle text-white`
          : 'border-border-subtle bg-transparent text-transparent',
        ring,
        'cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
      )}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        className={cn('h-3.5 w-3.5', active ? 'opacity-100' : 'opacity-0')}
        aria-hidden
      >
        {/* 半选用横杠而不是 √：「部分」和「全部」必须一眼可分 */}
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d={partial ? 'M4 8h8' : 'M3.5 8.5l3 3 6-6'}
        />
      </svg>
    </button>
  )
}
