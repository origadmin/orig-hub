import { memo } from 'react'
import { fmtSize } from '../lib/mediaSources'
import { useLibraryReadout } from '../store/libraryReadout'
import { useTranslation } from '../i18n'

/**
 * 全局状态栏的文件域读数叶子（BUG-400：占用/登记「应该在底栏显示状态」）。
 *
 * 用户裁定的「底栏」= 这条全局 `<footer>`（MainLayout 根部，连接态/速度同处），
 * 不是面板内再造一条 —— 面板内再叠一条就是双底栏，正是用户批评的「多余的栏」。
 *
 * 口径语义原样保留（BUG-133，位置迁移不改口径）：
 *  - 主口径 = 磁盘真值（清缓存后下降）；缺失 ⇒ 回退登记值并**改口径说明**，
 *    不显示 0、不假装它是磁盘占用；
 *  - 登记值显式标注「不是本地磁盘占用」；
 *  - 归零显示 `0 B`（「真的没有字节」是事实，不是缺读数；fmtSize(0) 的语义是后者）。
 *
 * 本叶子自订阅 store（低频：stats 只在轮询结果变化时写），MainLayout 不订阅。
 *
 * 固定槽位（TB-2 / 2026-12-21）：本叶子是底栏 `slot.library.readout`，位置必须恒定。
 * `stats === null`（文件域数据从未加载）⇒ 槽位仍在、显示占位 `—`，不 `return null`——
 * 「取不到 ≠ 没有」：不呈现死读数，但也不让槽位消失造成底栏跳动/该显示的没显示。
 * 这与 `value-slot-standard.md` 的「静态标题 + 值（缺失给 —）」同律。
 */
export const LibraryReadout = memo(function LibraryReadout() {
  const { t } = useTranslation()
  const stats = useLibraryReadout((s) => s.stats)
  const note = useLibraryReadout((s) => s.note)

  // 固定槽位：stats 缺失时槽位仍在，只把值换成占位 `—`，不返回 null。
  const hasDiskBasis = !!stats && typeof stats.diskBytes === 'number'
  const leading = stats ? (hasDiskBasis ? (stats.diskBytes ?? 0) : (stats.totalSize ?? 0)) : 0
  const occupancy = !stats ? '—' : (leading > 0 ? fmtSize(leading) : '0 B')
  const registered = stats && typeof stats.totalSize === 'number' ? fmtSize(stats.totalSize) : '—'

  return (
    <span className="flex min-w-0 items-center gap-2" data-testid="files-status-bar" data-slot="slot.library.readout" data-slot-order={2}>
      <span
        className="shrink-0 text-[11px] text-muted"
        data-testid="page-secondary-info"
        title={`${hasDiskBasis
          ? t('media.readout.diskBasisTitle')
          : t('media.readout.registeredTitle')}${t('media.readout.registeredNote')}`}
      >
        {t('media.readout.occupancy', { occupancy })}
        {stats?.truncated ? t('media.readout.truncated') : ''}
        {t('media.readout.registeredMid', { registered })}
      </span>
      {note ? <span className="min-w-0 truncate">{note}</span> : null}
    </span>
  )
})
