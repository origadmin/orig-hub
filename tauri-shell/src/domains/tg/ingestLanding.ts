/**
 * 缓存入库逐行落位号（BUG-952；BUG-1051 扩展为 landingRows 单一真源）。
 * 纯函数、无 React / 无 DOM 依赖，供弹窗与验收脚本反向证伪共用。
 *
 * ## BUG-952 旧接口（保留兼容旧任务只读 / 验收脚本）
 * `ingestRowLanding` 旧接口三种落点（新调用一律走 `buildLandingRows`）：
 * - `append`：接在目标季已有最大集号之后（后端 `episodeCount` + 行序）。
 * - `custom`：从自定义起始号起递推。
 * - `fromStart`：从标题最小提示号 `minHint` 起递推；无提示退化为 1。
 *   BUG-1066 起 `byTitle` 只在新接口存在，旧接口遇到它按 `fromStart` 兼容处理。
 *
 * ## BUG-1051 新接口：`landingRows`（explicitNumbering 真源）
 * 后端 `explicitNumbering=true` 时以每行的 `episodeNo` 为落位真值，不再自己推断。
 * 前端据此把「区间展开 / 同号切分 / 手改级联 / 图片剥离」一次性算清：
 * - `13-14` 两视频 ⇒ 13 / 14；
 * - 1 视频 + 区间（EP13-14）⇒ episodeNo=13、episodePart 不变（终点交后端 episode_no_end）；
 * - 多视频同提示 13 ⇒ 13-1 / 13-2（episodePart=1/2）；
 * - 无提示 ⇒ 选剧续尾 / 未选剧从 1 起；
 * - 手改第 k 行 ⇒ 后续未手改行从新值 +1 续，已手改行保留；
 * - 异常（落位 <1 或 (集号,分集) 撞车）⇒ 调方面给「需修正」标记。
 */
export type IngestNumberingMode = 'auto' | 'append' | 'fromStart' | 'custom' | 'byTitle'
/** 自动计算从严格规则里选出的具体规则；ambiguous 必须展开手动三选，不静默落号。 */
export type AutoNumberingRule = 'byTitle' | 'append' | 'fromStart' | 'ambiguous'
export type ConcreteNumberingMode = Exclude<IngestNumberingMode, 'auto'>

export interface IngestRowLandingInput {
  /** 编号方式（与 TgPanel `effNumbering` 同源）。 */
  numbering: IngestNumberingMode
  /** 该行在视频序列中的 0 基下标（图片不占行）。 */
  index: number
  /** 本批标题/文件名能否解析出集号提示。 */
  hasHints: boolean
  /** 解析出的集号最小值（BUG-952 修复后的 fromStart 起点）。 */
  minHint: number
  /** 自定义起始号（custom 模式）。 */
  effStartNoNum: number
  /** 目标季内已有最大集号（append 模式递推基）。 */
  epMaxInSeason: number
  /** 已选剧集的集数（append 模式递推基；缺省 0）。 */
  chosenEpisodeCount: number
  /** BUG-902-B 逐集编辑覆盖值；存在时优先。 */
  override?: number
}

export function ingestRowLanding(p: IngestRowLandingInput): number {
  const base =
    p.numbering === 'append'
      ? p.chosenEpisodeCount + p.index + 1
      : p.numbering === 'custom'
        ? p.effStartNoNum + p.index
        : (p.hasHints ? p.minHint : 1) + p.index
  return p.override ?? base
}

/* ───────────────────── BUG-1051 landingRows ───────────────────── */

export type LandingKind = 'video' | 'photo'

/** 单一真源的一行落位。手改后 `manual=true`，后续未手改行由级联推导。 */
export interface LandingRow {
  messageId: number
  kind: LandingKind
  /** 标题解析出的集号提示（图片恒 null）。 */
  hint: number | null
  /** 区间终点提示（EP13-14 的 14；展开成多视频后为 null，不写 episode_no_end）。 */
  hintEnd: number | null
  /** 最终落位集号；图片恒 0（图片归属由宿主视频派生）。 */
  episodeNo: number
  /** 同提示集内的分集序号（13-1 / 13-2），0 = 不分段。 */
  episodePart: number
  /** 用户是否手改过该行。 */
  manual: boolean
}

