import { memo } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'

/**
 * 上下文栏右槽（**文件域**）：**只有「导入目录」一颗**（BUG-859，用户 2026-11-10 裁定）。
 *
 * 用户原话：「文件管理不应该有任何其他模块信息，但是实际大量包含媒体库，严重错误」。
 * 据此重新划界（受体原则不变，变的是"谁拥有这个受体"）：
 *
 * | 动作 | 受体 | 归属 | 为什么 |
 * | --- | --- | --- | --- |
 * | 导入目录（主） | 磁盘上的一个目录 | **文件域（本文件）** | 把磁盘上的字节纳管进来，是本域的入口动作 |
 * | 导出 | 库内条目与剧集集合 | 媒体库域 | 导出的是「库」，不是「文件」 |
 * | 标签管理 | 库内条目的标签 | 媒体库域 | 标签是媒体条目属性，文件域不拥有它 |
 * | 重复内容清理 | 库内同 hash 的冗余条目 | 媒体库域 | 冗余是**全库**属性 |
 *
 * 曾把后三颗摆在文件域，理由是「文件域是唯一能看见条目的域」—— 那是 M0 薄包裹
 * 阶段（文件域内容区就是媒体库面板）的**症状**，不是归属依据：一旦用「谁看得见」
 * 反推"谁拥有"，越权就被结构固化了。现在受体归谁就摆在谁的域里（BUG-681 C1）。
 *
 * 「新建剧集」在 `ContextBarSeriesActions`（BUG-700：新建属于被管理的视频）。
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
          用户维护的对象，而库根是**派生值**（受管目录概念已按 BUG-690 取消）。
          BUG-862：导入弹窗里不得再有内容类型（剧集维度）等跨域控件。 */}
      <Button size="sm" onClick={filesActions.import} data-testid="page-primary-action">
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {t('media.importDir')}
      </Button>
    </>
  )
})
