/**
 * 共享状态跨实例读数广播（BUG-1018）。
 *
 * 共享页与设置·共享区块各挂一份 useShare，各自持有独立 status。若写操作只重取
 * 写入的那一份，另一份会停在挂载时的旧读数 —— 用户「设置页开启后切到共享页仍
 * 显示未开启」即由此而来。本模块让所有存活实例订阅同一广播器：任一实例写成功后
 * `broadcastShareRefresh()` 通知全体重取 GET /api/share/status 真源。
 *
 * 纯事件驱动，无定时器、无 React 依赖 ⇒ 可用 Node 直接做反向证伪（verify 脚本）。
 */
type RefreshFn = () => void

const subscribers = new Set<RefreshFn>()

/** 订阅；返回退订函数（组件卸载时调用）。同一 fn 重复订阅只保留一份。 */
export function subscribeShareRefresh(fn: RefreshFn): () => void {
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}

/** 通知所有存活订阅者重取真源。同步触发，各订阅者各自异步 GET，互不等待。 */
export function broadcastShareRefresh(): void {
  for (const fn of subscribers) fn()
}

/** 仅测试用：清空订阅者，避免用例间相互污染。 */
export function resetShareRefreshBus(): void {
  subscribers.clear()
}

/** 仅测试用：当前订阅数。 */
export function shareRefreshSubscriberCount(): number {
  return subscribers.size
}
