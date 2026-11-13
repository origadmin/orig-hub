/**
 * **全局唯一更新循环**（BUG-973；裁定来源见 `docs/rules/code-constraints.md` §D1/§D2）。
 *
 * ## 为什么必须是唯一一个
 *
 * §D1 原文：「轮询三律：有活才轮（终态即停）；等值短路；失败退避。频率上限 5s，
 * 且**同一数据只允许一个轮询源**」。§D2：「进度变化零派生请求 —— 轮询周期内只允许
 * 轮询本身的请求」。
 *
 * 在这之前的现实是每个面板各起一个 `window.setInterval`：转码页 1.5s × **两个**请求
 * （jobs + queue）、剧集详情 5s、插件导航 30s、TG 定位轮询……同一个窗口里同时存在
 * 六七个定时器，谁的间隔谁说了算，既无频率下限也无「有活才轮」，更没有任何机制
 * 阻止「同一份数据被两条链各拉一遍」（BUG-349 已经为同一形态付过一次代价）。
 *
 * 本模块把「更新循环」这件事收敛成**一个**：全应用只有这里持有 `setInterval`，
 * 所有数据轮询都是注册到这条心跳上的**具名 lane**。于是三件事从构造上成立 ——
 *
 * 1. 定时器数量恒为 1（`window.__origPoller.heartbeat === true` 可验）；
 * 2. 同一 `key` 只能有一条 lane（重复注册即使不崩，也会被记录成 violation 并让
 *    `verify_polling_singleton.cjs` 判红）；
 * 3. `intervalMs` 被硬下限钳到 5000（§D1 上限频率），想快也快不了 —— 进度观感由
 *    `Progress smoothMs≈轮询周期` 做视觉补偿，不由缩短间隔换。
 *
 * ## lane 的契约
 *
 * - `key`：数据身份，不是组件身份（`transcode-jobs`、`series-cache-tasks`…）；
 * - `intervalMs`：期望周期（会被 `MIN_INTERVAL_MS` 抬高）；
 * - `gate()`：**有活才轮**的唯一判据。返回 false 时本拍零请求，且不算「跑过」；
 * - `tick()`：取数 + 落地。抛错由本模块退避（×2 至 60s），成功后复位。
 *
 * 播放器自身的渲染节拍（`VideoPlayer` / `Deck` 的 `timeupdate` 级定时器）、
 * trace 心跳与解码健康采样**不是**数据更新循环，保留各自的定时器并在门禁白名单登记。
 */

/** §D1 频率上限：任何数据轮询最快 5s 一拍。 */
export const MIN_INTERVAL_MS = 5000

/**
 * 心跳节拍。lane 的到期判断以它为粒度 —— 500ms 足够让 5s 的 lane 误差 ≤0.5s，
 * 又不至于让空闲窗口每秒醒 10 次（心跳本身不发请求）。
 */
const HEARTBEAT_MS = 500

/** 失败退避上限（§D1「失败退避」，与 SSE 总线的 60s 上限同量级）。 */
const MAX_BACKOFF_MS = 60_000

export interface PollLane {
  /** 数据身份（唯一）。同一 key 重复注册 = 两个轮询源，属缺陷。 */
  key: string
  /**
   * 期望周期；低于 `MIN_INTERVAL_MS` 会被抬到下限。
   *
   * 允许传函数 = **按当前活态分档**（例：有任务在跑 5s / 空闲 30s 兜底）。
   * 分档必须在 lane 内部表达，不允许注册第二条 lane —— 那是两个轮询源。
   */
  intervalMs: number | (() => number)
  /** 有活才轮：返回 false 时本拍不发请求（终态即停的唯一实现位）。 */
  gate?: () => boolean
  /** 取数 + 落地。抛错触发本 lane 的指数退避。 */
  tick: () => Promise<void> | void
}

interface LaneState {
  lane: PollLane
  /** 本拍生效的周期（已钳下限；诊断快照读它）。 */
  periodMs: number
  /** 当前退避值（0 = 正常）。 */
  backoffMs: number
  /** 上一次真正执行 tick 的时刻（0 = 从未）。 */
  lastRunAt: number
  /** 防重入：tick 未返回前不再启动下一拍。 */
  running: boolean
}

/** 解析 lane 的有效周期（下限钳制 + 整数化）。 */
function resolvePeriod(lane: PollLane, prev: number): number {
  const raw = typeof lane.intervalMs === 'function' ? lane.intervalMs() : lane.intervalMs
  const n = Number.isFinite(raw) ? Math.floor(raw as number) : prev
  return Math.max(MIN_INTERVAL_MS, n)
}

