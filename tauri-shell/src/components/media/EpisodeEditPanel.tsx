/* BUG-691 重复 testid 裁定表（互斥分支，保留同名；机器核验见 scripts/verify_bug691_dup_testid.py）
 * - episode-skip-preview: parsePlayRows == null（区间格式有误）/ 有效（跳略预览）两分支互斥，同时只渲染一处。
 */
import { useState } from 'react'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/select'
import { computePlayedSegments, detachEpisodeImage, episodeSkipSegments, mediaItemUrl, patchEpisode, patchMediaItem, useContentTypes, contentTypeLabel } from '../../api/media'
import type { ContentType, MediaEpisode, MediaSeriesDetail } from '../../api/media'
import { useTranslation } from '../../i18n'
import { cn } from '../../lib/utils'
import { fmtDuration } from '../../lib/tgmedia'
import { HintBubble } from './HintBubble'
import { SkipSegmentEditor, parseTimecode } from './SkipSegmentEditor'

/** 「到片尾」的哨兵秒数（后端按该来源真实 duration 钳制）。 */
const TO_END = 9_999_999

/**
 * BUG-791（2026-11-07 用户拍板选 B）：编辑器语义 = **播放区间**，不是跳过区间。
 *
 * - 标记的段落 = **会播放**；没标记的段落 = 播放时自动跳过。
 * - 「全选」= 全部播放（默认态，一行 `0 → 片尾`）；零行 = 整集跳过（显式危险态，不再是默认）。
 * - **存储契约不动**：仍写 `skipSegments`（不播区间）—— 播放器 `computePlayedSegments`
 *   取补集执行。补集是对合运算（补两次回到原值），所以加载/保存各换算一次即可，
 *   后端表、PATCH 字段、播放器全都不改，不存在两个真源。
 *
 * 旧实现（`skipRows`）把「没有任何区间」渲染成一行 `0 → 片尾`，而那一行在跳过语义下
 * 等于「整集都跳过」——「不跳过」与「跳过整集」因此在界面上不可区分，这正是用户
 * 反复报的「全选到底是全部跳过还是全部播放」。改成播放区间后两者彻底分开：
 * 默认一行全段 = 全播；零行 = 全跳过。
 */

/** 存储态（不播区间）→ 编辑态（播放区间）文本行。 */
function playRows(
  skipSegs: { start: number; end: number }[],
  duration: number | null,
): { start: string; end: string }[] {
  const dur = duration && duration > 0 ? duration : null
  const plays = computePlayedSegments(skipSegs, dur) // 补集：全集 − 不播
  if (!plays.length) return [] // 整集无可播 ⇒ 显式零行
  return plays.map((g) => ({
    start: g.start > 0 ? String(Math.round(g.start)) : '',
    // 到片尾 ⇒ 留空，别把真实时长写死进输入框（时长变化时它会变成错误的终点）
    end: dur != null && g.end >= dur ? '' : Number.isFinite(g.end) ? String(Math.round(g.end)) : '',
  }))
}

/**
 * 编辑框文本行 → 数字播放区间。`null` = 有非法输入（调用方拦下并提示）。
 *
 * 与旧 `parseSkipRows` 的关键差别：**完全空行不再被忽略**。播放语义下 `'' → ''`
 * 读作「0 → 片尾」，是一整段全播；忽略它会把默认态当成「零区间 = 整集跳过」。
 */
function parsePlayRows(
  rows: { start: string; end: string }[],
): { start: number; end: number }[] | null {
  const plays: { start: number; end: number }[] = []
  for (const g of rows) {
    const sRaw = g.start.trim()
    const eRaw = g.end.trim()
    const sNum = sRaw === '' ? 0 : parseTimecode(sRaw)
    const eNum = eRaw === '' ? TO_END : parseTimecode(eRaw)
    if (sNum == null || eNum == null) return null
    const s = Math.round(sNum)
    const e = Math.round(eNum)
    if (!Number.isInteger(s) || s < 0) return null
    if (!Number.isInteger(e) || e < 0) return null
    if (e <= s) return null
    plays.push({ start: s, end: e })
  }
  return plays
}

