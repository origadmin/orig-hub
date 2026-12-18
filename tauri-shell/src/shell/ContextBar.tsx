import { memo } from 'react'
import { ArrowLeft, History, Radar } from 'lucide-react'
import type { NavState, ViewId } from '../nav'
import { fileCategoryOf, isPluginView, pluginIdOf, seriesIdOf } from '../nav'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { ContextBarActions } from './ContextBarActions'
import { ContextBarSeriesActions } from './ContextBarSeriesActions'
import { FilesGlobalSearch } from './FilesGlobalSearch'
import type { PluginNavItem } from './pluginNav'
import { TgGlobalSearch } from '../components/TgGlobalSearch'
import { useTranslation } from '../i18n'
import { formatTgHistoryCount } from '../domains/tg/panelCapacity'
import { useStore } from '../store/useStore'
import { cn } from '../lib/utils'

/**
 * 顶部上下文栏（BUG-083）。
 *
 * 原先这一行是**固定的下载按钮组**，只在下载视图渲染，媒体库 / TG / 设置下整行空白
 * （`h-12 shrink-0` 有高度无用途）。现在改成随视图变化：
 *   - 下载类视图 → 右槽给连接灯（BUG-164，此前半数视图三角落缺一）+ 聚合速度 + 下载操作；
 *   - 文件域视图 → 右槽给**库级动作组**（BUG-317 四件套①+② / 任务 #9：
 *     导入目录 = `page-primary-action`，新建剧集/导出/标签管理 = 次级）；
 *   - 其余视图   → 右槽不放状态（BUG-794 裁定：状态监控只在底栏，顶部只留按钮 / 标题 / 输入框）；
 *   - 左槽始终给当前视图标题（`page-title`，BUG-317 契约）。
 *
 * **不需要占位**：`<header>` 本身恒为 `h-12 shrink-0` 且恒定渲染，切换视图不会有高度跳动，
 * 额外占位只会多一个空 div。
 *
 * 流畅约束（AGENTS.md §5）：本组件**不订阅** `downloads`（SSE 高频），只接收低频 props
 * （`view` / `categoryFilter` / useEvent 恒定回调）。BUG-794 起顶栏不再挂载
 * `SpeedChip` / `ActiveCount`：聚合速度、进行中数量属于状态监控，唯一家是底栏
 * `<footer data-testid="statusbar">`，不在标题行再留第二份读数。
 */

/**
 * 监控频道入口（BUG-507 定案 / BUG-708 恢复）：**TG 域 root 标题右槽**，不是左栏一节。
 *
 * 这里只做「开关 + 汇总读数」：面板内容由 `TgPanel` 渲染（它持有频道与回溯状态），
 * 跨子树开关按 `tgCacheManagerOpen` 的同型做法提到 store。
 *
 * BUG-542（2026-10-29 用户报「监控频道违反标题按钮样式规则」）：原为手写 `<button>`
 * （`h-7 px-2`、收起态无底无边框）—— 违反 `buttons.md` §0-1/§3/§4。现在与同排动作组
 * 同刻度：`sm` + `subtle`（有底 + 边框），展开态用 `text-accent` 表达。
 */
const TgMonitorMenuButton = memo(function TgMonitorMenuButton() {
  const { t } = useTranslation()
  const open = useStore((s) => s.tgMonitorMenuOpen)
  const setOpen = useStore((s) => s.setTgMonitorMenuOpen)
  const setHistoryOpen = useStore((s) => s.setTgHistoryMenuOpen)
  return (
    <Button
      type="button"
      data-testid="tg-monitor-menu"
      aria-expanded={open}
      aria-controls="tg-monitor-list"
      title={t('tg.monitorMenuHint')}
      onClick={() => {
        setOpen(!open)
        setHistoryOpen(false)
      }}
      variant={TONE_VARIANT.subtle}
      size="sm"
      className={cn('shrink-0 gap-1.5', open && 'text-accent')}
    >
      <Radar className="h-3.5 w-3.5" aria-hidden="true" />
      {t('tg.navMonitor')}
    </Button>
  )
})

