'use strict'
/**
 * BUG-783：播放前的「这集真的能直放吗」门控。
 *
 * 用户裁定：「只有可以直接流畅播放的这才叫已缓存」——列表上的字节态只回答
 * 「源文件在不在盘」，回答不了「能不能马上放」。实测（2026-11-04）：
 *
 *   - 源文件 `3320-media.mp4` 的 `moov` 在文件**尾部**（未 faststart）⇒ 浏览器
 *     边下边播拿不到索引，必须几乎整段下载完才出第一帧；
 *   - 转码代理（`-movflags +faststart`）已就绪时是 157MB / 435s 的完整 H.264，
 *     秒开；
 *   - 代理**未就绪**时 `/stream` 走实时冷转码（流式无 moov），播放器只能原地
 *     转圈 —— 用户看到的就是「0:00 / 7:15 一直转」。
 *
 * 所以播放页在挂 `<video>` 之前先问一次 `probe`：代理已落盘 ⇒ 直接播；未落盘 ⇒
 * 显示「正在优化」并触发一次后台预烤，轮询到就绪再播。**绝不让 video 去拉那条
 * 必然转圈的实时流**。
 *
 * BUG-789（2026-11-04）：**唯一真源**收口。列表「已缓存 / 待优化」读的是剧集详情
 * 下发的 `streamReady`（引擎同一判定），播放门控却又用 `/stream?probe=1` 二次判定。
 * 两个真源不一致的窗口里（probe 瞬时 false / 网络抖动 / 引擎忙），一个列表明确标
 * 「已缓存」的集会被锁在 preparing 遮罩 —— 用户「点待优化再切到已缓存，无法播放、
 * 卡死」的实证即由此产生。现在 `knownReady === true` 直接放行，不再二次 probe；
 * `knownReady === false` 才走预烤轮询（代理落盘后 probe 说 ready 即放行）；
 * 无信息（TG 直流）沿用原行为。状态按 itemId 键控，切集瞬间旧集的 preparing
 * 不会残留到新集渲染。
 *
 * 边界（不制造新的「永远转圈」）：
 *   - 探针请求本身失败（服务不可达）⇒ 放行，交给播放器如实报错，不伪造「优化中」；
 *   - 转码已终态失败（`exhausted`）⇒ 放行，交给既有失败提示条；
 *   - 超过 `STREAM_PREPARE_MAX_MS` ⇒ 放行（预烤异常时不把用户锁在遮罩里）。
 */
import { useEffect, useState } from 'react'
import { bakeMediaItem, mediaItemStreamUrl, probeMediaStream } from '../../api/media'

/** 轮询间隔：预烤期间每 2s 问一次，够快又不打爆引擎。 */
const STREAM_PREPARE_POLL_MS = 2000

/** BUG-799：轮询退避上限 —— 引擎忙时不以 2s 高频空转。 */
const STREAM_PREPARE_POLL_MAX_MS = 10_000

/**
 * BUG-795 / BUG-799：单次 probe 的等待上限。引擎被脱管转码占满时 probe 会挂住，
 * 门控就永久锁在 preparing 遮罩（整页 `<VideoPlayer>` 被卸载）⇒ 用户看到的
 * 「多次切换后所有视频无法播放」。超时按「取不到」放行，不伪造「优化中」。
 */
const STREAM_PROBE_TIMEOUT_MS = 4000

/** 等待上限：超时放行，避免「优化中」变成新的死状态。 */
const STREAM_PREPARE_MAX_MS = 5 * 60 * 1000

/**
 * 调试覆盖（BUG-786 验收用）：`localStorage.ORIG_STREAM_PREPARE_MAX_MS` 可缩短
 * 放行时限。产品语义不变（超时 = 放行给播放器如实呈现，不伪造状态）；
 * 验收脚本据此在秒级内走到「live 冷流」分支，不必真等 5 分钟。
 */
function prepareMaxMs(): number {
  try {
    const v = Number(window.localStorage.getItem('ORIG_STREAM_PREPARE_MAX_MS'))
    if (Number.isFinite(v) && v > 0) return v
  } catch {
    // 无 storage（隐私模式）＝用默认上限
  }
  return STREAM_PREPARE_MAX_MS
}

