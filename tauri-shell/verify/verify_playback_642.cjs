#!/usr/bin/env node
'use strict'

/**
 * BUG-642 验收：播到无缓存处 ⇒ **进入下一集**（不是跳点循环），并且「在等缓存」要读得出来。
 * 附带 BUG-643 的回归口（打开播放页必须真的发出 `?bake=1` 且 200 —— 预烤链路此前因
 * URL 双拼 base 从未生效）。
 *
 * 判据（与 `docs/bugs/BUG-642.md` §判据 对齐）：
 *   C1 正常播放 4s 内**不得**出现「等待缓存」文案 —— 否则文案恒显，C3 恒绿；
 *   C2 制造「缓冲不增长」后 3.5s 内：出现 `player-buffering-hint`（等缓存文案），
 *      且**集号不变** —— 证明 20s 放弃阈值真实存在（不是一卡就跳）；
 *   C3 到 20s+ 时集号必须前进（进下一集）；
 *   C4 同一窗口内视频源只允许换 1 次（那次切换）；旧实现是反复重锚（`?t=` 重发），
 *      源会换多次 —— 这条抓「跳点循环」回归；
 *   C5 打开播放页确实发出 `?bake=1` 且 HTTP 200（BUG-643：URL 双拼 base ⇒ 从未生效）。
 *
 * 为什么用「暂停 + 桩 buffered + dispatch waiting」而不是真的播到转码末端：
 * 真实栈里转码速度不可控（追得上就永远不 stall），判据会时红时绿。这里只桩
 * **喂给判定的输入**（`buffered`），不动产品代码、不动真实解码。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug642-shots')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** 源切换轨迹 + bake 请求记录（装在文档级，先于 React 挂载）。 */
const HOOKS = `(() => {
  window.__srcTrace = []
  window.__bake = []
  const origFetch = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.indexOf('bake=1') >= 0) {
      const rec = { url, status: null, err: null }
      window.__bake.push(rec)
      return origFetch(input, init).then(
        (r) => { rec.status = r.status; return r },
        (e) => { rec.err = String(e); throw e },
      )
    }
    return origFetch(input, init)
  }
  setInterval(() => {
    const v = [...document.querySelectorAll('video')].find(
      (x) => x.getBoundingClientRect().width > 0,
    )
    if (!v) return
    const src = v.currentSrc || ''
    const last = window.__srcTrace[window.__srcTrace.length - 1]
    if (!src) return
    if (!last || last.src !== src) window.__srcTrace.push({ t: Date.now(), src })
  }, 250)
})()`

/**
 * 播放页里有**两个** `<video>`：一个是 `next-episode-preload` 的隐藏预载（宽高 0，
 * 另一个条目的流），一个是真正在放的。`document.querySelector('video')` 选到谁全看
 * 渲染顺序 —— 量错元素会让「currentTime > 1」永远不成立、或桩打到预载上。
 * 一律按「有可见尺寸」定位播放器本体。
 */
const PICK_VIDEO = `[...document.querySelectorAll('video')].find((x) => x.getBoundingClientRect().width > 0) || document.querySelector('video')`

