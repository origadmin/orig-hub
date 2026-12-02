/**
 * Telegram 可用性原因 → 用户文案的**唯一映射**（BUG-088 通用规则 / BUG-094）。
 *
 * 后端 `/api/tg/session` 与 `/api/tg/diag` 给出的 `reason` / `unavailable_reason`
 * 是**传输层原文**，形如 `MTProto connect failed: request error: read 0 bytes`。
 * 它既不是给用户看的（英文、术语、无行动指引），也可能带内部细节 ——
 * 因此**任何喂给用户的文案都不得直出原文**：原文一律只进日志，
 * 界面上只渲染本模块映射出的 i18n 键对应的双语文案。
 *
 * 单一真源的必要性（BUG-087 的教训）：同一语义若在每个面板里各写一份，
 * 它们会在改需求时齐刷刷显示同一个错值、且错得一模一样。
 * 故 TgPanel（未绑定引导 / 故障卡 / 调试离线卡）与 AccountsPanel
 * （故障横幅 / 连接诊断）**全部**调用这里的 `classifyTgReason`。
 */

/** 分类结果：i18n 键（调用方再用 `t(key)` 取双语文案） */
export type TgReasonKey =
  | 'tg.reasonOfflineDebug'
  | 'tg.reasonFlood'
  | 'tg.reasonConfig'
  | 'tg.reasonAuth'
  | 'tg.reasonStalled'
  | 'tg.reasonTooSlow'
  | 'tg.reasonRestarted'
  | 'tg.reasonPeerUnavailable'
  | 'tg.reasonMessageUnavailable'
  | 'tg.reasonNonMedia'
  | 'tg.reasonNetwork'
  | 'tg.reasonUnknown'

/**
 * 「传输停滞」的判据（BUG-257 判据 6）。
 *
 * **必须排在网络类之前**，否则这条最具体的诊断会被下面那条宽泛的网络正则吃掉：
 * 停滞原文含 `connection presumed dead`，而网络正则含 `connect` ⇒ 命中 `tg.reasonNetwork`
 * ⇒ 界面显示「无法连接到 Telegram，请检查网络与代理设置后重试」。
 *
 * 那是**误导性的可行动指引**：真实条件是「连接早已建立、字节流中途停住」，用户会去
 * 反复改代理，而问题在传输停滞。实测原文：
 * `download stalled: no bytes for 90s (chat -1004457697592 msg 1156); connection presumed dead, aborted to unblock the cache queue`
 *
 * 判据取「停滞语义」而不是整句精确匹配：后端的秒数、chat/msg 号会变，写死整句等于
 * 给每个数字留一个漏网口。`stalled|no bytes for|connection presumed dead` 三者任一即可。
 */
const STALLED_RE = /download stalled|no bytes for \d+s|connection presumed dead/i

/**
 * 「慢流」判据（BUG-271）：单条目耗时超过墙钟上限。
 *
 * 原文形如 `download too slow: 1805.2s for chat -1001 msg 55; wall-clock limit 1800s
 * exceeded, aborted to keep the cache queue moving`。
 *
 * **必须与「停滞」（STALLED_RE）分开**：停滞是「无字节」（死），慢流是「有字节但
 * 总耗时超限」（慢）——用户可行动指引不同（停滞查代理稳定性，慢流换更快的来源或
 * 调大 `download_item_max_secs`）。也**必须排在网络类之前**：原因串含
 * `wall-clock`，虽不含 `connect`，但网络正则宽（`transport` 等），任何重叠都会把
 * 具体诊断吞成「检查网络与代理」——BUG-257 点 3 的同款坑，不得再踩。
 */
const TOO_SLOW_RE = /download too slow|wall-clock limit \d+s exceeded/i

/**
 * 「因重启中断」的判据（BUG-257 点2/ 判据 5）。
 *
 * `interrupted` 此前**恒无原因字段**，界面只显示「已中断」——用户无法把「已中断」与
 * 「我刚重启过」联系起来，更不知道它可重试。服务端在启动降级时写入这个原因，这里把它
 * 翻译成能指明成因与出路的文案。
 */
const RESTARTED_RE = /应用重启|restart interrupted|interrupted by restart/i

/**
 * 原文 → i18n 键的**分类降级**。
 *
 * 匹配顺序即优先级：越具体的先试，兜底为 `tg.reasonUnknown`。
 * 空值（'' / null / undefined）表示「后端没给原因」，同样走兜底。
 *
 * @param reason 后端原因原文（可能为空）
 * @returns i18n 键
 */
