/**
 * 运行期面包屑 + 崩溃留痕（BUG-627）。
 *
 * ## 为什么需要它
 *
 * 2026-10-31 用户报「之前 APP 播放视频应用直接崩溃了」。取证下来**没有任何可查痕迹**：
 * `%LOCALAPPDATA%\CrashDumps` 无 dmp、Windows 应用日志无 Application Error、
 * `orig-tg.log` / `orig-daemon.log` 里也没有对应的 panic 或退出行。
 * 于是「崩在哪一集、卡在哪一步」无从回答 —— 用户原话：
 * 「如果没有添加BUG, 加对应日志, 要求这种情况下可以读取日志找到原因」。
 *
 * ## 机制（为什么不是简单的 console.log）
 *
 * 崩溃可能发生在 **WebView2 渲染进程被硬杀** 的瞬间：进程内任何「事后写日志」都
 * 来不及执行，`console.*` 也只活在 DevTools 里。所以采用两道互补的痕迹：
 *
 * 1. **面包屑环形缓冲**（localStorage，同步写）—— 每个关键动作（开始播放 / 换源 /
 *    seek / 卡顿 / 解码失败 / 提前 ended / 致命错误）落一条带时间戳的记录。
 *    localStorage 由浏览器进程落盘，渲染进程被 kill 也不丢。
 * 2. **心跳 + 会话标记**（last-will）—— 2 秒一次心跳，干净退出时标记 `clean`。
 *    下次启动若读到 `clean === false`，说明上次是**非正常结束**：把上一条会话的
 *    最后若干条面包屑连同「异常结束」事件一起补写进日志文件。
 *
 * 落盘走壳侧命令 `append_client_log`（`%APPDATA%\com.origadmin.orighub\logs\shell-client.log`）；
 * 网页调试模式没有 IPC，就只留在 localStorage（`window.__orighubTrace()` 可导出，
 * 不假装写成功）。
 */

import { isTauri } from './env'

/** 环形缓冲上限：够还原一次崩溃前的动作序列，又不至于撑爆 localStorage（5MB 配额）。 */
const MAX_ENTRIES = 240
const BUFFER_KEY = 'orighub.trace.v1'
/** BUG-1277：崩溃安全的「最后一条」键——每条 trace 只同步写这一条，O(1)。 */
const LAST_KEY = 'orighub.trace.last.v1'
const SESSION_KEY = 'orighub.session.v1'
const HEARTBEAT_MS = 2000
const FLUSH_DEBOUNCE_MS = 1200
/**
 * BUG-1277：整环持久化节流。
 *
 * 旧实现每条 trace 都 `getItem` + `JSON.parse` + `JSON.stringify` + `setItem`
 * 整个环形缓冲（240 条 × 单条上限 4096 字 ≈ 1MB）。localStorage 是**同步** API，
 * WebView2 落盘时直接堵主线程 —— 用户报「点调试 ICON 卡 5 秒」正是这条：
 * 调试按钮唯一副作用是 `trace('debug.toggle')`，一次就够卡住一帧以上。
 * 现在热路径只剩「数组 push + 写一条小 JSON」，整环退到节流 + 退出时补写。
 */
const PERSIST_DEBOUNCE_MS = 2000
/** BUG-1207: 单条面包屑 data 序列化后的硬上限，防止任何大对象/递归串撑爆缓冲。 */
const MAX_LINE_CHARS = 4096

export interface TraceEntry {
  /** 毫秒时间戳（本地时钟，写入日志时附 ISO 串便于人读）。 */
  t: number
  ev: string
  data?: Record<string, unknown>
  /** 会话 id：区分「这条是上次崩溃会话留下的」还是「本次」。 */
  sid: string
}

interface Session {
  sid: string
  startedAt: number
  lastBeat: number
  clean: boolean
}