/** 编辑态（播放区间）→ 存储态（不播区间）。补集，与 `playRows` 互逆。 */
function playToSkip(
  plays: { start: number; end: number }[],
  duration: number | null,
): { start: number; end: number }[] {
  const dur = duration && duration > 0 ? duration : null
  return computePlayedSegments(plays, dur).map((g) => ({
    start: Math.round(g.start),
    end: Number.isFinite(g.end) ? Math.round(g.end) : TO_END,
  }))
}

/** 该来源自己的时长（区间按来源存，标尺/钳制都以它为准）。 */
function sourceDuration(
  ep: MediaEpisode,
  itemId: number,
): number | null {
  if (itemId === ep.itemId) return ep.duration ?? null
  return (ep.sources ?? []).find((s) => s.itemId === itemId)?.duration ?? null
}

/** BUG-814：把区间列表格式化成 `0:00–2:30，3:00–结尾` 形式，供「将跳过 / 将播放」预览。 */
function fmtSegList(segs: { start: number; end: number }[], dur: number | null): string {
  if (!segs.length) return '—'
  return segs
    .map((g) => {
      // `fmtDuration(0)` 返回空串 ⇒ 起点 0 会印成「–1:30」，读作歧义。补成 0:00。
      const s = fmtDuration(g.start) || '0:00'
      const e = g.end === Infinity || (dur != null && g.end >= dur) ? '结尾' : fmtDuration(g.end)
      return `${s}–${e}`
    })
    .join('，')
}

/**
 * 单集编辑面板：**标题 + 介绍 + 槽位（季号/集号/结束集号）一次提交**。
 *
 * 契约**完全复用现状 `SeriesDetail.tsx:274-331` 的 `saveEp`**（校验 + `endHint`
 * 归一化提示），只换了承载容器，不改逻辑。
 *
 * 位置：**仅在面板内**。R11 判据明确「说明文案出现在行态即违反 P2」——
 * 「标题/介绍取自内容本身」这句话只在用户**正因此受影响**（即将编辑）时出现。
 *
 * 节点名全部沿用（`episode-season-input` / `episode-no-input` / `episode-end-input` /
 * `episode-title-input` / `episode-save`），它们被多处验收脚本断言。
 */
