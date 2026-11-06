#!/usr/bin/env node
/**
 * BUG-853 验收：**待缓存条目的实时流必须有真实的实时余量**。
 *
 * 为什么需要这条断言（2026-11-07 用户：「bin验证失败,待缓存视频依然卡顿. 需要选择高码流视频」）：
 * 之前的验收（verify_bug864）只判「3 s 内 ≥8 KB」——那一档连 0.03x 实时都能过，
 * 于是「编码比实时还慢、播放器缓冲永远长不起来」这个**必然卡顿**的形态一直是绿的。
 * 卡顿的物理判据只有一条：**单位墙钟时间内产出的内容秒数必须显著大于 1**。
 *   - 等于 1.0x ⇒ 缓冲永远长不起来，任何抖动（后台烘焙、第二条流、浏览器解码）都饿播；
 *   - 实测旧实现（`-threads 4`）在 1080p30 源上是 **1.43x**，生产流实测 **~1.05x**
 *     ⇒ 用户看到的「待缓存依然卡顿」；
 *   - 现实现（`-threads 6`）实测 **2.17x**。
 *
 * 测量方法（不猜、不看日志）：直接读 MP4 的 `moof`/`tfdt` 解码时间戳。
 * 每收到一个 moof 记一次「内容秒 + 到达时刻」，对这串点做最小二乘求斜率 =
 * **内容秒 / 墙钟秒**。用相邻两点之间的差分而不是首尾绝对时刻，
 * 是为了把「首帧延迟 / 分片粒度」这两个常数偏置一起消掉。
 *
 * 选片规则（用户明令）：**必须选高码流视频**。低码率条目掩盖问题，
 * 所以脚本只从 ≥6 Mbps 的条目里挑，挑不到就 FAIL —— 绝不在一条轻量条目上假装通过。
 *
 * 走 `?t=1` 锚点流：锚点流是 live-only（不落盘、不进单飞表、不写 `.part`），
 * 因此本脚本可反复跑、不污染代理缓存，且**恒走实时编码路径**（不会被已烘焙的代理蒙混）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug853_cold_stream_realtime_headroom.cjs
 *   node ... --item 2197 --window 20000 --min-rate 1.8
 *
 * 牙（反向可证伪）：
 *   - 装回 `transcode_threads_per_job()` 的旧夹取 `(n/4).clamp(2,4)` ⇒ 实测 1.4x 左右，`min-rate` 必 FAIL；
 *   - 把 `?t=1` 去掉（改成命中已烘焙代理）⇒ 断言 ①「必须落在 live 路径」必 FAIL；
 *   - 把选片阈值降到 0 ⇒ 断言 ⓪「必须挑到高码流条目」在只有低码流库的环境必 FAIL。
 */
'use strict'

const http = require('http')

const DAEMON = { host: '127.0.0.1', port: 19786 }

/** 高码流门槛（Mbps）。低于它的条目编码负载轻，测不出「实时余量不够」这个缺陷。 */
const MIN_BITRATE_MBPS = 6
/** 实时余量门槛（内容秒 / 墙钟秒）。1.0 就是「刚好实时」= 必然周期性卡顿。 */
const MIN_CONTENT_RATE = 1.8
/** 首字节预算（ms），与 verify_bug864 同一口径。 */
const FIRST_BYTE_BUDGET_MS = 2000
/** 分片间隔上限（ms）：超过它说明编码中途卡住了（不是「平均够快」能掩盖的）。 */
const MAX_FRAGMENT_GAP_MS = 6000
/** 采样窗口（ms）。窗口太短会被分片粒度带偏。 */
const DEFAULT_WINDOW_MS = 20000
const MIN_FRAGMENTS = 3

let passed = 0
let failed = 0

