'use strict'

/**
 * _probe_format_facts.cjs — 只读取证：运行时解码能力 + 各容器/编码的真实播放性能。
 *
 * 回答三件事（全部本机实测，不含推断）：
 *   1. 浏览器里 WASM / WebCodecs / WebGPU 各自能碰到哪一层解码硬件；
 *   2. 同一段 1080p30 内容在 mov/mp4/fMP4/webm/MPEG-TS 伪装/预烤代理下的
 *      首帧、seek、1x/2x/4x 丢帧、Range 预读量；
 *   3. MPEG-TS 伪装 .mp4 是否只需 remux（-c copy）即可恢复可播。
 *
 * 不写库、不生成代理、不启停服务、不改产品代码。样本文件在系统临时目录
 * os.tmpdir()/orighub-format-facts（FORMAT_FACTS_DIR 可覆盖），结果落
 * verify_shots/format_facts/result.json。
 *
 * 用法：node tauri-shell/verify/_probe_format_facts.cjs
 * 前提：本机 Edge（cdp.cjs 自动定位）+ headful（headless --disable-gpu 是已知假阴性）。
 */

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DIR = process.env.FORMAT_FACTS_DIR || path.join(os.tmpdir(), 'orighub-format-facts')
const OUT = path.join(ROOT, 'verify_shots', 'format_facts')
fs.mkdirSync(OUT, { recursive: true })

// 同一段源：item 2198 (HEVC·mov·1080p30·10.4Mbps) 的前 30s；
// proxy_h264 是产品当前实际播放的整集预烤产物；ts_* 是库里真实的 MPEG-TS 伪装条目 488
// （720x1280 / 24fps，fps 只用于倍速帧率折算）。
const SAMPLES = [
  { name: 'hevc_mov.mov', label: 'HEVC / MOV（原始 /raw）', mime: 'video/quicktime', fps: 30 },
  { name: 'hevc_mp4.mp4', label: 'HEVC / MP4（remux，零重编码）', mime: 'video/mp4; codecs="hvc1.1.6.L120.B0"', fps: 30 },
  { name: 'h264_mp4.mp4', label: 'H.264 / MP4 faststart（重编码）', mime: 'video/mp4; codecs="avc1.640028"', fps: 30 },
  { name: 'h264_fmp4.mp4', label: 'H.264 / fragmented MP4', mime: 'video/mp4; codecs="avc1.640028"', fps: 30 },
  { name: 'proxy_h264.mp4', label: '产品当前预烤 H.264 代理（整集）', mime: 'video/mp4; codecs="avc1.640028"', fps: 30 },
  { name: 'vp9_webm.webm', label: 'VP9 / WebM（重编码）', mime: 'video/webm; codecs="vp09.00.10.08"', fps: 30 },
  { name: 'mpegts_masked.mp4', label: 'MPEG-TS 伪装 .mp4（合成对照）', mime: 'video/mp4', fps: 30 },
  { name: 'ts_original.mp4', label: '库里真实 MPEG-TS 条目 488', mime: 'video/mp4', fps: 24 },
  { name: 'ts_remux.mp4', label: '条目 488 remux（-c copy）', mime: 'video/mp4; codecs="avc1.640028"', fps: 24 },
]