export function classifyTgReason(reason: string | null | undefined): TgReasonKey {
  const raw = (reason ?? '').trim()
  if (!raw) return 'tg.reasonUnknown'
  // 调试期离线短路：预期态，有专属文案，不能落到「暂时不可用」
  if (/offline debug mode/i.test(raw)) return 'tg.reasonOfflineDebug'
  // BUG-1199：三类「实时 TG 不可取」必须**先于**网络/兜底类判定。
  // 它们各自对应完全不同的用户动作（重登订阅 / 勿重试 / 换图片端点），
  // 若落到 reasonUnknown 或 reasonNetwork 就等于没修到——旧的 `media not found`
  // 正是被兜底成 Unknown、用户看不到任何可行动信息。
  // 判据取后端 Display 串里的机器 token（稳定），不取会变化的解释文本。
  if (/tg_peer_unavailable/i.test(raw)) return 'tg.reasonPeerUnavailable'
  if (/tg_message_unavailable/i.test(raw)) return 'tg.reasonMessageUnavailable'
  if (/tg_non_media/i.test(raw)) return 'tg.reasonNonMedia'
  // 停滞与重启必须**先于**网络类：它们的原文含 `connect`/`restart`，会被网络正则吞掉。
  if (STALLED_RE.test(raw)) return 'tg.reasonStalled'
  // 慢流同样先于网络类（BUG-271）：否则被宽泛网络正则吞成「检查网络与代理」。
  if (TOO_SLOW_RE.test(raw)) return 'tg.reasonTooSlow'
  if (RESTARTED_RE.test(raw)) return 'tg.reasonRestarted'
  if (/flood|rate limit|too many|retry after|FLOOD_WAIT/i.test(raw)) return 'tg.reasonFlood'
  if (/api_id|api_hash|api credential|not configured|missing api|credentials/i.test(raw))
    return 'tg.reasonConfig'
  if (/unauthoriz|auth key|session|credential|phone|password|login|code/i.test(raw))
    return 'tg.reasonAuth'
  if (
    // `dropped` 是 grammers `RequestError::Dropped` 的签名（原文
    // `request error: dropped (cancelled)`），含义是 MTProto 发信任务已死 ——
    // 它**不含** mtproto/connect/network 任何一词，不单独列出就会被判成 Unknown
    // 从而保留英文原文（即「没修到」）。'cancelled' 太宽（用户主动取消也用它），故只加 dropped。
    /mtproto|connect|network|proxy|socks|timeout|timed out|eof|refused|reset by peer|dns|read 0 bytes|unreachable|i\/o|transport|failed to fetch|load failed|networkerror|dropped/i.test(
      raw,
    )
  )
    return 'tg.reasonNetwork'
  return 'tg.reasonUnknown'
}

/**
 * 原文**只进日志**：保留排查所需的全部信息，但不把它抛到界面上。
 *
 * @param reason 后端原因原文（可能为空，空则什么都不做）
 * @param tag 调用点标记，便于在日志里区分来源（如 `tg-panel` / `accounts`）
 */
export function logTgReason(reason: string | null | undefined, tag = 'tg'): void {
  const raw = (reason ?? '').trim()
  if (!raw) return
  console.debug(`[${tag}] availability reason (raw, not rendered):`, raw)
}

/**
 * 任务失败原因 → **可直接渲染**的最终文案（BUG-111）。
 *
 * 与 `classifyTgReason` 的区别：那个只回答「属于哪一类」，这里给出最终字符串，
 * 并把散落各处的两条既有约定收在一处：
 *
 * - `tg.protectedMedia`：受保护内容的领域特例，**优先于**通用分类。
 *   它原本只在 TgPanel 里手写了一份，CacheManagerDialog 完全没有 ——
 *   同一语义两处实现，改需求时会齐刷刷错成一样（BUG-087 的教训）。
 * - 分类不出的**不再回显原文**（2026-11-13 用户裁定，推翻旧条款）：把原始技术串
 *   抛到界面上违反 BUG-088/094/111「系统错误不反应给用户」铁律；原文由调用方
 *   经 `logTgReason` 留日志、经「复制错误报告」进专门报告方案。
 *
 * **本函数不负责打日志**（保持纯函数）：留痕由持有原文的调用方自行
 * `logTgReason`，否则同一条原因在两处渲染点会被记两遍。
 *
 * @param raw 任务里持久化的失败原因原文
 * @param t 翻译函数
 * @param fallbackKey 原因为空时用的 i18n 键
 */
