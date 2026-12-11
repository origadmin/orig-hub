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
 * BUG-1315（2026-12-09 用户裁定）：收集规则命中默认**不选**——抽取内容只占千分之 1~10，
 * 旧 BUG-327「缺字节 = 要下载的 ⇒ 默认全选」只适用于缓存任务工作台，不适用于本域。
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
import type { TgMediaProbeResult, TgMonitorFilter, TgMonitorFilterHit, TgProbeRecognizedText } from '../types'
import type { LandingRow, PhotoTargets } from '../domains/tg/ingestLanding'
import { enqueueCacheTask, listTgMonitorFilterMessages, probeTgHit } from '../api/tg'
import {
  findMediaItemsByRefs,
  moveItemToSlot,
  createSeries,
  getSeries,
  attachEpisodeImages,
  WATERMARK_VERDICT_DIRTY,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_UNKNOWN,
  watermarkVerdictLabelKey,
  watermarkColorOf,
  addBlacklist,
  listBlacklist,
  type ContentType,
  type WatermarkListRuleState,
  type WatermarkVerdict,
} from '../api/media'
import { TgHitDetail, TgHitRow } from './tg/TgHitUnit'
import { manualWatermarkVerdict } from '../domains/tg/watermarkVerdict'
import { episodeSlotKey, parseSeasonOf } from '../domains/tg/episodeSlot'
import { contentTitleOf } from './tg/contentTitle'
import { TG_CARD_SPEC, TgCardOpenInAppButton } from './tg/TgCardSpec'
import { t } from '../i18n'
import { cn } from '../lib/utils'
/* BUG-1169：重归改的是媒体库归属/槽位/挂图，剧集详情与列表的会话缓存必须当场作废。
 * 不依赖 SSE 是否恰好连上——用户写完回到详情必须看到刚落位的 EP7。 */
import { cacheKey, invalidateCache } from '../lib/fetchCache'
/* BUG-1171：写后必须广播 media-changed，否则详情视图的订阅者收不到通知。
 * 与 media.ts 的 patchSeries 同一纪律：先失效缓存、后广播。 */
import { notifyMediaChanged } from '../api/daemon'
/* ★ BUG-1003 终局（docs/rules/tg-card-standard.md §4）：本面板此前手写了
   `<a target="_blank">` + ExternalLink 的「在浏览器打开」两处出口，以及相册成员行
   的第二套 JSX（96px tile + 12.5px 标题 + 手写 meta）。两者都是被禁止的规格外实现：
   外跳全部删除，成员行收进唯一模板 TgHitRow/TgHitDetail，尺寸/按钮一律走 TgCardSpec。 */
import { describeUiError } from '../lib/tgReason'
// BUG-1063：组内序预览与入库落位共用同一套区间解析 / 展开算法。
import { buildLandingRows, parseEpisodeRange } from '../domains/tg/ingestLanding'
import type { EpisodeParseRules } from '../domains/tg/ingestLanding'
// BUG-1201 / M6-3：多组入库标题猜测唯一入口（清理复用 lib/titleClean.ts）。
import { guessBatchTitle, guessIngestTitle } from '../domains/tg/ingestTitle'
import { useStore } from '../store/useStore'
import { Button } from './ui/button'
import { DialogShell } from './ui/dialog'
import { NativeSelect } from './ui/select'
import { TOOLBAR_FIELD_HEIGHT } from './ui/clearable-input'
import { TokenSearchInput } from './ui/token-search-input'
// BUG-1341：预检五帧必须可目检。放大走**统一**图片灯箱，不新造第二套浮层。
import { Lightbox } from './media/Lightbox'
import type { LightboxItem } from './media/Lightbox'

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
  /**
   * BUG-1219：`title` 是清理后的展示标题（EP 号已剥掉），不能用于集号推断；
   * `hintSource` 才是与组预览同源的原文 caption/fileName，一路带到入库弹窗。
   */
  videos: { messageId: number; title: string; ep: number | null; kind: 'video' | 'photo'; hintSource: string }[]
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
    /** BUG-1168：重归复用同一个目标弹窗，但文案/无关选项必须按动作切换。 */
    intent?: 'ingest' | 'reingest',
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
  videos: { id: number; ref: string; messageId: number }[]
  photos: number[]
  rejected: { ref: string; type: string }[]
  unknown: string[]
} {
  const videos: { id: number; ref: string; messageId: number }[] = []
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
        videos.push({ id, ref: m.ref, messageId: m.messageId })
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

/**
 * BUG-1168：重归落位必须接着**第一次选择**走，不能再弹第二套季/集输入。
 *
 * 目标剧集弹窗（与批量入库同一个 `FilterCacheDialog`）已经产出了唯一落位真源：
 *  - `landingRows`：逐行 EP（用户手改 / 按标题集号都落在这里），按 messageId 对齐；
 *  - `numbering.season/startNo`：用户在本轮选的季与起始集（custom/fromStart/byTitle）。
 * 旧实现两个都不读，把用户选择丢掉再问一次 —— 这就是「选完再选一次」的根因。
 */
export function planReingestLandingFromChoice(
  videos: { messageId: number }[],
  targetEpisodeCount: number,
  choice: {
    numbering?: { mode: 'append' | 'byTitle' | 'fromStart' | 'custom'; startNo?: number; season: number }
    landingRows?: LandingRow[]
    explicitNumbering?: boolean
  },
): { season: number; episodes: number[]; source: 'landingRows' | 'numbering' | 'append' } {
  const rows = new Map<number, number>()
  for (const row of choice.landingRows ?? []) {
    if (row.kind === 'video' && Number.isFinite(row.episodeNo) && row.episodeNo > 0) {
      rows.set(row.messageId, Math.floor(row.episodeNo))
    }
  }
  const season = Math.max(1, Math.floor(choice.numbering?.season ?? 1))
  const mode = choice.numbering?.mode
  const startInput =
    mode === 'custom' ? (choice.numbering?.startNo ?? '')
      : mode === 'fromStart' || mode === 'byTitle' ? 1
        : ''
  const fallback = planReingestLanding(videos.length, targetEpisodeCount, season, startInput)
  /*
   * BUG-1164：落位**逐行**采用已解析的集号，只对没解析出的行兜底。
   * 旧实现 `allRows` 是全有或全无 —— 一批 21 条里只要 1 条标题解析不出集号
   * （「有五个姐姐的我2」「第三集」「我8」这类纯后缀/中文数字），整批的用户
   * 选择就被丢弃，fallback 成「从 1 递推」，于是 20 条不同集全撞进 S1E1，
   * 形成大量无字节错误挂链。真库证据：11-20/11-21 两批批量重归正是此形态。
   *
   * 合法同集多源（BUG-702）不受影响：那要求用户/解析明确给出同一集号；
   * 这里只保证「已给出的绝不丢」，未给出的仍按本轮 numbering 递推。
   */
  const resolved = videos.map((v) => rows.get(v.messageId) ?? null)
  const anyRows = resolved.some((n) => n !== null)
  const missing = resolved.filter((n) => n === null).length
  // 兜底序列按原编号模式生成，长度只覆盖缺行；起点不因缺行位置而漂移。
  const fill = missing > 0
    ? planReingestLanding(missing, targetEpisodeCount, season, startInput).episodes
    : []
  let fi = 0
  const episodes = resolved.map((n) => n ?? fill[fi++])
  return {
    season,
    episodes,
    source: anyRows ? 'landingRows' : fallback.mode === 'explicit' ? 'numbering' : 'append',
  }
}

/** 命中行所属的**单元键**（与 `groupHits` 同一套规则）—— newcomers 判定用它对齐。 */
const unitKeyOf = (h: TgMonitorFilterHit) =>
  h.groupId != null ? `g:${h.channelId}:${h.groupId}` : `m:${h.channelId}:${h.messageId}`

/** 消息键：`<chatId>:<messageId>`（跨频道，故不能只用 messageId） */
const keyOf = (h: TgMonitorFilterHit) => `${h.channelId}:${h.messageId}`

/**
 * BUG-1194 / M3：关键词 chip 的唯一匹配真源。
 * 用户 2026-10-22 裁定「筛的是内容，内容在 caption 不在 file_name」继续有效；
 * ASCII 折叠与 SQLite LIKE 默认语义一致，文件名只用于显示兜底，绝不进这里。
 */
const foldAscii = (s: string | null | undefined) =>
  String(s ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase())

export function chipMatchesUnit(
  chips: readonly string[],
  members: readonly TgMonitorFilterHit[],
): boolean {
  const text = members.map((m) => foldAscii(m.caption)).join('\n')
  return chips.every((chip) => text.includes(foldAscii(chip)))
}

/**
 * BUG-1354 / D2：聚合键带季。季号取自 caption 的显式信号（无季归第 1 季），
 * 集号仍走 `parseEpisodeRange` 同一真源；S1E1 与 S2E1 不得并成一条。
 */
function episodeSlotsOfUnit(u: HitUnit, rules: EpisodeParseRules): { season: number; n: number }[] {
  const slots = new Map<string, { season: number; n: number }>()
  for (const m of u.members) {
    const season = parseSeasonOf(m.caption)
    const { hint, hintEnd } = parseEpisodeRange(m.caption, rules)
    if (hint == null) continue
    const end = hintEnd != null && hintEnd > hint ? Math.min(hintEnd, hint + 999) : hint
    for (let n = hint; n <= end; n += 1) {
      const key = episodeSlotKey(season, n)
      if (!slots.has(key)) slots.set(key, { season, n })
    }
  }
  return [...slots.values()].sort((a, b) => a.season - b.season || a.n - b.n)
}

/** 一次输入拆多片：中英文逗号/换行分隔，空片与重复片丢弃，上限 12 片。 */
export function parseKeywordChips(raw: string | null | undefined): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').split(/[,，\n\r]+/)) {
    const chip = part.trim()
    if (chip && !out.includes(chip)) out.push(chip)
    if (out.length >= 12) break
  }
  return out
}

/**
 * ★ BUG-1331：标题唯一真源下沉到 `contentTitleOf`（用户 2026-12-10 裁定）。
 * 标题 = 消息组标题/内容（caption 首行）；无数据 = 类型词（视频/图片/音频/文件）。
 * **禁止**用文件名或消息号作标题 —— 那是定位信息，不是内容标题，与 TG 消息展示不符。
 */
function rawTitleOf(h: TgMonitorFilterHit): string {
  return contentTitleOf(h.caption, h.type, t)
}

/** 单条标题（展开成员行、单条详情用）：与单元标题同真源。 */
function hitTitle(h: TgMonitorFilterHit): string {
  return rawTitleOf(h)
}

/** 单元标题 = 组内第一条有 caption 的成员标题，否则取该组类型词。
 *  相册 caption 只落在一条成员上，故**遍历**而非只取 thumbM。 */
function unitRawTitle(u: HitUnit): string {
  for (const m of u.members) {
    const cap = (m.caption ?? '').split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0)
    if (cap) return cap
  }
  return rawTitleOf(u.members[0])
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