/** 构建 landingRows 的输入种子（顺序 = 传入落位顺序）。 */
export interface LandingSeed {
  messageId: number
  kind: LandingKind
  hint?: number | null
  hintEnd?: number | null
}

export interface LandingOptions {
  numbering: IngestNumberingMode
  /** custom/fromStart 起点（custom 用）。 */
  startNo: number
  /** 目标季内已有最大集号（选剧续尾基）。 */
  epMaxInSeason: number
  /** 是否已选剧集（决定无提示时续尾还是从 1 起）。 */
  hasChosenSeries: boolean
}

/**
 * 旧任务只读兼容字段。2026-11-19 起新任务不再产生 `photoTargets`：
 * 图片归属 = 宿主视频落位，独立选剧 / 选集通道整体作废。
 */
export interface PhotoTargets {
  seriesId?: number
  episodeIds: number[]
  messageIds: number[]
}

/**
 * BUG-1192：内置集号识别规则（设置页勾选展示，小白不用写正则）。
 * 每条规则的捕获组 1 = 起始集，捕获组 2（可选）= 结束集；顺序即优先级。
 * `id` 稳定，存进设置项做勾选态；增删规则只影响新用户默认值，不改既有勾选。
 * 负向前后顾确保各条覆盖面互斥：取消「第6集」不会被「6集」偷偷兜回，
 * 取消「EP6」也不会被 `S01E06` 里的 `E06` 兜回。
 */
export const BUILTIN_EPISODE_PATTERNS = [
  { id: 's-range', label: 'S01E06-08 / S01E06–E08', source: '[Ss]\\d{1,3}[Ee](\\d{1,4})[-–—~至到][Ee]?(\\d{1,4})' },
  { id: 'range', label: '第6-8集 / EP6-8 / 6–8集', source: '(?<![Ee])(\\d{1,4})[-–—~至到](\\d{1,4})[集话期回]?' },
  { id: 'cn-single', label: '第6集 / 第6话', source: '第(\\d{1,4})[集话期回]' },
  { id: 's-single', label: 'S01E06', source: '[Ss]\\d{1,3}[Ee](\\d{1,4})' },
  { id: 'ep-single', label: 'EP6 / Ep6 / E6', source: '(?<![A-Za-z0-9])(?:EP|Ep|ep|E|e)(\\d{1,4})(?!\\d)' },
  { id: 'cn-number', label: '6集 / 6话', source: '(?<![第0-9–—~至到-])(\\d{1,4})[集话]' },
] as const

/** 调用方从 `AppSettings` 传入的规则；自定义优先，内置按 id 勾选。 */
export interface EpisodeParseRules {
  patterns?: readonly string[]
  useBuiltin?: boolean
  enabledBuiltin?: readonly string[]
}

/**
 * BUG-1350：中文数字集号归一到阿拉伯数字（`第六集` → `第6集`）。
 * 只处理 `第…集/话/期/回`，不改字幕/正文里的其他数字，也不改变既有数字规则优先级；
 * 与剧集聚合条共用同一真源，保证点 E6 与 chip 输入「第六集」得到同一结果集。
 */
const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
}
function cnNumberValue(raw: string): number | null {
  if (!raw) return null
  if (raw === '十') return 10
  if (raw.includes('十')) {
    const [a, b] = raw.split('十')
    const tens = a === '' ? 1 : CN_DIGIT[a]
    const ones = b === '' ? 0 : CN_DIGIT[b]
    if (tens === undefined || ones === undefined) return null
    return tens * 10 + ones
  }
  if (raw.length === 1) return CN_DIGIT[raw] ?? null
  const digits = [...raw].map((c) => CN_DIGIT[c])
  if (digits.some((d) => d === undefined)) return null
  return Number(digits.join(''))
}
function normalizeCnEpisodeText(text: string): string {
  return text.replace(/第([零〇一二两三四五六七八九十]+)([集话期回])/g, (whole, raw: string, suffix: string) => {
    const n = cnNumberValue(raw)
    return n == null ? whole : `第${n}${suffix}`
  })
}