let sid = ''
let pending: TraceEntry[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null
let initialized = false
/**
 * BUG-1277：环形缓冲的**内存真源**。旧实现每次都从 localStorage 反序列化，
 * 等于把「读日志」的成本摊到每一次写日志上。现在只在这里维护，落盘是派生动作。
 */
let memBuf: TraceEntry[] | null = null

function randomSid(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 配额满 / 隐私模式：面包屑是诊断设施，绝不能反过来打断主流程 */
  }
}

function readBuffer(): TraceEntry[] {
  const buf = readJSON<TraceEntry[]>(BUFFER_KEY)
  return Array.isArray(buf) ? buf : []
}

/** 内存环形缓冲（首次访问时从 localStorage 冷启动一次，此后零反序列化）。 */
function buffer(): TraceEntry[] {
  if (memBuf === null) memBuf = readBuffer().slice(-MAX_ENTRIES)
  return memBuf
}

/** 追加一条面包屑（热路径 O(1)：只同步落「最后一条」，整环走节流）。 */
export function trace(ev: string, data?: Record<string, unknown>): void {
  if (!sid) {
    sid = readJSON<Session>(SESSION_KEY)?.sid || randomSid()
  }
  const entry: TraceEntry = { t: Date.now(), ev, data, sid }
  const buf = buffer()
  buf.push(entry)
  if (buf.length > MAX_ENTRIES) buf.splice(0, buf.length - MAX_ENTRIES)
  /*
   * BUG-1277 崩溃安全：崩溃可能发生在**下一条** trace 之前，所以「最后一条」必须
   * 同步落盘；但只有这一条，体积是百字节级，不再重写整个环形缓冲。
   */
  writeJSON(LAST_KEY, entry)
  // 内存队列用于落盘（与 localStorage 环形缓冲解耦：落盘可能失败，不影响本地痕迹）
  pending.push(entry)
  if (pending.length > MAX_ENTRIES) pending = pending.slice(-MAX_ENTRIES)
  schedulePersist()
  scheduleFlush()
}

/** 整环持久化（节流）：崩溃丢失上限 = 一个节流窗口内的尾部条目，末条始终在盘上。 */
function schedulePersist(): void {
  if (persistTimer != null) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    writeJSON(BUFFER_KEY, buffer())
  }, PERSIST_DEBOUNCE_MS)
}

/** 立即把整环落盘（退出 / 可见性切换时调用，避免节流窗口内的尾部丢失）。 */
function persistNow(): void {
  if (persistTimer != null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  writeJSON(BUFFER_KEY, buffer())
}

function scheduleFlush(): void {
  if (flushTimer != null) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flush()
  }, FLUSH_DEBOUNCE_MS)
}

function fmt(entry: TraceEntry): string {
  const iso = new Date(entry.t).toISOString()
  let tail = ''
  if (entry.data) {
    try {
      const json = JSON.stringify(entry.data)
      // BUG-1207: 递归套娃的放大器——嵌套的 lastEvents 每被 stringify 一次就翻一倍，
      // 实测单行涨到 1.48MB。硬封顶，超长只保留前缀 + 明确截断标记，保证诊断仍可读。
      tail = ' ' + (json.length > MAX_LINE_CHARS
        ? json.slice(0, MAX_LINE_CHARS) + '…[truncated:BUG-1207]'
        : json)
    } catch {
      tail = ' <unserializable>'
    }
  }
  return `${iso} [${entry.sid}] ${entry.ev}${tail}`
}

/**
 * 把内存队列写进壳侧日志文件。
 *
 * 失败**必须**保留队列（不丢证据）：网络/IPC 抖动不该把崩溃前的记录一起吞掉。
 */
export async function flush(): Promise<void> {
  if (pending.length === 0) return
  if (!isTauri()) return
  const batch = pending.slice()
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('append_client_log', { lines: batch.map(fmt) })
    // 成功后按条数裁剪（期间可能有新条目追加，不能整清）
    pending = pending.slice(batch.length)
  } catch {
    /* 保留 pending，下一次 flush 重试 */
  }
}

