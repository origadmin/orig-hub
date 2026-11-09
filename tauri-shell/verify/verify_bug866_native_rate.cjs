#!/usr/bin/env node
/**
 * BUG-866 验收：**代理已就绪的集必须是原生时间轴（原生倍速 / 可 seek / ended 可靠）**，
 * 且**不得**为改倍速派生 `?speed=N` FRC 变体（那是另起一路 ffmpeg 滤镜编码）。
 *
 * 为什么需要这条断言（用户 2026-11-10：「播放卡顿，转码和 ohc 两条路先做哪个」）：
 * `/stream` 是**一个端点两种物** —— 代理命中时是 `serve_local_file` 的静态 Range 文件
 * （确定 duration、seekable 覆盖全段、ended 可靠），代理未命中才是 `empty_moov` 的 live
 * 分片冷流（定案档 §2.4 实测：duration 4.167→6.017 漂移、seekable=0、seek 误差 2.883、
 * 4x 有效倍速 0/0.93/1.08、ended 不触发）。旧前端只看 URL 里有没有 `/stream` 就锁
 * `playbackRate=1`，于是**静态那种也被锁**，点 4x 变成「再起一路转码」。
 *
 * 双侧断言（这是本脚本的牙，不是附加项）：
 *   A 静态代理集  ⇒ currentSrc **不含** `speed=`、`video.playbackRate == 目标倍速`、
 *                    有效倍速 ≥ 3.5、seekable 覆盖、跨段 seek 误差 ≤ 0.6s、`ended` 触发；
 *   B 冷流集      ⇒ currentSrc **含** `speed=`、`video.playbackRate == 1`
 *                    （旧行为逐字保持：live 流时间轴不可靠必须钳 1）。
 * 任何一侧走错都判红 ⇒ 不可能「恒绿」：把 `nativeTimeline` 写死 false，A 侧必红；
 * 写死 true，B 侧必红。
 *
 * 真实栈：daemon 19786（引擎 probe/代理）+ vite 5180（真实 React 渲染）。
 * 条目由**应用自己的 store API**（`openViewer`，媒体库面板同款入口）注入，
 * 保证走真实 `MediaViewer → useStreamReadiness → VideoPlayer` 全链路，
 * 只是把「点哪张卡」换成确定性选片（BUG-394 教训：不点模糊文案）。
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
/** 目标倍速（须是播放器倍速菜单里的档位；4x 是「FRC 与原生差别最大」的档）。 */
const RATE = 4
/** 采样窗口（ms）：太短会被起播预热带走。 */
const SAMPLE_MS = 6000
/** 有效倍速达成率门槛：定案档实测静态 Range 4x = 3.77–3.83（达成率 0.94–0.96），留余量。 */
const MIN_RATE_RATIO = 0.9
/** seek 误差上限（秒）。 */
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

function postJson(path, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: DAEMON.host, port: DAEMON.port, path, method: 'POST', timeout: timeoutMs },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null })
          } catch (e) {
            resolve({ status: res.statusCode, body: text })
          }
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error(`${path} timeout`)))
    req.on('error', reject)
    req.end()
  })
}

const streamUrl = (id) => `${DAEMON.host}:${DAEMON.port}/api/media/items/${id}/stream`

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
 * 选片：必须是**非原生可播**的集（HEVC / AV1 / 非 mp4 容器）—— 只有这样前端才会走
 * `streamFirst`，`nativeTimeline` 才有裁决权。H.264 条目走 `/raw`，测不到本次改动。
 * 再看引擎 `?probe=1`（与前端门控**同一个**探针）分两侧：
 *   A = `ready:true`（静态代理在盘上）；B = `ready:false`（冷流）。
 */
const NATIVE_CONTAINER = ['mp4', 'mov', 'm4v', 'webm']
const NATIVE_CODEC = /^(h264|avc|vp9|vp09|mjpeg)/

async function pickCandidates(ids, limit) {
  const nonNative = []
  let scanned = 0
  for (const id of ids) {
    if (nonNative.length >= 10 || scanned >= limit) break
    scanned += 1
    let f
    try {
      f = await getJson(`/api/media/items/${id}/format`, 20000)
    } catch (_e) {
      continue
    }
    const fm = f && f.available && f.format
    if (!fm) continue
    const container = String(fm.container || '').toLowerCase()
    const codec = String(fm.codec || '').toLowerCase()
    const native = NATIVE_CONTAINER.includes(container) && NATIVE_CODEC.test(codec)
    if (native) continue
    nonNative.push({ id, container, codec, size: fm.sizeBytes || 0 })
  }
  const probed = []
  for (const c of nonNative) {
    let r
    try {
      r = await getJson(`/api/media/items/${c.id}/stream?probe=1`, 20000)
    } catch (_e) {
      continue
    }
    if (!r) continue
    probed.push({ ...c, ready: r.ready === true, exhausted: r.exhausted === true })
  }
  // 冷流侧优先挑小文件（大文件 moov 在尾部时 6s 内可能一帧都不出，测点击败于取片）
  const bySize = (a, b) => a.size - b.size
  const ready = probed.find((p) => p.ready) || null
  const cold =
    probed
      .filter((p) => !p.ready && !p.exhausted && (!ready || p.id !== ready.id))
      .sort(bySize)[0] || null
  return { ready, cold, nonNative, probed, scanned }
}