/** 从标题解析集号 + 区间终点。兼容 `S..E..`、裸区间与单号；自定义规则优先。 */
export function parseEpisodeRange(
  text?: string | null,
  rules: EpisodeParseRules = {},
): { hint: number | null; hintEnd: number | null } {
  if (!text) return { hint: null, hintEnd: null }
  const s = normalizeCnEpisodeText(text.replace(/\s+/g, ''))
  const enabled = rules.enabledBuiltin
  const builtin = rules.useBuiltin === false
    ? []
    : BUILTIN_EPISODE_PATTERNS
        .filter((p) => enabled === undefined || enabled.includes(p.id))
        .map((p) => p.source)
  const sources = [...(rules.patterns ?? []), ...builtin]
  for (const source of sources) {
    let re: RegExp
    try {
      re = new RegExp(source, 'i')
    } catch {
      continue // 非法规则不落盘，解析时也不能把整批入库打断
    }
    const m = re.exec(s)
    if (!m) continue
    const a = parseInt(m[1], 10)
    if (!Number.isFinite(a) || a < 1 || a >= 10000) continue
    const b = m[2] === undefined ? null : parseInt(m[2], 10)
    if (b !== null && (!Number.isFinite(b) || b < a || b - a > 999)) continue
    return { hint: a, hintEnd: b }
  }
  return { hint: null, hintEnd: null }
}

/**
 * 标题提示覆盖的集号集合（去重、展开区间）。供弹窗「本批标题带集号（EPmin–EPmax）」
 * 与连续编号歧义判定使用；必须与 `buildLandingRows` 同一套区间语义，不能再由单数字正则另算。
 */
export function collectHintSlots(seeds: LandingSeed[]): number[] {
  const slots = new Set<number>()
  for (const s of seeds) {
    if (s.kind !== 'video' || s.hint == null) continue
    const start = s.hint
    const end = s.hintEnd != null && s.hintEnd > start ? Math.min(s.hintEnd, start + 999) : start
    for (let n = start; n <= end; n += 1) slots.add(n)
  }
  return [...slots].sort((a, b) => a - b)
}

/**
 * BUG-1288：11-25 裁定 §4.3 的「自动计算」优先级链。
 * 输入只用已解析出的集号提示与上下文；命中 ambiguous 时调用方必须展开手动三选并阻断提交。
 */
export interface AutoRuleInput {
  /** collectHintSlots 展开后的集号槽位（升序）。 */
  hints: number[]
  /** 本批视频条数（图片不占集号）。 */
  videoCount: number
  /** 标题能解析出集号的视频条数。 */
  hintedVideoCount: number
  /** 目标季内已有最大集号（0 = 空季）。 */
  epMaxInSeason: number
  /** 是否已选剧集。 */
  hasChosenSeries: boolean
  /** 批内存在区间标题（EP1-5 这类）。 */
  hasRange: boolean
  /** 调用方已识别的歧义（跨频道同名 / 无归档键等），强制不静默。 */
  forceAmbiguous?: boolean
}

export function resolveAutoRule(input: AutoRuleInput): AutoNumberingRule {
  const { hints, videoCount, hintedVideoCount, epMaxInSeason, hasChosenSeries, hasRange } = input
  if (input.forceAmbiguous || videoCount === 0) return 'ambiguous'
  const min = hints.length > 0 ? hints[0] : 0
  const max = hints.length > 0 ? hints[hints.length - 1] : 0
  const span = max - min + 1
  const contiguous = hints.length === videoCount && span === videoCount
  const allNoHints = hintedVideoCount === 0
  const rangeOk = hasRange && videoCount > 0 && videoCount <= span && min >= 1
  const collision = hints.length > 0 && epMaxInSeason > 0 && min <= epMaxInSeason

  // 1/2：空季连续标题号、单组区间标题 ⇒ 按标题绝对号（区间展开仍属 byTitle）。
  if (rangeOk) return 'byTitle'
  if (contiguous && epMaxInSeason === 0) return 'byTitle'
  // 3：撞目标季已有集 ⇒ 整批追加，标题号只作相对顺序。
  if (collision) return 'append'
  // 4：混合有号/无号，空槽可填 ⇒ 按标题 + 空槽；不连续仍转歧义。
  if (hintedVideoCount > 0 && hintedVideoCount < videoCount) {
    return span <= videoCount && min >= 1 ? 'byTitle' : 'ambiguous'
  }
  // 5/6：全无标题号 ⇒ 已选剧/非空季续尾，全新建空季从 1 起。
  if (allNoHints) return hasChosenSeries || epMaxInSeason > 0 ? 'append' : 'fromStart'
  // 7：其余不连续形态不静默，交给手动三选。
  if (!contiguous) return 'ambiguous'
  return 'byTitle'
}

