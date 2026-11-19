'use strict'

/**
 * HEVC 直投能力实测（BUG-1073 口径钉死用）。
 *
 * 回答一个且只有一个问题：当前机器、当前浏览器、当前真栈字节，
 * HEVC 原文件 /raw 能否真实出帧？
 *
 * 判据固定为 readyState>=2 && videoWidth>0（项目铁律：src 正确 ≠ 能解码）。
 * 不使用 canPlayType 作结论，只记录它作参考。
 * headless 必须为 false（lib/cdp.cjs：headless 下 videoWidth 恒 0）。
 *
 * 用法：node tauri-shell/verify/verify_hevc_direct_capability.cjs [itemId ...]
 */
const cdp = require('./lib/cdp.cjs')

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:19786'
const ITEMS = (process.argv.slice(2).length ? process.argv.slice(2) : ['415', '2374'])
const WATCH_MS = Number(process.env.PROBE_WATCH_MS || 12000)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function probe(page, id) {
  await page.evaluate(
    (url) => {
      document.body.innerHTML = ''
      document.body.style.background = '#000'
      const v = document.createElement('video')
      v.id = 'probe'
      v.muted = true
      v.autoplay = true
      v.preload = 'auto'
      v.playsInline = true
      v.style.width = '480px'
      v.style.height = '270px'
      window.__p = {
        t0: performance.now(),
        firstFrameAt: null,
        errorAt: null,
        errorText: null,
        maxReady: 0,
      }
      v.addEventListener('error', () => {
        const p = window.__p
        if (p.errorAt === null) {
          p.errorAt = (performance.now() - p.t0) / 1000
          p.errorText = v.error ? `${v.error.code}:${v.error.message || ''}` : 'unknown'
        }
      })
      v.addEventListener('loadeddata', () => {
        const p = window.__p
        if (v.videoWidth > 0 && p.firstFrameAt === null) {
          p.firstFrameAt = (performance.now() - p.t0) / 1000
        }
      })
      v.src = url
      document.body.appendChild(v)
      void v.play().catch((e) => {
        window.__p.errorText = `play():${e.message}`
      })
    },
    `${BASE}/api/media/items/${id}/raw`,
  )

  const deadline = Date.now() + WATCH_MS
  let last = null
  while (Date.now() < deadline) {
    last = await page.evaluate(() => {
      const p = window.__p
      const v = document.getElementById('probe')
      if (!p || !v) return null
      p.maxReady = Math.max(p.maxReady, v.readyState)
      return {
        elapsed: (performance.now() - p.t0) / 1000,
        firstFrameAt: p.firstFrameAt,
        errorAt: p.errorAt,
        errorText: p.errorText,
        readyState: v.readyState,
        maxReady: p.maxReady,
        videoWidth: v.videoWidth,
        currentTime: v.currentTime,
        duration: v.duration,
        paused: v.paused,
        buffered: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
        frames: (() => {
          try {
            const q = v.getVideoPlaybackQuality()
            return q ? q.totalVideoFrames : -1
          } catch (_e) {
            return -1
          }
        })(),
      }
    })
    if (!last) break
    if (last.errorAt !== null || (last.firstFrameAt !== null && last.currentTime > last.firstFrameAt + 1)) break
    await delay(400)
  }
  return { itemId: id, ...(last || {}) }
}

async function main() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    const caps = await page.evaluate(() => {
      const v = document.createElement('video')
      return {
        userAgent: navigator.userAgent,
        hvc1: v.canPlayType('video/mp4; codecs="hvc1"'),
        hev1: v.canPlayType('video/mp4; codecs="hev1"'),
        hevcRaw: v.canPlayType('video/mp4; codecs="hevc"'),
      }
    })
    const results = []
    for (const id of ITEMS) results.push(await probe(page, id))
    const out = {
      caps,
      criterion: 'readyState>=2 && videoWidth>0',
      results,
      decoded: results.filter((r) => r.maxReady >= 2 && r.videoWidth > 0).map((r) => r.itemId),
      notDecoded: results.filter((r) => !(r.maxReady >= 2 && r.videoWidth > 0)).map((r) => r.itemId),
    }
    console.log(JSON.stringify(out, null, 2))
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('probe failed:', e)
  process.exit(1)
})
