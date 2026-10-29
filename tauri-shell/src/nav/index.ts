/**
 * 导航契约（模块重整 M0 · BUG-298 / M0-T01）。
 *
 * **为什么要有这个文件**：M0 之前一级视图是自由字符串 `ViewId`
 * （`all | downloading | paused | completed | media | tg | settings`），
 * 「下载中/已暂停/已完成」三个**过滤态**与「全部文件/媒体库/TG/设置」四个**域**混在同一个枚举里，
 * 于是「下载没有独立落地页」「文件域混着任务行」这类信息架构问题在类型上**不可表达**。
 *
 * 本文件把两者分开：
 *   - `ViewId`      = 五个**域**（一级导航位，一项一域）
 *   - `dlFilter`    = 下载域内的树选择（三档 + 父行全部）
 *   - `fmode`       = 文件域内的树选择（分类组 + 资料库组 + 剧集下钻）
 *
 * **域间零直接 import**（设计原则 4）：跨域只允许 `navigate()` 与全局 `MediaViewer` 两条通道。
 * 本文件是 `navigate()` 的唯一真源 —— 禁止在组件里散写 `setView('tg')` 之类直改。
 *
 * 界面形态真值：`docs/design/module-restructure-2026-10-13/prototype/index.html`（v3）。
 * 高亮规则见 `prototype/app.js::syncNav()`，本文件的注释逐条对应。
 */

/** 一级域（五项）。顺序即侧栏自上而下。 */
export type ViewId = 'files' | 'download' | 'tg' | 'share' | 'settings'

/**
 * 下载树三档 + 父行「全部任务」。`running` 含 downloading | queued | idle（BUG-082 口径）。
 *
 * **档位是标准化的，不随诉求增设**（BUG-314）：2026-10-15 曾应用户「取消后记录不消失」
 * 的诉求增设 `cancelled` 独立树档 —— 那是越权解读（用户要的是记录可见，不是新导航位），
 * 主 NAVI 数量严格标准化被破坏，已撤档。取消/中止记录的可见性由「全部」档承担
 * （本就在列表里、可数、可重试），概览区另有「已取消」计数（次级信息，非导航）。
 *
 * **BUG-565 例外（2026-10-29 用户裁定）**：用户明确点名「全部下载 目前缺少错误
 * 入口分支(参考fluxdown)」并给了参照物 —— FluxDown 侧栏「状态」组第 12 项是独立
 * 「失败」入口（`verify_shots/fluxdown-2026-10-27/00-main.png`）。这与 BUG-314
 * 撤 `cancelled` 的性质不同：那次是 AI 越权臆断增设，这次是用户明确要求。
 * 且 `failed` 做成 `paused`（所有停止项）的**子集视图**（error | interrupted），
 * 不重排 `paused` 语义、不挪走任何行 —— 同一错误行两档都可见，兼容 2026-10-22
 * 「已暂停 = 所有停止项」裁定的核心承诺（任何停止项至少一档可见）。
 */
export type DlFilter = 'all' | 'running' | 'paused' | 'failed' | 'done'

export const DL_FILTERS: readonly DlFilter[] = ['all', 'running', 'paused', 'failed', 'done']

/**
 * 文件树分类：六类成品。
 *
 * `video` 的侧栏入口**独立渲染**（标签 `files.cat.video`，落点 `cat:video` → items 网格，
 * kind=video）—— 扁平视频库。**2026-10-14 撤回 BUG-306 / D19-⑦ 合并**：此前「视频」
 * 与「剧集」被合并成单一入口、落点 `lib-series` 剧集墙，导致「视频」混入照片剧集、
 * 且剧集入口被吃掉。现在「视频」与「剧集」是两种不同浏览方式，分开为两个入口。
 * `cat:video` 与 `lib-series` 都是合法 fmode，分别对应 items 网格与剧集墙。
 */
export type FileCategory = 'video' | 'music' | 'image' | 'doc' | 'archive' | 'other'

export const FILE_CATEGORIES: readonly FileCategory[] = [
  'video',
  'music',
  'image',
  'doc',
  'archive',
  'other',
]

/**
 * 资料库组（保留 `lib-series` 落点判据）。
 *
 * `libraryGroupOf()` 仍返回 `'series'` 当且仅当 `fmode === 'lib-series'` —— 它是
 * MediaLibraryPanel / ContextBar 的**落点判据**，与侧栏渲染形态解耦。
 * 侧栏如何渲染「剧集」入口是 `Sidebar.tsx` 的事（2026-10-14 起为独立 `nav-child-lib-series`
 * 条目，标签 `files.lib.series`），本类型不限定其形态。
 *
 * 已移除（BUG-304 / D18，2026-10-14 用户四点裁定）：
 *   - `tags` 被移除 —— 标签是**过滤维度**不是目的地。`lib-tags` 与 `lib-series` 落在
 *     完全相同的视图，是**空转入口**；标签云与筛选框留在剧集墙顶部。
 *   - `unfiled` 被移除 —— **「未归档」状态本身取消**。用户口径「视频=剧集，单集必然是
 *     一个单集剧集」⇒「有条目但无剧集归属」是**缺陷症状**而非正常态。
 *
 * **关于「剧集 = 视频」合并（BUG-306 / D19-⑦）已撤回**（2026-10-14 续裁）：
 * 该合并把「视频」入口落点改成 `lib-series` 剧集墙、吞掉独立「剧集」入口，导致
 * 「视频」混入照片剧集、视频/剧集不分。现恢复二者为独立入口：视频→`cat:video` 扁平库，
 * 剧集→`lib-series` 剧集墙。D18「视频=剧集」仍是**数据模型**不变量（单集视频即 S1E1
 * 剧集），但 UI 上允许两种浏览方式并存。
 */
