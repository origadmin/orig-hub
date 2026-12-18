import type {
  AddDownloadRequest,
  DownloadStatus,
  DownloadStatusValue,
  NetworkInterface,
} from '../types'
import { cacheKey, invalidateCache } from '../lib/fetchCache'

/** orig-daemon 起始端口（与 Rust 侧 DAEMON_PORT 一致；仅作**初值**） */
export const DAEMON_PORT = 19786

/**
 * daemon **实际**端口的初值。
 *
 * 为什么不再是常量（BUG-178）：daemon 落在 Windows 动态保留区时会自己顺延端口，
 * 硬编码 9876 就会连到一个不存在（或属于别人）的服务上。真源只有两个 ——
 * 桌面壳给的 `daemon_status().port`，或 daemon 自己回的 `/api/config` 的 `port`；
 * 这里的值只是首次请求之前的占位，随后立即被真源覆盖。
 */
const remoteDaemonUrl = (import.meta.env.VITE_DAEMON_URL as string | undefined)
  ?.trim()
  .replace(/\/+$/, '')

let daemonPort = Number(import.meta.env.VITE_DAEMON_PORT ?? DAEMON_PORT)

/** 用真源端口覆盖初值（桌面壳 / `/api/config` 各调一次，幂等） */
export function setDaemonPort(port: number) {
  if (Number.isFinite(port) && port > 0 && port !== daemonPort) daemonPort = port
}

/** daemon 基址（**每次现算**）。
 * - 设了 `VITE_DAEMON_URL` → 指向远程守护进程（容器/另一台机器），即远程管理模式。
 * - 否则回退桌面端 `http://127.0.0.1:<port>`。 */
export function daemonBase(): string {
  if (remoteDaemonUrl) return remoteDaemonUrl
  return `http://127.0.0.1:${daemonPort}`
}

/**
 * 端口自愈：当初始端口打不通时，从本地候选里把**真实**端口找回来（BUG-616）。
 *
 * 为什么必需：daemon 在 Windows 上端口被占时会顺延（BUG-178），而本轮实测到的
 * 真实事故是「旧实例仍占 19786、新实例漂到 19788、壳与前端钉 19786」⇒ 前端连到
 * 一个 `/health` 回 200 但 `/api/config` 零字节断连的僵尸，整块界面一半死。
 * 引擎侧已改成「拒绝漂移」（`main.rs::bind_with_fallback`），但**存量部署**与
 * 「壳没跟上」的情形仍需前端自己找得回来。
 *
 * 探活用 `/health`（BUG-1062）：本函数由 `request()` 的 catch 在**每一次**网络失败时
 * 触发，旧实现拿 `/api/config` 做 5 端口探活 ⇒ 一次失败就等于 5 次 config 请求，
 * 失败越密 config 请求越猛（实测 25 次/60s），把「配置只读一次 + 变更走事件」
 * 的 BUG-985 契约直接打穿。现在广撒网阶段只用轻量的 `/health`：它同样受 CORS/连通性
 * 约束，所以非白名单源或断网时**一次 config 都不发**；只有某个端口 /health 通过，
 * 才对它发**唯一一次** `/api/config` 读权威端口 + 排除僵尸（见下）。
 *
 * 僵尸判据仍在（BUG-616）：僵尸实例恰恰是「/health 200、/api/config 挂」，所以
 * /health 只是**候选筛选**，最终仍须那一次 `/api/config` 证明这个端口上的实例真的
 * 能干活；config 失败则继续下一个候选，绝不把僵尸当活端口。
 *
 * 单飞 + 冷却：失败时会被很多调用方同时触发，绝不允许多路并发探测。
 */
const PORT_SCAN_OFFSETS = [0, 1, 2, 3, 4] as const
const PORT_SCAN_COOLDOWN_MS = 5000
let portScanInFlight: Promise<boolean> | null = null
let portScanAt = 0

export function discoverDaemonPort(): Promise<boolean> {
  if (remoteDaemonUrl) return Promise.resolve(false)
  if (portScanInFlight) return portScanInFlight
  const now = Date.now()
  if (now - portScanAt < PORT_SCAN_COOLDOWN_MS) return Promise.resolve(false)
  portScanAt = now
  portScanInFlight = (async () => {
    for (const off of PORT_SCAN_OFFSETS) {
      const p = DAEMON_PORT + off
      try {
        // 广撒网只用 /health：网络失败（尤其 CORS）时这里同样失败 ⇒ 零 config 请求。
        const probe = await fetch(`http://127.0.0.1:${p}/health`, {
          signal: AbortSignal.timeout(1500),
        })
        if (!probe.ok) continue
        const hb = (await probe.json()) as { status?: string }
        if (hb.status !== 'ok') continue
        // 该端口 /health 通过 ⇒ 只对它发一次 /api/config：读权威端口 + 排除僵尸
        // （BUG-616：/health 200 但 config 挂的假活实例不能当真端口）。
        const r = await fetch(`http://127.0.0.1:${p}/api/config`, {
          signal: AbortSignal.timeout(1500),
        })
        if (!r.ok) continue
        const cfg = (await r.json()) as { port?: number }
        setDaemonPort(typeof cfg.port === 'number' ? cfg.port : p)
        return true
      } catch {
        /* 该候选不可用：继续下一个 */
      }
    }
    return false
  })().finally(() => {
    portScanInFlight = null
  })
  return portScanInFlight
}

/**
 * 把后端错误体变成**人话**（BUG-546）。
 *
 * 后端现在返回 `{error, upstreamStatus, detail, id, action}`，直接 `JSON.stringify`
 * 怼到界面上等于把内部结构当文案。这里只取用户能行动的三段，顺序即重要性。
 */
function humanizeErrorBody(body: string): string {
  if (!body) return ''
  try {
    const v = JSON.parse(body) as Record<string, unknown>
    const parts: string[] = []
    if (typeof v.error === 'string') parts.push(v.error)
    if (typeof v.upstreamStatus === 'number') parts.push(`upstream ${v.upstreamStatus}`)
    if (v.detail !== undefined) {
      parts.push(typeof v.detail === 'string' ? v.detail : JSON.stringify(v.detail))
    }
    return parts.join(' · ')
  } catch {
    return body
  }
}

/**
 * 路径段编码（BUG-929，用户裁定「禁止转码」）。
 *
 * `encodeURIComponent()` 是给 **query component** 用的：它把 RFC 3986 `pchar` 里
 * 明文合法的 `:` 也编成 `%3A`，于是内部 id `tg:264` 在 URL、日志、错误文案里
 * 变成与数据库/媒体库对不上的形态。这里只转义**会改变路径结构**的字符
 * （`/ ? # %`、空白与控制字符、非 ASCII），其余 pchar 一律保持字面量。
 *
 * 与 BUG-546 的 `displayUrl()` 区别：那是在错误文案里把 `%3A` 抹回 `:`，
 * 属于掩盖；这里根本不产生 `%3A`，因此也不需要任何展示层还原。
 * 该 helper 是全仓路径段的**唯一真源**，其它 api 模块一律 import 使用。
 */
export function pathSegment(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x21 || code > 0x7e || '/?#%'.includes(ch)) {
      out += encodeURIComponent(ch)
    } else {
      out += ch
    }
  }
  return out
}

/**
 * daemon 请求的**唯一实现**：所有 `/api/*` 模块都从这里派生 base / 端口自愈 /
 * 错误人话化，禁止再各自复制一份 `fetch`（`api/files.ts` 是遗留副本，新模块不跟）。
 * `api/share.ts` 以 `daemonRequest` 别名导入使用。
 */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Content-Type 只在**真有请求体**时设置（BUG-241，与 api/tg.ts、api/media.ts 同模式）：
  // 它是非 CORS 安全头，GET（/health、/api/config、/api/downloads…）带上会触发跨源
  // OPTIONS 预检。由 body 派生而非 method，未来调用方不可能写错。
  const url = `${daemonBase()}${path}`
  const method = (init?.method ?? 'GET').toUpperCase()
  let res: Response
  try {
    res = await fetch(url, {
      headers: init?.body != null ? { 'Content-Type': 'application/json' } : undefined,
      ...init,
    })
  } catch (e) {
    // BUG-487：网络层失败（daemon 未监听 / 连接被拒）没有状态码，必须自带端点，
    // 否则界面只剩一句 `Failed to fetch`。详见 `api/files.ts` 同处说明。
    const reason = e instanceof Error ? e.message : String(e)
    // BUG-616：连接层失败顺手做一次端口自愈（单飞 + 5s 冷却，不会形成探测风暴）。
    // 不在这里重放原请求 —— 各调用方自己的重试/退避链会打在新的 base 上。
    void discoverDaemonPort()
    throw new Error(`daemon 不可达（${reason}）[${method} ${url}]`)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    // BUG-487：错误必须带**端点**（method + 完整 URL）。只有 `404 Not Found` 时
    // 既不知是哪个服务（daemon 还是 orig-tg）、也不知哪条路由坏了 —— 用户原话
    // 「针对错误如何调试仍然一头雾水」。状态码仍在最前：调用方按 `/^4\d\d\b/`
    // 分流「业务拒绝 vs 后端不可达」的判据保持不变。
    const detail = humanizeErrorBody(body)
    const err = new Error(
      `${res.status} ${res.statusText}${detail ? `: ${detail}` : ''} [${method} ${url}]`,
    )
    // BUG-1099：状态码是结构化字段，不靠解析文案。调用方可能给错误串加前缀
    // （如「入库: 422 …」），正则读开头会把 422 判丢，退化成通用重试文案。
    ;(err as Error & { status?: number }).status = res.status
    throw err
  }
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

