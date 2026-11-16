import { useEffect } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauri } from '../lib/env'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'
import { daemonStatus } from './tauri'

/**
 * BUG-1037：监听壳侧保活看门狗的「引擎被自动拉起」事件，给用户一条可见提示。
 *
 * 为什么需要：daemon 运行期崩溃后 watchdog 自动恢复，若完全静默，用户不知道
 * 刚才发生过中断（下载任务可能短暂停滞）。一条 toast 把「后台可用性侦测」变成
 * 用户可感知的事实，呼应「APP 开着服务就不该挂」的承诺。
 *
 * 只在 Tauri 宿主下注册；监听随组件卸载自动释放。事件名与 Rust 侧
 * `lib.rs::spawn_daemon_watchdog` 的 `app.emit("daemon-watchdog-recovered", …)` 对齐。
 */
export function useDaemonWatchdogEvents() {
  const { t } = useTranslation()
  const setToast = useStore((s) => s.setToast)
  const setDaemon = useStore((s) => s.setDaemon)

  useEffect(() => {
    if (!isTauri()) return
    let stopped = false
    let unlisten: (() => void) | undefined
    void listen<{ at: number; reason: string }>('daemon-watchdog-recovered', () => {
      // 恢复后用权威状态刷新引擎身份（端口/启动时刻可能已变），再提示用户。
      void daemonStatus()
        .then((s) => {
          if (!stopped) setDaemon(s)
        })
        .catch(() => {})
      if (!stopped) setToast(t('daemon.autoRestarted'))
    }).then((fn) => {
      if (stopped) fn()
      else unlisten = fn
    })
    return () => {
      stopped = true
      unlisten?.()
    }
  }, [setToast, setDaemon, t])
}
