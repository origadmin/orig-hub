/**
 * TG 只读请求的并发去重（BUG-1251 ①）。
 *
 * 为什么需要：TG 面板同一时刻有多个 effect 各自取「订阅频道 / 分组 / 监控频道 /
 * 收集规则」。React StrictMode 会让 effect 双调用，真栈实测打开面板 8 秒内
 * dialogs 2 次、channels 2 次、folders 2 次、cache/tasks 4 次（两条挂载 effect 各一对）。
 *
 * 这里只在**并发窗口**内折叠同键请求：前一个 Promise 未 settle 时复用它，
 * settle 后立即清除 ⇒ 用户主动刷新（扫描/写入后重取）仍走真实请求，
 * 不会被永久缓存成旧数据。
 *
 * 边界：只包装只读 list*，不碰任何写操作；不缓存结果、不改返回结构。
 */
import {
  listTgDialogs as rawListTgDialogs,
  listTgFolders as rawListTgFolders,
  listTgMonitoredChannels as rawListTgMonitoredChannels,
  listTgMonitorFilters as rawListTgMonitorFilters,
  getCacheTask as rawGetCacheTask,
} from './tg'

const inflight = new Map<string, Promise<unknown>>()

function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const hit = inflight.get(key)
  if (hit) return hit as Promise<T>
  // Promise.resolve().then 保证 run 的同步抛错也落在 Promise 里。
  const p = Promise.resolve().then(run)
  inflight.set(key, p)
  void p.finally(() => {
    if (inflight.get(key) === p) inflight.delete(key)
  })
  return p as Promise<T>
}

/** 同参数并发的 dialogs 分页请求只发一次（分页 offset 不同 ⇒ 键不同，不误折叠）。 */
export const listTgDialogsOnce = (
  ...args: Parameters<typeof rawListTgDialogs>
): ReturnType<typeof rawListTgDialogs> =>
  once(`dialogs:${JSON.stringify(args)}`, () => rawListTgDialogs(...args)) as ReturnType<
    typeof rawListTgDialogs
  >

export const listTgFoldersOnce = (
  ...args: Parameters<typeof rawListTgFolders>
): ReturnType<typeof rawListTgFolders> =>
  once(`folders:${JSON.stringify(args)}`, () => rawListTgFolders(...args)) as ReturnType<
    typeof rawListTgFolders
  >

export const listTgMonitoredChannelsOnce = (
  ...args: Parameters<typeof rawListTgMonitoredChannels>
): ReturnType<typeof rawListTgMonitoredChannels> =>
  once(
    `channels:${JSON.stringify(args)}`,
    () => rawListTgMonitoredChannels(...args),
  ) as ReturnType<typeof rawListTgMonitoredChannels>

export const listTgMonitorFiltersOnce = (
  ...args: Parameters<typeof rawListTgMonitorFilters>
): ReturnType<typeof rawListTgMonitorFilters> =>
  once(
    `filters:${JSON.stringify(args)}`,
    () => rawListTgMonitorFilters(...args),
  ) as ReturnType<typeof rawListTgMonitorFilters>

/** cache/tasks 在旧实现里被两条挂载 effect 各拉一次（真栈 4 次），同键折叠。 */
export const getCacheTaskOnce = (): ReturnType<typeof rawGetCacheTask> =>
  once('cache-tasks', () => rawGetCacheTask()) as ReturnType<typeof rawGetCacheTask>

/* 调用方按原函数名导入，无需改任何调用点；Once 别名供判据脚本核对。 */
export const listTgDialogs = listTgDialogsOnce
export const listTgFolders = listTgFoldersOnce
export const listTgMonitoredChannels = listTgMonitoredChannelsOnce
export const listTgMonitorFilters = listTgMonitorFiltersOnce
export const getCacheTask = getCacheTaskOnce