/** BUG-1099：从 daemon 请求错误里读结构化状态码；非 HTTP 错误返回 undefined。 */
export function httpStatusOf(e: unknown): number | undefined {
  if (!(e instanceof Error)) return undefined
  const status = (e as Error & { status?: unknown }).status
  return typeof status === 'number' ? status : undefined
}

/**
 * GET /api/downloads — **统一列表**（全来源快照 `{tasks, sources}`，BUG-392/564）。
 *
 * BUG-564：端点缺省 scope 已改为 `all`（`ActivityQuery::list_scope`），前端
 * **不再在 URL 上带 `?scope=all`** —— 默认值就该是默认值，不该由调用方重复声明。
 *
 * BUG-466：主列表此前误走 `/api/downloads/native`（引擎单源）——那个 native 端点
 * 是统一改造时自己造出来的分裂端点，既违反「下载只有一个列表接口」的裁定，又让
 * 引擎行与入库行分裂成两个来源。native 端点已删除；统一 `/api/downloads` 的
 * download 行现已携带引擎原生细节（`destPath`/`url`/`connections`…），这里只过滤
 * `kind === 'download'` 并映射回 `DownloadStatus`，**单一端点即完整真源**。
 */
export function toEngineStatus(t: ActivityTask): DownloadStatus {
  return {
    // 统一视图 id 形如 `dl:<uuid>`；引擎动作端点吃的是原生 id，故剥掉前缀。
    id: t.id.startsWith('dl:') ? t.id.slice(3) : t.id,
    url: t.url ?? '',
    filename: t.name,
    dest_path: t.destPath,
    total_size: t.totalSize ?? t.total,
    downloaded: t.downloaded ?? t.done,
    progress: t.progress,
    speed: t.speed ?? 0,
    status: t.status as DownloadStatusValue,
    error: t.error ?? undefined,
    eta: t.eta ?? 0,
    connections: t.connections ?? 0,
    added_at: t.addedAt ?? t.updated_at,
    // BUG-570：行底的「更新时间」读数两来源必须同列（TG 行有、引擎行没有 ⇒
    // 同一张列表两套读数集合）。统一视图每行都带 `updated_at`，这里透传。
    updated_at: t.updated_at ?? t.addedAt,
    time_taken: t.timeTaken ?? 0,
    avg_speed: t.avgSpeed ?? t.speed ?? 0,
    /**
     * BUG-566：传输控制动词必须透传。
     *
     * `DownloadItem.tsx` 的 pause/resume/cancel/retry 只认 `item.actions`
     * （契约：能力由后端 `actions_for` 唯一决定，UI 不许按 status 自己推）。
     * 上一轮 BUG-564 把引擎行从「原生端点直出」改成「统一快照 map(toEngineStatus)」
     * 时漏了这一个字段 ⇒ 四颗按钮全不渲染（用户「缺少正常下载重试,暂停开始」）。
     * SSE 差分路径同样走本函数，故一处补齐、首屏与实时两条通路同时恢复。
     */
    // BUG-711：把「完成时的指纹」透传到行上（`hash_sha256` 是 DownloadStatus 里
    // 既有的同一语义字段，SSE Completed 也写它）。缺省 = 未校验。
    hash_sha256: t.contentHash,
    actions: t.actions,
  }
}

export function listDownloads(): Promise<DownloadStatus[]> {
  return fetchDownloads().then((snap) =>
    snap.tasks.filter((t) => t.kind === 'download').map(toEngineStatus),
  )
}

/** GET /api/downloads/:id */
export function getDownload(id: string): Promise<DownloadStatus> {
  return request(`/api/downloads/${pathSegment(id)}`)
}

