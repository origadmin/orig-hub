/**
 * 插件域一级导航的**唯一数据源**（BUG-848 §3.4）。
 *
 * 裁定原文：「侧栏 = 内置项 ∪ 注册表里 `enabled=true` 且 `ui.nav` 存在的插件项（按 `order`）」，
 * 验收指标「新增插件后前端 `git diff --stat` = 0」。
 *
 * 因此侧栏里**不允许**出现任何逐个插件的硬编码分支：本 hook 从 `/api/config` 的
 * `plugins[]` 里筛出「已启用 + 自带声明式页面（`ui` 非空）」的条目，侧栏按顺序渲染即可。
 *
 * 刷新策略：`getConfig()` 自带 TTL 缓存与 `invalidateConfig()`，装卸/启停插件后会被写路径
 * 立即失效；这里只在挂载时拉一次 + 低频轮询兜底（外部 `.ohplug` 安装、daemon 重启等
 * 非本端发起的变更），不额外造真相。
 *
 * BUG-973（2026-11-13）：兜底轮询**不再自带 `setInterval`** —— 注册到全局唯一更新循环
 * （`lib/poller.ts`），它与其它数据轮询共用同一个心跳，全应用定时器数量恒为 1。
 */
import { useEffect, useState } from 'react'
import { getConfig } from '../api/daemon'
import { addPollLane } from '../lib/poller'

export interface PluginNavItem {
  /** 注册表 id —— 侧栏视图 id = `plugin:<id>`。 */
  id: string
  /** 展示名（注册表 `label`，界面文案真源，前端不自己写）。 */
  label: string
}

const REFRESH_MS = 30_000

export function usePluginNavItems(): PluginNavItem[] {
  const [items, setItems] = useState<PluginNavItem[]>([])

  useEffect(() => {
    let alive = true
    const tick = () => {
      void getConfig()
        .then((c) => {
          if (!alive) return
          const next = (c.plugins ?? [])
            .filter((p) => p.ui && p.enabled)
            .map((p) => ({ id: p.id, label: p.label }))
          // 只在内容真变时 setState，避免每轮轮询都触发重渲染（侧栏是高频挂载点）。
          setItems((prev) =>
            prev.length === next.length &&
            prev.every((p, i) => p.id === next[i].id && p.label === next[i].label)
              ? prev
              : next,
          )
        })
        .catch(() => {
          // 取不到就保持现状（不把上一次的项抹成空 —— 「取不到」≠「没有插件」）。
        })
    }
    tick()
    // BUG-973：兜底轮询交给全局更新循环（30s 一拍；配置是低频数据，不抢 5s 档）。
    const un = addPollLane({ key: 'plugin-nav', intervalMs: REFRESH_MS, tick })
    return () => {
      alive = false
      un()
    }
  }, [])

  return items
}
