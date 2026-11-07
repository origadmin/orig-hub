'use strict'

/**
 * _probe_raw_vs_stream_facts.cjs — 事实取证：`/raw` 到底带来什么、与用户报的问题视频有无关系。
 *
 * 只做只读探测（bounded Range 读 1 MiB），不改库、不写代理、不启停服务。
 * 结果同时打印到 stdout 与 verify_shots/raw_facts/result.json。
 *
 * 用法：node tauri-shell/verify/_probe_raw_vs_stream_facts.cjs
 * 前提：dev 栈（daemon :19786）+ 本机 Edge（cdp.cjs 自动定位）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const OUT = path.join(ROOT, 'verify_shots', 'raw_facts')
fs.mkdirSync(OUT, { recursive: true })

// 端口真源：与 _lib_endpoints.cjs 同一条规则，绝不写死。
const DAEMON = process.env.DAEMON_URL || process.env.ORIG_DAEMON_API ||
  (() => {
    try {
      const st = JSON.parse(execFileSync('python', ['scripts/dev_services.py', '--status'], {
        cwd: ROOT, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'],
      }))
      return `http://127.0.0.1:${st.port}`
    } catch {
      throw new Error('cannot read the registered daemon port from dev_services.py --status')
    }
  })()

// 2198 = 用户 2026-11-07 报的「HEVC·mov·1080p·10.4 Mbps·377 MB·5:04」精确匹配条目
const HEVC_ID = 2198
// 1971 = 同库 H.264/mov，浏览器原生可解（codec 感知 /raw 的受益样本）
const H264_ID = 1971
const RANGE_BYTES = 1024 * 1024

async function getJson(p) {
  const r = await fetch(`${DAEMON}${p}`, { signal: AbortSignal.timeout(8000) })
  return { status: r.status, json: await r.json().catch(() => null) }
}

/** 与 api/media.ts::isBrowserNativePlayable 同一判据（独立复算，证明不是照抄结论）。 */
function nativePlayable(fmt) {
  if (!fmt || !fmt.available || !fmt.format) return false
  const c = (fmt.format.container || '').toLowerCase()
  const codec = (fmt.format.codec || '').toLowerCase()
  if (!['mp4', 'mov', 'm4v', 'webm'].includes(c)) return false
  return /^(h264|avc|vp9|vp09|mjpeg|mpeg4)/.test(codec)
}

/** bounded Range 读取：返回真实 TTFB、耗时、字节、响应头。 */
async function probeBytes(urlPath) {
  const t0 = performance.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const r = await fetch(`${DAEMON}${urlPath}`, {
      headers: { Range: `bytes=0-${RANGE_BYTES - 1}` },
      signal: controller.signal,
    })
    const ttfb = performance.now() - t0
    let bytes = 0
    const reader = r.body.getReader()
    try {
      while (bytes < RANGE_BYTES) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.length
      }
    } catch { /* client-side abort / stream closed is part of the measurement */ }
    try { await reader.cancel() } catch { /* ignore */ }
    const elapsed = performance.now() - t0
    return {
      status: r.status,
      ttfbMs: Math.round(ttfb * 100) / 100,
      elapsedMs: Math.round(elapsed * 100) / 100,
      bytes,
      mbps: Math.round((bytes / 1048576) / (elapsed / 1000) * 100) / 100,
      xOrigStream: r.headers.get('x-orig-stream'),
      acceptRanges: r.headers.get('accept-ranges'),
      contentType: r.headers.get('content-type'),
    }
  } finally {
    clearTimeout(timer)
  }
}

function ffmpegCount() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq ffmpeg.exe', '/NH'], {
      encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
    })
    return (out.match(/ffmpeg\.exe/gi) || []).length
  } catch {
    return -1
  }
}

/** 在真实 Edge 里挂 <video>：等首帧 → 再等 800ms → 真 play 1s，判定「能不能解/能不能播」。 */
async function decodeProbe(page, url, label) {
  return page.evaluate(async ({ url, label, timeoutMs }) => {
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.style.width = '320px'
    document.body.appendChild(v)
    const t0 = performance.now()
    const why = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), timeoutMs)
      v.addEventListener('loadeddata', () => { clearTimeout(timer); resolve('loadeddata') })
      v.addEventListener('error', () => { clearTimeout(timer); resolve('error') })
      v.src = url
      v.load()
    })
    const firstFrameMs = Math.round(performance.now() - t0)
    // loadeddata 只说明「有数据」，videoWidth=0 可能是 HEVC 视频轨根本没解出来；
    // 再给 800ms 并真的 play 1s，用 currentTime 是否推进证伪「能播」。
    await new Promise((r) => setTimeout(r, 800))
    const widthAfterWait = v.videoWidth
    let playError = null
    const t1 = v.currentTime
    try { await v.play() } catch (e) { playError = String(e) }
    await new Promise((r) => setTimeout(r, 1000))
    const playedSecs = Math.round((v.currentTime - t1) * 1000) / 1000
    try { v.pause() } catch { /* ignore */ }
    const out = {
      label, why, firstFrameMs,
      errorCode: v.error ? v.error.code : null,
      errorMessage: v.error ? v.error.message : null,
      readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight,
      widthAfterWait, playError, playedSecs, currentSrc: v.currentSrc,
    }
    v.remove()
    return out
  }, { url, label, timeoutMs: 6000 })
}

