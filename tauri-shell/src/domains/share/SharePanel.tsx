import { useState } from 'react'
import { Copy, RefreshCw, Settings2, ShieldCheck } from 'lucide-react'
import { ShareIcon } from './ShareIcon'
import { ShareConfirmDialog } from './ShareConfirmDialog'
import { useShare } from './useShare'
import { useTranslation } from '../../i18n'
import { Badge } from '../../components/ui/badge'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { SectionCard, SectionDesc, SectionTitle } from '../../components/ui/section-card'
import { PageTemplate } from '../../shell/PageTemplate'
import { copyToClipboard } from '../../lib/env'
import type { ShareFirewall } from '../../api/share'

/**
 * 共享域（M5 服务级，规格 `docs/design/specs/feature-share.md`）。
 *
 * 与 M0 占位页的三处硬差异：
 *  1. **不再是「即将推出」**：关闭态是 onboarding（说明 + 去设置开启），
 *     启用态是真实读数（服务地址 / 网卡端口 / 令牌掩码 / 访问记录）。
 *     本页**只读展示**，开/关控制统一收口到设置·共享的 Switch（单一控制面，
 *     避免与设置开关重复控制同一个 enabled 布尔态）。
 *  2. 关闭态**零假控件**：没有「开启」开关、没有目标级的假列表 —— 目标级
 *     （库/剧集/标签各自令牌、二维码、有效期）属 M6 / BUG-303，未实现就不渲染。
 *  3. 读数失败 ≠ 已关闭：daemon 不可达走明确错误态 + 重试，绝不落到 onboarding。
 *
 * 刷新模型（§5）：挂载读一次；写操作（启停/改配置/rotate）成功后由
 * `reloadAfterWrite` 自动回读，不提供手动刷新按钮（状态徽标即唯一真源）。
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
          {/* 页内标题行（内置域的 page-title 由 ContextBar 提供，这里不重复） */}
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

          {/* 关闭态：一张 onboarding 卡，没有任何可点的假开关 */}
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
                {status.lan_url ? (
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong">
                      {status.lan_url}
                    </code>
                    <Button
                      variant={TONE_VARIANT.subtle}
                      size="sm"
                      onClick={() => void copy('url', status.lan_url ?? '')}
                      data-testid="share-copy-url"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      {copied === 'url' ? t('share.copied') : t('share.copy')}
                    </Button>
                  </div>
                ) : null}
                {status.local_url ? (
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] text-muted">{t('share.localUrl')}</p>
                      <code className="mt-0.5 block truncate text-[13px] text-fg-mid">
                        {status.local_url}
                      </code>
                    </div>
                    <Button
                      variant={TONE_VARIANT.subtle}
                      size="sm"
                      onClick={() => void copy('local', status.local_url ?? '')}
                      data-testid="share-copy-local-url"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      {copied === 'local' ? t('share.copied') : t('share.copy')}
                    </Button>
                  </div>
                ) : null}
                <SectionDesc>{t('share.localUrlHint')}</SectionDesc>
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
                {status.firewall && status.firewall.state !== 'allowed' && status.firewall.state !== 'not_needed' ? (
                  // 本页只读：这里只指路，真正放行在设置·共享（需要一次 UAC）。
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-muted">{t('share.firewall.needAllow.hint')}</span>
                    <Button
                      variant={TONE_VARIANT.toolbar}
                      size="sm"
                      onClick={onOpenSettings}
                      data-testid="share-firewall-go-settings"
                    >
                      {t('share.goSettings')}
                    </Button>
                  </div>
                ) : null}
              </SectionCard>

              {/* 令牌：掩码常显；完整值只在 rotate 当次回显一次 */}
              <SectionCard gap="sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <SectionTitle>{t('share.token')}</SectionTitle>
                    <SectionDesc>{t('share.token.hint')}</SectionDesc>
                  </div>
                  <Button
                    variant={TONE_VARIANT.danger}
                    size="sm"
                    onClick={() => setConfirm('rotate')}
                    disabled={share.busy}
                    data-testid="share-rotate-token"
                  >
                    {t('share.resetToken')}
                  </Button>
                </div>
                <code className="block rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-strong">
                  {status.token_mask ?? '—'}
                </code>
                {share.revealedToken ? (
                  <div className="rounded-md border border-warning/40 bg-warning/10 p-3" data-testid="share-token-reveal">
                    <p className="text-[12px] font-medium text-fg-strong">{t('share.revealedToken')}</p>
                    <SectionDesc>{t('share.revealedToken.hint')}</SectionDesc>
                    <div className="mt-2 flex items-center gap-2">
                      <code className="min-w-0 flex-1 break-all rounded-md bg-surface px-3 py-2 text-[13px] text-fg-strong">
                        {share.revealedToken}
                      </code>
                      <Button
                        variant={TONE_VARIANT.subtle}
                        size="sm"
                        onClick={() => void copy('token', share.revealedToken ?? '')}
                        data-testid="share-copy-token"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                        {copied === 'token' ? t('share.copied') : t('share.copy')}
                      </Button>
                    </div>
                    <Button
                      className="mt-2"
                      variant={TONE_VARIANT.toolbar}
                      size="sm"
                      onClick={share.clearRevealedToken}
                      data-testid="share-token-dismiss"
                    >
                      {t('share.tokenDismiss')}
                    </Button>
                  </div>
                ) : null}
              </SectionCard>

              {/* 访问记录（启用态才有；无记录显示空态，不报错） */}
              <SectionCard gap="sm">
                <div className="flex items-center justify-between gap-2">
                  <SectionTitle>{t('share.events')}</SectionTitle>
                  <Button
                    variant={TONE_VARIANT.subtle}
                    size="sm"
                    onClick={() => void share.refreshEvents()}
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

/** 入站放行读数的人话（只读展示；控制动作在设置·共享）。 */
function firewallLabel(
  t: (k: string) => string,
  fw: ShareFirewall | null | undefined,
): string {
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
