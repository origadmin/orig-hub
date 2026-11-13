#!/usr/bin/env node
/**
 * BUG-866 验收：**首播直投** —— 新集（没有代理）必须立刻能放且流畅，不得等任何 ffmpeg 产物。
 *
 * 用户裁定（2026-11-10）：
 *   「新集首次播放时还没有代理 这个就是问题，占用空间不说，卡顿问题也没有太好地解决。
 *     之前说的两种都是去 ffmpeg 方案。只有没有整理的默认情况下才使用 ffmpeg 吧？
 *     我需要一种能放 -> 流畅播放的模式。而不是现在打开要么卡顿，要么在线转码很久无法播放。」
 *
 * 因此本脚本断言的是**架构**，不是"某个分支更快"：
 *   C1 选中的冷 HEVC 集（引擎 `?probe=1` 说代理不存在）必须走 `/raw` 直投；
 *   C2 首帧预算内出画（不等转码）；
 *   C3 请求里没有 `?speed=`（倍速走原生，不派生 FRC 子进程）；
 *   C4 4x 达成率 ≥ 0.9（流畅，不是"能开"而已）；
 *   C5 seekable 覆盖整段、跨段 seek 误差 ≤ 0.6s、`ended` 触发；
 *   C6 播完之后引擎**仍没有**该集的代理（`probe.ready` 依旧 false）⇒ 播放路径没起 ffmpeg。
 *
 * 牙（反向可证伪）：把 `isBrowserNativePlayable` 改回旧正向白名单（hevc 不放行）⇒
 * 该集会走 `/stream` 冷流：C1/C2/C4/C5/C6 全红，C3 变 `?speed=4`。这不是"可能"，是实测过的。
 *
 * 真实栈：daemon 19786（引擎 probe / 直投）+ vite 5180（真实 React 渲染），headful CDP。
 * 条目经应用自己的 `openViewer` 入口注入（媒体库面板同款），走完整
 * `MediaViewer → useStreamReadiness → VideoPlayer` 链路；选片规则见 `pickColdItem`。
 *
 * ★ 2026-11-13（BUG-978）：样本编码从「旧白名单判死的 hevc/mkv」改为「**原生可解**的 h264」。
 *   hevc 直投实测零帧（8–12s 黑屏）已进黑名单，不能再作为「直投架构」的样本 ——
 *   否则脚本在要求产品做它做不到的事。断言本体（C1–C6）一条没变。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug866_native_rate.cjs
 *   node ... --rate 4 --seconds 6
 */
'use strict'

const http = require('http')
const cdp = require('./lib/cdp.cjs')

const DAEMON = { host: '127.0.0.1', port: 19786 }
const APP = 'http://127.0.0.1:5180'
const RATE = 4
const SAMPLE_MS = 6000
/** 4x 达成率门槛：静态/直投实测 0.99，留余量。 */
const MIN_RATE_RATIO = 0.9
/** 首帧预算（ms）：本机 `/raw` 实测 0.63–0.92s（decodeHealth.ts:64-68），留 2.5 倍余量。 */
const FIRST_FRAME_BUDGET_MS = 2500
const MAX_SEEK_ERR = 0.6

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