/** 触发一次生产预烤（前端打开条目时的同一动作），轮询到就绪为止。 */
async function bakeUntilReady(id, timeoutMs = 180000) {
  const t0 = Date.now()
  await postJson(`/api/media/items/${id}/stream?bake=1`, 30000)
  for (;;) {
    if (Date.now() - t0 > timeoutMs) return false
    await new Promise((r) => setTimeout(r, 3000))
    try {
      const r = await getJson(`/api/media/items/${id}/stream?probe=1`, 20000)
      if (r && r.ready === true) return true
      if (r && r.exhausted) return false
    } catch (_e) {
      /* 引擎忙：继续等 */
    }
  }
}

/** 在页面里装播放器（真实 store 入口），返回测量结果。 */
const MEASURE = async (id, rate, sampleMs) => {
  // 1) 用应用自己的 store API 打开播放器（items 形状与 MediaLibraryPanel 一致）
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

  // 2) 等真实 <video> 挂上（门控放行后才会挂）
  const deadline = performance.now() + 25000
  let v = null
  while (performance.now() < deadline) {
    v = document.querySelector('[data-testid="media-viewer"] video')
    if (v && v.readyState >= 1) break
    await new Promise((r) => setTimeout(r, 200))
  }
  if (!v) return { error: 'no video element (gate never released?)' }
  if (v.readyState < 1) return { error: `metadata never ready (readyState=${v.readyState})` }

  v.muted = true
  v.volume = 0
  /** 倍速被谁改成什么：`ratechange` 是唯一可观测的现场（BUG-866 的关键证据）。 */
  const rateEvents = []
  v.addEventListener('ratechange', () => rateEvents.push({ t: +performance.now().toFixed(0), r: v.playbackRate }))
  const out = {
    currentSrc: v.currentSrc || '',
    elRateAfterMount: v.playbackRate,
    duration: Number.isFinite(v.duration) ? v.duration : null,
    seekable: { length: v.seekable.length, start: 0, end: 0 },
  }
  if (v.seekable.length) {
    out.seekable.start = v.seekable.start(0)
    out.seekable.end = v.seekable.end(v.seekable.length - 1)
  }

  // 3) 采样有效倍速（时间轴实际推进 vs 请求倍速）
  try {
    await v.play()
  } catch (e) {
    return { ...out, error: `play: ${String(e && e.message)}` }
  }
  // 起播预热：等到有 2s 以上缓冲再开始计时，否则把「首帧填充」算成饿播
  const bufDeadline = performance.now() + 15000
  while (performance.now() < bufDeadline) {
    const b = v.buffered
    const ahead = b.length ? b.end(b.length - 1) - v.currentTime : 0
    if (ahead >= 2) break
    await new Promise((r) => setTimeout(r, 300))
  }
  const t0 = performance.now()
  const c0 = v.currentTime
  await new Promise((r) => setTimeout(r, sampleMs))
  const dt = (performance.now() - t0) / 1000
  const advanced = v.currentTime - c0
  out.wallSec = +dt.toFixed(2)
  out.advancedSec = +advanced.toFixed(2)
  out.elRateDuringPlay = v.playbackRate
  out.rateEvents = rateEvents
  /** 时间轴真实推进速度（用户感知的「几倍速」）：内容秒 / 墙钟秒 */
  out.realRate = +(advanced / dt).toFixed(2)
  /** 相对请求倍速的达成率（decodeHealth 的主判据口径，健康 ≈1.0） */
  out.rateRatio = +(advanced / dt / Math.max(rate, 0.01)).toFixed(2)

  // 4) 跨段 seek 误差（静态文件应 ≈0；live 流会被钳回片头）
  if (Number.isFinite(v.duration) && v.duration > 6) {
    const target = +(v.duration * 0.6).toFixed(2)
    v.currentTime = target
    await new Promise((r) => {
      const done = () => r()
      v.addEventListener('seeked', done, { once: true })
      setTimeout(done, 4000)
    })
    out.seekTarget = target
    out.seekLanded = +v.currentTime.toFixed(2)
    out.seekErr = +Math.abs(target - v.currentTime).toFixed(2)
  } else {
    out.seekTarget = null
  }

  // 5) ended 是否触发（live 分片流不触发 —— 定案档 §2.4）
  if (Number.isFinite(v.duration) && v.duration > 3) {
    const endedAt = await new Promise((resolve) => {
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
        /* 播放被拒 = 视为未触发 */
      }
      setTimeout(() => {
        if (!done) {
          done = true
          resolve(false)
        }
      }, 10000)
    })
    out.ended = endedAt
  } else {
    out.ended = null
  }

  // 6) 收尾：关播放器、停掉这一集的所有请求
  try {
    v.pause()
    v.removeAttribute('src')
    v.load()
  } catch (_e) {
    /* 元素可能已卸载 */
  }
  return out
}