export type LibraryGroup = 'series'

/**
 * 文件域树选择。
 *
 * - `cat-all`               父行「全部文件」= 成品媒体墙全部（`tab: 'all'`）
 * - `cat:<category>`        分类组子项（按 kind 过滤，`tab: <kind>`）；`cat:video`
 *                            现为独立入口（侧栏 `nav-child-cat-video`，扁平视频库）
 * - `lib-series`            剧集栅格（标签云与筛选框同屏，标签是过滤维度不是目的地）；
 *                            侧栏入口 `nav-child-lib-series`，标签 `files.lib.series`
 * - `series:<id>`           剧集下钻（drill-in；返回即回到 `lib-series`）
 *
 * **已移除**（BUG-304 / D18）：`lib-tags`（空转入口，与 `lib-series` 同视图）、
 * `lib-unfiled`（「未归档」状态取消：视频=剧集 ⇒ 单集即单集剧集）。
 *
 * 设计取舍：用**字符串模板**而非嵌套对象 —— 它要进 React state、要能直接当
 * `key`/比较值，嵌套对象每次渲染都是新引用，`memo` 会失效。
 */
export type FileMode =
  | 'cat-all'
  | `cat:${FileCategory}`
  | 'lib-series'
  | `series:${number}`

/** 全局导航状态（单一真源在 MainLayout；禁止组件各存一份 view）。 */
export interface NavState {
  view: ViewId
  dlFilter: DlFilter
  fmode: FileMode
  /**
   * 设置域内的分区锚点（M0-T07 七区块）。
   *
   * 与 `dlFilter` / `fmode` 同一性质：**域内选择存在域状态里**，不散在各面板。
   * 少它的话 `navigate('settings', { section: 'telegram' })` 会在 `navigate()`
   * 里被静默丢掉 —— 入口照跳、落点回到默认区，用户以为点了没反应
   * （M0-T05 的「启用 Telegram 采集」正是这条路径）。
   */
  section: SettingsSection
  /**
   * TG 域内的选择（BUG-330 / TGM-01；二级菜单 → 主列的唯一分流判据）。
   *
   * 与 `fmode` 同构：字符串模板，进 React state、可直接当 key/比较值。
   * 它取代 `TgPanel` 原有的四个独立状态（`activeFilter` / `globalSearch` /
   * `groupMode`+`detail` / `selectedId`）与 `activeFilter ? … : …` 优先级链，
   * 使「筛选激活 + 分组已选」这种错误态**不可表达**（互斥切换）。
   */
  tgMode: TgMode
}

/**
 * TG 域内选择（BUG-330 / TGM-01）。
 *
 * - `'search'`            跨监控频道全局搜索（上下文栏驱动，瞬态；无左栏高亮行）
 * - `` `channel:${number}` `` 某频道内容流（监控中/未监控均可浏览，header 给监控开关）
 * - `` `filter:${number}` ``  某筛选规则的命中列表（可预览入库工作台）
 * - `'channels'`          频道层·全部（分组管理列表）
 * - `` `group:${string}` ``   频道层·某分组（分组管理列表）
 *
 * 设计出处：`docs/design/tg-secondary-menu-2026-10-20.md` §3。
 */
export type TgMode =
  | 'search'
  | `channel:${number}`
  | `filter:${number}`
  | 'channels'
  | `group:${string}`

/** TG 域默认落地：频道层·全部（中性页，与文件域默认 `cat-all` 同性质）。
 *  数据驱动的首落点（如首个监控频道）由 TGM-02/03 在挂载时计算覆盖。 */
export const DEFAULT_TG_MODE: TgMode = 'channels'

/**
 * 侧栏树徽标的**事实计数**（M0-T01）。
 *
 * 纪律（BUG-125 / BUG-133）：徽标数必须与域面板里的数是**同一个数**，
 * 不许侧栏自己再算一套。故这些数由各域面板经回调上报，`MainLayout` 只中转。
 */
export interface SidebarCounts {
  /** 成品总数（文件父行徽标） */
  files: number
  /** 剧集数（资料库组） */
  series: number
  /** 标签数（资料库组） */
  tags: number
  /**
   * 各分类子项的**事实计数**（BUG-456）。键取 `FILE_CATEGORIES` 的值
   * （`video/music/image/doc/archive/other`），由域面板与分类视图**同一真源**上报。
   *
   * 真源纪律（BUG-125 / BUG-133）：分类视图（`cat:<x>`）的行来自媒体库按 `kind`
   * 过滤，故这里的数**必须**是同一份按 kind 的计数，不许侧栏另数一遍。
   * **缺失的键 = 该分类无数据**，渲染侧按「0 不渲染」处理（0 = 确认没有，
   * 与「不知道」是两件事）—— 因此没有真源的分类**不填**，而不是填 0 冒充。
   */
  byCategory?: Record<string, number>
}

