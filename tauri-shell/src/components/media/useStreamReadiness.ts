'use strict'
/**
 * 播放前的「投递形态」判定 —— **不再是播放闸门**（BUG-783 立，BUG-980 退场）。
 *
 * 历史（保留原因，否则有人会把它再加回来）：
 *   2026-11-04 实测源文件 `moov` 在尾部（未 faststart）⇒ 浏览器边下边播拿不到
 *   索引，必须几乎整段下载完才出第一帧；代理未就绪时 `/stream` 走实时冷转码
 *   （流式无 moov），播放器只能原地转圈。于是这里先问 `probe`：代理落盘才挂
 *   `<video>`，否则显示「正在优化」并轮询到就绪。
 *
 * 现状（BUG-980，2026-11-13，用户「能放为什么要预烤?」）：
 *   `/stream` 在烤制进行中返回 `x-orig-stream: part` + `accept-ranges` +
 *   `content-length`（当前 .part 大小），是真能播的 mp4。实测 item 2212
 *   （HEVC 1080×1920，187s）：`firstFrame=1562ms`、8 秒推进 7.96s、
 *   `buffered` 到 137.47s。而旧门控要等整集转完（187s ÷ 2.17x ≈ 86s）——
 *   把一件 1.5 秒能做的事锁到了 86 秒之后，这正是用户看到的「缓存了没法播放」。
 *
 * 现在的契约：
 *   - **有字节就直接放行**（`phase='ready'`）。`staticReady` 只表达「盘上有没有
 *     完整静态代理」，决定倍速走原生 `playbackRate` 还是派生 `?speed=N` 变体；
 *   - 边转边看播到「已转码末尾」时，由 `VideoPlayer` 的 part 续播 effect 按当前
 *     时间重建锚点流（`?t=<sec>`）接着播；
 *   - probe 降级为**后台静默修正**：只把 `staticReady` 从 false 提升到 true，
 *     不参与渲染决策、不阻塞挂载。
 *
 * `player.preparingStream`（「正在准备播放…」）由 `MediaViewer` 的 `needsFormat`
 * 等待驱动（等后端 format 探测回传），与就绪门控彻底解耦（BUG-1047 A）。
 */
import { useEffect, useState } from 'react'
import { mediaItemStreamUrl, probeMediaStream } from '../../api/media'

/**
 * 单次 probe 的等待上限。即使它只是「后台修正」也不能挂住——
 * 引擎被脱管转码占满时 probe 会长时间不返回（BUG-795/799 实测）。
 */
const STREAM_PROBE_TIMEOUT_MS = 4000

/**
 * BUG-1047 A：`preparing` 伪状态已彻底删除 —— 它在 BUG-980 后就没有生产者，
 * 留着只会让「正在优化」遮罩的判据看起来有两套来源。
 * `unknown` = 不在范围（图片 / TG / 无 streamSrc）；`ready` = 放行挂 video。
 */
export type StreamReadiness = 'unknown' | 'ready'

/**
 * BUG-866：门控结论 + **投递形态**。
 *
 * `staticReady` 必须与 `phase === 'ready'` 分开表达 —— 门控是**放行**语义（取不到、
 * 超时、转码终态失败都放行，避免「优化中」变成死状态），放行不等于「盘上有静态文件」。
 * 播放器拿它决定「`/stream` 是静态 Range 文件还是 live 分片流」：前者倍速走原生
 * `playbackRate`，后者必须钳 1 并派生 `?speed=N` 变体（BUG-866）。
 *
 * 只有两个**正证**能置 `true`：剧集详情下发 `streamReady === true`（引擎同一判定）、
 * 或 `probe.ready === true`（引擎说代理已落盘）。其余分支一律 `false`。
 */
export interface StreamReadinessState {
  phase: StreamReadiness
  staticReady: boolean
  /**
   * BUG-1075：`/stream` 是否有可投递副本（proxy / part）。
   * `true` = 有；`false` = 引擎明确说没有；`null` = 尚未探明 / 不适用（TG 直流）。
   * 播放器用它避免对已知无副本的条目发出必 410 的媒体请求。
   */
  copyAvailable: boolean | null
}