/**
 * `unknown` = 不在门控范围（图片 / TG 条目 / 无 streamSrc）；
 * `preparing` = 代理未就绪，正在预烤；`ready` = 可以挂 video。
 */
export type StreamReadiness = 'unknown' | 'preparing' | 'ready'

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
}

/** 状态带 itemId 键：切集后旧集的 in-flight 结论不得渲染到新集上。 */
type KeyedState = { id: number | null; phase: StreamReadiness; staticReady: boolean }

const IDLE: KeyedState = { id: null, phase: 'unknown', staticReady: false }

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
    // BUG-789：列表已判定「已缓存」的集不再二次 probe。两个真源不一致时，
    // 以引擎下发到详情的 `streamReady` 为准（与状态灯同一出口）。
    // BUG-866：`streamReady === true` 同时是「静态代理在盘上」的正证。
    if (knownReady === true) {
      setState({ id: itemId, phase: 'ready', staticReady: true })
      return
    }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()
    /** BUG-799：bake 幂等，一轮门控只触发一次；旧实现每个 2s tick 都重复请求。 */
    let bakeRequested = false
    let poll = 0
    // ★ 未确认前先按「未就绪」处理：宁可多显示 100ms 的等待面，也不要在第一次 probe
    //   返回之前就把 `<video>` 挂上去——那一瞬间它会开始拉 /stream，而冷缓存下这条流
    //   没有 moov 索引，正是用户看到的死转圈。probe 命中代理会立刻转 ready，几乎无感。
    setState({ id: itemId, phase: 'preparing', staticReady: false })

    /** BUG-834：外部 AbortController —— 切集 / 卸载时真正取消 in-flight probe。 */
    const controller = new AbortController()
    const tick = async () => {
      // BUG-834：等待上限改由 `probeMediaStream` 内置的 AbortController **真取消**
      // 落实。原来是 `Promise.race` 假取消：超时后那个挂住的 fetch 仍在后台继续跑，
      // 只是门控不再等它；现在超时 / 切集都会 abort 掉请求本身。
      const r = await probeMediaStream(
        mediaItemStreamUrl(itemId),
        controller.signal,
        STREAM_PROBE_TIMEOUT_MS,
      )
      if (!alive) return
      if (!r) {
        // 取不到 ≠ 未就绪：服务层故障交给播放器报「不可达」，不在这里无限占位。
        // BUG-866：放行但**不**声明静态（取不到就没有正证）。
        setState({ id: itemId, phase: 'ready', staticReady: false })
        return
      }
      if (r.ready) {
        // BUG-866：引擎说代理已落盘 ⇒ 静态 Range 文件。
        setState({ id: itemId, phase: 'ready', staticReady: true })
        return
      }
      if (r.failed && r.exhausted) {
        // 转码终态失败：放行给既有失败提示条，但盘上没有静态文件。
        setState({ id: itemId, phase: 'ready', staticReady: false })
        return
      }
      setState({ id: itemId, phase: 'preparing', staticReady: false })
      // BUG-799：只触发一次。旧实现每 2s 无条件 `bakeMediaItem`，即使没有任何
      // 播放也在持续向引擎补 spawn 请求，是「无消费者仍持续起 ffmpeg」的前端驱动源。
      if (!bakeRequested) {
        bakeRequested = true
        void bakeMediaItem(itemId)
      }
      if (Date.now() - startedAt > prepareMaxMs()) {
        setState({ id: itemId, phase: 'ready', staticReady: false })
        return
      }
      // 退避 2s → 4s → … → 10s 上限：引擎忙时不高频空转。
      poll += 1
      timer = setTimeout(
        () => void tick(),
        Math.min(STREAM_PREPARE_POLL_MS * poll, STREAM_PREPARE_POLL_MAX_MS),
      )
    }

    void tick()
    return () => {
      alive = false
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [itemId, enabled, knownReady])

  // 键不匹配 = 上一个集的结论，渲染层按「不在门控范围」处理（不显示遮罩）。
  if (state.id !== itemId) return { phase: 'unknown', staticReady: false }
  return { phase: state.phase, staticReady: state.staticReady }
}
