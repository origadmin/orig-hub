import type {
  GroupManifest,
  TgCacheTask,
  TgChannel,
  TgDiag,
  TgFolder,
  TgMediaItem,
  TgMessagePage,
  TgMonitoredChannel,
  TgMonitorFilter,
  TgMonitorFilterHit,
  TgQueuedTask,
  TgSession,
  TgStoredItem,
  TgStoredMessage,
} from '../types'
import { t } from '../i18n'
import { classifyTgReason, logTgReason } from '../lib/tgReason'
import { pathSegment } from './daemon'
import type { ContentType } from './media'
import type { LandingRow, PhotoTargets } from '../domains/tg/ingestLanding'

/** BUG-1051：入库弹窗透传给后端的两种载荷形状（字段与后端约定一致）。 */
export type { LandingRow, PhotoTargets } from '../domains/tg/ingestLanding'

/** orig-tg 起始端口（与 Rust 侧 orig-tg 默认端口一致；仅作**初值**） */
export const TG_PORT = 19787

/**
 * orig-tg **实际**端口的初值。
 *
 * 为什么不是常量（BUG-178）：端口由 daemon 决定 —— 它可能迁移，也可能因保留区
 * 顺延。前端曾经各写一份 9877（这里一份、桌面壳一份），daemon 换端口后两边一起错，
 * 表现为「服务在跑、前端说不可用」。真源是 `GET /api/config` 的 `tg_port`。
 */
let tgPort = Number(import.meta.env.VITE_TG_PORT ?? TG_PORT)

/** 用 daemon 下发的真源端口覆盖初值（幂等） */
export function setTgPort(port: number) {
  if (Number.isFinite(port) && port > 0 && port !== tgPort) tgPort = port
}

/** orig-tg 基址（**每次现算**：端口可能在运行期被 daemon 改写） */
export function tgBase(): string {
  return `http://127.0.0.1:${tgPort}`
}

/** 从响应体取服务端给的 `error` 字段（本服务统一 `{"error": "..."}` 形状）。 */
function extractErrorField(body: string): string | null {
  const s = body.trim()
  if (!s.startsWith('{')) return null
  try {
    const j = JSON.parse(s) as { error?: unknown }
    return typeof j.error === 'string' ? j.error : null
  } catch {
    return null
  }
}

/**
 * 构造**给用户看**的失败文案（BUG-110 的前端半边）。
 *
 * 导出是为了让验收脚本能对**这个真函数**断言（见 `verify/verify_tg_error_i18n.cjs`）：
 * 只测它依赖的 `classifyTgReason` 不够 —— 分类对了而这里的组装/分岔写错，界面照样错。
 *
 * `request()` 抛出的 `message` 会被 17 个文件、62 处调用点直接 `setError` 渲染，
 * 所以**在这里一处**替换就能让全部 TG 调用点合规；反之，只要这里是原文，
 * 那 62 处无一幸免 —— 这是「在源头修」而非「逐处打补丁」的同一条理由
 * （后端 BUG-110 也是这样修的）。
 *
 * 两条硬规则：
 *
 * 1. **原文只进日志**（`logTgReason`），绝不进界面 —— 对齐 `tgReason.ts` 的既定约定。
 * 2. **只翻译确认识别的错误**，识别不出的一律保留原文。
 *    把「未选中任何消息」说成「Telegram 暂时不可用，请稍后重试」是**另一种谎报**，
 *    而且更糟：它给了错误的可行动指引，用户会照着做然后更困惑。
 */
export function tgFailureMessage(status: number, statusText: string, body: string): string {
  const raw = (body ? extractErrorField(body) ?? body : `${status} ${statusText}`.trim()).trim()
  logTgReason(raw, 'tg-request')
  const key = classifyTgReason(raw)
  if (key !== 'tg.reasonUnknown') return t(key)
  // 识别不出原因时按状态码分岔：
  // - 5xx 是**服务端/依赖故障**，给通用「暂时不可用」是如实表述；
  // - 4xx 一律保留原文 —— 那多半是请求本身的问题（如「未选中任何消息」），
  //   说成「暂时不可用」就是谎报，还会给出错误的可行动指引。
  //   响应体为空（连原因都没有）时同样保留状态行：不给没依据的说法。
  if (status >= 500) return t('tg.reasonUnknown')
  return raw || t('tg.reasonUnknown')
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Content-Type 只在**真有请求体**时设置（BUG-241）。它不是 CORS 安全头：GET/HEAD
  // 带上会让跨源（app 5180 → orig-tg 19788）对每个首次出现的 URL 先打一次 OPTIONS 预检，
  // 请求数近乎翻倍。由 body 派生而非 method，未来调用方不可能写错。
  let res: Response
  try {
    res = await fetch(`${tgBase()}${path}`, {
      headers: init?.body != null ? { 'Content-Type': 'application/json' } : undefined,
      ...init,
    })
  } catch (e) {
    // fetch 本身失败（orig-tg 未启动 / 端口不通 / 被拦截）：同样不得直出原文。
    throw new Error(tgFailureMessage(0, '', e instanceof Error ? e.message : String(e)))
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(tgFailureMessage(res.status, res.statusText, body))
  }
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

/** GET /health — orig-tg 健康探活 */
export function tgHealth(): Promise<{ status: string }> {
  return request('/health')
}

/**
 * GET /api/tg/session — 登录阶段快照。
 *
 * **在途去重**（与 `getConfig` 同一套思路）：`refreshTgState` 被 AccountsPanel /
 * SettingsPanel / TgPanel 三处挂载各调一次，dev 下 StrictMode 还会双挂 ⇒ 冷启动
 * 同时打出多条本请求（实测 2–6 条）。这些调用拿到的是同一时刻的同一份快照，
 * 没必要各发一条。这里只合并**同时在飞**的调用：先到的那个 promise 被后来者共享，
 * 结束后即释放，故不引入任何陈旧窗口（登录态变化后下一次调用照样现拉）。
 *
 * BUG-1096：每次真实请求都挂一个有界超时。TG 插件状态可能说 `running`，但会话接口
 * 因 MTProto 冷握手/端口漂移而迟迟不回；没有超时时这条非关键请求能把启动闸门拖死。
 * 超时按既有 TG 原因分类走同一条 i18n 链，原文只进日志。
 */
const TG_SESSION_TIMEOUT_MS = 5000
let sessionInFlight: Promise<TgSession> | null = null

export function getTgSession(): Promise<TgSession> {
  if (sessionInFlight) return sessionInFlight
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TG_SESSION_TIMEOUT_MS)
  const p = request<TgSession>('/api/tg/session', { signal: controller.signal }).catch((e) => {
    if (controller.signal.aborted) {
      throw new Error(tgFailureMessage(0, '', 'tg session timeout'))
    }
    throw e
  })
  sessionInFlight = p
  // 成功失败都释放：失败尤其不能留，否则一次网络抖动会被后续调用反复复用。
  const release = () => {
    clearTimeout(timer)
    if (sessionInFlight === p) sessionInFlight = null
  }
  p.then(release, release)
  return p
}

/** POST /api/tg/start — 发送验证码到指定手机号（E.164，如 +8613912345678） */
export function startTgLogin(phone: string): Promise<void> {
  return request('/api/tg/start', {
    method: 'POST',
    body: JSON.stringify({ phone }),
  })
}