/**
 * 收集规则历史入口（BUG-866 衍生 / 用户 2026-11-10：收集规则完成后要有历史列表、
 * 可重新监听，入口放右上角）。
 *
 * 与 `TgMonitorMenuButton` 同刻度（`sm` + `subtle`），并列排在监控按钮右侧。
 * 计数徽标 = 已完成（doneAt>0）的收集规则数；为 0 时也显示按钮（点开是空态提示），
 * 不隐藏入口（隐藏等于把「有没有历史」的可见性也吞了）。面板内容由 `TgPanel`
 * 用 `tgHistoryMenuOpen` 控制、portal 到 body 渲染。
 */
const TgHistoryMenuButton = memo(function TgHistoryMenuButton() {
  const { t } = useTranslation()
  const open = useStore((s) => s.tgHistoryMenuOpen)
  const setOpen = useStore((s) => s.setTgHistoryMenuOpen)
  const setMonitorOpen = useStore((s) => s.setTgMonitorMenuOpen)
  const doneCount = useStore((s) => s.tgDoneFilterCount)
  return (
    <Button
      type="button"
      data-testid="tg-history-menu"
      aria-expanded={open}
      aria-controls="tg-history-list"
      title={t('tg.historyRuleHint')}
      onClick={() => {
        setOpen(!open)
        setMonitorOpen(false)
      }}
      variant={TONE_VARIANT.subtle}
      size="sm"
      className={cn('relative shrink-0 gap-1.5', open && 'text-accent')}
    >
      <History className="h-3.5 w-3.5" aria-hidden="true" />
      {t('tg.historyRule')}
      {doneCount > 0 ? (
        <span
          className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white"
          data-testid="tg-history-count"
          data-exact={doneCount}
          title={String(doneCount)}
        >
          {formatTgHistoryCount(doneCount)}
        </span>
      ) : null}
    </Button>
  )
})

/** 上下文栏形态：下载类视图给操作组，媒体库 / 剧集各自给本域动作，其余给全局态 */
export type ContextKind = 'download' | 'files' | 'series' | 'status'

/** 稳定回调（由 `useEvent` 产出，引用恒定；禁止内联箭头 —— AGENTS.md §5） */
export type OnAction = () => void

export interface ContextBarProps {
  /** 全局导航状态（MainLayout 单一真源，低频） */
  nav: NavState
  /** 插件导航项（BUG-1135：插件页标题真源，MainLayout 从 usePluginNavItems 取得后下传） */
  pluginNav: PluginNavItem[]
  onNewDownload: OnAction
  onPauseAll: OnAction
  onResumeAll: OnAction
  onClearCompleted: OnAction
}

