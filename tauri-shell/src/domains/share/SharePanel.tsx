import { useCallback, useEffect, useState } from 'react'
import { Copy, RefreshCw, Settings2, ShieldCheck } from 'lucide-react'
import { ShareIcon } from './ShareIcon'
import { ShareConfirmDialog } from './ShareConfirmDialog'
import { useShare } from './useShare'
import { useTranslation } from '../../i18n'
import { Badge } from '../../components/ui/badge'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/select'
import { SectionCard, SectionDesc, SectionTitle } from '../../components/ui/section-card'
import { PageTemplate } from '../../shell/PageTemplate'
import { copyToClipboard } from '../../lib/env'
import { refreshWithFeedback } from '../../lib/refreshFeedback'
import { listShareInterfaces, type ShareFirewall, type ShareStatus } from '../../api/share'
import type { NetworkInterface } from '../../types'

/**
 * 共享域（M5 服务级，规格 `docs/design/specs/feature-share.md`）。
 *
 * BUG-1038 重构（用户裁定 2026-11-16）：共享页从「只读展示」升级为**除总开关外的
 * 唯一配置面** —— 网卡 / 端口 / 地址 / 访问链接 / 防火墙 / 令牌 / 访问记录全部在这里；
 * 设置·共享只保留一枚总开关 + 跳转出口。开关本身即状态，本页只读展示启用态徽标。
 *
 * 单一控制面：开/关只在设置·共享的 Switch；本页不发 `{enabled}` 写，只写待生效配置
 * （网卡/端口）。后端 `validate_enable` 要求启用时 bind_interface 已在配置中 ⇒ 在本页
 * 先「保存设置」写网卡/端口，再去设置开开关即可启用。
 *
 * 刷新模型（§5）：挂载读一次；写操作成功后由 `reloadAfterWrite` 自动回读，无手动刷新按钮。
 * enabled 只认 `GET /api/share/status`。
 */
