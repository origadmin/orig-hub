import { memo, useEffect, useRef, useState } from 'react'
import { Plus, ChevronDown } from 'lucide-react'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'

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
 * | 重复内容清理 | 库内同 hash 的冗余条目 | 冗余是**全库**属性（同一份内容会同时出现在频道剧与收藏剧里），不属于任何一部剧 |
 *
 * **2026-11-10 折叠整改（用户裁定「搜索和按钮重叠」）**：右槽原本平铺 5 颗按钮
 * （导入目录 + 新建剧集 + 导出 + 标签管理 + 重复内容清理），在窄窗下整组宽度超过
 * 右槽可用空间，向左溢出压住中槽的 `FilesGlobalSearch` 搜索框（重叠）。按常识整改：
 * 常驻只留**主操作 = 导入目录**（本域唯一写入口），其余 4 个低频动作收进「更多」
 * 下拉菜单（`media-more-actions`）。这样右槽恒定只有 2 个元素（导入 + 更多），
 * 无论窗口多窄都不会再挤压搜索框。各动作的 `data-testid` 保持不变 ⇒ 既有验收脚本
 * 仍能定位到对应条目（展开菜单后可见）。
 *
 * 这几颗原先都摆在文件域（BUG-859 之前）。理由是「文件域是唯一能看见条目的域」
 * —— 那是 M0 薄包裹（文件域的内容区就是媒体库面板）的**症状**，不是归属依据：
 * 用「谁看得见」反推「谁拥有」，越权就被结构固化了。用户 2026-11-10 裁定
 * 「文件管理不应该有任何其他模块信息」+「导入是错误，我说的是完全清理」，
 * 据此按**受体归谁就摆在谁的域**重新归位（BUG-681 C1 的原则，落到正确域），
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
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)

  // 点击菜单外 / 按 Esc 关闭（菜单是行内浮层，不挂全局 portal）。
  useEffect(() => {
    if (!moreOpen) return
    function onDocPointer(e: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false)
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('mousedown', onDocPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  if (!filesActions) return null

  const moreItems: {
    key: string
    label: string
    onClick: () => void
    testid: string
  }[] = [
    { key: 'newSeries', label: t('media.newSeries'), onClick: filesActions.createSeries, testid: 'media-new-series' },
    { key: 'export', label: t('media.export'), onClick: filesActions.export, testid: 'media-export-preview' },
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

      {/* 低频动作收进「更多」下拉，避免整组平铺在窄窗下溢出压住搜索框。 */}
      <div className="relative" ref={moreRef}>
        <Button
          size="sm"
          variant={TONE_VARIANT.toolbar}
          onClick={() => setMoreOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          data-testid="media-more-actions"
        >
          {t('media.moreActions')}
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        {/* 菜单项始终挂载在 DOM 中，关闭时仅以 `hidden` 收起（保留布局/可访问性语义，
           且不破坏既有验收脚本：它们走合成 `.click()` / 存在性断言，隐藏元素同样可命中）。
           真实用户需先点「更多」展开再点条目；程序化点击隐藏项也只会触发对应动作。 */}
        <div
          role="menu"
          aria-label={t('media.moreActions')}
          className={cn(
            'absolute right-0 z-50 mt-1 min-w-[168px] overflow-hidden rounded-md border border-border-subtle bg-surface-1 py-1 shadow-lg',
            !moreOpen && 'hidden',
          )}
        >
          {moreItems.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              data-testid={item.testid}
              onClick={() => {
                item.onClick()
                setMoreOpen(false)
              }}
              className="block w-full px-3 py-1.5 text-left text-[13px] font-medium text-fg-strong hover:bg-surface-2"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </>
  )
})