/** 带 Range 的静态服务；按文件名给 Content-Type，伪装 .mp4 故意给 video/mp4。 */
function startServer() {
  const stats = new Map()
  // 两个量必须分开：declaredBytes 是 Range 请求「声明」的范围（浏览器预读意图），
  // sentBytes 是真正写进 socket 的字节（实际 IO）。浏览器常常要了全文件却提前断开，
  // 把声明范围当传输量会凭空放大几十倍（首版实测 proxy 因此显示 1587 MiB）。
  const note = (name, declared, sent, from, to) => {
    const s = stats.get(name) || { requests: 0, declaredBytes: 0, sentBytes: 0, ranges: [] }
    s.requests += 1
    s.declaredBytes += declared
    s.sentBytes += sent
    if (s.ranges.length < 40) s.ranges.push(`${from}-${to}`)
    stats.set(name, s)
  }
  const contentType = (name) => {
    if (name.endsWith('.webm')) return 'video/webm'
    if (name.endsWith('.mov')) return 'video/quicktime'
    return 'video/mp4'
  }
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      // cdp.goto 的就绪判据是 `#root` 有子元素（见 lib/cdp.cjs:555），纯文本节点不算。
      res.end('<!doctype html><html><body><div id="root"><span>format facts</span></div></body></html>')
      return
    }
    if (!req.url.startsWith('/f/')) {
      res.writeHead(404); res.end(); return
    }
    const name = decodeURIComponent(req.url.slice(3).split('?')[0])
    const f = path.join(DIR, name)
    if (!fs.existsSync(f)) {
      res.writeHead(404); res.end(); return
    }
    const size = fs.statSync(f).size
    const ct = contentType(name)
    const range = req.headers.range
    let start = 0
    let end = size - 1
    let status = 200
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range)
      if (m) {
        start = Number(m[1])
        if (m[2]) end = Math.min(Number(m[2]), size - 1)
        status = 206
      }
    }
    const count = Math.max(0, end - start + 1)
    res.writeHead(status, {
      'content-type': ct,
      'accept-ranges': 'bytes',
      'content-length': String(count),
      ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    })
    if (req.method === 'HEAD') { note(name, 0, 0, start, end); res.end(); return }
    const stream = fs.createReadStream(f, { start, end })
    let sent = 0
    let recorded = false
    const record = () => {
      if (recorded) return
      recorded = true
      note(name, count, sent, start, end)
    }
    stream.on('data', (chunk) => { sent += chunk.length })
    stream.on('error', () => { record(); try { res.destroy() } catch { /* ignore */ } })
    stream.on('close', record)
    stream.pipe(res)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({
        base: `http://127.0.0.1:${port}`,
        reset: (name) => stats.delete(name),
        read: (name) => stats.get(name) || { requests: 0, declaredBytes: 0, sentBytes: 0, ranges: [] },
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

/** A. 运行时能力：WASM / WebGPU / WebCodecs / MSE / <video> 各自在哪一层。 */
async function runtimeCapability(page) {
  return page.evaluate(async () => {
    const out = {
      ua: navigator.userAgent,
      secureContext: window.isSecureContext,
      crossOriginIsolated: window.crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      wasmSimd: (() => {
        // 用 wasm-feature-detect 的 SIMD 探针（返回 v128 的最小合法模块）。
        // 同时跑一个空模块作「必中反例」：baseline 必须为 true，否则整个探测器不可信，
        // 这时报 inconclusive 而不是把格式错误误记成「不支持 SIMD」。
        const baseline = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
        if (!baseline) return 'inconclusive: WebAssembly.validate broken'
        try {
          return WebAssembly.validate(new Uint8Array([
            0, 97, 115, 109, 1, 0, 0, 0,
            1, 5, 1, 96, 0, 1, 123,
            3, 2, 1, 0,
            10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
          ]))
        } catch { return false }
      })(),
      webgpu: { exposed: 'gpu' in navigator },
      canPlayType: {},
      mse: {},
      webcodecs: {},
      mediaCapabilities: {},
    }
    // navigator.gpu 存在 ≠ 适配器可用；实测 requestAdapter。
    if (navigator.gpu) {
      try {
        const a = await navigator.gpu.requestAdapter()
        out.webgpu.adapter = !!a
        if (a) {
          out.webgpu.info = a.info ? {
            vendor: a.info.vendor, architecture: a.info.architecture,
            device: a.info.device, description: a.info.description,
          } : null
          out.webgpu.features = [...a.features].slice(0, 30)
        }
      } catch (e) { out.webgpu.error = String(e) }
    }
    const mimeTypes = [
      'video/mp4', 'video/mp4; codecs="avc1.640028"',
      'video/mp4; codecs="hvc1.1.6.L120.B0"', 'video/mp4; codecs="hev1.1.6.L120.B0"',
      'video/quicktime', 'video/webm; codecs="vp09.00.10.08"',
      'video/mp2t', 'video/mp4; codecs="av01.0.05M.08"',
    ]
    for (const m of mimeTypes) {
      const v = document.createElement('video')
      out.canPlayType[m] = v.canPlayType(m)
      if (window.MediaSource && MediaSource.isTypeSupported) {
        try { out.mse[m] = MediaSource.isTypeSupported(m) } catch { out.mse[m] = false }
      }
    }
    // WebCodecs 是浏览器内唯一可能走平台硬件解码块的显式 API。
    const configs = [
      ['avc1.640028', 'H.264 High L4.0'],
      ['hvc1.1.6.L120.B0', 'HEVC Main L4.0 (hvc1)'],
      ['hev1.1.6.L120.B0', 'HEVC Main L4.0 (hev1)'],
      ['vp09.00.10.08', 'VP9 profile0'],
      ['av01.0.05M.08', 'AV1 Main'],
    ]
    if (typeof VideoDecoder === 'undefined') {
      out.webcodecs.unavailable = true
    } else {
      for (const [codec, label] of configs) {
        const row = { label }
        for (const hw of ['no-preference', 'prefer-hardware']) {
          const cfg = { codec, codedWidth: 1920, codedHeight: 1080 }
          if (hw === 'prefer-hardware') cfg.hardwareAcceleration = hw
          try {
            const r = await VideoDecoder.isConfigSupported(cfg)
            row[hw] = {
              supported: r.supported,
              returnedHw: (r.config && r.config.hardwareAcceleration) || null,
            }
          } catch (e) { row[hw] = { error: String(e) } }
        }
        out.webcodecs[codec] = row
      }
    }
    for (const [mime, label] of [
      ['video/mp4; codecs="avc1.640028"', 'H.264'],
      ['video/mp4; codecs="hvc1.1.6.L120.B0"', 'HEVC'],
    ]) {
      try {
        const d = await navigator.mediaCapabilities.decodingInfo({
          type: 'file',
          video: { contentType: mime, width: 1920, height: 1080, bitrate: 10375829, framerate: 30 },
        })
        out.mediaCapabilities[label] = {
          supported: d.supported, smooth: d.smooth, powerEfficient: d.powerEfficient,
        }
      } catch (e) { out.mediaCapabilities[label] = { error: String(e) } }
    }
    return out
  })
}

/** B. 单个样本：首帧 → seek → 1x/2x/4x 持续播放帧统计。 */
async function measureSample(page, sample, url) {
  return page.evaluate(async ({ url, label, timeoutMs, fps }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.style.width = '320px'
    document.body.appendChild(v)
    const result = { label, playable: false, rates: [] }
    try {
      const t0 = performance.now()
      const first = await new Promise((resolve) => {
        let done = false
        const finish = (why, err) => {
          if (done) return
          done = true
          resolve({ why, ms: Math.round(performance.now() - t0),
            code: err ? err.code : null, message: err ? err.message : null })
        }
        const timer = setTimeout(() => finish('timeout'), timeoutMs)
        v.addEventListener('loadeddata', () => { clearTimeout(timer); finish('loadeddata') })
        v.addEventListener('error', () => { clearTimeout(timer); finish('error', v.error) })
        v.src = url
        v.load()
      })
      result.firstFrame = first
      if (first.why !== 'loadeddata') return result
      result.playable = true
      result.width = v.videoWidth
      result.height = v.videoHeight
      result.duration = Math.round(v.duration * 1000) / 1000
      result.currentSrc = v.currentSrc

      // seek 是「跳过区间」的核心动作：每次跳过都要做一次时间轴变换 + Range 重取。
      // 单次测量噪声很大（19ms ~ 345ms），对 25%/50%/75% 各测一轮取中位数。
      const rounds = []
      for (const frac of [0.25, 0.5, 0.75]) {
        const s0 = performance.now()
        const target = Math.max(0.5, Math.min(v.duration * frac, v.duration - 1))
        const seek = await new Promise((resolve) => {
          let done = false
          const finish = (why) => {
            if (done) return
            done = true
            resolve({ why, ms: Math.round(performance.now() - s0) })
          }
          const timer = setTimeout(() => finish('timeout'), 6000)
          v.addEventListener('seeked', () => { clearTimeout(timer); finish('seeked') }, { once: true })
          try { v.currentTime = target } catch (e) { clearTimeout(timer); finish('throw:' + String(e)) }
        })
        rounds.push({ frac, target: Math.round(target * 100) / 100, ...seek })
      }
      const sorted = rounds.map((r) => r.ms).sort((a, b) => a - b)
      result.seek = { medianMs: sorted[1], rounds }

      for (const rate of [1, 2, 4]) {
        // 首版缺陷：三段倍速从 50% 处连续播，30s 样本跑到 4x 时已撞到文件末尾
        // （累计只前进 6s 而不是 12s），于是所有短样本的 4x 都被压成 eff=0.48。
        // 每段前回到 0 并等 seeked，保证 4x 3s 需要的 12s 在 30s 样本内放得下。
        await new Promise((resolve) => {
          if (Math.abs(v.currentTime) < 0.05) { resolve(); return }
          let done = false
          const fin = () => { if (!done) { done = true; resolve() } }
          const timer = setTimeout(fin, 3000)
          v.addEventListener('seeked', () => { clearTimeout(timer); fin() }, { once: true })
          try { v.currentTime = 0 } catch { clearTimeout(timer); fin() }
        })
        const base = v.currentTime
        v.playbackRate = rate
        try { await v.play() } catch (e) { result.rates.push({ rate, playError: String(e) }); continue }
        const q0 = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null
        const p0 = performance.now()
        await sleep(3000)
        const q1 = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null
        const elapsed = (performance.now() - p0) / 1000
        // totalVideoFrames = 本应呈现的帧数；droppedVideoFrames = 其中被丢掉的帧数。
        const expected = q0 && q1 ? q1.totalVideoFrames - q0.totalVideoFrames : null
        const dropped = q0 && q1 ? q1.droppedVideoFrames - q0.droppedVideoFrames : null
        const advancedSecs = Math.round((v.currentTime - base) * 100) / 100
        result.rates.push({
          rate,
          expectedFrames: expected,
          dropped,
          droppedRatio: expected ? Math.round((dropped / expected) * 100) / 100 : null,
          // 实际送达帧率 / (源帧率 * 倍速)，<1 表示跟不上倍速。
          effRate: expected === null ? null : Math.round((expected / elapsed / (fps * rate)) * 100) / 100,
          framesPerSec: expected === null ? null : Math.round(expected / elapsed),
          advancedSecs,
          timeRate: Math.round((advancedSecs / elapsed / rate) * 100) / 100,
        })
        v.pause()
      }
      return result
    } finally {
      try { v.pause(); v.removeAttribute('src'); v.load(); v.remove() } catch { /* ignore */ }
    }
  }, { url, label: sample.label, timeoutMs: 9000, fps: sample.fps })
}

async function main() {
  const report = { at: new Date().toISOString(), dir: DIR, samples: [], capability: null }
  const missing = SAMPLES.filter((s) => !fs.existsSync(path.join(DIR, s.name)))
  if (missing.length) throw new Error(`missing sample files: ${missing.map((m) => m.name).join(', ')}`)

  const server = await startServer()
  console.log(`[serve] ${server.base} (${SAMPLES.length} samples, Range enabled)`)
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(`${server.base}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    report.capability = await runtimeCapability(page)
    const c = report.capability
    console.log(`[A] UA=${c.ua.slice(0, 90)}`)
    console.log(`[A] WebGPU exposed=${c.webgpu.exposed} adapter=${c.webgpu.adapter} info=${JSON.stringify(c.webgpu.info)}`)
    console.log(`[A] WASM SIMD=${c.wasmSimd} crossOriginIsolated=${c.crossOriginIsolated} SAB=${c.sharedArrayBuffer}`)
    console.log(`[A] mediaCapabilities=${JSON.stringify(c.mediaCapabilities)}`)
    for (const [k, v] of Object.entries(c.webcodecs)) {
      if (k === 'unavailable') { console.log(`[A] WebCodecs: unavailable`); continue }
      console.log(`[A] WebCodecs ${k} (${v.label}): default=${JSON.stringify(v['no-preference'])} prefer-hw=${JSON.stringify(v['prefer-hardware'])}`)
    }
    console.log(`[A] canPlayType HEVC(hvc1)=${JSON.stringify(c.canPlayType['video/mp4; codecs="hvc1.1.6.L120.B0"'])} mp2t=${JSON.stringify(c.canPlayType['video/mp2t'])}`)

    for (const s of SAMPLES) {
      server.reset(s.name)
      let row = { name: s.name, label: s.label }
      try {
        row.measure = await measureSample(page, s, `${server.base}/f/${encodeURIComponent(s.name)}?v=${Date.now()}`)
      } catch (e) {
        row.measure = { label: s.label, playable: false, fatal: String(e) }
      }
      const st = server.read(s.name)
      const size = fs.statSync(path.join(DIR, s.name)).size
      const mib = (n) => Math.round((n / 1048576) * 100) / 100
      row.io = {
        requests: st.requests,
        declaredMiB: mib(st.declaredBytes),
        sentMiB: mib(st.sentBytes),
        fileMiB: mib(size),
        sentRatioPct: Math.round((st.sentBytes / size) * 1000) / 10,
        declaredRatioPct: Math.round((st.declaredBytes / size) * 1000) / 10,
        firstRanges: st.ranges.slice(0, 4),
      }
      report.samples.push(row)
      const m = row.measure
      const r4 = (m.rates || []).find((x) => x.rate === 4) || {}
      console.log(
        `[B] ${s.name.padEnd(20)} playable=${String(m.playable).padEnd(5)} ` +
        `first=${m.firstFrame ? m.firstFrame.why + '/' + m.firstFrame.ms + 'ms' : '-'} ` +
        `${m.width || 0}x${m.height || 0} seekMedian=${m.seek ? m.seek.medianMs + 'ms' : '-'} ` +
        `4x frames=${r4.expectedFrames ?? '-'} drop=${r4.dropped ?? '-'}(${r4.droppedRatio ?? '-'}) ` +
        `eff=${r4.effRate ?? '-'} timeRate=${r4.timeRate ?? '-'} ` +
        `io=${row.io.requests}req sent=${row.io.sentMiB}MiB/${row.io.sentRatioPct}% ` +
        `declared=${row.io.declaredMiB}MiB/${row.io.declaredRatioPct}%`,
      )
    }
  } finally {
    await browser.close()
    await server.close()
  }
  // 必中反例：如果「已知解不了」的 TS 伪装条目也显示可播，或 9 个样本全不可播，
  // 说明是 server/浏览器环境坏了，而不是格式结论 —— 绝不能把这种结果当事实交付。
  const find = (n) => report.samples.find((x) => x.name === n)
  report.selfCheck = {
    negativeControl: !!(find('ts_original.mp4') && !find('ts_original.mp4').measure.playable),
    positiveControl: report.samples.some((x) => x.measure.playable),
    baselineWasmValid: report.capability && report.capability.wasmSimd !== undefined,
  }
  console.log(`[selfcheck] ${JSON.stringify(report.selfCheck)}`)
  if (!report.selfCheck.negativeControl || !report.selfCheck.positiveControl) {
    throw new Error('probe oracle invalid: negative/positive control did not hold')
  }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
  console.log(`[out] ${path.join(OUT, 'result.json')}`)
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