/** 持续播放 5s：用真实 decoded/dropped 帧数与 currentTime 推进判「卡不卡」，而非凭感觉。 */
async function sustainedProbe(page, url, rate, label) {
  return page.evaluate(async ({ url, rate, label, seconds }) => {
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.style.width = '320px'
    document.body.appendChild(v)
    const ok = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 6000)
      v.addEventListener('loadeddata', () => { clearTimeout(t); resolve(true) })
      v.addEventListener('error', () => { clearTimeout(t); resolve(false) })
      v.src = url
      v.load()
    })
    if (!ok) { v.remove(); return { label, rate, ok: false } }
    v.playbackRate = rate
    try { await v.play() } catch (e) {
      v.remove()
      return { label, rate, ok: false, playError: String(e) }
    }
    const q0 = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null
    const t0 = performance.now()
    const c0 = v.currentTime
    await new Promise((r) => setTimeout(r, seconds * 1000))
    const elapsed = (performance.now() - t0) / 1000
    const q1 = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null
    const played = v.currentTime - c0
    const decoded = q0 && q1 ? q1.totalVideoFrames - q0.totalVideoFrames : null
    const dropped = q0 && q1 ? q1.droppedVideoFrames - q0.droppedVideoFrames : null
    try { v.pause() } catch { /* ignore */ }
    const out = {
      label, rate, ok: true, width: v.videoWidth, height: v.videoHeight,
      elapsed: Math.round(elapsed * 100) / 100,
      playedSecs: Math.round(played * 100) / 100,
      effectiveRate: Math.round((played / elapsed) * 100) / 100,
      decodedFrames: decoded, droppedFrames: dropped,
      dropPct: decoded ? Math.round((dropped / decoded) * 1000) / 10 : null,
      errorCode: v.error ? v.error.code : null,
    }
    v.remove()
    return out
  }, { url, rate, label, seconds: 5 })
}

