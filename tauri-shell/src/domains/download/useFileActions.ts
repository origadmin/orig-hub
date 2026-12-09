/**
 * 下载域「任务 → 文件」打开动作的**单一实现**（BUG-1326）。
 *
 * 任务行（DownloadItem）与任务详情（DownloadDetailSheet）共用这里，杜绝两处各写
 * 一套 Tauri IPC（历史上行里有、详情没有，就是「任务绑不到文件」的直接来源）。
 *
 * 纪律（取不到 ≠ 没有）：
 *  - 有 dest_path 就把按钮显示出来；无路径时按钮仍可点，点击给明确原因；
 *  - WEB（非 Tauri）模式不吞按钮，点击说明「需在桌面端打开」，不伪装成文件不存在。
 */
import { useCallback } from 'react'
import { isTauri } from '../../lib/env'
import { useStore } from '../../store/useStore'
import { useTranslation } from '../../i18n'

export type FileAction = 'reveal' | 'dir'

export function useFileActions(destPath: string | undefined): {
  openFile: () => Promise<void>
  openDir: () => Promise<void>
} {
  const { t } = useTranslation()
  const setError = useStore((s) => s.setError)

  const run = useCallback(async (action: FileAction) => {
    if (!destPath) {
      setError(t('download.item.errPathMissingOpen'))
      return
    }
    if (!isTauri()) {
      setError(t('download.item.errOpenNonTauri'))
      return
    }
    try {
      if (action === 'reveal') {
        const { open } = await import('@tauri-apps/plugin-shell')
        await open(destPath)
      } else {
        const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
        await revealItemInDir(destPath)
      }
    } catch (e) {
      console.error(`open file action ${action} failed`, e)
      setError(
        action === 'reveal'
          ? t('download.item.errOpenFailed', { msg: e instanceof Error ? e.message : String(e) })
          : t('download.item.errOpenDirFailed', { msg: e instanceof Error ? e.message : String(e) }),
      )
    }
  }, [destPath, setError, t])

  return {
    openFile: useCallback(() => run('reveal'), [run]),
    openDir: useCallback(() => run('dir'), [run]),
  }
}