/**
 * 按种子 + 编号上下文构建全部落位行（图片恒 0、不占集号）。
 *
 * BUG-1066：编号模式互斥，标题集号只在 `byTitle` 下是绝对落位：
 * - `byTitle`：标题集号 = 最终集号；无集号行接在标题最大号之后；
 * - `append`：从目标季已有最大集号 +1 续排，标题集号只决定相对顺序 / 区间 / 切分；
 * - `fromStart` / `custom`：从 1 / 起始号按序递推，同样忽略标题的绝对集号。
 * 目标季为空时 `append` 没有「已有尾部」可续，退化为标题起点，避免 `13-14` 被压成 `1-2`。
 */
export function buildLandingRows(seeds: LandingSeed[], opt: LandingOptions): LandingRow[] {
  const videos = seeds.filter((s) => s.kind === 'video')
  /* BUG-1288：auto 不是第五套算法，而是解析成一条严格规则后再算；ambiguous 调用方会阻断提交，
     这里给 fromStart 仅用于生成预览，不产生可提交的落位真值。 */
  const numbering: ConcreteNumberingMode = opt.numbering === 'auto'
    ? (() => {
        const rule = resolveAutoRule({
          hints: collectHintSlots(videos),
          videoCount: videos.length,
          hintedVideoCount: videos.filter((s) => s.hint != null).length,
          epMaxInSeason: opt.epMaxInSeason,
          hasChosenSeries: opt.hasChosenSeries,
          hasRange: videos.some((s) => s.hint != null && s.hintEnd != null && s.hintEnd > s.hint),
        })
        return rule === 'ambiguous' ? 'fromStart' : rule
      })()
    : opt.numbering
  const hintOf = (s: LandingSeed) => s.hint ?? null
  const isRange = (s: LandingSeed) => {
    const h = hintOf(s)
    return h != null && s.hintEnd != null && s.hintEnd > h
  }
  const hintSlots = collectHintSlots(videos)
  const hasHints = hintSlots.length > 0
  const minHint = hasHints ? hintSlots[0] : 0
  const maxHint = hasHints ? hintSlots[hintSlots.length - 1] : 0

  // 单号同提示分组（多视频同号 ⇒ 切分 episodePart=1..n）；区间另按 (start,end) 分组展开。
  const sameHint = new Map<number, number[]>()
  const rangeGroups = new Map<string, number[]>()
  for (const v of videos) {
    if (isRange(v)) {
      const key = `${hintOf(v)}:${v.hintEnd}`
      const arr = rangeGroups.get(key) ?? []
      arr.push(v.messageId)
      rangeGroups.set(key, arr)
      continue
    }
    const h = hintOf(v)
    if (h == null) continue
    const arr = sameHint.get(h) ?? []
    arr.push(v.messageId)
    sameHint.set(h, arr)
  }

  const byTitle = numbering === 'byTitle'
  const sequentialBase =
    numbering === 'append'
      ? opt.epMaxInSeason > 0
        ? opt.epMaxInSeason + 1
        : hasHints
          ? minHint
          : 1
      : numbering === 'custom'
        ? Math.max(1, opt.startNo)
        : 1
  // BUG-1145：保留旧锚点的计算式仅供反向证伪脚本（--teeth）装回旧错法使用；
  // 正式逻辑不再消费它，续排一律走 byTitleAnchor（已落位最大号）。
  const byTitleBase = hasHints
    ? maxHint + 1
    : opt.hasChosenSeries
      ? opt.epMaxInSeason + 1
      : 1
  void byTitleBase

  /**
   * BUG-1145：byTitle 下「区间展开槽位」里未被显式 hint 行占用的号，是留给同组
   * 无 hint 行的空槽（TG 相册只有首条带 caption，如 EP1-3 + 2 条无标题 ⇒ 落 1/2/3）。
   * 续排锚点必须是已落位的最大号，不能是区间终点（否则 maxHint=3 ⇒ 从 4 起 ⇒ 1/4/5）。
   * 显式绝对号（如另一行 hint=10）参与锚点，保证混合场景仍落 1/10/11/12（BUG-1066）。
   */
  const explicitNos = videos.map(hintOf).filter((h): h is number => h != null)
  const occupiedSlots = new Set<number>(explicitNos)
  const rangeMaxEnd = videos.reduce((m, s) => (isRange(s) && (s.hintEnd ?? 0) > m ? s.hintEnd! : m), 0)
  // 有显式绝对号跳出区间（如 hint=10）⇒ 不是「单相册区间展开」，无 hint 行接最大号续排，不填空槽。
  const hasOutsideAbsolute = explicitNos.some((n) => n > rangeMaxEnd)
  const freeSlots = hasOutsideAbsolute
    ? []
    : hintSlots.filter((n) => !occupiedSlots.has(n)).sort((a, b) => a - b)
  const byTitleAnchor = explicitNos.length > 0
    ? Math.max(...explicitNos)
    : maxHint
  let auto = byTitle ? byTitleAnchor + 1 : sequentialBase
  /** 非 byTitle 模式下：每个「区间 / 同号组 / 单条」只占一个起始档，组内成员共享或顺延。 */
  const sequentialGroupBase = new Map<string, number>()

  const sequentialSlot = (s: LandingSeed): { no: number; part: number; end: number | null } => {
    const h = hintOf(s)
    const rangeKey = isRange(s) ? `r:${h}:${s.hintEnd}` : null
    const sameKey = !rangeKey && h != null ? `h:${h}` : null
    const key = rangeKey ?? sameKey ?? `s:${s.messageId}`
    let groupBase = sequentialGroupBase.get(key)
    if (groupBase == null) {
      groupBase = auto
      sequentialGroupBase.set(key, groupBase)
      const members = rangeKey ? (rangeGroups.get(`${h}:${s.hintEnd}`) ?? []) : []
      auto += members.length > 1 ? members.length : 1
    }
    let no = groupBase
    let part = 0
    let end: number | null = null
    if (rangeKey) {
      const members = rangeGroups.get(`${h}:${s.hintEnd}`) ?? []
      const idx = Math.max(0, members.indexOf(s.messageId))
      if (members.length > 1) {
        no = groupBase + idx
      } else if (h != null && s.hintEnd != null) {
        // 单视频区间按原跨度平移，避免「13-14」在追加档变成无终点的 EP6。
        end = groupBase + Math.max(0, s.hintEnd - h)
      }
      return { no, part, end }
    }
    if (sameKey) {
      const members = sameHint.get(h!) ?? []
      if (members.length > 1) part = Math.max(0, members.indexOf(s.messageId)) + 1
    }
    return { no, part, end }
  }

  // BUG-1145：空槽被无 hint 行消费后，区间不再是一条覆盖全程的合集 ⇒ 清掉首行的 episode_no_end。
  const consumedRangeKeys = new Set<string>()
  const byMsg = new Map<number, LandingRow>()
  for (const s of seeds) {
    const hint = hintOf(s)
    if (s.kind === 'photo') {
      byMsg.set(s.messageId, {
        messageId: s.messageId,
        kind: 'photo',
        hint: null,
        hintEnd: null,
        episodeNo: 0,
        episodePart: 0,
        manual: false,
      })
      continue
    }
    let episodeNo: number
    let episodePart: number
    let hintEnd: number | null = s.hintEnd ?? null
    if (!byTitle) {
      const slot = sequentialSlot(s)
      episodeNo = slot.no
      episodePart = slot.part
      hintEnd = slot.end
    } else if (isRange(s)) {
      // 第13-14集 + N 视频 ⇒ 依次落 13,14,…；不再切成 13-1/13-2，也不再给每行写 episode_no_end。
      const members = rangeGroups.get(`${hint}:${hintEnd}`) ?? []
      episodeNo = (hint ?? 1) + Math.max(0, members.indexOf(s.messageId))
      episodePart = 0
      if (members.length > 1) hintEnd = null
    } else if (hint != null) {
      const members = sameHint.get(hint) ?? []
      episodeNo = hint
      episodePart = members.length > 1 ? members.indexOf(s.messageId) + 1 : 0
    } else {
      // BUG-1145：优先填区间展开后未被显式 hint 占用的空槽，保证 1/2/3 连续 +1；
      // 空槽耗尽才用「已落位最大号 +1」续排（不再用区间终点）。
      if (byTitle && freeSlots.length > 0) {
        episodeNo = freeSlots.shift()!
        // 该空槽来自某个区间 ⇒ 区间已展开成多行，清掉其首行的终点。
        for (const key of rangeGroups.keys()) {
          const [start, end] = key.split(':').map(Number)
          if (episodeNo > start && episodeNo <= end) consumedRangeKeys.add(key)
        }
        // auto 始终跟踪最大已落位号，供空槽耗尽后的续排。
        auto = Math.max(auto, episodeNo + 1)
      } else {
        episodeNo = auto
        auto += 1
      }
      episodePart = 0
    }
    byMsg.set(s.messageId, {
      messageId: s.messageId,
      kind: 'video',
      hint,
      hintEnd,
      episodeNo,
      episodePart,
      manual: false,
    })
  }
  // BUG-1145：区间空槽被无 hint 行填掉 ⇒ 区间已展开为多行，首行不再是覆盖全程的合集。
  if (consumedRangeKeys.size > 0) {
    for (const s of videos) {
      if (!isRange(s)) continue
      if (!consumedRangeKeys.has(`${hintOf(s)}:${s.hintEnd}`)) continue
      const row = byMsg.get(s.messageId)
      if (row) row.hintEnd = null
    }
  }
  return seeds.map((s) => byMsg.get(s.messageId)!)
}

