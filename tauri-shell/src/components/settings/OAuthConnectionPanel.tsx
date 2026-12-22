/**
 * BUG-1390：第三方 OAuth 2.0 授权（Auth Code + PKCE）连接面板。
 *
 * 唯一实现，落在 设置 → OAuth 授权（`oauthConnection`）分区。四条需求对应：
 *   ① 第三方授权登录 —— 不再收账号密码，走引擎 PKCE + 回环回调。
 *   ② 授权站点后台设置 —— OAuth 客户端注册在对端后台完成（BUG-493）。
 *   ③ 跳转授权站点设置 —— 打开 OAuth 客户端管理页。
 *   ④ 整套流程有入口 —— 本分区即入口，连接后上传面板启用。
 *
 * 授权码流：点「连接 OAuth 服务」→ POST /api/oauth/connect 拿到带真实回环端口的
 * `authorizeUrl` → 系统浏览器打开 → 用户同意后对端 302 回环回调 → 引擎换 token
 * 落凭据库 → 本面板有界轮询 `/api/oauth/status` 直到已连接或拿到失败原因。
 *
 * 安全纪律：token 只在系统凭据库，前端不持有、不回显；这里只显示状态与用户标识。
 */
import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useTranslation } from '../../i18n'
import {
  oauthConnect,
  oauthDisconnect,
  oauthStatus,
  OAUTH_ADMIN_CLIENTS_PATH,
  type OAuthConnectionState,
} from '../../api/media'
import { isTauri } from '../../lib/env'

export type { OAuthConnectionState }

/** 授权站点后台 OAuth 客户端管理页路径（SPA 路由 `/admin/settings/oauth`）。 */
export const OAUTH_SETTINGS_PATH = OAUTH_ADMIN_CLIENTS_PATH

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

export function OAuthConnectionPanel() {
  const { t } = useTranslation()
  const [baseUrl, setBaseUrl] = useState('')
  const [state, setState] = useState<OAuthConnectionState>({ connected: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    let alive = true
    oauthStatus()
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

  const openOAuthSettings = async () => {
    const base = baseUrl.trim().replace(/\/$/, '')
    if (!base) {
      setError(t('oauth.needBaseUrl'))
      return
    }
    // 真浏览器打开（用户裁定：判据真浏览器打开看，不用 401 推断）。
    await openExternal(`${base}${OAUTH_SETTINGS_PATH}`)
  }

  const connect = async () => {
    const base = baseUrl.trim()
    if (!base) {
      setError(t('oauth.needBaseUrl'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const start = await oauthConnect(base)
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
        const s = await oauthStatus()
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
      if (outcome === 'timeout' && aliveRef.current) setError(t('oauth.timeout'))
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
      await oauthDisconnect()
      setState(await oauthStatus())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const statusText = busy
    ? t('oauth.authorizing')
    : state.connected
      ? state.user
        ? t('oauth.connectedAs').replace('{user}', state.user)
        : t('oauth.connected')
      : t('oauth.notConnected')

  return (
    <div className="mx-auto max-w-2xl space-y-4" data-sec="oauthConnection" data-testid="oauth-connection-panel">
      <div>
        <h3 className="text-lg font-semibold text-fg-strong">{t('sec.oauthConnection')}</h3>
        <p className="text-[12px] text-muted">{t('sec.oauthConnection.desc')}</p>
      </div>

      <label className="flex flex-col gap-1 text-[12px] text-muted">
        {t('oauth.baseUrl')}
        <Input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://example.com"
          data-testid="oauth-base-url"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={openOAuthSettings} data-testid="oauth-open-settings">
          {t('oauth.openSettings')}
        </Button>
        {state.connected ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={disconnect} data-testid="oauth-disconnect">
            {t('oauth.disconnect')}
          </Button>
        ) : (
          <Button size="sm" disabled={busy || !baseUrl.trim()} onClick={connect} data-testid="oauth-connect">
            {busy ? t('oauth.connecting') : t('oauth.connect')}
          </Button>
        )}
      </div>

      <div className="text-[12px] text-fg-mid" data-testid="oauth-status">
        {statusText}
      </div>

      {error ? (
        <div className="rounded-md border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-[12px] text-status-danger" data-testid="oauth-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  )
}
