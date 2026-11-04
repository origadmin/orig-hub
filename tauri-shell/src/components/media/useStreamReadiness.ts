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
 * 边界（不制造新的「永远转圈」）：
 *   - 探针请求本身失败（服务不可达）⇒ 放行，交给播放器如实报错，不伪造「优化中」；
 *   - 转码已终态失败（`exhausted`）⇒ 放行，交给既有失败提示条；
 *   - 超过 `STREAM_PREPARE_MAX_MS` ⇒ 放行（预烤异常时不把用户锁在遮罩里）。
 */
import { useEffect, useState } from 'react'
import { bakeMediaItem, mediaItemStreamUrl, probeMediaStream } from '../../api/media'

/** 轮询间隔：预烤期间每 2s 问一次，够快又不打爆引擎。 */
const STREAM_PREPARE_POLL_MS = 2000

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

export function useStreamReadiness(itemId: number | null, enabled: boolean): StreamReadiness {
  const [state, setState] = useState<StreamReadiness>('unknown')

  useEffect(() => {
    if (!enabled || itemId == null) {
      setState('unknown')
      return
    }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()
    // ★ 未确认前先按「未就绪」处理：宁可多显示 100ms 的等待面，也不要在第一次 probe
    //   返回之前就把 `<video>` 挂上去——那一瞬间它会开始拉 /stream，而冷缓存下这条流
    //   没有 moov 索引，正是用户看到的死转圈。probe 命中代理会立刻转 ready，几乎无感。
    setState('preparing')

    const tick = async () => {
      const r = await probeMediaStream(mediaItemStreamUrl(itemId))
      if (!alive) return
      if (!r) {
        // 取不到 ≠ 未就绪：服务层故障交给播放器报「不可达」，不在这里无限占位。
        setState('ready')
        return
      }
      if (r.ready || (r.failed && r.exhausted)) {
        setState('ready')
        return
      }
      setState('preparing')
      // 幂等；引擎侧已就绪会直接返回 ready，不会重复 spawn。
      void bakeMediaItem(itemId)
      if (Date.now() - startedAt > prepareMaxMs()) {
        setState('ready')
        return
      }
      timer = setTimeout(() => void tick(), STREAM_PREPARE_POLL_MS)
    }

    void tick()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [itemId, enabled])

  return state
}
