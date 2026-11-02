import { memo } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'

/**
 * 上下文栏右槽（**剧集域**）：**只有「新建剧集」一颗**。
 *
 * 归属依据（`docs/standards/context-actions.md` §2 / BUG-700）：
 *
 * - 用户 2026-11-02 原话：「**新建属于管理的视频**」—— 新建的受体是「被管理的视频
 *   （剧集）」本身，而剧集域正是唯一能看见剧集集合的域 ⇒ 归这里。
 * - 「导入目录 / 导出 / 标签管理」留在媒体库：导出与标签的受体是**库内条目**，
 *   剧集域只看到剧集，看不到条目 ⇒ 在这里给它们等于给一个看不见对象的动作
 *   （BUG-681 C2「受体必须是当前域看得见的东西」）。
 * - 目录相关的任何动作**不得出现在设置里**，也不得在这里 —— 库根是派生值
 *   （`context-actions.md` §3）。
 *
 * 动作实现在 `MediaLibraryPanel`（`filesActions.createSeries`）—— 剧集域与文件域
 * 共用那个面板，它挂载时注册，卸载即注销（不呈现死按钮）。
 */
export const ContextBarSeriesActions = memo(function ContextBarSeriesActions() {
  const { t } = useTranslation()
  const filesActions = useStore((s) => s.filesActions)
  if (!filesActions) return null

  return (
    <Button size="sm" onClick={filesActions.createSeries} data-testid="media-new-series">
      <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
      {t('media.newSeries')}
    </Button>
  )
})
