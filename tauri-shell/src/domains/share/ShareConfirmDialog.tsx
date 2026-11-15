import { Button, TONE_VARIANT } from '../../components/ui/button'
import { DialogShell } from '../../components/ui/dialog'
import { useTranslation } from '../../i18n'

/**
 * 共享域危险动作的**唯一**二次确认弹层（规格 §2 第 7 项 / `dialog.md`）。
 * 遮罩不可点关闭（DialogShell 统一契约），取消与 ✕ 都不改变任何状态。
 */
export function ShareConfirmDialog({
  kind,
  busy,
  onCancel,
  onAccept,
}: {
  kind: 'stop' | 'rotate'
  busy: boolean
  onCancel: () => void
  onAccept: () => void
}) {
  const { t } = useTranslation()
  const title =
    kind === 'stop' ? t('share.confirmStop.title') : t('share.confirmRotate.title')
  return (
    <DialogShell
      title={title}
      onClose={onCancel}
      testId="share-confirm"
      footer={
        <>
          <Button
            variant={TONE_VARIANT.secondary}
            onClick={onCancel}
            disabled={busy}
            data-testid="share-confirm-cancel"
          >
            {t('share.cancel')}
          </Button>
          <Button
            variant={TONE_VARIANT.danger}
            onClick={onAccept}
            disabled={busy}
            data-testid="share-confirm-accept"
          >
            {kind === 'stop' ? t('share.stop') : t('share.resetToken')}
          </Button>
        </>
      }
    >
      <div className="rounded-xl border border-border-subtle bg-surface p-5">
        <h3 className="pr-8 text-sm font-semibold text-fg-strong">{title}</h3>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          {kind === 'stop'
            ? t('share.confirmStop.body')
            : t('share.confirmRotate.body')}
        </p>
      </div>
    </DialogShell>
  )
}
