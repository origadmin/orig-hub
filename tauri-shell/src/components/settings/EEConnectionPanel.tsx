/**
 * BUG-1390：EE 第三方授权（OAuth 2.0 Auth Code + PKCE）连接面板。
 *
 * 唯一实现，落在 设置 → EE 授权（`eeConnection`）分区。四条需求对应：
 *   ① 第三方授权登录 —— 不再收 EE 账号密码，走引擎 PKCE + 回环回调。
 *   ② EE 后台设置 —— 客户端注册在 EE 后台完成（EE 仓 BUG-493）。
 *   ③ 跳转 EE 设置 —— 「前往 EE 后台设置」打开 EE 后台 OAuth 客户端管理页。
 *   ④ 整套流程有入口 —— 本分区即入口，连接后上传面板启用。
 *
 * 授权码流：点「连接 EE」→ POST /api/ee/connect 拿到带真实回环端口的
 * `authorizeUrl` → 系统浏览器打开 → 用户同意后 EE 302 回环回调 → 引擎换 token
 * 落凭据库 → 本面板有界轮询 `/api/ee/status` 直到已连接或拿到失败原因。
 *
 * 安全纪律：token 只在系统凭据库，前端不持有、不回显；这里只显示状态与用户标识。
 */
import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useTranslation } from '../../i18n'
import {
  eeConnect,
  eeDisconnect,
  eeStatus,
  EE_ADMIN_CLIENTS_PATH,
  type EEConnectionState,
} from '../../api/media'
import { isTauri } from '../../lib/env'

export type { EEConnectionState }

/** EE 后台 OAuth 客户端管理页路径（EE SPA 路由 `/admin/settings/oauth`）。 */
export const EE_SETTINGS_PATH = EE_ADMIN_CLIENTS_PATH

const POLL_INTERVAL_MS = 1500
const POLL_TIMEOUT_MS = 120_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 打开外部地址：桌面端走系统浏览器（opener），网页调试模式回退 window.open。 */
async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener')
      await openUrl(url)
      return
    } catch {
      /* 回退 window.open */
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function EEConnectionPanel() {
  const { t } = useTranslation()
  const [baseUrl, setBaseUrl] = useState('')
  const [state, setState] = useState<EEConnectionState>({ connected: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    let alive = true
    eeStatus()
      .then((s) => {
        if (!alive) return
        setState(s)
        if (s.baseUrl) setBaseUrl((prev) => prev || s.baseUrl || '')
        if (!s.connected && s.error) setError(s.error)
      })
      .catch(() => {
        /* 引擎不可达时保留未连接态，不阻塞面板渲染 */
      })
    return () => {
      alive = false
      aliveRef.current = false
    }
  }, [])

  const openEESettings = async () => {
    const base = baseUrl.trim().replace(/\/$/, '')
    if (!base) {
      setError(t('ee.needBaseUrl'))
      return
    }
    // 真浏览器打开（用户裁定：判据真浏览器打开看，不用 401 推断）。
    await openExternal(`${base}${EE_SETTINGS_PATH}`)
  }

  const connect = async () => {
    const base = baseUrl.trim()
    if (!base) {
      setError(t('ee.needBaseUrl'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const start = await eeConnect(base)
      setState({ connected: false, baseUrl: start.baseUrl })
      await openExternal(start.authorizeUrl)
      // 有界轮询：用户在浏览器完成授权后，引擎回环回调会把状态翻成已连接。
      const deadline = Date.now() + POLL_TIMEOUT_MS
      let outcome: 'connected' | 'error' | 'timeout' | 'unmounted' = 'timeout'
      while (aliveRef.current && Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS)
        if (!aliveRef.current) {
          outcome = 'unmounted'
          break
        }
        const s = await eeStatus()
        if (s.connected) {
          setState(s)
          outcome = 'connected'
          break
        }
        if (s.error) {
          setError(s.error)
          outcome = 'error'
          break
        }
      }
      if (outcome === 'timeout' && aliveRef.current) setError(t('ee.timeout'))
    } catch (e) {
      // 失败分支：拒绝授权 / redirect_uri 不在白名单 / code 过期，各有明确原因。
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    setError('')
    try {
      await eeDisconnect()
      setState(await eeStatus())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const statusText = busy
    ? t('ee.authorizing')
    : state.connected
      ? state.user
        ? t('ee.connectedAs').replace('{user}', state.user)
        : t('ee.connected')
      : t('ee.notConnected')

  return (
    <div className="mx-auto max-w-2xl space-y-4" data-sec="eeConnection" data-testid="ee-connection-panel">
      <div>
        <h3 className="text-lg font-semibold text-fg-strong">{t('sec.eeConnection')}</h3>
        <p className="text-[12px] text-muted">{t('sec.eeConnection.desc')}</p>
      </div>

      <label className="flex flex-col gap-1 text-[12px] text-muted">
        {t('ee.baseUrl')}
        <Input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://example.com"
          data-testid="ee-base-url"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={openEESettings} data-testid="ee-open-settings">
          {t('ee.openSettings')}
        </Button>
        {state.connected ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={disconnect} data-testid="ee-disconnect">
            {t('ee.disconnect')}
          </Button>
        ) : (
          <Button size="sm" disabled={busy || !baseUrl.trim()} onClick={connect} data-testid="ee-connect">
            {busy ? t('ee.connecting') : t('ee.connect')}
          </Button>
        )}
      </div>

      <div className="text-[12px] text-fg-mid" data-testid="ee-status">
        {statusText}
      </div>

      {error ? (
        <div className="rounded-md border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-[12px] text-status-danger" data-testid="ee-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  )
}
