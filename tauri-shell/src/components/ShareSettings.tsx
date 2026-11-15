import { useCallback, useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { useTranslation } from '../i18n'
import { useShare } from '../domains/share/useShare'
import { ShareConfirmDialog } from '../domains/share/ShareConfirmDialog'
import { listShareInterfaces, type ShareStatus } from '../api/share'
import type { NetworkInterface } from '../types'
import { Badge } from './ui/badge'
import { Button, TONE_VARIANT } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect } from './ui/select'
import { Switch } from './ui/switch'
import { SectionCard, SectionDesc, SectionTitle } from './ui/section-card'
import { copyToClipboard } from '../lib/env'

/**
 * 设置 → 共享（M5 服务级，规格 `docs/design/specs/feature-share.md` §0 / §2 / §4）。
 *
 * 这里是**第一级「服务」生命周期**：总开关、网卡、端口、令牌。
 * 与共享页的开关同源同值（都读 `GET /api/share/status`），前端不各存一份 enabled。
 *
 * 硬约束：
 *  - 启用必须同时带**显式选中的网卡 IP** + 端口；没有选中就不发请求，就地报错，
 *    绝不替用户默认绑 0.0.0.0（§6）。
 *  - 「保存设置」只写待生效配置，不自动启用（`PUT` 不带 enabled）。
 *  - 停用 / 重置令牌走二次确认；取消不改状态。
 *  - 不画第二级「共享目标」的任何可点控件（M6 / BUG-303 不在本轮）。
 */
