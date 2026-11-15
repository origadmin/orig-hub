import { Button, TONE_VARIANT } from '../../components/ui/button'
import { DialogShell } from '../../components/ui/dialog'
import { useTranslation } from '../../i18n'

/**
 * 共享域危险动作的**唯一**二次确认弹层（规格 §2 第 7 项 / `dialog.md`）。
 * 遮罩不可点关闭（DialogShell 统一契约），取消与 ✕ 都不改变任何状态。
 *
 * BUG-1022：此前这里把「标题 + 正文」套了一张卡，却把两个按钮交给已删除的
 * `DialogShell.footer` 插槽渲染 —— 插槽在面板 `div` 之外，于是界面上出现
 * 三块互不相连的悬浮物（标题卡 / 取消 / 重置），没有弹窗窗口、按钮透明悬空。
 * 现在**一个面板包住标题、正文和两个按钮**，动作右对齐收在面板内。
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
    <DialogShell title={title} onClose={onCancel} testId="share-confirm">
      <div
        className="w-full rounded-lg border border-border-subtle bg-surface p-5 shadow-2xl"
        data-testid="share-confirm-panel"
      >
        <h2 className="pr-8 text-sm font-semibold text-fg-strong">{title}</h2>
        <p className="mt-2 text-[12px] leading-relaxed text-fg-mid">
          {kind === 'stop'
            ? t('share.confirmStop.body')
            : t('share.confirmRotate.body')}
        </p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button
            variant={TONE_VARIANT.secondary}
            size="sm"
            onClick={onCancel}
            disabled={busy}
            data-testid="share-confirm-cancel"
          >
            {t('share.cancel')}
          </Button>
          <Button
            variant={TONE_VARIANT.danger}
            size="sm"
            onClick={onAccept}
            disabled={busy}
            data-testid="share-confirm-accept"
          >
            {kind === 'stop' ? t('share.stop') : t('share.resetToken')}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}
