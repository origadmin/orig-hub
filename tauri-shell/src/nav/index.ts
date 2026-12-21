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
 * 界面形态真值：`docs/design/decisions/module-restructure-2026-10-13/prototype/index.html`（v3）。
 * 高亮规则见 `prototype/app.js::syncNav()`，本文件的注释逐条对应。
 */

/**
 * 一级域（六项）。顺序即侧栏自上而下。
 *
 * **「剧集」独立成域（2026-10-30 用户裁定，出处 `docs/design/architecture/series-module-boundary.md`）**：
 * 用户原话「剧集功能我在考虑是否需要独立出来。因为他属于单独的功能脱离于文件管理」，
 * 结论记在该文档 §推荐「先 B」—— B = 独立为一级导航。
 *
 * 为什么必须在类型层独立，而不只是侧栏加个按钮：剧集早就有独立于文件的实体
 * （`media_series` / `media_episode` / `media_episode_source`）与独立的动作集
 * （重命名 / 按剧归类 / 打包 / 转码 / 播放优化），只有导航还挂在文件域下。
 * 让它继续是 `fmode` 的一个值 ⇒ 「文件域里出现非文件视图」这个错误状态
 * 在类型上**可表达**，而本契约的立身之本就是让错误状态不可表达。
 *
 * 位置（同文档 §B）：文件管理 → 全部下载 → **剧集** → 插件（Telegram / 格式转换）→ 对外（共享）→ 设置。
 *
 * **`transcode` 是插件域的一员而不是新一级分组**（2026-11-03 用户裁定，BUG-754/755）：
 * 「采集插件 要改名,插件. 把转码支持放进去」—— 组名从「采集插件」改为「插件」，
 * 转码作为新插件放进同一组。分组名从此描述**类别**（插件），不再描述某个插件的能力。
 */
export type BuiltinViewId =
  | 'files'
  | 'download'
  | 'series'
  | 'tg'
  | 'transcode'
  | 'share'
  | 'settings'

/**
 * 插件域的一级视图 id：`plugin:<注册表 id>`（BUG-848 §3.4）。
 *
 * **为什么不是裸 `string`**：§3.4 的要求是「`ViewId` 放宽，插件域用 `plugin:<id>`」——
 * 裸 `string` 能达意但让「打错的视图名」重新变成可表达的错误状态（`'settigns'` 会一路
 * 编译通过、运行期落进兜底页）。模板字面量类型既允许任意**运行期**插件 id（编译期未知），
 * 又不接受 `plugin:` 之外的杂串 —— 放宽的是「有哪些插件」，不是「能不能乱写」。
 */
export type PluginViewId = `plugin:${string}`

export type ViewId = BuiltinViewId | PluginViewId

/** 内置一级域（顺序即侧栏自上而下），插件项按注册表顺序追加在「插件」组内。 */
export const BUILTIN_VIEWS: readonly BuiltinViewId[] = [
  'files',
  'download',
  'series',
  'tg',
  'transcode',
  'share',
  'settings',
]

/** 构造插件域视图 id（`plugin:<id>` 的唯一构造点）。 */
export function pluginViewOf(id: string): PluginViewId {
  return `plugin:${id}`
}

/** 判别：这个导航值是不是插件域（`plugin:<id>`）。 */
export function isPluginView(v: string): v is PluginViewId {
  return v.startsWith('plugin:') && v.length > 'plugin:'.length
}

/** 从 `plugin:<id>` 取插件 id（非插件域返回 null）。 */
export function pluginIdOf(v: string): string | null {
  return isPluginView(v) ? v.slice('plugin:'.length) : null
}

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
 * 且剧集入口被吃掉。现在「视频」与「剧集」是两种不同浏览方式，分开为两个入口；
 * 2026-10-30 起进而**分属两个域**：`cat:video` 是文件域选择（items 网格），
 * `lib-series` 是剧集域选择（剧集墙）—— 二者不再共用一个联合类型。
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

