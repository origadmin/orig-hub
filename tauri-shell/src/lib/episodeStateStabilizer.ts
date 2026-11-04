/**
 * BUG-818：分集播放状态在「已缓存 ↔ 待优化 / 处理中」间无规则乱跳，已缓存条目还会
 * 自行「消失」。
 *
 * 根因（引擎侧，`download-engine/crates/orig-tg/src/media.rs:4929`）：`stream_ready` 在
 * **每次 getSeries 调用时实时 stat 转码代理文件是否存在**来决定，而该代理文件是 bake 过程
 * 的瞬态产物——重写/清理时会短暂不存在，于是同一集在不同时刻被算出 true / false。前端又把
 * 每次重取的瞬时磁盘态直接当真理、无任何迟滞。
 *
 * 本模块在前端加一层 last-known-wins 迟滞：已确认可播（playable）的集，只要字节仍在盘
 * （`hasBytes` 真），**不**被「stream_ready 瞬时 false」或「在传 bake 任务」这类瞬态信号
 * 降级；只有硬事实（转码失败 / 任务失败 / 取消 / 字节真的没了）才立即降级。降级信号若只是
 * 瞬态，保留上一稳定态一个短窗口，窗口内持续同一降级才接受（避免把「正在优化」误判成已回退）。
 */
import { useEffect, useRef, useState } from 'react'
import type { EpPlayState } from '../components/media/episodePlayState'

/** 降级信号保留上一稳定态的最短窗口：窗口内持续同一降级才接受。 */
export const STATE_HOLD_MS = 3000

/**
 * 纯函数核心（不依赖 React，便于单测 / 验收脚本复用）。
 *
 * @param raw        本帧由 `episodePlayState` 算出的原始态
 * @param prev       上一稳定态（committed）
 * @param hasBytes  字节是否仍在盘（来自 `hasMediaBytes(ep)`）
 * @param demotionSinceMs 当前降级信号已持续多久（null = 刚出现 / 非降级中）；null 视为 0
 * @param holdMs    保留窗口
 * @returns 应展示的态；调用方据此维护 `demotionSinceMs`
 */
export function decideStabilized(
  raw: EpPlayState,
  prev: EpPlayState,
  hasBytes: boolean,
  demotionSinceMs: number | null,
  holdMs = STATE_HOLD_MS,
): EpPlayState {
  // 硬事实：立即接受，不等窗口。
  if (raw === 'error' || raw === 'cancelled') return raw
  // 升到 playable：新的稳定基线。
  if (raw === 'playable') return raw
  // 之前就是稳定 playable，且字节仍在盘：stream_ready=false / 在传任务 属瞬态，
  // 不构成真实降级，保留 playable，除非持续超过窗口。
  const transient = prev === 'playable' && hasBytes && (raw === 'preparing' || raw === 'processing')
  if (transient) {
    const since = demotionSinceMs ?? 0
    return since < holdMs ? prev : raw
  }
  // 非瞬态降级（missing / 首次出现 / 字节确实没了）：接受。
  return raw
}

/** 降级态（会被迟滞钳住的）：preparing / processing。 */
function isTransientDemotion(s: EpPlayState): boolean {
  return s === 'preparing' || s === 'processing'
}

/**
 * 组件级 hook：跨重渲染保持上一稳定态，按 `itemId` 隔离（切集时重置，避免上一集
 * 的稳定态污染下一集）。返回应展示的态。
 */
export function useStabilizedEpisodeState(
  raw: EpPlayState,
  hasBytes: boolean,
  itemId: number | string,
  holdMs = STATE_HOLD_MS,
): EpPlayState {
  const [committed, setCommitted] = useState<EpPlayState>(raw)
  const committedRef = useRef<EpPlayState>(raw)
  const demotionSince = useRef<number | null>(null)
  const itemRef = useRef<number | string | null>(null)

  useEffect(() => {
    // 切到不同条目：重置基线，上一集的稳定态不污染下一集。
    if (itemRef.current !== itemId) {
      itemRef.current = itemId
      committedRef.current = raw
      demotionSince.current = null
      setCommitted(raw)
      return
    }
    const since = demotionSince.current == null ? null : Date.now() - demotionSince.current
    const next = decideStabilized(raw, committedRef.current, hasBytes, since, holdMs)
    // 维护 demotionSince（必须在 committed 变更块**之外**：钳住时 next === committed，
    // 但降级起点仍要开始记时，否则窗口判定恒 since=0 ⇒ 永久钳死，BUG-818 验收 C 组实证）：
    // 仍钳在 playable（raw 是瞬态降级、窗口未到）→ 记录/保持起点；
    // 其余（接受降级 / 回 playable / 硬事实 / missing）→ 清零。
    if (next === 'playable' && isTransientDemotion(raw)) {
      demotionSince.current = demotionSince.current ?? Date.now()
    } else {
      demotionSince.current = null
    }
    if (next !== committedRef.current) {
      committedRef.current = next
      setCommitted(next)
    }
  }, [raw, hasBytes, itemId, holdMs])

  return committed
}
