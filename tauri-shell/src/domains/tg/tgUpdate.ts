/**
 * TG 数据流的唯一「更新」入口（BUG-1251 ①）。
 *
 * 打开面板 / 显示内容只读本地快照；真正需要新内容时必须走本文件：
 *
 *   打开(只读) → 显示(只读) → 更新(本入口) → 注入(orig-tg upsert + 游标推进)
 *
 * 宿主侧不再有第二个 `syncTgMonitor()` 调用点：进入监控频道、点「拉取新内容」
 * 都调 `updateTgDataOnce()`。后端 `sync_once` 已有单飞门禁，
 * 这里再折叠同一时刻的重复调用，避免两个组件同时提交同一轮更新意图。
 *
 * 结果里的 `started=false` 是后端如实回报「已有更新在跑」，不是失败；
 * `added` 仍由调用方消费以决定是否提示用户、是否回拉只读快照。
 */
import { syncTgMonitor } from '../../api/tg'

export type TgUpdateResult = { started: boolean; added: number }

let inflight: Promise<TgUpdateResult> | null = null

export function updateTgDataOnce(): Promise<TgUpdateResult> {
  if (inflight) return inflight
  const p = Promise.resolve()
    .then(() => syncTgMonitor())
    .finally(() => {
      if (inflight === p) inflight = null
    })
  inflight = p
  return p
}

/** 只供判据脚本在反向证伪中核对「没有旧直连调用点」；运行期不用。 */
export const TG_UPDATE_ENTRY = 'updateTgDataOnce'