/**
 * BL10：一组多个视频必须逐个探测。大量视频要有界并发，禁止一次把整组打给 TG。
 * 3 路并发是经验值：单条 probe 已在后端有进程内缓存 + 120s 预检客户端，
 * 再高只会把同一频道的 Range 请求挤爆，识别质量不变。
 */
const PROBE_CONCURRENCY = 3

type ProbeOutcome = { result: TgMediaProbeResult | null; error: string | null }

/**
 * 组级聚合：verdict 取最脏（2 > 1 > 0），OCR 文字与名单态按 text 去重，
 * 帧/格式取第一条成功结果（折叠态默认不展示，展开时给人目检用）。
 * 单条视频走同一函数但只有一个 outcome，行为与之前逐字一致。
 */
function mergeProbeOutcomes(outcomes: ProbeOutcome[]): ProbeOutcome {
  const results = outcomes.map((o) => o.result).filter(Boolean) as TgMediaProbeResult[]
  const errors = outcomes.map((o) => o.error).filter((e): e is string => !!e)
  if (results.length === 0) return { result: null, error: errors.join('；') }
  const texts: string[] = []
  const states: TgProbeRecognizedText[] = []
  let verdict: 0 | 1 | 2 = WATERMARK_VERDICT_UNKNOWN
  let ocrOk = false
  let reason: string | null = null
  for (const r of results) {
    const wm = r.watermark
    if (!wm) continue
    if (wm.ocrOk) ocrOk = true
    if (!reason && wm.reason) reason = wm.reason
    const v = wm.verdict ?? WATERMARK_VERDICT_UNKNOWN
    if (v === WATERMARK_VERDICT_DIRTY) verdict = WATERMARK_VERDICT_DIRTY
    else if (v === WATERMARK_VERDICT_ORIGINAL && verdict === WATERMARK_VERDICT_UNKNOWN) {
      verdict = WATERMARK_VERDICT_ORIGINAL
    }
    for (const text of wm.texts ?? []) if (!texts.includes(text)) texts.push(text)
    for (const s of wm.listStates ?? []) {
      if (!states.some((x) => x.text === s.text)) states.push(s)
    }
  }
  const first = results.find((r) => r.status === 'ok') ?? results[0]
  const merged: TgMediaProbeResult = {
    status: results.some((r) => r.status === 'ok') ? 'ok' : 'unknown',
    reason: first.reason ?? null,
    format: results.find((r) => r.format)?.format ?? null,
    cached: results.every((r) => r.cached),
    cancelled: results.some((r) => r.cancelled),
    frames: first.frames ?? [],
    watermark: { verdict, texts, listStates: states, reason, ocrOk },
  }
  return { result: merged, error: errors.length ? errors.join('；') : null }
}

/**
 * BL10：水印命中规则的唯一判据（默认关闭、按集生效）。
 * 来源只有两处：入库前探测的脏 verdict（2）与识别文字命中黑态名单。
 * 不写 verdict、不改名单、不碰 BL5/6 全局语义；开启只做自动跳过，
 * 用户仍可逐集手动勾选覆盖（黑 != 不可入库）。
 */