/**
 * 视图 → 形态（唯一真源，禁止在 JSX 里散写三元）。
 *
 * BUG-700（用户 2026-11-02 第 9 条「顶栏问题没有修复」）：**改成逐域一张表，
 * 不再有任何继承**。旧实现是 `if (view === 'files' || view === 'series') return 'files'`
 * —— 剧集域把媒体库那一整套（导入目录 / 新建剧集 / 导出 / 标签管理）**整组继承**过来，
 * 于是「标签管理属于媒体库」这条判断在代码里没有落点，只能靠读注释猜（BUG-681 C3）。
 *
 * 现在的表（与 `docs/standards/context-actions.md` §2 逐行对应，改一处必须两边一起改）：
 *
 * | 域 | 右槽动作 | 受体 |
 * | --- | --- | --- |
 * | `download` | 新建下载 / 全部暂停 / 全部开始 / （已完成）清空 | 下载任务 |
 * | `files`（文件管理） | **无**（2026-11-10 用户裁定「完全清理」） | —— |
 * | `series`（媒体库） | 导入目录（主）/ 新建剧集 / 导出 / 标签管理 / 重复内容清理 | 库内条目与剧集集合 |
 * | `tg` | **监控频道**（`tg-monitor-menu`，域内右上角） | 订阅关系上的那个布尔 |
 * | `share` / `settings` | 无（BUG-794：不放状态） | —— |
 *
 * ## BUG-708：`tg-monitor-menu` **留在 TG 域右上角**，不要搬进左栏
 *
 * `fd531fb`（BUG-700）把监控入口搬进了 `TgPanel` 左栏第三节，**撤掉了 BUG-507 的定案**。
 * 用户 2026-11-02 22:38 复报：「监控频道 又出现回退. 右上角(✅), 现在又回退到次栏列表了」。
 *
 * 定案（2026-10-29 用户裁定「监控可以放右上角最root标题」「次TAB可以留2个」）：
 * 监控本质是「订阅关系上的一个布尔」的**汇总**，不是导航对象 —— 它没有自己的内容形态，
 * 点进去看的还是频道。做成与导航并列的第三节，结果是同一批频道实体在左栏出现两次，
 * 192px 宽里挤到标题全截断。所以：**入口在域内 root 标题右槽，面板 portal 到 body**。
 *
 * 「全局域不挂模块私有动作」与这条不冲突：这里限定 `view === 'tg'`，
 * 只有 TG 域自己看得到，不是任何域都能开一个 TG 面板。
 */
export function resolveContextKind(view: ViewId): ContextKind {
  if (view === 'download') return 'download'
  if (view === 'files') return 'files'
  if (view === 'series') return 'series'
  return 'status'
}

/** 视图 → 标题 i18n key（七项一级域；剧集 2026-10-30 独立成域、格式转换 2026-11-03 入插件组） */
export const TITLE_KEY: Record<ViewId, string> = {
  files: 'nav.all',
  download: 'nav.download',
  series: 'nav.library',
  tg: 'nav.tg',
  transcode: 'nav.transcode',
  share: 'nav.share',
  settings: 'nav.settings',
}

interface ViewTitleProps {
  nav: NavState
  pluginNav: PluginNavItem[]
}

