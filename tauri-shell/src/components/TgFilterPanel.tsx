/**
 * 文字筛选结果面板（BUG-329，用户 2026-10-19 诉求②；BUG-341 起命中按**相册组**呈现）。
 *
 * 定位：一条筛选规则 = **一条虚拟监控频道**。用户原话「多次作为多条，不是单一过滤。
 * 一条相当于一条监控」——所以这里呈现的是一份**独立条目**的命中列表，不是「在某个
 * 频道里叠加了条件」。多条规则各自成条目、各自算命中，互不合并。
 *
 * 结果用途（同一轮裁定）：**筛出列表 + 手动勾选入库**。故本面板只做三件事——
 * 列出命中、勾选、提交入库；不自动入库、不改监控关系、不动已入库消息。
 *
 * 默认勾选口径沿用 BUG-327 的裁定：**缺字节 = 要下载的 ⇒ 默认全选**，用户只做减法。
 * 「手动勾选」指提交动作由用户触发，不是指初始零选中——零选中配灰按钮正是上一轮
 * 被投诉的形态（「选中的=要下载的，实际全部非选中」）。
 *
 * ## BUG-341：组是呈现与勾选的单位（用户「强调很多次」的缺陷）
 *
 * 活库实证：相册的组级 caption 只落在组内**一条**消息上（满员组 10 条仅 1 条带
 * caption）。旧链路三层都对「组」不负责——后端逐条匹配每组只现 1 行、前端平铺、
 * 入库只传 1 个 messageId ⇒ 组结构与组内内容双丢失。现在：
 *   - 后端 `filter_messages` 组内任一 member 匹配即整组入列，分页按单元（组永不跨页）；
 *   - 本面板把同一 `(channelId, groupId)` 的命中收敛成**一个相册行**（可展开看全部成员），
 *     无 group_id 的单条仍是单行；
 *   - 勾选 = **组级**（勾相册 = 整组，展开仅作预览）；提交时整组 messageIds 一次入队。
 *     组内已有字节的成员不下发（worker 侧 BUG-308 幂等兜底），只补缺的。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TgMonitorFilter, TgMonitorFilterHit } from '../types'
import type { LandingRow, PhotoTargets } from '../domains/tg/ingestLanding'
import { enqueueCacheTask, listTgMonitorFilterMessages } from '../api/tg'
import {
  findMediaItemIdsByRefs,
  findMediaItemsByRefs,
  moveItemToSlot,
  createSeries,
  getSeries,
  attachEpisodeImages,
  type ContentType,
} from '../api/media'
import { DialogShell } from './ui/dialog'
import { Input } from './ui/input'
import { TgHitDetail, TgHitRow } from './tg/TgHitUnit'
import { TG_CARD_SPEC, TgCardOpenInAppButton } from './tg/TgCardSpec'
import { t } from '../i18n'
import { cn } from '../lib/utils'
/* ★ BUG-1003 终局（docs/rules/tg-card-standard.md §4）：本面板此前手写了
   `<a target="_blank">` + ExternalLink 的「在浏览器打开」两处出口，以及相册成员行
   的第二套 JSX（96px tile + 12.5px 标题 + 手写 meta）。两者都是被禁止的规格外实现：
   外跳全部删除，成员行收进唯一模板 TgHitRow/TgHitDetail，尺寸/按钮一律走 TgCardSpec。 */
import { describeUiError } from '../lib/tgReason'
// BUG-1063：组内序预览与入库落位共用同一套区间解析 / 展开算法。
import { buildLandingRows, parseEpisodeRange } from '../domains/tg/ingestLanding'
import { Button } from './ui/button'

/**
 * BUG-965：传给批量入库弹窗的「组描述」。一个 HitUnit 一行，含组内视频的当前序，
 * 供弹窗做双层排序（组级改提交循环顺序、组内级改 messageIds 顺序）。
 */
export interface IngestGroupDesc {
  key: string
  channelId: number
  groupId?: string
  title: string
  count: number
  /** BUG-1051：只含视频（kind 恒 'video'）；图片已从视频顺序表剥离，走 photos。 */
  videos: { messageId: number; title: string; ep: number | null; kind: 'video' | 'photo' }[]
  /** BUG-1064：组内图片消息号，只用于下载 / 宿主视频绑定，不再是独立归属目标。 */
  photos: number[]
}

interface Props {
  filter: TgMonitorFilter
  /** 返回内容视图 */
  onClose: () => void
  /** 入库提交成功后回调（宿主据此刷新规则命中数 / 缓存任务态） */
  onIngested?: (queued: number) => void
  /**
   * BUG-595：批量入库前先确认**归到哪部剧**（与单条/相册同一个弹窗）。
   *
   * 返回 `null` = 用户取消，整批不入队（不留半批副作用）。
   * 未提供时退回「用规则名当标题」——纯 API 调用方（探针/脚本）不该被 UI 阻塞。
   */
  onChooseIngestTitle?: (
    defaultTitle: string,
    count: number,
    /** BUG-965：批量组描述（双层排序用）；纯 API 调用方不传 ⇒ 维持原序。 */
    groups?: IngestGroupDesc[],
  ) => Promise<{
    seriesId?: number
    title: string
    /** BUG-766：编号方案（弹窗编号区三选一），批量对每个单元分别生效 */
    numbering?: {
      mode: 'append' | 'byTitle' | 'fromStart' | 'custom'
      startNo?: number
      season: number
    }
    /** BUG-883：入库弹窗选定的批级内容类型；无 UI 的纯 API 调用方缺省 `main` */
    contentType?: ContentType
    /** BUG-965：组级提交顺序（元素 = IngestGroupDesc.key）；缺省 = 原 picked 顺序。 */
    groupOrder?: string[]
    /** BUG-965：每组组内消息号顺序（key = group key）；缺省 = 原升序。 */
    groupVideoOrder?: Record<string, number[]>
    /** BUG-1051：逐行落位真源（含图片 kind）；后端 explicitNumbering 时按此落位。 */
    landingRows?: LandingRow[]
    /** BUG-1051：图片归属目标；缺失 = 走后端默认锚图。 */
    photoTargets?: PhotoTargets
    /** BUG-1051：是否按 landingRows 显式落位。 */
    explicitNumbering?: boolean
  } | null>
  /**
   * §5 跳转唯一出口：命中 → 应用内定位（切频道 + 定位消息）。
   * **必填**：此前是可选 prop，宿主没接时「APP 内跳」整块消失，用户实测报障。
   */
  onOpenContent: (channelId: number, messageId: number) => void
}

/**
 * BUG-1162：一次入库单元「该下发哪些 messageId」的唯一判据（纯函数，可单测/真机直调）。
 *
 * 显式落位意图（第二季 / 从头编号 / 自定义起点 / 逐行落位）时，字节已在盘的成员
 * 也必须下发 —— 它们可能只落在第一季或还是散片，目标季仍缺槽位；后端对已登记
 * 条目幂等复用 media_item、只补 media_episode，不重下字节、不改标题。
 * 普通 append 维持 BUG-485 / BUG-766 原语义（只补缺字节成员）。
 *
 * `wireNumberingMode` 必须与 enqueueCacheTask 实际发出值同源：byTitle 在 wire 上
 * 就是 fromStart，因此这里不重复判 byTitle，而由调用方传转换后的值。
 */