/** POST /api/downloads — 新增下载任务（返回 {id}，非完整状态） */
export function addDownload(req: AddDownloadRequest): Promise<{ id: string }> {
  return request('/api/downloads', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/**
 * BUG-1327：新建任务前预检目标路径。返回目标是否已存在、实际落点、以及
 * 不覆盖时将被改成的新名。与 add 共用同一套落点/改名规则。
 */
export interface PathProbeResult {
  exists: boolean
  resolved: string
  suggested?: string | null
}
export function probeDownloadPath(req: {
  filename: string
  output_path?: string
  classify?: boolean
}): Promise<PathProbeResult> {
  return request('/api/downloads/probe-path', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/**
 * POST /api/downloads/:id — 状态变更（BUG-929）。
 *
 * `action` 走 **JSON body**，不再挂 `?action=`：写操作已有请求体，把参数塞进 URL
 * 会让它进代理日志/缓存键，并使同一动词在 URL 与 body 两处表达。
 * id 走 [`pathSegment`]，`tg:264` 在 URL 里保持字面量，禁止再出现 `tg%3A264`。
 */
export function downloadAction(
  id: string,
  action: 'pause' | 'resume' | 'cancel',
): Promise<DownloadStatus> {
  return request(`/api/downloads/${pathSegment(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
}

/**
 * POST /api/downloads/:id/retry — 重试一条停住的行（interrupted | error | cancelled）。
 *
 * 与 pause/resume/cancel 分开成端点：那三个作用于内存活体，retry 作用于记录。
 * 响应里的 `resume: false` 是后端明说的「无真续传，整任务重跑」，前端据此
 * 把它讲成「重试」而不是「继续」。
 */
export function retryDownload(
  id: string,
): Promise<{ status: string; id: string; resume: boolean }> {
  return request(`/api/downloads/${pathSegment(id)}/retry`, {
    method: 'POST',
  })
}

/**
 * BUG-1325：POST /api/downloads/:id/redownload — 重新下载。
 *
 * 与 retry 正交：retry 复活同一任务、靠长度/身份票续传；redownload 作废旧字节与
 * 身份票、同 URL 从头重下（供损坏文件恢复）。响应 `resume:false` 明确「从头」。
 */
export function redownloadDownload(
  id: string,
): Promise<{ status: string; id: string; resume: boolean }> {
  return request(`/api/downloads/${pathSegment(id)}/redownload`, {
    method: 'POST',
  })
}

/** DELETE /api/downloads/:id — 删除任务（含磁盘文件？由 daemon 决定） */
export function removeDownload(id: string): Promise<void> {
  return request(`/api/downloads/${pathSegment(id)}`, {
    method: 'DELETE',
  })
}

/**
 * BUG-991 ② / BUG-992：只读加速点/能力端点（`GET /api/config/resolver`）。
 *
 * 前端零硬编码：加速源清单（`sources[]`）、全局开关（`enabled`）、探测超时都从
 * 这里取。插件供给源（BUG-988）接入后 `sources[].from` 出现 `plugin` 条目，
 * 前端按条目渲染、不写死来源。`healthy`/`reason` 让「取不到」与「没有」分开显示
 * （取不到 ≠ 没有）—— 不可达时 `healthy:null` 且带 `reason`，前端不得渲染成空列表。
 */
export interface ResolverSource {
  /** 稳定标识（= 加速前缀本身；`effective_mirror_source` 的 `accel_sources` 比对它）。 */
  id: string
  /** 展示名（界面文案真源，前端不自己写镜像站名）。 */
  label: string
  /** 加速前缀（改写直链时拼接在原直链前的根）。 */
  prefix: string
  /** 来源：`builtin` = 内置清单；`plugin` = CDN 加速插件供给（BUG-988）。 */
  from: 'builtin' | 'plugin'
  /** 供给插件 id（`from==='plugin'` 时非空；BUG-1134 S2a）。归属展示用，前端不硬编码插件名。 */
  pluginId?: string
  /** 健康度：`true` 可用 / `false` 不可用 / `null` 尚未探测或不可达（不得当 false 渲染）。 */
  healthy: boolean | null
  /** 不可用时原因（`healthy === false/ null` 时非空，直出界面，不编造）。 */
  reason: string | null
}

/** `GET /api/config/resolver` 出参（纯只读，无写）。 */
export interface ResolverView {
  /** 全局加速开关（弹窗「跟随全局」档位的真值来源）。 */
  enabled: boolean
  /** 探测超时（ms）：候选源小范围 Range 测速的上限。 */
  probe_timeout_ms: number
  /** 内置镜像前缀（与 `sources` 同源；前端优先消费结构化的 `sources`）。 */
  mirror_prefixes: string[]
  /** 加速源清单（结构化；前端按条目渲染，零硬编码）。 */
  sources: ResolverSource[]
}

/** GET /api/config/resolver — 只读加速点配置。 */
export function getResolverConfig(): Promise<ResolverView> {
  return request<ResolverView>('/api/config/resolver')
}

/** GET /api/interfaces — 网卡列表（{primary, secondaries}，均已含 enabled/weight） */export async function listInterfaces(): Promise<{
  primary: NetworkInterface
  secondaries: NetworkInterface[]
}> {
  const raw = await request<unknown>('/api/interfaces')
  if (Array.isArray(raw)) {
    // 兼容旧返回（数组）
    const arr = raw as NetworkInterface[]
    return {
      primary: arr[0],
      secondaries: arr.slice(1),
    }
  }
  return raw as { primary: NetworkInterface; secondaries: NetworkInterface[] }
}

/**
 * `/api/config.tgCredentialSource`：只含来源与掩码（BUG-1095 契约锁定）。
 * `updatedAt` 是后端下发的时间字符串（ISO/可读皆可），前端只用于展示。
 */
export interface TgCredentialView {
  source: 'user' | 'build' | 'bundled' | 'none'
  apiIdMasked?: string
  apiHashMasked?: string
  updatedAt?: string
}

/** daemon 配置（GET /api/config） */
export interface DaemonConfig {
  /** daemon 实际监听端口（可能与起始端口不同：保留区顺延，BUG-178）。真源。 */
  port?: number
  download_dir: string | null
  /**
   * **受管库根**（BUG-323）= `<生效下载路径>/library` —— **派生值，不可独立配置**。
   *
   * 用户裁定：「库根跟下载走，所有文件不允许脱离下载路径，下载路径是所有权限的限制路径」。
   * 因此设置页只**展示**它，库根没有自己的写入口（`PUT /api/config/library` 恒 422）。
   */
  library_root: string
  /**
   * **生效下载路径** = 受管根 / 权限边界：配置的 `download_dir` → 否则内容默认根
   * （用户 2026-10-19 裁定「所有内容写 D 盘」⇒ Windows 恒 `D://OrigDown`）。
   * 设置页的「当前生效」直出它，前端不自己拼（拼出来必然与引擎漂移）。
   */
  effective_download_root: string
  /**
   * 手动下载**未配置** `download_dir` 时的实际默认根 = 内容默认根
   * （`orig_core::paths::default_download_dir()`）。前端用它作占位，不自己拼路径。
   */
  manual_download_root: string
  /**
   * **名义**系统默认下载目录（Windows = `C:\Users\<user>\Downloads）。
   * 用户 2026-10-19 裁定「~/Downloads是默认设置,但是不使用,改用加载配置的D盘设置」⇒
   * 它只是名义值，**不得当写点**；实际落点看 `manual_download_root` /
   * `effective_download_root`（C: 一律改道到 D 盘内容根）。
   */
  default_download_dir: string
  max_connections: number
  classify_enabled: boolean
  /** 扩展名（小写，无点）→ 分类目录名（已合并内置默认 + 用户自定义） */
  classify_rules: Record<string, string>
  /** 代理配置（BUG-876 起由 daemon 一次下发 HTTP + TG 两条通道的有效值与来源） */
  proxy: ProxyView
  /** 用户可增删的 WEB 访问源（BUG-1065）；内置默认源不在此列 */
  cors_origins?: string[]
  /** 内置 WEB 访问源基线（只读，BUG-1065） */
  default_cors_origins?: string[]
  /**
   * **插件清单**（BUG-358）—— `/api/config` 里**不再**出现 `tg_enabled` 这类把插件名
   * 写进契约的键。
   *
   * 用户裁定（2026-10-21，原话）：「"tg_enabled"这些都是什么？毫无共通性，最初定义就是
   * 以共通插件化来做…我把TG改成BB，这个还能用吗？插件是要即插即用的」。
   *
   * ⇒ 前端只按 `id` 取自己那一份（[`TG_PLUGIN_ID`]），**不认识的 id 直接跳过**；
   * 换插件（TG→BB）时前端零改动，只换 id 常量或按 id 匹配到的实现。
   */
  plugins?: DaemonPlugin[]
  /**
   * BUG-1095：Telegram 凭证**来源与掩码**，后端只在 `/api/config` 顶层下发这一份，
   * 只回来源 + 掩码，禁止完整 hash。前端不得自造第二个端点，也不得把预置冒充用户输入。
   *
   * TODO(backend-impl)：后端字段尚未挂载时保持缺省；UI 按 `source:'none'` 兼容降级，
   * 待 `GET /api/config` 带上该字段即自动生效，前端无需改动。
   */
  tgCredentialSource?: TgCredentialView
  /**
   * 插件注册表读/解析失败的原因（BUG-856）。`null`/缺省 = 正常（含尚未创建注册表）。
   *
   * 为什么必须在契约里：注册表坏了与「没装插件」在 `plugins[]` 里长得**一模一样**
   * （都是空数组），界面若只看数组就会把「读不出来」说成「插件不存在」——
   * 结论错了，用户也没有任何可追线索。
   */
  registryError?: string | null
  /**
   * 调试日志路径（BUG-243）：由 daemon 下发**绝对路径**，设置-关于页直接展示，
   * 用户出错时照路径就能翻到日志，不必先问「日志在哪」。前端不拼路径——
   * 拼接权在引擎（`state::log_dir()` 是唯一真源），否则两端各拼一套必然漂移。
   *  - `orig-tg.log`：orig-tg 子进程完整 stdout/stderr（启动失败原因在这里）；
   *  - `errors.log`：daemon 记录的核心错误（append-only，超 8 MiB 滚动一代）。
   */
  logs?: {
    dir: string
    orig_tg: string
    errors: string
  }
}

/**
 * 一个可选插件的运行态（`/api/config` 的 `plugins[]` 元素）。
 *
 * 字段与插件无关：新增插件（BB/其他）走同一形状，前端渲染逻辑不用改。
 */
export interface DaemonPlugin {
  /** 稳定标识（`tg` / `ffmpeg` / `ytdlp` …）—— 前端**唯一**的识别依据 */
  id: string
  /** 展示名（界面文案真源，前端不自己写「Telegram」） */
  label: string
  /**
   * 运行形态（interfaces.md §1.7）：`service` = 长驻服务（有启停/端口/健康）、
   * `binary` = 按任务调用的单体二进制（无端口无启停，`installed` 是它的可用性）。
   * 缺省 = `service`（兼容旧快照）。
   */
  kind?: 'service' | 'binary' | 'library' | 'script'
  /** 数据供给声明（§1.6），subset of {tasks, health, control} */
  provides?: string[]
  /** 是否来自 daemon 本地注册表（`.ohplug` 安装落地的插件，BUG-808/809）；`tg`/binary 等内置项无此字段 */
  registry?: boolean
  /** 插件代理出口支持度（BUG-907）：none=不需要(UI 隐藏) / optional=可选 / required=必需。
   *  wire 键为 camelCase（与 probeError / hasService / lastError 同族），
   *  不要写成 Rust 清单里的 snake_case `proxy_support` —— 那会让字段永远读不到。 */
  proxySupport?: 'none' | 'optional' | 'required'
  /** 用户是否开启（持久化在 daemon 配置里）。binary 型 = 「可用（已安装）」的如实值 */
  enabled: boolean
  /** 子服务是否实际在跑（daemon 探活）。binary 型不下发该字段 */
  running?: boolean
  /** 子服务实际监听端口（daemon 是唯一真源；可能被 env 迁移或保留区顺延）。binary 型无 */
  port?: number
  /** 最近一次拉起/自愈失败的原因（null = 最近一次成功） */
  lastError?: string | null
  /** binary 型：是否已在本机解析到可执行文件（三档来源探测，BUG-237 §3.4.1） */
  installed?: boolean
  /**
   * 声明式前端模板的描述符相对路径（BUG-848 §3.3/§3.4）。
   *
   * 有值 = 该插件自带一个页面：侧栏自动出现 `plugin:<id>` 一项，页面由宿主
   * `TemplateRenderer` 按 `/api/plugins/:id/ui` 返回的 JSON 渲染。
   * **没有值的插件不会产生导航位**（不是「有个空页」）。
   */
  ui?: string
  /** service 型：是否声明了数据服务地址（有值即可生成侧栏入口，即使无声明式 ui） */
  hasService?: boolean
  /** binary 型：解析来源档 `manual`（env 指定）/ `managed`（应用内 bin）/ `path`（系统 PATH） */
  source?: 'manual' | 'managed' | 'path' | null
  /** binary 型：`--version` 首行 */
  version?: string | null
  /**
   * binary 型：**探测失败的原因**（BUG-652）。
   *
   * 与上面的 `lastError`（服务型插件的拉起/自愈失败）是两件事，故意不用同一个字段：
   * 二进制的失败是「这个 exe 跑不起来」，服务型的失败是「这个进程挂了」。
   * 有这个字段，设置页才能把 `0xc0000142` 这类真实原因显示出来，
   * 而不是只给一个 `version: null` + 红点。
   */
  probeError?: string | null
  /** binary 型：解析到的可执行文件绝对路径 */
  path?: string | null
  /**
   * 链路健康 + 自愈历史（BUG-351）：`restarts`/`lastRestartAt` 让界面能如实说
   * 「最近重启过 N 次」—— 只有瞬时 `running` 时，「系统每 5 分钟重启一次」
   * 完全不可见（重启窗口仅几百 ms），关于页因此恒绿。
   */
  health?: {
    linkDown: boolean
    downStreak: number
    confirmsRequired: number
    restarts: number
    lastRestartAt: number | null
    reason: string | null
  } | null
}

/** TG 插件的 id —— 前端唯一允许出现 `tg` 字面量的地方（换插件只改这里）。 */
export const TG_PLUGIN_ID = 'tg'

/** 从 `/api/config` 的 `plugins[]` 里按 id 取一个；没有就返回 `undefined`。 */
export function findPlugin(
  cfg: { plugins?: DaemonPlugin[] } | null | undefined,
  id: string = TG_PLUGIN_ID,
): DaemonPlugin | undefined {
  return cfg?.plugins?.find((p) => p.id === id)
}

/**
 * BUG-935 第五次裁定：**顶层全局 / 独立互斥排他**。
 * - global：一份地址 + 一个总开关统一接管全部通道，禁止各通道单独配置；
 * - independent：才允许每条通道各自三选一。
 */
export type ProxyStrategy = 'global' | 'independent'

/**
 * **独立模式下**单通道的三档互斥取值：
 * direct = 本通道不走代理；global = 使用全应用唯一一份统一地址；
 * custom = 本通道特立独行，用自己的地址（罕见）。
 */
export type ProxyChannelMode = 'direct' | 'global' | 'custom'

/** 代理出参（GET /api/config 与 PUT /api/config/proxy 同一个 proxy_out 产出） */
export interface ProxyView {
  /** 顶层模式真源：界面必须显式显示当前是哪一种，不允许出现「都不是」的态 */
  strategy: ProxyStrategy
  /** 全局模式的代理总开关 */
  globalEnabled: boolean
  /** 引擎判定的「通道区是否可编辑」；全局模式恒 false */
  channelsEditable: boolean
  /** 全应用唯一一份代理地址 */
  proxyUrl: string | null
  /** 全局模式下是由总开关派生的档位，不是用户可编辑的选择 */
  downloadMode: ProxyChannelMode
  /** 下载通道独立地址，仅 downloadMode=custom 时参与取值 */
  downloadUrl: string | null
  tgMode: ProxyChannelMode
  /** Telegram 通道独立地址，仅 tgMode=custom 时参与取值 */
  tgUrl: string | null
  /** HTTP(S) 出口通道档位（仅 independent 可写，BUG-948） */
  httpMode: ProxyChannelMode
  /** HTTP(S) 出口通道独立地址，仅 httpMode=custom 时参与取值 */
  httpUrl: string | null
  /** 引擎按三档算出的实际生效地址，不是「用户填了什么」 */
  downloadEffective: string | null
  /** daemon 算出的下一次 spawn 真正会注入 ORIG_TG_PROXY 的值 */
  tgEffective: string | null
  /** HTTP(S) 出口实际生效地址（仅 independent 下按本通道三档解析，BUG-948） */
  httpEffective: string | null
  /** 该值来自哪一份配置；直连时为 null */
  tgSource: string | null
  /** BUG-907/M11：按注册表动态生成的 per-plugin 代理通道（键 = 插件 id） */
  pluginProxies: Record<string, PluginProxyView>
}

/** 保存后 daemon 回报的「真生效」结果 */
export interface ProxyApplyResult {
  effective: string | null
  source: string | null
  changed: boolean
  runningBefore: boolean
  restarted: boolean
  /** 仅当 orig-tg 在跑且 /api/tg/diag 回读一致时为 true */
  applied: boolean
  expectedMode: string
  expectedSource: string
  runningMode: string | null
  runningSource: string | null
  applyError: string | null
}

/**
 * 一个插件的代理通道视图（BUG-907 / M11）。
 * 集合由 daemon 按注册表动态生成：装一个声明 proxy_support 的插件就自动多一项，
 * 前端不认识任何具体插件 id，也不新增固定「第四渠道」。
 */
export interface PluginProxyView {
  /** 插件展示名（来自 manifest，前端不自造） */
  label: string
  /** 清单声明的支持度：optional / required（none 的插件不会出现在表里） */
  support: 'optional' | 'required'
  /** 当前档位；全局模式下是派生值，不可编辑 */
  mode: ProxyChannelMode
  /** 用户填写的独立地址（仅 custom 档参与取值） */
  url: string | null
  /** daemon 算出的真实注入值；null = 直连 */
  effective: string | null
  /** 注入值来自哪份配置 */
  source: string | null
}

/** 单个插件代理通道的写入值；空串 = 显式清空，缺省 = 不改。 */
export interface PluginProxyUpdate {
  mode?: ProxyChannelMode
  url?: string | null
}

/** 保存代理后 daemon 回报的插件通道生效结论。 */
export interface PluginProxyApplyResult {
  applied: boolean
  applyError: string | null
  channels: Array<{
    id: string
    label: string
    changed: boolean
    effective: string | null
    restarted: boolean
    applyError: string | null
  }>
}

/** 代理写入请求：顶层模式互斥，global 下不允许携带任何 per-channel 字段。 */
export interface ProxyConfig {
  /** global | independent；缺省 = 沿用引擎当前值 */
  strategy?: ProxyStrategy
  /** 全局模式总开关；仅 global 生效 */
  globalEnabled?: boolean
  /** 唯一一份统一代理地址；'' / null = 显式清空 */
  proxyUrl?: string | null
  /** 下载通道档位（仅 independent 可写） */
  downloadMode?: ProxyChannelMode
  /** 下载通道独立地址；'' / null = 清空（仅 independent 可写） */
  downloadUrl?: string | null
  /** Telegram 通道档位（仅 independent 可写） */
  tgMode?: ProxyChannelMode
  /** Telegram 通道独立地址；'' / null = 清空（仅 independent 可写） */
  tgUrl?: string | null
  /** HTTP(S) 出口通道档位（仅 independent 可写，BUG-948） */
  httpMode?: ProxyChannelMode
  /** HTTP(S) 出口通道独立地址；'' / null = 清空（仅 independent 可写） */
  httpUrl?: string | null
  /** per-plugin 代理通道（仅 independent 可写；键必须是已注册且声明支持的插件 id） */
  pluginProxies?: Record<string, PluginProxyUpdate>
}

/** 目录浏览（GET /api/fs/dirs，BUG-323 缺陷③）——只读、只列子目录。 */
export interface FsDirEntry {
  name: string
  /** 绝对路径（选中后原样交给保存端点，前端不拼路径） */
  path: string
}

/** 快捷锚点：`key` 是语义键（展示文案由前端给），不是路径别名。 */
export interface FsDirRoot {
  key: 'default_download' | 'home' | 'current' | 'library' | string
  path: string
}

export interface FsDirListing {
  /** 当前目录；null = 正在列「此电脑」（文件系统根） */
  path: string | null
  /** 上级目录；null = 已到顶（前端据此禁用「上一级」） */
  parent: string | null
  entries: FsDirEntry[]
  truncated: boolean
  roots: FsDirRoot[]
}

/**
 * GET /api/fs/dirs — 只读目录浏览（WEB 替代系统原生对话框，BUG-323 缺陷③）。
 *
 * 不传 `path` = 列文件系统根（Windows 为盘符）。失败带可读原因
 * （404 不存在 / 422 非绝对或非目录 / 403 无权读取），前端必须直出，不得
 * 把失败渲染成「这里没有子目录」。
 */
export function listDirs(path?: string): Promise<FsDirListing> {
  const p = path?.trim()
  return request<FsDirListing>(`/api/fs/dirs${p ? `?path=${encodeURIComponent(p)}` : ''}`)
}

/**
 * GET /api/config — 读取 daemon 配置。
 *
 * BUG-316：设置页单次挂载会并发/重复拉取本端点多达 8 次（StrictMode 双挂 + 多组件各拉
 * `loadClassify`/`loadProxy`/`Promise.all` + `useStore` 初始化 + `refreshTgState`），每次都是
 * 一次真实网络请求 ⇒ 页面卡顿。这里做「在途去重 + 短 TTL」：并发调用共享同一个 promise；
 * TTL 内复用，过期后下一次调用重新拉取。写配置后立即 `invalidateConfig()` 保证回读最新。
 */
const CONFIG_TTL_MS = 4000
/**
 * 最小重拉间隔（用户报「config 双请求爆炸」防御）：即便缓存被 `invalidateConfig()`
 * 清空或因失败被清空，也限制**最小重拉间隔**，避免出现「5 次请求挤在 219ms 内」的
 * 突发。正常稳态下 TTL(4s) 已足够；此下限只在失败重试 / 频繁失效时兜底，把峰值速率
 * 压到 ≤1 次/秒，杜绝把 daemon 打崩后的重试雪崩。
 */
const CONFIG_MIN_INTERVAL_MS = 1000
/**
 * 缓存条目同时承载「成功（带 TTL 复用）」与「失败（带负 TTL 限频）」两种态。
 * 关键：失败时**绝不把缓存置空** —— 旧实现 `p.catch(() => configCache = null)` 会让
 * 并发调用方各自起一次请求，去重瞬间崩塌，形成 失败→重拉→更忙→更多失败 的雪崩
 * （BUG-911）。现在失败项在 `CONFIG_MIN_INTERVAL_MS` 内复用同一条（被拒）promise，
 * 到期后才允许下一次真实重拉；且 `startConfigFetch` 先占位，本 tick 内并发调用方
 * 共享同一次在途请求，杜绝「每个调用方各发一次」的爆发。
 */
interface ConfigCache { p: Promise<DaemonConfig>; at: number; ok: boolean }
let configCache: ConfigCache | null = null
let configLastAttempt = 0

export function getConfig(): Promise<DaemonConfig> {
  const now = Date.now()
  if (configCache) {
    const live = configCache.ok
      ? now - configCache.at < CONFIG_TTL_MS
      : now - configCache.at < CONFIG_MIN_INTERVAL_MS
    if (live) return configCache.p
  }
  // 冷却中且仍有可用缓存（在途或近期成功/失败）：复用之，不发起新请求。
  if (now - configLastAttempt < CONFIG_MIN_INTERVAL_MS && configCache) return configCache.p
  return startConfigFetch(now)
}

function startConfigFetch(now: number): Promise<DaemonConfig> {
  configLastAttempt = now
  const p = request<DaemonConfig>('/api/config')
  // 先占位（无论成败都置为缓存），并发调用方在本 tick 内读到即复用同一次请求。
  configCache = { p, at: now, ok: false }
  p.then(() => {
    if (configCache?.p === p) configCache = { p, at: Date.now(), ok: true }
  }).catch(() => {
    if (configCache?.p === p) configCache = { p, at: Date.now(), ok: false }
  })
  return p
}

/** 使 /api/config 缓存失效（配置写入成功后调用） */
export function invalidateConfig() {
  configCache = null
}

/**
 * PUT /api/config/connections — 保存并发连接数（运行时生效 + 持久化）。
 *
 * BUG-599：并发数原本只写 localStorage，引擎从没收到过 —— 设置页那颗「保存」
 * 对它是纯装饰。改成即时项（改动即落盘）后走这条端点。
 */
export function saveMaxConnections(maxConnections: number): Promise<{
  ok: boolean
  max_connections: number
}> {
  return request<{ ok: boolean; max_connections: number }>('/api/config/connections', {
    method: 'PUT',
    body: JSON.stringify({ max_connections: maxConnections }),
  }).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * PUT /api/config/cors — 整体替换用户可增删的 WEB 访问源（BUG-1065）。
 *
 * 内置默认源由 daemon 常量提供，不接受前端写入；本端点写完即时生效并持久化。
 */
export function saveCorsOrigins(origins: string[]): Promise<{
  ok: boolean
  cors_origins: string[]
  default_cors_origins: string[]
}> {
  return request<{
    ok: boolean
    cors_origins: string[]
    default_cors_origins: string[]
  }>('/api/config/cors', {
    method: 'PUT',
    body: JSON.stringify({ origins }),
  }).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * GET /api/config/defaults — **引擎**侧默认值（BUG-599 判据 5）。
 *
 * 「重置本区」取这里的值，前端不保留常量表：两边各存一份必然分叉。
 */
export function getConfigDefaults(): Promise<{
  max_connections: number
  classify_enabled: boolean
  classify_rules: Record<string, string>
  proxy: ProxyView
}> {
  return request('/api/config/defaults')
}

/**
 * PUT /api/config/proxy — 保存代理配置（持久化 + 真生效，BUG-876）。
 * 响应带 `tg.applied`：daemon 重启 orig-tg 后回读 /api/tg/diag 的实测结论，
 * 前端不得把「保存成功」直接显示成「已生效」。
 */
export function saveProxyConfig(req: ProxyConfig): Promise<{
  ok: boolean
  proxy: ProxyView
  tg: ProxyApplyResult
  plugins: PluginProxyApplyResult
}> {
  return request<{
    ok: boolean
    proxy: ProxyView
    tg: ProxyApplyResult
    plugins: PluginProxyApplyResult
  }>('/api/config/proxy', {
    method: 'PUT',
    body: JSON.stringify(req),
  }).then((r) => {
    invalidateConfig()
    return r
  })
}

/** POST /api/proxy/verify — 验证代理连通性（对 api.telegram.org 探测），返回耗时与状态 */
export function verifyProxy(req: {
  mode: string
  url?: string | null
}): Promise<{ ok: boolean; latency_ms: number; status: number; target: string }> {
  return request('/api/proxy/verify', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/** PUT /api/config/classify — 保存自动分类规则（运行时生效 + 持久化） */
export function saveClassifyConfig(req: {
  enabled: boolean
  rules: Record<string, string>
}): Promise<{ ok: boolean; classify_enabled: boolean; classify_rules: Record<string, string> }> {
  return request<{ ok: boolean; classify_enabled: boolean; classify_rules: Record<string, string> }>(
    '/api/config/classify',
    {
      method: 'PUT',
      body: JSON.stringify(req),
    },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * PUT /api/config/download — 保存下载目录（运行时生效 + 持久化）。
 *
 * BUG-234：此前目录只写 localStorage，引擎从不收到 —— 设置页改了目录，下载照旧落原处。
 * `dir` 传空串 = 清除设置，回退系统默认下载目录。
 *
 * **BUG-323**：下载路径是全部文件的唯一容器（库根 = 其下 `library`）。daemon 保存后
 * **立即把生效路径下发给 orig-tg**，`tg_synced/tg_error` 回报这次同步的结果 ——
 * 失败不静默（原因直出界面），也不再需要「改完重启引擎」。
 */
export function saveDownloadConfig(req: { dir: string }): Promise<{
  ok: boolean
  download_dir: string | null
  default_download_dir: string
  effective_download_root: string
  library_root: string
  tg_synced: boolean
  tg_error: string | null
}> {
  return request<{
    ok: boolean
    download_dir: string | null
    default_download_dir: string
    effective_download_root: string
    library_root: string
    tg_synced: boolean
    tg_error: string | null
  }>('/api/config/download', {
    method: 'PUT',
    body: JSON.stringify(req),
  }).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * `PUT /api/config/library` — **已废（BUG-323）**：库根是 `<下载路径>/library` 的派生值，
 * 不可独立配置（该端点现在恒 422）。此处**刻意不提供封装** —— 任何试图恢复「单独写库根」
 * 的调用都应在编译期失败，而不是跑到运行期拿一个 422。
 */

/**
 * `PUT /api/plugins/:id/enabled` — 启停一个可选插件（运行时生效 + 持久化；
 * 同时拉起/终止它托管的子服务）。
 *
 * BUG-358：路径与入参都与插件无关，`id` 是唯一区分。旧路径 `PUT /api/config/tg`
 * 仍可用（daemon 侧是别名），但新代码一律走这里 —— 换插件不用改函数名。
 */
export function setPluginEnabled(
  id: string,
  req: { enabled: boolean },
): Promise<{ ok: boolean; plugins?: DaemonPlugin[] }> {
  return request<{ ok: boolean; plugins?: DaemonPlugin[] }>(
    `/api/plugins/${pathSegment(id)}/enabled`,
    {
      method: 'PUT',
      body: JSON.stringify(req),
    },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * POST /api/plugins/:id/restart — 请 daemon 重启它托管的子服务（**daemon 是唯一执行者**）。
 *
 * 为什么前端还要留这个口（BUG-178）：凭证保存 / 网络修好后必须重启子服务才生效
 * （它只在启动时连一次）。但动作是 daemon 执行的 —— 前端只是**请求**，
 * 不再自己 spawn/kill 进程，也不再让用户去点「启动服务」。
 */
export function restartPlugin(
  id: string,
): Promise<{ ok: boolean; plugins?: DaemonPlugin[] }> {
  return request<{ ok: boolean; plugins?: DaemonPlugin[] }>(
    `/api/plugins/${pathSegment(id)}/restart`,
    { method: 'POST', body: '{}' },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * POST /api/plugins/install — 本地安装一个 `.ohplug` 包（BUG-808 / BUG-801 裁定 B）。
 *
 * 只接受本地路径（远程 URL 由 daemon 直接拒收，BUG-801 裁定③）；整包 sha256 可选校验；
 * 默认 `enabled=false`，首启用才授权。装上后 `/api/config` 的 `plugins[]` 即出现该项
 * （源自 daemon 注册表，不扫盘）。
 */
export function installPlugin(
  localPath: string,
  sha256?: string,
): Promise<{ ok: boolean; plugin?: string; plugins?: DaemonPlugin[] }> {
  return request<{ ok: boolean; plugin?: string; plugins?: DaemonPlugin[] }>(
    `/api/plugins/install`,
    {
      method: 'POST',
      body: JSON.stringify({ path: localPath, sha256: sha256 ?? null }),
    },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/** 可安装插件目录项（hub 管理列表 → 官方 Release 直链）。 */
export interface PluginCatalogItem {
  id: string
  label: string
  version: string
  desc: string
  /** 官方 .ohplug 直链（仅 daemon catalog 中的白名单 URL 可安装） */
  url: string
  installed: boolean
}

/** GET /api/plugins/catalog — APP 设置页「可安装插件」列表。 */
export function getPluginCatalog(): Promise<{ items: PluginCatalogItem[] }> {
  return request<{ items: PluginCatalogItem[] }>('/api/plugins/catalog')
}

/**
 * POST /api/plugins/install-from-url — 从官方目录直链下载并安装。
 * URL 必须命中 daemon 的 PLUGIN_CATALOG 白名单；任意 URL 422。
 */
export interface PluginInstallResult {
  ok: boolean
  plugin?: string
  /** 装后是否已成功拉起并启用（M6）；false 时 activateError 给出原因。 */
  activated?: boolean
  activateError?: string | null
  plugins?: DaemonPlugin[]
}

export function installPluginFromUrl(
  url: string,
  sha256?: string,
): Promise<PluginInstallResult> {
  return request<PluginInstallResult>(
    '/api/plugins/install-from-url',
    { method: 'POST', body: JSON.stringify({ url, sha256: sha256 ?? null }) },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * GET /api/plugins/:id/ui — 插件声明的**声明式页面模板**（BUG-848 §3.3）。
 *
 * 宿主不执行插件代码：拿回来的只是 `{ layout, columns, actions … }`，
 * 由 `shell/TemplateRenderer` 映射到既有组件。失败原样抛出（404 无页面 / 409 已停用 /
 * 422 模板非法），界面必须把原因显示出来 —— 「渲染不出来」不能表现成「这页是空的」。
 */
export interface PluginTemplate {
  id: string
  title?: string
  layout: 'table' | 'detail' | 'form' | 'dashboard' | 'card' | 'tree-stream' | 'account'
  dataSource?: { path: string; pagination?: boolean }
  /**
   * BUG-1150：列表查询筛选声明（对已加载行本地过滤，零源站依赖）。
   * 不声明时对 card/table 布局默认启用；声明可自定义占位文案与参与匹配的字段。
   */
  search?: { placeholder?: string; fields?: string[] }
  /** BUG-1385 G4：组内多选绑定。宿主只认声明，不认插件业务字段。 */
  selection?: { idKey?: string; groupKey?: string; ids: string; groupIds: string }
  /** BUG-1385 G3：源站筛选声明；值按 `{key}` 替换进 dataSource.path。 */
  filters?: { key: string; label?: string; placeholder?: string }[]
  /** BUG-1385 G1：频道树 + 消息流 + 详情三栏；端点与栅格全部由插件声明。 */
  treeStream?: PluginTreeStream
  /** BUG-1385 G6：账号两步流程的声明式端点。 */
  account?: PluginTemplateAccount
  columns?: PluginTemplateColumn[]
  actions?: PluginTemplateAction[]
  fields?: PluginTemplateField[]
  groups?: PluginTemplateGroup[]
  tiles?: PluginTemplateTile[]
  settings?: { schema: string }
  [k: string]: unknown
}

export interface PluginTemplateColumn {
  key: string
  label?: string
  type?: string
}

export interface PluginTemplateAction {
  id: string
  label?: string
  /**
   * 声明式动作语义（BUG-1106/1107/1143）：宿主按 intent 承接结果，不认识具体插件。
   * `preview` = 响应带 `viewer`，宿主打开唯一播放器；`notify` = 展示响应 message；
   * `drill` = 声明式下钻到插件的另一页（BUG-1142）；`ingest` = 标准入库流程容器（BUG-1143）。
   */
  intent?: 'preview' | 'notify' | 'drill' | 'ingest' | 'probe' | 'backfill'
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: Record<string, unknown>
  /** `intent=ingest` 的流程声明；缺失即结构错误，宿主不猜、不回退成 toast。 */
  flow?: PluginIngestFlow
  /** `intent=drill` 的目标页 id 与传递给下钻页的参数（`$row.*` 取值）。 */
  drill?: { page: string; params?: Record<string, unknown> }
}

/** BUG-1143：零 JS 插件的标准入库流程契约（详见 specs/feature-plugins.md §12）。 */
export interface PluginIngestFlow {
  title?: string
  detailPath?: string
  fields: PluginTemplateField[]
  submitPath: string
  submitBody?: Record<string, unknown>
  tasksPath?: string
  pollMs?: number
}

/** BUG-1385 G1/G2：树流三栏声明。宿主只映射面板，不解释 TG 业务字段。 */
export interface PluginTreeStream {
  tree: {
    path: string
    columns?: PluginTemplateColumn[]
    idKey?: string
    labelKey?: string
    childrenKey?: string
    /** BUG-1385：频道节点的通用开关（如监控开/关）；宿主只按声明渲染，零插件业务分支。 */
    switch?: {
      field: string
      label?: string
      intent: 'notify'
      method: 'POST' | 'PATCH'
      path: string
      onLabel?: string
      offLabel?: string
    }
  }
  /** BUG-1385：订阅分组轨（内置 TG「全部订阅/自定义 folder」对等）；数据来自插件声明端点。 */
  groups?: {
    path: string
    itemsKey?: string
    idKey?: string
    labelKey?: string
    channelIdsKey?: string
  }
  /** BUG-1385：顶栏全局搜索；宿主渲染搜索框并把 keyword 注入声明 path。 */
  topSearch?: {
    path: string
    keywordParam?: string
    placeholder?: string
  }
  stream: {
    path: string
    columns?: PluginTemplateColumn[]
    actions?: PluginTemplateAction[]
    idKey?: string
    groupKey?: string
    /** BUG-1385 G1：翻页游标参数名（如 `beforeId`）；响应以 `nextKey` 字段回传下一页游标。 */
    cursorParam?: string
    nextKey?: string
  }
  detail: {
    path: string
    groups?: PluginTemplateGroup[]
  }
  /**
   * BUG-1385 续：频道树顶部的快捷入口（如 Saved Messages）。
   * 宿主只按 matchKey/matchValue 从 tree 节点找目标，零插件 id 分支。
   */
  shortcuts?: Array<{
    id: string
    label: string
    matchKey: string
    matchValue: string | number | boolean
  }>
}

/** BUG-1385 G6：phone-code 账号流程；三步都走插件命名空间内的声明路径。 */
export interface PluginTemplateAccount {
  session: { path: string }
  start: { path: string }
  code: { path: string }
  phoneKey?: string
  codeKey?: string
  sessionKey?: string
}

export interface PluginTemplateField {
  key: string
  label?: string
  type?: string
  options?: { value: string; label: string }[]
  /** BUG-1385 G4：动态选项来源（插件命名空间路径，返回 `{items:[{value,label}]}`）。 */
  optionsPath?: string
  required?: boolean
  /** 详情响应中的点分取值路径（`episodes.-1.ep` = 数组末项），只用于 ingest 流程。 */
  from?: string
  default?: string | number
}

export interface PluginTemplateGroup {
  title?: string
  items?: { key: string; label?: string; type?: string }[]
}

export interface PluginTemplateTile {
  key: string
  label?: string
  type?: string
}

export interface PluginUiPage {
  id: string
  label: string
  default: boolean
  /** false = 仅下钻可达，不进 tab 条；`?page=` 与 drill 仍可进入（BUG-1386 续）。 */
  tab?: boolean
}

export interface PluginUiResponse {
  ok: boolean
  id: string
  ui: string
  /** 该插件可用的 UI 页（>=2 时宿主渲染页签）；单页时只有 main。 */
  pages?: PluginUiPage[]
  template: PluginTemplate
}

/** `page` 缺省取 manifest 主页；`config` 取约定的 ui/config.json 配置表单。 */
export function fetchPluginUi(id: string, page?: string): Promise<PluginUiResponse> {
  const q = page && page !== 'main' ? `?page=${encodeURIComponent(page)}` : ''
  return request<PluginUiResponse>(`/api/plugins/${pathSegment(id)}/ui${q}`)
}

/**
 * 插件模板里的数据请求（`dataSource.path` / `actions[].path`）。
 *
 * **路径约束在前端也拦一次**（BUG-848 §3.3）：只允许 `/api/plugin/<id>/…`。
 * 服务端已经拒绝越界模板，这里再拦是为了让「宿主变成任意 URL 代理」这件事在
 * 客户端也不可表达（模板可以被缓存/伪造，双重校验才叫约束）。
 */
export function pluginRequest<T>(
  pluginId: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const prefix = `/api/plugin/${pluginId}/`
  if (!path.startsWith(prefix)) {
    return Promise.reject(new Error(`path outside ${prefix}: ${path}`))
  }
  return request<T>(path, init)
}

/**
 * BUG-1385 G7：通用插件配置读写（宿主端点 `/api/plugins/:id/config`）。
 * 与模板命名空间 `/api/plugin/<id>/` 分离：配置是宿主持久化事实，不是插件代理请求。
 */
export function fetchPluginConfig(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/plugins/${pathSegment(id)}/config`)
}

export function savePluginConfig(
  id: string,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/plugins/${pathSegment(id)}/config`, {
    method: 'PUT',
    body: JSON.stringify(config),
  })
}

/**
 * DELETE /api/plugins/:id — 卸载（目录 + 注册表双清）。
 */export function uninstallPlugin(
  id: string,
): Promise<{ ok: boolean; plugins?: DaemonPlugin[] }> {
  return request<{ ok: boolean; plugins?: DaemonPlugin[] }>(
    `/api/plugins/${pathSegment(id)}`,
    { method: 'DELETE' },
  ).then((r) => {
    invalidateConfig()
    return r
  })
}

/**
 * GET /health。
 *
 * BUG-802：`build` 是**引擎二进制**在编译期由 `orig-daemon/build.rs` 烙进去的 HEAD，
 * 不是「界面源码提交」。dev 栈的界面跑在 vite 实时源码上，两者并列比较推不出契约一致
 * 与否；一致性的真凭据是下面的 `contractProbe()`。
 */
export type EngineHealth = {
  status: string
  build?: string | null
  version?: string | null
  startedAt?: number | null
}
export function health(init?: RequestInit): Promise<EngineHealth> {
  return request<EngineHealth>('/health', init)
}

/**
 * BUG-802：**契约对账唯一真源** —— 回答「界面需要的端点在不在」，而不是两个 hash
 * 相不相等。端点清单由前端自己声明（新增界面能力时同步加一行），逐个真发 GET；
 * 缺哪个就直出哪个端点名，用户不用从两个编译烙印里猜契约坏没坏。
 *
 * 为什么包含 `/api/media/series`：媒体库端点是界面真实依赖，必须一起对账。
 * BUG-805 / D2-B 后它与其余端点一样注册在 daemon 自己身上；TG 插件停机
 * 不再让这一项变红，也不该再把对账结果解释成「引擎正常但插件坏了」。
 */
export type ContractProbe = {
  ok: boolean
  missing: string[]
  checked: string[]
}

const CONTRACT_ENDPOINTS: Array<{ label: string; url: () => string }> = [
  { label: '/api/config', url: () => `${daemonBase()}/api/config` },
  { label: '/api/config/resolver', url: () => `${daemonBase()}/api/config/resolver` },
  { label: '/api/downloads', url: () => `${daemonBase()}/api/downloads` },
  { label: '/api/activity', url: () => `${daemonBase()}/api/activity` },
  { label: '/api/files', url: () => `${daemonBase()}/api/files` },
  { label: '/api/media/series', url: () => `${daemonBase()}/api/media/series` },
]

export async function contractProbe(): Promise<ContractProbe> {
  const results = await Promise.all(
    CONTRACT_ENDPOINTS.map(async (e) => {
      try {
        const r = await fetch(e.url(), { signal: AbortSignal.timeout(4000) })
        return { label: e.label, ok: r.ok }
      } catch {
        return { label: e.label, ok: false }
      }
    }),
  )
  return {
    ok: results.every((r) => r.ok),
    missing: results.filter((r) => !r.ok).map((r) => r.label),
    checked: results.map((r) => r.label),
  }
}

/**
 * GET /api/activity — 传输中聚合视图（BUG-077 方案 (a)）。
 *
 * BUG-300（2026-10-15）复报后切回此处作为**单一聚合入口**：两侧任务（引擎下载 +
 * orig-tg 缓存）只读聚合并排呈现。`cache` 任务的 `groupKey` == orig-tg `itemKey`，
 * 前端据此把「同一内容的多次入库」合并成一行（BT 的「种子」粒度）。
 *
 * 调用方约定：
 *   - `scope=active`（默认）= 在途；`scope=all` = 两侧已知全部（含已结束）。
 *   - 写操作仍走原路径：`control.side` 指向归属侧 + `control.native_id` 指向该侧原生 id，
 *     本视图不提供写端点。
 *   - TG 不可达时端点恒 200，仅 `sources` 里 cache 一条标 `available:false`。
 */
export type ActivityKind = 'download' | 'cache'
export type ActivityUnit = 'bytes' | 'items'
export type ActivityAction = 'pause' | 'resume' | 'cancel' | 'retry'

export interface ActivityControl {
  side: 'daemon' | 'tg'
  native_id: string
}

export interface ActivityTask {
  id: string
  kind: ActivityKind
  name: string
  /** 聚合键：cache = orig-tg `itemKey`；download = 下载 id（唯一）。 */
  groupKey: string
  /**
   * TG 频道 id（BUG-300 复报：「去媒体库查看」拼 `ref = {chat}:{msg}` 用；
   * 相册/批量组的 `itemKey` 给不出 msg，只有载荷里的坐标可用）。
   * 下载侧无此概念 ⇒ 字段缺失（不是 0 —— 0 会被读成一个真实频道）。
   */
  chatId?: number | null
  /** 任务覆盖的消息号（按缓存顺序）。下载侧无此概念 ⇒ 空数组。 */
  messageIds: number[]
  /** 优先下载优先级（BUG-277）：越大越先跑，0 = 未置顶。下载侧恒 0。 */
  priority: number
  unit: ActivityUnit
  total: number
  done: number
  /**
   * 条目内已传/总字节（BUG-492 ②）：仅 cache 侧、且仅当 worker 正在传「那一条」
   * 时存在。`undefined` 的语义是**此刻没有这个读数**（不是 0）—— 消费端据此留空槽，
   * 绝不拿 0 当分母造百分比。
   *
   * 与 `done/total` 的分工：那两个是**条目数**口径；一条 200MB 视频传 5 分钟的窗口
   * 里它们纹丝不动，只有这两个字节能表示「正在推进」。
   */
  itemBytes?: number
  itemBytesTotal?: number
  speed: number | null
  progress: number
  status: string
  actions: ActivityAction[]
  control: ActivityControl
  updated_at: number
  error: string | null
  /**
   * BUG-466：引擎原生细节已并入统一列表（native 端点删除后无处可取）。
   * 仅 `kind === 'download'` 的行填充；TG 缓存侧无对应概念 ⇒ 缺省值。
   */
  url?: string
  destPath?: string
  totalSize?: number
  downloaded?: number
  connections?: number
  eta?: number
  avgSpeed?: number
  addedAt?: number
  timeTaken?: number
  /**
   * BUG-711：完成时的 sha256（缺省 = **未校验**）。
   *
   * 「已完成」要有凭据：长度与源一致 + 指纹算得出来。缺这一项时界面必须说
   * 「未校验」，不能把「引擎认为写完了」当成「文件完整」。
   */
  contentHash?: string
  // ── BUG-777：cache 侧差分载荷补齐（daemon 原样转发 orig-tg 读数）──
  // 前端据这些字段**纯派生** TgCacheTask 形状（TgPanel 零回拉的地基）。
  /** 正在缓存的消息号（仅 running 且 worker 正传某一条时有值）。 */
  currentId?: number | null
  /** 字节心跳：最后推进墙钟 ms epoch（总量未知也下发；区分「在传/已停滞」）。 */
  progressAt?: number | null
  progressBytes?: number | null
  /** 总量；`null` = 服务端显式「未知」（不是 0）。字段缺失 = 此刻无读数。 */
  progressBytesTotal?: number | null
  /** 去重键：`g:{chat}:{group}` / `m:{chat}:{msg}`（cache 行恒有）。 */
  itemKey?: string
  /** 相册分组 id（单条缓存无）。 */
  groupId?: string | null
  /** 入队时刻（Unix 秒）。 */
  createdAt?: number
}

export interface ActivitySourceHealth {
  kind: ActivityKind
  available: boolean
  error: string | null
}

/** BUG-395 第二步：各来源纳入条数（已从 `ActivitySourceHealth.count` 上移，依赖 scope）。 */
export interface SourceCounts {
  download: number
  cache: number
}

/** 统一活动快照（来自 `GET /api/downloads` / `GET /api/activity`）。 */
export interface ActivitySnapshot {
  tasks: ActivityTask[]
  /** 来源健康（恒含 download / cache 两条）。健康与任务同源，不另设独立端点。 */
  sources: ActivitySourceHealth[]
  /** 顶层计数（替代旧 `sources[].count`，BUG-395 第二步）。 */
  counts: SourceCounts
  generated_at: number
}

/**
 * GET /api/downloads — **统一列表接口**（BUG-392 / BUG-564 缺省 scope=all）。
 *
 * 全来源（插件/TG 入库 + 原生引擎 + BT）一个端点：此前与本函数等价的
 * `/api/activity` 被读成「另一个列表端点」，而 UI 名义上的列表接口
 * `/api/downloads` 实际只回引擎原生面（于是它只挂着 1 条遗留 mock 夹具）。
 * 现在两者合流：列表只有 `/api/downloads`，`/api/activity` 退为已废弃别名
 * （仅既有探针依赖，产品代码不再调用）。
 */
export function fetchDownloads(scope?: 'active' | 'all', init?: RequestInit): Promise<ActivitySnapshot> {
  // BUG-564：无参 = 服务端缺省 all（唯一列表接口语义）；只有显式覆盖才带查询参数。
  // BUG-1112：调试面板显式刷新可传 AbortSignal；打开面板本身不发请求。
  return request<ActivitySnapshot>(
    scope ? `/api/downloads?scope=${scope}` : '/api/downloads',
    init,
  )
}

/**
 * 统一**状态变更**接口（BUG-392）：`/api/downloads/:id`，按行 id 前缀
 * （`dl:` = 原生引擎 / `tg:` = TG 插件入库）由服务端分流。
 *
 * 此前 TG 行的取消/重试/优先下载由前端直连 orig-tg，UI 同时认两个域 ——
 * orig-tg 重启顺延端口后动作全打到空端口。现在 UI 只认这一个入口。
 */
export function downloadControl(
  id: string,
  action: 'pause' | 'resume' | 'cancel' | 'retry' | 'prefer' | 'unprefer',
): Promise<{ id: string; action: string }> {
  // BUG-929：action 入 body；id 用 pathSegment 保留 `tg:264` 字面量。
  return request(`/api/downloads/${pathSegment(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
}

/**
 * BUG-773：**批量动作的统一意图入口** —— 一次调用，后端全来源处置。
 *
 * 用户裁定：「统一接口调用 -> 后端底层处理差分逻辑. 前端无意图渲染操作.」
 * targets 挑选、来源判别、能力判别、逐条循环全部在 daemon；前端只发意图 +
 * 如实渲染聚合结果（`acted` / `skipped[{id,kind,reason}]`）。
 * TG 入库行无暂停语义 ⇒ 后端如实 skipped（绝不静默替换成取消）。
 */
export function bulkDownloadAction(
  action: 'pause' | 'resume',
): Promise<{ action: string; acted: string[]; skipped: { id: string; kind: string; reason: string }[] }> {
  // BUG-929：批量动作同样把 action 放进 body，URL 只表达资源。
  return request('/api/downloads/bulk', {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
}

/**
 * 订阅 SSE 事件流（下载进度 / 状态变更）。
 * 返回取消函数；连接断开自动重连（指数退避）。
 *
 * 退避上限 60s 而不是 10s（BUG-282）：daemon 全关是**常态场景**（用户没开就进了界面），
 * 10s 封顶等于稳态 6 次/分钟的失败重连永不停，而 60s 封顶把同样的无意义流量压到 1/6。
 * 连接一旦成功 `retryMs` 立刻回 1s，所以「服务回来了」不会因为退避而慢一拍。
 */
/**
 * `activity` SSE 事件的**差分载荷**（BUG-520 / M-P0，契约 `docs/standards/data-refresh.md` §4.1）。
 *
 * 形状与 `ActivitySnapshot` 的关系：不是同一份数据的两种投影，而是
 * 「快照 → 变化的行」—— 消费方只做 upsert/delete，**永远不回拉全量**。
 * 字段语义：
 * - `rev`：单调递增（重连判缺用；首版 hello 恒全量，故暂不依赖）；
 * - `rows`：指纹变化的行，**变化后的完整行**（不是补丁）；
 * - `removed`：本拍消失的行 id（缺省 = 没有删除）；
 * - `sources`：**仅**健康翻转时携带（缺省 = 健康没变，消费方什么都不做）。
 */
export interface ActivityDelta {
  rev: number
  rows: ActivityTask[]
  removed?: string[]
  sources?: ActivitySourceHealth[]
}

/**
 * `subscribeEvents` 的回调载荷联合类型。
 *
 * `activity` 走 `ActivityDelta`；其余（progress/completed/…）是单条或批量的
 * `DownloadStatus`。用联合而不是 `any`：读错分支会在编译期红。
 */
export type DownloadEventPayload = DownloadStatus | DownloadStatus[] | ActivityDelta

/**
 * **单 EventSource + 本地扇出总线**（用户报「events 双请求爆炸」根因修复）。
 *
 * 旧实现：每个 `subscribeEvents()` 调用都 `new EventSource` 开一条**独立**长连接。
 * store 的 `init()` 走 `sseUnsub` 单例守卫只开一条，但 `MediaLibraryPanel` 等组件
 * 直接调 `subscribeEvents` 绕过了守卫 ⇒ 每挂载一处就多一条连接；StrictMode 双挂 +
 * HMR 重跑还会叠加。浏览器同源 6 连接上限被 SSE 打满后，连 `getConfig()` 的 fetch
 * 都拿不到槽位 → 超时失败 → 重试风暴（config 也被拖崩）。
 *
 * 现在：全应用**只有一条** EventSource，由本模块级总线持有；所有消费方（store /
 * MediaLibraryPanel / 未来任何组件）都只是「在总线上挂一个监听」，引用计数管理
 * 连接生命周期（≥1 监听才开，0 监听才关）。「多条 SSE 连接」从构造上不可能出现。
 */
interface BusListener {
  onEvent: (evt: { event: string; data: DownloadEventPayload }) => void
  onOpen?: () => void
  onError?: (err: Error) => void
}
interface EventBus {
  listeners: Map<number, BusListener>
  es: EventSource | null
  closed: boolean
  retryMs: number
  timer: number | undefined
}
let eventBus: EventBus | null = null
let busSeq = 0

/**
 * 配置变更订阅者（BUG-985）。
 *
 * 与 `subscribeEvents` 的区别：那个把每条 SSE 事件原样扇出给组件，组件自己判断
 * 「这条与我有关系吗」；这里只关心一件事 —— **配置被改过**。带「先作废缓存再通知」
 * 的固定顺序（见 `busConnect` 内的分发），所以回调里直接 `getConfig()` 一定拿到新值。
 *
 * 依赖总线已被打开（store 的 `init()` 会开）；没有监听者时 EventSource 不开，
 * 本订阅者也收不到 —— 这与「配置只在界面活着时需要知道变化」一致。
 */
const configSubs = new Set<() => void>()

/** 订阅「配置已变更」。返回注销函数。 */
export function onConfigChanged(cb: () => void): () => void {
  configSubs.add(cb)
  return () => {
    configSubs.delete(cb)
  }
}

const SSE_EVENT_NAMES = [
  'progress',
  'completed',
  'error',
  'paused',
  'resumed',
  'deleted',
  'activity',
  /*
   * BUG-985：`config` = 服务端「配置写成功」的主动告知。
   *
   * 在这之前，发现配置变化**只有轮询**一条路（`plugin-nav` lane 30s 一拍），
   * 而 `getConfig()` 的 TTL 是 4s ⇒ 每拍必然穿透缓存打一次真实请求，
   * 表现为「config 一直在请求」，与「没有变更就一直读缓存」的裁定直接冲突。
   * 现在变更由服务端广播，前端收到即作废缓存并按需重读：稳态下 config 请求数为 0。
   */
  'config',
  /*
   * BUG-1077：`media-changed` = 转码兼容副本完成并挂回源条目后的主动告知。
   * 视频详情源列表读会话缓存（无 TTL），没有这条事件就只能等用户手动刷新才看到新源。
   */
  'media-changed',
] as const

function busConnect(bus: EventBus) {
  if (bus.closed) return
  const es = new EventSource(`${daemonBase()}/api/events`)
  bus.es = es
  es.onopen = () => {
    bus.retryMs = 1000
    for (const l of bus.listeners.values()) l.onOpen?.()
  }
  for (const name of SSE_EVENT_NAMES) {
    es.addEventListener(name, (msg) => {
      let data: DownloadEventPayload
      try {
        data = JSON.parse((msg as MessageEvent).data as string) as DownloadEventPayload
      } catch {
        return // 忽略无法解析的消息
      }
      // BUG-985：配置事件先作废缓存，再通知订阅者 —— 顺序不能反。
      // 订阅者收到回调后立刻 `getConfig()`，若这里还没失效就会拿到**旧值**并把它
      // 当成「变更后的配置」，界面停在旧设置上（比不发事件更糟）。
      if (name === 'config') {
        invalidateConfig()
        for (const cb of configSubs) {
          try {
            cb()
          } catch {
            // 单个订阅者抛错不影响其它订阅者与总线本身
          }
        }
      }
      // 写事件先作废会话缓存再分发（与 config 同样的顺序纪律）：
      // - 剧集详情：订阅者回调里立刻读详情，此刻必须拿到新源；
      // - 剧集目录：入库弹窗 / 剧集墙 / 侧栏计数共用这一份目录，
      //   不清就会出现「媒体库已有新剧，入库弹窗还停在写前」这种同库不同视图。
      // 用前缀一次性作废（记不住此刻哪些筛选/哪一部在缓存里，同 mediaList 口径）。
      if (name === 'media-changed') {
        invalidateCache(cacheKey.seriesDetailPrefix())
        invalidateCache(cacheKey.seriesListPrefix())
      }
      for (const l of bus.listeners.values()) l.onEvent({ event: name, data })
    })
  }
  es.onerror = () => {
    es.close()
    bus.es = null
    if (!bus.closed) {
      for (const l of bus.listeners.values()) l.onError?.(new Error('SSE connection lost'))
      bus.timer = window.setTimeout(() => busConnect(bus), bus.retryMs)
      bus.retryMs = Math.min(bus.retryMs * 2, 60000)
    }
  }
}

function busTearDown(bus: EventBus) {
  bus.closed = true
  if (bus.timer) window.clearTimeout(bus.timer)
  bus.es?.close()
  bus.es = null
  eventBus = null
}

/**
 * BUG-1123：前端**自身写路径**成功后主动广播 `media-changed`。
 *
 * SSE 侧收到该事件会先作废 `series:detail:*` 再分发（`busConnect`）；但前端
 * 收藏 / 改名走的是本地 `patchSeries`，不会经过 daemon 的 SSE 生产者 ⇒ 在这之前
 * 详情页订阅者永远收不到通知，先开详情再改会一直显示写前值。
 *
 * 调用纪律：先 `invalidateCache()`（清掉含列表在内的全部会话缓存），再调本函数；
 * 顺序与 SSE 侧的「先失效后分发」一致，否则订阅者回调里读到的是旧值。
 */
export function notifyMediaChanged(): void {
  if (!eventBus) return
  // media-changed 的后端载荷就是任意 JSON（`SseEvent::MediaChanged(Value)`）。
  const data = {} as DownloadEventPayload
  for (const l of eventBus.listeners.values()) {
    try {
      l.onEvent({ event: 'media-changed', data })
    } catch {
      // 单个订阅者抛错不影响事件总线与其它订阅者
    }
  }
}

export function subscribeEvents(
  onEvent: (evt: { event: string; data: DownloadEventPayload }) => void,
  onOpen?: () => void,
  onError?: (err: Error) => void,
): () => void {
  if (!eventBus) {
    eventBus = { listeners: new Map(), es: null, closed: false, retryMs: 1000, timer: undefined }
  }
  const bus = eventBus
  const id = ++busSeq
  bus.listeners.set(id, { onEvent, onOpen, onError })
  // 仅当当前既无在途连接、也无重连计时器时才发起；否则复用现有连接（监听已登记，
  // 连接就绪 / 重连成功后会自然广播给本监听）。
  if (!bus.es && bus.timer === undefined) busConnect(bus)
  return () => {
    bus.listeners.delete(id)
    if (bus.listeners.size === 0) busTearDown(bus)
  }
}