export function ShareSettings() {
  const { t } = useTranslation()
  const share = useShare()
  const [interfaces, setInterfaces] = useState<NetworkInterface[]>([])
  const [ifaceFailed, setIfaceFailed] = useState(false)
  const [iface, setIface] = useState<string | null>(null)
  const [port, setPort] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'stop' | 'rotate' | null>(null)
  const [copied, setCopied] = useState(false)
  const [copiedInvite, setCopiedInvite] = useState(false)
  const [copiedToken, setCopiedToken] = useState(false)

  /**
   * 网卡候选的真源是 `/api/interfaces`。**取不到 ≠ 没有**：daemon 正在重启时这里
   * 会失败一次，若把它画成「没有可用的网卡」，用户会以为机器没网卡、也就无法启用共享。
   * 所以失败单独留一个可重试的错误位，不落进「空列表」那一种表达。
   */
  const loadInterfaces = useCallback(async () => {
    try {
      const list = await listShareInterfaces()
      setInterfaces(list)
      setIfaceFailed(false)
    } catch (_e) {
      setInterfaces([])
      setIfaceFailed(true)
    }
  }, [])

  useEffect(() => {
    void loadInterfaces()
  }, [loadInterfaces])

  // 配置只在挂载 / 写后回读时变化；这两处才把本地表单对齐到后端真值。
  // 后端未显式选过网卡（bind_interface 为空）时，默认落到「主网卡」，
  // 否则启用会卡在「网卡未绑定」且用户毫无头绪（BUG-1016 衍生 UX）。
  useEffect(() => {
    if (!share.config) return
    const cfgIface = share.config.bind_interface
    if (cfgIface) {
      setIface(cfgIface)
    } else if (interfaces.length) {
      const def = interfaces.find((n) => n.is_default) ?? interfaces[0]
      setIface(def.ip ?? null)
    }
    setPort(String(share.config.port))
  }, [share.config, interfaces])

  const status = share.status
  const enabled = status?.enabled === true

  const validPort = (): number | null => {
    const n = Number(port)
    if (!Number.isInteger(n) || n < 1 || n > 65535) return null
    return n
  }

  const requireParams = (): { ip: string; port: number } | null => {
    if (!iface) {
      setLocalError(t('share.requireInterface'))
      return null
    }
    const p = validPort()
    if (p === null) {
      setLocalError(t('share.invalidPort'))
      return null
    }
    setLocalError(null)
    return { ip: iface, port: p }
  }

  const onToggle = (next: boolean) => {
    if (next) {
      const p = requireParams()
      if (!p) return
      void share.apply({
        enabled: true,
        bind_interface: p.ip,
        port: p.port,
      })
    } else {
      setConfirm('stop')
    }
  }

  const onSave = () => {
    const p = requireParams()
    if (!p) return
    void share.apply({ bind_interface: p.ip, port: p.port })
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6" data-sec="share">
      <div>
        <h3 className="text-lg font-semibold text-fg-strong">{t('share.title')}</h3>
        <SectionDesc>{t('share.readOnlyHint')}</SectionDesc>
      </div>

      {share.error ? (
        <div className="rounded-lg border border-danger/30 bg-danger/10 p-4" data-testid="share-settings-error">
          <p className="text-[13px] font-medium text-danger">{t('share.error')}</p>
          <p className="mt-1 break-all text-[12px] text-danger/90">{share.error}</p>
          <Button
            className="mt-3"
            variant={TONE_VARIANT.secondary}
            size="sm"
            onClick={() => void share.reload()}
            data-testid="share-settings-retry"
          >
            {t('share.retry')}
          </Button>
        </div>
      ) : null}

      {(share.actionError || localError) ? (
        <p className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger" data-testid="share-settings-action-error">
          {localError ?? share.actionError}
        </p>
      ) : null}

      {/* 网卡 / 端口：先配网络，再开服务（操作习惯：配置在开关之上） */}
      <SectionCard gap="sm">
        <SectionTitle>{t('share.bindInterface')}</SectionTitle>
        <SectionDesc>{t('share.bindInterface.hint')}</SectionDesc>
        <NativeSelect
          value={iface}
          onChange={setIface}
          options={interfaces.map((n) => ({
            value: n.ip ?? '',
            label: `${n.name} · ${n.ip}`,
            rightLabel: n.is_default ? t('share.primaryNic') : undefined,
          }))}
          placeholder={
            ifaceFailed
              ? t('share.ifaceFailed')
              : interfaces.length
                ? t('share.noInterface')
                : t('share.noInterfaceOption')
          }
          disabled={!interfaces.length || share.busy}
          testId="share-settings-interface"
          ariaLabel={t('share.bindInterface')}
        />
        {ifaceFailed ? (
          <div className="flex items-center gap-2">
            <Button
              variant={TONE_VARIANT.subtle}
              size="sm"
              onClick={() => void loadInterfaces()}
              data-testid="share-settings-iface-retry"
            >
              {t('share.retry')}
            </Button>
            <span className="text-[12px] text-muted">{t('share.ifaceFailed.hint')}</span>
          </div>
        ) : null}
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className="block text-[12px] text-muted">{t('share.port')}</span>
            <Input
              className="mt-1 w-32"
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.value)}
              disabled={share.busy}
              data-testid="share-settings-port"
            />
          </label>
          <Button
            variant={TONE_VARIANT.subtle}
            size="sm"
            onClick={onSave}
            disabled={share.busy || !share.config}
            data-testid="share-settings-save"
          >
            {t('share.save')}
          </Button>
        </div>
        <SectionDesc>{t('share.saveHint')}</SectionDesc>
      </SectionCard>

      {/* 服务总开关 —— 与共享页启用态同源同值 */}
      <SectionCard gap="sm">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <SectionTitle>{t('share.service')}</SectionTitle>
            <SectionDesc>{t('share.service.hint')}</SectionDesc>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {status ? (
              <Badge variant={enabled ? 'success' : 'secondary'} data-testid="share-settings-status">
                {enabled ? t('share.on') : t('share.off')}
              </Badge>
            ) : null}
            <Switch
              checked={enabled}
              onChange={onToggle}
              disabled={!status || share.busy || share.loading}
              data-testid="share-settings-switch"
            />
          </div>
        </div>
        {enabled && status?.url ? (
          <div className="flex items-center gap-2">
            {/* BUG-1026：只有一个地址（本机也用这个），不再并列「本机地址」。 */}
            <code
              className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong"
              data-testid="share-settings-url"
            >
              {status.url}
            </code>
            <Button
              variant={TONE_VARIANT.subtle}
              size="sm"
              onClick={async () => {
                if (await copyToClipboard(status.url ?? '')) {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1600)
                }
              }}
              data-testid="share-settings-copy-url"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {copied ? t('share.copied') : t('share.copy')}
            </Button>
          </div>
        ) : null}
        {enabled ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={TONE_VARIANT.toolbar}
              size="sm"
              onClick={async () => {
                const url = await share.inviteLink()
                if (url && (await copyToClipboard(url))) {
                  setCopiedInvite(true)
                  window.setTimeout(() => setCopiedInvite(false), 1600)
                }
              }}
              data-testid="share-settings-copy-invite"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {copiedInvite ? t('share.copied') : t('share.copyInvite')}
            </Button>
            <span className="text-[12px] text-muted">{t('share.copyInvite.hint')}</span>
          </div>
        ) : null}
        {enabled ? <FirewallRow status={status} share={share} /> : null}
      </SectionCard>
      <SectionCard gap="sm">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <SectionTitle>{t('share.token')}</SectionTitle>
            <SectionDesc>{t('share.token.hint')}</SectionDesc>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* BUG-1027：看一眼令牌不该付「让所有人失效」的代价。
                「显示」是只读，与「重置」是两件事，故两颗按钮各自独立。 */}
            <Button
              variant={TONE_VARIANT.toolbar}
              size="sm"
              onClick={share.revealed ? share.hideRevealed : () => void share.reveal()}
              disabled={!status}
              data-testid="share-settings-reveal-token"
            >
              {share.revealed ? t('share.hideToken') : t('share.revealToken')}
            </Button>
            <Button
              variant={TONE_VARIANT.danger}
              size="sm"
              onClick={() => setConfirm('rotate')}
              disabled={share.busy || !status}
              data-testid="share-settings-rotate"
            >
              {t('share.resetToken')}
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <code
            className="min-w-0 flex-1 break-all rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong"
            data-testid="share-settings-token-value"
          >
            {share.revealed ? share.revealed.token : (status?.token_mask ?? '—')}
          </code>
          {share.revealed ? (
            <Button
              variant={TONE_VARIANT.subtle}
              size="sm"
              onClick={async () => {
                if (await copyToClipboard(share.revealed?.token ?? '')) {
                  setCopiedToken(true)
                  window.setTimeout(() => setCopiedToken(false), 1600)
                }
              }}
              data-testid="share-settings-copy-token"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {copiedToken ? t('share.copied') : t('share.copy')}
            </Button>
          ) : null}
        </div>
        {share.revealed ? (
          <p
            className={
              share.revealed.source === 'rotate'
                ? 'rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-fg-mid'
                : 'rounded-md border border-border-subtle bg-surface-2 px-3 py-2 text-[12px] text-fg-mid'
            }
            data-testid="share-settings-token-note"
          >
            {share.revealed.source === 'rotate'
              ? t('share.revealedToken.hint')
              : t('share.tokenRead.hint')}
          </p>
        ) : null}
      </SectionCard>

      {confirm ? (
        <ShareConfirmDialog
          kind={confirm}
          busy={share.busy}
          onCancel={() => setConfirm(null)}
          onAccept={() => {
            const task =
              confirm === 'stop' ? share.apply({ enabled: false }) : share.rotate()
            void task.then((ok) => {
              if (ok) setConfirm(null)
            })
          }}
        />
      ) : null}
    </div>
  )
}

