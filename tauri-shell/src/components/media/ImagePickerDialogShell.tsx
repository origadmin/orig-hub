import type { ReactNode } from 'react'
import { useTranslation } from '../../i18n'
import { DialogShell } from '../ui/dialog'

// 统一外壳向业务方再导出同一关闭原语（唯一实现，禁止自绘第二套）。
export { DialogShell }

/**
 * 图片选择对话框的**唯一外壳**（统一化原语）。
 *
 * 起因：此前「更换主图」在 SeriesDetail 里内联自绘一套遮罩/容器/标题/底部按钮，
 * 「详情挂图」另用 EpisodeImagePickerDialog 自绘第二套 —— 遮罩浓度、标题标签
 * (p vs h2)、关闭方式、按钮排布全不一样。同一「从媒体库挑一张/几张图」的动作
 * 出现两套实现，是结构性重复；后续任何一条改样式都会让另一条继续漂移。
 *
 * 本组件只管**外壳契约**：遮罩浓度、容器尺寸、标题层级、右上角关闭、内容区、
 * 底部动作区。业务差异（单选/多选、受体切换、层切换、缩略图降级）由 children
 * 与 footer 表达，不在这里长第二套分支。
 *
 * BUG-560：关闭语义统一收口到 `DialogShell` —— 遮罩层不再带任何 onClick，
 * 关闭只走右上角可见 ✕（dialog-close）/ Esc / footer 里的显式按钮。
 * `image-picker-close` 作为关闭按钮内的别名 span 保留（验收脚本按该 testid
 * 执行 DOM click，冒泡到按钮即关闭），与 `dialog-close` 各占一个元素、互不冲突。
 */
export function ImagePickerDialogShell(props: {
  title: string
  hint?: string
  onClose: () => void
  /** 点遮罩是否允许关闭（保存中应传 false）；本原语遮罩始终不点关。 */
  overlayClosable?: boolean
  /** 业务方挂在面板上的 testid，验收脚本据此定位具体那一条路径。 */
  testId: string
  footer: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const { title, hint, onClose, overlayClosable = false, testId, footer, children } = props
  return (
    <DialogShell
      title={title}
      onClose={onClose}
      overlayClosable={overlayClosable}
      testId="image-picker-shell"
      panelTestId={testId}
      closeAriaLabel={t('media.lightbox.close')}
      closeAliases={['image-picker-close']}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      shellClassName="relative flex max-h-[80vh] w-full max-w-2xl flex-col rounded-lg border border-border-subtle bg-surface p-4 shadow-2xl"
    >
      <div className="mb-2 flex items-center justify-between pr-10">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-fg-strong">{title}</h2>
          {hint ? <p className="mt-0.5 text-[12px] text-muted">{hint}</p> : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      {/* 动作区必须画在面板内（DialogShell 不再提供面板外的 footer 插槽）。 */}
      <div className="mt-3 flex items-center justify-between gap-2">{footer}</div>
    </DialogShell>
  )
}
