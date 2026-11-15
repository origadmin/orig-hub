/**
 * M5 局域网只读共享 —— 前端**唯一**出口（规格 `docs/design/specs/feature-share.md` §0 / §4）。
 *
 * 纪律：
 *  - base 一律走 `daemon.ts::request`（端口真源 + 自愈 + 错误人话化），不硬编码端口；
 *  - 管理面 `/api/share/*` 只走环回主 daemon；**绝不**把只读面 `/s/*` 的地址拿来做管理请求；
 *  - 零轮询：只在进入页面/区块与写操作成功后重取（§5）；
 *  - `enabled` 只认 `GET /api/share/status`，前端不自行推导「配置了网卡 = 已开启」。
 */

import { request as daemonRequest, listInterfaces } from './daemon'
import type { NetworkInterface } from '../types'

/** Windows 入站放行的真实结局（BUG-1023）；null = 未监听时的「无可放行」。 */
export interface ShareFirewall {
  /** `not_needed`（防火墙全关）/ `allowed` / `denied`（UAC 被拒或未提权）/ `failed` / `unsupported` */
  state: 'not_needed' | 'allowed' | 'denied' | 'failed' | 'unsupported'
  rule: string
  port: number
  /** 失败原因，只进诊断容器，不进常驻读数。 */
  detail?: string
}

/** `GET /api/share/status`。`listener == null` 与 `enabled === false` 必须同时成立。 */
export interface ShareStatus {
  enabled: boolean
  listener: { ip: string; port: number } | null
  /**
   * **唯一**对外地址（BUG-1026）：`http://<网卡IP>:<端口>/s/`。
   * 本机也用这一个地址（192.168.x.x 对本机同样可达），不再有「局域网 / 本机」两份。
   */
  url: string | null
  /** 局域网可达性的另一半：端口开在网卡上，但防火墙没放行就等于没开。 */
  firewall: ShareFirewall | null
  last_enabled_at: number | null
  token_last_rotated_at: number | null
  /** 掩码；完整令牌永不出现在 status 里。 */
  token_mask: string | null
  active_connections: number
}

/** `GET /api/share/config` —— 待生效配置（不含 enabled / token）。 */
export interface ShareConfig {
  bind_interface: string | null
  port: number
  allowed_roots: string[]
}

/** `PUT /api/share/config` 的增量入参；`enabled:true` 必须同时带网卡与端口。 */
export interface ShareConfigPatch {
  enabled?: boolean
  bind_interface?: string | null
  port?: number
  allowed_roots?: string[]
}

/** `GET /api/share/access-events` 的一行。 */
export interface ShareAccessEvent {
  time: number
  ip: string
  path: string
  status: number
}

export function getShareStatus(): Promise<ShareStatus> {
  return daemonRequest<ShareStatus>('/api/share/status')
}

export function getShareConfig(): Promise<ShareConfig> {
  return daemonRequest<ShareConfig>('/api/share/config')
}

/** 写入配置并按 `enabled` 同步 listener；返回的是**写后**的 status（不是入参回显）。 */
export function putShareConfig(patch: ShareConfigPatch): Promise<ShareStatus> {
  return daemonRequest<ShareStatus>('/api/share/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/**
 * 显式读取**完整**令牌（BUG-1027）：只读，不换新。
 *
 * `status` 只有掩码是防误渲染，不是「持有者也不许看」—— 看不到就只能靠 rotate，
 * 而 rotate 会让已经发出去的令牌立即失效。
 */
export function getShareToken(): Promise<{ token: string }> {
  return daemonRequest<{ token: string }>('/api/share/token')
}

/** 完整令牌只在本次响应里回显一次；旧令牌立即失效。 */
export function rotateShareToken(): Promise<{ token: string }> {
  return daemonRequest<{ token: string }>('/api/share/token/rotate', {
    method: 'POST',
    body: '{}',
  })
}

/**
 * 带令牌的直达链接（用户主动索取才回显；status 里永远只有掩码）。
 * 未监听时后端回 409 —— 绝不返回一个打开是空白的地址。
 */
export function getShareInvite(): Promise<{ url: string }> {
  return daemonRequest<{ url: string }>('/api/share/invite', {
    method: 'POST',
    body: '{}',
  })
}

/** 主动放行入站（必要时弹一次 UAC）；返回写后 status。 */
export function allowShareFirewall(): Promise<ShareStatus> {
  return daemonRequest<ShareStatus>('/api/share/firewall/allow', {
    method: 'POST',
    body: '{}',
  })
}

export function getShareAccessEvents(
  limit = 100,
): Promise<{ events: ShareAccessEvent[] }> {
  return daemonRequest<{ events: ShareAccessEvent[] }>(
    `/api/share/access-events?limit=${limit}`,
  )
}

/**
 * 网卡下拉复用 `/api/interfaces` 唯一真源（规格 §0）。
 * 共享只接受「已连接且有 IPv4」的网卡：无 IP / 回环 / 断开的一律不进候选，
 * 前端不提供「全部网卡 / 0.0.0.0」这类选项。
 */
export async function listShareInterfaces(): Promise<NetworkInterface[]> {
  const v = await listInterfaces()
  return [v.primary, ...v.secondaries]
    .filter((n): n is NetworkInterface => Boolean(n))
    .filter((n) => n.connected && typeof n.ip === 'string' && n.ip.length > 0)
}
