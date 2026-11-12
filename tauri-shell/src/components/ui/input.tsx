import * as React from 'react'
import { cn } from '../../lib/utils'

/**
 * 规范（用户 2026-11-06 裁定）：所有输入框必须共用同一模板，**先模板再套用，
 * 禁止调用方单独配置尺寸参数**。
 *
 * 实现：基础模板锁定唯一尺寸（`h-8` / `text-sm` / 统一边框圆角内边距），调用方
 * 传入的 `h-*` / `text-*` 尺寸类**一律剥离**，不允许覆盖——谁传都长一样。
 * 仅保留语义/布局类（`w-*` / `mt-*` / `pr-*` 等）由调用方决定。
 */
function stripSizing(cls?: string): string {
  if (!cls) return ''
  return cls
    .split(/\s+/)
    .filter(
      (t) =>
        // `h-8` 与 `h-[22px]` 都是尺寸，必须一起剥 —— 只剥前者等于给任意值留后门，
        // 这正是 BUG-927 前几轮「调用方改了 class 但肉眼没变」的原因之一。
        !/^h-(\d|\[)/.test(t) &&
        // 字号同理：`text-[12px]` 曾长期绕过模板（stripSizing 只认 text-xs|sm|…）。
        !/^text-(\[|xs$|sm$|base$|lg$|xl$|2xl$|3xl$)/.test(t),
    )
    .join(' ')
}

/**
 * ★ BUG-927（用户 2026-11-11：「季号的自定义输入框大小问题提出很多遍了，仍然错误。
 * 上面的 EP 的大小为什么是正常的?」）
 *
 * 根因在**模板本身**：`stripSizing` 会把调用方传的 `h-6` 静默剥掉，于是
 * `className="h-6 w-16 text-[12px]"` 实际长成 `h-8 px-3 text-sm`——调用方以为改小了、
 * 其实一点没变。只要修法仍是「调用方传 h-*」，这个缺陷就会一直复发。
 *
 * 因此把「小尺寸」做成**模板自己的变体**，并且与顺序区 `EP n` 徽标**共用同一串盒模型类**
 * （`INLINE_CONTROL_GEOMETRY`）：两处各自手写一遍必然漂移（上一版输入框 22px、徽标 19px，
 * 用户一眼就看出「上面的 EP 正常，下面的季号不对」）。共用常量 ⇒ 尺寸只有一个出口。
 *
 * 为什么高度必须是**显式值**而不是靠 `py` + `line-height` 自然撑出来：
 * 同一串 `px-1.5 py-0.5 text-[11px] leading-none` 下 CDP 实测
 * `<input>` = 19px、`<button>` = 17px —— Blink 给文本输入框的内部行盒留了 2px，
 * 与按钮不是同一套算法。钉成同一个 `h-[19px]`（且 `py-0`）才可能逐像素相等。
 */
export const INLINE_CONTROL_GEOMETRY =
  'h-[19px] rounded border px-1.5 py-0 font-mono text-[11px] leading-none tabular-nums'

/**
 * ★ BUG-955（用户 2026-11-13：「上下调整按钮样式不统一.这个连框都不统一了.
 * 没有统一样式模板吗? 所有组件必须出自统一模板」）
 *
 * 原生 number spinner（WebView2 hover/聚焦时挤进框内的上下箭头）是**模板层缺陷**，
 * 不是调用方缺陷：只要 `type="number"` 存在，裸 input 和模板 Input 都会长箭头。
 * 修法做在模板唯一出口——所有经模板渲染的输入框一律抑制原生 spinner
 * （`appearance: textfield` + 去掉 WebKit 内外箭头），调用方无需、也不允许各自处理。
 * 调用方要步进按钮属于**新组件**（带样式的 stepper），不属于裸 spinner。
 */
const NO_NATIVE_SPINNER =
  '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'

function variantClass(variant: 'sm' | 'inline'): string {
  if (variant === 'inline') {
    // 宽度不给 `w-full`（调用方给 `w-10` 这类布局类，两者同属性会互相打架）。
    return `${INLINE_CONTROL_GEOMETRY} border-border-subtle bg-surface`
  }
  return 'flex w-full h-8 px-3 py-1 text-sm'
}

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement> & {
    /**
     * 裸输入（BUG-860）：不画边框/底色/内边距，只保留文字样式。
     *
     * 用于**复合字段**（搜索框 = 容器画一个框 + 左图标 + 内层输入 + 清除按钮）：
     * 容器的可见框与模板 Input 自带的框会叠成「框里套框」（CDP 实测内层比外层
     * 上下各内缩 1px、两层底色不通透）。复合字段的唯一可见框归容器所有，
     * 内层必须裸 —— 这是模板的合法变体，不是调用方临时改样式。
     */
    bare?: boolean
    /**
     * 尺寸变体（默认 `sm` = 标准表单输入 32px）。
     *
     * `inline`：行内小尺寸（22px、11px 等宽数字），用于嵌在读数/徽标同一行的数字输入
     * （季号、行内集号）。**只有这两个值**：让「随手写个 h-5」在类型层不可表达。
     */
    variant?: 'sm' | 'inline'
  }
>(({ className, bare, variant = 'sm', ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      // 圆角也必须跟着分支走（不能留在基类里）：Tailwind 的 `rounded-md` 与
      // `rounded-none` 属于同一属性、CSS 里的先后由主题顺序决定而不是 class 书写
      // 顺序，两个都写的时候 `rounded-md` 恒胜 ⇒ 裸变体会静默留下 12px 圆角
      // （BUG-860 验收 A 段实测 radius=12 才发现的）。
      'text-fg-strong placeholder:text-muted disabled:opacity-50 transition-colors',
      NO_NATIVE_SPINNER,
      variantClass(variant),
      bare
        ? 'rounded-none border-0 bg-transparent px-0 py-0 focus-visible:outline-none'
        : 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
      stripSizing(className),
    )}
    {...props}
  />
))
Input.displayName = 'Input'
