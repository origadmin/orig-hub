import { MediaLibraryPanel } from '../../components/MediaLibraryPanel'
import type { NavState, PanelMode, SidebarCounts } from '../../nav'

/**
 * 剧集域容器（2026-10-30 用户裁定 B 方案）。
 *
 * 出处与裁定原文见 `docs/design/architecture/series-module-boundary.md`：
 * 用户提出「剧集功能我在考虑是否需要独立出来。因为他属于单独的功能脱离于文件管理，
 * 属于带信息和图片加视频的浏览页面」，并于 2026-10-30 裁定 **B = 独立为一级导航**，
 * 位置「文件管理 → 全部下载 → 剧集 → 采集插件 → 对外 → 设置」。
 *
 * **为什么是薄包裹而不是新面板**：剧集的数据源与字节和文件域是同一批
 * （`media_item` / 字节都在媒体库），独立的只是**导航归属**。
 * 与 `FilesPanel` 对称 —— 两域共用 `MediaLibraryPanel`，各传自己的域内选择
 * （`smode` / `fmode`），面板本体不知道自己在哪个域。
 *
 * 后续剧集专属管理动作（重命名 / 按剧归类放置 / 剧集打包 / 转码 / 播放优化）
 * 落在本容器内，不污染文件视图 —— 这是独立成域的目的，不是副产品。
 *
 * **本阶段不拆组件**：深度拆解（ContentsView / SeriesView / TagsView）
 * 属 M2（见 `module-restructure-2026-10-13` §8.1「M0 包 → M2 拆」），
 * 本文件与 FilesPanel 一样只做薄包裹，避免把导航重整与 20 个文件的导入路径
 * churn 混在同一次提交里。
 */
interface Props {
  nav: NavState
  /**
   * 落点上报 → 上报给 nav 单一真源。
   *
   * 与 FilesPanel 对称：上报值经 `isSeriesMode` 判别后由 MainLayout 分派，
   * 剧集坐标落剧集域、文件坐标落文件域（用户在剧集内点「查看文件」时反向跨域）。
   */
  onModeChange: (m: PanelMode) => void
  /**
   * 侧栏徽标的事实计数上报（同源纪律：徽标数与剧集墙是同一个数）。
   *
   * 剧集域只报 `series` / `favorites` / `tags`（真源 = 媒体库），
   * 不报文件域的 `files` / `byCategory` —— 域界限（2026-11-14 用户裁定）。
   */
  onCounts: (c: Partial<SidebarCounts>) => void
  /** 「在 TG 中查看」（BUG-305）：切到 TG 域的应用内出口 */
  onOpenTg: () => void
}

export function SeriesPanel({ nav, onModeChange, onCounts, onOpenTg }: Props) {
  return (
    <MediaLibraryPanel mode={nav.smode} onModeChange={onModeChange} onCounts={onCounts} onOpenTg={onOpenTg} />
  )
}
