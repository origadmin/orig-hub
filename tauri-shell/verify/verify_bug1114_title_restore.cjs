#!/usr/bin/env node
'use strict'
/**
 * BUG-1114：被批量脚本破坏的 15 个剧集标题必须逐字恢复；自动标题写能力必须移除。
 * 静态判据 + 真栈 API + 真栈 CDP 截图。
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const PLAN = path.join(ROOT, 'verify_shots/bug1111/title-repair-plan.json')
const SHOTS = path.join(ROOT, 'verify_shots/bug1114')
fs.mkdirSync(SHOTS, { recursive: true })
let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => {
        try { resolve(JSON.parse(buf)) } catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

async function clickTestId(page, id) {
  return page.evaluate((s) => {
    const el = document.querySelector(`[data-testid="${s}"]`)
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, id)
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await sleep(250)
  }
  return 0
}

;(async () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/verify_bug1111_split_series.py'), 'utf8')
  check('S1 自动标题修复参数已删除', !/--fix-titles/.test(src))
  check('S2 标题规范化函数已删除', !/def title_repair_plan/.test(src) && !/OBVIOUS_EP_RE/.test(src))
  const autoPatch = '"PATCH", {"title"'
  check('S3 反向变异：装回旧写标题分支必判红',
    !src.includes(autoPatch) && (src + '\n' + autoPatch).includes(autoPatch))

  const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8')).plan
  check('R0 原始标题证据完整', plan.length === 15, `n=${plan.length}`)
  const rows = (await getJson(`${ENGINE}/api/media/series`)).items
  const byId = new Map(rows.map((s) => [s.id, s]))
  const mismatch = plan.filter((p) => byId.get(p.id)?.title !== p.from)
  check('R1 15 个标题逐字恢复', mismatch.length === 0,
    JSON.stringify(mismatch.map((m) => ({ id: m.id, expected: m.from, actual: byId.get(m.id)?.title }))))

  const visible = plan.find((p) => byId.get(p.id)?.hasBytes !== false)
  check('R2 存在可见的恢复标题卡片夹具', !!visible,
    visible ? `id=${visible.id} title=${visible.from}` : '')

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    check('R3 app mounted', await waitFor(page, '[data-testid^="nav-"]') > 0)
    check('R4 open series domain', await clickTestId(page, 'nav-series'))
    await sleep(1200)
    check('R5 series cards rendered', await waitFor(page, '[data-testid="series-card"]') > 0)

    if (visible) {
      const shown = await page.evaluate((id) => {
        const card = document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)
        if (!card) return null
        const wrapper = card.parentElement
        return wrapper ? wrapper.textContent || '' : card.textContent || ''
      }, visible.id)
      check('R6 恢复标题在真栈 UI 可见', !!shown && shown.includes(visible.from),
        shown ? shown.slice(0, 160) : 'card not found')
      await page.evaluate((id) => {
        const card = document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)
        if (card) card.scrollIntoView({ block: 'center' })
      }, visible.id)
      await sleep(300)
      await page.screenshot(path.join(SHOTS, '01-title-restored-wall.png'))
      check('R7 screenshot saved', fs.existsSync(path.join(SHOTS, '01-title-restored-wall.png')))
    }
  } finally {
    await browser.close()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error('FAIL script error', e); process.exitCode = 1 })
