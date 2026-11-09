import { memo } from 'react'
import { Plus } from 'lucide-react'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'

/**
 * 上下文栏右槽（**媒体库域** = 侧栏「媒体库」/ `view === 'series'`）。
 *
 * 归属依据（`docs/standards/context-actions.md` §2 / BUG-700 / **BUG-859**）：
 *
 * | 动作 | 受体 | 为什么在这一域 |
 * | --- | --- | --- |
 * | 新建剧集（主） | 被管理的视频（剧集）本身 | 用户 2026-11-02：「新建属于管理的视频」 |
 * | 导出 | 库内条目与剧集集合 | 导出的是「库里的东西」，库的家就在这一域 |
 * | 标签管理 | 库内条目的标签 | 标签挂在条目上，条目属于库 |
 * | 重复内容清理 | 库内同 hash 的冗余条目 | 冗余是**全库**属性（同一份内容会同时出现在频道剧与收藏剧里），不属于任何一部剧 |
 *
 * **后三颗原先摆在文件域**（BUG-859 之前）。理由曾是「文件域是唯一能看见条目的域」
 * —— 那是 M0 薄包裹（文件域的内容区就是媒体库面板）的**症状**，不是归属依据：
 * 用「谁看得见」反推「谁拥有」，越权就被结构固化了。用户 2026-11-10 裁定
 * 「文件管理不应该有任何其他模块信息，但是实际大量包含媒体库，严重错误」，
 * 据此按**受体归谁就摆在谁的域**重新归位（BUG-681 C1 的原则，落到正确域）。
 *
 * 目录相关的动作**不得出现在设置里**，也不得在这里 —— 库根是派生值
 * （`context-actions.md` §3）。
 *
 * 动作实现在 `MediaLibraryPanel`（`filesActions.*`）—— 文件域与媒体库域共用那个
 * 面板，它挂载时注册、卸载即注销（不呈现死按钮）。
 */
export const ContextBarSeriesActions = memo(function ContextBarSeriesActions() {
  const { t } = useTranslation()
  const filesActions = useStore((s) => s.filesActions)
  if (!filesActions) return null

  return (
    <>
      <Button size="sm" onClick={filesActions.createSeries} data-testid="media-new-series">
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {t('media.newSeries')}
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
