/* BUG-691 重复 testid 裁定表（互斥分支，保留同名；机器核验见 scripts/verify_bug691_dup_testid.py）
 * - nav-files: 侧栏折叠态（仅图标按钮）/ 展开态（整行内按钮）互斥，同时只渲染一处。
 * - nav-download: 侧栏折叠态（仅图标按钮）/ 展开态（整行内按钮）互斥，同时只渲染一处。
 */
import { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'
import {
  DL_FILTERS,
  FILE_CATEGORIES,
  isNavChildActive,
  pluginViewOf,
  type DlFilter,
  type FileCategory,
  type FileMode,
  type NavState,
  type SeriesMode,
  type SettingsSection,
  type ViewId,
} from '../nav'

/**
 * 侧栏：六项一级域 + 两棵树（模块重整 M0 · BUG-298 / M0-T01）。
 *
 * **剧集于 2026-10-30 独立成第六个一级域**（用户裁定 B 方案，
 * 出处 `docs/design/architecture/series-module-boundary.md`）：此前它是文件树的第一子项
 * （`nav-child-lib-series`），现在是一级项 `nav-series`，位置在「全部下载」与
 * 「采集插件」之间；文件树里不再有剧集视图。
 *
 * 与 M0 前的最小差异（契约细节见 `nav/index.ts`）：
 *  1. `ViewId` 收六域，**下载三档与文件分类不再是顶级导航位**，而是各自树下的子项；
 *  2. TG 入口**常驻**：M0 前 `tgReady` 为 false 时整项消失 ⇒ 用户既看不到入口、
 *     也看不到引导。门控移入 TgPanel 内部空状态（M0-T05），本组件不再感知 TG 就绪态；
 *  3. chevron 两棵树各自独立展开、不互斥（原「全部文件」的 chevron 双点击区原语沿用）。
 */

interface Props {
  nav: NavState
  onNavigate: (
    view: ViewId,
    opts?: { dlFilter?: DlFilter; fmode?: FileMode; smode?: SeriesMode; section?: SettingsSection },
  ) => void
  collapsed: boolean
  onToggle: () => void
  /**
   * 侧栏计数（**按域各报各的键**，2026-11-14 域界限裁定）。
   *
   * `files` / `byCategory` 只由文件域上报（真源 `/api/files` 受管成品），
   * `series` / `favorites` / `tags` 只由媒体库域或壳层补位 —— 任何一个域都
   * 不许拿另一域的统计冒充自己的入口数字。
   *
   * `series`/`tags` 可选：壳层在媒体库域尚未挂载时也允许「暂无真源」，
   * 渲染侧按 `typeof === 'number'` 判定（无真源不渲染，0 照常渲染）。
   */
  counts: {
    /** 受管成品数（文件管理父行徽标）—— 文件域自己的数，不是媒体条目数 */
    files: number
    /** 下载中档（含 queued | idle） */
    downloading: number
    paused: number
    /** BUG-565：失败档（error | interrupted 子集视图，含入库 stalled） */
    failed: number
    /** 已完成档 */
    completed: number
    /** 剧集数（媒体库父行徽标）—— 媒体库自己的数 */
    series?: number
    tags?: number
    /**
     * 各分类子项计数（BUG-456 / BUG-999）。键 = `FILE_CATEGORIES` 的**全部六类**；
     * 六类都已有同源真源（doc/archive/other 共用 `LibraryStats.files`），
     * 不再允许「库里有数据、侧栏却缺键」。缺键只可能是老后端没下发 ⇒ 无数据可陈。
     */
    byCategory?: Record<string, number>
    /** 收藏剧集数（BUG-999）：引擎 `LibraryStats.favorites`，与收藏 TAB 同源。 */
    favorites?: number
  }
  /**
   * 注册表驱动的插件页（BUG-848 §3.4）：`id` 来自 `/api/config.plugins[]`，
   * 每项渲染成 `plugin:<id>` 一个一级项。**没有硬编码插件名** —— 新增插件前端零改动。
   */
  pluginNav?: { id: string; label: string }[]
}

const FolderIcon = (
  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75A2.25 2.25 0 014.5 4.5h3.879a2.25 2.25 0 011.59.659l1.171 1.171a2.25 2.25 0 001.59.659H19.5a2.25 2.25 0 012.25 2.25v8.25A2.25 2.25 0 0119.5 19.5H4.5A2.25 2.25 0 012.25 17.25V6.75z" />
  </svg>
)

/** 剧集域图标（2026-10-30 剧集独立成一级导航）：屏幕形态，与「文件=文件夹」区分。 */
const SeriesIcon = (
  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="m17 2-5 5-5-5" />
    <rect x="2" y="7" width="20" height="15" rx="2" />
  </svg>
)

const DownloadIcon = (
  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
  </svg>
)

const TgIcon = (
  <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
  </svg>
)

/** 格式转换插件图标（BUG-754）：双向箭头，表达「换成另一种格式」，与采集/共享区分。 */
const TranscodeIcon = (
  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" />
  </svg>
)

const ShareIcon = (  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l1-1" />
  </svg>
)

const SettingsIcon = (
  <svg className="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138-.75-.43-.99l-1.004-.828a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.28z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
  </svg>
)

const ChevronIcon = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
  </svg>
)

