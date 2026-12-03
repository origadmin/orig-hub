#!/usr/bin/env node
'use strict'
/**
 * BUG-1264 验收：媒体来源域功能标记能力恢复。
 * 主源/备用源同口径挂载；三态 verdict 齐备且零标签控件（WM9/BUG-1272）；
 * TG 修正归属不得回到媒体详情。静态 + 牙齿 + 真栈 CDP。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1264')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = Number(process.env.BUG1264_SERIES || 967)

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 12000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}

function staticChecks(d) {
  const detail = d.detail
  const component = d.component
  const sources = d.sources
  const watermark = d.watermark
  const entries = d.entries

  check('S1 主源/备用源均挂载 SourceFunctionMarks',
    (detail.match(/<SourceFunctionMarks/g) || []).length === 2 &&
    /itemId=\{cur\.itemId\}/.test(detail) &&
    /itemId=\{s\.itemId\}/.test(detail) &&
    /alt\s*\n\s*onChanged/.test(detail))
  check('S2 功能标记组件三态齐备且零标签控件（WM9）',
    /WATERMARK_VERDICT_ORIGINAL/.test(component) &&
    /WATERMARK_VERDICT_DIRTY/.test(component) &&
    /WATERMARK_VERDICT_UNKNOWN/.test(component) &&
    !/TagPicker|setItemTags|listTags|createTag|getItemTags/.test(component) &&
    /patchMediaItem\(itemId, \{ watermarkVerdict: next \}\)/.test(component))
  check('S3 媒体详情不导入 TG 域且无修正归属按钮',
    !/from '\.\.\/TgPanel'/.test(detail) &&
    !/from '\.\.\/TgFilterPanel'/.test(detail) &&
    !/episode-source-reingest/.test(detail))
  check('S4 规格台账恢复来源行功能标记真源',
    /BUG-1264/.test(sources) &&
    /恢复/.test(sources) &&
    /BUG-1264/.test(watermark) &&
    !/superseded-by: BUG-1259/.test(watermark) &&
    /`episode-source-function-marks` \|/.test(entries) &&
    /`episode-source-alt-function-marks` \|/.test(entries))
}

function teeth() {
  const d = {
    detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
    component: read('tauri-shell/src/components/media/SourceFunctionMarks.tsx'),
    sources: read('docs/design/specs/feature-media-sources.md'),
    watermark: read('docs/design/specs/feature-watermark-function-marks.md'),
    entries: read('docs/standards/ui-entries.md'),
  }
  const mutations = [
    ['删除主源挂载', () => staticChecks({ ...d, detail: d.detail.replace(/<SourceFunctionMarks\s+itemId=\{cur\.itemId\}/, '<SourceFunctionMarks itemId={s.itemId}') }), 1],
    ['恢复 TG 跨模块导入', () => staticChecks({ ...d, detail: d.detail.replace("import { cleanTitle } from '../../lib/titleClean'", "import { FilterCacheDialog } from '../TgPanel'\nimport { cleanTitle } from '../../lib/titleClean'") }), 3],
    ['把组件改回写死标脏', () => staticChecks({ ...d, component: d.component.replace(/WATERMARK_VERDICT_ORIGINAL/g, 'WATERMARK_VERDICT_DIRTY').replace(/WATERMARK_VERDICT_UNKNOWN/g, 'WATERMARK_VERDICT_DIRTY') }), 2],
    ['把 TagPicker 塞回功能标记', () => staticChecks({ ...d, component: d.component.replace('<div ref={rootRef}', '<TagPicker tags={[]} selected={[]} onChange={() => {}} onCreate={async () => null} />\n    <div ref={rootRef}') }), 2],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__markCalls = []
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      if (/\/api\/media\/items\/\d+$/.test(url) && method === 'PATCH') {
        window.__markCalls.push({ url, method, body: (init && init.body) || null })
        return new Response(JSON.stringify({ ok: true }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return native(input, init)
    }
  })
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    if (!await waitFor(page, () => !!(window).__origPanel?.openSeries, 15000)) {
      throw new Error('__origPanel.openSeries dev hook not available')
    }
    await installStub(page)
    await page.evaluate((sid) => (window).__origPanel.openSeries(sid), SERIES_ID)
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-row"]'), 15000)) {
      throw new Error('series detail source row not rendered')
    }
    // BUG-664/675：第三行动作行只在展开态渲染；验收必须走真实用户路径。
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'))) {
      throw new Error('source group not opened')
    }
    const entry = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-function-marks"]')
      return el ? { visible: getComputedStyle(el).display !== 'none', text: el.innerText.trim() } : null
    })
    check('R1 主来源行功能标记入口可见',
      !!entry && entry.visible && entry.text === '功能标记', JSON.stringify(entry))

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) {
      throw new Error('function mark float not opened')
    }
    const controls = await page.evaluate(() => ({
      original: !!document.querySelector('[data-testid="episode-source-verdict-original"]'),
      dirty: !!document.querySelector('[data-testid="episode-source-verdict-dirty"]'),
      clear: !!document.querySelector('[data-testid="episode-source-verdict-clear"]'),
      tags: !!document.querySelector('[data-testid="tag-picker-input"]'),
      apply: !!document.querySelector('[data-testid="episode-source-tags-apply"]'),
    }))
    check('R2 浮层三态齐备且零标签控件',
      controls.original && controls.dirty && controls.clear && !controls.tags && !controls.apply,
      JSON.stringify(controls))
    await page.screenshot(path.join(SHOTS, '01-function-marks-restored.png'))

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-verdict-dirty"]')?.click())
    await sleep(600)
    const calls = await page.evaluate(() => window.__markCalls)
    const patch = calls.find((c) => c.body && c.body.includes('watermarkVerdict'))
    check('R3 标脏走既有 PATCH 且只写 verdict',
      !!patch && !/title|contentType/i.test(patch.body), JSON.stringify(calls))
    await page.screenshot(path.join(SHOTS, '02-mark-dirty-wire.png'))
  } finally {
    await browser.close()
  }
}

staticChecks({
  detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  component: read('tauri-shell/src/components/media/SourceFunctionMarks.tsx'),
  sources: read('docs/design/specs/feature-media-sources.md'),
  watermark: read('docs/design/specs/feature-watermark-function-marks.md'),
  entries: read('docs/standards/ui-entries.md'),
})
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