export function selectIngestMessageIds(
  members: ReadonlyArray<{ messageId: number; downloaded: boolean }>,
  opts: {
    wireNumberingMode: string
    season: number
    explicitNumbering: boolean
    landingRowIds: ReadonlyArray<number>
    groupVideoOrder?: ReadonlyArray<number>
  },
): number[] {
  const explicitLanding =
    opts.season > 1 ||
    opts.explicitNumbering ||
    opts.wireNumberingMode === 'fromStart' ||
    opts.wireNumberingMode === 'custom' ||
    opts.landingRowIds.length > 0
  const ids = members
    .filter((m) => explicitLanding || !m.downloaded)
    .map((m) => m.messageId)
    .sort((a, b) => a - b)
  const order = opts.groupVideoOrder
  return order && order.length
    ? ids.slice().sort((a, b) => {
        const ia = order.indexOf(a)
        const ib = order.indexOf(b)
        return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib)
      })
    : ids
}

/**
 * BUG-1164：重归的**按 kind 分流**纯函数（CDP 真机直调做分支测试）。
 *
 * 分集槽位只收 video（DB 触发器 + 后端 422）；photo 的本家是集级挂图
 * `media_episode_image`，不是 episode 槽。旧实现把整组同源项全塞进
 * `moveItemToSlot`，第一条 photo 就撞触发器 → 500 裸串外抛。
 *
 * 语义：video 逐条落槽（保序）；photo 收集起来挂到**该单元第一个 video
 * 落位的 episode**；其它类型（audio/file）不猜目的地，进 rejected 明确报出。
 * unknown（by-ref 查不到 id）单独列出，不静默跳过。
 *
 * BUG-1165：**判据真源是落库 `media_item.kind`（byKind），不是 TG 消息 type**。
 * 3147 落库 photo 但消息标 video —— 按消息分流会塞进 video-only 槽位报 422。
 * byKind 缺省时才退回消息 type（仅用于未入库/后端未返 kinds 的旧栈兼容）。
 */
export function planReingestByKind(
  members: { ref: string; messageId: number; type?: string }[],
  byRef: Record<string, number>,
  byKind?: Record<string, string>,
): {
  videos: { id: number; ref: string }[]
  photos: number[]
  rejected: { ref: string; type: string }[]
  unknown: string[]
} {
  const videos: { id: number; ref: string }[] = []
  const photos: number[] = []
  const rejected: { ref: string; type: string }[] = []
  const unknown: string[] = []
  const ordered = [...members].sort((a, b) => a.messageId - b.messageId)
  for (const m of ordered) {
    const id = byRef[m.ref]
    if (typeof id !== 'number') { unknown.push(m.ref); continue }
    const kind = byKind?.[m.ref] ?? m.type
    switch (kind) {
      case 'video':
        videos.push({ id, ref: m.ref })
        break
      case 'photo':
        photos.push(id)
        break
      default:
        rejected.push({ ref: m.ref, type: kind ?? 'unknown' })
    }
  }
  return { videos, photos, rejected, unknown }
}

/**
 * BUG-1166：重归落位的**唯一真源**纯函数（CDP 真机直调做全 case 矩阵）。
 *
 * "几对应几"：用户指定起始集 N、目标季 S ⇒ 本单元第 i 条 video 精确落 (S, N+i)。
 * 起始集缺省（空/非法）⇒ 沿用「追加到目标剧末尾」旧语义（向后兼容 BUG-1109）。
 * 季号缺省 ⇒ 1。两条分支都必须确定、可复现，反向突变（写死季1 / 忽略起始集）须判红。
 */
export function planReingestLanding(
  videoCount: number,
  targetEpisodeCount: number,
  seasonInput: number | string,
  startInput: string | number,
): { season: number; episodes: number[]; mode: 'explicit' | 'append' } {
  const typedStart = typeof startInput === 'number' ? startInput : Number(startInput)
  const raw = typeof startInput === 'number' ? String(startInput) : startInput
  const explicit =
    raw.trim() !== '' && Number.isFinite(typedStart) && typedStart >= 1
      ? Math.floor(typedStart)
      : null
  const season = Math.max(1, Math.floor(Number(seasonInput) || 1))
  const mode: 'explicit' | 'append' = explicit == null ? 'append' : 'explicit'
  const start = explicit ?? (Math.max(0, targetEpisodeCount) + 1)
  const episodes = Array.from({ length: Math.max(0, videoCount) }, (_, i) => start + i)
  return { season, episodes, mode }
}

/** 命中行所属的**单元键**（与 `groupHits` 同一套规则）—— newcomers 判定用它对齐。 */
const unitKeyOf = (h: TgMonitorFilterHit) =>
  h.groupId != null ? `g:${h.channelId}:${h.groupId}` : `m:${h.channelId}:${h.messageId}`

/** 消息键：`<chatId>:<messageId>`（跨频道，故不能只用 messageId） */
const keyOf = (h: TgMonitorFilterHit) => `${h.channelId}:${h.messageId}`

/** 标题兜底：caption 首行 → 文件名 → 消息号。
 *  必须带文件名这一级：大量视频消息没有 caption、只有文件名（BUG-220），
 *  少了它命中行就是一排无名条目——「筛出来了」却看不出筛到了什么。 */
function hitTitle(h: TgMonitorFilterHit): string {
  const cap = (h.caption ?? '').split('\n')[0].trim()
  if (cap) return cap
  const name = (h.fileName ?? '').trim()
  if (name) return name
  return `#${h.messageId}`
}

/* §2：类型词由唯一模板 `cardTypeWord` / `TgMetaLine` 产出，此处不再保留第二份词表。 */

/** 每页**单元**数（BUG-341：limit 数相册/单条，不数消息——组永不被页边界切开）。
 *  旧版 200 是消息数口径；组级分页后 200 个相册一页渲染过重，取 50。 */
const PAGE_SIZE = 50

/** 呈现单元（BUG-341）：一个相册（groupId 非空）或一条单消息。 */
interface HitUnit {
  /** `g:<chatId>:<groupId>` / `m:<chatId>:<messageId>` —— 勾选与展开的唯一键 */
  key: string
  channelId: number
  /** BUG-345：string（group_id > JS 2^53，number 过 JSON 界丢精度） */
  groupId?: string
  /** 组内全部消息（单条单元 = 1 项）；顺序 = 后端返回序（组内 message_id 降序） */
  members: TgMonitorFilterHit[]
}

/** 把平铺命中收敛成单元（保序：后端保证同单元相邻，首次出现序即单元序）。 */
function groupHits(hits: TgMonitorFilterHit[]): HitUnit[] {
  const out: HitUnit[] = []
  const idx = new Map<string, HitUnit>()
  for (const h of hits) {
    const key = h.groupId != null ? `g:${h.channelId}:${h.groupId}` : `m:${h.channelId}:${h.messageId}`
    let u = idx.get(key)
    if (!u) {
      u = { key, channelId: h.channelId, groupId: h.groupId ?? undefined, members: [] }
      idx.set(key, u)
      out.push(u)
    }
    u.members.push(h)
  }
  return out
}

/** 单元标题：组内第一条带 caption 的（相册标题只落在那一条上）→ 文件名 → 相册计数。 */
function unitTitle(u: HitUnit): string {
  for (const m of u.members) {
    const cap = (m.caption ?? '').split('\n')[0].trim()
    if (cap) return cap
  }
  for (const m of u.members) {
    const name = (m.fileName ?? '').trim()
    if (name) return name
  }
  return t('tg.albumN', { n: u.members.length })
}

