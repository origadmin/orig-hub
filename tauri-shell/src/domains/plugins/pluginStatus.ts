import { useMemo } from 'react'
import { useStore } from '../../store/useStore'
import type { ActivitySourceHealth, ActivityTask } from '../../api/daemon'

/**
 * 插件状态的**唯一模型**（BUG-746 / BUG-748 / BUG-749 共用）。
 *
 * 三处消费同一份投影，避免「底栏说可用、关于说不可用、管理页又显示第三种」：
 *   - 底栏「入库流水线」浮层（BUG-746）：插件名 + 粗状态 + 任务计数；
 *   - 关于页（BUG-748）：插件名 + 粗状态 + 末次错误；
 *   - 插件管理（BUG-749）：只切 `enabled`，**不渲染状态**（状态只读在关于）。
 *
 * 数据源 = daemon 状态接口 `GET /api/activity` 的 `sources[]`（经 store 单点合并为
 * `activitySources`）+ 同一快照的行 `activityRows`。不新增请求、不新增真相。
 *
 * 插件通用化：`id` 就是 `sources[].kind`（当前 `download` / `cache`，未来新增插件自动
 * 进入枚举），显示名只是 id 的人话映射，映射不到就回退 id —— 换插件前端零改动。
 */
export type PluginCoarseState = 'available' | 'unavailable' | 'unknown'

export interface PluginStatus {
  /** 插件 id（= `sources[].kind`），唯一身份。 */
  id: string
  /** 显示名（id 的人话映射；未知 id 回退 id 本身）。 */
  name: string
  /** 粗状态：可用 / 不可用 / 未知（从未对齐过来源健康）。 */
  state: PluginCoarseState
  /** 末次错误（不可用时直出原因，不隐藏）。 */
  error: string | null
  /** 该来源当前在传任务数（queued/running）。 */
  active: number
  /** 该来源任务总数（补充数据）。 */
  total: number
}

/** 插件 id → 显示名。新增插件只需补一行；缺省回退 id（不硬编码在渲染层）。 */
const PLUGIN_NAMES: Record<string, string> = {
  download: '下载引擎',
  cache: 'TG 入库',
}

export function pluginDisplayName(id: string): string {
  return PLUGIN_NAMES[id] ?? id
}

function isActive(status: string | undefined): boolean {
  return status === 'queued' || status === 'running'
}

/**
 * 纯投影：来源健康 + 同一快照的行 → 插件状态列表。无来源健康时返回空表
 * （「未知」不伪装成「没有」，由消费方决定怎么呈现）。
 */
export function buildPluginStatuses(
  sources: ActivitySourceHealth[] | null,
  rows: Record<string, ActivityTask> | null | undefined,
): PluginStatus[] {
  const list = sources ?? []
  const tasks = rows ? Object.values(rows) : []
  const byKind = new Map<string, { active: number; total: number }>()
  for (const t of tasks) {
    const k = String(t.kind ?? '')
    const cur = byKind.get(k) ?? { active: 0, total: 0 }
    cur.total += 1
    if (isActive(t.status)) cur.active += 1
    byKind.set(k, cur)
  }
  return list.map((s) => {
    const c = byKind.get(s.kind) ?? { active: 0, total: 0 }
    return {
      id: s.kind,
      name: pluginDisplayName(s.kind),
      state: s.available ? 'available' : 'unavailable',
      error: s.error,
      active: c.active,
      total: c.total,
    }
  })
}

/** 订阅式投影：store 的 `activitySources` + `activityRows` 变化即重算。 */
export function usePluginStatuses(): PluginStatus[] {
  const sources = useStore((s) => s.activitySources)
  const rows = useStore((s) => s.activityRows)
  return useMemo(() => buildPluginStatuses(sources, rows), [sources, rows])
}
