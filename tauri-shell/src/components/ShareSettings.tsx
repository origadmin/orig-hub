import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useTranslation } from '../i18n'
import { useShare } from '../domains/share/useShare'
import { ShareConfirmDialog } from '../domains/share/ShareConfirmDialog'
import { SectionDesc, SectionTitle } from './ui/section-card'
import { Button, TONE_VARIANT } from './ui/button'
import { Switch } from './ui/switch'

/**
 * 设置 → 共享（BUG-1038 重构）：**只有一个总开关 + 一个跳转出口**。
 *
 * 用户裁定（2026-11-16）：「右上角双状态多余设计，开关本身就代表状态。设置里面
 * 应该一个开关，剩余的是跳转到共享，其他任何功能都是共享里面设置的。」
 *
 * 因此本区块刻意做到最薄：
 *  - **开关本身即状态**，不再渲染「已开启 / 已关闭」徽标（那曾是双状态）；
 *  - 网卡 / 端口 / 地址 / 访问链接 / 防火墙 / 令牌 / 访问记录全部收拢到共享域，
 *    设置里一行配置都不放；
 *  - 启用写 `{enabled}`：后端用已持久化的 bind_interface/port；若还没配置，
 *    后端会回明确错误，这里就地提示去共享页配置（不在此处另起一套表单）。
 *
 * 开关与共享页读同一份 `GET /api/share/status`（单一控制面），前端不各存 enabled。
 */
export function ShareSettings({ onOpenShare }: { onOpenShare?: () => void }) {
  const { t } = useTranslation()
  const share = useShare()
  const [confirm, setConfirm] = useState<'stop' | null>(null)

  const status = share.status
  const enabled = status?.enabled === true

  const onToggle = (next: boolean) => {
    if (!next) {
      setConfirm('stop')
      return
    }
    // 发 enabled + 已持久化的端口：后端 validate_enable 要求启用请求带显式端口
    // （`!has_explicit_port && !listening` ⇒ 400），网卡则取已存配置。
    // 端口/网卡在共享页「保存设置」写入；没配过就以 actionError + 指路共享页处理，
    // 不在这里复制一套配置表单（BUG-1038 单一控制面）。
    const port = share.config?.port
    if (!share.config?.bind_interface || !port) {
      void share.apply({ enabled: true })
      return
    }
    void share.apply({ enabled: true, port })
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4" data-sec="share">
      <div>
        <h3 className="text-lg font-semibold text-fg-strong">{t('share.title')}</h3>
        <SectionDesc>{t('share.service.hint')}</SectionDesc>
      </div>

      {share.error ? (
        <div className="rounded-lg border border-danger/30 bg-danger/10 p-4" data-testid="share-settings-error">
          <p className="text-[13px] font-medium text-danger">{t('share.error')}</p>
          <p className="mt-1 break-all text-[12px] leading-relaxed text-danger/90">{share.error}</p>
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

      {share.actionError ? (
        <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger" data-testid="share-settings-action-error">
          {share.actionError}
          <span className="mt-1 block text-fg-mid">{t('share.configureFirst')}</span>
        </div>
      ) : null}

      {/* 唯一控制面：开关本身即状态，无第二处状态徽标 */}
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-2/40 px-4 py-3" data-testid="share-settings-row">
        <div className="min-w-0">
          <SectionTitle>{t('share.service')}</SectionTitle>
          <SectionDesc>{t('share.goShare.hint')}</SectionDesc>
        </div>
        <Switch
          checked={enabled}
          onChange={onToggle}
          disabled={!status || share.busy || share.loading}
          data-testid="share-settings-switch"
        />
      </div>

      <Button
        variant={TONE_VARIANT.toolbar}
        size="default"
        onClick={onOpenShare}
        disabled={!onOpenShare}
        data-testid="share-settings-go-share"
      >
        <ArrowUpRight className="h-4 w-4" aria-hidden />
        {t('share.goShare')}
      </Button>

      {confirm ? (
        <ShareConfirmDialog
          kind="stop"
          busy={share.busy}
          onCancel={() => setConfirm(null)}
          onAccept={() => {
            void share.apply({ enabled: false }).then((ok) => {
              if (ok) setConfirm(null)
            })
          }}
        />
      ) : null}
    </div>
  )
}