export function describeTgFailure(
  raw: string | null | undefined,
  t: (key: string) => string,
  fallbackKey = 'tg.cacheFailed',
): string {
  const s = (raw ?? '').trim()
  if (!s) return t(fallbackKey)
  if (/os error 5|拒绝访问|access denied/i.test(s)) return t('tg.protectedMedia')
  return t(classifyTgReason(s))
}

/**
 * 条目级失败汇总（`N/M item(s) failed: …`，与引擎 `summarize_item_failures` 约定）。
 *
 * BUG-088 / BUG-094 / BUG-111 铁律的延伸：这类文本**也不得原样直出界面**——
 * 它夹着 chat/msg 号与传输层原文（`download stalled: no bytes for 90s …`），
 * 既不是给人读的，也带内部细节。此前 `CacheManagerDialog` 以「它本身就是答案」为由
 * 原样展示，违反「系统错误不应反应给用户、需有专门报告方案」的用户裁定（2026-11-13）。
 *
 * 因此：界面只渲染**有界的人类摘要**（N/M 失败 + 主导原因类别），原始技术串只进
 * 「复制错误报告」（clipboard）这类专门报告方案，不进布局流。
 */
export function isItemFailureSummary(error: string): boolean {
  return /^\d+\/\d+ item\(s\) failed:/.test(error.trim())
}

export interface ItemFailureSummary {
  failed: number
  total: number
  /** 每条失败原因的原文段（以 `;` 分隔），仅用于分类与「复制报告」 */
  segments: string[]
}

export function parseItemFailureSummary(error: string): ItemFailureSummary | null {
  const m = error.trim().match(/^(\d+)\/(\d+) item\(s\) failed:\s*([\s\S]*)$/)
  if (!m) return null
  const failed = parseInt(m[1], 10)
  const total = parseInt(m[2], 10)
  const segments = m[3]
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  return { failed, total, segments }
}

/** 各类原因对应的**短**标签 i18n 键（用于有界摘要，不用整句诊断文案）。 */
const SHORT_REASON_KEY: Partial<Record<TgReasonKey, string>> = {
  'tg.reasonOfflineDebug': 'download.ingest.failOffline',
  'tg.reasonFlood': 'download.ingest.failFlood',
  'tg.reasonConfig': 'download.ingest.failConfig',
  'tg.reasonAuth': 'download.ingest.failAuth',
  'tg.reasonStalled': 'download.ingest.failStalled',
  'tg.reasonTooSlow': 'download.ingest.failSlow',
  'tg.reasonRestarted': 'download.ingest.failRestarted',
  'tg.reasonPeerUnavailable': 'download.ingest.failPeerUnavailable',
  'tg.reasonMessageUnavailable': 'download.ingest.failMessageUnavailable',
  'tg.reasonNonMedia': 'download.ingest.failNonMedia',
  'tg.reasonNetwork': 'download.ingest.failNetwork',
  'tg.reasonUnknown': 'download.ingest.failUnknown',
}

/**
 * 取出现最多的原因类别（忽略无法分类的段）：用于一句话摘要里的「主导原因」。
 * 若绝大多数段都分类不出，则回退 `tg.reasonUnknown`。
 */