/** 状态带 itemId 键：切集后旧集的 in-flight 结论不得渲染到新集上。 */
type KeyedState = { id: number | null; phase: StreamReadiness; staticReady: boolean; copyAvailable: boolean | null }

const IDLE: KeyedState = { id: null, phase: 'unknown', staticReady: false, copyAvailable: null }

/**
 * @param knownReady 剧集详情下发的 `streamReady`（唯一真源）。
 *   `true` = 列表判「已缓存」⇒ 直接放行；`false` = 列表判「待优化」⇒ 预烤轮询；
 *   `null` = 无该信息（TG 直流 / 详情未到）⇒ 沿用 probe 判定。
 */
export function useStreamReadiness(
  itemId: number | null,
  enabled: boolean,
  knownReady: boolean | null = null,
): StreamReadinessState {
  const [state, setState] = useState<KeyedState>(IDLE)

  useEffect(() => {
    if (!enabled || itemId == null) {
      setState(IDLE)
      return
    }
    // BUG-866：`streamReady === true` 同时是「静态代理在盘上」的正证。
    if (knownReady === true) {
      setState({ id: itemId, phase: 'ready', staticReady: true, copyAvailable: true })
      return
    }
    /**
     * ★ BUG-980（2026-11-13，用户「能放为什么要预烤?」的后续）。
     *
     * 旧实现在这里 `setState({ phase: 'preparing' })` 然后每 2s probe，只认
     * `ready === true` 才挂 `<video>`。理由是 BUG-783 当年实测「代理未就绪时
     * `/stream` 是流式无 moov 的实时转码，播放器只能原地转圈」。
     *
     * **这条已不成立**。现在的 `/stream` 在烤制进行中返回
     * `x-orig-stream: part` + `accept-ranges` + `content-length`（当前 .part 大小），
     * 是真能播的 mp4。实测（series 968 ep1621 / item 2212，HEVC 187s）：
     *
     *   firstFrame=1562ms  advanced=7.96/8s  buffered=137.47
     *
     * 也就是说「等整集转完」把一件 1.5 秒就能看的事锁到了 86 秒之后
     * （187s ÷ 2.17x 转码速度）。用户看到的「缓存了没法播放」正是这段时间。
     *
     * 现在：**有字节就直接放行**，`staticReady` 只表达「盘上有没有完整静态代理」
     * （决定倍速走原生还是派生 `?speed=N` 变体），不再拿它当播放闸门。
     * 边转边看的「播到已转码末尾」由播放器侧的续播机制接住（见 VideoPlayer
     * 的 `part` 续播 effect）。
     */
    setState({ id: itemId, phase: 'ready', staticReady: false, copyAvailable: null })

    let alive = true
    /** 后台静默 probe：只用于把 `staticReady` 修正为真（不阻塞渲染）。 */
    const controller = new AbortController()
    const probeOnce = async () => {
      const r = await probeMediaStream(
        mediaItemStreamUrl(itemId),
        controller.signal,
        STREAM_PROBE_TIMEOUT_MS,
      )
      if (!alive) return
      // BUG-1075：probe 的 mode 是唯一「有没有副本」事实源。超时 / 非 2xx 返回 null，
      // 也按「没有副本」处理 —— 宁可给出显式生成出口，也不能让播放器对未知源
      // 反复发必 410 的媒体请求制造风暴。
      const copyAvailable = r ? r.mode === 'proxy' || r.mode === 'part' : false
      setState({
        id: itemId,
        phase: 'ready',
        staticReady: Boolean(r?.ready),
        copyAvailable,
      })
    }
    void probeOnce()
    return () => {
      alive = false
      controller.abort()
    }
  }, [itemId, enabled, knownReady])

  // 键不匹配 = 上一个集的结论，渲染层按「不在门控范围」处理（不显示遮罩）。
  if (state.id !== itemId) return { phase: 'unknown', staticReady: false, copyAvailable: null }
  return { phase: state.phase, staticReady: state.staticReady, copyAvailable: state.copyAvailable }
}