async function runCase(browser, label, id, rate, sampleMs) {
  const page = await browser.newPage()
  try {
    await page.goto(`${APP}/`, { waitForRoot: true, settleMs: 1200 })
    // 倍速是持久化偏好（`orighub_player_settings`）：挂载前写死，播放器一挂上就按它裁决
    await page.evaluate(
      (r) => {
        const cur = JSON.parse(localStorage.getItem('orighub_player_settings') || '{}')
        localStorage.setItem(
          'orighub_player_settings',
          JSON.stringify({ volume: 1, isMuted: true, autoPlayNext: false, ...cur, playbackRate: r }),
        )
      },
      rate,
    )
    await page.goto(`${APP}/`, { waitForRoot: true, settleMs: 800 })
    const r = await page.evaluate(MEASURE, id, rate, sampleMs)
    console.log(`\n[${label}] item=${id} rate=${rate}`)
    console.log(JSON.stringify(r, null, 2))
    return r
  } finally {
    try {
      await page.close?.()
    } catch (_e) {
      /* 页面可能已关闭 */
    }
  }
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

  // 只扫前 120 条找非原生可播样本：只要两侧各一个代表样本，不遍历全库
  const { ready, cold, nonNative, probed, scanned } = await pickCandidates(ids, 120)
  check(
    '① 库内存在非原生可播的集（HEVC/AV1 等，否则测不到本次改动）',
    nonNative.length > 0,
    `nonNative=${nonNative.length}（扫 ${scanned} 条）：${nonNative
      .slice(0, 5)
      .map((c) => `${c.id}:${c.container}/${c.codec}`)
      .join(', ')}`,
  )

  let readyItem = ready
  if (!readyItem && nonNative.length) {
    // 生产路径的预烤（前端打开条目时做的同一动作）：烤一个最小的，等到就绪
    const target = nonNative.slice().sort((a, b) => a.size - b.size)[0]
    console.log(`… 无现成静态代理，触发预烤 item=${target.id}（${Math.round(target.size / 1048576)} MiB）`)
    const ok = await bakeUntilReady(target.id)
    if (ok) readyItem = { ...target, ready: true }
  }
  check(
    '② 找到静态代理已就绪的集',
    Boolean(readyItem),
    readyItem ? `item=${readyItem.id} ${readyItem.container}/${readyItem.codec}` : `probed=${probed.length} 条仍无就绪代理`,
  )
  check('③ 找到冷流（待优化）的集', Boolean(cold), cold ? `item=${cold.id}（${Math.round(cold.size / 1048576)} MiB）` : '未找到（无法做否定侧断言）')
  if (!readyItem || !cold) {
    console.log(`\nFAIL - ${failed} 项失败（取样不足，断言无法成立；不得当作通过）`)
    process.exit(1)
  }

  const browser = await cdp.launch({ headless: false })
  try {
    // ---------- A 侧：静态代理 ⇒ 原生时间轴 ----------
    const a = await runCase(browser, 'A 静态代理', readyItem.id, rate, sampleMs)
    check('A0 静态代理：落在 `/stream`（证明测的是这条路，不是 /raw）', String(a.currentSrc).includes('/stream'), a.currentSrc)
    check('A1 静态代理：未派生 FRC 变体（URL 无 speed=）', !String(a.currentSrc).includes('speed='), a.currentSrc)
    check('A2 静态代理：<video> 拿到目标倍速', a.elRateDuringPlay === rate, `playbackRate=${a.elRateDuringPlay}`)
    check(
      'A3 静态代理：有效倍速达成率 ≥ 门槛',
      typeof a.rateRatio === 'number' && a.rateRatio >= MIN_RATE_RATIO,
      `realRate=${a.realRate}x ratio=${a.rateRatio} 阈值=${MIN_RATE_RATIO}`,
    )
    check(
      'A4 静态代理：seekable 覆盖整段',
      Boolean(a.duration) && a.seekable.end >= a.duration * 0.95,
      `seekable.end=${a.seekable.end} duration=${a.duration}`,
    )
    check('A5 静态代理：跨段 seek 误差 ≤ 阈值', typeof a.seekErr === 'number' && a.seekErr <= MAX_SEEK_ERR, `err=${a.seekErr}s 阈值=${MAX_SEEK_ERR}`)
    check('A6 静态代理：ended 触发', a.ended === true, `ended=${a.ended}`)

    // ---------- B 侧（牙）：冷流 ⇒ 必须仍钳 1 + 用 FRC 变体 ----------
    const b = await runCase(browser, 'B 冷流', cold.id, rate, sampleMs)
    check('B0 冷流：落在 `/stream`', String(b.currentSrc).includes('/stream'), b.currentSrc)
    check('B1 冷流：仍派生 FRC 变体（URL 含 speed=）', String(b.currentSrc).includes('speed='), b.currentSrc)
    check('B2 冷流：倍速仍被钳 1', b.elRateDuringPlay === 1, `playbackRate=${b.elRateDuringPlay}`)
  } finally {
    try {
      await browser.close()
    } catch (_e) {
      /* 浏览器可能已退出 */
    }
  }

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} - ${passed} passed, ${failed} failed`)
  process.exit(failed === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug866: crashed', e)
  process.exit(1)
})
