import { useEffect, useState } from 'react'
import { Film, Image as ImageIcon, FileQuestion } from 'lucide-react'

/**
 * 封面图：在 `coverFit(kind)` 的基础上，**再按源图实际方向兜底**。
 *
 * 为什么不能只信 `kind`：`coverFit` 的语义是「图片是内容本身 → 不裁」，
 * 它判的是**内容类型**，不是**图片形状**。但同一张图在数据上可以是竖版 ——
 * TG 原档的截帧 / 竖版视频封面实测为 `480×853`（比值 0.563）。此时
 * `kind === 'video'` 会让容器套上 `object-cover`，在 16:9 横幅里把竖版图
 * 横切得只剩躯干（约裁掉 68% 高度）—— 正是设计 §3.1.1 明令禁止的
 * 「竖版图 + 横幅容器 + object-cover」组合。
 *
 * `coverKind` 只表达「这个条目能不能直接当图片用」（video 需先抽帧，
 * 见 `media.rs` 的 `cover_kind` 注释），**不携带宽高比信息** —— 不能拿它
 * 推断方向。唯一可靠的判据是图片加载后的 `naturalWidth` / `naturalHeight`。
 *
 * 兜底是**单向**的：只在「源图竖版 + 当前判定要裁」时改判 `contain`。
 * 横版图照常走 `coverFit` 的结果，不改变既有观感。
 *
 * BUG-1243（用户 2026-12-03「坏图没有保底回退，全是错图 ICON」）：
 * 加载失败**不得**把浏览器破图图标裸露给用户。这里内置一层占位 ——
 * 统一底色 + 按内容类型给图标（图片/视频/未知），视觉上仍是「一个格子」，
 * 不是「一张裂开的图」。`src` 变化时自动重置失败态，因此外部「缩略图 404
 * 回落原图」的既有链路照常生效：外部换 src → 重置 → 重试；再失败才落占位。
 */
export function CoverImage(props: {
  src: string
  alt?: string
  /** 内容类型（photo/video/audio/file），决定基准判定与失败图标 */
  kind?: string | null
  /** `coverFit(kind)` 的结果，由调用方算好传入 —— 保证基准判定单点不变 */
  fit: string
  className?: string
  /** 透传 onError（如缩略图端点 404 回落原图） */
  onError?: (e: React.SyntheticEvent<HTMLImageElement>) => void
}) {
  const { src, alt = '', kind, fit, className = '', onError } = props
  /** 源图是否竖版（仅在加载完成后可知） */
  const [portrait, setPortrait] = useState(false)
  /** 加载失败：渲染占位，不裸露破图图标 */
  const [broken, setBroken] = useState(false)

  // 换源即重置：外部「404 回落原图」改 src 后必须重新尝试，否则永远停在占位。
  useEffect(() => {
    setBroken(false)
    setPortrait(false)
  }, [src])

  /*
   * 竖版兜底**必须替换** `fit`，不能追加。
   *
   * 曾经的写法是 `${fit} ${portrait ? 'object-contain' : ''}` —— 改判后类名里
   * **同时**存在 `object-cover` 与 `object-contain`，而 Tailwind 样式表里
   * `object-cover` 的声明次序在后，于是 css 层面的胜者恒是 `object-cover`：
   * 类名看着改了，`getComputedStyle().objectFit` 仍是 'cover'，竖版图照样被横切
   * （实测 series 101 封面 480×853 渲染 `object-fit: cover`，R-C 恒 FAIL）。
   * 两个互斥的 `object-*` 类绝不能并存 —— 这里按判定**择一**输出。
   */
  const resolvedFit = portrait ? 'object-contain' : fit

  if (broken) {
    const Icon = kind === 'video' ? Film : kind === 'photo' ? ImageIcon : FileQuestion
    return (
      <span
        className={`flex items-center justify-center bg-surface-2 text-muted/50 ${className}`}
        data-testid="cover-image-fallback"
        data-kind={kind ?? ''}
        role="img"
        aria-label={alt}
        title={alt}
      >
        <Icon className="h-6 w-6" />
      </span>
    )
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={(e) => {
        // 先让外部处理（例如把 /thumb 换成 /raw）；再落本地占位。
        // 外部若改了 src，上面的 effect 会把 broken 复位并重试。
        onError?.(e)
        setBroken(true)
      }}
      onLoad={(e) => {
        const el = e.currentTarget
        // 只在「竖版 且 当前会裁」时改判：横版与本就 contain 的图不受影响
        if (el.naturalHeight > el.naturalWidth && fit === 'object-cover') setPortrait(true)
      }}
      className={`${className} ${resolvedFit}`.trim()}
    />
  )
}