/** 分类子项的种类 → i18n key（缺失回退分类英文名）。 */
const CATEGORY_KEY: Record<FileCategory, string> = {
  video: 'files.cat.video',
  music: 'files.cat.music',
  image: 'files.cat.image',
  doc: 'files.cat.doc',
  archive: 'files.cat.archive',
  other: 'files.cat.other',
}

const DL_KEY: Record<Exclude<DlFilter, 'all'>, string> = {
  running: 'download.running',
  paused: 'download.paused',
  // BUG-565（用户 2026-10-29 点名 + FluxDown 参照）：独立「失败」入口。
  failed: 'download.failed',
  done: 'download.done',
}

/**
 * 文件树子项（2026-10-14 **撤回** BUG-306 / D19-⑦ 的合并）：
 *
 * - 视频（普通下载）：`nav-child-cat-video`，标签 `files.cat.video`，落点 `cat:video`
 *   → items 网格（kind=video）—— **扁平视频库**；
 *
 * 两者是**两种不同浏览方式**，必须分开：合并曾让「视频」入口落到剧集墙、
 * 混入照片剧集、且吃掉独立「剧集」入口（用户报「视频混入了图片 / 视频剧集没分开」）。
 *
 * **2026-10-30 起这里只剩分类子项**：剧集（`nav-child-lib-series`）已升级为一级项
 * `nav-series`（B 方案，出处 `docs/design/architecture/series-module-boundary.md`），
 * 与「视频」分属两个域 —— 两个入口不但分开，而且不再有父子关系。
 */

