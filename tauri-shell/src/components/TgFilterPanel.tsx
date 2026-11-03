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
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'
import type { TgMonitorFilter, TgMonitorFilterHit } from '../types'
import { enqueueCacheTask, listTgMonitorFilterMessages } from '../api/tg'
import { TgThumb } from './tg/TgThumb'
import { t } from '../i18n'
import { cn } from '../lib/utils'
import { fmtSize, fmtTime } from '../lib/tgmedia'
// BUG-563：源链接唯一出口（t.me/c/... 深链只允许 lib/mediaSources 产出）；
// fmtDuration 从同一文件 re-export 取（媒体库同款口径 mm:ss / h:mm:ss）。
import { fmtDuration, sourceMessageUrl } from '../lib/mediaSources'
import { Button } from './ui/button'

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
  ) => Promise<{ seriesId?: number; title: string } | null>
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

function typeLabel(type?: string): string {
  return type === 'photo'
    ? t('media.kindPhoto')
    : type === 'video'
      ? t('media.kindVideo')
      : type === 'audio'
        ? t('media.kindAudio')
        : t('tg.kindFile')
}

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

export function TgFilterPanel({ filter, onClose, onIngested, onChooseIngestTitle }: Props) {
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
  /** 首屏默认全选是否已执行（翻页增量勾选不得重跑它，否则用户的减法被还原） */
  const didInitSelect = useRef(false)
  /** 用户显式改过勾选的单元（BUG-341：翻页把同一相册的后续成员带回来时，
   *  不得把用户减掉的勾选静默还原——增量只补没被用户碰过的单元）。 */
  const touchedRef = useRef<Set<string>>(new Set())
  /** 本会话内已提交入库的单元键（BUG-485）。提交即终态：不再是待办、不可再勾、
   *  翻页/新命中并入也不得勾回——重复提交只靠后端幂等兜底 = 让错误状态可表达。 */
  const [submitted, setSubmitted] = useState<Set<string>>(new Set())

  const units = useMemo(() => groupHits(hits), [hits])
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
    const choice = onChooseIngestTitle
      ? await onChooseIngestTitle(defaultTitle, picked.length)
      : { title: defaultTitle }
    if (!choice) return
    setIngesting(true)
    setNotice(null)
    let queued = 0
    const failures: string[] = []
    const succeededKeys: string[] = []
    for (const u of picked) {
      // 组 = 入库单位：整组缺字节成员一次入队（不是「匹配到的那一条」）。
      const ids = u.members.filter((m) => !m.downloaded).map((m) => m.messageId)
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
          <p className="px-2 py-6 text-center text-[13px] text-danger">{error}</p>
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
                  checked ? 'bg-accent/5' : 'hover:bg-surface-2/60',
                  isNew && 'ring-1 ring-accent/50',
                )}
              >
                <div className="flex items-start gap-2 px-2 py-2">
                  {/* 勾选区是独立热区：点行 = 展开预览，不再整行劫持勾选。
                      BUG-341：勾选 = **组级**——勾相册即整组，展开仅作预览。 */}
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
                  {/* 行主体 = 展开开关（BUG-151 范式：先看清这是不是我要的，
                      勾选与入库是显式动作，不是点行顺带发生） */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(k)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    {open ? (
                      <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    )}
                    {/* ★ BUG-768（用户「最大差异图-1有小图,图-2没有小图」）：查询行有缩略图、
                        收集行没有 —— 折叠行补同一枚 TgThumb(row)。点缩略图只放大不展开
                        （stopPropagation 在 TgThumb 内置），展开仍是点行主体。 */}
                    {thumbM ? (
                      <TgThumb
                        channelId={thumbM.channelId}
                        messageId={thumbM.messageId}
                        type={thumbM.type ?? ''}
                        size="row"
                        alt={unitTitle(u)}
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-fg-strong">
                        {unitTitle(u)}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted">
                        {/* BUG-340：channelTitle 缺失 = 不渲染该段，不渲染 `—` 占位
                            （用户「从来没有需要显示(-)的要求」）。 */}
                        {u.members[0]?.channelTitle ? (
                          <span className="max-w-[45%] truncate">{u.members[0].channelTitle}</span>
                        ) : null}
                        {isAlbum ? (
                          <span className="font-medium text-accent">
                            {t('tg.albumN', { n: u.members.length })}
                          </span>
                        ) : (
                          <span>{typeLabel(u.members[0]?.type)}</span>
                        )}
                        {totalSize > 0 ? (
                          <span className="tabular-nums">{fmtSize(totalSize)}</span>
                        ) : null}
                        {/* BUG-563：时长（此前折叠行完全不显示视频长度）。
                            `fmtDuration` 空 = 没有时长数据（照片/文件），不渲染占位。 */}
                        {totalDuration > 0 ? (
                          <span className="tabular-nums">{fmtDuration(totalDuration)}</span>
                        ) : null}
                        {newest?.date != null ? (
                          <span className="tabular-nums">{fmtTime(newest.date)}</span>
                        ) : null}
                        {/* BUG-485：不可勾有两种语义，不混成一个「已下载」——
                            本会话提交过 = 「已提交」（等后台落盘），整组已有字节 = 「已下载」。 */}
                        {submitted.has(k) ? (
                          <span
                            className="text-success"
                            data-testid="tg-filter-submitted"
                          >
                            {t('tg.filterSubmittedTag')}
                          </span>
                        ) : !pickable ? (
                          <span className="text-success">{t('tg.downloaded')}</span>
                        ) : null}
                      </p>
                    </div>
                  </button>
                  {/* BUG-563：源链接跳转（单元行锚定组内最新一条消息）。
                      <a> 放在展开开关 <button> **外面** —— <a> 嵌 <button> 是
                      无效 HTML，且点链接不能顺带触发展开。 */}
                  {newest != null &&
                  sourceMessageUrl('tg', `${newest.channelId}:${newest.messageId}`) ? (
                    <a
                      href={sourceMessageUrl('tg', `${newest.channelId}:${newest.messageId}`) ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t('download.ingest.openInBrowser')}
                      title={t('download.ingest.openInBrowser')}
                      data-testid="tg-filter-origin-link"
                      className="shrink-0 rounded p-0.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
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
                          <p className="mb-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-mid">
                            {cap.caption}
                          </p>
                        ) : null
                      })()}
                      {u.members.map((m) => {
                        const thumbable = m.type === 'photo' || m.type === 'video'
                        return (
                          <div
                            key={keyOf(m)}
                            data-testid="tg-filter-member"
                            className="flex items-center gap-2 py-1"
                          >
                            {/* ★ BUG-735：40×40 的方片把 16:9 视频压成中间一条，
                                用户原话「筛选图片,视频框过小,无法观看」。
                                改用统一缩略件：图片方片、视频 16:9，点开即放大。 */}
                            {thumbable ? (
                              <TgThumb
                                channelId={m.channelId}
                                messageId={m.messageId}
                                type={m.type ?? ''}
                                size="tile"
                                alt={hitTitle(m)}
                              />
                            ) : null}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[12.5px] text-fg-strong">
                                {hitTitle(m)}
                              </p>
                              <p className="truncate text-[12px] text-muted">
                                {typeLabel(m.type)}
                                {m.size ? ` · ${fmtSize(m.size)}` : ''}
                                {/* BUG-563：成员级时长（视频长度此前只在单条详情有一处，
                                    且用错键渲染成「N 条」）。 */}
                                {m.duration ? ` · ${fmtDuration(m.duration)}` : ''}
                                {m.downloaded ? ` · ${t('tg.downloaded')}` : ''}
                              </p>
                            </div>
                            {/* BUG-563：成员级源链接 —— 逐条可跳 t.me（组行链接只锚定
                                最新一条，核对单条成员必须有自己的坐标）。 */}
                            {sourceMessageUrl('tg', `${m.channelId}:${m.messageId}`) ? (
                              <a
                                href={sourceMessageUrl('tg', `${m.channelId}:${m.messageId}`) ?? undefined}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={t('download.ingest.openInBrowser')}
                                title={t('download.ingest.openInBrowser')}
                                data-testid="tg-filter-member-link"
                                className="shrink-0 rounded p-0.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
                              >
                                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                              </a>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    /* 单条就地预览（BUG-151 范式）：完整说明 + 文件名 + MIME +
                       时长 + 缩略图。
                       ★ BUG-768（复评，用户 2026-11-03）：**本面板是入库面**
                       （收集规则命中的待入库候选）—— 动作只有「入库」，
                       出现播放＝与入库功能冲突（用户原话「筛选入库不存在播放，
                       两者功能冲突」）。缩略图点开只开灯箱「看内容」（TgThumb 默认），
                       不进播放器；**浏览面**（频道内容流）才带播放。 */
                    <div
                      className="mx-2 mb-2 rounded-md border border-border-subtle/60 bg-surface/40 p-2"
                      data-testid="tg-filter-hit-detail"
                    >
                      {/* ★ BUG-768：详情与 MessageBubble 同一左右模板（图左文右）——
                          此前图挂在整段文字下方、右侧大片留白（用户「中间大量留白,
                          内容排版不合理」）。TgThumb 自守卫：非图/视频不渲染。 */}
                      <div className="flex gap-2.5">
                        <TgThumb
                          channelId={u.members[0].channelId}
                          messageId={u.members[0].messageId}
                          type={u.members[0].type ?? ''}
                          size="detail"
                          alt={hitTitle(u.members[0])}
                        />
                        <div className="min-w-0 flex-1">
                          {u.members[0].caption ? (
                            <p className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-mid">
                              {u.members[0].caption}
                            </p>
                          ) : null}
                          {u.members[0].fileName ? (
                            <p className="mt-1 break-all text-[12px] text-muted">
                              {u.members[0].fileName}
                              {u.members[0].mimeType ? ` · ${u.members[0].mimeType}` : ''}
                            </p>
                          ) : null}
                          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-muted">
                            <span>{typeLabel(u.members[0].type)}</span>
                            <span className="tabular-nums">{fmtSize(u.members[0].size)}</span>
                            {u.members[0].duration ? (
                              <span className="tabular-nums">{fmtDuration(u.members[0].duration)}</span>
                            ) : null}
                            {u.members[0].date != null ? (
                              <span className="tabular-nums">{fmtTime(u.members[0].date)}</span>
                            ) : null}
                            {u.members[0].channelTitle ? (
                              <span className="max-w-[50%] truncate">{u.members[0].channelTitle}</span>
                            ) : null}
                            {u.members[0].downloaded ? (
                              <span className="text-success">{t('tg.downloaded')}</span>
                            ) : (
                              <span>{t('tg.bytesMissing')}</span>
                            )}
                          </p>
                        </div>
                      </div>
                    </div>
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
    </div>
  )
}
