#!/usr/bin/env node
'use strict'
/** BUG-1207 深挖探针：切换在线流时抓 video 事件序列 + DOM src 变更 + 资源计数。只读观测。 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../verify_shots/bug1207-switch-probe')
fs.mkdirSync(OUT, { recursive: true })

;(async () => {
  const browser = await cdp.launch({ headless: false })
  const ev = { events: [], srcMutations: [] }
  let page
  try {
    page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0, { timeout: 30000, intervalMs: 200 })
    await page.evaluate(() => {
      const card = document.querySelector('[data-testid="plugin-card"]')
      const b = card.querySelector('[data-testid="plugin-action-play"]') || card.querySelector('[data-testid="plugin-action-prepare"]')
      b?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-viewer"]'), { timeout: 30000, intervalMs: 200 }).catch(() => {})

    // 用 CDP Runtime.addBinding 异步上报事件（避免 evaluate 在卡死时超时）
    await page.conn.send('Runtime.addBinding', { name: '__report' }, { sessionId: page.sessionId })
    page.conn.on('Runtime.bindingCalled', (p) => {
      if (p.name === '__report') { try { ev.events.push(JSON.parse(p.payload)) } catch {} }
    })
    await page.evaluate(() => {
      window.__report = (o) => { try { window.__reportBridge(o) } catch {} }
      const capture = (v, type) => {
        if (!v) return
        v.addEventListener(type, () => window.__reportBridge({ kind: 'video', type, src: (v.currentSrc || v.src || '').slice(-50), rs: v.readyState, ns: v.networkState, err: v.error?.code || 0, at: Date.now() }), true)
      }
      const attach = () => {
        document.querySelectorAll('video').forEach((v) => {
          if (v.__probed) return
          v.__probed = true
          ;['error', 'stalled', 'waiting', 'loadstart', 'emptied', 'abort', 'canplay', 'loadeddata'].forEach((t) => capture(v, t))
        })
      }
      window.__reportBridge = (o) => { const s = JSON.stringify(o); if (window.__orighubReportRaw) window.__orighubReportRaw(s) }
      // 注入到页面的上报：用 console 前缀，CDP 侧收 Runtime.consoleAPICalled
      window.__reportBridge = (o) => console.log('__PROBE__' + JSON.stringify(o))
      // hook src 属性写入，抓前 12 次调用栈
      window.__stacks = []
      const ra = Element.prototype.removeAttribute
      const sa = Element.prototype.setAttribute
      Element.prototype.removeAttribute = function (n) {
        if (this.tagName === 'VIDEO' && n === 'src' && window.__stacks.length < 12)
          window.__stacks.push({ op: 'remove', stack: (new Error()).stack.split(String.fromCharCode(10)).slice(1, 8).join(' | ') })
        return ra.call(this, n)
      }
      Element.prototype.setAttribute = function (n, v) {
        if (this.tagName === 'VIDEO' && n === 'src' && window.__stacks.length < 12)
          window.__stacks.push({ op: 'set', v: String(v).slice(-50), stack: (new Error()).stack.split(String.fromCharCode(10)).slice(1, 8).join(' | ') })
        return sa.call(this, n, v)
      }
      attach()
      new MutationObserver(attach).observe(document.body, { subtree: true, childList: true })
      new MutationObserver((rs) => rs.forEach((r) => {
        if (r.target.tagName === 'VIDEO' && r.attributeName === 'src')
          console.log('__PROBE__' + JSON.stringify({ kind: 'src', src: (r.target.getAttribute('src') || '').slice(-50), at: Date.now() }))
      })).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['src'] })
    })
    page.conn.on('Runtime.consoleAPICalled', (p) => {
      const txt = (p.args || []).map((a) => a.value || a.description || '').join('')
      if (txt.startsWith('__PROBE__')) { try { ev.events.push(JSON.parse(txt.slice(9))) } catch {} }
    })

    const before = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /19814/.test(e.name)).length)
    console.log('resources before switch', before)
    await page.evaluate(() => document.querySelectorAll('[data-testid="viewer-sequence-item"]')[1]?.click())
    await new Promise((r) => setTimeout(r, 4000))
    const after = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /19814/.test(e.name)).length).catch(() => -1)
    console.log('resources after switch', after)
  } catch (e) { console.error('FATAL', e.message) }
  finally {
    try { const st = await page.evaluate(() => window.__stacks || []); ev.stacks = st } catch {}
    await browser.close().catch(() => {})
    fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify(ev, null, 2))
    const types = {}
    for (const e of ev.events) types[e.kind + ':' + (e.type || '')] = (types[e.kind + ':' + (e.type || '')] || 0) + 1
    console.log('event counts', JSON.stringify(types))
    console.log('sample', JSON.stringify(ev.events.slice(0, 12)))
    try { const st = await page.evaluate(() => window.__stacks || []); console.log('STACKS', JSON.stringify(st.slice(0, 8), null, 1)) } catch {}
  }
})()