/** 默认落地：文件域 · 全部成品。原 `useState<ViewId>('all')` 的等价物。 */
export const DEFAULT_NAV: NavState = {
  view: 'files',
  dlFilter: 'all',
  fmode: 'cat-all',
  section: 'downloads',
  tgMode: DEFAULT_TG_MODE,
}

/**
 * 设置域的分区锚点（BUG-578：`engine` + `telegram` 收敛为 `plugins`；
 * `data-sec` 与 prototype 一致）。插件管理是全部插件（service + binary）
 * 状态与动作的唯一家，「关于」只留版本与日志。
 */
export type SettingsSection =
  | 'general'
  | 'downloads'
  | 'network'
  | 'plugins'
  | 'share'
  | 'about'

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  'downloads',
  'general',
  'network',
  'plugins',
  'share',
  'about',
]

export interface NavigateOptions {
  /** 下载树选择（仅 view= 'download' 有意义） */
  dlFilter?: DlFilter
  /** 文件树选择（仅 view= 'files' 有意义） */
  fmode?: FileMode
  /** 设置分区锚点（仅 view= 'settings' 有意义） */
  section?: SettingsSection
  /** TG 域内选择（仅 view= 'tg' 有意义） */
  tgMode?: TgMode
}

/**
 * `navigate()` —— 唯一的跨域通道。
 *
 * 规则（对应 prototype `switchView`）：
 *  1. 切域时**保留**另一域的树选择（用户切走再回来不该丢失上下文）；
 *  2. 显式传入的树选择覆盖；
 *  3. 未传且目标域没有历史选择时，用该域默认（下载=all，文件=cat-all）。
 */
export function navigate(prev: NavState, view: ViewId, opts: NavigateOptions = {}): NavState {
  return {
    view,
    dlFilter: opts.dlFilter ?? (view === 'download' ? prev.dlFilter : 'all'),
    fmode: opts.fmode ?? (view === 'files' ? prev.fmode : 'cat-all'),
    // 与上两行同构：离开设置域就回默认区，回来时保留上次所在的分区。
    section: opts.section ?? (view === 'settings' ? prev.section : DEFAULT_NAV.section),
    // 与上三行同构：离开 TG 域回默认档，回来时保留上次所在的 tgMode（BUG-330）。
    tgMode: opts.tgMode ?? (view === 'tg' ? prev.tgMode : DEFAULT_TG_MODE),
  }
}

/** 从 `fmode` 取分类组子项的种类；非分类选择返回 null。 */
export function fileCategoryOf(fmode: FileMode): FileCategory | null {
  if (!fmode.startsWith('cat:')) return null
  const c = fmode.slice(4)
  return (FILE_CATEGORIES as readonly string[]).includes(c) ? (c as FileCategory) : null
}

/** 是否资料库组选择。当前只有「剧集」（BUG-304 / D18 移除了 tags 与 unfiled）。 */
export function libraryGroupOf(fmode: FileMode): LibraryGroup | null {
  return fmode === 'lib-series' ? 'series' : null
}

/** 从 `series:<id>` 取剧集 id；非下钻返回 null。 */
export function seriesIdOf(fmode: FileMode): number | null {
  if (!fmode.startsWith('series:')) return null
  const n = Number(fmode.slice(7))
  return Number.isFinite(n) ? n : null
}

/** 构造剧集下钻的 fmode。 */
export function seriesMode(seriesId: number): FileMode {
  return `series:${seriesId}`
}

/**
 * 高亮判据（逐条对应 prototype `syncNav()`，2026-10-14 BUG-306 / D19 起父子排他）：
 *   - 父行：`nav.files` 仅在 `cat-all` 或剧集下钻（`series:<id>`）时点亮；
 *           `nav.download` 仅在 `dlFilter==='all'` 时点亮（排他：选中子项时父行熄灭）；
 *   - 一级项（tg/share/settings）：`dataset.view === currentView`；
 *   - 子项：文件子项在 `view==='files' && fmode` 相等时点亮；
 *           下载子项在 `view==='download' && dlFilter` 相等时点亮；
 *   - **剧集下钻时文件子项全部熄灭**（prototype 的 `!sdSeries` 条件），
 *     只留父行 —— 这是原型既定规则，M0-T01 要求「同原型」，故不自行「优化」。
 */
export function isNavChildActive(
  view: ViewId,
  fmode: FileMode,
  dlFilter: DlFilter,
  child: { fmode?: FileMode; dlFilter?: DlFilter },
): boolean {
  if (child.fmode !== undefined) return view === 'files' && !seriesIdOf(fmode) && child.fmode === fmode
  if (child.dlFilter !== undefined) return view === 'download' && child.dlFilter === dlFilter
  return false
}
