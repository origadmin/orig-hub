import { useCallback, useEffect, useRef, useState } from 'react'
import { findMediaItemIdByRef } from '../api/media'
import { useStore } from '../store/useStore'
import type { TgCacheTask } from '../types'

/**
 * 「去媒体库查看」——入库流水线的**跨视图出口**（BUG-300 复报：下载域原先没有这个出口）。
 *
 * 缓存下来的字节就是媒体库条目的本体（`cache_one` → `mark_downloaded` →
 * `upsert_media_item(source="tg", ref="{chat}:{msg}")`，不存在第二份拷贝），所以
 * 一条入库记录的终点是媒体库里的成品，出口就该通向成品。
 *
 * ## 为什么是共享 hook 而不是各写一份
 *
 * 这个出口有**两个宿主**：缓存管理面板（`components/CacheManagerDialog.tsx`，原有）
 * 与下载域入库行（`domains/download/IngestGroupRow.tsx`，BUG-300 复报新增）。
 * 两侧各实现一遍，ref 约定（`source="tg"`、`"{chat}:{msg}"`）或落点任何一处漂移，
 * 就会变成一个宿主能跳、另一个跳错 —— 那是 BUG-082 同款的分裂。
 *
 * ## 行为契约（BUG-539 改写：「查看」不是「播放」）
 *
 * - 走 by-ref（`source="tg"`、`ref="{chat}:{msg}"`），不按 chat 全量筛 —— 后端
 *   `listMediaItems` 只支持 kind/q/tag/series，不为这个出口新增后端能力。
 * - **只做两件事**：把焦点 ref 交给媒体库（`setPendingMediaFocus`）+ 切到媒体库视图。
 *   **不打开播放器** —— 旧实现在这里 `openViewer`，用户点「查看」先看到全屏播放器，
 *   判「进入了错误的播放页面」。落点由媒体库自己决定（剧集 ⇒ 剧集详情；非剧集 ⇒ 内容列表），
 *   见 `MediaLibraryPanel` 对 `pendingMediaFocus` 的消费。
 * - 命中与否都只上报 ref：查不到时媒体库停在库里，行内另有「尚未入库」如实上报
 *   （`missRefs`，`goLibrary` 的返回值）。**不再**在 hook 里预查条目，避免同一 ref 查两遍。
 * - 同一个 ref 只问一次后端（`libRefCache`）：不做列表级 `source="tg"` 筛选，
 *   也不在每次渲染重查 —— by-ref 是幂等读，但十几行一起渲染就会变成十几个请求。
 * - `messageIds` 为空（老数据/下载侧投影）时**静默返回**：没有坐标就无从跳转，
 *   调用方应据此不渲染按钮（见 `hasLibraryLocator`）。
 */
export function useGoLibrary(opts: {
  /** 切到媒体库视图（MainLayout 的 `handleOpenMedia`）。宿主没给时只在本地标记，能力不消失。 */
  onOpenMedia?: () => void
  /** 失败上报（宿主各自渲染错误位） */
  onError?: (msg: string) => void
}) {
  const setPendingMediaFocus = useStore((s) => s.setPendingMediaFocus)
  /** 已查过的 tg ref → 媒体库条目 id（`null` = 查过但不在库里）。 */
  const libRefCache = useRef<Map<string, number | null>>(new Map())
  /** 点过「去媒体库查看」但库里查不到成品的 ref：宿主据此行内如实写「尚未入库」。 */
  const [missRefs, setMissRefs] = useState<Set<string>>(() => new Set())
  const aliveRef = useRef(true)
  // 回调经 ref 间接引用：`goLibrary` 的 identity 因此只取决于 store 的恒定方法 ——
  // 行组件是 memo 的，每次渲染拿到新引用就等于 memo 白做（AGENTS.md §5）。
  const cbRef = useRef(opts)
  cbRef.current = opts

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const goLibrary = useCallback(
    async (task: TgCacheTask) => {
      const chatId = task.chatId
      if (!chatId || task.messageIds.length === 0) return
      // BUG-745：写入端 `ref = "{chat}:{msg}"`，其中 `msg` 取组内**某条**消息，未必是
      // `messageIds[0]`（组主消息 / 带 caption 的那条常与任务首条不同）。读取端若只试
      // `[0]` 就会与写入端漂移 → 命中空 → 跳错页。修复：对组内**所有** messageIds 逐一
      // by-ref 尝试，命中即跳转，覆盖写入端实际用的那条，不再依赖「首条」假设。
      const candidates = task.messageIds.map((m) => `${chatId}:${m}`)
      let id: number | null = null
      let hitRef: string | null = null
      for (const ref of candidates) {
        let cached = libRefCache.current.get(ref)
        if (cached === undefined) {
          try {
            cached = await findMediaItemIdByRef('tg', ref)
          } catch {
            cached = null
          }
          libRefCache.current.set(ref, cached)
        }
        if (cached != null) {
          id = cached
          hitRef = ref
          break
        }
      }
      if (!aliveRef.current) return
      if (id == null) {
        setMissRefs((prev) =>
          prev.has(candidates[0]) ? prev : new Set(prev).add(candidates[0]),
        )
        return
      }
      // 只交焦点、不起播（BUG-539）：落点（剧集详情 / 内容列表）归媒体库判断。
      setPendingMediaFocus(hitRef ?? candidates[0])
      cbRef.current.onOpenMedia?.()
    },
    [setPendingMediaFocus],
  )

  return { goLibrary, missRefs }
}

/**
 * 该任务有没有可跳转的媒体库坐标。
 *
 * `chatId` 为 0 = daemon 聚合层明确标注的「无 TG 频道」（下载侧投影或 orig-tg 老数据），
 * 不是合法频道；`messageIds` 空 = 连消息号都没有。两者缺一就无法拼出
 * `ref="{chat}:{msg}"` —— 此时**不渲染按钮**，而不是渲染一个点了没反应的出口。
 */
export function hasLibraryLocator(task: TgCacheTask): boolean {
  return task.chatId !== 0 && task.messageIds.length > 0
}

/**
 * 「有没有 TG 来源坐标」—— 与 [`hasLibraryLocator`] 同一实现、同一判据。
 *
 * BUG-550 给入库行加「来源消息」跳转（下载域 → TG 面板）时复用它：坐标判据只有一份
 * （`chatId !== 0 && messageIds.length > 0`），跳媒体库与跳 TG 用的是同一对
 * `chat:msg` 坐标 —— 判据分叉就会出现「能去媒体库却跳不了 TG」的怪行。
 * 单独起名是因为语义不同：这里是「能定位到来源消息」，不是「成品已入库」。
 */
export const hasTgLocator = hasLibraryLocator