/*
 * 「资料库组」这一层于 2026-10-30 取消 —— 它只剩剧集一个成员，而剧集已独立成
 * 一级域，落点判据由 `isSeriesMode` 承担。`LibraryGroup` 与 `libraryGroupOf()`
 * 随之删除（不留空壳：没人调用的导出就是下次误用的入口）。
 *
 * 三条历史裁定保留在这里作证据链，不随类型一起删：
 *   - `tags` 被移除（BUG-304 / D18，2026-10-14 用户四点裁定）—— 标签是**过滤维度**
 *     不是目的地，`lib-tags` 与 `lib-series` 落同一视图，是**空转入口**；
 *     标签云与筛选框留在剧集墙顶部。
 *   - `unfiled` 被移除 —— **「未归档」状态本身取消**。用户口径「视频=剧集，单集必然是
 *     一个单集剧集」⇒「有条目但无剧集归属」是**缺陷症状**而非正常态。
 *   - 「剧集 = 视频」合并（BUG-306 / D19-⑦）已撤回（2026-10-14 续裁）：该合并把
 *     「视频」落点改成剧集墙、吞掉独立剧集入口，导致「视频」混入照片剧集。
 *     D18「视频=剧集」仍是**数据模型**不变量（单集视频即 S1E1 剧集），
 *     UI 上两种浏览方式并存 —— 2026-10-30 起进而分属**文件域**与**剧集域**。
 */

/**
 * 文件域树选择。
 *
 * - `cat-all`               父行「全部文件」= 成品媒体墙全部（`tab: 'all'`）
 * - `cat:<category>`        分类组子项（按 kind 过滤，`tab: <kind>`）；`cat:video`
 *                            为独立入口（侧栏 `nav-child-cat-video`，扁平视频库）
 *
 * **2026-10-30 起只含文件视角**：原成员 `lib-series` / `series:<id>` 随剧集独立
 * 成域（B 方案）移出，成为 `SeriesMode` 的值。二者不再共用一个联合类型 ——
 * 「文件域状态里装着剧集下钻坐标」自此不可表达。
 *
 * 更早的移除（BUG-304 / D18）：`lib-tags`（空转入口，与 `lib-series` 同视图）、
 * `lib-unfiled`（「未归档」状态取消：视频=剧集 ⇒ 单集即单集剧集）。
 *
 * 设计取舍：用**字符串模板**而非嵌套对象 —— 它要进 React state、要能直接当
 * `key`/比较值，嵌套对象每次渲染都是新引用，`memo` 会失效。
 */
export type FileMode = 'cat-all' | `cat:${FileCategory}`

/**
 * 剧集域树选择（2026-10-30 用户裁定 B 方案，出处 `docs/design/architecture/series-module-boundary.md`）。
 *
 * **从 `FileMode` 里切出来，不是加进去**：`FileMode` 的文件视角（`cat-all` /
 * `cat:<kind>`）与剧集视角（`lib-series` / `series:<id>`）是两套信息架构，
 * 曾共存在同一个联合类型里 —— 于是「文件域里能选中剧集视图」是合法类型，
 * 这正是本次要把剧集独立出去的直接病灶。
 *
 * - `lib-series`      剧集墙（标签云与筛选框同屏，标签是过滤维度不是目的地）
 * - `lib-favorites`   收藏墙（BUG-905：侧栏「媒体库」下的「收藏」TAB；
 *                     用户 2026-10-30 原话「下面添加收藏」的落点 —— 不是内容区 chip）
 * - `series:<id>`     剧集下钻（drill-in；返回即回到 `lib-series`）
 *
 * 与 `fmode` 同构（字符串模板、可当 key/比较值），差别只在**归属域**。
 */
export type SeriesMode = 'lib-series' | 'lib-favorites' | `series:${number}`

/** 剧集域默认落地：剧集墙（与文件域默认 `cat-all` 同性质）。 */
export const DEFAULT_SERIES_MODE: SeriesMode = 'lib-series'

/** 全局导航状态（单一真源在 MainLayout；禁止组件各存一份 view）。 */
export interface NavState {
  view: ViewId
  dlFilter: DlFilter
  fmode: FileMode
  /**
   * 剧集域内的树选择（2026-10-30 用户裁定 B 方案）。
   *
   * 与 `dlFilter` / `fmode` 同性质：**域内选择存在域状态里**，不散在各面板。
   * 独立成字段而非塞进 `fmode`：剧集已是一级域，它的选择再挂在文件域的字段上，
   * 等于「切到剧集域时文件域字段里装着剧集坐标」—— 状态与域脱节。
   */
  smode: SeriesMode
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
 * 设计出处：`docs/design/decisions/tg-secondary-menu-2026-10-20.md` §3。
 */
export type TgMode =
  | 'search'
  | `channel:${number}`
  | `filter:${number}`
  | 'channels'
  | `group:${string}`

/** TG 域默认落地：频道层·全部（「全部订阅」列表，与文件域默认 `cat-all` 同性质）。
 *  BUG-1190：TGM-03 的「挂载时自动切到首个监控频道」已撤销；内容流只能由用户点行进入。 */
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
   * 收藏剧集数（BUG-999）：与 `GET /api/media/series?favorite=1` 同源，
   * 由引擎 `LibraryStats.favorites` 产出。侧栏「收藏」TAB 与相邻分类 TAB
   * 用同一套「有真源才显」口径 —— 缺真源不渲染，不许侧栏另数一遍。
   * **可选**：老后端不下发时按「无数据可陈」处理。
   */
  favorites?: number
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
  smode: DEFAULT_SERIES_MODE,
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
  // BUG-1283（方案 D）：内容类型可增删改列表；播放判据与写路径校验同源。
  | 'contentTypes'
  // BUG-1390：EE 第三方授权（OAuth 2.0 Auth Code + PKCE）连接设置分区。
  | 'eeConnection'

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  'downloads',
  'general',
  'network',
  'plugins',
  'eeConnection',
  'share',
  'contentTypes',
  'about',
]