/** 左槽：域标题 + 树选择副标题（对应 prototype `renderCtx()` 的 `ctx-sub`）。 */
export const ViewTitle = memo(function ViewTitle({ nav, pluginNav }: ViewTitleProps) {
  const { t } = useTranslation()
  const { view, fmode, smode, dlFilter } = nav
  /**
   * BUG-409：剧集下钻时的面包屑尾节（剧名）。
   *
   * 用户 2026-10-23：「进入内容详情页后，标题区域只显示『文件管理』，缺少
   * 『剧集 → 内容』的层级表达」。实测根因：下钻把 `fmode` 换成 `series:<id>`，
   * 而本函数只认 `cat:*` 与 `lib-series` ⇒ **副标题整个消失**，比剧集墙上还少一级。
   *
   * 尾节由 `MediaLibraryPanel` 写进 store（剧名只有它知道），这里只读。
   */
  const crumb = useStore((s) => s.filesCrumb)
  /**
   * BUG-576：剧集下钻态的「返回」在**页面标题行最左侧**（用户 2026-10-30 裁定
   * 「返回按钮位置不正确,标题最左侧,并使用标题按钮标准」；即 2026-10-29 提案 1 的
   * 正确落位——标题指本栏，不是详情卡）。样式 = `buttons.md` §1.1 标题行动作组
   * 标准形态：共享 `Button`、`sm`（h-8）、`subtle`（有底有框，BUG-542 同款）、
   * 文案「返回」（2 字 ≤4 ✓）、与标题间距 12px（`gap-3`）。动作体经
   * `filesActions.backFromSeries` 注册表接线（MediaLibraryPanel 持有下钻状态）；
   * 面板卸载即注销 ⇒ 按钮不渲染（不呈现死按钮）。testid 沿用 `series-back`
   * （既有验收脚本以它作「在详情页」标记与退出入口，动作语义不变）。
   */
  const filesActions = useStore((s) => s.filesActions)
  // 剧集下钻的判据 2026-10-30 起归剧集域：坐标在 `smode` 里，判别走 nav 单一真源。
  const isSeriesDrill = view === 'series' && seriesIdOf(smode) !== null

  /**
   * BUG-1135：标题唯一落点 = 工具栏左槽，**插件视图不例外**。
   *
   * 旧实现 `isPluginView(view) ? null : (...)` 把插件标题让给 `PluginPage`/`TemplateRenderer`
   * 画到内容区（两处重复），工具栏左槽反而空白 —— 在线流入库页截图即此违规。
   * 文案真源 = `pluginNav`（`usePluginNavItems` 从 `/api/config` 读出的注册表 label，与侧栏同源），
   * 不新增 any 逐插件分支、不新增第二套标题数据。加载竞态下 label 暂缺时退回 pluginId，
   * 保证标题位恒有值（不渲染空标题 span）。
   */
  const isPlugin = isPluginView(view)
  const pluginId = isPlugin ? pluginIdOf(view) : null
  const viewTitle = isPlugin
    ? pluginNav.find((p) => p.id === pluginId)?.label || pluginId || ''
    : t(TITLE_KEY[view])

  // 副标题层级（BUG-404 / BUG-517）：整体最多「视图标题 › 副标题」两级副标题，
  // 即面包屑恒为 3 个固定位 —— 文件管理 › 剧集 › 标题。下钻到剧集时固定为
  // 「剧集 › {清洗后剧名}」，`crumb` 作为单一 token；
  // **绝不在 crumb 内部再按 `›` 拆出更多级**（此前 `剧名 › 集名` 链式拼接导致 4 级
  // 面包屑、且原始标题里的绝对禁止内容直接外露，BUG-517）。
  const parts: string[] = []
  if (view === 'files') {
    // 文件域只剩分类视角（全部 / cat:<kind>）：剧集墙与剧集下钻已随剧集独立成域移出，
    // 这里不留 `lib-series` 的分支空壳（2026-10-30 B 方案）。
    const cat = fileCategoryOf(fmode)
    if (cat) parts.push(t(`files.cat.${cat}`))
  } else if (view === 'series') {
    /*
     * 剧集域（2026-10-30 B 方案）：视图标题本身已是「剧集」（TITLE_KEY），
     * 故剧集墙不再追加「剧集」这一级（否则渲染成「剧集 › 剧集」）。
     * 下钻时给尾节剧名：标题行读作「剧集 › {清洗后剧名}」。
     * 缺剧名时只显示「剧集」—— 缺就少一级，不拿占位符冒充已知（BUG-409）。
     */
    if (seriesIdOf(smode) !== null && crumb) parts.push(crumb) // 单一 token，已是 cleanTitle 的结果
  } else if (view === 'download' && dlFilter !== 'all') {
    parts.push(t(`download.${dlFilter}`))
  }
  return (
    <span className="flex min-w-0 items-center gap-3">
      {isSeriesDrill && filesActions?.backFromSeries ? (
        <Button
          type="button"
          variant={TONE_VARIANT.subtle}
          size="sm"
          className="shrink-0"
          onClick={filesActions.backFromSeries}
          data-testid="series-back"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {t('media.series.back')}
        </Button>
      ) : null}
      <span className="flex min-w-0 items-baseline gap-1.5">
        {/*
          BUG-1135：标题唯一真源在工具栏（toolbar-content-standard.md §3 L1）。
          插件视图不再留空：标题文案从 pluginNav 派生，与侧栏 label 同源；
          旧「插件域标题归插件页」的裁定已作废（那会让标题落到内容区，与标准正面冲突）。
        */}
        <span
          className="shrink-0 truncate text-sm font-semibold text-fg-strong"
          title={viewTitle}
          data-testid="page-title"
        >
          {viewTitle}
        </span>
        {parts.map((part, i) => {
          const last = i === parts.length - 1
          return (
            <span key={i} className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-[13px] text-muted">›</span>
              <span
                className={
                  last
                    ? 'min-w-0 truncate text-[13px] font-medium text-fg-mid'
                    : 'min-w-0 truncate text-[13px] text-muted'
                }
                data-testid="context-bar-sub"
              >
                {part}
              </span>
            </span>
          )
        })}
      </span>
    </span>
  )
})

