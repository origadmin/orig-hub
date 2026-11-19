/**
 * 插件域一级导航的**唯一数据源**（BUG-848 §3.4）。
 *
 * 裁定原文：「侧栏 = 内置项 ∪ 注册表里 `enabled=true` 且 `ui.nav` 存在的插件项（按 `order`）」，
 * 验收指标「新增插件后前端 `git diff --stat` = 0」。
 *
 * 因此侧栏里**不允许**出现任何逐个插件的硬编码分支：本 hook 从 `/api/config` 的
 * `plugins[]` 里筛出「已启用 + 自带声明式页面（`ui` 非空）」的条目，侧栏按顺序渲染即可。
 *
 * ## 刷新策略（BUG-985，2026-11-13 重新裁定）
 *
 * 「获取 → 缓存 → 读取；没有变更就一直读缓存，有变更才重新获取」——这是用户对
 * config 类数据的要求，也是 §D1「有活才轮 / 同一数据一个轮询源」的直接推论。
 *
 * 旧实现违反它：本 hook 注册了 `plugin-nav` lane，每 30s 调一次 `getConfig()`；而
 * `getConfig()` 的 TTL 是 4s ⇒ 每拍必然穿透缓存发一次真实 `/api/config` 请求。
 * 实测（2026-11-13，shell 根视图 45s 窗口）：`plugin-nav` 是唯一 lane，config 请求
 * 间隔 30607ms，恒久不停 —— 缓存形同不存在，用户看到的就是「config 一直在循环」。
 *
 * 现在：
 * - **挂载读一次**（通常命中缓存，零请求）；
 * - 之后**只由服务端 `config` 事件驱动**（`onConfigChanged`：事件到达 → 作废缓存 →
 *   通知本 hook 重读）。变更来自本端写入、插件装卸、daemon 重启，一律走这条通知；
 * - **不再持有任何轮询**。`plugin-nav` lane 已删除，`verify_polling_singleton.cjs`
 *   的 S6/S7 断言钉住「lane 不得调 getConfig」「本 hook 不得注册 lane」。
 */
import { useEffect, useState } from 'react'
import { getConfig, onConfigChanged } from '../api/daemon'

export interface PluginNavItem {
  /** 注册表 id —— 侧栏视图 id = `plugin:<id>` */
  id: string
  /** 展示名（注册表 `label`，界面文案真源，前端不自己写） */
  label: string
}

export function usePluginNavItems(): PluginNavItem[] {
  const [items, setItems] = useState<PluginNavItem[]>([])

  useEffect(() => {
    let alive = true
    const read = () => {
      void getConfig()
        .then((c) => {
          if (!alive) return
          const next = (c.plugins ?? [])
            // 插件装上即可用（2026-11-19 修复）：有声明式页面（ui）**或** 自带数据服务
            // （hasService，service 型）的已启用插件都要生成侧栏入口。旧条件只认 ui，
            // 导致 service 型插件装上后侧栏无浏览入口（用户报「Navi 没对应的浏览」）。
            .filter((p) => p.enabled && (p.ui || (p as { hasService?: boolean }).hasService))
            .map((p) => ({ id: p.id, label: p.label }))
          // 只在内容真变时 setState，避免每轮刷新都触发重渲染（侧栏是高频挂载点）。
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
    read()
    // 唯一刷新入口：服务端配置变更事件（BUG-985）。零轮询。
    const un = onConfigChanged(read)
    return () => {
      alive = false
      un()
    }
  }, [])

  return items
}
