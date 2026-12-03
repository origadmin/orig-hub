#!/usr/bin/env node
'use strict'
/**
 * BUG-1266 诊断/验收：功能标记真栈端到端（不 stub 写入）。
 *
 * 旧 BUG-1264 验收把 PATCH 拦成假成功，只能证明「发了请求」，
 * 不能证明落库生效、回读一致、UI 状态跟随。本脚本走真实 fetch：
 *   UI 打开 → 标脏 → 真实 PATCH → 回读 item → 重开浮层验选中态 →
 *   自定义 tag 应用 → 回读 tagIds → 全部还原，避免污染真数据。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SHOTS = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1266')
fs.mkdirSync(SHOTS, { recursive: true })

const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = Number(process.env.BUG1266_SERIES || 967)
const API = process.env.BUG1266_API || 'http://127.0.0.1:19786'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
async function waitFor(page, fn, timeoutMs = 15000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}
async function apiGet(p) {
  const r = await fetch(API + p)
  if (!r.ok) throw new Error(`GET ${p} -> ${r.status}`)
  return r.json()
}
async function apiSend(p, method, body) {
  const r = await fetch(API + p, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  return { status: r.status, text }
}

async function live() {
  const before = await apiGet(`/api/media/series/${SERIES_ID}`)
  const ep = before.episodes[0]
  if (!ep) throw new Error('series has no episodes')
  const itemId = ep.itemId
  const originalVerdict = ep.watermarkVerdict ?? 0
  const originalTags = (await apiGet(`/api/media/items/${itemId}/tags`)).tagIds ?? []
  console.log(`INFO series=${SERIES_ID} item=${itemId} verdict=${originalVerdict} tags=${JSON.stringify(originalTags)}`)

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    const vw = Number(process.env.BUG1266_VW || 1480)
    const vh = Number(process.env.BUG1266_VH || 1000)
    await page.setViewport({ width: vw, height: vh })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    if (!await waitFor(page, () => !!window.__origPanel?.openSeries)) {
      throw new Error('dev hook missing')
    }
    // 只观察真实 wire，不改写请求/响应。
    await page.evaluate(() => {
      const native = window.fetch.bind(window)
      window.__wire1266 = []
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        const res = await native(input, init)
        if (/\/api\/media\/items\/\d+(\/tags)?(\?|$)/.test(url) && method !== 'GET') {
          window.__wire1266.push({ url, method, status: res.status, body: (init && init.body) || null })
        }
        return res
      }
    })
    await page.evaluate((sid) => window.__origPanel.openSeries(sid), SERIES_ID)
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-row"]'))) {
      throw new Error('source row not rendered')
    }
    // 真实用户路径：先把目标滚进视口、等滚动停稳再点（evaluate 的 click 不会自动滚动）。
    await page.evaluate(() => {
      document.querySelector('[data-testid="episode-source-toggle"]')?.scrollIntoView({ block: 'center' })
    })
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'))) {
      throw new Error('source group not opened')
    }

    const beforeBtn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-source-function-marks"]')
      return b ? { verdict: b.getAttribute('data-verdict'), text: b.innerText.trim() } : null
    })
    check('R1 入口初值与后端一致',
      !!beforeBtn && Number(beforeBtn.verdict) === Number(originalVerdict),
      `ui=${JSON.stringify(beforeBtn)} db=${originalVerdict}`)

    await page.evaluate(() => {
      document.querySelector('[data-testid="episode-source-function-marks"]')?.scrollIntoView({ block: 'center' })
    })
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) {
      throw new Error('float not opened')
    }
    const geom = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="episode-source-mark-float"]')
      const r = f.getBoundingClientRect()
      const buttons = [...f.querySelectorAll('button')].map((b) => ({
        text: b.innerText.trim(),
        clipped: b.scrollWidth > b.clientWidth + 1,
        visible: b.getBoundingClientRect().width > 0 && getComputedStyle(b).display !== 'none',
      }))
      return {
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
        viewport: { w: window.innerWidth, h: window.innerHeight },
        buttons,
      }
    })
    check('R2 浮层在视口内且按钮无文字裁切',
      geom.rect.left >= 0 && geom.rect.right <= geom.viewport.w &&
      geom.rect.top >= 0 && geom.rect.bottom <= geom.viewport.h &&
      geom.buttons.every((b) => b.visible && !b.clipped),
      JSON.stringify(geom))
    if (process.env.BUG1266_SHOT !== '0') {
      await page.screenshot(path.join(SHOTS, '01-float-in-viewport.png'))
    }

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-verdict-dirty"]')?.click())
    await sleep(1200)
    const wire = await page.evaluate(() => window.__wire1266)
    const patch = wire.find((w) => w.method === 'PATCH' && /\/api\/media\/items\/\d+$/.test(w.url))
    check('R3 标脏真实 PATCH 200 且 body 只含 verdict',
      !!patch && patch.status === 200 &&
      !!patch.body && JSON.parse(patch.body).watermarkVerdict === 2 &&
      Object.keys(JSON.parse(patch.body)).every((k) => k === 'watermarkVerdict'),
      JSON.stringify(wire))

    const afterDb = await apiGet(`/api/media/items/${itemId}`)
    check('R4 落库真源已变脏', Number(afterDb.watermarkVerdict) === 2,
      `db=${afterDb.watermarkVerdict}`)

    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-row"]'))) {
      throw new Error('detail not re-rendered')
    }
    const afterBtn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-source-function-marks"]')
      return b ? Number(b.getAttribute('data-verdict')) : null
    })
    check('R5 UI 徽标跟随落库真源', afterBtn === 2, `ui=${afterBtn} db=${afterDb.watermarkVerdict}`)

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) {
      throw new Error('float reopen failed')
    }
    const pressed = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="episode-source-verdict-dirty"]')
      return d ? d.getAttribute('aria-pressed') : null
    })
    check('R6 重开浮层选中态正确', pressed === 'true', `aria-pressed=${pressed}`)

    // 自定义 tag：选第一个可用 tag，应用，回读 tagIds。
    const tagOption = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tag-picker-input"]')
      return el ? { tag: el.tagName } : null
    })
    check('R7 tag 控件可用', !!tagOption, JSON.stringify(tagOption))
    if (tagOption) {
      const tags = await apiGet('/api/media/tags')
      const list = Array.isArray(tags) ? tags : (tags.items ?? tags.tags ?? [])
      const wanted = list.find((x) => !originalTags.includes(x.id))
      if (wanted) {
        const clicked = await page.evaluate((id) => {
          const btn = document.querySelector(`[data-testid="tag-option-${id}"]`)
          if (!btn) return false
          btn.click()
          return true
        }, wanted.id)
        check('R8 tag 选项中存在未选标签', clicked, `want=${wanted.name}`)
        if (clicked) {
          await page.evaluate(() => document.querySelector('[data-testid="episode-source-tags-apply"]')?.click())
          await sleep(1000)
          const tagWire = (await page.evaluate(() => window.__wire1266)).find(
            (w) => w.method === 'PUT' && /\/tags$/.test(w.url),
          )
          const dbTags = (await apiGet(`/api/media/items/${itemId}/tags`)).tagIds ?? []
          check('R9 tag 真实写入并回读一致',
            !!tagWire && tagWire.status === 200 && dbTags.includes(wanted.id),
            `wire=${JSON.stringify(tagWire)} db=${JSON.stringify(dbTags)} want=${wanted.id}`)
        }
      }
    }

    // 备用源：与主源同一组件、同口径，不能出现「主源有、备源没有」的第二套结果。
    const altEntry = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-alt-function-marks"]')
      return el ? { verdict: el.getAttribute('data-verdict'), text: el.innerText.trim() } : null
    })
    check('R10 备用源功能标记入口同口径存在',
      !!altEntry && altEntry.text === '功能标记', JSON.stringify(altEntry))

  } finally {
    await browser.close()
    // 真数据还原：verdict + tagIds。
    await apiSend(`/api/media/items/${itemId}`, 'PATCH', { watermarkVerdict: originalVerdict })
    await apiSend(`/api/media/items/${itemId}/tags`, 'PUT', { tagIds: originalTags })
    const back = await apiGet(`/api/media/items/${itemId}`)
    console.log(`INFO restored verdict=${back.watermarkVerdict} tags=${JSON.stringify(originalTags)}`)
  }
}

live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