function watermarkRuleHitOf(u: HitUnit, mark?: TgMediaProbeResult['watermark']): boolean {
  void u // 按集调用：受体是这一条/这一组，不跨集传播。
  // BUG-1352 / D1：跳过规则也只按人为配置的黑态名单，机器 OCR verdict 不参与。
  return (mark?.listStates ?? []).some((s) => s.state === 'black')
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

/**
 * BUG-1191：按规则持久化「上次访问已见单元键」。
 *
 * BUG-437 的 `newUnitKeys` 只标会话内新到的命中，重开面板就清零。用户要的
 * 「首次进入框颜色不一样」是**距上次访问**的差集：首访只建立基线不标红，
 * 之后的每次打开用当前单元键减去基线，差集即跨会话新增；读完把当前键并回基线。
 */
const seenKeyOf = (filterId: number) => `orighub.tg.filter.seen.${filterId}`

function readSeenUnits(filterId: number): { initialized: boolean; keys: Set<string> } {
  try {
    const raw = localStorage.getItem(seenKeyOf(filterId))
    if (raw === null) return { initialized: false, keys: new Set() }
    const parsed = JSON.parse(raw)
    return { initialized: true, keys: new Set(Array.isArray(parsed) ? parsed.map(String) : []) }
  } catch {
    // 存储损坏 / 隐私模式：按未初始化处理，本次只建立基线，不把全部行误标成新增。
    return { initialized: false, keys: new Set() }
  }
}

function rememberUnits(filterId: number, keys: Iterable<string>): void {
  try {
    const { keys: prev } = readSeenUnits(filterId)
    for (const k of keys) prev.add(k)
    localStorage.setItem(seenKeyOf(filterId), JSON.stringify([...prev]))
  } catch {
    // 持久化失败不影响浏览；本次会话内仍由 newUnitKeys 标记新增。
  }
}

/**
 * 单元标题：组内第一条带 caption 的（相册标题只落在那一条上）→ 文件名 → 相册计数。
 *
 * BUG-1201 / M6-3：不能把纯集号 caption（`EP23`）当剧名。先走 `guessIngestTitle`
 * 剥集号 / 推广语 / 装饰器；剥空则继续找下一条候选，全空才回落到相册计数。
 */
function unitTitle(u: HitUnit): string {
  for (const m of u.members) {
    const guessed = guessIngestTitle(m.caption)
    if (guessed) return guessed
  }
  for (const m of u.members) {
    const guessed = guessIngestTitle(m.fileName)
    if (guessed) return guessed
  }
  return t('tg.albumN', { n: u.members.length })
}

/* BUG-1231：单元标题 = TG 内容标题原文，不允许任何形式的改写。
 *
 * M15 曾把这里改成 `unitDisplayTitle()`：`cleanTitle()` 剥掉集号/推广语/emoji/话题标签，
 * 再拼 ` · E<n>` / ` · 集号未知`。那是把「入库建议的剧名口径」越权套到**显示标题**上 —
 * 折叠行显示「剧名 · 集号未知」、展开成员行显示 caption 原文，同一面板两套口径，
 * 用户看到的就是「内容混沌、不知道是什么玩意」。
 *
 * 标题只读不变量：显示标题一律走 `hitTitle()`（caption 首行 → 文件名 → #msgid），
 * 与展开成员行、单条详情同源；集号/剧名解析只属于入库建议，绝不回写显示标题。
 */

export function TgFilterPanel({ filter, onClose, onIngested, onChooseIngestTitle, onOpenContent }: Props) {
  /* BUG-1192：筛选面板的集号提示与入库弹窗读同一份设置规则。 */
  const customEpisodePatterns = useStore((s) => s.settings.episodePatterns)
  const useBuiltinEpisodePatterns = useStore((s) => s.settings.useBuiltinEpisodePatterns)
  const enabledEpisodePatterns = useStore((s) => s.settings.enabledEpisodePatterns)
  /** BL10：独立规则默认关闭；老配置缺字段也按关闭处理（名单仍只是配置/提示）。 */
  const skipWatermarkHit = useStore((s) => s.settings.tgSkipWatermarkHit) === true
  const updateSettings = useStore((s) => s.updateSettings)
  const episodeRules = useMemo<EpisodeParseRules>(
    () => ({
      patterns: customEpisodePatterns,
      useBuiltin: useBuiltinEpisodePatterns,
      enabledBuiltin: enabledEpisodePatterns,
    }),
    [customEpisodePatterns, useBuiltinEpisodePatterns, enabledEpisodePatterns],
  )
  const [hits, setHits] = useState<TgMonitorFilterHit[]>([])
  /** BUG-1350：同集对比区专用全集，显式绕开 onlyRegistered 服务端过滤。 */
  const [compareHits, setCompareHits] = useState<TgMonitorFilterHit[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  /** 还有没有下一页（满一页单元才可能有；短页 = 到底） */
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 勾选态 = **单元键**集合（BUG-341：组是勾选单位） */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /**
   * M14（2026-12-02 用户：「某个剧集->1,3,5存在,我需要下载2,4. 但是显示的是全部.
   * 这条逻辑链目前比较繁琐」）：**只看缺失**。
   *
   * 判据与提交口径**同源**：`ingest()` 下发的 messageIds 本来就是
   * `u.members.filter((m) => !m.downloaded)` —— 已有字节的不重下。也就是说
   * 「列表显示全部」与「实际只下缺失」是两份口径，用户得肉眼在 10 条里找 2 条。
   * 本开关只让**显示**收敛到同一口径：整组都已有字节的单元直接不列。
   * 它不改提交内容、不改勾选语义，只是把已经存在的事实摆出来。
   */
  const [onlyMissing, setOnlyMissing] = useState(false)
  /**
   * BUG-1280：只看已入库（**登记态**，与 `onlyMissing` 的字节态正交）。
   * 切换即重新拉首屏——服务端按 `onlyRegistered` 过滤，才真正覆盖几万条命中；
   * 本地 `visibleUnits` 再按 `registered` 幂等过滤一次，保证计数与可见集同源。
   */
  /**
   * BUG-1280 / M17 NG 裁定：两个开关**互斥排他**，点一个必须关另一个。
   * 禁用「正交可叠加」——用户 23:08「2个的逻辑考虑了没有? 是否排他?」明确要排他。
   */
  const [onlyRegistered, setOnlyRegistered] = useState(false)
  const toggleOnlyMissing = () => {
    setOnlyMissing((v) => {
      if (!v) setOnlyRegistered(false) // 开启「只看缺失」⇒ 关掉「只看已入库」
      return !v
    })
  }
  const toggleOnlyRegistered = () => {
    setOnlyRegistered((v) => {
      if (!v) setOnlyMissing(false) // 开启「只看已入库」⇒ 关掉「只看缺失」
      return !v
    })
  }
  const [ingesting, setIngesting] = useState(false)
  /**
   * BUG-1280 / M17：后端缺 `registered` 字段（旧 TG sidecar 进程/二进制）时，
   * 前端不得把 undefined 当 false 全筛空——显式提示版本过旧。
   */
  const [registeredUnsupported, setRegisteredUnsupported] = useState(false)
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
  /**
   * BUG-1109/1168：已入库条目的「修正归属」= 全应用唯一重归。
   * 一次点击只走一次目标选择：目标剧集弹窗（含季/集/逐行落位）提交后直接执行
   * `moveItemToSlot`，不再弹第二套季/集输入框。这里只记在途单元，用于按钮防重入。
   */
  const [reingestingKey, setReingestingKey] = useState<string | null>(null)
  const reingestBusyRef = useRef(false)
  /** BUG-1310：每个命中单元各自的预检态。同一 `(chat,msg,budget)` 由后端进程内缓存去重。 */
  const [probes, setProbes] = useState<
    Record<string, { pending: boolean; result: TgMediaProbeResult | null; error: string | null }>
  >({})
  const probeSeqRef = useRef<Record<string, number>>({})
  /** BL10：探测结果默认折叠成一行，卡片不再被 5 帧 + 文字列表撑高。 */
  const [probeExpanded, setProbeExpanded] = useState<Record<string, boolean>>({})
  /**
   * BUG-1341：预检五帧的查看态。`items` 只收**真正有画面**的帧（unknown 帧不占位，
   * 免得灯箱翻到一张空白页）；`index` 是它在 `items` 里的序号，不是 10/30/50 的百分比。
   */
  const [frameViewer, setFrameViewer] = useState<{ items: LightboxItem[]; index: number } | null>(
    null,
  )
  /* BUG-1280 NG：入口仍按 TG ref/组恒定渲染（BUG-1263/1267 不因登记态换按钮），
   * 但点击时按登记态守门：有未入库成员则拒绝修正并提示，不进目标弹窗。 */

  const units = useMemo(() => groupHits(hits), [hits])

  /** BUG-1310：主入口。受体是这一条/这一组，探测状态按单元键隔离，互不覆盖。 */
  const probeTargetOf = useCallback((u: HitUnit) => {
    return (
      u.members.find((m) => m.type === 'video') ??
      u.members.find((m) => m.type !== 'photo') ??
      u.members[0]
    )
  }, [])
  /** BL10：组内全部 video 都是探测受体；同一消息重复出现只探一次。 */
  const probeTargetsOf = useCallback((u: HitUnit) => {
    const seen = new Set<string>()
    const out: Array<{ channelId: number; messageId: number }> = []
    for (const m of u.members) {
      if (m.type !== 'video' && !m.mimeType?.startsWith('video/')) continue
      const key = `${m.channelId}:${m.messageId}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ channelId: m.channelId, messageId: m.messageId })
    }
    // 兜底：没有 video 的相册组仍探第一个成员，保持旧行为不倒退。
    if (out.length === 0) {
      const first = u.members[0]
      if (first) out.push({ channelId: first.channelId, messageId: first.messageId })
    }
    return out
  }, [])

  const probeOne = useCallback(
    (u: HitUnit) => {
      const targets = probeTargetsOf(u)
      if (targets.length === 0) return
      const seq = (probeSeqRef.current[u.key] ?? 0) + 1
      probeSeqRef.current[u.key] = seq
      setProbes((prev) => ({
        ...prev,
        [u.key]: { pending: true, result: prev[u.key]?.result ?? null, error: null },
      }))
      // 有界并发：一批 3 条，批内 Promise.all，批间串行。大量视频不一次打满。
      void (async () => {
        const outcomes: ProbeOutcome[] = []
        for (let i = 0; i < targets.length; i += PROBE_CONCURRENCY) {
          const batch = targets.slice(i, i + PROBE_CONCURRENCY)
          const got = await Promise.all(
            batch.map(async (target): Promise<ProbeOutcome> => {
              try {
                return { result: await probeTgHit(target.channelId, target.messageId), error: null }
              } catch (e) {
                return { result: null, error: e instanceof Error ? e.message : String(e) }
              }
            }),
          )
          // 单元被重新探测 / 面板已切走：旧结果一律丢弃，不覆盖新状态。
          if (probeSeqRef.current[u.key] !== seq) return
          outcomes.push(...got)
        }
        const merged = mergeProbeOutcomes(outcomes)
        setProbes((prev) => ({
          ...prev,
          [u.key]: { pending: false, result: merged.result, error: merged.error },
        }))
      })()
    },
    [probeTargetsOf],
  )
  const probeUnit = useCallback((u: HitUnit) => probeOne(u), [probeOne])
  /**
   * BUG-1194 / M3（§9.5）：筛选词 chip。首片来自规则的 keyword，可删除、可追加；
   * chip 只在**已加载命中**上做本地 AND 收敛，服务端 filter.hits 总数不变。
   */
  const [keywordChips, setKeywordChips] = useState<string[]>(() => parseKeywordChips(filter.keyword))
  /** M21：输入框常驻；草稿本身即搜索词，回车才固化为标签。 */
  const [chipDraft, setChipDraft] = useState('')
  /** BUG-1350/D2：剧集聚合选中的季集槽位键（`season:n`）；null = 不收敛（与 chip 取 AND）。 */
  const [episodeChip, setEpisodeChip] = useState<string | null>(null)
  useEffect(() => {
    setKeywordChips(parseKeywordChips(filter.keyword))
    setChipDraft('')
    setEpisodeChip(null)
  }, [filter.id, filter.keyword])

  /** 草稿参与实时 AND 过滤：输入即搜索，不等回车（M21）。 */
  const effectiveChips = useMemo(() => {
    const draft = chipDraft.trim()
    return draft && !keywordChips.includes(draft) ? [...keywordChips, draft] : keywordChips
  }, [keywordChips, chipDraft])

  /** BUG-1350：聚合条计数与 chip 同一份已加载单元，同一 `parseEpisodeRange` 真源。 */
  const episodeBarEntries = useMemo(() => {
    const counts = new Map<string, { season: number; n: number; count: number }>()
    for (const u of units) {
      for (const { season, n } of episodeSlotsOfUnit(u, episodeRules)) {
        const key = episodeSlotKey(season, n)
        const prev = counts.get(key)
        if (prev) prev.count += 1
        else counts.set(key, { season, n, count: 1 })
      }
    }
    return [...counts.values()].sort((a, b) => a.season - b.season || a.n - b.n)
  }, [units, episodeRules])

  const chipFilteredUnits = useMemo(
    () => units.filter((u) => chipMatchesUnit(effectiveChips, u.members)
      && (episodeChip === null
        || episodeSlotsOfUnit(u, episodeRules).some((s) => episodeSlotKey(s.season, s.n) === episodeChip))),
    [units, effectiveChips, episodeChip, episodeRules],
  )

  /** BUG-1350：选中集后另取一条不带 onlyRegistered 的首屏，跨互斥开关取全集做对比。 */
  useEffect(() => {
    if (episodeChip === null) {
      setCompareHits([])
      return
    }
    let alive = true
    void listTgMonitorFilterMessages(filter.id, PAGE_SIZE, undefined, { onlyRegistered: false })
      .then((items) => { if (alive) setCompareHits(items) })
      .catch(() => { if (alive) setCompareHits([]) })
    return () => { alive = false }
  }, [episodeChip, filter.id])

  const compareUnits = useMemo(
    () => episodeChip === null
      ? []
      : groupHits(compareHits).filter((u) =>
        episodeSlotsOfUnit(u, episodeRules).some((s) => episodeSlotKey(s.season, s.n) === episodeChip)),
    [compareHits, episodeChip, episodeRules],
  )
  /** 当前选中槽位的人读标题（S<n>E<m>），对比区与清除按钮共用同一派生。 */
  const episodeChipLabel = useMemo(() => {
    if (episodeChip === null) return ''
    const [season, n] = episodeChip.split(':')
    return `S${season}E${n}`
  }, [episodeChip])

  const addKeywordChips = useCallback((raw: string) => {
    const parts = parseKeywordChips(raw)
    if (parts.length === 0) return
    setKeywordChips((prev) => {
      const next = [...prev]
      for (const p of parts) if (!next.includes(p)) next.push(p)
      return next.slice(0, 12)
    })
    setChipDraft('')
  }, [])
  const removeKeywordChip = useCallback((index: number) => {
    setKeywordChips((prev) => prev.filter((_, i) => i !== index))
  }, [])

  /**
   * M14：列表可见单元。`onlyMissing` 时剔掉「整组都已有字节」的单元 ——
   * 判据与 `ingest()` 的 `!m.downloaded` 完全一致，杜绝「显示一套、下载另一套」。
   * 部分缺失的单元照常显示（用户要能看见「这一组里还差哪几集」）。
   */
  const visibleUnits = useMemo(() => {
    // BUG-1194 / M3：先按关键词 chip 收敛，再叠加字节态/登记态开关。
    let out = chipFilteredUnits
    // BUG-1280 NG（2026-12-05 用户裁定）：状态唯一——「已入库」= 单元内所有成员都已登记。
    // 旧口径 some() 把部分登记相册整组暴露为可修正，导致未入库成员被拖进修正路径。
    // M17：后端缺字段时不做本地过滤（undefined 当 false 会全筛空），保留列表 + 显式提示。
    if (onlyRegistered && !registeredUnsupported) {
      out = out.filter((u) => u.members.every((m) => m.registered === true))
    }
    // M14：字节态开关；M17 起与登记态互斥（handler 保证不会同时为 true）。
    if (onlyMissing) out = out.filter((u) => u.members.some((m) => !m.downloaded))
    return out
  }, [chipFilteredUnits, onlyMissing, onlyRegistered, registeredUnsupported])
  /** 被开关/chip 隐去的单元数 —— 空态要说清「不是没有命中，是被筛掉了」。 */
  const hiddenByMissing = chipFilteredUnits.length - visibleUnits.length
  /** 被 chip/开关隐藏但仍处于勾选态的单元：必须显式报数并可一键清掉，禁「看不见却被入库」。 */
  const hiddenSelectedKeys = useMemo(() => {
    const visible = new Set(visibleUnits.map((u) => u.key))
    return [...selected].filter((k) => !visible.has(k))
  }, [selected, visibleUnits])

  /**
   * BUG-1354 / D2：批量水印检查入口。
   * 有勾选 ⇒ 只探测「勾选 ∩ 当前可见」（用户问的「是否需要配合选择处理」）；
   * 零勾选 ⇒ 探测当前筛选全集。两种口径都复用单条探测链，不另造后端。
   */
  const [probeScope, setProbeScope] = useState<'selected' | 'all'>('all')
  const [probeBatchSize, setProbeBatchSize] = useState(0)
  const probeVisibleUnits = useCallback(() => {
    const useSelected = selected.size > 0
    const pool = useSelected
      ? visibleUnits.filter((u) => selected.has(u.key))
      : visibleUnits
    setProbeScope(useSelected ? 'selected' : 'all')
    setProbeBatchSize(pool.length)
    for (const u of pool) probeOne(u)
  }, [selected, visibleUnits, probeOne])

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

  /** 2026-12-11 终局裁定 #38–#40：入库行水印标记**只有一个真源 verdict**（0/1/2）。
   *  已入库条目：一次请求拿全页 by-refs 摘要（禁逐行 N+1）取 `media_item.watermark_verdict`；
   *  未入库条目：入库前探测帧 OCR 直接出 verdict（见 `probes`）。两者只在渲染处汇合，
   *  名单（黑/白/中间）是配置，绝不参与标记。 */
  const [watermarkVerdicts, setWatermarkVerdicts] = useState<Record<string, WatermarkVerdict>>({})
  useEffect(() => {
    let alive = true
    const refs = [...new Set(visibleUnits.flatMap((u) => unitRefs(u).map((x) => x.ref)))]
    if (refs.length === 0) { setWatermarkVerdicts({}); return }
    void findMediaItemsByRefs('tg', refs, true)
      .then((d) => {
        if (!alive) return
        const next: Record<string, WatermarkVerdict> = {}
        for (const [ref, badge] of Object.entries(d.watermarks)) {
          next[ref] = badge.verdict
        }
        setWatermarkVerdicts(next)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [visibleUnits, unitRefs])

  /**
   * 2026-12-11 用户 NG「识别了状态呢?」：探测帧 OCR 认出的水印文字 + 名单态必须可见、可登记。
   * 名单态只作可视化选择（黑/白/中间/未登记），不写 verdict、不勾选入库、不拦截。
   * registeredOverrides 记录本次会话刚登记的文字，登记后立即把「未登记(new)」刷新为新态。
   */
  const [registeredOverrides, setRegisteredOverrides] = useState<Record<string, string>>({})
  const [registeringText, setRegisteringText] = useState<string | null>(null)
  /** BL10：登记态可选，不再硬编码 black。 */
  const [registerStateByText, setRegisterStateByText] = useState<Record<string, WatermarkListRuleState>>({})
  const registerRecognizedText = useCallback(
    async (text: string) => {
      setRegisteringText(text)
      try {
        const state = registerStateByText[text] ?? 'black'
        await addBlacklist(text, state)
        const list = await listBlacklist()
        const hit = list.find((b) => b.text === text)
        if (hit) setRegisteredOverrides((prev) => ({ ...prev, [text]: hit.state }))
      } finally {
        setRegisteringText(null)
      }
    },
    [registerStateByText],
  )
  const recognizedTextsOf = useCallback(
    (result: TgMediaProbeResult | null | undefined): TgProbeRecognizedText[] => {
      const wm = result?.watermark
      if (!wm?.texts?.length) return []
      const states = wm.listStates ?? []
      return wm.texts.map((text) => {
        const found = states.find((s) => s.text === text)
        return {
          text,
          state: (registeredOverrides[text] ?? found?.state ?? 'new') as TgProbeRecognizedText['state'],
          matchedText: found?.matchedText ?? null,
        }
      })
    },
    [registeredOverrides],
  )

  /**
   * BUG-1352 / D1：verdict 只来自用户在配置里的人工标示（`media_item.watermark_verdict`）。
   * 探测 OCR 认出文字 ≠ 标脏：它只作为「是什么水印」的内容标识与入库确认提示，
   * 不能让机器替用户写出「第三方脏水印」反馈。
   */
  const watermarkMarkVerdict = useCallback(
    (u: (typeof units)[number]): WatermarkVerdict =>
      manualWatermarkVerdict(unitRefs(u).map((x) => x.ref), watermarkVerdicts),
    [watermarkVerdicts, unitRefs],
  )

  /* ---- BL11 / BUG-1351：颜色三态语义 + 水印文字内容标识 + 入库接受确认闸门 ---- */

  /**
   * 该单元的水印文字原文（"是什么水印"的内容标识）。只来自探测 OCR 文字，
   * 与展开区 `recognizedTextsOf()` 同源；没有文字返回空串，徽标显示"未识别"。
   */
  function watermarkTextOf(u: (typeof units)[number]): string {
    return (probes[u.key]?.result?.watermark?.texts ?? [])
      .filter((x) => typeof x === 'string' && x.trim().length > 0)
      .join(' ')
  }

  /**
   * 该单元是否带"可确认的水印标识"：有 OCR 水印文字，或已入库有明确黑/白判定。
   * verdict=0 且无文字 = 完全没识别出水印 ⇒ 不弹确认（无内容可确认）。
   * 这是入库闸门的作用域，不是判定门禁：黑 != 不可入库，确认后照样入队。
   */
  const watermarkConfirmTargetsOf = useCallback((u: (typeof units)[number]): boolean => {
    const wm = probes[u.key]?.result?.watermark
    if ((wm?.texts ?? []).some((x) => typeof x === 'string' && x.trim().length > 0)) return true
    for (const { ref } of unitRefs(u)) {
      const v = watermarkVerdicts[ref]
      if (v === WATERMARK_VERDICT_DIRTY || v === WATERMARK_VERDICT_ORIGINAL) return true
    }
    return false
  }, [probes, watermarkVerdicts, unitRefs])

  /**
   * 入库前的会话确认闸门：目标非空时挂起 Promise，用户点「接受并入库」resolve(true)，
   * 点取消 / ✕ / Esc（DialogShell onClose）resolve(false)。不持久化、不写 verdict、不改名单。
   */
  const [ingestWatermarkConfirm, setIngestWatermarkConfirm] = useState<{
    targets: string[]
    resolve: (accepted: boolean) => void
  } | null>(null)
  const confirmWatermarkAccept = useCallback((targetKeys: string[]): Promise<boolean> => {
    if (targetKeys.length === 0) return Promise.resolve(true)
    return new Promise((resolve) => setIngestWatermarkConfirm({ targets: targetKeys, resolve }))
  }, [])

  /** BL10：按集计算规则命中；规则关闭时空集，不改变任何既有勾选/标记语义。 */
  const skippedKeys = useMemo(
    () => skipWatermarkHit
      ? units.filter((u) => watermarkRuleHitOf(u, probes[u.key]?.result?.watermark)).map((u) => u.key)
      : [],
    [skipWatermarkHit, units, probes],
  )
  /** 探测是异步的：结果回来时要用最新开关，不能用旧闭包把用户新开的规则漏掉。 */
  const skipWatermarkHitRef = useRef(skipWatermarkHit)
  useEffect(() => { skipWatermarkHitRef.current = skipWatermarkHit }, [skipWatermarkHit])
  useEffect(() => {
    if (!skipWatermarkHitRef.current || skippedKeys.length === 0) return
    const skipped = new Set(skippedKeys)
    setSelected((prev) => {
      const next = new Set(prev)
      for (const k of prev) if (skipped.has(k)) next.delete(k)
      return next.size === prev.size ? prev : next
    })
  }, [skippedKeys])

  /**
   * BUG-1168 / BUG-1263：dev-only 只读探针只暴露单元清单，不再暴露「登记态」。
   * 入口恒定存在；真实重归必须走行尾按钮 → 目标剧集弹窗一次选完。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__debugReingest = {
      units: () => units.map((u) => ({ key: u.key, members: u.members.length })),
    }
    return () => { delete (window as unknown as Record<string, unknown>).__debugReingest }
  }, [units])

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
   * 为什么不自动勾选：勾选是工作台态（BUG-1315 默认不选、用户主动挑选，BUG-341）。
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
  /** BUG-1191：距上次访问新增的单元（跨会话差集，琥珀描边）。 */
  const [newSinceVisitKeys, setNewSinceVisitKeys] = useState<Set<string>>(new Set())

  const pullNewHead = useCallback(async () => {
    if (headBusyRef.current) return
    headBusyRef.current = true
    try {
      // 无游标 = 最新一页；新命中永远在头部（列表按 新→旧）。
      const items = await listTgMonitorFilterMessages(filter.id, PAGE_SIZE, undefined, { onlyRegistered })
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
      // BUG-1191：会话内新到的同时也算「上次访问后新增」；立刻写回基线，
      // 下次打开不再重复标红（用户这一次已经看见）。
      setNewSinceVisitKeys((prev) => {
        const next = new Set(prev)
        for (const k of freshKeys) next.add(k)
        return next
      })
      rememberUnits(filter.id, freshKeys)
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
  }, [filter.id, submitted, onlyRegistered])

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
    setNewSinceVisitKeys(new Set())
    // 换规则 = 新工作台：勾选态复位，「新来的」标记也要清零（否则上一规则的
    // 视觉强调会随新列表延续下来），等首屏到位后重来（见下方 didInitSelect）。
    didInitSelect.current = false
    touchedRef.current = new Set()
    setSubmitted(new Set()) // BUG-485：submitted 是工作台态，随换规则复位
    hitsBaselineRef.current = null
    void (async () => {
      try {
        const items = await listTgMonitorFilterMessages(filter.id, PAGE_SIZE, undefined, { onlyRegistered })
        if (!cancelled) {
          // M17：旧后端不返回 registered 字段时，本地幂等过滤会把全部当 false ⇒ 筛空。
          // 识别字段缺失（items 非空却没有一条带该字段）⇒ 显式提示，禁止静默空列表。
          setRegisteredUnsupported(
            onlyRegistered && items.length > 0 && !items.some((h) => typeof h.registered === 'boolean'),
          )
          setHits(items)
          // BUG-1191：首访只建立基线（不把整页误标新增）；之后按差集标「上次访问后新增」。
          const currentKeys = groupHits(items).map((u) => u.key)
          const seen = readSeenUnits(filter.id)
          setNewSinceVisitKeys(
            seen.initialized ? new Set(currentKeys.filter((k) => !seen.keys.has(k))) : new Set(),
          )
          rememberUnits(filter.id, currentKeys)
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
  }, [filter.id, onlyRegistered])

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
      }, { onlyRegistered })
      setHits((prev) => [...prev, ...items])
      // 翻页**不重置**已选（BUG-327「用户只做减法」）：用户翻页前取消的勾选
      // 不能被「加载更多」静默还原——那等于替用户把减法加回去。新页只做
      // 增量默认勾选（缺字节 = 要下载的），老页的勾选态原样带过去；
      // 且跳过用户显动过的单元（BUG-341：同相册跨页带回时不得还原）。
      const fresh = groupHits(items)
      // BUG-1191：翻出的历史单元并入已见基线，下次打开不会被误判为新增。
      rememberUnits(filter.id, fresh.map((u) => u.key))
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
  }, [hits, loadingMore, hasMore, filter.id, submitted, onlyRegistered])

  const toggleExpand = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  /** 可勾选 = 当前**可见**单元里组内还有缺字节成员、且本会话尚未提交过的单元。
   *  BUG-1194 / M3：chip 隐去的单元不得进入全选作用域（BUG-1315 默认不选）。 */
  const visibleSelectable = useMemo(
    () => chipFilteredUnits.filter(
      (u) => visibleUnits.some((v) => v.key === u.key)
        && !submitted.has(u.key)
        && u.members.some((m) => !m.downloaded)
        // BL10：规则开启时命中集不进全选作用域；手动勾选仍保留（逐集覆盖）。
        && (!skipWatermarkHit || !watermarkRuleHitOf(u, probes[u.key]?.result?.watermark)),
    ),
    [chipFilteredUnits, visibleUnits, submitted, skipWatermarkHit, probes],
  )

  // BUG-1315：首屏默认不选。只在**首屏到位后执行一次**：不能随单元变化重跑——
  // 翻页追加新单元时不得替用户改勾选（见 loadMore 的增量合并）。
  useEffect(() => {
    if (didInitSelect.current || loading || visibleUnits.length === 0) return
    didInitSelect.current = true
    setSelected(new Set())
  }, [loading, visibleUnits])

  const allChecked = visibleSelectable.length > 0 && visibleSelectable.every((u) => selected.has(u.key))
  const someChecked = visibleSelectable.some((u) => selected.has(u.key))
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
    // chip 后仍可见、且可入库的单元才是「全选」作用域（M3 / D3=A）。
    const scope = chipFilteredUnits.filter((u) => visibleSelectable.some((v) => v.key === u.key))
    for (const u of scope) touchedRef.current.add(u.key)
    setSelected(allChecked ? new Set() : new Set(scope.map((u) => u.key)))
  }, [allChecked, chipFilteredUnits, visibleSelectable])

  const clearHiddenSelected = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const k of hiddenSelectedKeys) next.delete(k)
      return next
    })
  }, [hiddenSelectedKeys])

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
  /**
   * BUG-1109 复报（M16）：全量 / 部分登记纠错与「零登记已缓存」修复入库共用同一提交函数。
   * `forceAll=true` 只把「已缓存成员」也纳入下发集合，不另起一套 enqueue 逻辑。
   */
  const submitIngest = useCallback(async (picked: HitUnit[], forceAll = false) => {
    if (picked.length === 0) {
      setNotice(t('tg.filterIngestNone'))
      return
    }
    const membersOf = (u: HitUnit) => forceAll
      ? u.members.map((m) => ({ ...m, downloaded: false }))
      : u.members.filter((m) => !m.downloaded)
    // BUG-595：先确认归到哪部剧（同一个弹窗）。取消 ⇒ 整批不入队，
    // 不留「一半已入队、一半没入」的中间态。
    /**
     * BUG-1201 / M6-3：筛选词是用户显式输入的剧名，优先级最高；组内 caption 只用于
     * 组标题展示与候选投票，纯集号（EP23）不得当剧名。集号推断仍走 buildLandingRows。
     */
    const fallbackTitle = (filter.keyword || filter.label || '').trim()
    // BUG-965 / BUG-1063：组内序预览直接读 buildLandingRows，不再由本地单数字正则另算。
    const groupDescs: IngestGroupDesc[] = picked.map((u) => {
      const members = membersOf(u)
      const photoMembers = members.filter((m) => m.type === 'photo')
      const videoMembers = members
        .filter((m) => m.type !== 'photo')
        .sort((a, b) => a.messageId - b.messageId)
      const seeds = videoMembers.map((m) => {
        const { hint, hintEnd } = parseEpisodeRange(m.caption || m.fileName, episodeRules)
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
      const captionTitle = u.members
        .map((m) => guessIngestTitle(m.caption))
        .find((x) => x.length > 0)
      const fileNameTitle = captionTitle
        ? undefined
        : u.members.map((m) => guessIngestTitle(m.fileName)).find((x) => x.length > 0)
      const groupTitle =
        captionTitle || fileNameTitle || fallbackTitle || t('tg.albumN', { n: members.length })
      return {
        key: u.key,
        channelId: u.channelId,
        groupId: u.groupId,
        title: groupTitle,
        count: members.length,
        videos: videoMembers.map((m, i) => ({
          messageId: m.messageId,
          title:
            guessIngestTitle(m.caption || m.fileName) ||
            (m.caption || m.fileName || `#${m.messageId}`).split('\n')[0].trim(),
          ep: landing[i]?.episodeNo || null,
          // BUG-1219：原文与组预览同源；弹窗不得拿清理后的 title 再解析一次。
          hintSource: (videoMembers[i]?.caption || videoMembers[i]?.fileName || '').split(/\r?\n/)[0],
          kind: 'video' as const,
        })),
        // BUG-1064：图片只随宿主视频落位；这里只保留消息号用于下载与顺序绑定，不再作为独立归属目标。
        photos: photoMembers.map((m) => m.messageId).sort((a, b) => a - b),
      }
    })
    // 显式筛选词优先；无筛选词时才按多组清理后的标题多数投票。
    const defaultTitle = guessBatchTitle(
      fallbackTitle,
      groupDescs.map((g) => g.title),
    )
    const choice = onChooseIngestTitle
      ? await onChooseIngestTitle(defaultTitle, picked.length, groupDescs)
      : { title: defaultTitle }
    if (!choice) return
    // BL11 / BUG-1351：入库前"是否接受该水印"确认闸门。只对带水印标识的选中项弹确认；
    // 取消 ⇒ 整批不入队（无"一半入队"中间态）；确认 ⇒ 继续原入队流程。
    // 闸门是会话态：不写 verdict、不改名单、不改 selected，只拦截/放行 enqueueCacheTask。
    const wmTargets = picked.filter((u) => watermarkConfirmTargetsOf(u)).map((u) => u.key)
    const accepted = await confirmWatermarkAccept(wmTargets)
    if (!accepted) return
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
      const ids = selectIngestMessageIds(membersOf(u), {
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
    // BL11：闸门函数必须进依赖，否则 submitIngest 闭包捕获首次渲染的空 probes ⇒ 永不弹确认。
  }, [onIngested, t, watermarkConfirmTargetsOf, confirmWatermarkAccept])

  const ingest = useCallback(async () => {
    // BUG-1194 / M3：被 chip/开关隐藏但仍勾选的单元不下发，杜绝「看不见却被入库」。
    const visibleKeys = new Set(visibleUnits.map((u) => u.key))
    const picked = chipFilteredUnits.filter((u) => selected.has(u.key) && visibleKeys.has(u.key))
    await submitIngest(picked, false)
  }, [chipFilteredUnits, visibleUnits, selected, submitIngest])

  /**
   * BUG-1168：重归只做一次选择。目标剧集弹窗提交后直接带着 `choice` 进这里，
   * 不再写第二套 reingestSeason/StartNo state，也不再渲染第二弹窗。
   *
   * BUG-1280 NG（2026-12-05 用户裁定）：状态唯一——「修正归属」只作用于已入库条目。
   * 未登记成员不参与、不补登记、不为其新建剧集；BUG-1109 M16 的「部分登记只重归已登记」
   * 与 BUG-1263 的「未登记成员同目标补登记」口径一并作废。
   */
  const executeReingest = useCallback(async (
    key: string,
    choice: {
      seriesId?: number
      title: string
      numbering?: { mode: 'append' | 'byTitle' | 'fromStart' | 'custom'; startNo?: number; season: number }
      contentType?: ContentType
      landingRows?: LandingRow[]
      explicitNumbering?: boolean
    },
  ) => {
    if (reingestBusyRef.current) return
    const u = units.find((x) => x.key === key)
    if (!u) return
    reingestBusyRef.current = true
    setReingestingKey(key)
    setNotice(null)
    try {
      const ordered = unitRefs(u)
      /* BUG-1165：一次拿 ids + 落库 kind。判据必须用 media_item.kind，
       * 不用 TG 消息 type（消息标 video 而落库 photo 时会误送 video-only 槽位）。 */
      const found = await findMediaItemsByRefs('tg', ordered.map((x) => x.ref))
      /* BUG-1164：按 kind 分流——分集槽只收 video，photo 走集级挂图。 */
      const plan = planReingestByKind(ordered, found.ids, found.kinds)
      if (plan.rejected.length > 0) {
        throw new Error(t('tg.filterReingestUnsupportedType', {
          types: [...new Set(plan.rejected.map((x) => x.type))].join(', '),
        }))
      }
      // BUG-1280 NG：by-refs 查不到 = 未入库，禁止修正、禁止新建剧集、禁止补登记。
      if (plan.unknown.length > 0) {
        throw new Error(t('tg.filterReingestPartialMissing', { n: plan.unknown.length }))
      }
      const movedCount = plan.videos.length + plan.photos.length
      if (movedCount === 0) return

      // 目标剧集：选了已有就用它，否则用弹窗给出的真标题新建（标题禁止回退）。
      let targetSeriesId = choice.seriesId
      if (!targetSeriesId) {
        const made = await createSeries({ title: choice.title })
        targetSeriesId = made.id
      }
      const target = await getSeries(targetSeriesId)
      /* BUG-1166/1168/1263：几对应几 —— 落位真源是本轮目标弹窗的 landingRows / numbering。
       * 选季 2 起点 4/5/6 就直接落 S2E4/E5/E6；不再弹第二套输入框。未登记成员仍绑定
       * 同一个 TG ref，走同一个目标剧集，不再因登记态切换按钮或改写既有 item。 */
      const videoRefs = ordered.filter((m) => m.type !== 'photo')
      const landing = planReingestLandingFromChoice(
        videoRefs, target.episodeCount ?? 0, choice,
      )
      const episodeByMessage = new Map<number, number>()
      videoRefs.forEach((m, i) => {
        const n = landing.episodes[i]
        if (Number.isFinite(n)) episodeByMessage.set(m.messageId, n)
      })

      let photoHostEpisode: number | null = null
      for (let i = 0; i < plan.videos.length; i += 1) {
        const episodeNo =
          episodeByMessage.get(plan.videos[i].messageId) ?? landing.episodes[i]
        const rep = await moveItemToSlot(
          plan.videos[i].id, targetSeriesId, episodeNo, landing.season,
        )
        if (photoHostEpisode === null) photoHostEpisode = rep.targetEpisodeId
      }
      if (plan.photos.length > 0) {
        if (photoHostEpisode === null) {
          throw new Error(t('tg.filterReingestPhotoNoHost'))
        }
        const host = target.episodes.find((e) => e.id === photoHostEpisode)
        const existingImages = (host?.images ?? []).map((im) => im.itemId)
        await attachEpisodeImages(photoHostEpisode, [...existingImages, ...plan.photos])
      }

      /* BUG-1280 NG：未登记成员不在此补登记——入库是另一条独立路径（「入库选中」），
       * 修正归属不得顺手建剧集或补登记，否则会留下没有入库视频的剧集条目。 */
      /* BUG-1169：写后先失效再回报成功。用户可能在写之前打开过目标剧详情，
       * `loadSeriesDetail` 的会话缓存会返回写前的分集列表（只见 EP5/6，不见 EP7）。
       * 这里按前缀一次作废：detail / 剧集目录 / 条目列表三份视图同源重读。 */
      invalidateCache(cacheKey.seriesDetail(targetSeriesId))
      invalidateCache(cacheKey.seriesListPrefix())
      invalidateCache(cacheKey.mediaListPrefix())
      /* BUG-1171：作废缓存只让「下次打开」读到新值；已渲染的详情视图 state
       * 必须靠 media-changed 才会重取。后端 move-to-slot / attach-images 已广播，
       * 但桌面壳 SSE 不保证在场/及时，前端自身写路径再本地广播一次（与 patchSeries
       * 同纪律）。顺序：失效在前、广播在后，订阅者回调里才拿得到新数据。 */
      notifyMediaChanged()
      setNotice(t('tg.filterReingestDone', {
        n: movedCount,
        title: choice.title,
      }))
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
      reingestBusyRef.current = false
      setReingestingKey(null)
    }
  }, [units, onIngested, t, unitRefs])

  /**
   * BUG-1148 复报：重归按钮要在折叠行尾常驻，因此把「选归属 → 执行」从 JSX 里
   * 抽成单一入口；按钮位置只由 `TgCardRow` 的 tail 决定，不再随 meta 行换行漂移。
   */
  const openReingest = useCallback(async (u: (typeof units)[number]) => {
    if (!onChooseIngestTitle || reingestBusyRef.current) return
    // BUG-1280 NG：入口即守门——未入库成员不进修正归属流程。
    // 只在字段明确为 false 时拒绝；旧后端缺字段（undefined）按 M17 不静默拦。
    const unregistered = u.members.filter((m) => m.registered === false).length
    if (unregistered > 0) {
      setNotice(t('tg.filterReingestPartialMissing', { n: unregistered }))
      return
    }
    const ordered = unitRefs(u)
    const videoRows = ordered
      .filter((m) => m.type !== 'photo')
      .map((m) => {
        const hit = u.members.find((x) => x.messageId === m.messageId)
        const range = parseEpisodeRange(hit?.caption ?? hit?.fileName ?? '', episodeRules)
        return {
          messageId: m.messageId,
          title: hit ? hitTitle(hit) : `${m.messageId}`,
          ep: range.hint,
          // BUG-1219：重归路径同样原文分流，避免弹窗从清理标题再推断一次。
          hintSource: (hit?.caption ?? hit?.fileName ?? '').split(/\r?\n/)[0],
          kind: 'video' as const,
        }
      })
    const photoRows = ordered.filter((m) => m.type === 'photo').map((m) => m.messageId)
    const groups: IngestGroupDesc[] = [{
      key: u.key,
      channelId: u.channelId,
      groupId: u.groupId,
      title: unitTitle(u),
      count: u.members.length,
      videos: videoRows,
      photos: photoRows,
    }]
    const choice = await onChooseIngestTitle(unitTitle(u), u.members.length, groups, 'reingest')
    if (choice) await executeReingest(u.key, choice)
  }, [episodeRules, executeReingest, onChooseIngestTitle, t, unitRefs])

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
        {/*
         * BUG-1194 / M20+M21：标题位就是 token 输入框——与媒体库搜索框同一组件、同一形态。
         * 点框内任意处即光标，输入即搜索（草稿参与 AND），回车固化为可删标签；
         * 「+ 添加文字」这个多余入口已删除；caption-only 口径退到 title 提示。
         */}
        <TokenSearchInput
          containerClassName={cn(TOOLBAR_FIELD_HEIGHT, 'min-w-0 flex-1')}
          containerTestid="tg-filter-chip-bar"
          containerTitle={t('tg.filterMatchOn')}
          aria-label={t('tg.filterKeywordChipHint')}
          placeholder={t('tg.filterKeywordChipHint')}
          testid="tg-filter-chip-input"
          value={chipDraft}
          onChange={setChipDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); addKeywordChips(chipDraft) }
            if (e.key === 'Escape') { e.preventDefault(); setChipDraft('') }
          }}
          chips={keywordChips.map((chip, i) => ({
            key: `${i}:${chip}`,
            label: chip,
            removeLabel: t('tg.filterKeywordChipRemove'),
            onRemove: () => removeKeywordChip(i),
            testid: 'tg-filter-keyword-chip',
            removeTestid: 'tg-filter-chip-remove',
          }))}
        />
        {/* M15（2026-12-02 用户：「你按钮加载哪里? 不能破坏布局」）：
            只看缺失的开关从**副条**移到标题栏，与计数并排。
            副条原本只有一行匹配说明（`py-1.5` ≈ 20px），塞进 `h-4` 复选框后
            整条被撑高、说明被挤断 —— 那正是用户说的「破坏布局」。
            标题栏本身是定高动作行，`shrink-0` 的紧凑按钮不改变任何已有行高。 */}
        <button
          type="button"
          className={cn(
            'shrink-0 rounded-md border px-2 py-0.5 text-[12px] transition-colors',
            onlyMissing
              ? 'border-accent/60 bg-accent/10 text-accent'
              : 'border-border-subtle text-fg-mid hover:border-accent/40 hover:text-fg-strong',
          )}
          onClick={toggleOnlyMissing}
          aria-pressed={onlyMissing}
          title={t('tg.filterOnlyMissingHint')}
          data-testid="tg-filter-only-missing"
          data-active={onlyMissing ? '1' : '0'}
        >
          {t('tg.filterOnlyMissing')}
        </button>
        {/* BUG-1280：只看已入库（登记态）。与「只看缺失」同一动作行、同一紧凑样式，
            并排不撑高；切换即重拉首屏（服务端 registered 过滤），本地再幂等筛一次。 */}
        <button
          type="button"
          className={cn(
            'shrink-0 rounded-md border px-2 py-0.5 text-[12px] transition-colors',
            onlyRegistered
              ? 'border-accent/60 bg-accent/10 text-accent'
              : 'border-border-subtle text-fg-mid hover:border-accent/40 hover:text-fg-strong',
          )}
          onClick={toggleOnlyRegistered}
          aria-pressed={onlyRegistered}
          data-aria-disabled={onlyMissing ? '1' : undefined}
          title={t('tg.filterOnlyRegisteredHint')}
          data-testid="tg-filter-only-registered"
          data-active={onlyRegistered ? '1' : '0'}
        >
          {t('tg.filterOnlyRegistered')}
        </button>
        {/* BUG-1354 / D2：批量探测入口。勾选时只探勾选∩可见，零勾选探当前筛选全集。 */}
        <button
          type="button"
          onClick={probeVisibleUnits}
          title={t('tg.filterProbeAllHint')}
          data-testid="tg-filter-probe-all"
          data-scope={probeScope}
          data-size={probeBatchSize}
          className="shrink-0 rounded-md border border-border-subtle px-2 py-0.5 text-[12px] text-fg-mid hover:border-accent/40 hover:text-fg-strong"
        >
          {t('tg.filterProbeAll')}
        </button>
        {/* BL10：独立规则，默认关闭。与字节态/登记态开关正交，不藏在设置页里。 */}
        <button
          type="button"
          className={cn(
            'shrink-0 rounded-md border px-2 py-0.5 text-[12px] transition-colors',
            skipWatermarkHit
              ? 'border-accent/60 bg-accent/10 text-accent'
              : 'border-border-subtle text-fg-mid hover:border-accent/40 hover:text-fg-strong',
          )}
          onClick={() => updateSettings({ tgSkipWatermarkHit: !skipWatermarkHit })}
          aria-pressed={skipWatermarkHit}
          title={t('tg.filterSkipWatermarkHint')}
          data-testid="tg-filter-skip-watermark"
          data-active={skipWatermarkHit ? '1' : '0'}
        >
          {t('tg.filterSkipWatermark')}
        </button>
        {skipWatermarkHit ? (
          <span
            className="shrink-0 rounded-md border border-border-subtle px-2 py-0.5 text-[12px] tabular-nums text-fg-mid"
            data-testid="tg-filter-watermark-skip"
            data-skipped={skippedKeys.length}
            title={t('tg.filterWatermarkRuleSource')}
          >
            {t('tg.filterWatermarkSkipped', { n: skippedKeys.length })}
          </span>
        ) : null}
        <span
          className="shrink-0 rounded-md border border-border-subtle px-2 py-0.5 text-[12px] tabular-nums text-fg-mid"
          data-testid="tg-filter-hit-count"
          data-visible={visibleUnits.length}
          data-total={units.length}
          data-hidden-registered={onlyRegistered ? units.length - visibleUnits.length : 0}
        >
          {hiddenByMissing > 0
            ? t('tg.filterHitsFiltered', { n: visibleUnits.length, total: units.length })
            : t('tg.filterHits', { n: units.length })}
        </span>
      </header>

      {/* BUG-1350：剧集聚合条。chip 之下的紧凑单行，横向滚动，不占第二控件行。 */}
      {episodeBarEntries.length > 0 ? (
        <div className="shrink-0 border-b border-border-subtle/60 px-3 py-1" data-testid="tg-filter-episode-bar">
          <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap">
            <span className="shrink-0 text-[11px] text-muted">{t('tg.filterEpisodeBarLabel')}</span>
            {episodeBarEntries.map(({ season, n, count }) => {
              const key = episodeSlotKey(season, n)
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`tg-filter-episode-S${season}E${n}`}
                  data-season={season}
                  data-episode={n}
                  data-active={episodeChip === key ? '1' : '0'}
                  onClick={() => setEpisodeChip((prev) => (prev === key ? null : key))}
                  className={cn(
                    'shrink-0 rounded border px-1.5 py-0.5 text-[11px] tabular-nums transition-colors',
                    episodeChip === key
                      ? 'border-accent/60 bg-accent/10 text-accent'
                      : 'border-border-subtle/60 text-fg-mid hover:border-accent/40 hover:text-fg-strong',
                  )}
                >
                  S{season}E{n}({count})
                </button>
              )
            })}
            {episodeChip !== null ? (
              <button
                type="button"
                data-testid="tg-filter-episode-clear"
                onClick={() => setEpisodeChip(null)}
                className="shrink-0 rounded border border-border-subtle/60 px-1.5 py-0.5 text-[11px] text-muted hover:text-fg-strong"
              >
                {t('tg.filterEpisodeClear')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* BUG-1350：同集来源对比区。跨互斥开关取全集，只读展示证据，不写 verdict。 */}
      {episodeChip !== null ? (
        <div className="shrink-0 border-b border-border-subtle/60 bg-surface/20 px-3 py-1.5" data-testid="tg-filter-episode-compare">
          <p className="text-[11px] text-muted">
            {t('tg.filterEpisodeCompareTitle', { n: episodeChipLabel, total: compareUnits.length })}
            <span className="ml-2">{t('tg.filterEpisodeCompareSource')}</span>
          </p>
          {compareUnits.length === 0 ? (
            <p className="mt-1 text-[11px] text-muted" data-testid="tg-filter-episode-compare-empty">
              {t('tg.filterEpisodeCompareEmpty')}
            </p>
          ) : (
            <div className="mt-1 space-y-0.5">
              {compareUnits.map((u) => {
                const m = u.members.find((x) => x.type === 'video' || x.type === 'photo') ?? u.members[0]
                const v = watermarkMarkVerdict(u)
                return (
                  <div
                    key={u.key}
                    data-testid="tg-filter-episode-compare-row"
                    data-unit-key={u.key}
                    data-verdict={v}
                    className="flex items-center gap-2 rounded border border-border-subtle/40 bg-surface/30 px-2 py-0.5 text-[11px] text-fg-mid"
                  >
                    <span className={v === WATERMARK_VERDICT_DIRTY ? 'text-danger' : v === WATERMARK_VERDICT_ORIGINAL ? 'text-success' : 'text-muted'}>
                      {t(watermarkVerdictLabelKey(v))}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={m?.caption ?? ''}>
                      {unitRawTitle(u)}
                    </span>
                    <span className="shrink-0 tabular-nums">{m?.width && m?.height ? `${m.width}×${m.height}` : '?'}</span>
                    <span className="shrink-0 tabular-nums">{m?.size ? `${Math.round(m.size / 1024)} KB` : '?'}</span>
                    <span className="shrink-0 tabular-nums">{m?.duration ? `${m.duration}s` : '?'}</span>
                    <span className="shrink-0 text-muted">
                      {m?.registered === true ? t('tg.filterEpisodeCompareRegistered') : t('tg.filterEpisodeCompareMissing')}
                    </span>
                    {/* D2：对比区不是只读摆设。选这一路来源即写入勾选并收起对比区，
                        回到卡片的执行空间继续入库；不在这里另做一套入库流程。 */}
                    <button
                      type="button"
                      data-testid="tg-filter-episode-compare-pick"
                      data-unit-key={u.key}
                      onClick={() => {
                        setSelected(new Set([u.key]))
                        setEpisodeChip(null)
                      }}
                      className="shrink-0 rounded border border-accent/50 px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent/10"
                    >
                      {t('tg.filterEpisodeComparePick')}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* M17：旧后端（TG sidecar 进程未随 bin 更新）不返回 registered 字段 ⇒
          显式提示，禁止把 undefined 当 false 静默筛空。 */}
      {registeredUnsupported ? (
        <p
          className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[12px] text-rose-500"
          data-testid="tg-filter-registered-unsupported"
        >
          {t('tg.filterRegisteredUnsupported')}
        </p>
      ) : null}

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-1.5" data-testid="tg-filter-hits">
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
        ) : visibleUnits.length === 0 ? (
          /* 空态要说清是「被哪个开关筛空」，不是「没有命中」（BUG-389 同源纪律）。
             BUG-1280：登记态开关为空 ≠ 字节态为空，两句话不能混。 */
          <p className="px-2 py-6 text-center text-[13px] text-muted" data-testid="tg-filter-all-present">
            {onlyRegistered
              ? t('tg.filterAllRegistered', { n: units.length })
              : t('tg.filterAllPresent', { n: units.length })}
          </p>
        ) : (
          visibleUnits.map((u) => {
            const k = u.key
            const checked = selected.has(k)
            const open = expanded.has(k)
            const isAlbum = u.groupId != null
            // 可勾 = 组内还有缺字节成员、且本会话未提交（BUG-485：已提交 = 终态，
            // 与整组已入库同属不可勾；并给「已提交」徽标，不静默装没发生）。
            const pickable = !submitted.has(k) && u.members.some((m) => !m.downloaded)
            /* BUG-1263：修正归属是 TG 单元模板的恒定动作，绑定 TG ref/组；
             * 不因登记态、downloaded、提交态从一个按钮切成另一个按钮。 */
            const isNew = newUnitKeys.has(k)
            const isNewSinceVisit = newSinceVisitKeys.has(k)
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
            // 水印标记：唯一真源 verdict（探测 OCR 或已入库判定），单条与组同一入口。
            const markVerdict = watermarkMarkVerdict(u)
            return (
              <div
                key={k}
                data-testid={isAlbum ? 'tg-filter-group' : 'tg-filter-hit'}
                data-unit-key={k}
                // BUG-437：会话内新到的命中标出来（用户要「新数据用其他颜色标识」）。
                // 只是标记、不改变可用性 —— 它照样能勾、能入库，与老命中的差别只在眼睛。
                data-new-hit={isNew ? '1' : undefined}
                // BUG-1191：跨会话新增独立属性 + 琥珀描边，与会话内新到的蓝色描边区分。
                data-new-since-visit={isNewSinceVisit ? '1' : undefined}
                className={cn(
                  'rounded-md transition-colors',
                  checked && 'bg-accent/5',
                  isNew ? 'bg-accent/5' : null,
                  !isNew && isNewSinceVisit ? 'bg-amber-500/5' : null,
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
                    // BUG-1231：标题 = TG 内容标题原文（与展开成员行 hitTitle 同一 rawTitleOf 真源）。
                    // 不走 cleanTitle、不拼 E 集号/集号未知 —— 显示标题只读不变量。
                    title: unitRawTitle(u),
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
                    <>
                    {/* BL11：三态色语义（黑/白/未确认）+ 水印文字内容标识。
                        未确认态（verdict=0）也必须可见 —— 旧版 null 隐藏会被误读成"没有水印"。 */}
                    {(() => {
                      const wmColor = watermarkColorOf(markVerdict)
                      const wmText = watermarkTextOf(u)
                      return (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1',
                            wmColor === 'black'
                              ? 'text-danger'
                              : wmColor === 'white'
                                ? 'text-success'
                                : 'text-muted',
                          )}
                          title={t(watermarkVerdictLabelKey(markVerdict))}
                          data-testid="tg-filter-watermark-mark"
                          data-verdict={markVerdict}
                          data-color={wmColor}
                          data-watermark-text={wmText}
                        >
                          <span>{t(watermarkVerdictLabelKey(markVerdict))}</span>
                          {wmText ? (
                            <span className="font-medium" data-testid="tg-filter-watermark-text">
                              {wmText}
                            </span>
                          ) : null}
                        </span>
                      )
                    })()}
                    {/* BL10：按集标记「已被规则跳过」；手动勾选仍可覆盖，不是不可入库门禁。 */}
                    {skipWatermarkHit && watermarkRuleHitOf(u, probes[k]?.result?.watermark) ? (
                      <span
                        className="text-[11px] text-muted"
                        data-testid="tg-filter-watermark-skip-unit"
                        data-unit-key={k}
                      >
                        {t('tg.filterWatermarkSkipped', { n: u.members.length })}
                      </span>
                    ) : null}
                    {/* BUG-485：不可勾有两种语义，不混成一个「已下载」——
                       本会话提交过 = 「已提交」（等后台落盘），整组已有字节 = 「已下载」。 */}
                    {submitted.has(k) ? (
                      <span className="text-success" data-testid="tg-filter-submitted">
                        {t('tg.filterSubmittedTag')}
                      </span>
                    ) : !pickable ? (
                      /* BUG-1148 复报：状态只留在 meta 行，动作按钮固定行尾；
                         此前按钮混在 status 里，长标题时随 flex-wrap 掉到第二行。 */
                      <span className="text-success">{t('tg.downloaded')}</span>
                    ) : null}
                    </>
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
                    /* BUG-1148 / BUG-1267：tail 只放面专属「在 TG 中查看」；
                       「修正归属」由共享模板 TgCardRow 固定在尾槽渲染，所有面同源。 */
                    newest != null ? (
                      <TgCardOpenInAppButton
                        label={t('media.viewInTg')}
                        testId="tg-filter-origin-link"
                        onClick={() => onOpenContent(newest.channelId, newest.messageId)}
                      />
                    ) : undefined
                  }
                  /* BUG-1284 M19：登记态决定唯一动作——全成员已登记才有修正归属，
                     与整组入库互斥；未登记单元只有入库动作，不得点击后失败。 */
                  showReingest={u.members.every((m) => m.registered === true)}
                  onReingest={() => { void openReingest(u) }}
                  reingestTestId="tg-filter-reingest"
                  reingestDisabled={reingestingKey != null}
                  children={open ? (
                  <>
                  {(() => {
                    /* BUG-1310：T0 免费元数据 + 主探测入口。受体是这一单元，不进全局工具栏。 */
                    const p = probes[k]
                    const target = probeTargetOf(u)
                    const dims =
                      target?.width && target?.height ? `${target.width}×${target.height}` : '?×?'
                    const size =
                      totalSize >= 1024 * 1024
                        ? `${(totalSize / (1024 * 1024)).toFixed(1)} MB`
                        : totalSize > 0
                          ? `${Math.round(totalSize / 1024)} KB`
                          : '?'
                    const duration = totalDuration > 0 ? `${totalDuration}s` : '?'
                    const mime = target?.mimeType ?? '?'
                    const res = p?.result
                    const details = res?.format
                      ? [
                          res.format.container,
                          res.format.codec,
                          res.format.audioCodec ? `audio ${res.format.audioCodec}` : null,
                          res.format.bitrate
                            ? `${Math.round(res.format.bitrate / 1000)} kbps`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : ''
                    return (
                      <div
                        className="mx-2 mt-2 rounded-md border border-border-subtle/60 bg-surface/30 p-2"
                        data-testid="tg-filter-probe-card"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[12px] text-muted">
                            {dims} · {duration} · {size} · {mime}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-9 text-[12px]"
                            disabled={p?.pending === true}
                            onClick={() => probeUnit(u)}
                            data-testid="tg-filter-probe-button"
                          >
                            {p?.pending ? '…' : t('tg.probeAction')}
                          </Button>
                        </div>
                        {res || p?.error ? (
                          <div className="mt-2 space-y-1" data-testid="tg-filter-probe-result">
                            {/* BL10：默认一行摘要；展开态才渲染帧与文字，大量视频时不再撑爆卡片。 */}
                            <button
                              type="button"
                              data-testid="tg-filter-probe-toggle"
                              data-expanded={probeExpanded[u.key] === true}
                              onClick={() => setProbeExpanded((prev) => ({ ...prev, [u.key]: !prev[u.key] }))}
                              className="flex w-full items-center gap-2 rounded border border-border-subtle/50 bg-surface/30 px-2 py-1 text-left text-[12px] text-muted hover:ring-1 hover:ring-accent/50"
                            >
                              <span>{t('tg.probeSummaryVideos', { n: probeTargetsOf(u).length })}</span>
                              <span>{t('tg.probeSummaryTexts', { n: recognizedTextsOf(res).length })}</span>
                              <span className="ml-auto">
                                {probeExpanded[u.key] === true ? t('tg.probeCollapse') : t('tg.probeExpand')}
                              </span>
                            </button>
                            {probeExpanded[u.key] === true ? (
                            <>
                            <p className="text-[12px] text-muted">
                              {p?.error
                                ? t('tg.probeUnknown', { reason: p.error })
                                : details
                                  ? details
                                  : t('tg.probeUnknown', { reason: res?.reason ?? 'unknown' })}
                            </p>
                            {/* BUG-1341（用户：「入库前预检 生成内容图片无法查看」）：
                                实测旧版五帧各 64×48、`cursor:auto`、无 title、点了没反应 ——
                                水印是画面上的小字，64×48 根本判不了。现在：
                                ① 有画面的帧可点开统一灯箱看原尺寸（翻页看下一帧）；
                                ② 取不到的帧给**帧级原因**（后端 `frames[i].reason`），不写裸 `?`；
                                ③ 不伪造：unknown 帧不渲染 `<img>`，避免「空白图」被读成「无水印」。 */}
                            <div className="flex gap-1">
                              {(() => {
                                const PCTS = [10, 30, 50, 70, 90]
                                const viewable = PCTS.map((pct, index) => ({
                                  pct,
                                  f: res?.frames?.[index],
                                })).filter((v) => v.f?.status === 'ok' && !!v.f.dataUrl)
                                const viewItems: LightboxItem[] = viewable.map((v) => ({
                                  src: String(v.f?.dataUrl),
                                  alt: `${v.pct}%`,
                                  itemId: v.pct,
                                }))
                                return PCTS.map((pct, index) => {
                                  const f = res?.frames?.[index]
                                  const canSee = f?.status === 'ok' && !!f.dataUrl
                                  const why = f?.reason?.trim() || t('tg.probeFrameMissing')
                                  const at = viewable.findIndex((v) => v.pct === pct)
                                  return (
                                    <button
                                      key={pct}
                                      type="button"
                                      data-testid="tg-filter-probe-frame"
                                      data-pct={pct}
                                      data-status={f?.status ?? 'unknown'}
                                      title={canSee ? t('tg.probeFrameZoom', { pct }) : why}
                                      disabled={!canSee}
                                      onClick={() => {
                                        if (at >= 0) setFrameViewer({ items: viewItems, index: at })
                                      }}
                                      className={cn(
                                        'flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle/60 bg-surface/40 text-[11px] text-muted',
                                        canSee && 'cursor-zoom-in hover:ring-1 hover:ring-accent/60',
                                      )}
                                    >
                                      {canSee ? (
                                        <img
                                          src={String(f?.dataUrl)}
                                          alt={`${pct}%`}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <span className="px-1 text-center leading-tight">
                                          {t('tg.probeFrameMissing')}
                                        </span>
                                      )}
                                    </button>
                                  )
                                })
                              })()}
                            </div>
                            {(() => {
                              const recognized = recognizedTextsOf(res)
                              if (recognized.length === 0) {
                                return (
                                  <p className="text-[12px] text-muted" data-testid="tg-probe-no-text">
                                    {t('tg.probeNoText')}
                                  </p>
                                )
                              }
                              const stateLabel = (s: TgProbeRecognizedText['state']) =>
                                s === 'black'
                                  ? t('media.watermark.stateBlack')
                                  : s === 'white'
                                    ? t('media.watermark.stateWhite')
                                    : s === 'middle'
                                      ? t('media.watermark.stateMiddle')
                                      : t('media.watermark.newBadge')
                              const stateClass = (s: TgProbeRecognizedText['state']) =>
                                s === 'black'
                                  ? 'text-danger'
                                  : s === 'white'
                                    ? 'text-success'
                                    : s === 'middle'
                                      ? 'text-warning'
                                      : 'text-muted'
                              return (
                                <div className="mt-2" data-testid="tg-probe-recognized-list">
                                  <p className="text-[12px] text-muted">{t('tg.probeRecognized')}</p>
                                  <ul className="mt-1 space-y-1">
                                    {recognized.map((item) => (
                                      <li
                                        key={item.text}
                                        className="flex flex-wrap items-center gap-2"
                                        data-testid="tg-probe-recognized-text"
                                        data-text={item.text}
                                        data-state={item.state}
                                      >
                                        <span className="text-[12px] text-foreground">{item.text}</span>
                                        <span className={cn('text-[12px]', stateClass(item.state))}>
                                          {stateLabel(item.state)}
                                        </span>
                                        {item.state === 'new' ? (
                                          <>
                                            <NativeSelect
                                              className="w-24 shrink-0"
                                              value={registerStateByText[item.text] ?? 'black'}
                                              onChange={(v) =>
                                                setRegisterStateByText((prev) => ({
                                                  ...prev,
                                                  [item.text]: v as WatermarkListRuleState,
                                                }))
                                              }
                                              options={[
                                                { value: 'black', label: t('media.watermark.stateBlack') },
                                                { value: 'white', label: t('media.watermark.stateWhite') },
                                                { value: 'middle', label: t('media.watermark.stateMiddle') },
                                              ]}
                                              testId={`tg-probe-register-state-${item.text}`}
                                              ariaLabel={item.text}
                                            />
                                            <Button
                                              size="sm"
                                              variant="secondary"
                                              className="h-7 px-2 text-[12px]"
                                              disabled={registeringText === item.text}
                                              data-testid="tg-probe-register-text"
                                              onClick={() => { void registerRecognizedText(item.text) }}
                                            >
                                              {registeringText === item.text ? '…' : t('tg.probeRegister')}
                                            </Button>
                                          </>
                                        ) : null}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )
                            })()}
                            <p className="text-[12px] text-muted">{t('tg.probeFrames', { n: 5 })}</p>
                            </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )
                  })()}
                  {isAlbum ? (
                    /* 相册展开 = 组内全部成员（BUG-341「必须显示组数据」：
                        成员行供预览核对，勾选在组行上，不拆成逐条可勾——
                        组是入库单位，逐条勾选会把「组数据」又变回单条语义）。 */
                    /* BUG-1148 M5：展开区是**同一张卡片内部的内容段**，不是第二张卡片。
                       旧外壳 rounded-md border bg-surface/40 p-2 叠在组行卡片上 ⇒
                       三层卡片、边框贴边框（实测 rowToMember=0、成员间距全 0）。 */
                    <div
                      className="mx-2 mb-1 mt-2 space-y-0.5 border-t border-border-subtle/50 pt-2"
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
                          结构化 meta、标签芯片、应用内定位，与另一面逐字一致。
                          此前这里是手写的 96px tile + 12.5px 标题 + 外链图标（第二套渲染）。
                          BUG-1148 复报（2026-11-27）：展开到成员即止 —— 成员行不再带
                          chevron / 二级详情；缩略图点开看图，溯源走行尾「在 TG 中查看」。 */}
                      {u.members.map((m) => {
                        const mk = keyOf(m)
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
                              open={false}
                              onToggle={() => {}}
                              expandable={false}
                              variant="inline"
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
                              /* BUG-1284 M19：成员行与组行同口径——按登记态二选一，
                                 写路径仍绑定同一 TG 组（u），不产生第二套动作。 */
                              showReingest={u.members.every((m) => m.registered === true)}
                              onReingest={() => { void openReingest(u) }}
                              reingestTestId="tg-filter-member-reingest"
                              reingestDisabled={reingestingKey != null}
                            />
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
                  }
                  </>
                  ) : null}
                />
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
            {t('tg.filterSelected', { n: selected.size - hiddenSelectedKeys.length })}
          </span>
          {/* 未选中仍渲染、只禁用（BUG-327）：按钮消失比灰着更难找。 */}
          <Button
            className="h-9 shrink-0 px-4 text-[13px] font-semibold"
            onClick={() => void ingest()}
            disabled={ingesting || selected.size - hiddenSelectedKeys.length === 0}
            data-testid="tg-filter-ingest"
          >
            {ingesting
              ? t('tg.filterIngesting')
              : t('tg.filterIngest', { n: selected.size - hiddenSelectedKeys.length })}
          </Button>
        </div>
        {hiddenSelectedKeys.length > 0 ? (
          <div
            className="mt-1 flex items-center gap-2 text-[12px] text-fg-mid"
            data-testid="tg-filter-chip-hidden-selected"
          >
            <span>{t('tg.filterChipHiddenNotice', { n: hiddenSelectedKeys.length })}</span>
            <button
              type="button"
              className="h-6 shrink-0 rounded border border-border-subtle px-2 text-[12px]"
              onClick={clearHiddenSelected}
              data-testid="tg-filter-chip-hidden-clear"
            >
              {t('tg.filterChipHiddenClear')}
            </button>
          </div>
        ) : null}
        {notice ? (
          <p className="mt-1 text-[12px] text-fg-mid" data-testid="tg-filter-notice">
            {notice}
          </p>
        ) : null}
      </div>

      {/* BUG-1341：预检帧灯箱。复用统一图片灯箱（`media/Lightbox`），
          `isPhotoOnly` 恒 true —— 预检帧不是可摘除的集级挂图。 */}
      {frameViewer ? (
        <Lightbox
          items={frameViewer.items}
          index={frameViewer.index}
          isPhotoOnly
          onIndexChange={(i) => setFrameViewer((v) => (v ? { ...v, index: i } : v))}
          onClose={() => setFrameViewer(null)}
        />
      ) : null}

      {/* BL11 / BUG-1351：入库前"是否接受该水印"确认闸门。列出带标识项的水印文字与颜色语义，
          取消/✕/Esc 都 resolve(false) 不入队；只有显式接受才 resolve(true) 继续入队。 */}
      {ingestWatermarkConfirm ? (
        <DialogShell
          title={t('tg.watermarkIngestConfirmTitle')}
          testId="tg-watermark-ingest-confirm"
          panelTestId="tg-watermark-ingest-confirm-panel"
          onClose={() => {
            ingestWatermarkConfirm.resolve(false)
            setIngestWatermarkConfirm(null)
          }}
        >
          <div className="w-full rounded-lg border border-border-subtle bg-surface p-5 shadow-2xl">
            <h2 className="pr-8 text-sm font-semibold text-fg-strong">
              {t('tg.watermarkIngestConfirmTitle')}
            </h2>
            <p className="mt-2 text-[12px] leading-relaxed text-fg-mid">
              {t('tg.watermarkIngestConfirmBody', { n: ingestWatermarkConfirm.targets.length })}
            </p>
            <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto" data-testid="tg-watermark-ingest-targets">
              {units
                .filter((u) => ingestWatermarkConfirm.targets.includes(u.key))
                .map((u) => {
                  const v = watermarkMarkVerdict(u)
                  const color = watermarkColorOf(v)
                  const wmText = watermarkTextOf(u)
                  return (
                    <li
                      key={u.key}
                      className="flex items-center gap-2 rounded border border-border-subtle/50 bg-surface/40 px-2 py-1 text-[12px]"
                      data-color={color}
                    >
                      <span
                        className={cn(
                          'shrink-0',
                          color === 'black'
                            ? 'text-danger'
                            : color === 'white'
                              ? 'text-success'
                              : 'text-muted',
                        )}
                      >
                        {t(`tg.watermarkColor.${color}`)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-fg-mid" title={unitRawTitle(u)}>
                        {unitRawTitle(u)}
                      </span>
                      <span className="shrink-0 font-medium text-fg-strong">
                        {wmText || t('tg.probeNoText')}
                      </span>
                    </li>
                  )
                })}
            </ul>
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                data-testid="tg-watermark-ingest-cancel"
                onClick={() => {
                  ingestWatermarkConfirm.resolve(false)
                  setIngestWatermarkConfirm(null)
                }}
              >
                {t('tg.watermarkIngestCancel')}
              </Button>
              <Button
                variant="default"
                size="sm"
                data-testid="tg-watermark-ingest-accept"
                onClick={() => {
                  ingestWatermarkConfirm.resolve(true)
                  setIngestWatermarkConfirm(null)
                }}
              >
                {t('tg.watermarkIngestAccept')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}

      {/* BUG-1168：不再有第二弹窗。目标剧集弹窗提交后直接落位。 */}
    </div>
  )
}