export function TgFilterPanel({ filter, onClose, onIngested, onChooseIngestTitle, onOpenContent }: Props) {
  const [hits, setHits] = useState<TgMonitorFilterHit[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  /** 还有没有下一页（满一页单元才可能有；短页 = 到底） */
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 勾选态 = **单元键**集合（BUG-341：组是勾选单位） */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [ingesting, setIngesting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /** 已展开（就地预览）的单元（BUG-151 范式：点行 = 展开，勾选/入库是各自独立的动作） */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  /** §2/§5：相册成员行也吃唯一模板，因此每条成员都有独立展开态（含 APP 内定位）。 */
  const [memberExpanded, setMemberExpanded] = useState<Set<string>>(new Set())
  /** 首屏默认全选是否已执行（翻页增量勾选不得重跑它，否则用户的减法被还原） */
  const didInitSelect = useRef(false)
  /** 用户显式改过勾选的单元（BUG-341：翻页把同一相册的后续成员带回来时，
   *  不得把用户减掉的勾选静默还原——增量只补没被用户碰过的单元）。 */
  const touchedRef = useRef<Set<string>>(new Set())
  /** 本会话内已提交入库的单元键（BUG-485）。提交即终态：不再是待办、不可再勾、
   *  翻页/新命中并入也不得勾回——重复提交只靠后端幂等兜底 = 让错误状态可表达。 */
  const [submitted, setSubmitted] = useState<Set<string>>(new Set())
  /**
   * BUG-1109：已入库条目的「修正归属」目标单元键（null = 弹窗关闭）。
   * 语义（用户 2026-11-20 定稿）：已入库行才可点；触发 → 选**新剧集** → 把该单元
   * 全部消息（视频 / 图片 / 内容三类同源）**重归**到新剧集的媒体库。
   * 重归走 `moveItemToSlot`（只改归属 / 槽位，不碰标题 ⇒ 标题禁止回退）。
   */
  const [reingestKey, setReingestKey] = useState<string | null>(null)
  /** 弹窗选定的目标剧集（BUG-1109：修正的对象是剧集归属，不是内容类型）。 */
  const [reingestSeries, setReingestSeries] = useState<{ seriesId?: number; title: string } | null>(null)
  /* BUG-1166：重归落位目标 —— 用户必须能指定「几对应几」，不再只能追加到末尾。
   * 季号缺省 1；起始集号缺省空串 = 沿用旧的「目标剧 episodeCount + 1」追加语义
   * （向后兼容）。一旦填入 N，本单元第 i 条 video 精确落 (season, N + i)。 */
  const [reingestSeason, setReingestSeason] = useState(1)
  const [reingestStartNo, setReingestStartNo] = useState('')
  const [reingesting, setReingesting] = useState(false)
  /**
   * BUG-1109 复报：入口真源必须是「媒体库已登记」，不能是 `downloaded`。
   * 后者只证明 TG 字节在盘，相册里大量已下载但未登记的消息会误挂「修正归属」，
   * 点开后又因查不到 item 报错 —— 用户看到的就是「修了不存在的对象」。
   */
  const [ingestedByRef, setIngestedByRef] = useState<Record<string, number>>({})
  const ingestRefsSeqRef = useRef(0)

  const units = useMemo(() => groupHits(hits), [hits])

  /** 一次请求查出当前页全部单元的登记态；晚到响应用序号丢弃，避免竞态覆盖。 */
  useEffect(() => {
    const refs = units.flatMap((u) =>
      u.members.map((m) => `${u.channelId}:${m.messageId}`),
    )
    const seq = ingestRefsSeqRef.current + 1
    ingestRefsSeqRef.current = seq
    if (refs.length === 0) {
      setIngestedByRef({})
      return
    }
    let cancelled = false
    void findMediaItemIdsByRefs('tg', refs)
      .then((ids) => {
        if (!cancelled && seq === ingestRefsSeqRef.current) setIngestedByRef(ids)
      })
      .catch(() => {
        if (!cancelled && seq === ingestRefsSeqRef.current) setIngestedByRef({})
      })
    return () => { cancelled = true }
  }, [units])

  /** BUG-1109：组内落位顺序 = TG 发布序（messageId 升序），不是 itemId 升序。 */
  const unitRefs = useCallback(
    (u: (typeof units)[number]) =>
      u.members
        .map((m) => ({
          ref: `${u.channelId}:${m.messageId}`,
          messageId: m.messageId,
          type: m.type, // BUG-1164：重归按 kind 分流（video→槽位 / photo→挂图）
        }))
        .sort((a, b) => a.messageId - b.messageId),
    [],
  )

  /**
   * BUG-1109：dev-only 验收钩子 —— CDP 直接打开「修正归属」确认弹窗并注入目标剧集，
   * 免去真栈里命中一行已入库单元、再走宿主选剧集弹窗的多层不确定时序。
   * 与 `__debugIngest` 同约定：`import.meta.env.DEV=false` 时整段 tree-shake。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__debugReingest = {
      open: (key: string, seriesId: number | undefined, title: string, season?: number, startNo?: number) => {
        setReingestKey(key)
        setReingestSeries({ seriesId, title })
        setReingestSeason(season ?? 1)
        setReingestStartNo(startNo == null ? '' : String(startNo))
      },
      units: () => units.map((u) => ({ key: u.key, members: u.members.length })),
      ingested: () => ingestedByRef,
    }
    return () => { delete (window as unknown as Record<string, unknown>).__debugReingest }
  }, [units, ingestedByRef])

  /**
   * BUG-437：命中列表必须跟着监控内容走 —— 「显示总的全部数据」。
   *
   * 两个原本都断掉的连接现已接上：
   *   ① `TgPanel` 的增量同步 effect 之前把「在看筛选规则」排除在外（守卫只看
   *      `selectedId`），规则视图里一轮都不跑；现在它也会跑 ⇒ 本面板拿到的
   *      `filter.hits` 会跟着长；
   *   ② 本面板原来只在挂载/换规则时取一次首屏。现在监听单元总数：`hits` 比上次
   *      取数时的基线**增长** ⇒ 判定有新增命中 ⇒ 拉一次首屏并**就地并入**。
   *
   * 为什么只在数字增长时才拉：常态轮询 50 个单元（每个都带缩略图请求）是纯浪费；
   * 计数是服务端现算的便宜数字（`count_filter_hits`），用它当闸门，一次新增只付
   * 一次列表钱。
   *
   * 为什么不自动重选：勾选是工作台态（默认全选、用户做减法，BUG-327/341）。
   * 并入时沿用 `loadMore` 的同一套增量规则 —— 只补**没被用户碰过**的单元，
   * 用户显式取消过的绝不静默勾回。
   */
  const hitsRef = useRef<TgMonitorFilterHit[]>([])
  useEffect(() => {
    hitsRef.current = hits
  }, [hits])
  /** 上一次取数时看到的单元总数（服务端口径，`count_filter_hits`）——增长 = 有新命中。 */
  const hitsBaselineRef = useRef<number | null>(null)
  const headBusyRef = useRef(false)
  /** 事后新来的单元（同一次会话内用于视觉区分：勾选框描边强调色）。 */
  const [newUnitKeys, setNewUnitKeys] = useState<Set<string>>(new Set())

  const pullNewHead = useCallback(async () => {
    if (headBusyRef.current) return
    headBusyRef.current = true
    try {
      // 无游标 = 最新一页；新命中永远在头部（列表按 新→旧）。
      const items = await listTgMonitorFilterMessages(filter.id, PAGE_SIZE)
      const known = new Set(groupHits(hitsRef.current).map((u) => u.key))
      const incoming = groupHits(items)
      const fresh = incoming.filter((u) => !known.has(u.key))
      if (fresh.length === 0) return
      const freshKeys = new Set(fresh.map((u) => u.key))
      // 只把**新单元自己的行**前置；已在列表里的行保持原对象引用 ⇒ 不触发它们重渲染。
      const rows = items.filter((h) => freshKeys.has(unitKeyOf(h)))
      setHits((prev) => [...rows, ...prev])
      setNewUnitKeys((prev) => {
        const next = new Set(prev)
        for (const k of freshKeys) next.add(k)
        return next
      })
      // 与 loadMore 同一把尺子：缺字节 = 要下载的 ⇒ 默认入选，用户碰过的不还原。
      // BUG-485：已提交单元同属终态，并入时也不得勾回。
      setSelected((prev) => {
        const next = new Set(prev)
        for (const u of fresh) {
          if (touchedRef.current.has(u.key)) continue
          if (submitted.has(u.key)) continue
          if (u.members.some((m) => !m.downloaded)) next.add(u.key)
        }
        return next
      })
    } catch {
      // BUG-167 纪律：后台并入失败不打脸现有列表（列表本身仍是自洽的旧数据）。
    } finally {
      headBusyRef.current = false
    }
  }, [filter.id, submitted])

  /**
   * BUG-437：监控推来的新命中**就地并入**，不再让用户「退出重进」才看得到。
   * 只在总数比基线增长时触发（闸门用的是服务端那个便宜计数，不是整列表）。
   */
  useEffect(() => {
    const base = hitsBaselineRef.current
    if (base === null || loading) return
    if (filter.hits > base) {
      hitsBaselineRef.current = filter.hits
      void pullNewHead()
    }
  }, [filter.hits, loading, pullNewHead])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setNotice(null)
    setExpanded(new Set())
    setHits([])
    setHasMore(false)
    setNewUnitKeys(new Set())
    // 换规则 = 新工作台：默认全选态复位，「新来的」标记也要清零（否则上一规则的
    // 视觉强调会随新列表延续下来），等首屏到位后重来（见下方 didInitSelect）。
    didInitSelect.current = false
    touchedRef.current = new Set()
    setSubmitted(new Set()) // BUG-485：submitted 是工作台态，随换规则复位
    hitsBaselineRef.current = null
    void (async () => {
      try {
        const items = await listTgMonitorFilterMessages(filter.id, PAGE_SIZE)
        if (!cancelled) {
          setHits(items)
          // hasMore 按**单元**数判（满页单元 ⇒ 可能有下一页）。
          setHasMore(groupHits(items).length === PAGE_SIZE)
          // BUG-437：首屏到位即钉基线；此后 `filter.hits` 高于它 ⇒ 有新命中进来。
          // 用**服务端总数**而不是已渲染数做基线：Pagination 时 `hits` 恒大于已加载，
          // 拿后者比较会变成「每次都以为有新内容」的轮询。
          hitsBaselineRef.current = filter.hits
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [filter.id])

  /** 「加载更多」（BUG-341 单元级分页）：游标仍取当前列表最后一行的复合三元组，
   *  后端据此解析该行所属单元并从**该单元之后**续页——组永远不会被切成两半。 */
  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return
    const last = hits[hits.length - 1]
    if (!last || last.date === undefined) {
      setHasMore(false)
      return
    }
    setLoadingMore(true)
    try {
      const items = await listTgMonitorFilterMessages(filter.id, PAGE_SIZE, {
        date: last.date,
        channelId: last.channelId,
        messageId: last.messageId,
      })
      setHits((prev) => [...prev, ...items])
      // 翻页**不重置**已选（BUG-327「用户只做减法」）：用户翻页前取消的勾选
      // 不能被「加载更多」静默还原——那等于替用户把减法加回去。新页只做
      // 增量默认勾选（缺字节 = 要下载的），老页的勾选态原样带过去；
      // 且跳过用户显动过的单元（BUG-341：同相册跨页带回时不得还原）。
      const fresh = groupHits(items)
      setSelected((prev) => {
        const next = new Set(prev)
        for (const u of fresh) {
          if (touchedRef.current.has(u.key)) continue
          if (submitted.has(u.key)) continue // BUG-485：已提交单元是终态，不得勾回
          if (u.members.some((m) => !m.downloaded)) next.add(u.key)
        }
        return next
      })
      // hasMore 与首屏同判据：本页满单元才可能有下一页（后端 limit 即单元数）。
      setHasMore(fresh.length === PAGE_SIZE)
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
      setHasMore(false)
    } finally {
      setLoadingMore(false)
    }
  }, [hits, loadingMore, hasMore, filter.id, submitted])

  const toggleExpand = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  /** 可勾选 = 组内还有缺字节成员、且本会话尚未提交过的单元（图片同样可下载；
   *  是否进「剧集」由后端 kind 预切决定）。整组已入库或已提交的单元不再可勾。 */
  const selectableUnits = useMemo(
    () => units.filter((u) => !submitted.has(u.key) && u.members.some((m) => !m.downloaded)),
    [units, submitted],
  )

  // 默认全选可入库单元（BUG-327 裁定：选中的 = 要下载的，用户只做减法）。
  // 只在**首屏到位后执行一次**：不能随 `units` 变化重跑——翻页追加新单元时
  // 那会把用户已取消的勾选全部还原（见 loadMore 的增量合并）。
  useEffect(() => {
    if (didInitSelect.current || loading || units.length === 0) return
    didInitSelect.current = true
    setSelected(new Set(selectableUnits.map((u) => u.key)))
  }, [loading, units, selectableUnits])

  const allChecked = selectableUnits.length > 0 && selectableUnits.every((u) => selected.has(u.key))
  const someChecked = selectableUnits.some((u) => selected.has(u.key))
  const selectAllRef = useRef<HTMLInputElement>(null)
  // 半选只能走 DOM 属性：`<input checked>` 表达不了 indeterminate，
  // 半选与「没选」长得一模一样，用户会以为自己没勾上（BUG-327）。
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someChecked && !allChecked
  }, [someChecked, allChecked])

  const toggle = useCallback((key: string) => {
    touchedRef.current.add(key)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const toggleAll = useCallback(() => {
    for (const u of selectableUnits) touchedRef.current.add(u.key)
    setSelected(allChecked ? new Set() : new Set(selectableUnits.map((u) => u.key)))
  }, [allChecked, selectableUnits])

  /**
   * 提交入库：按**单元**一组一次请求（BUG-341；组 = 相册，即用户口径的「组数据」）。
   *
   * 之前按 `channelId` 把所有命中拍平成一个任务——同一频道里的多个相册被混成一条，
   * 相册结构丢失。现在以 `(channelId, groupId)` 为分组键：同一个相册的命中合并成
   * 一个带 `groupId` 的缓存任务（保留相册结构），无 `groupId` 的单条自成一组。
   * 图片照常入缓存；能否成「剧集」由后端 `file_items_into_series` 的 kind 预切
   * 决定，与是否勾选无关。
   *
   * 下发的 messageIds = 组内**缺字节**的成员（已有字节的不重下；worker 侧
   * BUG-308 对已登记条目幂等跳过，只补缺的）。
   *
   * `POST /api/tg/cache/tasks` 一次只接受一个 `chatId`（`EnqueueCacheReq`），
   * 跨频道批量只能拆开——这不是本面板能绕过的。
   */
  const ingest = useCallback(async () => {
    const picked = units.filter((u) => selected.has(u.key))
    if (picked.length === 0) {
      setNotice(t('tg.filterIngestNone'))
      return
    }
    // BUG-595：先确认归到哪部剧（同一个弹窗）。取消 ⇒ 整批不入队，
    // 不留「一半已入队、一半没入」的中间态。
    const defaultTitle = (filter.keyword || filter.label || '').trim()
    // BUG-965 / BUG-1063：组内序预览直接读 buildLandingRows，不再由本地单数字正则另算。
    const groupDescs: IngestGroupDesc[] = picked.map((u) => {
      const missing = u.members.filter((m) => !m.downloaded)
      const photoMembers = missing.filter((m) => m.type === 'photo')
      const videoMembers = missing
        .filter((m) => m.type !== 'photo')
        .sort((a, b) => a.messageId - b.messageId)
      const seeds = videoMembers.map((m) => {
        const { hint, hintEnd } = parseEpisodeRange(m.caption || m.fileName)
        return { messageId: m.messageId, kind: 'video' as const, hint, hintEnd }
      })
      // BUG-1066：组内序只展示标题解析出的相对位置；用 byTitle 保留「13-14 ⇒ EP13/EP14」，
      // 追加偏移由真正入库弹窗的目标季决定，不能在筛选区提前套用。
      const landing = buildLandingRows(seeds, {
        numbering: 'byTitle',
        startNo: 1,
        epMaxInSeason: 0,
        hasChosenSeries: false,
      })
      return {
        key: u.key,
        channelId: u.channelId,
        groupId: u.groupId,
        title: (u.members.find((m) => (m.caption || '').trim())?.caption || filter.keyword || filter.label || '')
          .split('\n')[0].trim() || u.key,
        count: missing.length,
        videos: videoMembers.map((m, i) => ({
          messageId: m.messageId,
          title: (m.caption || m.fileName || `#${m.messageId}`).split('\n')[0].trim(),
          ep: landing[i]?.episodeNo || null,
          kind: 'video' as const,
        })),
        // BUG-1064：图片只随宿主视频落位；这里只保留消息号用于下载与顺序绑定，不再作为独立归属目标。
        photos: photoMembers.map((m) => m.messageId).sort((a, b) => a - b),
      }
    })
    const choice = onChooseIngestTitle
      ? await onChooseIngestTitle(defaultTitle, picked.length, groupDescs)
      : { title: defaultTitle }
    if (!choice) return
    setIngesting(true)
    setNotice(null)
    let queued = 0
    const failures: string[] = []
    const succeededKeys: string[] = []
    // BUG-965：组级提交顺序 —— 弹窗 groupOrder 决定遍历次序；缺省 = 原 picked 顺序。
    const orderedPicked = choice.groupOrder?.length
      ? [...picked].sort((a, b) => {
          const ia = choice.groupOrder!.indexOf(a.key)
          const ib = choice.groupOrder!.indexOf(b.key)
          return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib)
        })
      : picked
    // BUG-1162 补漏：wire 上的编号模式是唯一真源（byTitle 在发给后端时就是
    // fromStart）—— 下发判据与后端 explicit_landing 必须读同一个值，否则
    // 「前端没放行已下载成员、后端却有目标季判据」两半截再次裂开。
    const wireNumberingMode =
      choice.numbering?.mode === 'byTitle' ? 'fromStart' : choice.numbering?.mode ?? 'append'
    const season = choice.numbering?.season ?? 1
    const landingRowIds = (choice.landingRows ?? []).map((r) => r.messageId)
    for (const u of orderedPicked) {
      // 组 = 入库单位：整组缺字节成员一次入队（不是「匹配到的那一条」）。
      // ★ BUG-766（用户「倒置顺序视频」）：members 是后端返回序（message_id **降序**，
      //   新→旧）——直接落位会把最新一条编成 EP1（整组倒置）。这里强制排成
      //   message_id **升序**（发布序，旧→新），与 feed 相册的默认序一致。
      // BUG-965：组内序若被弹窗改过（groupVideoOrder[u.key]），以用户顺序为准；
      // 否则保留原升序。缺字节成员过滤在弹窗侧已完成，这里按 order 重排同一集合。
      // BUG-1162：下发判据唯一真源（已下载成员是否随显式落位一起走，见函数注释）。
      const ids = selectIngestMessageIds(u.members, {
        wireNumberingMode,
        season,
        explicitNumbering: Boolean(choice.explicitNumbering),
        landingRowIds,
        groupVideoOrder: choice.groupVideoOrder?.[u.key],
      })
      if (ids.length === 0) continue
      try {
        const r = await enqueueCacheTask({
          chatId: u.channelId,
          messageIds: ids,
          groupId: u.groupId,
          // BUG-436 补强：筛选入库时把用户打的筛选文字作为标题兜底传下去
          // （引擎在 caption / 组内共用 caption 都缺时用作标题）。
          titleHint: choice.title,
          // BUG-595：剧名由弹窗确定（只当名字，不当身份；键仍由引擎按
          // 「剧名 → 组 → 消息号」推导，见 BUG-596）。
          seriesHint: choice.title,
          ...(choice.seriesId ? { seriesId: choice.seriesId } : {}),
          /* ★ BUG-766 / BUG-1066：UI 四选一互斥；后端 enum 仍三值，byTitle 已写进 landingRows。 */
          numberingMode: wireNumberingMode,
          numberingStart: choice.numbering?.startNo,
          seasonNo: season,
          /* BUG-883：与单条 / 相册入库同一个弹窗选定的内容类型，逐单元下发。 */
          contentType: choice.contentType ?? 'main',
          /* ★ BUG-1051：显式落位真源 + 图片归属，按本组消息号切片后下发。 */
          ...(choice.explicitNumbering
            ? {
                explicitNumbering: true,
                landingRows: (choice.landingRows ?? []).filter((r) => ids.includes(r.messageId)),
                ...(choice.photoTargets
                  ? {
                      photoTargets: {
                        ...choice.photoTargets,
                        messageIds: choice.photoTargets.messageIds.filter((m) => ids.includes(m)),
                      },
                    }
                  : {}),
              }
            : {}),
          // BUG-596：**不再传 `seriesKey` / `seriesHint`**。
          //
          // 旧实现把「筛选规则 id」当剧集身份（`tg:filter:{id}`），于是一条规则命中的
          // 每个相册都被并进同一部剧 —— 生产库 series 959 实证 23 集、三部不同作品。
          // 现在交给引擎按「剧名 → 组 → 消息号」推导：每个相册一部剧，集号各自从 1 起。
          // 剧集标题由入库弹窗（BUG-595）确定，届时再恢复 `seriesHint`（只当名字，
          // 不再当身份）。
        })
        succeededKeys.push(u.key)
        if (!r?.alreadyIngested) queued += ids.length
      } catch (e) {
        failures.push(e instanceof Error ? e.message : String(e))
      }
    }
    setIngesting(false)
    if (failures.length > 0) {
      // 如实报错：不能把「有一部分没提交成功」显示成「已提交」。
      setNotice(failures[0])
      return
    }
    // BUG-485：提交成功 = 这些单元在本面板的终态。移出选中（计数与按钮随之归零，
    // 「入库选中」不再可点）、记入 submitted（不可再勾、翻页/并入不得勾回、行级徽标）。
    if (succeededKeys.length > 0) {
      setSubmitted((prev) => new Set([...prev, ...succeededKeys]))
      setSelected((prev) => {
        const next = new Set(prev)
        for (const k of succeededKeys) next.delete(k)
        return next
      })
    }
    setNotice(queued === 0 ? t('tg.filterIngestNone') : t('tg.filterIngestDone', { n: queued }))
    onIngested?.(queued)
  }, [units, selected, onIngested, t])

  /**
   * BUG-1109 复报：修正只认「媒体库已登记条目」。
   *
   * 顺序是硬约束：先按 ref 证明视频 / 图片 / 内容全部已入库，再碰目标剧集。
   * 旧实现先建剧集再查 item，查不到就留下一个空剧集并报错 —— 用户看到的是
   * 「修了不存在的对象、没头没尾」。现在任何一条未登记都直接拒绝，零写入。
   *
   * 真重归仍走 `moveItemToSlot`：只改归属 / 槽位，不写 `media_item.title`，
   * 因此标题不会回退；组内顺序按 TG 发布序而非 itemId 数值序。
   */
  const confirmReingest = useCallback(async () => {
    if (!reingestKey || !reingestSeries) return
    const u = units.find((x) => x.key === reingestKey)
    if (!u) {
      setReingestKey(null)
      return
    }
    setReingesting(true)
    setNotice(null)
    try {
      const ordered = unitRefs(u)
      /* BUG-1165：一次拿 ids + 落库 kind。判据必须用 media_item.kind，
       * 不用 TG 消息 type（消息标 video 而落库 photo 时会误送 video-only 槽位）。 */
      const found = await findMediaItemsByRefs('tg', ordered.map((x) => x.ref))
      const byRef = found.ids
      /* BUG-1164：按 kind 分流——分集槽只收 video，photo 走集级挂图。
       * 这与后端 422 兜底是一体两面：前端不把注定失败的请求发出去，
       * 后端对绕过前端的调用仍给可操作 4xx（不再 500 裸串）。 */
      const plan = planReingestByKind(ordered, byRef, found.kinds)
      if (plan.unknown.length > 0) {
        throw new Error(t('tg.filterReingestPartialMissing', { n: plan.unknown.length }))
      }
      if (plan.rejected.length > 0) {
        throw new Error(t('tg.filterReingestUnsupportedType', {
          types: [...new Set(plan.rejected.map((x) => x.type))].join(', '),
        }))
      }
      if (plan.videos.length === 0 && plan.photos.length === 0) return

      // 目标剧集：选了已有就用它，否则用弹窗给出的真标题新建（标题禁止回退）。
      let targetSeriesId = reingestSeries.seriesId
      if (!targetSeriesId) {
        const made = await createSeries({ title: reingestSeries.title })
        targetSeriesId = made.id
      }
      const target = await getSeries(targetSeriesId)
      /* BUG-1166：几对应几 —— 落位判据唯一真源 planReingestLanding：
       * 用户指定起始集就精确落 (季, N+i)；否则沿用「目标剧末尾追加」（兼容 BUG-1109）。 */
      const landing = planReingestLanding(
        plan.videos.length, target.episodeCount ?? 0, reingestSeason, reingestStartNo,
      )

      // 串行重归：同段落同一集时先到者为主源，顺序必须确定。
      // BUG-1127：每个 moveItemToSlot 自带 reqId + trace；这里只按稳定 code 收敛文案。
      let photoHostEpisode: number | null = null
      for (let i = 0; i < plan.videos.length; i += 1) {
        const rep = await moveItemToSlot(
          plan.videos[i].id, targetSeriesId, landing.episodes[i], landing.season,
        )
        if (photoHostEpisode === null) photoHostEpisode = rep.targetEpisodeId
      }
      // 图片挂到本单元第一个视频落位的集；纯图单元没有槽位宿主 → 明确报出，不静默丢。
      if (plan.photos.length > 0) {
        if (photoHostEpisode === null) {
          throw new Error(t('tg.filterReingestPhotoNoHost'))
        }
        // replace-all 语义：先读该集已有挂图，追加本次图片（不覆盖既有挂图）。
        const host = target.episodes.find((e) => e.id === photoHostEpisode)
        const existingImages = (host?.images ?? []).map((im) => im.itemId)
        await attachEpisodeImages(photoHostEpisode, [...existingImages, ...plan.photos])
      }
      setNotice(t('tg.filterReingestDone', {
        n: plan.videos.length + plan.photos.length,
        title: reingestSeries.title,
      }))
      setReingestKey(null)
      setReingestSeries(null)
      onIngested?.(0)
    } catch (e) {
      // BUG-1127：后端对「孤儿条目（已入库但无分集槽位）」返回 409 +
      // code=item-not-in-any-episode。原始技术串（`API misuse`/状态码）不直出，
      // 换成用户可操作的中文提示；其余错误保留原 message（已含端点，可调试）。
      const err = e as Error & { code?: string }
      if (err?.code === 'item-not-in-any-episode') {
        setNotice(t('tg.filterReingestOrphan'))
      } else {
        setNotice(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setReingesting(false)
    }
    /* BUG-1167：这两个 state 必须进依赖数组。用户流程是「先打开弹窗（季1/起点空）
     * → 再在输入框填 2/7」——只改 state 不改 reingestKey/Series。若漏掉，confirm 仍是
     * open 时创建的旧闭包，读到 1/''，发出的 wire 变季1末尾追加，用户填的 2/7 被吞。 */
  }, [reingestKey, reingestSeries, reingestSeason, reingestStartNo, units, onIngested, t, unitRefs])

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="tg-filter-panel">
      <header className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 px-3 py-2.5">
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={onClose}
          data-testid="tg-filter-back"
        >
          ← {t('tg.filterBack')}
        </Button>
        <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-fg-strong">
          {t('tg.filterTitle', { label: filter.label })}
        </h3>
        <span className="shrink-0 rounded-md border border-border-subtle px-2 py-0.5 text-[12px] tabular-nums text-fg-mid">
          {t('tg.filterHits', { n: units.length })}
        </span>
      </header>

      <div className="shrink-0 border-b border-border-subtle/60 px-3 py-1.5 text-[12px] text-muted">
        {/* label≡keyword 去重（BUG-330 v3）：两者相同时副条只留匹配说明，
            不再渲染第二串与标题完全相同的关键词（用户「同一文字显示 2 串」）。 */}
        {filter.label === filter.keyword
          ? t('tg.filterMatchOn')
          : `“${filter.keyword}” · ${t('tg.filterMatchOn')}`}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" data-testid="tg-filter-hits">
        {loading ? (
          <p className="px-2 py-6 text-center text-[13px] text-muted">{t('tg.filterLoading')}</p>
        ) : error ? (
          /*
           * 失败串不直出（BUG-088/094/111 + 2026-11-13 裁定）：接口原文（含 chat/msg 号、
           * 传输层英文）由 `describeUiError` 折成一句人类摘要；原文留在控制台日志。
           */
          <p className="px-2 py-6 text-center text-[13px] text-danger" data-testid="tg-filter-error">
            {describeUiError(error, t)}
          </p>
        ) : units.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-muted">{t('tg.filterNoHits')}</p>
        ) : (
          units.map((u) => {
            const k = u.key
            const checked = selected.has(k)
            const open = expanded.has(k)
            const isAlbum = u.groupId != null
            // 可勾 = 组内还有缺字节成员、且本会话未提交（BUG-485：已提交 = 终态，
            // 与整组已入库同属不可勾；并给「已提交」徽标，不静默装没发生）。
            const pickable = !submitted.has(k) && u.members.some((m) => !m.downloaded)
            // BUG-1109 复报：只有整组都在媒体库登记时才挂「修正归属」。
            // downloaded 只证明 TG 字节在盘，不等于已入库 —— 两者必须分开。
            const ingestedCount = !pickable
              ? unitRefs(u).filter((x) => typeof ingestedByRef[x.ref] === 'number').length
              : 0
            const canReingest = !pickable && ingestedCount === u.members.length
            const isNew = newUnitKeys.has(k)
            const newest = u.members.reduce<TgMonitorFilterHit | null>(
              (acc, m) => (acc == null || (m.date ?? 0) > (acc.date ?? 0) ? m : acc),
              null,
            )
            const totalSize = u.members.reduce((sum, m) => sum + (m.size ?? 0), 0)
            // BUG-768：折叠行与查询命中行同一模板（缩略图先行）。封面取首个媒体成员
            // （相册 caption 只落在一条成员上，可看的封面同理取首个图/视频）。
            const thumbM = u.members.find((m) => m.type === 'photo' || m.type === 'video')
            // BUG-563：视频/音频时长。单条 = 该消息时长；相册 = 成员时长之和
            // （相册口径下「这组视频一共多长」是用户决策要看的信息）。
            const totalDuration = u.members.reduce((sum, m) => sum + (m.duration ?? 0), 0)
            return (
              <div
                key={k}
                data-testid={isAlbum ? 'tg-filter-group' : 'tg-filter-hit'}
                // BUG-437：会话内新到的命中标出来（用户要「新数据用其他颜色标识」）。
                // 只是标记、不改变可用性 —— 它照样能勾、能入库，与老命中的差别只在眼睛。
                data-new-hit={isNew ? '1' : undefined}
                className={cn(
                  'rounded-md transition-colors',
                  checked && 'bg-accent/5',
                  isNew && 'ring-1 ring-accent/50',
                )}
              >
                {/* ★ BUG-768（用户三报「我说的是一套模板的样式」）：折叠行与查询命中行
                    渲染**同一个** `TgHitRow`（`components/tg/TgHitUnit.tsx`）——
                    结构、字段、meta 顺序只有一份；差异只走插槽：
                    lead=勾选框（组级，BUG-341）、tail=源链接（BUG-563）。 */}
                <TgHitRow
                  item={{
                    channelId: u.channelId,
                    // 缩略图取首个媒体成员（相册 caption/封面只落在一条成员上），
                    // 单条单元 = 自身
                    messageId: thumbM?.messageId ?? u.members[0].messageId,
                    type: thumbM?.type ?? u.members[0].type,
                    title: unitTitle(u),
                    caption: thumbM?.caption ?? u.members[0]?.caption,
                    channelTitle: u.members[0]?.channelTitle,
                    size: totalSize,
                    duration: totalDuration,
                    date: newest?.date,
                    downloaded: !pickable,
                  }}
                  open={open}
                  onToggle={() => toggleExpand(k)}
                  onOpenContent={onOpenContent}
                  albumN={isAlbum ? u.members.length : undefined}
                  status={
                    /* BUG-485：不可勾有两种语义，不混成一个「已下载」——
                       本会话提交过 = 「已提交」（等后台落盘），整组已有字节 = 「已下载」。 */
                    submitted.has(k) ? (
                      <span className="text-success" data-testid="tg-filter-submitted">
                        {t('tg.filterSubmittedTag')}
                      </span>
                    ) : !pickable ? (
                      <span className="flex items-center gap-1.5">
                        <span className="text-success">{t('tg.downloaded')}</span>
                        {/* BUG-1109 复报：入口只认整组已登记（video/photo/content 同口径）。
                            复选框仍不可勾（勾选==选择下载），这里只改剧集归属与槽位。 */}
                        {canReingest ? (
                          <button
                            type="button"
                            data-testid="tg-filter-reingest"
                            className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10.5px] text-fg-mid hover:bg-surface-2"
                            onClick={() => {
                              if (!onChooseIngestTitle) return
                              const unit = units.find((x) => x.key === k)
                              const n = unit?.members.length ?? 1
                              void onChooseIngestTitle(unitTitle(unit ?? units[0]), n).then((c) => {
                                if (!c) return
                                setReingestKey(k)
                                setReingestSeries({ seriesId: c.seriesId, title: c.title })
                                // BUG-1166：每次重归都从「季1 / 末尾追加」默认起，避免上次填的号残留。
                                setReingestSeason(1)
                                setReingestStartNo('')
                              })
                            }}
                          >
                            {t('tg.filterReingest')}
                          </button>
                        ) : null}
                      </span>
                    ) : null
                  }
                  lead={
                    /* 勾选区是独立热区：点行 = 展开预览，不再整行劫持勾选。
                        BUG-341：勾选 = **组级**——勾相册即整组，展开仅作预览。 */
                    <label
                      className={cn(
                        'flex shrink-0 cursor-pointer items-center pt-0.5',
                        !pickable && 'cursor-default',
                      )}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={checked}
                        disabled={!pickable}
                        onChange={() => toggle(k)}
                        aria-label={t('tg.filterSelectRow')}
                      />
                    </label>
                  }
                  tail={
                    /* §4/§5：右端动作 = 应用内打开（单元锚定组内最新一条），
                       取代此前被禁止的 `<a target="_blank">` 浏览器外跳。 */
                    newest != null ? (
                      <TgCardOpenInAppButton
                        label={t('media.viewInTg')}
                        testId="tg-filter-origin-link"
                        onClick={() => onOpenContent(newest.channelId, newest.messageId)}
                      />
                    ) : null
                  }
                />
                {open ? (
                  isAlbum ? (
                    /* 相册展开 = 组内全部成员（BUG-341「必须显示组数据」：
                        成员行供预览核对，勾选在组行上，不拆成逐条可勾——
                        组是入库单位，逐条勾选会把「组数据」又变回单条语义）。 */
                    <div
                      className="mx-2 mb-2 rounded-md border border-border-subtle/60 bg-surface/40 p-2"
                      data-testid="tg-filter-members"
                    >
                      {/* BUG-563：组数据内容 —— 相册级 caption 只落在组内一条消息上
                          （BUG-341 活库实证），折叠行只剩首行截断。展开 = 预览核对，
                          caption 整段必须显出来。 */}
                      {(() => {
                        const cap = u.members.find((m) => (m.caption ?? '').trim())
                        return cap?.caption ? (
                          /* §3 正文字号走规格，不再手写。 */
                          <p className={TG_CARD_SPEC.bodyClass}>{cap.caption}</p>
                        ) : null
                      })()}
                      {/* §2：成员行收进唯一模板 —— 72×72 缩略图、13px 标题、
                          结构化 meta、标签芯片、可展开详情、应用内定位，与另一面逐字一致。
                          此前这里是手写的 96px tile + 12.5px 标题 + 外链图标（第二套渲染）。 */}
                      {u.members.map((m) => {
                        const mk = keyOf(m)
                        const mOpen = memberExpanded.has(mk)
                        const mView = {
                          channelId: m.channelId,
                          messageId: m.messageId,
                          type: m.type,
                          title: hitTitle(m),
                          fileName: m.fileName,
                          caption: m.caption,
                          mimeType: m.mimeType,
                          channelTitle: m.channelTitle,
                          size: m.size,
                          duration: m.duration,
                          date: m.date,
                          downloaded: m.downloaded,
                        }
                        return (
                          <div key={mk} data-testid="tg-filter-member">
                            <TgHitRow
                              item={mView}
                              open={mOpen}
                              onToggle={() =>
                                setMemberExpanded((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(mk)) next.delete(mk)
                                  else next.add(mk)
                                  return next
                                })
                              }
                              onOpenContent={onOpenContent}
                              status={
                                m.downloaded ? (
                                  <span className="text-success">{t('tg.downloaded')}</span>
                                ) : undefined
                              }
                              testId="tg-filter-member-row"
                              /* §0/§4：成员行与组行、频道流卡片同槽同集。 */
                              lead={<span className={TG_CARD_SPEC.leadPlaceholderClass} aria-hidden="true" />}
                              tail={
                                <TgCardOpenInAppButton
                                  label={t('media.viewInTg')}
                                  testId="tg-filter-member-link"
                                  onClick={() => onOpenContent(m.channelId, m.messageId)}
                                />
                              }
                            />
                            {mOpen ? (
                              <TgHitDetail
                                item={mView}
                                caption={m.caption}
                                onOpenContent={onOpenContent}
                                testId="tg-filter-member-detail"
                              />
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    /* ★ 单条就地预览 = 入库面模板 `TgHitDetail`（与查询命中展开**同一份**，
                        BUG-768 三报「一套模板」）。本面板是**入库面**（待入库候选）——
                        动作只有「入库」（组级勾选 + 面板级提交），零播放；
                        缩略图点开只开灯箱「看内容」（TgThumb 默认），不进播放器。 */
                    <TgHitDetail
                      testId="tg-filter-hit-detail"
                      item={{
                        channelId: u.members[0].channelId,
                        messageId: u.members[0].messageId,
                        type: u.members[0].type,
                        title: hitTitle(u.members[0]),
                        fileName: u.members[0].fileName,
                        caption: u.members[0].caption,
                        mimeType: u.members[0].mimeType,
                        channelTitle: u.members[0].channelTitle,
                        size: u.members[0].size,
                        duration: u.members[0].duration,
                        date: u.members[0].date,
                        downloaded: u.members[0].downloaded,
                      }}
                      onOpenContent={onOpenContent}
                      caption={u.members[0].caption}
                      status={
                        u.members[0].downloaded ? (
                          <span className="text-success">{t('tg.downloaded')}</span>
                        ) : (
                          <span>{t('tg.bytesMissing')}</span>
                        )
                      }
                    />
                  )
                ) : null}
              </div>
            )
          })
        )}
        {hasMore ? (
          <div className="px-2 py-2">
            {/* 「加载更多」（BUG-341 单元级分页）：整组一起翻，组不会被切成两半 */}
            <Button
              variant="secondary"
              size="sm"
              className="h-9 w-full text-[13px]"
              disabled={loadingMore}
              onClick={() => void loadMore()}
              data-testid="tg-filter-load-more"
            >
              {loadingMore ? t('tg.filterLoading') : t('tg.filterLoadMore')}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-border-subtle/60 px-3 py-2">
        <div className="flex items-center gap-3">
          <label className="flex shrink-0 items-center gap-2 text-[13px] text-fg-mid">
            <input
              ref={selectAllRef}
              type="checkbox"
              data-testid="tg-filter-select-all"
              className="h-4 w-4"
              checked={allChecked}
              onChange={toggleAll}
            />
            {t('tg.filterSelectAll')}
          </label>
          <span
            className="min-w-0 flex-1 truncate text-[12px] text-muted"
            data-testid="tg-filter-selected-count"
          >
            {t('tg.filterSelected', { n: selected.size })}
          </span>
          {/* 未选中仍渲染、只禁用（BUG-327）：按钮消失比灰着更难找。 */}
          <Button
            className="h-9 shrink-0 px-4 text-[13px] font-semibold"
            onClick={() => void ingest()}
            disabled={ingesting || selected.size === 0}
            data-testid="tg-filter-ingest"
          >
            {ingesting
              ? t('tg.filterIngesting')
              : t('tg.filterIngest', { n: selected.size })}
          </Button>
        </div>
        {notice ? (
          <p className="mt-1 text-[12px] text-fg-mid" data-testid="tg-filter-notice">
            {notice}
          </p>
        ) : null}
      </div>

      {/* BUG-1109：已入库条目「修正归属」确认弹窗。目标剧集已在前置弹窗选定，
          这里只做二次确认：把该单元全部消息重归到目标剧集。标题禁止回退 ——
          重归走 moveItemToSlot，只改归属 / 槽位，不写 media_item.title。 */}
      {reingestKey && reingestSeries ? (
        <DialogShell
          title={t('tg.filterReingestTitle')}
          onClose={() => { setReingestKey(null); setReingestSeries(null) }}
          testId="tg-filter-reingest-dialog"
          panelTestId="tg-filter-reingest-panel"
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          shellClassName="w-full max-w-md"
        >
          {/*
           * BUG-1162 / BUG-1022 面板边界铁律：children 必须自己就是那张面板。
           * 旧实现这里是裸 `flex flex-col gap-3`，背景/边框/内边距全靠空壳，
           * 于是标题、目标剧集、按钮像三块悬浮物透明贴在遮罩上（用户报的
           * 「弹窗异常透明」）。与同仓 ShareConfirmDialog / ItemEditDialog
           * 同款：rounded-lg + border + bg-surface + p-4 + shadow-lg。
           */}
          <div
            className="flex w-full max-w-md flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
            data-testid="tg-filter-reingest-panel-body"
          >
            <p className="text-[12px] leading-relaxed text-fg-mid">
              {t('tg.filterReingestHint')}
            </p>
            <div
              className="rounded-md border border-border-subtle/70 bg-surface-2/50 px-3 py-2"
              data-testid="tg-filter-reingest-target"
            >
              <div className="text-[11px] text-muted">{t('tg.filterReingestTargetLabel')}</div>
              <div className="truncate text-[13px] font-semibold text-fg-strong" title={reingestSeries.title}>
                {reingestSeries.title}
              </div>
            </div>
            {/* BUG-1166：几对应几 —— 指定目标季 + 起始集号。留空 = 接到目标剧末尾（兼容旧行为）。 */}
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[11px] text-muted">{t('tg.filterReingestSeason')}</span>
              <Input
                type="number"
                min={1}
                value={reingestSeason}
                disabled={reingesting}
                onChange={(e) => setReingestSeason(Math.max(1, Number(e.target.value) || 1))}
                className="w-16"
                data-testid="tg-filter-reingest-season"
              />
              <span className="shrink-0 text-[11px] text-muted">{t('tg.filterReingestStartNo')}</span>
              <Input
                type="number"
                min={1}
                value={reingestStartNo}
                disabled={reingesting}
                placeholder={t('tg.filterReingestStartNoHint')}
                onChange={(e) => setReingestStartNo(e.target.value)}
                className="w-20"
                data-testid="tg-filter-reingest-start"
              />
            </div>
            <p className="text-[11px] leading-relaxed text-muted" data-testid="tg-filter-reingest-landing-hint">
              {t('tg.filterReingestLandingHint')}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => { setReingestKey(null); setReingestSeries(null) }}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void confirmReingest()}
                disabled={reingesting}
                data-testid="tg-filter-reingest-confirm"
              >
                {reingesting ? t('tg.filterReingesting') : t('tg.filterReingestConfirm')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}
    </div>
  )
}