/** 编号上下文变化时重算：保留手改行，从首个手改行起对后续未手改行重新级联。 */
export function rebaseLandingRows(rows: LandingRow[], seeds: LandingSeed[], opt: LandingOptions): LandingRow[] {
  const manual = new Map<number, { no: number; part: number }>()
  for (const r of rows) {
    if (r.manual && r.kind === 'video') manual.set(r.messageId, { no: r.episodeNo, part: r.episodePart })
  }
  let fresh = buildLandingRows(seeds, opt).map((r) => {
    const m = manual.get(r.messageId)
    return m ? { ...r, manual: true, episodeNo: m.no, episodePart: m.part } : r
  })
  const first = fresh.findIndex((r) => r.manual && r.kind === 'video')
  if (first >= 0) fresh = cascadeFrom(fresh, first)
  return fresh
}

/** 手动改第 k 行：写入新值并对后续未手改行 +1 续（已手改行保留）。 */
export function setLandingRowEpisode(rows: LandingRow[], messageId: number, value: number): LandingRow[] {
  const idx = rows.findIndex((r) => r.messageId === messageId)
  if (idx < 0) return rows
  const next = rows.map((r) => ({ ...r }))
  next[idx].manual = true
  next[idx].episodeNo = Math.max(1, Math.floor(value))
  next[idx].episodePart = 0
  return cascadeFrom(next, idx)
}