/**
 * 入站放行读数（BUG-1023）。
 *
 * 局域网可达 = 端口监听 **且** 防火墙放行；只显示前者会让「别的设备打不开」
 * 变成无法解释的谜。这里只给状态 + 一个动作：**未放行时**才有「放行入站」按钮，
 * 点击会触发一次 UAC（daemon 侧提权执行 netsh）。原始失败原因折叠在「详情」里，
 * 常驻行只有状态与动作。
 */
function FirewallRow({
  status,
  share,
}: {
  status: ShareStatus | null
  share: ReturnType<typeof useShare>
}) {
  const { t } = useTranslation()
  const fw = status?.firewall
  if (!status?.enabled || !fw) return null

  const ok = fw.state === 'allowed' || fw.state === 'not_needed'
  const label =
    fw.state === 'allowed'
      ? t('share.firewall.allowed')
      : fw.state === 'not_needed'
        ? t('share.firewall.notNeeded')
        : fw.state === 'denied'
          ? t('share.firewall.denied')
          : fw.state === 'failed'
            ? t('share.firewall.failed')
            : t('share.firewall.unsupported')

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3" data-testid="share-settings-firewall">
      <span
        className={
          ok
            ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-success'
            : 'h-1.5 w-1.5 shrink-0 rounded-full bg-warning'
        }
        aria-hidden
      />
      <span className="text-[12.5px] text-fg-mid">{label}</span>
      {!ok && fw.state !== 'unsupported' ? (
        <Button
          variant={TONE_VARIANT.toolbar}
          size="sm"
          onClick={() => void share.allowFirewall()}
          disabled={share.busy}
          data-testid="share-settings-firewall-allow"
        >
          {t('share.firewall.allow')}
        </Button>
      ) : null}
      {!ok && fw.detail ? (
        <details className="w-full">
          <summary className="cursor-pointer text-[12px] text-muted">{t('share.details')}</summary>
          <code className="mt-1 block break-all rounded-md bg-surface-2 px-2 py-1.5 text-[11.5px] text-fg-mid">
            {fw.rule} · {fw.detail}
          </code>
        </details>
      ) : null}
    </div>
  )
}