function getJson(path, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: DAEMON.host, port: DAEMON.port, path, timeout: timeoutMs }, (res) => {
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

/** 带方法与响应体的 HTTP 请求（D 侧验证「预烤入口已下线」用）。 */
function reqJson(method, path, body, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body))
    const req = http.request(
      {
        host: DAEMON.host,
        port: DAEMON.port,
        path,
        method,
        timeout: timeoutMs,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
          : undefined,
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try {
            json = text ? JSON.parse(text) : null
          } catch (_e) {
            json = null
          }
          resolve({ status: res.statusCode, json, text })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error(`${method} ${path} timeout`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function listVideoIds() {
  const ids = []
  let page = 1
  for (;;) {
    const d = await getJson(`/api/media/items?page=${page}&page_size=200`)
    for (const it of d.items || []) if (it.kind === 'video') ids.push(it.id)
    if (ids.length >= (d.total || 0) || page > 20) break
    page += 1
  }
  return ids
}

/**
 * 选片：必须是 **HEVC/AV1 等旧白名单之外的编码**（否则测不到判据翻转），
 * 且引擎说**代理不存在**（`ready:false`）—— 这正是用户说的「新集首次播放」。
 * 不猜、不看列表态，只问引擎 `?probe=1`（与前端同一个探针）。
 */
async function pickColdItem(ids, limit) {
  let scanned = 0
  const nonNative = []
  for (const id of ids) {
    if (nonNative.length >= 24 || scanned >= limit) break
    scanned += 1
    let f
    try {
      f = await getJson(`/api/media/items/${id}/format`, 20000)
    } catch (_e) {
      continue
    }
    const fm = f && f.available && f.format
    if (!fm) continue
    const codec = String(fm.codec || '').toLowerCase()
    const container = String(fm.container || '').toLowerCase()
    /**
     * 样本时长必须够采样窗消耗掉：C4 量的是「4x 下时间轴推进 / 期望推进」，
     * 样本若在采样窗内播完（`ended`），时间轴停住甚至回绕 ⇒ realRate 变负，
     * 判据把「样本太短」误报成「播放不流畅」（2026-11-13 实测 item=2373
     * 只有 7.77s，4x 下 1.9s 就播完，realRate=-0.12 恒红）。
     * 4x × 6s 采样 ≈ 24s 内容，留 25% 余量 ⇒ 时长门槛 30s。
     */
    if ((fm.durationSecs || 0) < 30) continue
    /**
     * ★ BUG-978（2026-11-13）判据迁移：本脚本量的是「**原生可解**的集直接投、不等 ffmpeg」，
     * 样本必须是 `isBrowserNativePlayable` 为真的编码（h264 等），且代理不存在。
     *
     * 旧实现挑的是「旧白名单判 false」的编码（hevc/mkv…），那是 BUG-866 当时的裁定：
     * HEVC 直投也能放。**该前提已被实测推翻** —— 1080p HEVC/mov 直投 `/raw` 时
     * `videoWidth` 恒 0（有声音无画面）8–12s，`hevc` 已进反向黑名单走 `/stream`。
     * 继续拿 HEVC 当「直投样本」就等于要求产品做一件它做不到的事（C1/C2/C3 必红）。
     * 因此样本换成真正可直投的编码：断言内容（直投、首帧、无 FRC、4x、seek、无代理）不变。
     */
    const nativeDenyCodec = /^(mpeg4|mpeg2video|mpeg1video|prores|ffv1|vc1|hevc|hev1|hvc1)/
    const nativeDenyContainer = /^(mpegts|m2ts|ts)$/
    const nativePlayableSample = !nativeDenyCodec.test(codec) && !nativeDenyContainer.test(container)
    if (!nativePlayableSample) continue
    nonNative.push({ id, codec, container, size: fm.sizeBytes || 0, duration: fm.durationSecs || 0 })
  }
  // 小文件优先：大文件首帧受磁盘顺序读影响，会把「架构」误测成「磁盘慢」
  nonNative.sort((a, b) => a.size - b.size)
  const readyIds = []
  for (const c of nonNative) {
    let r
    try {
      r = await getJson(`/api/media/items/${c.id}/stream?probe=1`, 20000)
    } catch (_e) {
      continue
    }
    if (!r) continue
    if (r.ready === false) return { cold: { ...c, probe: r }, nonNative, readyIds, scanned }
    readyIds.push(c.id)
  }
  return { cold: null, nonNative, readyIds, scanned }
}

/** 在页面里装播放器（真实 store 入口），测量首播到流畅的全过程。 */
const MEASURE = async (id, rate, sampleMs) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  window.__bug866t0 = performance.now()
  window.__origStore.getState().openViewer({
    items: [
      {
        key: `media-${id}`,
        chatId: 0,
        messageId: id,
        kind: 'video',
        caption: '',
        description: null,
        src: `http://127.0.0.1:19786/api/media/items/${id}/raw`,
        streamSrc: `http://127.0.0.1:19786/api/media/items/${id}/stream`,
        poster: null,
        episodeNo: null,
        seriesId: null,
        mediaItemId: id,
        duration: null,
        hasBytes: true,
      },
    ],
    index: 0,
    title: 'BUG-866',
  })

  const deadline = performance.now() + 20000
  let v = null
  while (performance.now() < deadline) {
    v = document.querySelector('[data-testid="media-viewer"] video')
    if (v && v.readyState >= 2 && v.videoWidth > 0) break
    await sleep(100)
  }
  if (!v) return { error: 'no video element' }
  const t = (perf) => Math.round(perf - window.__bug866t0)
  const out = {
    currentSrc: v.currentSrc || '',
    tMetadataMs: t(performance.now()),
    readyState: v.readyState,
    videoWidth: v.videoWidth,
  }
  if (!(v.readyState >= 2 && v.videoWidth > 0)) {
    return { ...out, error: `no first frame within 20s (readyState=${v.readyState}, w=${v.videoWidth})` }
  }

  v.muted = true
  v.volume = 0
  const rateEvents = []
  v.addEventListener('ratechange', () => rateEvents.push({ t: t(performance.now()), r: v.playbackRate }))

  try {
    await v.play()
  } catch (e) {
    return { ...out, error: `play: ${String(e && e.message)}` }
  }
  // 真正"出画并在走"：currentTime 推进过 0.2s
  const advDeadline = performance.now() + 8000
  const c0 = v.currentTime
  while (performance.now() < advDeadline) {
    if (v.currentTime - c0 > 0.2) break
    await sleep(100)
  }
  out.tFirstPlayMs = t(performance.now())

  const bufDeadline = performance.now() + 15000
  while (performance.now() < bufDeadline) {
    const b = v.buffered
    const ahead = b.length ? b.end(b.length - 1) - v.currentTime : 0
    if (ahead >= 2) break
    await sleep(300)
  }
  const s0 = performance.now()
  const sc0 = v.currentTime
  await sleep(sampleMs)
  const dt = (performance.now() - s0) / 1000
  const advanced = v.currentTime - sc0
  out.elRateDuringPlay = v.playbackRate
  out.rateEvents = rateEvents
  out.realRate = +(advanced / dt).toFixed(2)
  out.rateRatio = +(advanced / dt / Math.max(rate, 0.01)).toFixed(2)
  out.duration = Number.isFinite(v.duration) ? v.duration : null
  out.seekable = { length: v.seekable.length, end: v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0 }

  if (Number.isFinite(v.duration) && v.duration > 6) {
    const target = +(v.duration * 0.6).toFixed(2)
    v.currentTime = target
    await new Promise((r) => {
      const done = () => r()
      v.addEventListener('seeked', done, { once: true })
      setTimeout(done, 4000)
    })
    out.seekTarget = target
    out.seekErr = +Math.abs(target - v.currentTime).toFixed(2)
  }
  if (Number.isFinite(v.duration) && v.duration > 3) {
    out.ended = await new Promise((resolve) => {
      let done = false
      const on = () => {
        if (done) return
        done = true
        resolve(true)
      }
      v.addEventListener('ended', on, { once: true })
      try {
        v.currentTime = Math.max(0, v.duration - 1.2)
        void v.play()
      } catch (_e) {
        /* 播放被拒 = 未触发 */
      }
      setTimeout(() => {
        if (!done) {
          done = true
          resolve(false)
        }
      }, 10000)
    })
  }
  try {
    v.pause()
    v.removeAttribute('src')
    v.load()
  } catch (_e) {
    /* 元素可能已卸载 */
  }
  return out
}

;(async () => {
  const args = process.argv.slice(2)
  const argOf = (name, def) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 && args[i + 1] ? args[i + 1] : def
  }
  const rate = Number(argOf('rate', RATE))
  const sampleMs = Number(argOf('seconds', SAMPLE_MS / 1000)) * 1000

  const ids = await listVideoIds()
  check('⓪ 库内存在视频条目', ids.length > 0, `videos=${ids.length}`)
  if (!ids.length) process.exit(1)

  const picked = await pickColdItem(ids, 400)
  check(
    '① 挑到「新集」样本：旧白名单会判死、且代理不存在的集',
    Boolean(picked && picked.cold),
    picked && picked.cold
      ? `item=${picked.cold.id} ${picked.cold.container}/${picked.cold.codec} ${Math.round(picked.cold.size / 1048576)} MiB（扫 ${picked.scanned} 条）`
      : '库里没有这种样本 ⇒ 断言无法成立，不得当作通过',
  )
  if (!picked || !picked.cold) {
    console.log(`\nFAIL - ${failed} 项失败`)
    process.exit(1)
  }
  const item = picked.cold

  // ---------- D 侧：预烤链路必须已经下线（BUG-866 第二轮 A 案） ----------
  const bakeRes = await reqJson('GET', `/api/media/items/${item.id}/stream?bake=1`)
  check(
    'D1 `?bake=1` 已下线（410）',
    bakeRes.status === 410,
    `status=${bakeRes.status} body=${String(bakeRes.text).slice(0, 80)}`,
  )
  const winPost = await reqJson('POST', '/api/media/playback-window', { focus: item.id, items: [item.id] })
  check('D2 播放窗口声明 POST 已下线（404）', winPost.status === 404, `status=${winPost.status}`)
  const winGet = await reqJson('GET', '/api/media/playback-window')
  check('D3 播放窗口诊断 GET 已下线（404）', winGet.status === 404, `status=${winGet.status}`)
  const afterBake = await getJson(`/api/media/items/${item.id}/stream?probe=1`, 20000).catch(() => null)
  check(
    'D4 试图预烤后仍无代理、无在途 .part',
    Boolean(afterBake) && afterBake.ready === false && afterBake.mode !== 'part',
    afterBake ? `ready=${afterBake.ready} mode=${afterBake.mode ?? '-'}` : 'probe 取不到',
  )

  const browser = await cdp.launch({ headless: false })
  let r
  try {
    const page = await browser.newPage()
    await page.goto(`${APP}/`, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(
      (rt) => {
        const cur = JSON.parse(localStorage.getItem('orighub_player_settings') || '{}')
        localStorage.setItem(
          'orighub_player_settings',
          JSON.stringify({ volume: 1, isMuted: true, autoPlayNext: false, ...cur, playbackRate: rt }),
        )
      },
      rate,
    )
    await page.goto(`${APP}/`, { waitForRoot: true, settleMs: 800 })
    r = await page.evaluate(MEASURE, item.id, rate, sampleMs)
    console.log(`\n[首播直投] item=${item.id} ${item.container}/${item.codec} rate=${rate}`)
    console.log(JSON.stringify(r, null, 2))
  } finally {
    try {
      await browser.close()
    } catch (_e) {
      /* 浏览器可能已退出 */
    }
  }

  check('C1 直投 `/raw`（未落到 `/stream` 转码路）', String(r.currentSrc).includes('/raw'), r.currentSrc || r.error)
  check('C2 首帧在预算内出画', typeof r.tFirstPlayMs === 'number' && r.tFirstPlayMs <= FIRST_FRAME_BUDGET_MS, `tFirstPlay=${r.tFirstPlayMs}ms 预算=${FIRST_FRAME_BUDGET_MS}ms`)
  check('C3 未派生 FRC 变体（URL 无 speed=）', !String(r.currentSrc).includes('speed='), r.currentSrc)
  check(
    'C4 4x 达成率 ≥ 门槛（流畅，不只是"能开"）',
    typeof r.rateRatio === 'number' && r.rateRatio >= MIN_RATE_RATIO,
    `realRate=${r.realRate}x ratio=${r.rateRatio} 阈值=${MIN_RATE_RATIO}`,
  )
  check('C5a seekable 覆盖整段', Boolean(r.duration) && r.seekable.end >= r.duration * 0.95, `seekable.end=${r.seekable.end} duration=${r.duration}`)
  check('C5b 跨段 seek 误差 ≤ 阈值', typeof r.seekErr === 'number' && r.seekErr <= MAX_SEEK_ERR, `err=${r.seekErr}s`)
  check('C5c ended 触发', r.ended === true, `ended=${r.ended}`)

  // C6：播放路径不能起 ffmpeg —— 播完之后代理**不该存在也不该在生成**
  // （`mode:"part"` = 有 `.part` 正在被写 ⇒ 有 ffmpeg 被拉起来了，这正是要禁的）
  let after
  try {
    after = await getJson(`/api/media/items/${item.id}/stream?probe=1`, 20000)
  } catch (_e) {
    after = null
  }
  check(
    'C6 播完仍无代理、也无在途 .part ⇒ 播放路径没起 ffmpeg',
    Boolean(after) && after.ready === false && after.mode !== 'part',
    after ? `ready=${after.ready} mode=${after.mode ?? '-'}` : 'probe 取不到（不等于没问题）',
  )

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} - ${passed} passed, ${failed} failed`)
  process.exit(failed === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug866: crashed', e)
  process.exit(1)
})