function cascadeFrom(rows: LandingRow[], from: number): LandingRow[] {
  let carry = rows[from].episodeNo
  for (let i = from + 1; i < rows.length; i += 1) {
    const r = rows[i]
    if (r.kind !== 'video') continue
    if (r.manual) {
      carry = r.episodeNo
      continue
    }
    r.episodeNo = carry + 1
    r.episodePart = 0
    carry = r.episodeNo
  }
  return rows
}

/**
 * 上下移 = 交换两行的落位号（messageId 不动），让用户改变落位顺序。
 *
 * BUG-1180 / 规格 §4.5 R2：交换的是「落位号」这个整体 —— 集号、分集序号、
 * 以及「这一格是不是用户手改的」必须一起搬。旧写法用 `{...r}` 保留原行的
 * `manual`，于是手改值被换到新行、标记却留在旧行；下一次编号上下文变化触发
 * `rebaseLandingRows` 时它按 messageId 取标记，就把错位的值当成钉死值级联，
 * 造出撞号（实测 1/2/2）。正解：把 manual 也纳入交换内容。
 */
export function swapLandingRows(rows: LandingRow[], idA: number, idB: number): LandingRow[] {
  const a = rows.find((r) => r.messageId === idA)
  const b = rows.find((r) => r.messageId === idB)
  if (!a || !b) return rows
  return rows.map((r) => {
    if (r.messageId === idA) return { ...r, episodeNo: b.episodeNo, episodePart: b.episodePart, manual: b.manual }
    if (r.messageId === idB) return { ...r, episodeNo: a.episodeNo, episodePart: a.episodePart, manual: a.manual }
    return r
  })
}