export interface NavigateOptions {
  /** 下载树选择（仅 view= 'download' 有意义） */
  dlFilter?: DlFilter
  /** 文件树选择（仅 view= 'files' 有意义） */
  fmode?: FileMode
  /**
   * 剧集树选择（仅 view= 'series' 有意义）。
   *
   * **两个域选择在类型上互斥**：`navigate()` 只对目标域应用对应的那个，
   * 传 `files` 时给的 `smode` 会被丢弃（与 `fmode` 在 `series` 域同理），
   * 于是「文件域拿着剧集下钻坐标」不可表达。
   */
  smode?: SeriesMode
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
    // 与上两行同构：离开剧集域回剧集墙，回来时保留上次所在的剧集/下钻位置。
    smode: opts.smode ?? (view === 'series' ? prev.smode : DEFAULT_SERIES_MODE),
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

/** 从 `series:<id>` 取剧集 id；非下钻返回 null。 */
export function seriesIdOf(smode: SeriesMode): number | null {
  if (!smode.startsWith('series:')) return null
  const n = Number(smode.slice(7))
  return Number.isFinite(n) ? n : null
}

/** 构造剧集下钻的 smode。 */
export function seriesMode(seriesId: number): SeriesMode {
  return `series:${seriesId}`
}

/**
 * 判别：这个导航值是剧集域的还是文件域的。
 *
 * 存在理由：组件（MediaLibraryPanel）同时服务两个域、收同一个联合类型入参，
 * 若各处自己写 `startsWith('series:')` 就等于把「什么算剧集坐标」的判定复制
 * 到 N 个文件里 —— 判据一改就散。这里是唯一真源。
 */
export function isSeriesMode(m: FileMode | SeriesMode): m is SeriesMode {
  // BUG-905：`lib-favorites`（侧栏「媒体库」下的「收藏」子项）同为剧集域坐标。
  return m === 'lib-series' || m === 'lib-favorites' || m.startsWith('series:')
}

/** 判别：这个导航值是文件域的（全部 / 某分类）。 */
export function isFileMode(m: FileMode | SeriesMode): m is FileMode {
  return m === 'cat-all' || m.startsWith('cat:')
}

/**
 * 面板落点入参：文件域与剧集域共用的联合类型。
 *
 * 存在理由：`MediaLibraryPanel` 同时被 `FilesPanel` 与 `SeriesPanel` 包裹，
 * 收的是同一类值。把它定义在 nav 而不是某个组件里 —— 它是导航契约的一部分，
 * 且「哪些值算合法落点」只有 nav 有资格定。
 */
export type PanelMode = FileMode | SeriesMode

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
  child: { fmode?: FileMode; dlFilter?: DlFilter; smode?: SeriesMode },
  smode?: SeriesMode,
): boolean {
  // 剧集下钻的「子项全灭」规则随剧集独立成域而消失：文件域里已没有下钻态。
  if (child.fmode !== undefined) return view === 'files' && child.fmode === fmode
  if (child.dlFilter !== undefined) return view === 'download' && child.dlFilter === dlFilter
  // BUG-905：剧集域子项（「收藏」）。`smode` 由调用方从 nav 透传 —— 与 fmode/dlFilter
  // 同构的「域内树选择」比较；父行选中态由 Sidebar 自行按 `smode === 'lib-series'` 判
  // （父子排他，BUG-306 / D19-⑤ 同一判据）。
  if (child.smode !== undefined) return view === 'series' && child.smode === smode
  return false
}