function check(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`)
  }
}

function getJson(path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: DAEMON.host, port: DAEMON.port, path, timeout: 30000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        try {
          resolve(JSON.parse(text))
        } catch (e) {
          reject(new Error(`${path} -> non-JSON (${res.statusCode}): ${text.slice(0, 200)}`))
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`${path} timeout`)))
    req.on('error', reject)
  })
}

/** 码率（Mbps）；缺 size/duration 时返回 0。 */
function bitrateMbps(item) {
  const size = Number(item.size || 0)
  const dur = Number(item.duration || 0)
  if (size <= 0 || dur <= 0) return 0
  return (size * 8) / dur / 1e6
}

/**
 * 挑一条高码流、**有本地文件**的视频条目（锚点流需要源文件）。
 * 优先码率最高的；码率相同按像素数（= 编码负载）降序。
 */
async function pickHighBitrateItem(explicitId) {
  if (explicitId) {
    const item = await getJson(`/api/media/items/${explicitId}`)
    return item
  }
  const page = await getJson('/api/media/items?page=1&page_size=1000')
  const videos = (page.items || []).filter(
    (i) => i.kind === 'video' && i.filePath && Number(i.duration) > 0 && Number(i.size) > 0,
  )
  if (videos.length === 0) return null
  videos.sort((a, b) => {
    const d = bitrateMbps(b) - bitrateMbps(a)
    if (Math.abs(d) > 0.01) return d
    return Number(b.width || 0) * Number(b.height || 0) - Number(a.width || 0) * Number(a.height || 0)
  })
  return videos.find((i) => bitrateMbps(i) >= MIN_BITRATE_MBPS) || null
}

// ---- fMP4 解析：只取「视频轨 timescale」与每个 moof 的 tfdt ----

/** 在 [s,e) 内遍历同级 box，返回 [type, payloadStart, boxEnd]。 */
function* boxes(buf, s, e) {
  let o = s
  while (o + 8 <= e) {
    const size = buf.readUInt32BE(o)
    const type = buf.toString('latin1', o + 4, o + 8)
    if (size < 8) return
    yield [type, o + 8, o + size]
    o += size
  }
}

/** 按路径找第一个匹配的 box（一层层下钻），返回 [payloadStart, boxEnd]。 */
function findBox(buf, s, e, path) {
  for (const [type, a, b] of boxes(buf, s, e)) {
    if (type !== path[0]) continue
    if (path.length === 1) return [a, b]
    const hit = findBox(buf, a, b, path.slice(1))
    if (hit) return hit
  }
  return null
}

/** moov 里第一条轨（ffmpeg 输出恒 `-map 0:v:0` 在前）的 mdhd timescale。 */
function videoTimescale(buf) {
  const moov = findBox(buf, 0, buf.length, ['moov'])
  if (!moov) return null
  for (const [type, a, b] of boxes(buf, moov[0], moov[1])) {
    if (type !== 'trak') continue
    const mdhd = findBox(buf, a, b, ['mdia', 'mdhd'])
    if (!mdhd) continue
    const version = buf[mdhd[0]]
    return version === 1 ? buf.readUInt32BE(mdhd[0] + 20) : buf.readUInt32BE(mdhd[0] + 12)
  }
  return null
}

/** moof → 第一个 traf 的 tfdt（baseMediaDecodeTime，单位 timescale）。 */
function moofDecodeTime(buf, payloadStart, boxEnd) {
  const tfdt = findBox(buf, payloadStart, boxEnd, ['traf', 'tfdt'])
  if (!tfdt) return null
  const version = buf[tfdt[0]]
  if (version === 1) return Number(buf.readBigUInt64BE(tfdt[0] + 4))
  return buf.readUInt32BE(tfdt[0] + 4)
}

/**
 * 拉一条实时流，返回采样点（内容秒 vs 到达毫秒）。
 * 用 `?t=1` 锚点：live-only、不写盘、不进单飞表 ⇒ 可重复、恒走实时编码。
 */
function sampleStream(itemId, windowMs) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let tHeaders = null
    let tFirstByte = null
    let bytes = 0
    let contentType = null
    const frags = [] // { atMs, contentSecs }
    let timescale = null
    let buf = Buffer.alloc(0)
    let pos = 0
    let done = false

    const req = http.get(
      {
        host: DAEMON.host,
        port: DAEMON.port,
        path: `/api/media/items/${itemId}/stream?t=1`,
        timeout: 60000,
      },
      (res) => {
        tHeaders = Date.now() - started
        contentType = res.headers['x-orig-stream'] || null
        const status = res.statusCode
        if (status !== 200) {
          req.destroy()
          reject(new Error(`/stream -> HTTP ${status} (x-orig-stream=${contentType})`))
          return
        }
        res.on('data', (chunk) => {
          bytes += chunk.length
          if (tFirstByte === null) tFirstByte = Date.now() - started
          buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
          // 增量吃 box：只处理**完整**的顶层 box。
          for (;;) {
            if (pos + 8 > buf.length) break
            const size = buf.readUInt32BE(pos)
            const type = buf.toString('latin1', pos + 4, pos + 8)
            if (size < 8 || pos + size > buf.length) break
            if (type === 'moof') {
              const dt = moofDecodeTime(buf, pos + 8, pos + size)
              if (dt !== null) frags.push({ atMs: Date.now() - started, tfdt: dt })
            }
            pos += size
          }
          // 已消费的前缀不留在内存里（分片是 MB 级，20 s 能到几十 MB）。
          if (pos > 0 && pos > buf.length / 2) {
            if (timescale === null) timescale = videoTimescale(buf)
            buf = buf.subarray(pos)
            pos = 0
          }
        })
      },
    )

    const finish = () => {
      if (done) return
      done = true
      req.destroy()
      if (timescale === null) timescale = videoTimescale(buf)
      resolve({ tHeaders, tFirstByte, bytes, mode: contentType, frags, timescale, windowMs })
    }
    const timer = setTimeout(finish, windowMs)
    req.on('error', (e) => {
      clearTimeout(timer)
      if (done) return
      done = true
      reject(e)
    })
    req.on('timeout', () => {
      clearTimeout(timer)
      finish()
    })
  })
}

/** 最小二乘斜率：内容秒 / 墙钟秒。 */
function contentRate(samples, timescale) {
  const pts = samples.map((s) => ({ x: s.atMs / 1000, y: s.tfdt / timescale }))
  const n = pts.length
  if (n < 2) return { rate: 0, n }
  const mx = pts.reduce((a, p) => a + p.x, 0) / n
  const my = pts.reduce((a, p) => a + p.y, 0) / n
  let num = 0
  let den = 0
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my)
    den += (p.x - mx) * (p.x - mx)
  }
  return { rate: den > 0 ? num / den : 0, n }
}

async function main() {
  const argv = process.argv.slice(2)
  const argOf = (flag) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const itemId = argOf('--item') ? Number(argOf('--item')) : null
  const windowMs = argOf('--window') ? Number(argOf('--window')) : DEFAULT_WINDOW_MS
  const minRate = argOf('--min-rate') ? Number(argOf('--min-rate')) : MIN_CONTENT_RATE

  const item = await pickHighBitrateItem(itemId)
  // ⓪ 选片：必须高码流。选不到就 FAIL —— 在轻量条目上测出来的「绿」没有意义。
  check(
    `选片必须 ≥${MIN_BITRATE_MBPS} Mbps 且有本地源文件`,
    Boolean(item),
    item
      ? `item ${item.id} ${bitrateMbps(item).toFixed(2)} Mbps ${item.width}x${item.height} ${item.duration}s ${item.title || ''}`
      : '库内没有满足条件的高码流视频（低码率条目测不出实时余量）',
  )
  if (!item) return

  const sample = await sampleStream(item.id, windowMs)
  // ① 必须落在实时路径：命中已烘焙代理就成了静态投递，测不出编码能力。
  check(
    '必须落在实时编码路径（x-orig-stream: live）',
    sample.mode === 'live',
    `x-orig-stream=${sample.mode}`,
  )
  check(
    `首字节 <${FIRST_BYTE_BUDGET_MS}ms`,
    sample.tFirstByte !== null && sample.tFirstByte < FIRST_BYTE_BUDGET_MS,
    `headers=${sample.tHeaders}ms first=${sample.tFirstByte}ms`,
  )
  check(
    '视频轨 timescale 可解析',
    Boolean(sample.timescale),
    `timescale=${sample.timescale}`,
  )
  check(
    `采样分片数 ≥${MIN_FRAGMENTS}`,
    sample.frags.length >= MIN_FRAGMENTS,
    `moof=${sample.frags.length} in ${windowMs}ms, ${Math.round(sample.bytes / 1024)} KB`,
  )
  if (sample.timescale) {
    const { rate, n } = contentRate(sample.frags, sample.timescale)
    // ② 实时余量：这是「卡顿」的唯一物理判据。
    check(
      `内容产出速率 ≥${minRate}x 实时`,
      rate >= minRate,
      `实测 ${rate.toFixed(2)}x（${n} 个分片，${(sample.bytes / 1048576).toFixed(1)} MB / ${(windowMs / 1000).toFixed(0)}s）`,
    )
    // ③ 中途不许停：平均达标但中途 6 s 不出字节，用户照样看到卡住。
    let maxGap = 0
    for (let i = 1; i < sample.frags.length; i += 1) {
      maxGap = Math.max(maxGap, sample.frags[i].atMs - sample.frags[i - 1].atMs)
    }
    check(
      `分片间隔 ≤${MAX_FRAGMENT_GAP_MS}ms（中途不得停摆）`,
      sample.frags.length < 2 || maxGap <= MAX_FRAGMENT_GAP_MS,
      `maxGap=${maxGap}ms`,
    )
  }

  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'} ${passed}/${passed + failed}`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((e) => {
  console.error(`ERROR ${e.message}`)
  process.exitCode = 1
})