export function Sidebar({ nav, onNavigate, collapsed, onToggle, counts, pluginNav = [] }: Props) {
  const { t } = useTranslation()
  const [filesOpen, setFilesOpen] = useState(true)
  const [dlOpen, setDlOpen] = useState(true)
  // BUG-994（用户 2026-11-14）：媒体库一级项补 chevron，与文件树 / 下载树同款开合原语。
  // 旧裁定 BUG-882「单子项不值得一个开合状态」被本次用户诉求覆盖（见下方注释）。
  const [seriesOpen, setSeriesOpen] = useState(true)
  // BUG-474 / BUG-094：daemon 不可达（!known）时隐藏 TG 入口，对齐「不可达才隐藏」。
  // 注意：仅按 `known` 隐藏，known 但没起来（!running）仍常驻（M0-T05，面板内空态分流）。
  const tgService = useStore((s) => s.tgService)

  const { view, fmode, dlFilter } = nav

  /**
   * BUG-1012 复报（2026-11-15）：新增「共享」一级项后导航总高超出侧栏可视区，
   * 最后一项 / 当前激活项会卡在滚动区底边，被设置区 `border-t` 拦腰裁断，
   * 用户看到的就是「共享项显示一半、溢出显示框」。
   *
   * 处置：`nav` 保持可滚动（BUG-1012 首修已把 `overflow-hidden` 换成 `overflow-y-auto`），
   * 但只「可滚」不够 —— 必须让**当前位置**自动完整可见。每次视图 / 展开态变化，
   * 把激活行滚进视口（`block:'nearest'`：已可见时不动，不抢用户手动滚动位置）。
   * 激活行统一带 `bg-accent/15`（`rowCls` / `childCls` 同款），无需给每一行补标记。
   * 再加 `pb-2` 底部留白，滚到底时最后一项不贴着分隔线。
   */
  const navRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const navEl = navRef.current
    if (!navEl) return
    // 父行与子行可能同时点亮（如「文件管理」+ 其下分类）；取 DOM 顺序里最后一个，
    // 即最具体的那条激活项，避免把视图滚回树顶而把真正选中的子项留在视口外。
    const activeRows = navEl.querySelectorAll<HTMLElement>('[class*="bg-accent/15"]')
    activeRows.item(activeRows.length - 1)?.scrollIntoView({ block: 'nearest' })
  }, [view, fmode, dlFilter, nav.smode, collapsed, filesOpen, dlOpen, seriesOpen])

  /**
   * 父子排他选中（BUG-306 / D19-⑤）。
   *
   * 父行只在「父自身被选中」时点亮：文件父行 = `cat-all`（全部）；下载父行 = `all` 档。
   * 选中任一子项时父行熄灭 —— 父=容器、子=当前位置，二者同亮语义冲突。
   *
   * 2026-10-30 起文件父行不再兼管剧集下钻：剧集已是独立域，下钻态（`series:<id>`）
   * 归剧集一级项，文件域里不存在下钻态。
   */
  const filesActive = view === 'files' && fmode === 'cat-all'
  const dlActive = view === 'download' && dlFilter === 'all'

  /** 父行底色（与一级项同一原语，保证「父行/子项/一级项」三态视觉一致）。 */
  const rowCls = (active: boolean) =>
    cn(
      'flex w-full items-center rounded-md px-2.5 py-2 text-sm transition-all duration-200',
      active ? 'bg-accent/15 text-accent' : 'text-fg-soft hover:bg-surface-2 hover:text-fg-mid',
    )

  const childCls = (active: boolean) =>
    cn(
      'flex w-full items-center gap-2 rounded-md py-1.5 pl-9 pr-2.5 text-[13px] transition-colors',
      active ? 'bg-accent/15 text-accent' : 'text-fg-soft hover:bg-surface-2 hover:text-fg-mid',
    )

  const GroupLabel = ({ children }: { children: string }) => (
    <p className="px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted">{children}</p>
  )

  /**
   * 一级行的计数徽标（BUG-999 口径）：**只要真源存在就渲染，含 0**。
   *
   * 旧口径是 `n > 0` 才渲染，与相邻子项「无条件渲染 0」并存，导致同一列里
   * 「有的有数字、有的没有」——用户 2026-11-14 明确：问题不是 0 该不该显示，
   * 而是**有数据的 TAB 拿不到数字**，不一致本身才是缺陷。
   * 现在真假值统一成 `undefined = 无真源（不渲染）/ number = 有真源（必渲染）`。
   */
  const Count = ({ n }: { n?: number }) =>
    typeof n === 'number' ? (
      <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-fg-soft">
        {n}
      </span>
    ) : null

  return (
    <aside
      className={cn(
        'flex h-full flex-col border-r border-border-subtle bg-surface transition-all duration-300 ease-out',
        collapsed ? 'w-12' : 'w-48',
      )}
    >
      {/* Logo + 折叠/展开 */}
      <div className={cn('flex h-12 items-center gap-2 px-3', collapsed ? 'justify-center' : 'justify-between')}>
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent/20">
            <span className="text-xs font-bold text-accent">O</span>
          </div>
          {!collapsed && <span className="truncate text-sm font-semibold text-fg-strong">Orig Hub</span>}
        </div>
        {!collapsed && (
          <button
            onClick={onToggle}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg-mid"
            title={t('sidebar.collapse')}
            aria-label={t('sidebar.collapse')}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
            </svg>
          </button>
        )}
      </div>

      {collapsed && (
        <button
          onClick={onToggle}
          className="mx-auto mb-1 flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg-mid"
          title={t('sidebar.expand')}
          aria-label={t('sidebar.expand')}
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
          </svg>
        </button>
      )}

      <nav
        ref={navRef}
        data-testid="sidebar-nav"
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-2 pb-2"
      >
        {/* ── 文件树（BUG-306 / D19-②：「管理」组标签删除 —— 文件就是管理顶层）─── */}
        <div>
          {collapsed ? (
            <button
              onClick={() => onNavigate('files', { fmode: 'cat-all' })}
              title={t('nav.all')}
              aria-label={t('nav.all')}
              data-testid="nav-files"
              className={cn(rowCls(filesActive), 'justify-center px-0')}
            >
              {/* BUG-691: 互斥分支，保留同名 */}
              {FolderIcon}
            </button>
          ) : (
            <div data-testid="nav-files-row" className={rowCls(filesActive)}>
              <button
                onClick={() => onNavigate('files', { fmode: 'cat-all' })}
                title={t('nav.all')}
                data-testid="nav-files"
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                {/* BUG-691: 互斥分支，保留同名 */}
                <span className="shrink-0">{FolderIcon}</span>
                <span className="min-w-0 flex-1 truncate text-left">{t('nav.all')}</span>
                <Count n={counts.files} />
              </button>
              <button
                onClick={() => setFilesOpen((o) => !o)}
                title={t('sidebar.toggleCategories')}
                aria-label={t('sidebar.toggleCategories')}
                aria-expanded={filesOpen}
                data-testid="files-chevron"
                className="ml-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-60 transition-all duration-200 hover:opacity-100"
              >
                <span className={cn('transition-transform duration-200', filesOpen && 'rotate-90')}>{ChevronIcon}</span>
              </button>
            </div>
          )}

          {filesOpen && !collapsed && (
            <div className="mt-0.5 space-y-0.5">
              {/* 剧集已于 2026-10-30 独立成一级域（B 方案，出处
                  `docs/design/architecture/series-module-boundary.md`），文件树下不再挂剧集视图 ——
                  「文件管理」回到按类型看文件的语义，剧集入口在下方一级项。
                  视频（普通下载）：扁平视频库，落点 cat:video → items 网格（kind=video）。
                  与剧集是两种不同浏览方式，必须分开（2026-10-14 撤回 BUG-306 / D19-⑦ 合并）：
                  之前合并成单一「视频」入口、落点 lib-series 剧集墙，导致「视频」里混入照片剧集、
                  且剧集入口被吃掉 —— 正是用户报的「视频混入了图片 / 视频剧集没分开」。
                  现在二者分属两个域，「视频」是文件树的第一个分类子项。 */}
              <button
                type="button"
                data-testid="nav-child-cat-video"
                onClick={() => onNavigate('files', { fmode: 'cat:video' })}
                title={t('files.cat.video')}
                className={childCls(isNavChildActive(view, fmode, dlFilter, { fmode: 'cat:video' }))}
              >
                <span className="min-w-0 flex-1 truncate text-left">{t('files.cat.video')}</span>
                {/* 数字与分类视图同源（BUG-456）：真源存在就渲染（含 0），
                    只有 `undefined`（老后端未下发）才不渲染（BUG-999 口径）。 */}
                {typeof counts.byCategory?.video === 'number' ? (
                  <span className="shrink-0 text-[10px] text-muted">{counts.byCategory.video}</span>
                ) : null}
              </button>
              {/* 其余分类子项（不含 video，已上方单独渲染）。 */}
              {FILE_CATEGORIES.filter((cat) => cat !== 'video').map((cat) => (
                <button
                  key={cat}
                  type="button"
                  data-testid={`nav-child-${cat}`}
                  onClick={() => onNavigate('files', { fmode: `cat:${cat}` })}
                  title={t(CATEGORY_KEY[cat])}
                  className={childCls(isNavChildActive(view, fmode, dlFilter, { fmode: `cat:${cat}` }))}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{t(CATEGORY_KEY[cat])}</span>
                  {/* 同上（BUG-999）：六类都有同源真源，存在即渲染（含 0）。 */}
                  {typeof counts.byCategory?.[cat] === 'number' ? (
                    <span className="shrink-0 text-[10px] text-muted">{counts.byCategory[cat]}</span>
                  ) : null}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* ── 下载树 ───────────────────────────────────────────── */}
        <div>
          {collapsed ? (
            <button
              onClick={() => onNavigate('download', { dlFilter: 'all' })}
              title={t('nav.download')}
              aria-label={t('nav.download')}
              data-testid="nav-download"
              className={cn(rowCls(dlActive), 'justify-center px-0')}
            >
              {/* BUG-691: 互斥分支，保留同名 */}
              {DownloadIcon}
            </button>
          ) : (
            <div data-testid="nav-download-row" className={rowCls(dlActive)}>
              <button
                onClick={() => onNavigate('download', { dlFilter: 'all' })}
                title={t('nav.download')}
                data-testid="nav-download"
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                {/* BUG-691: 互斥分支，保留同名 */}
                <span className="shrink-0">{DownloadIcon}</span>
                <span className="min-w-0 flex-1 truncate text-left">{t('nav.download')}</span>
                <Count n={counts.downloading} />
              </button>
              <button
                onClick={() => setDlOpen((o) => !o)}
                title={t('download.toggleBuckets')}
                aria-label={t('download.toggleBuckets')}
                aria-expanded={dlOpen}
                data-testid="download-chevron"
                className="ml-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-60 transition-all duration-200 hover:opacity-100"
              >
                <span className={cn('transition-transform duration-200', dlOpen && 'rotate-90')}>{ChevronIcon}</span>
              </button>
            </div>
          )}

          {dlOpen && !collapsed && (
            <div className="mt-0.5 space-y-0.5">
              {DL_FILTERS.filter((f) => f !== 'all').map((f) => (
                <button
                  key={f}
                  type="button"
                  data-testid={`nav-child-dl-${f}`}
                  onClick={() => onNavigate('download', { dlFilter: f })}
                  title={t(DL_KEY[f])}
                  className={childCls(isNavChildActive(view, fmode, dlFilter, { dlFilter: f }))}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{t(DL_KEY[f])}</span>
                  <span className="shrink-0 text-[10px] text-muted">
                    {f === 'running'
                      ? counts.downloading
                      : f === 'paused'
                        ? counts.paused
                        : f === 'failed'
                          ? counts.failed
                          : counts.completed}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/*
         * ── 剧集域（2026-10-30 用户裁定 B 方案）────────────────────────────
         * 一级项，位置在「全部下载」与「采集插件」之间
         * （出处 `docs/design/architecture/series-module-boundary.md` §B 位置裁定）。
         *
         * 为什么是一级项而不是文件树的子项：剧集有独立于文件的实体
         * （`media_series` / `media_episode` / `media_episode_source`）与独立于
         * 文件的动作集（重命名 / 按剧归类放置 / 打包 / 转码 / 播放优化）。
         * 继续挂在文件树下 ⇒ 这些动作无处安放，只能往文件列表里塞。
         *
         * 点击落剧集墙（`smode: 'lib-series'`）：进域默认页，与文件树父行
         * 点「全部文件」同性质 —— 不保留上次的下钻位置。
         * 徽标数与剧集墙同源（BUG-125 / BUG-133：不许侧栏另算一套）；
         * 0 不渲染 —— 0 = 「确认没有」，与「不知道」是两件事。
         *
         * BUG-905（用户 2026-11-11「收藏是TAB」+ BUG-613 原话「下面添加收藏」）：
         * 一级项下方新增**常驻子项「收藏」**（`lib-favorites`）。此前落成的是剧集墙
         * 顶部一颗筛选 chip（`series-fav-filter`）—— 形态不符用户裁定，且孤悬在
         * 标签云下方。侧栏项才叫 TAB（用户称谓，BUG-613 ①），故收藏入口归侧栏。
         * 无 chevron：单子项不值得一个开合状态（「动作被折叠」不可表达，BUG-882
         * 同判据）；折叠态隐藏子项（与两棵树一致）。
         * 〔2026-11-14 后裁定覆盖 / BUG-994〕用户指出相邻两棵树都有 `>` 而本项没有、
         * 「看着怎么那么奇怪」—— 属视觉结构不对称，非功能缺失。本行补上
         * `series-chevron`，与 `files-chevron` / `download-chevron` 同款；旧裁定留痕不删。
         * 父子排他选中（BUG-306 / D19-⑤）：父行只在 `lib-series` 时点亮。
         */}
        {collapsed ? (
          <button
            onClick={() => onNavigate('series', { smode: 'lib-series' })}
            title={t('nav.library')}
            aria-label={t('nav.library')}
            data-testid="nav-series"
            className={cn(
              rowCls(view === 'series' && nav.smode === 'lib-series'),
              'justify-center px-0',
            )}
          >
            {SeriesIcon}
          </button>
        ) : (
          <div
            data-testid="nav-series-row"
            className={rowCls(view === 'series' && nav.smode === 'lib-series')}
          >
            <button
              onClick={() => onNavigate('series', { smode: 'lib-series' })}
              title={t('nav.library')}
              data-testid="nav-series"
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            >
              <span className="shrink-0">{SeriesIcon}</span>
              <span className="min-w-0 flex-1 truncate text-left">{t('nav.library')}</span>
              {/* BUG-999：真源存在就渲染（含 0），与下方子项同一口径。 */}
              <Count n={counts.series} />
            </button>
            <button
              onClick={() => setSeriesOpen((o) => !o)}
              title={t('sidebar.toggleLibrary')}
              aria-label={t('sidebar.toggleLibrary')}
              aria-expanded={seriesOpen}
              data-testid="series-chevron"
              className="ml-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-60 transition-all duration-200 hover:opacity-100"
            >
              <span className={cn('transition-transform duration-200', seriesOpen && 'rotate-90')}>
                {ChevronIcon}
              </span>
            </button>
          </div>
        )}

        {seriesOpen && !collapsed && (
          <div className="mt-0.5 space-y-0.5">
            <button
              type="button"
              data-testid="nav-child-lib-favorites"
              data-active={
                isNavChildActive(view, fmode, dlFilter, { smode: 'lib-favorites' }, nav.smode)
                  ? '1'
                  : '0'
              }
              onClick={() => onNavigate('series', { smode: 'lib-favorites' })}
              title={t('media.series.favoritesFilter')}
              className={childCls(
                isNavChildActive(view, fmode, dlFilter, { smode: 'lib-favorites' }, nav.smode),
              )}
            >
              <span className="min-w-0 flex-1 truncate text-left">
                {t('media.series.favoritesFilter')}
              </span>
              {/* BUG-999：收藏计数由引擎 `LibraryStats.favorites` 给出，与
                  `GET /api/media/series?favorite=1` 同一真源（不许侧栏自己数一遍）。
                  真源存在就渲染（含 0），与其余分类子项一致。 */}
              {typeof counts.favorites === 'number' ? (
                <span className="shrink-0 text-[10px] text-muted">{counts.favorites}</span>
              ) : null}
            </button>
          </div>
        )}

        {/*
         * 插件分组（2026-11-03 用户裁定，BUG-755）：组名「插件」，组内 Telegram（采集）
         * + 格式转换（转码）。
         *
         * **分组必须常显**：此前整组挂在 `tgService.known` 条件里，等于「插件」这个
         * 类别是否存在由**某一个插件**是否装好决定 —— TG 未就绪时整组消失，新插件
         * 也跟着消失。现在只有 Telegram 这一项受它自身的 known 门控（未装就不显示它，
         * 这是该插件的事实），格式转换常显。
         */}
        <GroupLabel>{t('nav.group.plugins')}</GroupLabel>
        {tgService.known && (
          <button
            onClick={() => onNavigate('tg')}
            title={t('nav.tg')}
            data-testid="nav-tg"
            className={cn(rowCls(view === 'tg'), 'gap-2.5', collapsed && 'justify-center px-0')}
          >
            <span className="shrink-0">{TgIcon}</span>
            {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{t('nav.tg')}</span>}
          </button>
        )}
        <button
          onClick={() => onNavigate('transcode')}
          title={t('nav.transcode')}
          data-testid="nav-transcode"
          className={cn(rowCls(view === 'transcode'), 'gap-2.5', collapsed && 'justify-center px-0')}
        >
          <span className="shrink-0">{TranscodeIcon}</span>
          {!collapsed && (
            <span className="min-w-0 flex-1 truncate text-left">{t('nav.transcode')}</span>
          )}
        </button>

        {/*
         * 注册表驱动的插件页（BUG-848 §3.4）：`enabled && ui` 的插件各得一个一级项，
         * 视图 id = `plugin:<id>`，页面由宿主 `PluginPage` 按声明式模板渲染。
         *
         * **这里不许出现插件名**：新增插件的验收指标是「前端 `git diff --stat` = 0」，
         * 一旦为某个插件补一条分支，那条指标就永久失效（BUG-604 同型任务丢失的起点）。
         * 图标与标签都来自数据（图标为通用「插件」态，避免为每个插件造一个 svg）。
         */}
        {pluginNav.map((p) => {
          const viewId = pluginViewOf(p.id)
          return (
            <button
              key={p.id}
              onClick={() => onNavigate(viewId)}
              title={p.label}
              data-testid={`nav-plugin-${p.id}`}
              className={cn(rowCls(view === viewId), 'gap-2.5', collapsed && 'justify-center px-0')}
            >
              <span className="shrink-0">{TranscodeIcon}</span>
              {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{p.label}</span>}
            </button>
          )
        })}

        <GroupLabel>{t('nav.group.external')}</GroupLabel>
        <button
          onClick={() => onNavigate('share')}
          title={t('nav.share')}
          data-testid="nav-share"
          className={cn(rowCls(view === 'share'), 'gap-2.5', collapsed && 'justify-center px-0')}
        >
          <span className="shrink-0">{ShareIcon}</span>
          {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{t('nav.share')}</span>}
        </button>

      </nav>

      {/* 设置：沉底（BUG-306 / D19-⑧）—— 常驻侧栏底部、与上方导航分区，
          不随导航内容滚动。`mt-auto` 保证即使上方导航很短也贴底；
          `gap-2.5` 与「文件 / 下载」父行图标—标题间距一致（修复原 TG/分享/设置缺 gap 的不一致）。 */}
      <div className="mt-auto shrink-0 border-t border-border-subtle px-2 py-2">
        <button
          onClick={() => onNavigate('settings', { section: 'downloads' })}
          title={t('nav.settings')}
          data-testid="nav-settings"
          className={cn(rowCls(view === 'settings'), 'gap-2.5', collapsed && 'justify-center px-0')}
        >
          <span className="shrink-0">{SettingsIcon}</span>
          {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{t('nav.settings')}</span>}
        </button>
      </div>
    </aside>
  )
}