interface PollerState {
  lanes: Map<string, LaneState>
  timer: number | undefined
  /** 重复 key 注册记录（只增不减，供门禁/诊断读取）。 */
  violations: string[]
  /** 心跳计数（诊断用：稳态下应缓慢增长，请求数另计）。 */
  beats: number
}

let state: PollerState | null = null

function ensureState(): PollerState {
  if (!state) {
    state = { lanes: new Map(), timer: undefined, violations: [], beats: 0 }
    /*
     * 诊断出口：验收脚本（CDP）与「全局只有一个更新循环」的断言都读它。
     * 只读快照，不含任何可变引用 —— 外部拿不到 lane 的 `tick`，改不了数据链。
     */
    ;(window as unknown as { __origPoller?: unknown }).__origPoller = {
      get heartbeat() {
        return state?.timer !== undefined
      },
      get beats() {
        return state?.beats ?? 0
      },
      get lanes() {
        return [...(state?.lanes.values() ?? [])].map((l) => ({
          key: l.lane.key,
          periodMs: l.periodMs,
          backoffMs: l.backoffMs,
          lastRunAt: l.lastRunAt,
        }))
      },
      get violations() {
        return [...(state?.violations ?? [])]
      },
    }
  }
  return state
}

function beat(s: PollerState) {
  s.beats += 1
  const now = Date.now()
  for (const st of s.lanes.values()) {
    if (st.running) continue
    st.periodMs = resolvePeriod(st.lane, st.periodMs)
    const wait = st.periodMs + st.backoffMs
    if (st.lastRunAt !== 0 && now - st.lastRunAt < wait) continue
    if (st.lane.gate && !st.lane.gate()) continue
    st.running = true
    st.lastRunAt = now
    // 每条 lane 独立结算：一条失败不拖累其它数据源。
    void Promise.resolve()
      .then(() => st.lane.tick())
      .then(() => {
        st.backoffMs = 0
      })
      .catch(() => {
        st.backoffMs = Math.min(
          st.backoffMs === 0 ? st.periodMs : st.backoffMs * 2,
          MAX_BACKOFF_MS,
        )
      })
      .finally(() => {
        st.running = false
      })
  }
}

function startHeartbeat(s: PollerState) {
  if (s.timer !== undefined) return
  s.timer = window.setInterval(() => beat(s), HEARTBEAT_MS)
}

function stopHeartbeat(s: PollerState) {
  if (s.timer === undefined) return
  window.clearInterval(s.timer)
  s.timer = undefined
}

/**
 * 注册一条数据轮询 lane。返回注销函数（组件卸载时调用）。
 *
 * 同 key 再次注册：**不让它静默共存** —— 记 violation（门禁据此判红）并顶掉旧 lane
 * （避免 HMR / StrictMode 下把界面卡死）。这是「错误状态不可表达」在本模块的落点：
 * 两份轮询不可能同时活着，也不可能无声无息。
 */
export function addPollLane(lane: PollLane): () => void {
  const s = ensureState()
  if (s.lanes.has(lane.key)) {
    const msg = `duplicate poll lane: ${lane.key}`
    s.violations.push(msg)
    console.error(`[poller] ${msg}（同一数据只允许一个轮询源，§D1）`)
  }
  s.lanes.set(lane.key, {
    lane,
    periodMs: resolvePeriod(lane, MIN_INTERVAL_MS),
    backoffMs: 0,
    lastRunAt: 0,
    running: false,
  })
  startHeartbeat(s)
  return () => {
    // 只删自己那条：若已被同 key 的新 lane 顶掉，删的是别人的 —— 用对象身份判断。
    const cur = s.lanes.get(lane.key)
    if (cur && cur.lane === lane) s.lanes.delete(lane.key)
    if (s.lanes.size === 0) stopHeartbeat(s)
  }
}

/**
 * 立刻执行一次某条 lane（用户动作后的即时刷新：入队、取消、清空等离散事件）。
 *
 * 这是 §D2 允许的「离散事件触发」——不由进度变化触发，也不绕过退避：
 * 它走 `tick` 本身，不额外造新请求。
 */
export async function runPollLaneNow(key: string): Promise<void> {
  const st = ensureState().lanes.get(key)
  if (!st || st.running) return
  st.running = true
  st.lastRunAt = Date.now()
  try {
    await st.lane.tick()
    st.backoffMs = 0
  } catch {
    st.backoffMs = Math.min(
      st.backoffMs === 0 ? st.periodMs : st.backoffMs * 2,
      MAX_BACKOFF_MS,
    )
  } finally {
    st.running = false
  }
}
