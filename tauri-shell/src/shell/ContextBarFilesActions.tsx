import { memo } from 'react'
import { Plus } from 'lucide-react'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'

/**
 * 上下文栏右槽（**文件域 / 媒体库**）：库级动作组。
 *
 * 归属由 `docs/standards/context-actions.md` §2 的表钉死，代码按表渲染，
 * **表里没有的动作不得出现**（BUG-681 C1）：
 *
 * | 动作 | 受体 | 为什么在这一域 |
 * | --- | --- | --- |
 * | 导入目录（主） | 磁盘上的一个目录 | 把新内容纳管进来是媒体库的**入口动作** |
 * | 导出 | 库内条目与剧集集合 | 导出的是「库里的东西」，只在能看见条目/剧集的域成立 |
 * | 标签管理 | 库内条目的标签 | 同上：标签挂在条目上，剧集域看不到条目 |
 * | 重复内容清理 | 库内同 hash 的冗余条目 | 冗余是**全库**属性（同一份内容会同时出现在频道剧与收藏剧里），不属于任何一部剧 |
 *
 * **「新建剧集」不在这里**（BUG-700 / BUG-681）：新建的是「被管理的视频（剧集）」
 * 本身（用户原话「新建属于管理的视频」），受体属于剧集域 ⇒ 归
 * `ContextBarSeriesActions`。此前它靠 `view === 'files' || view === 'series'`
 * 一次性条件被整组搬过去 —— 继承没有落点，于是「标签管理属于媒体库」这条判断
 * 在代码里查不到（BUG-681 的现象）。
 *
 * 动作实现在 `MediaLibraryPanel`（对话框 state 与数据局部性都在那里），
 * 面板挂载时把 handler 注册进 store 的 `filesActions`；为 null（面板未挂载）时
 * 整簇不渲染 —— 不呈现死按钮。
 */
export const ContextBarFilesActions = memo(function ContextBarFilesActions() {
  const { t } = useTranslation()
  const filesActions = useStore((s) => s.filesActions)
  if (!filesActions) return null

  return (
    <>
      {/* 主操作 = 导入目录（每页唯一主操作，primary 实心）。
          BUG-700：文案从「目录管理」回到「导入目录」——「目录管理」把库根当成
          用户维护的对象，而库根是**派生值**（受管目录概念已按 BUG-690 取消）。 */}
      <Button size="sm" onClick={filesActions.import} data-testid="page-primary-action">
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {t('media.importDir')}
      </Button>
      <Button
        size="sm"
        variant={TONE_VARIANT.subtle}
        onClick={filesActions.export}
        data-testid="media-export-preview"
      >
        {t('media.export')}
      </Button>
      <Button
        size="sm"
        variant={TONE_VARIANT.subtle}
        onClick={filesActions.manageTags}
        data-testid="media-tag-manage"
      >
        {t('media.manageTags')}
      </Button>
      {/* BUG-703：全库重复内容清理。与「整理」（剧集级）区分：整理动的是**一部剧**的
          集号/标题，这里动的是**同一份内容被挂多次**产生的冗余。 */}
      <Button
        size="sm"
        variant={TONE_VARIANT.subtle}
        onClick={filesActions.dedupe}
        data-testid="media-dedupe"
      >
        {t('media.dedupe.open')}
      </Button>
    </>
  )
})