/** POST /api/tg/code — 提交验证码或 2FA 密码（orig-tg 复用同一端点）
 *  phone 必须与 start 时使用的 E.164 完全一致；step 字段区分 code 阶段。 */
export function submitTgCode(phone: string, codeOrPassword: string): Promise<TgSession> {
  return request('/api/tg/code', {
    method: 'POST',
    body: JSON.stringify({ phone, code: codeOrPassword }),
  })
}

/** POST /api/tg/password — 两步验证密码阶段（需传入之前 start 用的 phone） */
export function submitTgPassword(phone: string, password: string): Promise<TgSession> {
  return request('/api/tg/code', {
    method: 'POST',
    body: JSON.stringify({ phone, password }),
  })
}

/** GET /api/tg/diag — 运行诊断快照（端口/客户端真实度/代理/会话阶段/api 凭证） */
export function tgDiag(): Promise<TgDiag> {
  return request('/api/tg/diag')
}

/** GET /api/tg/logs?lines=N — 最近 N 条诊断日志（新→旧） */
export function tgLogs(lines = 50): Promise<string[]> {
  return request(`/api/tg/logs?lines=${lines}`)
}

/** 分页枚举结果（GET /api/tg/dialogs，v0.4.0 缓存优先 + 后台扫描） */
export interface TgDialogsPage {
  items: TgChannel[]
  total: number
  hasMore: boolean
  /** 后台是否正在全量扫描会话缓存（true 时前端可轮询） */
  scanning?: boolean
}

/** GET /api/tg/dialogs?limit=&offset=&refresh= — 订阅频道（缓存优先，需已授权）。
 * v0.4.0：永远先读本地缓存分页；缓存空/refresh 时后台全量扫描，扫描中 scanning=true。
 * 兼容旧版平铺数组返回。 */
export async function listTgDialogs(opts?: {
  limit?: number
  offset?: number
  refresh?: boolean
}): Promise<TgDialogsPage> {
  const q = new URLSearchParams()
  q.set('limit', String(opts?.limit ?? 200))
  if (opts?.offset) q.set('offset', String(opts.offset))
  if (opts?.refresh) q.set('refresh', '1')
  const res = await request<unknown>(`/api/tg/dialogs?${q}`)
  if (Array.isArray(res)) {
    // 兼容旧返回（平铺数组）
    return { items: res as TgChannel[], total: res.length, hasMore: false, scanning: false }
  }
  const page = res as Partial<TgDialogsPage>
  return {
    items: Array.isArray(page.items) ? page.items : [],
    total: Number(page.total) || 0,
    hasMore: Boolean(page.hasMore),
    scanning: Boolean(page.scanning),
  }
}

/** GET /api/tg/folders — 用户自定义分组（需已授权） */
export function listTgFolders(): Promise<TgFolder[]> {
  return request('/api/tg/folders')
}

/** GET /api/tg/monitor/channels — 被监控频道列表 */
export function listTgMonitoredChannels(): Promise<TgMonitoredChannel[]> {
  return request('/api/tg/monitor/channels')
}

/** POST /api/tg/monitor/channels — 添加频道到监控（幂等） */
export function addTgMonitoredChannel(ch: {
  channelId: number
  title: string
  username?: string
}): Promise<{ ok: boolean }> {
  return request('/api/tg/monitor/channels', {
    method: 'POST',
    body: JSON.stringify(ch),
  })
}

/** DELETE /api/tg/monitor/channels/:id — 移除监控频道（保留已入库消息） */
export function removeTgMonitoredChannel(channelId: number | string): Promise<{ ok: boolean }> {
  return request(
    `/api/tg/monitor/channels/${pathSegment(String(channelId))}`,
    { method: 'DELETE' },
  )
}

/** PATCH /api/tg/monitor/channels/:id — 设置自动归档目标（BUG-545）。
 *  ingestTarget=0 关；非 0 开（自动入队既有入库路径，落媒体库）。 */