function dominantReasonCategory(segments: string[]): TgReasonKey {
  const counts = new Map<TgReasonKey, number>()
  let unknown = 0
  for (const seg of segments) {
    const k = classifyTgReason(seg)
    if (k === 'tg.reasonUnknown') unknown++
    else counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  let best: TgReasonKey = 'tg.reasonUnknown'
  let bestN = 0
  for (const [k, n] of counts) {
    if (n > bestN) {
      best = k
      bestN = n
    }
  }
  if (unknown > bestN) return 'tg.reasonUnknown'
  return best
}

/**
 * 任务失败 error → **可渲染**的有界人类文案（BUG-088/094/111 同款铁律）。
 *
 * - 条目级汇总：渲染 `本批 N/M 项下载失败 · 主导原因短标签`，绝不直出原始技术串。
 * - 其余：交给 `describeTgFailure`（同样只给分类后的双语文案）。
 * 原始技术串的暴露由调用方的「复制错误报告」按钮负责（专门的报告方案）。
 */
export function describeCacheTaskError(
  raw: string | null | undefined,
  t: (key: string, opts?: Record<string, string | number>) => string,
): string {
  const s = (raw ?? '').trim()
  if (!s) return t('download.ingest.status.failed')
  if (isItemFailureSummary(s)) {
    const p = parseItemFailureSummary(s)
    if (p) {
      const base = t('download.ingest.itemsFailedSummary', { failed: p.failed, total: p.total })
      const key = dominantReasonCategory(p.segments)
      const labelKey = SHORT_REASON_KEY[key]
      return labelKey ? `${base} · ${t(labelKey)}` : base
    }
  }
  return describeTgFailure(s, t)
}

/**
 * **任意**任务/接口失败串 → 可渲染的有界人类摘要（全应用错误显示的唯一出口）。
 *
 * 为什么需要它而不是让每处自己决定：2026-11-13 用户再次指出「红色原文仍然违规、
 * 核心问题没有任何修复」—— 上次只修了 `CacheManagerDialog` 一个渲染点，而同一批
 * `N/M item(s) failed: …` 原文还从下载列表行（`IngestGroupRow` / `DownloadItem`）、
 * 明细 Sheet、浮层、筛选面板直出。**逐点打补丁必然漏点**，所以把判定收进一个
 * 纯函数，界面侧只允许经过它（渲染原语 `TaskError` 默认走这里）。
 *
 * 判定顺序：
 * 1. 条目级汇总 → 缓存语义摘要（`本批 N/M 项下载失败 · 主导原因`）
 * 2. HTTP 状态码 → 「服务返回错误（5xx）」（状态码本身就是给人读的，可保留数字）
 * 3. TG/传输层 → 既有分类文案（停滞 / 限流 / 认证 / 网络 …）
 * 4. 其余 → 通用「操作未完成，请重试」，**绝不回显原文**
 */
export function describeUiError(
  raw: string | null | undefined,
  t: (key: string, opts?: Record<string, string | number>) => string,
): string {
  const s = (raw ?? '').trim()
  if (!s) return t('common.actionFailed')
  if (isItemFailureSummary(s)) return describeCacheTaskError(s, t)
  /* 领域特例优先于通用分类（与 `describeTgFailure` 同序，避免受保护内容被说成「网络错误」）。 */
  if (/os error 5|拒绝访问|access denied/i.test(s)) return t('tg.protectedMedia')
  /*
   * 已经是给人读的文案（中文 + 无技术标记）→ **原样保留**。
   * 没有这一条，摘要器会把 `t('media.dedupe.xxx')` 这类本就可读的本地化文案也压成
   * 「操作未完成」，等于用「不直出」换来了「没信息」——那不是修复，是另一种违规。
   */
  if (looksLikeHumanCopy(s)) return s
  /*
   * 只在**显式 HTTP 语境**里认状态码：`503 Service Unavailable` / `HTTP 500 …` /
   * `status: 502`。裸三位数会在别处误伤（如 `msg 552` 是消息号，不是状态码）。
   */
  const http = s.match(/\b(?:HTTP\s+|status[:\s]+)([45]\d{2})\b|^([45]\d{2})\b/i)
  if (http) return t('common.serviceError', { status: http[1] ?? http[2] })
  const key = classifyTgReason(s)
  if (key !== 'tg.reasonUnknown') {
    /*
     * 列表行只放**短标签**（`传输停滞` / `重启中断`），不放完整诊断句
     * （`传输中途停滞：连接已建立，但字节流停止推进…` 是 60+ 字的段落，
     * 塞进读数行必然截断，用户 2026-11-13 明确「换行超过最大行限制」属违规）。
     * 完整诊断句的出口是失败行的「重试/删除」与「复制错误报告」。
     */
    const short = SHORT_REASON_KEY[key]
    return short ? t(short) : t(key)
  }
  return t('common.actionFailed')
}

/** 技术串的签名（命中任一即判为「不可直出」）。 */
const TECH_MARKERS =
  /\b(errno|os error|ECONN\w*|EAI_\w*|ETIMEDOUT|HTTP|mtproto|rpc error|panic|traceback|stack backtrace|TypeError|ReferenceError|internal error|500|502|503)\b/i

/**
 * `s` 是否已经是**给人读**的文案（可原样渲染）。
 *
 * 判据刻意保守：必须有中文、长度有界、且不含技术签名。英文人工文案会落到摘要分支
 * （宁可少信息，也不把传输层原文铺到界面上）。
 */
function looksLikeHumanCopy(s: string): boolean {
  if (!/[\u4e00-\u9fff]/.test(s)) return false
  if (s.length > 160) return false
  if (TECH_MARKERS.test(s)) return false
  return true
}