const readState = () => ({
  // 集号元素的 testid 在播放页并不存在；**在放哪一条**以视频源里的 item id 为准
  src: (() => {
    const v = [...document.querySelectorAll('video')].find(
      (x) => x.getBoundingClientRect().width > 0,
    )
    return (v && v.currentSrc) || ''
  })(),
  hint: (document.querySelector('[data-testid="player-buffering-hint"]')?.textContent || '').trim(),
  buffering: !!document.querySelector('[data-testid="player-buffering"]'),
  srcCount: window.__srcTrace.length,
})

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const checks = []
  const notes = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  let stubbed = false
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1343, height: 827, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.conn.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: HOOKS },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(700)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      hit?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)
    await page.evaluate(() => document.querySelector('[data-testid="series-play-all"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('video'), { timeout: 20000 })
    await delay(2500)
    // headless 下自动播放可能被拦：显式播一次（muted + 已放行策略）
    await page.evaluate(() => {
      const v = [...document.querySelectorAll('video')].find(
        (x) => x.getBoundingClientRect().width > 0,
      )
      if (!v) return
      v.muted = true
      const p = v.play()
      if (p && p.catch) p.catch(() => {})
    })
    await page.waitForFunction(
      () => {
        const v = [...document.querySelectorAll('video')].find(
          (x) => x.getBoundingClientRect().width > 0,
        )
        return !!v && v.currentTime > 1
      },
      { timeout: 25000 },
    ).catch(() => notes.push('C 前提：25s 内 currentTime 未过 1s（转码太慢），后续判定可能不成立'))

    /* ── C5：BUG-643 预烤请求必须真的发出去且 200 ───────────────── */
    for (let i = 0; i < 20 && (await page.evaluate(() => window.__bake.length)) === 0; i += 1) {
      await delay(250)
    }
    const bake = await page.evaluate(() => window.__bake)
    add(
      'C5 打开播放页发出 `?bake=1` 且 200（BUG-643：URL 双拼 base 曾使预烤从未生效）',
      bake.length > 0 && bake.every((b) => b.status === 200),
      `reqs=${JSON.stringify(bake).slice(0, 160)}`,
    )

    /* ── C1：正常播放期间不得恒显「等待缓存」 ─────────────────────── */
    const calm = []
    for (let i = 0; i < 8; i += 1) {
      calm.push(await page.evaluate(readState))
      await delay(500)
    }
    add(
      'C1 正常播放 4s 内不出现「等待缓存」文案（否则文案恒显、C2 恒绿）',
      calm.every((s) => s.hint === ''),
      `hints=${JSON.stringify(calm.map((s) => s.hint).filter(Boolean))}`,
    )

    const before = await page.evaluate(readState)
    const srcBefore = await page.evaluate(() => window.__srcTrace.length)

    /* ── 制造「已起播但缓冲不增长」：桩 buffered + waiting（**不暂停**） ──
       为什么不能暂停：暂停会把 `paused` 状态带进下一集（同一个 <video> 只换 src），
       于是「切集后是否自动续播」这件事被夹具污染，量不出来。这里只桩喂给判定的
       `buffered`，播放本身照常进行。 ───────────────────────────────── */
    const forged = await page.evaluate(() => {
      const v = [...document.querySelectorAll('video')].find(
        (x) => x.getBoundingClientRect().width > 0,
      )
      if (!v) return null
      const fixed = v.currentTime + 5
      Object.defineProperty(v, 'buffered', {
        configurable: true,
        get() {
          return { length: 1, start: () => 0, end: () => fixed }
        },
      })
      v.dispatchEvent(new Event('waiting', { bubbles: true }))
      return { currentTime: v.currentTime, fixed, readyState: v.readyState, paused: v.paused }
    })
    stubbed = Boolean(forged)
    notes.push(`stall 夹具：${JSON.stringify(forged)}`)

    /* ── C2：3.5s 内给文案但**不许**跳集 ─────────────────────────── */
    await delay(3600)
    const at35 = await page.evaluate(readState)
    add(
      'C2a 缓冲 3s 不增长时出现「等待缓存」文案',
      at35.hint.length > 0 && at35.buffering,
      `hint="${at35.hint}" buffering=${at35.buffering}`,
    )
    add(
      'C2b 此时仍在同一集（20s 放弃阈值真实存在，不是一卡就跳）',
      at35.src === before.src && at35.src !== '',
      `before="${before.src.slice(-24)}" now="${at35.src.slice(-24)}"`,
    )

    /* ── C3：20s+ 必须进下一集 ──────────────────────────────────── */
    const t0 = Date.now()
    let advanced = null
    while (Date.now() - t0 < 26000) {
      const st = await page.evaluate(readState)
      if (st.src !== before.src) {
        advanced = st
        break
      }
      await delay(500)
    }
    add(
      'C3 停滞 20s 后进入下一集（不许原地循环）',
      Boolean(advanced) && advanced.src !== before.src,
      `before="${before.src.slice(-24)}" after="${(advanced?.src || '').slice(-24)}" waited=${Math.round((Date.now() - t0) / 1000)}s`,
    )

    /* ── C4：窗口内源只换 1 次（旧实现重锚会换多次） ─────────────── */
    const srcAfter = await page.evaluate(() => window.__srcTrace.length)
    add(
      'C4 停滞窗口内视频源最多切换 1 次（旧实现反复重锚 ⇒ 多次换源）',
      srcAfter - srcBefore <= 1,
      `srcChanges=${srcAfter - srcBefore}`,
    )

    /* ── C6：切过去之后必须**接着放**，不能停在暂停帧上 ─────────────
       用户要的是「播到无缓存 ⇒ 进入下一集」，停在黑屏播放键上等于还是坏的。 */
    await delay(2500)
    const resumed = await page.evaluate(() => {
      const v = [...document.querySelectorAll('video')].find(
        (x) => x.getBoundingClientRect().width > 0,
      )
      return v ? { paused: v.paused, t: v.currentTime, src: (v.currentSrc || '').slice(-24) } : null
    })
    add(
      'C6 进入下一集后自动继续播放（不是停在暂停帧）',
      Boolean(resumed) && resumed.paused === false,
      `paused=${resumed?.paused} t=${Math.round((resumed?.t || 0) * 10) / 10} src=${resumed?.src}`,
    )

    await page.screenshot(path.join(OUT_DIR, 'after-642.png'))
  } finally {
    // 夹具必须自己撤：桩掉的 buffered 与「暂停」不能让用户环境残留
    try {
      await browser.close?.()
    } catch {
      /* ignore */
    }
    if (stubbed) notes.push('桩 buffered 随浏览器实例关闭一并消失（每个 page 独立）')
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
