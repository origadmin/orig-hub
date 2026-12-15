#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1362 / 未入库行水印语义）：
 *
 *   W1 未入库行不展示 OCR 解析出的水印原文（`watermarkTextOf` / `tg-filter-watermark-text` 已删）
 *   W2 行上水印标识只在 verdict=2（黑）时渲染，0/1 不占位
 *   W3 入库前无水印确认闸门（`watermarkConfirmTargetsOf` / `confirmWatermarkAccept` / 弹窗已删）
 *   W4 入库提交不读水印状态
 *   W5 媒体库三态标识仍在（MediaCard / FileListView / SeriesDetail 未受影响）
 *
 *   L1 真栈命中行无 `tg-filter-watermark-text`
 *   L2 真栈未标注/干净行无 `tg-filter-watermark-mark`
 *
 * 用户裁定 2026-12-14：「没入库的水印不应该展示…这里不是展示你解析出来水印的地方,
 * 而是展示黑水印的地方. 水印是否黑入库时也不影响! 但是入库后对应的水印标识(媒体库)中需要正确标识.」
 *
 * Run: node tauri-shell/verify/verify_bug1362_unregistered_watermark_hidden.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skipped = (name, detail) => { skip += 1; console.log('SKIP ' + name + (detail ? ' — ' + detail : '')) }

const PANEL_REL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const P = read(PANEL_REL)

// W1：解析文字通路整条删除。
ok('W1 未入库行不展示 OCR 水印原文',
  !/watermarkTextOf/.test(P) && !/tg-filter-watermark-text/.test(P))

// W2：只渲染黑水印。取 mark 节点前 500 字符看渲染条件。
const markAt = P.indexOf('data-testid="tg-filter-watermark-mark"')
const beforeMark = markAt >= 0 ? P.slice(Math.max(0, markAt - 500), markAt) : ''
ok('W2 行上水印标识只在黑水印时渲染',
  markAt >= 0 && /markVerdict === WATERMARK_VERDICT_DIRTY/.test(beforeMark),
  markAt < 0 ? '未找到 tg-filter-watermark-mark' : beforeMark.slice(-160))

// W3：入库闸门删除。
ok('W3 入库前无水印确认闸门',
  !/watermarkConfirmTargetsOf/.test(P)
  && !/confirmWatermarkAccept/.test(P)
  && !/ingestWatermarkConfirm/.test(P)
  && !/tg-watermark-ingest-targets/.test(P))

// W4：入库提交不读水印状态做闸门（BUG-1370/1373 只按源透传标示载荷，不拦入库）。
const submitStart = P.indexOf('const submitIngest')
const submitBody = submitStart >= 0 ? P.slice(submitStart, submitStart + 9000) : ''
ok('W4 入库提交不读水印状态做闸门',
  submitBody.length > 0
  && !/confirmWatermarkAccept/.test(submitBody)
  && !/watermarkConfirmTargetsOf/.test(submitBody)
  && !/ingestWatermarkConfirm/.test(submitBody)
  && !/if\s*\([^)]*watermark/i.test(submitBody))

// W5：媒体库三态标识仍在。
const MEDIA = read('tauri-shell/src/components/media/MediaCard.tsx')
const FILES = read('tauri-shell/src/components/media/FileListView.tsx')
const SERIES = read('tauri-shell/src/components/media/SeriesDetail.tsx')
ok('W5 媒体库三态标识仍在',
  /watermarkVerdictLabelKey/.test(MEDIA) && /watermarkVerdictLabelKey/.test(FILES) && /watermarkVerdictLabelKey/.test(SERIES))

if (process.argv.includes('--teeth')) {
  // broken = 变异后原判据确实失败。
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  mutant('W1 恢复水印文字渲染', /watermarkTextOf/.test(P + '\nwatermarkTextOf(u)'))
  mutant('W2 改回三态全渲染', (() => {
    const mutated = P.replace('markVerdict === WATERMARK_VERDICT_DIRTY', 'true')
    const at = mutated.indexOf('data-testid="tg-filter-watermark-mark"')
    const before = at >= 0 ? mutated.slice(Math.max(0, at - 500), at) : ''
    return !/markVerdict === WATERMARK_VERDICT_DIRTY/.test(before)
  })())
  mutant('W3 恢复入库闸门', /confirmWatermarkAccept/.test(P + '\nconfirmWatermarkAccept(x)'))
  mutant('W5 媒体库标识被删', !/watermarkVerdictLabelKey/.test(MEDIA.replaceAll('watermarkVerdictLabelKey', 'rawVerdict')))
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const base = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(base)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(async () => {
      for (const row of document.querySelectorAll('[data-testid="tg-filter-row"]')) {
        const c = row.querySelector('[data-testid="tg-filter-hits-count"]')
        const n = Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0
        if (n <= 0) continue
        row.querySelector('button')?.click()
        await new Promise((z) => setTimeout(z, 1200))
        if (document.querySelector('[data-testid="tg-filter-panel"]')) return true
      }
      return false
    })
    if (!picked) { skipped('L 真栈命中列表', 'dev 栈没有可用命中规则'); return }
    const got = await page.evaluate(() => {
      const marks = [...document.querySelectorAll('[data-testid="tg-filter-watermark-mark"]')]
      return {
        textNodes: document.querySelectorAll('[data-testid="tg-filter-watermark-text"]').length,
        marks: marks.length,
        nonBlack: marks.filter((m) => m.getAttribute('data-verdict') !== '2').length,
      }
    })
    ok('L1 真栈命中行无 OCR 水印原文', got.textNodes === 0, JSON.stringify(got))
    ok('L2 真栈行上只出现黑水印标识', got.nonBlack === 0, JSON.stringify(got))
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  live().then(finish).catch((e) => { ok('L 真栈异常', false, String(e)); finish() })
} else finish()