export const ContextBar = memo(function ContextBar({
  nav,
  pluginNav,
  onNewDownload,
  onPauseAll,
  onResumeAll,
  onClearCompleted,
}: ContextBarProps) {
  const { t } = useTranslation()
  const { view } = nav
  const kind = resolveContextKind(view)

  /**
   * BUG-774：清空按钮在**整个下载视图恒渲染**（槽位固定、不可用即 disabled），
   * 不再按档位条件渲染增删 —— 条件渲染让右槽宽度随档位跳变、且只在已完成档
   * 一处出现（用户：「布局也影响全局,只有一处显示」）。对象仍是全部终态行
   * （completed | error | cancelled，`clearCompleted` 既有口径），任何档位点它
   * 效果一致，失败·已取消档不再缺席。
   */
  const showClear = view === 'download'

  /**
   * 三列网格（唯一真源，禁止在 JSX 里散写三元）。
   *
   * 常态：左右同为 `1fr` ⇒ 中槽**真正的居中**（flex 下中槽只在剩余空间里居中，
   * 实测偏左 53px）。
   *
   * **TG 域 + 窄窗的例外**（2026-10-17）：TG 视图右槽是「入库流水线」入口 +
   * 在传/待处理/已缓存 计数，实测宽 **232px**。壳 `minWidth=900` 时 `1fr` 轨道
   * 只有 166px，右槽会**向左溢出压住中槽的全局搜索框**（入口更宽时实测重叠
   * 211px）。故窄窗下把右槽改成 `auto`（按内容取宽）、标题也改成 `auto`、
   * 中槽 `minmax(0,1fr)` 让位 —— 搜索框本身是 `w-80` + `min-w-0`（可收缩），
   * 让位即自动变窄，不需要它自己写响应式。
   *
   * 断点 1100px 的来历：`1fr` 轨道 ≥ 232px 要求窗口 ≥ 232*2+320+24+192+32 ≈ 1032，
   * 取 1100 留出计数进位（三位数，+22px）的余量。宽窗下形态与改动前**逐像素一致**。
   *
   * **文件域不再需要单独的窄窗断点**（2026-11-10）：这里原本有一条
   * `view === 'files'` 的 1300px 分支，起因是 BUG-451 —— 文件域右槽曾挂
   * 库级动作组四件套（≈358px），窄窗下撑爆 `1fr` 轨道、向左压住中槽搜索框。
   * 该动作组已整体迁到媒体库域，文件域右槽**为空** ⇒ 溢出源消失，
   * 那条断点连同它的注释一起删掉（留着就是一段描述不存在现象的死规则）。
   * 回归判据仍在：`verify/verify_bug451_ctxbar_no_overlap.cjs`。
   */
  const gridCls = cn(
    'grid min-w-0 flex-1 items-center gap-3',
    view === 'tg'
      ? 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] max-[1100px]:grid-cols-[auto_minmax(0,1fr)_auto]'
      : view === 'series'
        ? /* BUG-882：媒体库域 5 颗动作常驻平铺（≈470px）。若左右仍同为 `1fr`，
             第三列在 1440 宽窗下也只有约 440px，右槽 `shrink-0` 会向左压住搜索框。
             恒用 `[auto_minmax(0,1fr)_auto]`：右槽按内容取宽，中槽搜索框 `min-w-0`
             收缩 —— 溢出由结构承担，不再靠折叠动作来回避。 */
          'grid-cols-[auto_minmax(0,1fr)_auto]'
        : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]',
  )

  return (
    <div
      className={gridCls}
      aria-label={t('ctx.barLabel')}
      data-testid="context-bar"
    >
      <ViewTitle nav={nav} pluginNav={pluginNav} />
      {/* 中槽：TG 视图的全局监控查找（BUG-100 方案 A）。
          只在 tg 视图挂载；组件内部自判可用性与自持高频输入 state，本栏不订阅。
          三列网格而非 flex：左右两列同为 `1fr`，中槽才是**真正的居中** ——
          flex 下中槽只在「标题之后到右槽之前」的剩余空间里居中，实测偏左 53px。

          文件域 items 视图同位挂 `FilesGlobalSearch`（BUG-400 用户裁定：搜索
          属标题栏）。剧集视图（lib-series）**同样挂**（BUG-728，用户 2026-11-03 第 6 条：
          「输入框应该在顶部标题栏，过滤应该分为普通文字过滤、#标签过滤」）——
          旧实现以「搜索对剧集墙无效」为由不挂，于是剧集墙只能用一个塞在内容区顶部的
          输入框筛标签名，既不在标题栏、也筛不了内容。 */}
      {view === 'tg' ? <TgGlobalSearch /> : null}
      {(view === 'files' &&
        (nav.fmode === 'cat-all' || fileCategoryOf(nav.fmode) !== null)) ||
      /* 剧集墙：`view === 'series'` 且停在 `lib-series`。下钻（`series:<id>`）不挂 ——
         详情页的过滤对象是分集，不是剧集标题/标签，同一个框在详情页上恒无效。 */
      (view === 'series' && nav.smode === 'lib-series') ? (
        <FilesGlobalSearch />
      ) : null}
      <div className="col-start-3 flex shrink-0 items-center justify-end gap-3">
        {kind === 'download' ? (
          <ContextBarActions
            showClear={showClear}
            onNewDownload={onNewDownload}
            onPauseAll={onPauseAll}
            onResumeAll={onResumeAll}
            onClearCompleted={onClearCompleted}
          />
        ) : kind === 'files' ? (
          /*
           * 文件域右槽 = **空**（用户 2026-11-10 第 1 条「我说的是完全清理，任何涉及
           * 其他模块的都要清理」）。
           *
           * 上一版这里还挂着「导入目录」——理由是"文件域总得有个入口"。但导入的
           * 实现是 `/api/media/scan` + `POST /api/media/items`（媒体库接口模块），
           * 产物是**库内条目**：受体属于媒体库，放在文件域就是越权（BUG-842 原文
           * 「文件管理应只调 files 接口」）。文件域自己的动作是"目录"层面的浏览/定位，
           * 不是"把内容纳管进库"。
           *
           * 所以本域不呈现任何顶栏动作 —— 不拿一个别的域的动作来填空。
           * （`page-structure-standard.md` §2 约束的是"有动作时每屏 ≤1 个主操作"，
           *  不是"每个域都必须造一个"。）
           */
          null
        ) : kind === 'series' ? (
          /* 媒体库：导入目录（主）+ 新建剧集 + 导出 + 标签管理 + 重复内容清理。 */
          <ContextBarSeriesActions />
        ) : view === 'tg' ? (
          /* BUG-708：监控入口在 TG 域**自己的**右上角（定案 BUG-507）。
             与「全局域不挂模块动作」不冲突 —— 这里限定 `view === 'tg'`。
             BUG-794：右槽只放按钮；聚合速度 / 进行中数量等状态监控归底栏，
             不再在标题行渲染第二份读数。 */
          <>
            <TgMonitorMenuButton />
            <TgHistoryMenuButton />
          </>
        ) : null}
      </div>
    </div>
  )
})
