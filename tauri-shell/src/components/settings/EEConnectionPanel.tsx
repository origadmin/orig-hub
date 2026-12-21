/**
 * BUG-1390：EE 第三方授权（OAuth 2.0 Auth Code + PKCE）连接面板。
 *
 * 唯一实现，落在 设置 → EE 授权（`eeConnection`）分区。四条需求对应：
 *   ① 第三方授权登录 —— 不再收 EE 账号密码，走引擎 PKCE + 回环回调。
 *   ② EE 后台设置 —— 客户端注册在 EE 后台完成（EE 仓 BUG-493）。
 *   ③ 跳转 EE 设置 —— 「前往 EE 后台设置」打开 EE 后台 OAuth 客户端管理页。
 *   ④ 整套流程有入口 —— 本分区即入口，连接后上传面板启用。
 *
 * 安全纪律：token 只在系统凭据库，前端不持有、不回显；这里只显示状态与用户标识。
 */
import { useState } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useTranslation } from '../../i18n'
import { eeConnect, eeDisconnect, eeStatus, EE_ADMIN_CLIENTS_PATH } from '../../api/media'

export interface EEConnectionState {
  connected: boolean
  user?: string
  baseUrl?: string
}

/** EE 后台 OAuth 客户端管理页路径（与 EE 仓 BUG-493 契约一致）。 */
export const EE_SETTINGS_PATH = EE_ADMIN_CLIENTS_PATH

export function EEConnectionPanel() {
  const { t } = useTranslation()
  const [baseUrl, setBaseUrl] = useState('')
  const [state, setState] = useState<EEConnectionState>({ connected: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const openEESettings = () => {
    const target = `${baseUrl.trim().replace(/\/$/, '')}${EE_SETTINGS_PATH}`
    // 真浏览器打开（用户裁定：判据真浏览器打开看，不用 401 推断）。
    window.open(target, '_blank', 'noopener,noreferrer')
  }

  const connect = async () => {
    if (!baseUrl.trim()) {
      setError(t('ee.needBaseUrl'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = await eeConnect(baseUrl.trim())
      setState(next)
    } catch (e) {
      // 失败分支：拒绝授权 / redirect_uri 不在白名单 / code 过期，各有明确原因。
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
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
        {state.connected
          ? t('ee.connectedAs').replace('{user}', state.user ?? '')
          : t('ee.notConnected')}
      </div>

      {error ? (
        <div className="rounded-md border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-[12px] text-status-danger" data-testid="ee-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  )
}
