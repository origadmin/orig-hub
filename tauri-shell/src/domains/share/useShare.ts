import { useCallback, useEffect, useState } from 'react'
import {
  allowShareFirewall,
  getShareAccessEvents,
  getShareConfig,
  getShareInvite,
  getShareStatus,
  getShareToken,
  putShareConfig,
  rotateShareToken,
  type ShareAccessEvent,
  type ShareConfig,
  type ShareConfigPatch,
  type ShareStatus,
} from '../../api/share'

/**
 * 共享状态的**唯一读写入口**（规格 §5：零轮询）。
 *
 * 触发重取只有三处：挂载（进入共享域 / 进入设置·共享区块）、任何写操作成功后、
 * 用户显式重试失败读数。共享页与设置区块各挂一份，但都读同一组后端端点 ——
 * enabled 的真源永远是 `GET /api/share/status`，前端不自行推导。
 *
 * 错误分两档：`error` = 读数整体失败（页面必须显示「读不到」，绝不假装成「已关闭」）；
 * `actionError` = 某次写操作失败（保留当前读数，就地报错，不清空界面）。
 */
export function useShare() {
  const [status, setStatus] = useState<ShareStatus | null>(null)
  const [config, setConfig] = useState<ShareConfig | null>(null)
  const [events, setEvents] = useState<ShareAccessEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  /**
   * 当前展示的完整令牌 + 它的来源（BUG-1027）。
   *
   * `read` = 用户点「显示令牌」读出来的（**不换新**，已发出的链接照旧有效）；
   * `rotate` = 刚重置出来的新令牌（旧令牌已失效）。两者文案不同，因为「要不要紧」不同。
   */
  const [revealed, setRevealed] = useState<{
    token: string
    source: 'rotate' | 'read'
  } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [s, c] = await Promise.all([getShareStatus(), getShareConfig()])
      setStatus(s)
      setConfig(c)
      if (s.enabled) {
        const e = await getShareAccessEvents().catch(() => ({ events: [] }))
        setEvents(e.events)
      } else {
        setEvents([])
      }
    } catch (e) {
      // daemon 不可达 ≠ 共享已关闭：清空读数，让页面走错误态而不是 onboarding。
      setStatus(null)
      setConfig(null)
      setEvents([])
      setError(briefError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /** 写操作成功后立刻回读 status（+ 启用态的访问记录），不靠本地乐观更新。 */
  const reloadAfterWrite = useCallback(async (s: ShareStatus) => {
    setStatus(s)
    const c = await getShareConfig().catch(() => null)
    if (c) setConfig(c)
    if (s.enabled) {
      const e = await getShareAccessEvents().catch(() => ({ events: [] }))
      setEvents(e.events)
    } else {
      setEvents([])
    }
  }, [])

  const apply = useCallback(
    async (patch: ShareConfigPatch): Promise<boolean> => {
      setBusy(true)
      setActionError(null)
      try {
        const s = await putShareConfig(patch)
        await reloadAfterWrite(s)
        return true
      } catch (e) {
        setActionError(briefError(e))
        return false
      } finally {
        setBusy(false)
      }
    },
    [reloadAfterWrite],
  )

  const rotate = useCallback(async (): Promise<boolean> => {
    setBusy(true)
    setActionError(null)
    try {
      const { token } = await rotateShareToken()
      setRevealed({ token, source: 'rotate' })
      const s = await getShareStatus()
      setStatus(s)
      return true
    } catch (e) {
      setActionError(briefError(e))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  /**
   * 读取完整令牌（只读，不换新）。失败就地报错并保持掩码 ——
   * 绝不把「读失败」渲染成「令牌是空的」。
   */
  const reveal = useCallback(async (): Promise<boolean> => {
    setActionError(null)
    try {
      const { token } = await getShareToken()
      setRevealed({ token, source: 'read' })
      return true
    } catch (e) {
      setActionError(briefError(e))
      return false
    }
  }, [])

  const refreshEvents = useCallback(async () => {
    if (!status?.enabled) return
    const e = await getShareAccessEvents().catch(() => ({ events: [] }))
    setEvents(e.events)
  }, [status?.enabled])

  /**
   * 取一次带令牌的直达链接（只在用户点击「复制访问链接」时调）。
   * 失败返回 null 并就地报错 —— 绝不返回一个「打开是空白」的地址。
   */
  const inviteLink = useCallback(async (): Promise<string | null> => {
    setActionError(null)
    try {
      const { url } = await getShareInvite()
      return url
    } catch (e) {
      setActionError(briefError(e))
      return null
    }
  }, [])

  /** 主动放行入站（可能弹一次 UAC），成功后用返回值刷新读数。 */
  const allowFirewall = useCallback(async (): Promise<boolean> => {
    setBusy(true)
    setActionError(null)
    try {
      const s = await allowShareFirewall()
      setStatus(s)
      return true
    } catch (e) {
      setActionError(briefError(e))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  return {
    status,
    config,
    events,
    loading,
    error,
    busy,
    actionError,
    revealed,
    reveal,
    hideRevealed: () => setRevealed(null),
    reload: load,
    refreshEvents,
    apply,
    rotate,
    inviteLink,
    allowFirewall,
  }
}

/** 有界错误摘要：剥掉 `[GET http://…]` 这类内部定位串并限长，界面不直出原始报文。 */
function briefError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/\s*\[[A-Z]+\s+http[^\]]*\]/g, '').trim().slice(0, 160) || 'unknown error'
}
