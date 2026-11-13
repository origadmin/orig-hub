/**
 * 标签的唯一展示原语：`#名称`。
 *
 * 为什么必须收敛成一个组件：标签此前在 5 个地方各画一遍彩色胶囊
 * （卡片 / 剧集 Hero / 剧集卡 / 侧栏筛选 / 标签管理），每一处都自己拿
 * 标签自带的色值拼半透明底色 —— 样式一旦要改就得改 5 遍，漏一处就是两套视觉。
 * 现在这 5 处只认这一个组件，改样式只改这里。
 *
 * 2026-11-13 用户裁定（BUG-963）：
 *  - **可点击过滤**：传入 `onClick` 即渲染为可点击按钮，点击走调用点决定的过滤目标
 *    （媒体库卡片点击标签 ⇒ 按该标签筛选，基础需求）。
 *  - **不再单色**：每个标签按名称 hash 取一个稳定的色相，暗色主题下用低饱和底色 +
 *    高亮文字，兼顾「一眼区分」与可读性。此前「标签不再有颜色语义」是 BUG-259 的简化，
 *    用户明确反对单色，此处恢复多色（色相由名称决定、稳定可复现，不依赖后端色值）。
 */
function tagHue(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  return h
}

export function TagToken(props: {
  /** 标签名（不含 `#`，`#` 由本组件统一渲染） */
  name: string
  /** 追加类，放在最后 —— 调用点可覆盖尺寸 / 外边距 */
  className?: string
  /** 选中态：实心强调底，用于「已选」的标签 */
  active?: boolean
  /** 点击过滤（2026-11-13）：传入即渲染为可点击按钮，调用点决定过滤目标。 */
  onClick?: (name: string) => void
}) {
  const { name, className = '', active = false, onClick } = props
  const hue = tagHue(name)
  const style =
    onClick && !active
      ? {
          backgroundColor: `hsl(${hue} 38% 22%)`,
          color: `hsl(${hue} 72% 80%)`,
          borderColor: `hsl(${hue} 45% 36%)`,
        }
      : undefined
  const cls = [
    'inline-flex max-w-full items-baseline gap-px whitespace-nowrap rounded border px-1.5 text-[11px]',
    onClick ? 'cursor-pointer transition-[filter,background-color] hover:brightness-125' : '',
    active ? 'border-accent bg-accent text-white' : 'border-transparent',
    className,
  ].join(' ')
  const inner = (
    <>
      <span className={active ? 'text-white/70' : 'opacity-70'}>#</span>
      <span className="truncate">{name}</span>
    </>
  )
  if (onClick) {
    return (
      <button type="button" className={cls} style={style} onClick={() => onClick(name)} title={`#${name}`}>
        {inner}
      </button>
    )
  }
  return <span className={cls}>{inner}</span>
}