export function SharePanel({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation()
  const share = useShare()
  const [confirm, setConfirm] = useState<'rotate' | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const copy = async (key: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopied(key)
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1600)
    }
  }

  const status = share.status
  const enabled = status?.enabled === true

  return (
    <PageTemplate testId="share-panel">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 pb-4">
          {/* 页内标题行 */}
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <ShareIcon />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-fg-strong">{t('share.title')}</p>
              <SectionDesc>{t('share.readOnlyHint')}</SectionDesc>
            </div>
            {status ? (
              <Badge variant={enabled ? 'success' : 'secondary'} data-testid="share-status-badge">
                {enabled ? t('share.on') : t('share.off')}
              </Badge>
            ) : null}
          </div>

          {share.error ? (
            <div
              className="rounded-lg border border-danger/30 bg-danger/10 p-4"
              data-testid="share-error"
            >
              <p className="text-[13px] font-medium text-danger">{t('share.error')}</p>
              <p className="mt-1 break-all text-[12px] leading-relaxed text-danger/90">{share.error}</p>
              <Button
                className="mt-3"
                variant={TONE_VARIANT.secondary}
                size="sm"
                onClick={() => void share.reload()}
                data-testid="share-retry"
              >
                {t('share.retry')}
              </Button>
            </div>
          ) : null}

          {share.actionError ? (
            <div
              className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger"
              data-testid="share-action-error"
            >
              {share.actionError}
            </div>
          ) : null}

          {share.loading && !status ? (
            <p className="py-10 text-center text-[13px] text-muted">{t('share.loading')}</p>
          ) : null}

          {/* 网卡 / 端口配置（从设置迁入，BUG-1038）：任何状态都可配置 */}
          {status ? (
            <BindConfigCard share={share} />
          ) : null}

          {/* 关闭态：onboarding 卡 + 去设置开启（开关在设置里） */}
          {!share.loading && status && !enabled ? (
            <SectionCard gap="sm">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
                <div className="min-w-0">
                  <SectionTitle>{t('share.disabled.title')}</SectionTitle>
                  <SectionDesc>{t('share.disabled.desc')}</SectionDesc>
                </div>
              </div>
              <Button
                variant={TONE_VARIANT.primary}
                size="default"
                onClick={onOpenSettings}
                data-testid="share-go-settings"
              >
                <Settings2 className="h-4 w-4" aria-hidden />
                {t('share.goSettings')}
              </Button>
            </SectionCard>
          ) : null}

          {enabled && status ? (
            <>
              {/* 服务地址 + 监听事实 */}
              <SectionCard gap="sm">
                <SectionTitle>{t('share.lanUrl')}</SectionTitle>
                <SectionDesc>{t('share.urlHint')}</SectionDesc>
                {status.url ? (
                  <div className="flex items-center gap-2">
                    <code
                      className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong"
                      data-testid="share-url"
                    >
                      {status.url}
                    </code>
                    <Button
                      variant={TONE_VARIANT.subtle}
                      size="sm"
                      onClick={() => void copy('url', status.url ?? '')}
                      data-testid="share-copy-url"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      {copied === 'url' ? t('share.copied') : t('share.copy')}
                    </Button>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant={TONE_VARIANT.toolbar}
                    size="sm"
                    onClick={async () => {
                      const url = await share.inviteLink()
                      if (url) await copy('invite', url)
                    }}
                    data-testid="share-copy-invite"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden />
                    {copied === 'invite' ? t('share.copied') : t('share.copyInvite')}
                  </Button>
                  <span className="text-[12px] text-muted">{t('share.copyInvite.hint')}</span>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-1 text-[12px]">
                  <div>
                    <p className="text-muted">{t('share.listener')}</p>
                    <p className="mt-0.5 text-fg-mid">
                      {status.listener ? `${status.listener.ip}:${status.listener.port}` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted">{t('share.activeConnections')}</p>
                    <p className="mt-0.5 text-fg-mid">{status.active_connections}</p>
                  </div>
                  <div>
                    <p className="text-muted">{t('share.firewall.label')}</p>
                    <p className="mt-0.5 text-fg-mid">{firewallLabel(t, status.firewall)}</p>
                  </div>
                  <div>
                    <p className="text-muted">{t('share.lastEnabledAt')}</p>
                    <p className="mt-0.5 text-fg-mid">{fmtTime(status.last_enabled_at)}</p>
                  </div>
                  <div>
                    <p className="text-muted">{t('share.tokenRotatedAt')}</p>
                    <p className="mt-0.5 text-fg-mid">{fmtTime(status.token_last_rotated_at)}</p>
                  </div>
                </div>
                <FirewallRow status={status} share={share} />
              </SectionCard>

              {/* 令牌：掩码常显；完整值只在用户点「显示令牌」时读出（BUG-1027） */}
              <SectionCard gap="sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <SectionTitle>{t('share.token')}</SectionTitle>
                    <SectionDesc>{t('share.token.hint')}</SectionDesc>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant={TONE_VARIANT.toolbar}
                      size="sm"
                      onClick={share.revealed ? share.hideRevealed : () => void share.reveal()}
                      disabled={!status}
                      data-testid="share-reveal-token"
                    >
                      {share.revealed ? t('share.hideToken') : t('share.revealToken')}
                    </Button>
                    <Button
                      variant={TONE_VARIANT.danger}
                      size="sm"
                      onClick={() => setConfirm('rotate')}
                      disabled={share.busy || !status}
                      data-testid="share-rotate-token"
                    >
                      {t('share.resetToken')}
                    </Button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <code
                    className="min-w-0 flex-1 break-all rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong"
                    data-testid="share-token-value"
                  >
                    {share.revealed ? share.revealed.token : (status.token_mask ?? '—')}
                  </code>
                  {share.revealed ? (
                    <Button
                      variant={TONE_VARIANT.subtle}
                      size="sm"
                      onClick={() => void copy('token', share.revealed?.token ?? '')}
                      data-testid="share-copy-token"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      {copied === 'token' ? t('share.copied') : t('share.copy')}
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
                    data-testid="share-token-note"
                  >
                    {share.revealed.source === 'rotate'
                      ? t('share.revealedToken.hint')
                      : t('share.tokenRead.hint')}
                  </p>
                ) : null}
              </SectionCard>

              {/* 访问记录（启用态才有；无记录显示空态，不报错） */}
              <SectionCard gap="sm">
                <div className="flex items-center justify-between gap-2">
                  <SectionTitle>{t('share.events')}</SectionTitle>
                  <Button
                    variant={TONE_VARIANT.subtle}
                    size="sm"
                    onClick={() => void refreshWithFeedback(t('share.refresh'), () => void share.refreshEvents())}
                    data-testid="share-refresh-events"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    {t('share.refresh')}
                  </Button>
                </div>
                {share.events.length === 0 ? (
                  <p className="py-4 text-center text-[12px] text-muted" data-testid="share-empty-events">
                    {t('share.emptyEvents')}
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-left text-[12px]">
                      <thead className="sticky top-0 bg-surface text-muted">
                        <tr>
                          <th className="py-1.5 pr-2 font-medium">{t('share.colTime')}</th>
                          <th className="py-1.5 pr-2 font-medium">{t('share.colIp')}</th>
                          <th className="py-1.5 pr-2 font-medium">{t('share.colPath')}</th>
                          <th className="py-1.5 font-medium">{t('share.colResult')}</th>
                        </tr>
                      </thead>
                      <tbody className="text-fg-mid">
                        {share.events.map((e, i) => (
                          <tr key={`${e.time}-${e.ip}-${e.path}-${i}`} className="border-t border-border-subtle/60">
                            <td className="py-1.5 pr-2 whitespace-nowrap">{fmtTime(e.time)}</td>
                            <td className="py-1.5 pr-2 whitespace-nowrap">{e.ip}</td>
                            <td className="max-w-[14rem] truncate py-1.5 pr-2" title={e.path}>{e.path}</td>
                            <td className={`py-1.5 ${e.status === 401 ? 'text-danger' : ''}`}>{e.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </SectionCard>
            </>
          ) : null}
        </div>
      </div>

      {confirm ? (
        <ShareConfirmDialog
          kind={confirm}
          busy={share.busy}
          onCancel={() => setConfirm(null)}
          onAccept={() => {
            void share.rotate().then((ok) => {
              if (ok) setConfirm(null)
            })
          }}
        />
      ) : null}
    </PageTemplate>
  )
}

/** epoch 秒 → 本地可读时间；`null` = 「从未」，不显示 1970。 */
function fmtTime(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return '—'
  return new Date(sec * 1000).toLocaleString()
}

/** 入站放行读数的人话（只读展示；放行动作在 FirewallRow 里就地提供）。 */
function firewallLabel(t: (k: string) => string, fw: ShareFirewall | null | undefined): string {
  switch (fw?.state) {
    case 'allowed':
      return t('share.firewall.allowed')
    case 'not_needed':
      return t('share.firewall.notNeeded')
    case 'denied':
      return t('share.firewall.denied')
    case 'failed':
      return t('share.firewall.failed')
    case 'unsupported':
      return t('share.firewall.unsupported')
    default:
      return '—'
  }
}

/**
 * 网卡 / 端口配置卡（从设置迁入，BUG-1038）。只写待生效配置（`PUT` 不带 enabled），
 * 不启停服务 —— 总开关在设置页。启用前必须在此选中网卡并保存。
 */
function BindConfigCard({ share }: { share: ReturnType<typeof useShare> }) {
  const { t } = useTranslation()
  const [interfaces, setInterfaces] = useState<NetworkInterface[]>([])
  const [ifaceFailed, setIfaceFailed] = useState(false)
  const [iface, setIface] = useState<string | null>(null)
  const [port, setPort] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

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

  const onSave = () => {
    const n = Number(port)
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      setLocalError(t('share.invalidPort'))
      return
    }
    if (!iface) {
      setLocalError(t('share.requireInterface'))
      return
    }
    setLocalError(null)
    void share.apply({ bind_interface: iface, port: n })
  }

  return (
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
        testId="share-interface"
        ariaLabel={t('share.bindInterface')}
      />
      {ifaceFailed ? (
        <div className="flex items-center gap-2">
          <Button
            variant={TONE_VARIANT.subtle}
            size="sm"
            onClick={() => void loadInterfaces()}
            data-testid="share-iface-retry"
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
            data-testid="share-port"
          />
        </label>
        <Button
          variant={TONE_VARIANT.subtle}
          size="sm"
          onClick={onSave}
          disabled={share.busy || !share.config}
          data-testid="share-save"
        >
          {t('share.save')}
        </Button>
      </div>
      {localError ? <p className="text-[12px] text-danger">{localError}</p> : null}
      <SectionDesc>{t('share.saveHint')}</SectionDesc>
    </SectionCard>
  )
}

/** 入站放行：未放行时给「放行入站」动作（必要时弹一次 UAC），已放行只给结论。 */
function FirewallRow({ status, share }: { status: ShareStatus | null; share: ReturnType<typeof useShare> }) {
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
    <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3" data-testid="share-firewall">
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
          data-testid="share-firewall-allow"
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