async function main() {
  const result = { at: new Date().toISOString(), daemon: DAEMON, formats: {}, bytes: {}, browser: {} }

  // ── A. 真实库格式 & 原生可播判定 ───────────────────────────────────
  for (const id of [HEVC_ID, H264_ID]) {
    const f = await getJson(`/api/media/items/${id}/format`)
    result.formats[id] = { ...f.json, nativePlayable: nativePlayable(f.json) }
    console.log(`[A] item ${id}: ${f.json?.format?.container}/${f.json?.format?.codec} ` +
      `bitrate=${f.json?.format?.bitrate} size=${f.json?.format?.sizeBytes} ` +
      `duration=${f.json?.format?.durationSecs}s nativePlayable=${nativePlayable(f.json)}`)
  }
  const probeHevc = await getJson(`/api/media/items/${HEVC_ID}/stream?probe=1`)
  const probeH264 = await getJson(`/api/media/items/${H264_ID}/stream?probe=1`)
  result.probe = { [HEVC_ID]: probeHevc.json, [H264_ID]: probeH264.json }
  console.log(`[A] probe ${HEVC_ID}: ${JSON.stringify(probeHevc.json)}`)
  console.log(`[A] probe ${H264_ID}: ${JSON.stringify(probeH264.json)}`)

  // ── B. raw / stream 的真实字节投递 ─────────────────────────────────
  for (const [id, ep] of [[HEVC_ID, 'raw'], [HEVC_ID, 'stream'], [H264_ID, 'raw'], [H264_ID, 'stream']]) {
    const before = ffmpegCount()
    const r = await probeBytes(`/api/media/items/${id}/${ep}`)
    const after = ffmpegCount()
    result.bytes[`${id}/${ep}`] = { ...r, ffmpegBefore: before, ffmpegAfter: after }
    console.log(`[B] ${id}/${ep}: http=${r.status} ttfb=${r.ttfbMs}ms ` +
      `1MiB=${r.elapsedMs}ms (${r.mbps} MiB/s) mode=${r.xOrigStream || '-'} ` +
      `ranges=${r.acceptRanges || '-'} ffmpeg=${before}->${after}`)
  }

  // ── C. 浏览器解码能力（真实 Edge，不是推测） ───────────────────────
  // 默认 headless（带 --disable-gpu）；RAW_FACTS_MODES=headless,headful 再跑一次
  // 有真实 GPU 合成窗口的 headful，排除「无头禁用硬解」造成的 HEVC 假阴性。
  const modes = (process.env.RAW_FACTS_MODES || 'headless').split(',').map((s) => s.trim()).filter(Boolean)
  result.browser = {}
  for (const mode of modes) {
  const browser = await cdp.launch({ headless: mode !== 'headful' })
  try {
    const page = await browser.newPage()
    // 必须在真实的 http origin（:5180）里测：opaque origin 的 about:blank 下
    // Chromium 会直接给 MEDIA_ERR_SRC_NOT_SUPPORTED（2~5ms），那是环境假阴性，
    // 不是解码能力结论。
    await page.goto(`${process.env.APP_URL || 'http://127.0.0.1:5180/'}`, {
      waitUntil: 'domcontentloaded', timeout: 60000,
    })
    const capability = await page.evaluate(async () => {
      const v = document.createElement('video')
      const types = {
        h264: 'video/mp4; codecs="avc1.640028"',
        hevc_hvc1: 'video/mp4; codecs="hvc1.1.6.L120.B0"',
        hevc_hev1: 'video/mp4; codecs="hev1.1.6.L120.B0"',
        av1: 'video/mp4; codecs="av01.0.05M.08"',
        mpegts: 'video/mp2t; codecs="avc1.640028"',
      }
      const canPlayType = {}
      const isTypeSupported = {}
      for (const [k, t] of Object.entries(types)) {
        canPlayType[k] = v.canPlayType(t)
        try { isTypeSupported[k] = MediaSource.isTypeSupported(t) } catch { isTypeSupported[k] = 'MediaSource unavailable' }
      }
      let decodingInfo = null
      try {
        decodingInfo = await navigator.mediaCapabilities.decodingInfo({
          type: 'file',
          video: { contentType: types.hevc_hvc1, width: 1920, height: 1080, bitrate: 10380000, framerate: 30 },
        })
      } catch (e) { decodingInfo = { error: String(e) } }
      return { ua: navigator.userAgent, canPlayType, isTypeSupported, decodingInfo }
    })
    console.log(`[C:${mode}] UA: ${capability.ua}`)
    console.log(`[C:${mode}] canPlayType: ${JSON.stringify(capability.canPlayType)}`)
    console.log(`[C:${mode}] isTypeSupported: ${JSON.stringify(capability.isTypeSupported)}`)
    console.log(`[C:${mode}] decodingInfo(HEVC 1080p 10.4Mbps): ${JSON.stringify(capability.decodingInfo)}`)

    result.browser[mode] = { capability, decode: [] }
    for (const [id, ep, label] of [
      [HEVC_ID, 'raw', 'HEVC/mov via /raw'],
      [HEVC_ID, 'stream', 'HEVC item via baked H.264 /stream'],
      [H264_ID, 'raw', 'H.264/mov via /raw'],
    ]) {
      const d = await decodeProbe(page, `${DAEMON}/api/media/items/${id}/${ep}`, label)
      result.browser[mode].decode.push(d)
      console.log(`[C:${mode}] ${label}: why=${d.why} firstFrame=${d.firstFrameMs}ms ` +
        `error=${d.errorCode} width=${d.videoWidth}x${d.videoHeight} ` +
        `widthAfterWait=${d.widthAfterWait} playedSecs=${d.playedSecs} playError=${d.playError || '-'}`)
    }

    // 只有 headful（有真实 GPU 合成）才做持续播放判定：headless --disable-gpu
    // 会把硬解关掉，用它评价「卡不卡」是环境假阴性。
    if (mode === 'headful') {
      result.browser[mode].sustained = []
      for (const [id, ep, label] of [
        [HEVC_ID, 'raw', 'HEVC raw'],
        [HEVC_ID, 'stream', 'HEVC baked proxy'],
        [H264_ID, 'raw', 'H264 raw'],
      ]) {
        for (const rate of [1, 2, 4]) {
          const s = await sustainedProbe(page, `${DAEMON}/api/media/items/${id}/${ep}`, rate, label)
          result.browser[mode].sustained.push(s)
          console.log(`[C:headful] sustained ${label} @${rate}x: ok=${s.ok} ` +
            `effRate=${s.effectiveRate} decoded=${s.decodedFrames} dropped=${s.droppedFrames} ` +
            `drop=${s.dropPct}% ${s.width || 0}x${s.height || 0}`)
        }
      }
    }
  } finally {
    await browser.close()
  }
  }

  const outFile = path.join(OUT, 'result.json')
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8')
  console.log(`\nEVIDENCE ${outFile}`)
}

main().catch((e) => { console.error('FATAL', e); process.exit(2) })
