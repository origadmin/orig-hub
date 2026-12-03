#!/usr/bin/env node
'use strict'
/**
 * BUG-1261 验收：组缺口与缓存缺失不得共用一条通知并随 manifest 异步到位互相替换。
 * 静态 + 牙齿 + 真栈 CDP 通知序列捕获（series 967 的真实 total=60/slotted=5/gap=4）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1261')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = Number(process.env.BUG1261_SERIES || 967)

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 15000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}

function staticChecks(detail, store, spec) {
  check('S1 字节缺失与组缺口分属两条通知',
    detail.includes("id: 'series-cache-missing'") &&
    detail.includes("id: 'series-gap'") &&
    detail.includes("store.dismissNotification('series-cache-missing')") &&
    detail.includes("store.dismissNotification('series-gap')"))

  check('S2 不再用一条通知在两种口径间切文案',
    !detail.includes('const gapActive =') &&
    !/message:\s*\n?\s*manifest != null/.test(detail) &&
    !/media\.series\.gapBar[\s\S]{0,220}media\.series\.cacheMissing/.test(detail))

  check('S3 同 id 同语义推送幂等，不重置 TTL',
    /const signature = \(x: AppNotification\) =>/.test(store) &&
    /if \(old && signature\(old\) === signature\(normalized\)\) return s/.test(store))

  check('S4 规格登记 BUG-1261 约束',
    /BUG-1261/.test(spec) &&
    /series-cache-missing/.test(spec) &&
    /不重置 TTL/.test(spec))
}

function teeth() {
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const store = read('tauri-shell/src/store/useStore.ts')
  const spec = read('docs/design/specs/feature-error-feedback.md')
  const mutations = [
    ['两条缺口合并回同一 id', () => staticChecks(
      detail.replace("id: 'series-cache-missing'", "id: 'series-gap'"), store, spec), 1],
    ['恢复一通知双文案', () => staticChecks(
      detail.replace("message: t('media.series.cacheMissing', { n: missingCount }),",
        "message: gapCount > 0 ? t('media.series.gapBar', { gap: gapCount, total: 0, slotted: 0 }) : t('media.series.cacheMissing', { n: missingCount }),"),
      store, spec), 2],
    ['去掉推送幂等', () => staticChecks(detail,
      store.replace('if (old && signature(old) === signature(normalized)) return s', 'void old'),
      spec), 3],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function installProbe(page) {
  await page.evaluate((sid) => {
    const native = window.fetch.bind(window)
    const json = (b) => new Response(JSON.stringify(b), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    let manifestDelayed = false
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      if (url.includes(`/api/media/series/${sid}`) && !url.includes('/manifest') && method === 'GET') {
        const r = await native(input, init)
        const j = await r.json()
        for (const ep of j.episodes || []) {
          if (!ep.bytesPresence) ep.bytesPresence = 'missing'
        }
        return json(j)
      }
      if (url.includes(`/api/media/series/${sid}/manifest`) && method === 'GET') {
        if (!manifestDelayed) {
          manifestDelayed = true
          await new Promise((r) => setTimeout(r, 900))
        }
      }
      return native(input, init)
    }
    window.__bug1261Samples = []
    window.__bug1261Timer = window.setInterval(() => {
      const rows = [...document.querySelectorAll('[data-testid="notification-toast"]')].map((el) => ({
        message: (el.innerText || '').split('\n')[0].trim(),
        createdAt: Number(el.getAttribute('data-created-at') || 0),
        actions: [...el.querySelectorAll('[data-testid^="series-recache-"]')]
          .map((b) => b.getAttribute('data-testid')),
      }))
      window.__bug1261Samples.push({ t: Date.now(), rows })
    }, 100)
  }, SERIES_ID)
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installProbe(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    if (!await waitFor(page, () => !!(window).__origPanel?.openSeries, 15000)) {
      throw new Error('__origPanel.openSeries dev hook not available')
    }
    await page.evaluate((sid) => (window).__origPanel.openSeries(sid), SERIES_ID)
    await sleep(2600)
    const samples = await page.evaluate(() => {
      window.clearInterval(window.__bug1261Timer)
      return window.__bug1261Samples
    })

    const gap = (m) => /组内共\s*60\s*条/.test(m) && /已编入\s*5\s*条/.test(m) && /缺\s*4\s*条/.test(m)
    const cache = (m) => /缓存缺失\s*\d+\s*集/.test(m)
    const all = samples.flatMap((s) => s.rows)
    const gapRows = all.filter((r) => gap(r.message))
    const cacheRows = all.filter((r) => cache(r.message))
    const together = samples.some((s) => s.rows.some((r) => gap(r.message)) && s.rows.some((r) => cache(r.message)))
    check('R1 两类缺口同时可见且文案不被互换',
      gapRows.length > 0 && cacheRows.length > 0 && together,
      `gap=${gapRows.length} cache=${cacheRows.length} together=${together}`)
    check('R2 两条通知动作各自独立',
      gapRows.every((r) => r.actions.includes('series-recache-gap')) &&
      cacheRows.every((r) => r.actions.includes('series-recache-missing')),
      JSON.stringify({ gap: gapRows[0], cache: cacheRows[0] }))

    const byStamp = new Map()
    for (const r of all) {
      const family = gap(r.message) ? 'gap' : cache(r.message) ? 'cache' : 'other'
      if (!byStamp.has(r.createdAt)) byStamp.set(r.createdAt, new Set())
      byStamp.get(r.createdAt).add(family)
    }
    const stable = [...byStamp.values()].every((families) => families.size === 1)
    const stamps = (rows) => [...new Set(rows.map((r) => r.createdAt))]
    check('R3 同一通知 createdAt 不被换文案/重置',
      stable && stamps(gapRows).length === 1 && stamps(cacheRows).length === 1 &&
      stamps(gapRows)[0] !== stamps(cacheRows)[0],
      JSON.stringify({ gap: stamps(gapRows), cache: stamps(cacheRows), stable }))
    await page.screenshot(path.join(SHOTS, '01-two-stable-notifications.png'))
  } finally {
    await browser.close()
  }
}

staticChecks(
  read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  read('tauri-shell/src/store/useStore.ts'),
  read('docs/design/specs/feature-error-feedback.md'),
)
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