export function setTgMonitorIngestTarget(
  channelId: number | string,
  ingestTarget: number,
): Promise<{ channelId: number; ingestTarget: number }> {
  return request(
    `/api/tg/monitor/channels/${pathSegment(String(channelId))}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ ingestTarget }),
    },
  )
}

/**
 * POST /api/tg/monitor/channels/:id/pause — 暂停/恢复监控（BUG-1251 ③）。
 *
 * 与「取消监控」不同：只退出同步/回溯集，订阅关系、已入库消息与游标保留。
 * `paused=true` 后界面仍能看到这条频道，恢复后从原游标继续。
 */
export function setTgMonitorPaused(
  channelId: number | string,
  paused: boolean,
): Promise<{ channelId: number; paused: boolean }> {
  return request(`/api/tg/monitor/channels/${pathSegment(String(channelId))}/pause`, {
    method: 'POST',
    body: JSON.stringify({ paused }),
  })
}

/**
 * POST /api/tg/monitor/channels/:id/read — 标记该频道已读。
 *
 * 「点开」的语义是「用户看过了」⇒ 服务端把该频道已读游标推到最新，未读计数归零。
 * 与「取消监控」无关：不改监控关系、不动已入库消息。
 */
export function markTgChannelRead(channelId: number | string): Promise<{ ok: boolean }> {
  return request(
    `/api/tg/monitor/channels/${pathSegment(String(channelId))}/read`,
    { method: 'POST' },
  )
}

/**
 * POST /api/tg/monitor/stat-reset — 「从此重新统计」（BUG-1292）。
 *
 * `newCount` 原来只有「点开归零」一个复位动作，频道长期不点开就单调累计
 * （实测 4 万余），界面只能靠显示封顶 `9999+` 掩盖。本端点把**全部**监控频道的
 * 统计起点推到各自库内最新一条消息的日期，历史欠账一次性销掉。
 *
 * 与 `markTgChannelRead` 分开：那个是「我看过这个频道了」（每频道、随点随清），
 * 这个是「从现在起重新数」（全量、显式）。两者取交，互不替代。
 */
export function resetTgMonitorStat(): Promise<{ ok: boolean; channels: number }> {
  return request('/api/tg/monitor/stat-reset', { method: 'POST' })
}

/**
 * POST /api/tg/monitor/backfill — 开始（或改期）某监控频道的历史回溯。
 *
 * 只登记目标 + 服务端立刻翻一页；剩下的由后台 tick 慢慢翻（每轮一页）。
 * 所以这里返回的 `kicked=false` **不是失败**：另一路同步正在跑，下一轮会接着翻。
 *
 * `untilDate` 只收 `YYYY-MM-DD`（服务端按 UTC 当日 00:00 解释）。契约见
 * docs/design/architecture/PATH-WIRE-CONTRACT.md 同级的第 2 点评估文档。
 */
export function startTgMonitorBackfill(
  channelId: number | string,
  untilDate: string,
): Promise<{ ok: boolean; channelId: number; backfillUntil: number; kicked: boolean }> {
  return request('/api/tg/monitor/backfill', {
    method: 'POST',
    body: JSON.stringify({ channelId, untilDate }),
  })
}

/**
 * DELETE /api/tg/monitor/backfill/:id — 取消该频道的回溯。
 *
 * 只停翻页，**不回滚**已入库的历史消息（那些消息本来就属于「已入库范围」，
 * 删掉会让用户已经看到的内容凭空消失）。
 */
export function cancelTgMonitorBackfill(channelId: number | string): Promise<{ ok: boolean }> {
  return request(
    `/api/tg/monitor/backfill/${pathSegment(String(channelId))}`,
    { method: 'DELETE' },
  )
}

/** GET /api/tg/monitor/filters — 文字筛选规则（每条带自己的命中条数） */
export async function listTgMonitorFilters(): Promise<TgMonitorFilter[]> {
  const res = await request<{ items?: TgMonitorFilter[] }>('/api/tg/monitor/filters')
  return res.items ?? []
}

/** POST /api/tg/monitor/filters — 新建一条筛选规则（同关键词幂等，返回其 id） */
export function addTgMonitorFilter(input: {
  keyword: string
  label?: string
}): Promise<{ ok: boolean; id: number }> {
  return request('/api/tg/monitor/filters', {
    method: 'POST',
    body: JSON.stringify({ keyword: input.keyword, label: input.label }),
  })
}

/**
 * PATCH /api/tg/monitor/filters/:id — 改规则的显示名 / 关键词（BUG-705）。
 *
 * 用户 2026-11-02：「收集规则 标题错了,无法编辑修改」—— 此前只能删了重建，
 * 而删除会连命中历史、已读游标、完成态一起丢掉。
 *
 * PATCH 语义：**只传要改的字段**（没传的保持原值）。关键词改成另一条规则在用的
 * 会 409（`request` 会抛错），绝不静默把两条规则并成一条。
 * `keywordChanged` 为真 ⇒ 命中集合换了一批，调用方必须重拉列表刷新计数。
 */
export function updateTgMonitorFilter(
  id: number | string,
  input: { label?: string; keyword?: string },
): Promise<{ ok: boolean; id: number; keywordChanged: boolean }> {
  return request(`/api/tg/monitor/filters/${pathSegment(String(id))}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

/** DELETE /api/tg/monitor/filters/:id — 删除筛选规则（不动已入库消息） */
export function removeTgMonitorFilter(id: number | string): Promise<{ ok: boolean }> {
  return request(`/api/tg/monitor/filters/${pathSegment(String(id))}`, {
    method: 'DELETE',
  })
}

/** POST /api/tg/monitor/filters/:id/read — 「点开这条规则」：+N 新命中归零
 *  （BUG-330 / TGM-06；与 `markTgChannelRead` 同构，游标只进不退）。 */
export function markTgFilterRead(id: number | string): Promise<{ ok: boolean }> {
  return request(
    `/api/tg/monitor/filters/${pathSegment(String(id))}/read`,
    { method: 'POST' },
  )
}

/** POST /api/tg/monitor/filters/:id/done — 「这部片子更新完了」/「重新开始」（BUG-649）。
 *
 *  `done: true` ⇒ 命中集合以此刻封口（不再收新内容），规则与历史命中都保留；
 *  `done: false` ⇒ 上界解除（第二季来了点「重新开始」走这条）。 */
export function setTgFilterDone(
  id: number | string,
  done: boolean,
): Promise<{ ok: boolean; done: boolean }> {
  return request(`/api/tg/monitor/filters/${pathSegment(String(id))}/done`, {
    method: 'POST',
    body: JSON.stringify({ done }),
  })
}

/** GET /api/tg/monitor/filters/:id/messages — 该规则的命中列表（新→旧，只查本地）
 *
 *  `before` = 上一页最后一行的复合游标 `{ date, channelId, messageId }`
 *  （BUG-330 / TGM-05）：message_id 跨频道不唯一，缺 channelId 的游标会翻出
 *  重复/跳过。三个字段必须齐全，否则后端按第一页处理。 */
export async function listTgMonitorFilterMessages(
  id: number | string,
  limit = 200,
  before?: { date: number; channelId: number; messageId: number },
  /** BUG-1280：只看已入库（登记态）。与字节态的「只看缺失」正交，服务端过滤。 */
  opts?: { onlyRegistered?: boolean },
): Promise<TgMonitorFilterHit[]> {
  const q = new URLSearchParams({ limit: String(limit) })
  if (before) {
    q.set('beforeDate', String(before.date))
    q.set('beforeChannelId', String(before.channelId))
    q.set('beforeMessageId', String(before.messageId))
  }
  if (opts?.onlyRegistered) q.set('onlyRegistered', 'true')
  const res = await request<{ items?: TgMonitorFilterHit[] }>(
    `/api/tg/monitor/filters/${pathSegment(String(id))}/messages?${q}`,
  )
  return res.items ?? []
}

/** GET /api/tg/monitor/messages?channelId=..&limit=..&beforeId=..
 *  本地真列表（新→旧）：本地不足一页时后端向 TG 回补并入库；网络失败降级只回本地。
 *  beforeId 为历史游标（exclusive）：只取 messageId < beforeId 的一页。兼容旧平铺数组。 */
export async function listTgMonitorMessages(
  channelId: number | string,
  opts?: { limit?: number; beforeId?: number; q?: string; tag?: string },
): Promise<TgMessagePage<TgStoredMessage>> {
  const limit = opts?.limit ?? 30
  const q = new URLSearchParams({
    channelId: String(channelId),
    limit: String(limit),
  })
  if (opts?.beforeId !== undefined) q.set('beforeId', String(opts.beforeId))
  if (opts?.q) q.set('q', opts.q)
  // BUG-099：精确标签过滤（后端 `extract_hash_tags` 精筛，`#A` 不误命中 `#AB`/正文 `A`）
  if (opts?.tag) q.set('tag', opts.tag)
  const res = await request<unknown>(`/api/tg/monitor/messages?${q}`)
  if (Array.isArray(res)) {
    return { items: res as TgStoredMessage[], hasMore: res.length >= limit }
  }
  const page = res as Partial<TgMessagePage<TgStoredMessage>>
  return {
    items: Array.isArray(page.items) ? page.items : [],
    hasMore: Boolean(page.hasMore),
  }
}

/** POST /api/tg/monitor/sync — 手动触发一轮增量同步
 *
 *  BUG-102 单飞：`started === false` 表示已有一轮同步在跑、本次被挡下
 *  （未发起任何 Telegram RPC），此时 `added` 恒为 0。调用方须据 `started`
 *  区分「我触发的」与「被合并的」，否则会把「被挡下」误读成「同步了但没新内容」。 */
export function syncTgMonitor(): Promise<{ started: boolean; added: number }> {
  return request('/api/tg/monitor/sync', { method: 'POST' })
}

/** GET /api/tg/monitor/search?q=.. — 全局监控内容查找（跨全部监控频道，caption 子串）。
 *  只查本地已同步消息；命中项带 channelTitle 供按频道分组展示。 */
export async function searchTgMonitorMessages(
  q: string,
  limit = 60,
): Promise<(TgStoredMessage & { channelTitle?: string })[]> {
  const trimmed = q.trim()
  if (!trimmed) return []
  const res = await request<{ items?: (TgStoredMessage & { channelTitle?: string })[] }>(
    `/api/tg/monitor/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
  )
  return res.items ?? []
}

/** GET /api/tg/messages/:chat_id?limit=&beforeId= — 在线媒体历史（新→旧，需已授权）。
 *  v0.4.0：后端只返回媒体消息并支持 beforeId 历史游标翻页。兼容旧平铺数组。 */
export async function listTgMessages(
  chatId: number | string,
  opts?: { limit?: number; beforeId?: number },
): Promise<TgMessagePage<TgMediaItem>> {
  const limit = opts?.limit ?? 30
  const q = new URLSearchParams({ limit: String(limit) })
  if (opts?.beforeId !== undefined) q.set('beforeId', String(opts.beforeId))
  const res = await request<unknown>(
    `/api/tg/messages/${pathSegment(String(chatId))}?${q}`,
  )
  if (Array.isArray(res)) {
    return { items: res as TgMediaItem[], hasMore: res.length >= limit }
  }
  const page = res as Partial<TgMessagePage<TgMediaItem>>
  return {
    items: Array.isArray(page.items) ? page.items : [],
    hasMore: Boolean(page.hasMore),
  }
}

/** GET /api/tg/message/:chat/:msg — 定点取**单条**媒体消息（BUG-646）。
 *
 *  为什么不用 `listTgMessages`：那个是历史浏览（从新到旧翻页）。媒体库里几个月前
 *  入库的视频在监控存量之外，翻页翻几百页也追不到 —— 用户看到的是
 *  「未能在 TG 面板定位到对应的来源消息」。本接口按 id 直取，1 个 RPC，与历史深度无关。
 *
 *  三种结果要分开：`item` 有值 = 拿到了；`notFound` = 这个 id 不存在（已删除）；
 *  抛错 = 链路故障（可重试），不能混成同一个「找不到」。
 */
export async function getTgMessage(
  chatId: number | string,
  messageId: number | string,
): Promise<{ item: TgMediaItem | null; notFound: boolean }> {
  try {
    const res = await request<{ item?: TgMediaItem }>(
      `/api/tg/message/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`,
    )
    return { item: res.item ?? null, notFound: !res.item }
  } catch (e) {
    // 404 是「真没有这条」，不是故障；其余（503/超时）如实上抛。
    const msg = e instanceof Error ? e.message : String(e)
    if (/\b404\b|not found/i.test(msg)) return { item: null, notFound: true }
    throw e
  }
}

/** POST /api/tg/download/:chat_id/:message_id — 下载媒体到本地（需已授权） */
export function downloadTgMessage(
  chatId: number | string,
  messageId: number | string,
  dir?: string,
): Promise<{ messageId: number; path: string; bytes: number }> {
  return request(`/api/tg/download/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`, {
    method: 'POST',
    body: JSON.stringify(dir ? { dir } : {}),
  })
}

/** GET /api/tg/file/{chat}/{msg} — 媒体在线流（照片→JPEG；视频→Range）。
 * 供 <img>/<video> 直接引用实现点看/点放，不预下载、不过度缓存。 */
export function tgFileUrl(chatId: number | string, messageId: number | string): string {
  return `${tgBase()}/api/tg/file/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`
}

/** GET /api/tg/thumb/{chat}/{msg} — 轻量缩略图（<=480px JPEG，列表海报专用）。
 *  后端优先返回 TL 内嵌 Cached 缩略图（秒回）；无缩略图时该 URL 返回 404。 */
export function tgThumbUrl(chatId: number | string, messageId: number | string): string {
  return `${tgBase()}/api/tg/thumb/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`
}

/**
 * 被引用帖子（`t.me/<user>/<id>` 的解析结果，BUG-544-B）。
 *
 * `item` 复用 `TgMediaItem`：纯文本消息 `hasMedia=false`、正文在 `caption` 里，
 * 因此卡片渲染与「普通内容」共用同一套字段，不需要第二套模型。
 */
export interface TgLinkPreview {
  /** 被引用消息所在会话（Bot API 对话 id 空间）。 */
  chatId: number
  messageId: number
  /** 会话标题；解不到时为空串，前端降级显示 `@username`。 */
  title: string
  username?: string | null
  /** 是否可能取到缩略图（`tgThumbUrl(chatId, messageId)`）。 */
  hasThumb: boolean
  /** 规范化原链接（`https://t.me/<user>/<id>`）。 */
  url: string
  item: TgMediaItem
  /** BUG-1003 P1-①：被引用帖子所属相册的全体成员（含本帖自身）。
   *  非相册 / 窗口内不足 2 条同组 / 解不出时为 undefined，前端据此只给单条入库。 */
  album?: TgMediaItem[]
}

/**
 * GET /api/tg/link?url= — 解析 t.me 帖子链接（BUG-544-B）。
 *
 * **返回 `null` 不是错误**：私有频道 / 已删除 / 无权限 / 不是帖子链接都走这条路，
 * 调用方据此把链接保留为纯文本（降级），不要显示「加载失败」。
 * 只有链路本身不可用才抛错（503）。
 */
export async function fetchTgLinkPreview(url: string): Promise<TgLinkPreview | null> {
  const res = await request<{ preview: TgLinkPreview | null }>(
    `/api/tg/link?url=${encodeURIComponent(url)}`,
  )
  return res.preview ?? null
}

/**
 * orig-tg 的**配置读写通道已整体移除**（BUG-323）。
 *
 * 原因：下载路径是整个引擎的唯一根（受管根 / 权限边界），库根 = 其下 `library`，
 * 二者由 **daemon** 统一决定 —— `PUT /api/config/download` 保存后**立即**把生效路径
 * 推给 orig-tg（见 `api/daemon.ts::saveDownloadConfig` 的 `tg_synced`）。
 *
 * 前端若还留一条直写 TG 的旁路，就会出现「两个进程各持一个下载路径/库根」——
 * 那正是 BUG-323 的成因。路径真值一律从 `GET /api/config` 读
 * （`effective_download_root` / `library_root`），不从 TG 读、更不写 TG。
 */

/** GET /api/tg/local/{chat}/{msg} — 已缓存文件的本地流（支持 Range，不回源 TG）。
 *  供 <video> 直接引用；未缓存/文件缺失时返回 404，前端降级在线流。 */
export function tgLocalFileUrl(chatId: number | string, messageId: number | string): string {
  return `${tgBase()}/api/tg/local/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`
}

/** GET /api/tg/stored?q=&type=&downloaded=1&beforeId=&limit= — 缓存库跨频道聚合视图（新→旧） */
export async function listTgStored(
  opts?: { q?: string; mediaType?: string; downloaded?: boolean; limit?: number; beforeId?: number },
): Promise<TgMessagePage<TgStoredItem>> {
  const limit = opts?.limit ?? 50
  const q = new URLSearchParams({ limit: String(limit) })
  if (opts?.q) q.set('q', opts.q)
  if (opts?.mediaType) q.set('type', opts.mediaType)
  if (opts?.downloaded) q.set('downloaded', '1')
  if (opts?.beforeId !== undefined) q.set('beforeId', String(opts.beforeId))
  const res = await request<unknown>(`/api/tg/stored?${q}`)
  const page = res as Partial<TgMessagePage<TgStoredItem>>
  return {
    items: Array.isArray(page.items) ? page.items : [],
    hasMore: Boolean(page.hasMore),
  }
}

/** POST /api/tg/cache/clear — 清理 TG 缓存（缩略图/临时媒体）。
 * 若后端尚未实现该端点将返回 4xx，前端据此兜底提示。 */
export async function clearTgCache(): Promise<{ ok: boolean }> {
  return request('/api/tg/cache/clear', { method: 'POST' })
}

/** DELETE /api/tg/stored/{chat}/{msg} — 清除单条消息的本地缓存
 * （删落盘文件副本 + 复位 downloaded；库内记录保留，可重新缓存） */
export async function clearTgStored(
  chatId: number | string,
  messageId: number | string,
): Promise<{ ok: boolean; removed: boolean }> {
  return request(
    `/api/tg/stored/${pathSegment(String(chatId))}/${pathSegment(String(messageId))}`,
    { method: 'DELETE' },
  )
}

/** GET /api/tg/downloaded/{chat} — 该频道已缓存清单：{messageId: filePath}。
 *  DB 为唯一真相源，feed/缓存库加载时合并，保证刷新后缓存状态准确。 */
export async function listTgDownloaded(
  chatId: number | string,
): Promise<Record<string, string>> {
  const res = await request<{ downloaded?: Record<string, string> }>(
    `/api/tg/downloaded/${pathSegment(String(chatId))}`,
  )
  return res.downloaded ?? {}
}

// ---- 缓存任务（服务端任务态）----
//
// 缓存由后端 worker 执行并落库，前端不再自己跑「逐条循环」：那个循环活在浏览器内存里，
// 刷新/切页即消失（「缓存状态完全丢失」的根因）。这里只负责入队 + 读状态。

/** GET /api/tg/cache/tasks — 返回**当前唯一**任务（后端单飞：running → 最老 queued →
 *  最近一条已结束；无任务时 null）与排队任务覆盖摘要 `queued`（BUG-181）。
 *  挂载时调用即恢复进度，轮询也走这里。 */
export async function getCacheTask(): Promise<{
  task: TgCacheTask | null
  queued: TgQueuedTask[]
}> {
  const res = await request<{ task?: TgCacheTask | null; queued?: TgQueuedTask[] }>(
    '/api/tg/cache/tasks',
  )
  return { task: res.task ?? null, queued: res.queued ?? [] }
}

/** GET /api/tg/cache/tasks/by-item?refs=chat:msg,chat:msg,… — 批量按条目查缓存任务态（BUG-279）。
 *  返回 `tasks[ref]` 为 null 表示该条**从未入队 / 记录已删**（与「失败 / 取消」区分）。
 *  **剧集详情用批量一次覆盖全部分集**，避免逐集 N+1 请求（BUG-241 判据：请求数不随条目数线性）。 */
export async function getCacheTasksForItems(
  refs: string[],
): Promise<Record<string, TgCacheTask | null>> {
  if (refs.length === 0) return {}
  const qs = refs.map((r) => encodeURIComponent(r)).join(',')
  const res = await request<{ tasks?: Record<string, TgCacheTask | null> }>(
    `/api/tg/cache/tasks/by-item?refs=${qs}`,
  )
  return res.tasks ?? {}
}

/**
 * POST /api/tg/cache/tasks — 入队缓存任务。
 *
 * 幂等分两层（D22-A② / BUG-308）：
 *  - 同 key 已有**活跃**任务 ⇒ 后端复用该任务，不重复下载；
 *  - 该批消息**已入库**（`media_item` source+ref 存在且字节在盘）⇒ 后端拦下，
 *    返回 `{ alreadyIngested: true }`（零字节重下、零新任务行）；调用方据此提示「已入库」。
 *
 * 传 `groupId` 表示整组（相册）缓存；缺省为单条。
 *
 * `groupId` 是 **string**（BUG-345）：TG group_id ~1.4e16 > JS 2^53，number
 * 过 `JSON.stringify`/`parse` 边界即丢精度（活库 62/70 个组键任务的 item_key
 * 曾被污染差 1）⇒ 端到端走字符串，后端对两种形状都收。
 */
export async function enqueueCacheTask(opts: {
  chatId: number
  messageIds: number[]
  groupId?: string
  /** BUG-436 补强：筛选入库时用户打的筛选文字，引擎作为标题最终兜底。 */
  titleHint?: string
  /**
   * BUG-438：**归档轴**的稳定幂等键。只有文字筛选入库传（`tg:filter:{id}`）。
   * 用例烟：改名不影响后续入库 —— 键是一次入库钉死的身份，剧名只是新建那次写的展示文案。
   * 其余入库路径不传 ⇒ 走既定口径（组内 caption / 条目标题）。
   */
  seriesKey?: string
  /** BUG-438：键首次命中时才用的剧名（筛选规则的自名）。 */
  seriesHint?: string
  /**
   * BUG-595：入库弹窗里「归入已有剧集」选中的剧集 id。
   *
   * 与 `seriesKey` 二选一：`seriesKey` 是内部轴（前端不该知道），`seriesId` 是用户
   * 真正选的东西。后端按 id 查归档键；手动创建的剧集没有键（BUG-1374），改按 id
   * 钉住目标（`series-id:<id>`），worker 直接归入该剧；剧集不存在 ⇒ 404。
   * 任何分支都不静默按 caption 另建一部同名剧。
   */
  seriesId?: number
  /**
   * BUG-766 / BUG-1066：入库**编号方式**（后端 enum 仍三值；UI 第四模式 byTitle
   * 已把绝对落位写进 landingRows，映射为 from_start 兜底）。
   * - 缺省/`append`：从该季 MAX+1 续排；显式落位任务以 landingRows 为真源；
   * - `fromStart`：从 1 起按 `messageIds` 传入顺序落位；该集号已有内容 ⇒
   *   并入那一集（主源/次源），不新开、不报错；
   * - `custom`：从 `numberingStart` 起同上。
   * 乱序/倒置由调用方先把 `messageIds` 排好 —— **传入顺序 = 落位顺序**。
   */
  numberingMode?: 'append' | 'fromStart' | 'custom'
  /** BUG-766：`custom` 的起始集号（≥1）。 */
  numberingStart?: number
  /** BUG-766：目标季号（「第二季」场景；缺省 1）。 */
  seasonNo?: number
  /**
   * BUG-902-B：每行单独指定的集号覆盖（`{ messageId: episodeNo }`）。
   * 仅当弹窗里某行被手动改过才非空；后端在顺序递推基础上对命中的消息号改落该集。
   */
  episodeOverrides?: Record<number, number>
  /**
   * BUG-883：入库弹窗里选定的**内容类型**（正片 / PV / PT / 花絮 / 预告 / 特典 / 其它）。
   * 内容类型是入库这一刻的选择项，随入队请求一次下发，由引擎写到该批 `media_item`
   * 的 `content_type`；不传 = 后端缺省 `main`（兼容旧调用方）。
   */
  contentType?: ContentType
  /**
   * BUG-1051：逐行落位单一真源（含 kind/hint/episodeNo/episodePart/manual）。
   * `explicitNumbering=true` 时后端以每行的 episodeNo 为落位真值，不再自行推断。
   */
  landingRows?: LandingRow[]
  /** 旧任务只读兼容字段；BUG-1064 起新任务不再产生 photoTargets，图片归属 = 宿主视频落位。 */
  photoTargets?: PhotoTargets
  /** BUG-1051：是否按 landingRows 显式落位（缺省 false = 旧推断路径，兼容旧调用方）。 */
  explicitNumbering?: boolean
  /**
   * BUG-1370：探测识别出的脏水印，按**源**（messageId）透传到媒体库条目。
   * 只有 verdict=2 的源出现在映射里；值恒为 2，键是 messageId 字符串。
   * 不拦入库、不替人标正常（BUG-1362 W4 / BUG-1352 D1）。
   */
  /** BUG-1370 / BUG-1373：探测确定态水印判定按源透传（1 官方 / 2 污染）。 */
  watermarkVerdicts?: Record<string, 1 | 2>
}): Promise<TgCacheTask & { alreadyIngested?: boolean }> {
  return request<TgCacheTask & { alreadyIngested?: boolean }>('/api/tg/cache/tasks', {
    method: 'POST',
    body: JSON.stringify({
      chatId: opts.chatId,
      messageIds: opts.messageIds,
      groupId: opts.groupId,
      titleHint: opts.titleHint,
      seriesKey: opts.seriesKey,
      seriesHint: opts.seriesHint,
      seriesId: opts.seriesId,
      numberingMode: opts.numberingMode,
      numberingStart: opts.numberingStart,
      seasonNo: opts.seasonNo,
      episodeOverrides: opts.episodeOverrides,
      contentType: opts.contentType,
      landingRows: opts.landingRows,
      photoTargets: opts.photoTargets,
      explicitNumbering: opts.explicitNumbering,
      watermarkVerdicts: opts.watermarkVerdicts,
    }),
  })
}

/** DELETE /api/tg/cache/tasks/{id} — 取消任务（worker 在下一条目间隙退出）。 */
export async function cancelCacheTask(id: number): Promise<{ ok: boolean }> {
  return request(`/api/tg/cache/tasks/${pathSegment(String(id))}`, { method: 'DELETE' })
}

/**
 * POST /api/cache/tasks/:id/retry — **原任务重试**（BUG-078）：按 id 复位终态记录为
 * `queued`，复用同一行，不再新建任务。与 `enqueueCacheTask`（对终态会 INSERT 新行）区分。
 */
export async function retryCacheTask(id: number): Promise<TgCacheTask> {
  return request(`/api/cache/tasks/${pathSegment(String(id))}/retry`, { method: 'POST' })
}

/**
 * DELETE /api/cache/tasks/{id} — 删除**单条**任务记录（任何状态）。
 * 与「取消」不同：终态记录也要能删掉，活跃任务则先置 cancelled 再删。
 */
export async function deleteCacheTask(id: number): Promise<{ ok: boolean }> {
  return request(`/api/cache/tasks/${pathSegment(String(id))}`, { method: 'DELETE' })
}

/**
 * DELETE /api/cache/tasks — 删除**勾选的具体几条**任务记录（BUG-929：ids 入 body）。
 *
 * 与 `clearCacheTasks(scope)` 共用同一端点：scope 是「看得见的筛选」整档，
 * ids 是用户勾出来的集合（点全选即等价全部）。选择本身才是诉求 ——
 * 枚举档位永远追不上（清空失败 / 清空成功 / 清空中断…）。
 * 空数组会被后端 422 拒绝（避免误发空选择反而清空列表）。
 */
export async function deleteCacheTasksByIds(
  ids: number[],
): Promise<{ ok: boolean; removed: number; selected: number }> {
  if (ids.length === 0) {
    throw new Error(t('api.tg.noRecordsSelected'))
  }
  return request('/api/cache/tasks', {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  })
}

/**
 * POST /api/cache/tasks/retry {ids:[…]} — 批量重试**终态**任务（BUG-249 / BUG-929）。
 *
 * 与单条 `retryCacheTask(id)` 共享同一状态机内核（后端 `retry_task_kernel` 循环调用，
 * 见 `cache.rs` 的 `batch_task_action`），但**契约不同**：单条返回复位后的
 * `TgCacheTask`，批量返回 `{"ok":true,"ids":[<生效的 id>…]}`。
 *
 * 后端只接受 `failed`/`cancelled`/`interrupted`；请求里**只要有一条状态不合法**
 * 即**整请求 422**（body `{"error":…,"invalid":[…]}`），合法的那几条**不会被部分执行**。
 * 因此调用方**必须先只发「可重试的子集」**（见 `CacheManagerDialog` 批量动作条的
 * `retryableSelected`），不能把整份选中集原样丢给后端去筛。
 */
export async function retryCacheTasks(
  ids: number[],
): Promise<{ ok: boolean; ids: number[] }> {
  if (ids.length === 0) throw new Error(t('api.tg.noRetryable'))
  // BUG-929：ids 入 body（后端兼容数组与逗号串），URL 不再带 `?ids=`。
  return request('/api/cache/tasks/retry', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
}

/**
 * POST /api/cache/tasks/cancel {ids:[…]} — 批量取消**活跃**任务（BUG-249 / BUG-929）。
 *
 * 契约与 `retryCacheTasks` 同构：只接受 `queued`/`running`，含终态即整请求 422；
 * 成功返回 `{"ok":true,"ids":[…]}`。同样**只发可取消的子集**。
 */
export async function cancelCacheTasks(
  ids: number[],
): Promise<{ ok: boolean; ids: number[] }> {
  if (ids.length === 0) throw new Error(t('api.tg.noCancellable'))
  // BUG-929：ids 入 body。daemon 内部转发同样改 body，见 routes.rs::tg_control。
  return request('/api/cache/tasks/cancel', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
}

/**
 * DELETE /api/cache/tasks — 批量清除任务记录（BUG-929：scope 入 body）。
 *
 * 动词只有一个（清除），范围走参数：三档互斥且并集为全集，所以不需要「清空全部」
 * 「清除记录」「清空失败」N 个函数。活跃任务只有 `all` 档会清（先取消再删）。
 * 界面上的批量删除已改为「勾选 + 删除所选」（见 `deleteCacheTasksByIds`）。
 */
export async function clearCacheTasks(
  scope: 'all' | 'success' | 'failed',
): Promise<{ ok: boolean; removed: number; scope: string }> {
  return request('/api/cache/tasks', {
    method: 'DELETE',
    body: JSON.stringify({ scope }),
  })
}

/** `POST /api/tg/cache/tasks[/:id]/priority` 的返回：改了哪几条、各改成了多少。 */
export interface CacheTaskPriorityResult {
  ok: boolean
  tasks: Array<{ id: number; priority: number }>
}

/**
 * POST /api/tg/cache/tasks/:id/priority — **单条**置顶 / 取消置顶（BUG-277）。
 *
 * 两种互斥的写法，后端都按「意图」而不是数值处理：
 *   - `{ top: true }`  → 置顶，具体数值由**后端**取当前最大 + 1（前端拿不到全量
 *     队列，让它猜 max 就会撞号，撞号后顺序又退回 id 排序 = 点了没生效）；
 *   - `{ priority: 0 }`→ 取消置顶（归零即回到 FIFO）。
 * 两者都给或都不给 ⇒ 422（静默取一个会让「置顶」变成薛定谔的操作）。
 *
 * 置顶**不抢占**：正在跑的任务不受影响，只改「它跑完后接哪一条」。
 */
export async function setCacheTaskPriority(
  id: number,
  opts: { priority?: number; top?: boolean },
): Promise<CacheTaskPriorityResult> {
  return request(`/api/tg/cache/tasks/${pathSegment(String(id))}/priority`, {
    method: 'POST',
    body: JSON.stringify(opts),
  })
}

/**
 * POST /api/tg/cache/tasks/priority — **批量**置顶 / 取消置顶（BUG-277）。
 *
 * 多选置顶**必须一个请求**完成：循环调单条既没有原子性（中途失败留下半置顶的
 * 队列），也让「置顶了 3 条」在网络面板里变成 3 次写（BUG-249 先例）。
 * 契约与批量重试/取消同源：任一条不可置顶 ⇒ 整请求 422 且不部分执行。
 */
export async function setCacheTasksPriority(
  ids: number[],
  opts: { priority?: number; top?: boolean },
): Promise<CacheTaskPriorityResult> {
  if (ids.length === 0) throw new Error(t('api.tg.noRecordsSelected'))
  return request('/api/tg/cache/tasks/priority', {
    method: 'POST',
    body: JSON.stringify({ ids, ...opts }),
  })
}

/**
 * GET /api/tg/cache/tasks/all — 全量任务（缓存管理面板用）。
 *
 * BUG-347：此前这里还声明 `counts: Record<string, number>`，但 BUG-085 已把该字段
 * 从响应里砍掉 —— **类型层面谎称它存在**，于是 `res.counts ?? {}` 永远取到空对象，
 * 面板读数恒 0 且编译器一声不吭。计数改由消费端从 `tasks` 本地派生（单一真源），
 * 类型如实反映线上形状。
 */
export async function listAllCacheTasks(): Promise<{ tasks: TgCacheTask[] }> {
  return request('/api/tg/cache/tasks/all')
}

/**
 * GET /api/tg/cache/tasks/:id/items — 任务级**组清单**（D22-A② / BUG-296）。
 *
 * 返回该任务覆盖的**序号全集 + 每条状态**（已编入 / 已登记未编入 / 无条目）+
 * `hasBytes` 标志 + 真缺口 `gap`。低频动作（用户展开某一行时才拉），不进轮询路径；
 * 任务不存在 ⇒ 404。
 */
export async function getCacheTaskItems(taskId: number): Promise<GroupManifest> {
  return request<GroupManifest>(
    `/api/tg/cache/tasks/${pathSegment(String(taskId))}/items`,
  )
}

/**
 * 外部文件（导入/扫描带进来的、位于下载目录之外）：**永不参与清理**，只如实计数。
 * BUG-136 起 `/api/cache/stats` 与 `/api/cache/clear/preview` 同形状，故共用这一个类型。
 */
export type CacheExternalBytes = {
  count: number
  bytes: number
  /** 恒为 false：外部文件是用户自己的文件，清理链永不删除 */
  removable: boolean
}

/**
 * GET /api/cache/stats — 缓存磁盘占用（`files` / `bytes` / `external`）。
 * 「清除缓存文件」是释放磁盘的动作，不知道占多少就是盲操作。
 * `external` 与 `CacheClearPreview` 同形状（BUG-136），可跨接口复用读数。
 */
export async function getCacheStats(): Promise<{
  ok: boolean
  files: number
  bytes: number
  external: CacheExternalBytes
}> {
  return request('/api/cache/stats')
}

/** 缓存清理**预览**（只读）：回答「按下确认会释放多少、涉及哪几条」（BUG-059）。 */
export type CacheClearPreview = {
  ok: boolean
  downloadDir: string
  olderThanDays: number
  total: { count: number; bytes: number }
  /** 孤儿：磁盘上有、库里没有任何条目指向 */
  orphan: { count: number; bytes: number; truncated: boolean }
  /** 外部文件（导入/扫描带进来的）：**永不参与清理**，只如实计数 */
  external: CacheExternalBytes
  stale: { count: number; bytes: number }
  /** 失败/取消/中断任务涉及过的消息所占字节 */
  failed: { count: number; bytes: number }
  byChat: Array<{ chatId: number; count: number; bytes: number }>
  items: Array<{
    id: number
    title: string
    chatId: number | null
    bytes: number
    ageDays: number
    inside: boolean
    failed: boolean
  }>
  itemsTruncated: boolean
}

/** GET /api/cache/clear/preview — 清理影响面（**不产生任何删除**）。 */
export async function getCacheClearPreview(olderThanDays?: number): Promise<CacheClearPreview> {
  const qs = olderThanDays ? `?olderThanDays=${olderThanDays}` : ''
  return request(`/api/cache/clear/preview${qs}`)
}

/** 清理结果：如实回报，界面直接照读，不自行推算。 */
export type CacheClearResult = {
  ok: boolean
  scope: string
  removed: number
  skipped: number
  bytesFreed: number
  /** 仅 `ids` 档：请求里选了几条 / 实际命中几条 */
  selected?: number
  hit?: number
}

/**
 * POST /api/cache/clear — 清理**缓存字节**的唯一端点（条目与记录一律保留）。
 *
 * 三种互斥范围：`ids`（勾选的集合）/ `scope`（整档）/ 无参（= `scope=all`，向后兼容）。
 * 旧签名 `clearCacheBytes()` 仍然可用 —— 无参即全清。
 */
export async function clearCacheBytes(
  opts: { ids?: number[]; scope?: 'all' | 'orphan' | 'stale' | 'failed'; olderThanDays?: number } = {},
): Promise<CacheClearResult> {
  // BUG-929：清理范围整体入 body。无参 = 空对象 = 后端按 `scope=all` 兼容处理，
  // 但绝不再把「清哪些字节」写进 URL。
  const body: Record<string, unknown> = {}
  if (opts.ids && opts.ids.length > 0) body.ids = opts.ids
  else if (opts.scope) body.scope = opts.scope
  if (opts.olderThanDays) body.olderThanDays = opts.olderThanDays
  return request('/api/cache/clear', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/**
 * DELETE /api/cache/items/:id — 清除**单个条目**已缓存的字节（记录保留，可重新缓存）。
 *
 * 语义与「删除条目」严格区分：清缓存后条目仍在库里（回「仅入库」浏览态），
 * 删除条目则连记录一起没了。后端对「没有字节可清」返回 422，前端据此给如实提示。
 */
export async function clearCacheItem(id: number): Promise<{ ok: boolean; freed: number }> {
  return request(`/api/cache/items/${id}`, { method: 'DELETE' })
}
// ── 受管根（管理多根，BUG-323 第三裁定：下载单根 / 管理多根） ──────────────
//
// 2026-10-16 用户裁定：「管理是管理,下载是下载。下载单根,管理多根（下载根为
// 默认主不可删除,可以设置切换主）」。Stage 1（引擎层 `/api/fs/roots*`）已落地，
// 这里是 Stage 2 的前端通道（BUG-323 复报 2026-10-19 补齐 UI）。

/** 一条受管根。下载根恒 `locked`（由 `download_dir` 派生，不可删）。 */
export type ManagedRoot = {
  path: string
  /** 主根 = 管理视图默认选中；切换主**不**决定下载落点、不重定向写入（R3′）。 */
  primary: boolean
  /** true = 下载根：不可删除（后端显式 422，不吞成幂等）。 */
  locked: boolean
}

/** GET /api/fs/roots — 受管根集合（下载根 + 用户根）。 */
export async function listManagedRoots(): Promise<ManagedRoot[]> {
  const r = await request<{ roots: ManagedRoot[] }>('/api/fs/roots')
  return r.roots ?? []
}

/** POST /api/fs/roots {path} — 新增受管根（目录不存在也接受：先登记再导入）。 */
export async function addManagedRoot(path: string): Promise<ManagedRoot[]> {
  const r = await request<{ roots: ManagedRoot[] }>('/api/fs/roots', {
    method: 'POST',
    body: JSON.stringify({ path }),
  })
  return r.roots ?? []
}

/** DELETE /api/fs/roots {path} — 删除受管根（下载根恒 422，显式拒绝）。 */
export async function removeManagedRoot(path: string): Promise<ManagedRoot[]> {
  const r = await request<{ roots: ManagedRoot[] }>('/api/fs/roots', {
    method: 'DELETE',
    body: JSON.stringify({ path }),
  })
  return r.roots ?? []
}

/** POST /api/fs/roots/primary {path} — 切换主根（只改管理视图默认选中）。 */
export async function setPrimaryManagedRoot(path: string): Promise<ManagedRoot[]> {
  const r = await request<{ roots: ManagedRoot[] }>('/api/fs/roots/primary', {
    method: 'POST',
    body: JSON.stringify({ path }),
  })
  return r.roots ?? []
}

// ===== 组件运行时设置（BUG-579 ELT-T06：GET/PUT /api/tools）=====

/** ffmpeg 能力探测快照（orig-tg `/api/tools`，S-F2：与实际生效命令行一致）。 */
export interface FfmpegProbeSnapshot {
  probe_ok: boolean
  probe_errors: string[]
  /** 可用硬解后端（下拉由此生成——探测不到的后端不出现）。 */
  hwaccels: string[]
  /** 探测到的 H.264 硬件编码器（hwencode 开关的生效前提）。 */
  hw_encoders: string[]
  /**
   * ffmpeg `-encoders` 实际支持的**全部视频编码器**（转码白名单与之一取交集，
   * 才能避免出现「界面列出但本地 ffmpeg 没有」导致运行时才报错的编码器）。
   */
  encoders: string[]
  /** 实际生效配置的一行摘要。 */
  effective: string
  active_hwaccel: string | null
  active_device: string | null
  active_hw_encoder: string | null
}

/** ffmpeg 带来源解析（§3.4.1 四态；manual_fallback 必须展示）。 */
export interface FfmpegResolvedTool {
  path: string
  source: 'manual' | 'managed' | 'system'
  manual_fallback: boolean
}

export interface TgTools {
  ffmpeg: {
    enabled: boolean
    hwaccel: string
    hwaccel_device: string | null
    hwencode: boolean
    /**
     * BUG-714：三态真源。`auto`（缺键时的默认）＝ 本机有**实测跑得通**的
     * H.264 硬编就用，全都不行才回退 libx264。`hwencode` 布尔只是 `on`/`off`
     * 的投影，用它当唯一判据会把 `auto` 误显示成「关」。
     */
    hwencode_mode?: 'auto' | 'on' | 'off'
    proxy_max_bytes: number
    manual_path: string | null
    resolved: FfmpegResolvedTool | null
    /**
     * ffmpeg 版本（`ffmpeg -version` 首行的版本串，如 `9.0.2-full_build`）。
     * 解析不到可执行文件时为 `null` —— 插件页据此显示「已就绪 vX.Y / 未找到」（BUG-754）。
     */
    version: string | null
    probe: FfmpegProbeSnapshot
  }
  ytdlp: {
    enabled: boolean
    path: string | null
    /**
     * BUG-562：三档解析链结果（manual/managed/system，含 manual_fallback 标记）。
     * `null` = 三档都未命中（未安装）⇒ 设置卡如实显示「未安装」，不显示可用。
     */
    resolved: FfmpegResolvedTool | null
    /** `yt-dlp --version` 实测版本；未安装/探测失败为 null。 */
    version: string | null
  }
}

/** ffmpeg 设置补丁（键值可选；未提的键不动）。 */
export type FfmpegSettingsPatch = Partial<{
  enabled: boolean
  path: string | null
  hwaccel: string
  hwaccel_device: string | null
  hwencode: boolean
  proxy_max_bytes: number
}>

/**
 * BUG-1112：`/api/tools` 的 ffmpeg 能力探测每次要跑 `ffmpeg -hwaccels/-encoders` +
 * `nvidia-smi`/WMI，**3–8 秒**（后端 routes.rs::probe_shared 注释实测）。
 * 调试面板 `PlayerDebugOverlay` 每次挂载都调 fetchTgTools —— 用户快速反复开关
 * 调试（真机日志 13 次 toggle / 3 秒）就打出探测风暴，渲染进程卡死 → OOM。
 * 后端只有并发 single-flight、**刻意不做跨请求缓存**（保持"此刻如实"）。
 * 故在前端做会话内缓存：并发去重 + 成功结果复用；只有配置真被 PUT 改动时才失效/回填。
 */
let tgToolsCache: TgTools | null = null
let tgToolsInflight: Promise<TgTools> | null = null

/** GET /api/tools — 组件设置 + 能力探测快照（会话内缓存，配置变更失效）。 */
export function fetchTgTools(): Promise<TgTools> {
  if (tgToolsCache) return Promise.resolve(tgToolsCache)
  if (tgToolsInflight) return tgToolsInflight
  const run = request<TgTools>('/api/tools')
    .then((v) => {
      tgToolsCache = v
      return v
    })
    .finally(() => {
      tgToolsInflight = null
    })
  tgToolsInflight = run
  return run
}

/** PUT /api/tools/ffmpeg — 写设置并失效重探（不重启进程即生效）。 */
export function putFfmpegSettings(patch: FfmpegSettingsPatch): Promise<TgTools> {
  return request<TgTools>('/api/tools/ffmpeg', {
    method: 'PUT',
    body: JSON.stringify(patch),
  }).then((v) => {
    // PUT 返回的就是重探后的最新快照，直接回填缓存（配置的唯一失效口）。
    tgToolsCache = v
    return v
  })
}

/** PUT /api/tools/ytdlp — 写 yt-dlp 登记（未接入下载流程，ELT-T08）。 */
export function putYtdlpSettings(patch: {
  enabled?: boolean
  path?: string | null
}): Promise<TgTools['ytdlp']> {
  return request<TgTools['ytdlp']>('/api/tools/ytdlp', {
    method: 'PUT',
    body: JSON.stringify(patch),
  }).then((v) => {
    if (tgToolsCache) tgToolsCache = { ...tgToolsCache, ytdlp: v }
    return v
  })
}

/**
 * 仅测试/诊断用：清空 tools 缓存（例如外部改了 ffmpeg 二进制后强制重探）。
 * 正常路径不需要——配置变更都走上面的 PUT，会自动回填。
 */
export function invalidateTgToolsCache(): void {
  tgToolsCache = null
  tgToolsInflight = null
}

/** 受管安装状态（BUG-581）：点击安装→自动下载的轮询态。 */
export interface ToolInstallState {
  id: string
  status: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'error'
  downloaded: number
  total: number
  error: string | null
}

/** GET /api/tools/:id/install — 轮询安装态。 */
export function getToolInstall(id: string): Promise<ToolInstallState> {
  return request<ToolInstallState>(`/api/tools/${id}/install`)
}

/** POST /api/tools/:id/install — 触发受管安装（下载+落位）。 */
export function startToolInstall(id: string): Promise<ToolInstallState> {
  return request<ToolInstallState>(`/api/tools/${id}/install`, { method: 'POST' })
}

/** BUG-1310: Pre-ingest media probe. Uses daemon request kernel so the endpoint is
 * available even when the TG plugin port has drifted; no private fetch implementation. */
export async function probeTgHit(chatId: number, messageId: number, budgetBytes?: number) {
  const daemon = await import('./daemon')
  return daemon.request<import('../types').TgMediaProbeResult>('/api/tg/monitor/probe', {
    method: 'POST',
    body: JSON.stringify({ chatId, messageId, budgetBytes }),
  })
}

export async function probeTgHitCancel(chatId: number, messageId: number) {
  const daemon = await import('./daemon')
  const path = '/api/tg/monitor/probe/cancel'
  return daemon.request<{ chatId: number; messageId: number; cancelled: boolean }>(path, {
    method: 'POST',
    body: JSON.stringify({ chatId, messageId }),
  })
}