/**
 * 初始化（幂等）：装全局错误钩子、记录会话开始、检测上次异常结束、起心跳。
 *
 * 上次会话 `clean === false` ⇒ 补一条 `session.abnormal-end`，把上一条会话的
 * 最后 40 条面包屑一并写进本次的队列（先落盘再继续），这是「读日志找原因」的入口。
 */
export function initAppTrace(): void {
  if (initialized) return
  initialized = true

  const prev = readJSON<Session>(SESSION_KEY)
  const session: Session = {
    sid: randomSid(),
    startedAt: Date.now(),
    lastBeat: Date.now(),
    clean: false,
  }
  sid = session.sid
  writeJSON(SESSION_KEY, session)

  if (prev && !prev.clean) {
    // BUG-1207: 必须排除 session.abnormal-end 自身。它写入时 sid 已是「新会话」，
    // 下次异常结束 `filter(e.sid === prev.sid)` 会把它重新读进 lastEvents，逐层
    // 递归套娃（实测 132 条、单行 1.48MB、累计 12.36MB → 渲染进程 OOM/卡死）。
    // 元事件只服务于「为什么异常」，不是崩溃前的动作面包屑，禁止自我重放。
    const tail = readBuffer()
      .filter((e) => e.sid === prev.sid && e.ev !== 'session.abnormal-end')
      .slice(-40)
      .map(fmt)
    trace('session.abnormal-end', {
      prevSid: prev.sid,
      startedAt: new Date(prev.startedAt).toISOString(),
      lastBeat: new Date(prev.lastBeat).toISOString(),
      // 距上次心跳的静默时长：正常关闭/崩溃/被杀都能从这一条读出来
      silentMs: prev.lastBeat - prev.startedAt,
      lastEvents: tail,
    })
  }
  trace('session.start', { url: location.href, ua: navigator.userAgent })

  // 未捕获异常 / 未处理的 Promise 拒绝 —— React 边界之外的最后一层
  window.addEventListener('error', (e) => {
    trace('window.error', {
      message: e.message,
      source: (e.filename || '').split('/').slice(-1)[0],
      line: e.lineno,
      col: e.colno,
      // 资源加载失败（img/video 的 error 不冒泡到这里，但 <script>/<img> 会）
      tag: (e.target as HTMLElement | null)?.tagName ?? null,
    })
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason
    trace('window.unhandledrejection', {
      message: r instanceof Error ? r.message : String(r).slice(0, 300),
      stack: r instanceof Error ? (r.stack || '').split('\n').slice(0, 4).join(' | ') : undefined,
    })
  })

  // 心跳：崩溃时 lastBeat 就是「最后一次还活着」的时间点
  const beat = setInterval(() => {
    session.lastBeat = Date.now()
    writeJSON(SESSION_KEY, session)
  }, HEARTBEAT_MS)
  // 后台标签页不跑定时器，切前台补一次，避免心跳误解
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      session.lastBeat = Date.now()
      writeJSON(SESSION_KEY, session)
    }
    trace('visibility', { hidden: document.hidden })
    persistNow()
    void flush()
  })

  // 干净退出标记：只有走到这里才算「正常结束」，否则下次启动会报异常结束
  const markClean = () => {
    session.clean = true
    session.lastBeat = Date.now()
    writeJSON(SESSION_KEY, session)
    clearInterval(beat)
    persistNow()
    void flush()
  }
  window.addEventListener('pagehide', markClean)
  window.addEventListener('beforeunload', markClean)

  // 网页调试模式：把缓冲导出到 console（`__orighubTrace()`），别让人以为能落盘
  ;(window as unknown as Record<string, unknown>).__orighubTrace = () => buffer().map(fmt)
  ;(window as unknown as Record<string, unknown>).__orighubTraceFlush = flush
}

/** 供诊断面板/验收脚本读取当前缓冲（不写盘）。 */
export function traceDump(): string[] {
  return buffer().map(fmt)
}