/** 异常行：落位 <1，或 (集号, 分集) 与另一行撞车。调用方给「需修正」标记。 */
export function landingRowAnomalies(rows: LandingRow[]): Set<number> {
  const seen = new Map<string, number>()
  const bad = new Set<number>()
  for (const r of rows) {
    if (r.kind !== 'video') continue
    if (r.episodeNo < 1) bad.add(r.messageId)
    const key = `${r.episodeNo}:${r.episodePart}`
    const prev = seen.get(key)
    if (prev != null) {
      bad.add(r.messageId)
      bad.add(prev)
    } else {
      seen.set(key, r.messageId)
    }
  }
  return bad
}

/** 兼容旧后端的逐行覆盖（从 landingRows 派生，不做提交时合并）。 */
export function landingOverrides(rows: LandingRow[]): Record<number, number> {
  const m: Record<number, number> = {}
  for (const r of rows) {
    if (r.kind === 'video' && r.episodeNo > 0) m[r.messageId] = r.episodeNo
  }
  return m
}

/* ───────────────────── BUG-1332 批量单一真源 ───────────────────── */

/**
 * BUG-1332：批量入库「组→视频」双层排序的唯一展开真源。
 *
 * 病根（用户 2026-12-10 实测）：批量弹窗里 groupOrder / groupVideoOrder 两套
 * state 只驱动「显示顺序 + 入队次序」，而真正决定落到第几集的 landingRows 来自
 * 原始 items 顺序；后端又只消费 landingRows（messageId→episodeNo），
 * 两个 group 字段被 serde 静默忽略 ⇒「组/组内排序怎么点，集号都不动」。
 *
 * 正解：把「批量排序 → 有序 seeds」抽成纯函数，rowSeeds 一律由它产出，
 * 使显示顺序、入队次序、落位集号三者共用同一份顺序真源（数据唯一性）。
 *
 * 展开规则：
 *  - 按 groupOrder 遍历组；组内按 groupVideoOrder[gk] 给定的 messageId 顺序；
 *  - 组内未出现在 groupVideoOrder 的视频按 seeds 原相对序补齐（防漏）；
 *  - 不在任何组的零散视频（单条/相册路径）按原序追加；
 *  - 图片不参与排序，维持原位置（其集号由宿主视频派生，恒 0）。
 *
 * 纯函数、无 React / DOM 依赖，供 TgPanel 与验收脚本共用并做反向证伪。
 */
export function orderBatchSeeds(
  seeds: LandingSeed[],
  groupOrder: readonly string[],
  groupVideoOrder: Readonly<Record<string, readonly number[]>>,
  groupOf: Readonly<Record<number, string>>,
): LandingSeed[] {
  if (groupOrder.length === 0) return seeds
  const byMsg = new Map<number, LandingSeed>()
  for (const s of seeds) byMsg.set(s.messageId, s)
  const out: LandingSeed[] = []
  const used = new Set<number>()
  for (const gk of groupOrder) {
    const seq = groupVideoOrder[gk] ?? []
    for (const mid of seq) {
      const seed = byMsg.get(mid)
      if (seed && !used.has(mid) && groupOf[mid] === gk) {
        out.push(seed)
        used.add(mid)
      }
    }
  }
  // 防漏：组内有视频但 groupVideoOrder 未覆盖的，按原序补齐
  for (const s of seeds) {
    if (s.kind !== 'video' || used.has(s.messageId)) continue
    const gk = groupOf[s.messageId]
    if (gk != null && groupOrder.includes(gk)) {
      out.push(s)
      used.add(s.messageId)
    }
  }
  // 零散视频（不在任何组）与图片：按原序追加，不参与批量重排
  for (const s of seeds) if (!used.has(s.messageId)) out.push(s)
  return out
}