export function EpisodeEditPanel(props: {
  ep: MediaEpisode
  series: MediaSeriesDetail
  onClose: () => void
  onSaved: () => void
  /** 图片增删替后的刷新（只重取详情，**不**退出编辑态/不丢草稿，BUG-204） */
  onChanged: () => void
  /** 打开本集挂图选择器（增 / 替换；replace-all 语义），对话框仍归 SeriesDetail 容器 */
  onPickImages: () => void
  onError: (msg: string) => void
}) {
  const { t } = useTranslation()
  const { ep, onClose, onSaved, onChanged, onPickImages, onError } = props
  /** 本集标题草稿 —— 改的是**这条内容**的标题（分集会跟着显示同一个名字） */
  const [title, setTitle] = useState(ep.title ?? '')
  const [desc, setDesc] = useState(ep.description ?? '')
  /**
   * BUG-1080：内容类型（正片 / PV / PT / 花絮 / 预告 / 特典 / 其它）。
   * 内容类型的唯一真源是**主条目 `media_item.content_type`**（分集只投影它），
   * 所以改这里走 `patchMediaItem(ep.itemId)`，与 `ItemEditDialog` 同一份枚举/控件。
   * 此前本面板只有标题/介绍/槽位，用户在剧集详情里找不到改类型的入口 ⇒ 选错的
   * PT/花絮永久停在正片集号（BUG-1080「编辑也无法修改」）。
   */
  // BUG-1283：类型是运行时可增删的；落库值即真源，不能用编译期常量集合做预填门禁
  // （否则新加的「番外」在回显时被静默改成 main）。禁用项仅在下拉里为存量保留显示。
  const contentTypes = useContentTypes()
  const [contentType, setContentType] = useState<ContentType>(
    (ep.contentType || 'main') as ContentType,
  )
  /** 槽位草稿（季号/集号）：与标题/介绍一起在同一面板里提交 */
  const [season, setSeason] = useState(String(ep.season))
  const [no, setNo] = useState(String(ep.episodeNo))
  /**
   * 合集区间终点（BUG-153）：预填既有终点（单集为空串）。
   * 不预填等于用户一保存就把区间冲成单集。
   */
  const [end, setEnd] = useState(ep.episodeNoEnd != null ? String(ep.episodeNoEnd) : '')
  /**
   * BUG-753：跳过区间**按播放来源**（不是按集）。
   *
   * 一集可有多个来源（主条目 + 备用源），每个是不同文件、时长不同；区间必须各自持有，
   * 否则 A 的区间会在 B 上误跳过正确内容。这里为**每个来源**各留一份草稿，
   * 切换来源只是切草稿 —— 不会丢别的来源上未保存的编辑。
   *
   * 三态仍是「未碰过 = 省键 = 不改；碰过且清空 = 发 null = 清空该来源；否则发数组」。
   */
  type SkipDraft = { rows: { start: string; end: string }[]; touched: boolean }
  const [skipDrafts, setSkipDrafts] = useState<Record<number, SkipDraft>>(() => {
    const out: Record<number, SkipDraft> = {}
    for (const id of [ep.itemId, ...(ep.sources ?? []).map((s) => s.itemId)]) {
      out[id] = {
        rows: playRows(episodeSkipSegments(ep, id), sourceDuration(ep, id)),
        touched: false,
      }
    }
    return out
  })
  /** 当前正在编辑的来源（默认主条目） */
  const [skipItemId, setSkipItemId] = useState<number>(ep.itemId)
  const skipDraft: SkipDraft =
    skipDrafts[skipItemId] ?? {
      rows: playRows(episodeSkipSegments(ep, skipItemId), sourceDuration(ep, skipItemId)),
      touched: false,
    }
  /**
   * BUG-778 根因修复：旧的 `setSkipRows`/`touchSkip` 把 `...skipDraft`（**当前渲染闭包里的旧值**）
   * 摊进 updater，而 `update()` 先 `onChange(next)` 再 `onTouch()`，React 18 事件内批量提交时
   * U2 用陈旧闭包覆盖掉 U1 刚写的 rows ⇒ 每次输入/拖拽都被还原成初始值（"形同虚设"）。
   * 改为一律读 `prev[skipItemId]`（函数式更新里的真值），两次更新串行合并、互不覆盖。
   */
  const applySkipPatch = (patch: Partial<SkipDraft>) =>
    setSkipDrafts((prev) => ({
      ...prev,
      [skipItemId]: { ...(prev[skipItemId] ?? skipDraft), ...patch },
    }))
  const setSkipRows = (rows: { start: string; end: string }[]) => applySkipPatch({ rows })
  const touchSkip = () => applySkipPatch({ touched: true })
  /**
   * 可选来源列表（主条目在前，备用源依次）。
   * 时长取**该来源自己的** `duration` —— 标尺与钳制都必须以它为准，用集时长会错。
   */
  const skipSources: { itemId: number; label: string; duration: number | null }[] = [
    {
      itemId: ep.itemId,
      label: t('media.episode.skipSourcePrimary'),
      duration: ep.duration ?? null,
    },
    ...(ep.sources ?? []).map((s, i) => ({
      itemId: s.itemId,
      label: t('media.episode.skipSourceAlt', { n: i + 1 }),
      duration: s.duration ?? null,
    })),
  ]
  const skipDuration = skipSources.find((s) => s.itemId === skipItemId)?.duration ?? null
  const [busy, setBusy] = useState(false)
  /** 图片摘除进行中：禁用全部 × 按钮，避免并发摘除把缩略图列表改乱（BUG-204） */
  const [imgBusy, setImgBusy] = useState(false)
  /** BUG-460：本剧槽位一览默认收起 —— 常态不占版面，要看序列时再展开 */
  const [slotsOpen, setSlotsOpen] = useState(false)

  /**
   * 与当前输入值同号、且**不是本条**的那一条（保存后要被并进来的对象）。
   *
   * 只用来解释「保存后会发生什么」，**不参与任何判断**：改号没有前置条件，
   * 后端会把它降为备用源。`Number('')` = 0，不会误匹配（季号集号都 ≥ 1）。
   */
  const slotOccupant = props.series.episodes.find(
    (e) => e.id !== ep.id && e.season === Number(season) && e.episodeNo === Number(no),
  )

  /**
   * BUG-720（第三次复报）（用户 2026-11-03）：「**第一集是唯一的**，多源、多视频、多多多
   * 全是允许的……**2 个第一集选集是绝对禁止的**」。
   *
   * 这一块被翻过三次，别再翻回去：
   *   ① 撞号 ⇒ 禁用保存 + 「请先把那一集改成别的号再保存」→ 用户驳回：拒绝本身也是限制；
   *   ② 撞号 ⇒ 两条同号并存 → 用户驳回：出现两个「第一集」；
   *   ③ 撞号 ⇒ **并入那一集**（本版）：一集恒一行，本条成为主内容、原那一条降为备用源。
   *
   * 前端**不做任何拦截**，只在撞号时给一句**信息**（`slotMergeHint`）：告诉用户保存后
   * 会发生什么。拦截在这里毫无意义 —— 用户要的号就是那个号。
   */

  /**
   * 保存本集：**标题 + 介绍 + 槽位**一次提交。
   *
   * 标题与介绍由后端写穿到所指向的条目 —— 分集不持有内容文案的第二份副本，
   * 所以在剧集里改完，媒体库卡片与播放页看到的就是同一个结果。
   * 标题**允许为空**（BUG-200）：集可以没有标题 —— 剧集已经有名称了，清空后单集层
   * 回落到「S1E3」这类槽位标签。清空时下发 `null`（= 显式清空）：此前下发空串会被引擎
   * 按「不改」处理，表现为「保存了但没变」。
   *
   * 集号允许任意值（2、3…不必从 1 连续），**撞号也不拦**：保存后本条落到该槽，
   * 原来那一条降为本集的备用源（BUG-720 第三次复报：一集恒一行，多源可切）。
   * 只挡明显非法的输入（空/非正整数）。
   *
   * 合集区间终点（`episodeNoEnd`）随本次提交一起下发 —— 两集合装在一个文件里的分集
   * 此前只能改起点，这里是它唯一的编辑入口（BUG-153）。
   */
  const save = async () => {
    const s = Number(season)
    const n = Number(no)
    if (!Number.isInteger(s) || s < 1 || !Number.isInteger(n) || n < 1) {
      onError(t('media.episode.errSlot'))
      return
    }
    // BUG-720（第三次复报）：改号仍然没有任何前置拦截（撞号＝并入那一集，不是冲突）。
    /*
     * 区间终点（BUG-153）：
     *  - 留空      → `null`，显式表达「改回单集」。**必须传字段**：后端 Option<Option<i64>>，
     *                省略字段是「不改」，那样用户清空输入后区间还在，等于点了保存没反应。
     *  - 非数字    → 拦下（含小数、负数）。
     *  - `<= 起点` → 按单集处理（传 `null`）并提示。
     *
     * 「<= 起点 视为单集」而不是「直接报错」：单个视频装一段集号是本模型的常态，
     * E5-5 与 E5 是同一个东西的两种写法。用户的意图是「它不再是一段」，报错会逼他
     * 把 5 改成 4（更小的数字反而合法）—— 那才是把用户往错的方向推。故这里归一化并
     * 内联说明，让「输入被接受了，且被当成单集」这件事可见。
     */
    const endRaw = end.trim()
    let endValue: number | null = null
    let endHint = ''
    if (endRaw !== '') {
      const m = Number(endRaw)
      if (!Number.isInteger(m) || m < 1) {
        onError(t('media.episode.errEnd'))
        return
      }
      if (m <= n) {
        endValue = null
        endHint = t('media.episode.endNormalized', { end: m, start: n })
      } else {
        endValue = m
      }
    }
    /*
     * BUG-753：多段区间（**按来源**）。只处理用户真正碰过的来源；
     * 其余来源原样不动（省键 = 后端不改）。空列表 = 该来源显式清空（`null`）。
     * BUG-791（拍板选 B）：编辑器里是**播放区间**，这里换算成存储态的**不播区间**（补集），
     * 契约不变；`gaps` 为空 = 无跳过 ⇒ 发 `null` 清空该来源。
     */
    const touchedSources: { itemId: number; gaps: { start: number; end: number }[] | null }[] = []
    for (const [idStr, draft] of Object.entries(skipDrafts)) {
      if (!draft.touched) continue
      const plays = parsePlayRows(draft.rows)
      if (plays == null) {
        onError(t('media.series.errSkip'))
        return
      }
      const gaps = playToSkip(plays, sourceDuration(ep, Number(idStr)))
      touchedSources.push({ itemId: Number(idStr), gaps: gaps.length ? gaps : null })
    }
    setBusy(true)
    try {
      const primary = touchedSources.find((s) => s.itemId === ep.itemId)
      await patchEpisode(ep.id, {
        // 留空 → `null` = 显式清空（集可以没有标题，见 BUG-200）；非空下发 trim 后的值
        title: title.trim() || null,
        description: desc.trim() || null,
        season: s,
        episodeNo: n,
        // 恒定下发：省略字段 = 后端「不改」，清空区间就永远生效不了
        episodeNoEnd: endValue,
        // BUG-753：一个 PATCH 只作用于一个来源 ⇒ 主条目的区间随本次请求下发
        ...(primary ? { skipSegments: primary.gaps, skipSourceItemId: primary.itemId } : {}),
      })
      // 备用来源各自一次（只带区间字段 ⇒ 不重复提交标题/槽位，避免二次触发槽位合并）。
      for (const src of touchedSources) {
        if (src.itemId === ep.itemId) continue
        await patchEpisode(ep.id, {
          skipSegments: src.gaps,
          skipSourceItemId: src.itemId,
        })
      }
      // BUG-1080：内容类型写穿到主条目（分集 contentType 是它的投影）。只在值
      // 真正变化时发 PATCH，避免每次编辑本集都产生一次无谓写入。
      if (contentType !== (ep.contentType ?? 'main')) {
        await patchMediaItem(ep.itemId, { contentType })
      }
      if (endHint) onError(endHint)
      onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 摘除单张已挂接图片（BUG-204）：DELETE /api/media/episodes/:id/images/:itemId。
   * 只重取详情（`onChanged`）刷新缩略图列表，**不**退出编辑态、不丢草稿 ——
   * 否则用户刚挂好的标题/介绍一并丢失，等于「改图必须先重填本集」。
   */
  const detachImage = async (itemId: number) => {
    setImgBusy(true)
    try {
      await detachEpisodeImage(ep.id, itemId)
      onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setImgBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="episode-edit-panel">
      {/* P5 / R11：改写范围说明**只在面板内**且**不常驻** —— BUG-461：收进带圈 ?
          按钮，点击后短时显示（文案原样保留，不再每次打开都占一行）。 */}
      <div className="flex items-center gap-1.5">
        <HintBubble text={t('media.episode.editAffectsAll')} />
      </div>

      {/* 可见标签：标题**可改可清空**这件事必须看得见（此前只有 placeholder，
          用户据此认为「标题不能修改」，见 BUG-200） */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.editTitle')}
      </span>

      <textarea
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t('media.episode.editTitle')}
        aria-label={t('media.episode.editTitle')}
        data-testid="episode-title-input"
        rows={2}
        className="w-full resize-none rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-[12.5px] text-fg-strong [overflow-wrap:anywhere]"
      />

      {/* BUG-1080：内容类型（正片 / PV / PT / 花絮…）。与媒体库 ItemEditDialog 同一
          份 CONTENT_TYPES / 同一控件；写穿到主条目 media_item.content_type，保存后
          本集在「附带内容」桶与正片集号之间即时归位。此前本面板没有该控件 ⇒
          用户选了 PT/花絮却永久停在正片，且无入口改。 */}
      <label className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] text-fg-strong">
          {t('media.contentType.label')}
        </span>
        <NativeSelect
          className="min-w-0 flex-1"
          triggerClassName="h-7 text-[11px]"
          value={contentType}
          onChange={(v) => setContentType(v as ContentType)}
          ariaLabel={t('media.contentType.label')}
          testId="episode-edit-content-type"
          options={contentTypes
            .filter((x) => x.enabled || x.code === contentType)
            .map((x) => ({ value: x.code, label: contentTypeLabel(x.code, contentTypes) }))}
        />
      </label>

      {/* 槽位：允许任意 ≥1 的整数（2、3…不必从 1 连续）。目标槽被占用时后端对调两条，
          故这里不拦「号重复」。「结束集」是合集区间终点：留空即单集（BUG-153）——
          这是一个视频装多集时唯一能改终点/退回单集的入口。 */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span>{t('media.episode.editSeason')}</span>
        <input
          type="text"
          inputMode="numeric"
          value={season}
          onChange={(e) => setSeason(e.target.value)}
          aria-label={t('media.episode.editSeason')}
          data-testid="episode-season-input"
          className="h-6 w-14 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        <span>{t('media.episode.editEpisodeNo')}</span>
        <input
          type="text"
          inputMode="numeric"
          value={no}
          onChange={(e) => setNo(e.target.value)}
          aria-label={t('media.episode.editEpisodeNo')}
          data-testid="episode-no-input"
          className="h-6 w-14 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        <span className="text-muted/70">→</span>
        <input
          type="text"
          inputMode="numeric"
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          placeholder={t('media.episode.editEpisodeNoEnd')}
          aria-label={t('media.episode.editEpisodeNoEnd')}
          data-testid="episode-end-input"
          className="h-6 w-24 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        {/* BUG-461：结束集号说明从「与输入框同行的常驻小字」改为带圈 ? 短时气泡 */}
        <HintBubble text={t('media.episode.endHintRow')} />
      </div>

      {/* BUG-720（第三次复报）：撞号时给一句**信息**，不是闸 —— 保存照样可以点。
          保存后后端把本条落到该槽、原那一条降为备用源（一集恒一行，多源可切）。
          提示条不承载「你不能保存」这种语义，所以**不禁用** `episode-save`。 */}
      {slotOccupant ? (
        <p
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10.5px] leading-snug text-amber-600"
          data-testid="episode-slot-merge-hint"
        >
          {t('media.episode.slotMergeHint', {
            season: Number(season),
            ep: Number(no),
          })}
        </p>
      ) : null}

      {/* BUG-460：序列视角 —— 一张「本剧槽位」一览，先看占用再改号（默认收起，不占版面） */}
      <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="xs"
            className="self-start px-1.5 text-[10.5px] text-accent hover:bg-accent/10"
            onClick={() => setSlotsOpen((v) => !v)}
            aria-expanded={slotsOpen}
            data-testid="episode-slots-toggle"
          >
            {t('media.episode.slotsOwn')} · {props.series.episodes.length}
          </Button>
        {slotsOpen ? (
          <div className="flex flex-wrap gap-1" data-testid="episode-slots">
            {props.series.episodes.map((e) => {
              const on = e.id === ep.id
              // BUG-720（第三次复报）：与当前输入值同号的那一条标黄 —— 这是**信息**
              //（保存后本条并入它，它降为备用源），不是拦截：改号没有前置条件。
              const clash = !on && e.season === Number(season) && e.episodeNo === Number(no)
              const label = `S${e.season}E${e.episodeNo}${
                e.episodeNoEnd != null ? `-${e.episodeNoEnd}` : ''
              }`
              return (
                <span
                  key={e.id}
                  title={e.title ?? ''}
                  data-testid={`episode-slot-chip-${e.id}`}
                  data-current={on ? '1' : '0'}
                  data-clash={clash ? '1' : '0'}
                  className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                    on
                      ? 'bg-accent text-white'
                      : clash
                        ? 'bg-amber-500/15 text-amber-500'
                        : 'bg-surface-2 text-muted'
                  }`}
                >
                  {label}
                </span>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* BUG-204：图片纳入统一编辑 —— 「编辑所有内容」名实相符。
          增/替换 = 挂图选择器（replace-all 语义，勾选即新全集）；删 = 每张缩略图 ×。
          BUG-412：图片区块放在介绍**之前**，与显示态（本集图组 → 本集介绍）保持
          同一顺序，消除「一进编辑态图文位置完全相反」。 */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.sectionImages')}
      </span>
      {/* BUG-464：编辑态缩略图同样改成「列数 × 容器宽度」驱动（原 `h-20 w-28`
          是像素常量，`flex-wrap` 只决定一行放几个、剩余宽度全变死白）。
          下限 88px 略小于显示态 96px：编辑态带 × 钮，格子略紧更好按。 */}
      {(ep.images ?? []).length === 0 ? (
        <p className="text-[11px] text-muted/70" data-testid="episode-edit-images-empty">
          {t('media.episode.noImagesAttached')}
        </p>
      ) : (
        <div
          className="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2"
          data-testid="episode-edit-images"
        >
          {(ep.images ?? []).map((img) => (
            <span key={img.itemId} className="group relative block">
              {/* BUG-429（用户 2026-10-26：「编辑中的图片展示也需要稍微放大点，
                  这是图片不是ICON」）：原 `h-14 w-20` = 56×80，接近图标尺寸，
                  认不出画面内容。放大到 80×112（+43%），比例不变。 */}
              <img
                src={img.poster ?? mediaItemUrl(img.itemId)}
                alt=""
                loading="lazy"
                className="aspect-[3/4] w-full rounded border border-border-subtle object-cover"
              />
              {/* M0-T04 / BUG-040 / BUG-112：× **常驻半透明**，禁纯 hover 显露
                  （原型 `.sd-remove` 口径：22×22 圆钮、rgba(0,0,0,.65)、opacity .65；
                  悬停卡片或按钮本身 → 1，悬停 × → danger 红（主题令牌 --color-danger））。
                  入口从「纯 hover 才显形」改为「一直可见」—— 触屏/键盘/刚拖完窗口
                  等场景下 opacity-0 等于没有入口，用户看不到就发现不了能力。
                  注：用 `bg-danger` 而非 `bg-destructive` —— 后者本仓未定义（死类，
                  编译不出任何规则），原型 hover 色 `#f43f5e` 由 danger 承担。 */}
              <button
                type="button"
                disabled={imgBusy}
                onClick={() => void detachImage(img.itemId)}
                aria-label={t('media.episode.detachImage')}
                title={t('media.episode.detachImage')}
                data-testid="episode-image-detach"
                className="absolute right-1.5 top-1.5 z-10 flex h-[22px] w-[22px] items-center justify-center rounded-full bg-black/65 text-[13px] leading-none text-white opacity-[.65] transition-opacity duration-150 hover:bg-danger hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          onClick={onPickImages}
          data-testid="episode-images-manage"
        >
          {t('media.episode.editImages')}
        </Button>
      </div>

      {/* BUG-412：介绍在图片**之后** —— 与显示态同一顺序，消除「图文相反」。
          BUG-462：介绍是长字段（几十到几百字），与短字段标题共用 `rows={2}` 只会让
          编辑者靠光标在 2 行里读整段。标题保持 2 行（短字段），介绍给 3 行，并把
          `resize-none` 换成 `resize-y` —— 内容再长时用户还有拉高的补救路径。 */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.sectionDesc')}
      </span>
      <textarea
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        placeholder={t('media.descEmptyEp')}
        aria-label={t('media.episode.sectionDesc')}
        data-testid="episode-desc-input"
        rows={3}
        className="w-full resize-y rounded-md border border-border-subtle bg-surface px-2 py-1 text-[11px] text-fg-strong"
      />

      {/*
        ★ BUG-753：多段不播区间（gaps）—— **归属播放来源**，不是归属「集」。
        一集多源时各源时长不同，区间必须各自设置，否则 A 的区间会在 B 上误跳过正确内容。
        选中来源即切草稿（未保存的其它来源编辑不会丢）。播放器由该来源的区间逆算可播区间。
        三态：没碰过 = 省键 = 不改；碰过且清空 = 发 null = 清空该来源；否则发数组。
      */}
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-fg-mid">{t('player.skipSegment')}</span>
        <span className="text-[10px] text-muted">{t('player.skipSegmentHint')}</span>
        {skipSources.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1" data-testid="episode-skip-sources">
            <span className="text-[10px] text-muted">{t('media.episode.skipSource')}</span>
            {skipSources.map((s) => (
              <button
                key={s.itemId}
                type="button"
                onClick={() => setSkipItemId(s.itemId)}
                data-testid={`episode-skip-source-${s.itemId}`}
                aria-pressed={s.itemId === skipItemId}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px]',
                  s.itemId === skipItemId
                    ? 'bg-accent/20 text-fg-strong'
                    : 'text-muted hover:text-fg-strong',
                )}
              >
                {s.label}
                {s.duration ? ` · ${fmtDuration(s.duration)}` : ''}
                {skipDrafts[s.itemId]?.touched ? ' *' : ''}
              </button>
            ))}
          </div>
        ) : null}
          <SkipSegmentEditor
            duration={skipDuration}
            segments={skipDraft.rows}
            onChange={setSkipRows}
            onTouch={touchSkip}
            itemId={skipItemId}
          />
          {/* BUG-791：把「你标记的播放区间」与「实际会被跳过」并排显示（播放在前）。
              语义已由跳过区间翻转为播放区间，此处任何方向性错误都一眼可见。 */}
          {(() => {
            const plays = parsePlayRows(skipDraft.rows)
            if (plays == null)
              return (
                <p className="text-[10px] text-danger" data-testid="episode-skip-preview">
                  {t('media.skipRowInvalid', undefined, '区间格式有误，无法预览')}
                </p>
              )
            const gaps = playToSkip(plays, skipDuration)
            return (
              <div
                className="flex flex-col gap-0.5 text-[10px] text-muted"
                data-testid="episode-skip-preview"
                data-range-semantics="play"
              >
                <div>
                  {t('media.skipPreviewPlay', undefined, '将播放')}：
                  <span className="text-fg-mid">{fmtSegList(plays, skipDuration)}</span>
                </div>
                <div>
                  {t('media.skipPreviewSkip', undefined, '将跳过')}：
                  <span className="text-fg-mid">{fmtSegList(gaps, skipDuration)}</span>
                </div>
              </div>
            )
          })()}
      </div>

      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          /* BUG-720（复报）：不再因「撞号」禁用 —— 改号没有前置条件，同号两条并存是合法结果。 */
          disabled={busy}
          onClick={() => void save()}
          data-testid="episode-save"
        >
          {t('media.save')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          onClick={onClose}
        >
          {t('media.cancel')}
        </Button>
      </div>
    </div>
  )
}
