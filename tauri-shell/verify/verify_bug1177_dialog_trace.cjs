'use strict'

/**
 * BUG-1177 验收：缓存入库弹窗必须有「打开 / 卸载 / Esc 关闭 / 上下移 / 提交」面包屑，
 * 让「点上下箭头后弹窗消失 / 过一会又自动消失」可据日志定位，不再零覆盖。
 *
 * 真栈 CDP：用 fixture 打开弹窗 → 点一次下移 → 从 `window.__orighubTrace()` 读缓冲，
 * 断言 open / move 事件都带 intent、messageId、dir、from/to；Esc 关闭记 reason=escape。
 * --teeth：静态反向证伪——删掉任一 trace 事件必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1177_dialog_trace.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE = path.resolve(__dirname, '../src/components/TgPanel.tsx')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

async function main() {
  console.log('A. static trace points (BUG-1177)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const needs = [
    ["open", "trace('ingest.dialog.open'"],
    ["unmount", "trace('ingest.dialog.unmount'"],
    ["escape", "trace('ingest.dialog.close', { reason: 'escape' })"],
    ["move", "trace('ingest.dialog.move'"],
    ["submit", "trace('ingest.dialog.submit'"],
  ]
  for (const [name, needle] of needs) ok('A-' + name + ' trace present', src.includes(needle))
  ok('A-no-render-phase-side-effect', !/render[\s\S]{0,40}trace\('ingest\.dialog/.test(src))
  if (TEETH) {
    const mutant = src.replace("trace('ingest.dialog.move', { messageId, dir, from: i, to: j, rows: vids.length })", '')
    ok('T1 removing move trace must fail static gate', !mutant.includes("trace('ingest.dialog.move'"))
  }

  console.log('B. real-stack trace buffer (dev fixture)')
  const probeDir = path.resolve(__dirname, '../../.workbuddy-ai')
  let fixture
  try { fixture = require(path.join(probeDir, 'probe_fixture.cjs')) }
  catch (e) { ok('B0 fixture module available', false, String(e)); return finish() }
  const { INSTALL_FIXTURE, openDialog } = fixture
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument',
      { source: `(${INSTALL_FIXTURE.toString()})();` }, { sessionId: page.sessionId })
    await openDialog(page, APP)
    await sleep(800)
    const dialogAlive = await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))
    ok('B1 dialog opened', dialogAlive)
    await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]')
      const btn = rows[0] && rows[0].querySelector('button[aria-label="下移"], button[aria-label="Move down"]')
      if (btn) btn.click()
    })
    await sleep(300)
    const traces = await page.evaluate(() =>
      typeof window.__orighubTrace === 'function' ? window.__orighubTrace() : [])
    const dialogTraces = traces.filter((s) => s.includes('ingest.dialog'))
    ok('B2 open breadcrumb recorded', dialogTraces.some((s) => s.includes('ingest.dialog.open')), JSON.stringify(dialogTraces))
    ok('B3 move breadcrumb recorded with direction', dialogTraces.some((s) => s.includes('ingest.dialog.move') && s.includes('"dir":1')), JSON.stringify(dialogTraces))
    ok('B4 move breadcrumb carries from/to', dialogTraces.some((s) => s.includes('ingest.dialog.move') && s.includes('"from":0') && s.includes('"to":1')), JSON.stringify(dialogTraces))
    const stillAlive = await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))
    ok('B5 dialog stays mounted after move (dev fixture)', stillAlive)
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await sleep(300)
    const afterEsc = await page.evaluate(() =>
      typeof window.__orighubTrace === 'function' ? window.__orighubTrace() : [])
    ok('B6 escape close breadcrumb recorded', afterEsc.some((s) => s.includes('ingest.dialog.close') && s.includes('"reason":"escape"')))
    ok('B7 unmount breadcrumb recorded', afterEsc.some((s) => s.includes('ingest.dialog.unmount')))
  } catch (e) {
    fails.push('CDP exception')
    console.log('  EXCEPTION ' + (e && e.stack ? e.stack : e))
  } finally {
    await browser.close()
  }
  finish()
}
function finish() {
  console.log(`\nRESULT ${pass} PASS / ${fails.length} FAIL`)
  if (fails.length) { console.log('FAILED: ' + fails.join(' | ')); process.exitCode = 1 }
}
main()
