#!/usr/bin/env node
'use strict'
/**
 * 判据（水印展示与入库语义）。
 *
 * 编号沿革：BUG-1351 / BL11（三色语义 + OCR 文字内容标识 + 入库确认闸门）
 *        → BUG-1362（用户 2026-12-14 推翻后两项）。
 *
 * 用户原话：「没入库的水印不应该展示. 这里不是展示你解析出来水印的地方,
 * 而是展示黑水印的地方. 水印是否黑入库时也不影响! 但是入库后对应的
 * 水印标识(媒体库)中需要正确标识.」
 *
 * 最终口径：
 *   W1 颜色映射函数仍在（`watermarkColorOf`，媒体库侧复用）
 *   W2 主入口折叠行**只展示黑水印**（verdict=2），0/1 不占位
 *   W3 主入口**不展示** OCR 水印原文
 *   W4 主入口入库**无确认闸门**
 *   W5 副入口（TgPanel 缓存入库）同样只展示黑水印、不展示文字、无闸门
 *   W6 媒体库三处（MediaCard / FileListView / SeriesDetail）仍正确渲染三态标识
 *
 * Run: node tauri-shell/verify/verify_watermark_color_ingest_confirm.cjs [--teeth] [--live]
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

const S = {
  MEDIA: read('tauri-shell/src/api/media.ts'),
  FILTER: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  PANEL: read('tauri-shell/src/components/TgPanel.tsx'),
  CARD: read('tauri-shell/src/components/media/MediaCard.tsx'),
  FILES: read('tauri-shell/src/components/media/FileListView.tsx'),
  SERIES: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
}

/** 主入口徽标段：markVerdict 定义到规则跳过标记之前。 */
const badgeSec = (s) => {
  const i = s.FILTER.indexOf('const markVerdict = watermarkMarkVerdict(u)')
  const j = s.FILTER.indexOf('skipWatermarkHit && watermarkRuleHitOf', i)
  return i < 0 ? '' : s.FILTER.slice(i, j > i ? j : i + 2200)
}

// W1 颜色映射仍在（媒体库侧复用）。
const w1 = (s = S) => /export function watermarkColorOf\(/.test(s.MEDIA)
  && /WATERMARK_VERDICT_DIRTY[\s\S]{0,120}'black'/.test(s.MEDIA)
  && /WATERMARK_VERDICT_ORIGINAL[\s\S]{0,120}'white'/.test(s.MEDIA)
  && /'unconfirmed'/.test(s.MEDIA)

// W2 主入口只展示黑水印。
const w2 = (s = S) => {
  const sec = badgeSec(s)
  return /data-testid="tg-filter-watermark-mark"/.test(sec)
    && /markVerdict === WATERMARK_VERDICT_DIRTY/.test(sec)
    && !/watermarkVerdictLabelKey\(markVerdict\)\}\s*<\/span>[\s\S]{0,80}\{wmText/.test(sec)
}

// W3 主入口不展示 OCR 原文。
const w3 = (s = S) => !/watermarkTextOf/.test(s.FILTER)
  && !/tg-filter-watermark-text/.test(s.FILTER)
  && !/data-watermark-text=/.test(s.FILTER)

// W4 主入口无闸门。
const w4 = (s = S) => !/confirmWatermarkAccept/.test(s.FILTER)
  && !/watermarkConfirmTargetsOf/.test(s.FILTER)
  && !/ingestWatermarkConfirm/.test(s.FILTER)
  && !/tg-watermark-ingest-confirm/.test(s.FILTER)

// W5 副入口同口径。
const w5 = (s = S) => /data-testid="tg-filter-cache-watermark-mark"/.test(s.PANEL)
  && /probe\.result\?\.watermark\?\.verdict === 2/.test(s.PANEL)
  && !/data-watermark-text=/.test(s.PANEL)
  && !/confirmCacheWatermark/.test(s.PANEL)
  && !/cacheWmConfirm/.test(s.PANEL)

// W6 媒体库三态标识仍在。
const w6 = (s = S) => /watermarkVerdictLabelKey/.test(s.CARD)
  && /watermarkVerdictLabelKey/.test(s.FILES)
  && /watermarkVerdictLabelKey/.test(s.SERIES)

const CHECKS = [
  ['W1 颜色映射函数仍在（媒体库侧复用）', w1],
  ['W2 主入口折叠行只展示黑水印', w2],
  ['W3 主入口不展示 OCR 水印原文', w3],
  ['W4 主入口入库无确认闸门', w4],
  ['W5 副入口同口径：只黑、无文字、无闸门', w5],
  ['W6 媒体库三处仍渲染三态标识', w6],
]
for (const [name, fn] of CHECKS) ok(name, fn())

if (process.argv.includes('--teeth')) {
  const mutant = (key, from, to, check, label) => {
    const next = { ...S, [key]: S[key].replace(from, to) }
    ok(`牙齿 ${label}`, next[key] !== S[key] && !check(next), '改坏未让判据变红')
  }
  mutant('MEDIA', /WATERMARK_VERDICT_DIRTY[\s\S]{0,120}'black'/, "WATERMARK_VERDICT_DIRTY) return 'red'", w1, 'W1 去掉黑色映射')
  mutant('FILTER', /markVerdict === WATERMARK_VERDICT_DIRTY/, 'true', w2, 'W2 改回三态全渲染')
  mutant('FILTER', /data-testid="tg-filter-watermark-mark"/, 'data-testid="gone"', w2, 'W2 去掉黑水印标识')
  mutant('FILTER', /const markVerdict = watermarkMarkVerdict\(u\)/, 'const markVerdict = watermarkMarkVerdict(u); void watermarkTextOf', w3, 'W3 恢复水印文字函数')
  mutant('FILTER', /const submitIngest = useCallback/, 'const submitIngest = useCallback; void confirmWatermarkAccept', w4, 'W4 恢复主入口闸门')
  mutant('PANEL', /probe\.result\?\.watermark\?\.verdict === 2/, 'true', w5, 'W5 副入口改回三态')
  mutant('PANEL', /data-testid="tg-filter-cache-watermark-mark"/, 'data-testid="gone"', w5, 'W5 副入口去掉标识')
  mutant('CARD', /watermarkVerdictLabelKey/g, 'rawVerdictLabel', w6, 'W6 媒体卡标识被删')
}

/** L1 真浏览器：命中行无文字、mark 只出现 verdict=2。 */
async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)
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
    if (!picked) { skipped('L1 真栈命中列表', 'dev 栈没有可用命中规则'); return }
    const got = await page.evaluate(() => {
      const marks = [...document.querySelectorAll('[data-testid="tg-filter-watermark-mark"]')]
      return {
        textNodes: document.querySelectorAll('[data-testid="tg-filter-watermark-text"]').length,
        nonBlack: marks.filter((m) => m.getAttribute('data-verdict') !== '2').length,
      }
    })
    ok('L1 真栈命中行无 OCR 原文', got.textNodes === 0, JSON.stringify(got))
    ok('L2 真栈行上只出现黑水印', got.nonBlack === 0, JSON.stringify(got))
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\nRESULT pass=${pass} fail=${fail} skip=${skip}`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  live().then(finish).catch((e) => { ok('L 真栈异常', false, String(e)); finish() })
} else finish()
