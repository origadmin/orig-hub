/**
 * 标签的唯一展示原语：`#名称`。
 *
 * 为什么必须收敛成一个组件：标签此前在 5 个地方各画一遍彩色胶囊
 * （卡片 / 剧集 Hero / 剧集卡 / 侧栏筛选 / 标签管理），每一处都自己拿
 * 标签自带的色值拼半透明底色 —— 样式一旦要改就得改 5 遍，漏一处就是两套视觉。
 * 现在这 5 处只认这一个组件，改样式只改这里。
 *
 * 2026-11-13 用户裁定（BUG-963 修正）：
 *  - **纯文字**：标签一律为 `#名称` 纯文本（暗色 `text-muted`、选中态 `bg-accent`），
 *    不接受任何按名称生成的彩色底 / 边框 —— 与主题不搭，用户明确否决。
 *  - **可点击过滤**（保留）：传入 `onClick` 即渲染为可点击按钮，点击走调用点决定的
 *    过滤目标（媒体库卡片点击标签 ⇒ 按该标签筛选，基础需求）；可点击态仅加
 *    `cursor-pointer` + hover 下划线，不加边框 / 背景。
 */
export function TagToken(props: {
  /** 标签名（不含 `#`，`#` 由本组件统一渲染） */
  name: string
  /** 追加类，放在最后 —— 调用点可覆盖尺寸 / 外边距 */
  className?: string
  /** 选中态：实心强调底，用于「已选」的标签（过滤筛选） */
  active?: boolean
  /** 点击过滤（2026-11-13）：传入即渲染为可点击按钮，调用点决定过滤目标。 */
  onClick?: (name: string) => void
}) {
  const { name, className = '', active = false, onClick } = props
  const cls = [
    'inline-flex max-w-full items-baseline gap-px whitespace-nowrap rounded px-1.5 text-[11px]',
    onClick ? 'cursor-pointer transition-opacity hover:opacity-70' : '',
    active ? 'bg-accent text-white' : 'text-muted',
    className,
  ].join(' ')
  const inner = (
    <>
      <span className={active ? 'text-white/70' : 'text-accent/80'}>#</span>
      <span className="truncate">{name}</span>
    </>
  )
  if (onClick) {
    return (
      <button
        type="button"
        className={cls}
        onClick={() => onClick(name)}
        title={`#${name}`}
        /* 可点击的标签才算筛选入口；验收要能稳定点到它（BUG-394 禁模糊文本定位）。 */
        data-testid="tag-token"
        data-tag-token="1"
      >
        {inner}
      </button>
    )
  }
  /* BUG-1368：`data-tag-token` 让标签溢出测量只认标签 chip，不把「+N」按钮算进去。 */
  return <span className={cls} data-tag-token="1">{inner}</span>
}
