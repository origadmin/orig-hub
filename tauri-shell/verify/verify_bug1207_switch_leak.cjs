#!/usr/bin/env node
'use strict'
/**
 * BUG-1207 复报根因取证：在线流→播放→连续切换视频 是否导致内存/解码器泄漏。
 * 判据（真实运行栈 + CDP）：
 *   G1 采样 performance.memory.usedJSHeapSize 随切换次数单调增长（有增长即记录）
 *   G2 统计 DOM 中 <video> 元素数与各槽 currentSrc/readyState（A/B 双槽是否都活着）
 *   G3 统计 /preview 媒体请求数（每次切换是否有多余字节请求）
 *   G4 切 N 次后主视频仍能解码（若不能，记录为功能失效）
 *
 * Usage: node tauri-shell/verify/verify_bug1207_switch_leak.cjs
 * Exit 0=观测完成; 1=致命错误
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../verify_shots/bug1207-switch-leak')
const SWITCHES = Number(process.env.SWITCHES || 8)
fs.mkdirSync(OUT, { recursive: true })

;(async () => {
  const browser = await cdp.launch({ headless: false })
  const ev = { startedAt: new Date().toISOString(), samples: [], mediaRequests: [] }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    page.conn.on('Network.requestWillBeSent', (p) => {
      const u = p.request?.url || ''
      if (/\/preview\/|\/play\?/.test(u)) ev.mediaRequests.push({ url: u.slice(-90), at: Date.now() })
    })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0, { timeout: 30000, intervalMs: 200 })
    const picked = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="plugin-card"]')]
      for (let i = 0; i < cards.length; i += 1) {
        const raw = (cards[i].querySelector('[data-testid="plugin-card-meta-episodeCount"]')?.textContent || '')
        if (Number(raw.replace(/[^\d]/g, '').trim()) > 2) return { index: i }
      }
      return null
    })
    if (!picked) throw new Error('no multi-episode fixture')
    console.log('picked', picked)

    const clickedAt = Date.now()
    await page.evaluate((idx) => {
      const card = document.querySelectorAll('[data-testid="plugin-card"]')[idx]
      const b = card.querySelector('[data-testid="plugin-action-play"]') || card.querySelector('[data-testid="plugin-action-prepare"]')
      b?.click()
    }, picked.index)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-viewer"]'), { timeout: 30000, intervalMs: 200 }).catch(() => {})

    const sample = async (label) => {
      const s = await page.evaluate(() => {
        const mem = performance.memory
        const vids = [...document.querySelectorAll('video')]
        return {
          heapMB: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null,
          limitMB: mem ? +(mem.jsHeapSizeLimit / 1048576).toFixed(1) : null,
          videos: vids.map((v) => ({ slot: v.dataset.slot || '?', src: (v.currentSrc || v.src || '').split('/').pop().slice(0, 40), rs: v.readyState, paused: v.paused, net: v.networkState, display: getComputedStyle(v).display })),
        }
      })
      ev.samples.push({ label, at: Date.now() - clickedAt, ...s })
      console.log(`${label}: heap=${s.heapMB}MB videos=${s.videos.length} ${JSON.stringify(s.videos)}`)
    }
    // 挂 MutationObserver：记录 video src 属性被赋值的次数（请求风暴的 DOM 层证据）
    await page.evaluate(() => {
      window.__srcMutations = []
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          if (r.target.tagName === 'VIDEO' && r.attributeName === 'src') {
            window.__srcMutations.push({ at: Date.now(), src: (r.target.getAttribute('src') || '').slice(-60) })
          }
        }
      })
      mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['src'] })
    })
    await sample('t0-open')

    // 连续切换：点下一集按钮（先探测按钮 testid）
    const nextBtn = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid)
      return ids.filter((x) => /next|episode|sequence/i.test(x)).slice(0, 12)
    })
    console.log('candidate buttons', nextBtn)
    for (let i = 1; i <= SWITCHES; i += 1) {
      const done = await page.evaluate((n) => {
        const items = [...document.querySelectorAll('[data-testid="viewer-sequence-item"]')]
        const target = items[n % items.length]
        if (target) { target.click(); return true }
        return false
      }, i)
      if (!done) { console.log('no next button at switch', i); break }
      await new Promise((r) => setTimeout(r, 2500))
      await sample(`t${i}`)
    }
    await page.screenshot(path.join(OUT, 'after-switch.png'))
  } catch (e) {
    console.error('FATAL', e && e.stack ? e.stack : e)
  } finally {
    await browser.close().catch(() => {})
    ev.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(OUT, 'leak.json'), JSON.stringify(ev, null, 2))
  }
})()
