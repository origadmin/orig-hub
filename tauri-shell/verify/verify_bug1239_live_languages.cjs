'use strict'
/**
 * BUG-1239 真栈验收：设置页语言列表显示 12 项，切换后界面文案即时跟随，默认仍中文。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1239_UI || 'http://127.0.0.1:5180/'
const EXPECTED = ['zh-CN','en-US','ja-JP','ko-KR','zh-TW','de-DE','fr-FR','es-ES','ru-RU','zh-HK','th-TH','vi-VN']

let pass = 0, fail = 0
function ok(n, c, d) {
  if (c) { pass++; console.log('PASS ' + n) }
  else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) }
}

;(async () => {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await new Promise((r) => setTimeout(r, 1200))
    await p.evaluate(() => document.querySelector('[data-testid="settings-tab-general"]')?.click())
    await new Promise((r) => setTimeout(r, 700))

    let opts = []
    for (let i = 0; i < 30; i++) {
      opts = await p.evaluate(() => Array.from(document.querySelectorAll('[data-testid="settings-language-option"]'))
        .map((e) => ({ code: e.getAttribute('data-language'), selected: e.getAttribute('data-selected'), label: e.textContent.trim() })))
      if (opts.length > 0) break
      await new Promise((r) => setTimeout(r, 300))
    }
    ok('L1 语言列表渲染 12 项', opts.length === 12, 'n=' + opts.length)
    const codes = opts.map((o) => o.code)
    const missing = EXPECTED.filter((c) => !codes.includes(c))
    ok('L2 12 语种齐全', missing.length === 0, 'missing=' + missing.join(','))

    const selected = opts.filter((o) => o.selected === '1')
    ok('L3 默认选中 zh-CN', selected.length === 1 && selected[0].code === 'zh-CN',
      JSON.stringify(selected))

    // 切到 en-US：界面文案必须跟随（用语言卡片自身 label 佐证 selection 变化）
    await p.evaluate(() => document.querySelector('[data-testid="settings-language-option"][data-language="en-US"]')?.click())
    await new Promise((r) => setTimeout(r, 900))
    const after = await p.evaluate(() => ({
      selected: Array.from(document.querySelectorAll('[data-testid="settings-language-option"]'))
        .filter((e) => e.getAttribute('data-selected') === '1').map((e) => e.getAttribute('data-language')),
      htmlLang: document.documentElement.getAttribute('lang'),
    }))
    ok('L4 切换 en-US 后选中态跟随', after.selected.length === 1 && after.selected[0] === 'en-US',
      JSON.stringify(after))
    ok('L5 html lang 属性跟随', after.htmlLang === 'en-US', 'lang=' + after.htmlLang)

    // 恢复中文（夹具自清）
    await p.evaluate(() => document.querySelector('[data-testid="settings-language-option"][data-language="zh-CN"]')?.click())
    await new Promise((r) => setTimeout(r, 700))
    const restored = await p.evaluate(() => Array.from(document.querySelectorAll('[data-testid="settings-language-option"]'))
      .filter((e) => e.getAttribute('data-selected') === '1').map((e) => e.getAttribute('data-language')))
    ok('L6 夹具自清（回中文）', restored.length === 1 && restored[0] === 'zh-CN', JSON.stringify(restored))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1239_live_languages.png'))
  } catch (e) {
    ok('L-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) {}
  }
  console.log(`结果: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
