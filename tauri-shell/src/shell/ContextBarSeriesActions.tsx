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
 * | 导入目录（主） | 磁盘上的一个目录 | 导入的实现是 `/api/media/scan` + `POST /api/media/items`，产物是**库内条目** ⇒ 受体在库 |
 * | 新建剧集 | 被管理的视频（剧集）本身 | 用户 2026-11-02：「新建属于管理的视频」 |
 * | 导出 | 库内条目与剧集集合 | 导出的是「库里的东西」，库的家就在这一域 |
 * | 标签管理 | 库内条目的标签 | 标签挂在条目上，条目属于库 |
 * | 重复内容清理 | 库内同 hash 的冗余条目 | 冗余是**全库**属性，不属于任何一部剧 |
 *
 * **2026-11-10 BUG-882（用户裁定「媒体库->更多按钮违规」）**：此前为规避窄窗下
 * 工具条溢出，把 4 个低频动作收进「更多」下拉（`media-more-actions`）。那是用
 * 「先把动作藏起来」代替解决布局：动作可见性变成一个可开合状态，用户要记得
 * 先展开才能找到入口。现在删除该入口，5 颗动作**全部常驻平铺**；溢出由
 * `ContextBar` 的三列网格结构承担 —— 媒体库域恒用
 * `grid-cols-[auto_minmax(0,1fr)_auto]`，右槽按内容取宽、中槽搜索框以
 * `min-w-0` 收缩，右槽不再可能向左压住搜索框。让「动作被折叠」不可表达。
 * 各动作的 `data-testid` 保持不变 ⇒ 既有验收脚本无需迁移。
 *
 * 这几颗原先都摆在文件域（BUG-859 之前）。理由是「文件域是唯一能看见条目的域」
 * —— 那是 M0 薄包裹的**症状**，不是归属依据：用「谁看得见」反推「谁拥有」，
 * 越权就被结构固化了。用户 2026-11-10 裁定「文件管理不应该有任何其他模块信息」
 * +「导入是错误，我说的是完全清理」，据此按**受体归谁就摆在谁的域**重新归位，
 * 文件域顶栏此后为空 —— 不拿别的域的动作来填空。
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

  const secondary: {
    key: string
    label: string
    onClick: () => void
    testid: string
  }[] = [
    { key: 'newSeries', label: t('media.newSeries'), onClick: filesActions.createSeries, testid: 'media-new-series' },
    { key: 'export', label: t('media.export'), onClick: filesActions.export, testid: 'media-export-preview' },
    // BUG-1401 + BUG-1405：上传到 OAuth 服务与导出彻底解耦；入口与剧集墙外层选择联动，
    // 弹窗只读展示外层已选剧集，不在弹窗内自建勾选列表。
    { key: 'studioUpload', label: t('media.studioUpload.title'), onClick: filesActions.studioUpload, testid: 'media-studio-upload' },
    { key: 'tags', label: t('media.manageTags'), onClick: filesActions.manageTags, testid: 'media-tag-manage' },
    // BUG-703：全库重复内容清理。与「整理」（剧集级）区分：整理动的是**一部剧**的
    // 集号/标题，这里动的是**同一份内容被挂多次**产生的冗余。
    { key: 'dedupe', label: t('media.dedupe.open'), onClick: filesActions.dedupe, testid: 'media-dedupe' },
  ]

  return (
    <>
      {/* 主操作 = 导入目录（本域唯一的写入口）。
          为什么在媒体库而不在文件域：导入的实现是 `/api/media/scan` +
          `POST /api/media/items`，产物是**库内条目** —— 受体属于媒体库。
          文件域 2026-11-10 已清空（用户「完全清理，任何涉及其他模块的都要清理」）。 */}
      <Button size="sm" onClick={filesActions.import} data-testid="page-primary-action">
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {t('media.importDir')}
      </Button>

      {/* BUG-904：这四颗是**标题行工具**（button.tsx BUG-269/541 语义→variant 映射表
          「subtle：标题行工具——刷新/导出/标签管理」），必须用 `subtle`（有底+有边框，
          常驻可见）。BUG-882 平铺提交（5646b319）把「更多」触发器的 `toolbar`(ghost)
          错用到了四颗平铺按钮上 —— 修复动作本身造成批量样式回退（用户 2026-11-11
          「为什么定了修复成更大范围违规,批量违规」），现改回 subtle，与 5646b319 之前
          的合规形态一致。 */}
      {secondary.map((item) => (
        <Button
          key={item.key}
          size="sm"
          variant={TONE_VARIANT.subtle}
          onClick={item.onClick}
          data-testid={item.testid}
        >
          {item.label}
        </Button>
      ))}
    </>
  )
})
