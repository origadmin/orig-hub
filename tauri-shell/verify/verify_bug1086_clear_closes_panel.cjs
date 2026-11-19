#!/usr/bin/env node
/**
 * BUG-1086 验收：通知中心「清除全部」后必须关闭面板，不留空弹窗。
 * 静态判据 + 真栈 CDP + 反向变异 teeth（改回裸 clearAll 必须判红）。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const CENTER = path.join(ROOT, 'src', 'shell', 'NotificationCenter.tsx')
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

const CLEAR_TAG = /data-testid="notification-clear"/
function clearTag(source) {
  const idx = source.indexOf('data-testid="notification-clear"')
  if (idx < 0) return ''
  return source.slice(Math.max(0, idx - 400), idx)
}

function staticChecks(source) {
  const tag = clearTag(source)
  const closes = /clearAll\(\);\s*setOpen\(false\)/.test(tag)
  ok('S1 清除全部 handler 同时清数据并关面板', closes, `tag=${tag.slice(-180)}`)
  ok('S2 独立关闭按钮仍只关不删', /data-testid="notification-panel-close"[\s\S]{0,200}/.test(source) &&
    /onClick=\{\(\) => setOpen\(false\)\}/.test(source))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/', { timeout: 90000 })
    let mounted = false
    for (let i = 0; i < 100; i++) {
      mounted = await page.evaluate(() => Boolean(window.__origStore && document.querySelector('#root')?.children.length))
      if (mounted) break
      await sleep(300)
    }
    ok('R0 真栈应用挂载', mounted)

    const TAG = 'BUG1086-clear-closes-panel'
    await page.evaluate((msg) => {
      const s = window.__origStore.getState()
      s.clearNotifications()
      for (let i = 0; i < 2; i++) s.pushNotification({ id: `bug1086-${i}`, kind: 'info', message: msg + i })
    }, TAG)
    await sleep(150)
    await page.evaluate(() => document.querySelector('[data-testid="notification-bell"]')?.click())
    await sleep(180)
    const before = await page.evaluate(() => ({
      panel: Boolean(document.querySelector('[data-testid="notification-list"]')),
      rows: document.querySelectorAll('[data-testid="notification-row"]').length,
      store: window.__origStore.getState().notifications.length,
    }))
    ok('R1 面板打开且有通知行', before.panel && before.rows >= 2 && before.store >= 2, JSON.stringify(before))

    await page.evaluate(() => document.querySelector('[data-testid="notification-clear"]')?.click())
    await sleep(220)
    const after = await page.evaluate(() => ({
      panel: Boolean(document.querySelector('[data-testid="notification-list"]')),
      empty: Boolean(document.querySelector('[data-testid="notification-empty"]')),
      store: window.__origStore.getState().notifications.length,
      badge: Boolean(document.querySelector('[data-testid="notification-badge"]')),
    }))
    ok('R2 清除全部后面板关闭（空弹窗消失）', !after.panel && !after.empty, JSON.stringify(after))
    ok('R3 store 通知确实被清空', after.store === 0 && !after.badge, JSON.stringify(after))

    await page.evaluate(() => document.querySelector('[data-testid="notification-bell"]')?.click())
    await sleep(150)
    const reopen = await page.evaluate(() => ({
      panel: Boolean(document.querySelector('[data-testid="notification-list"]')),
      empty: Boolean(document.querySelector('[data-testid="notification-empty"]')),
    }))
    ok('R4 铃铛可重开且显示空态（不是卡死）', reopen.panel && reopen.empty, JSON.stringify(reopen))
    await page.evaluate(() => document.querySelector('[data-testid="notification-panel-close"]')?.click())

    const errs = [...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools/i.test(String(e))), ...(await page.pageErrors())]
    ok('R5 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(source) {
  const old = 'onClick={() => { clearAll(); setOpen(false) }}'
  if (!source.includes(old)) { console.log('  TEETH 无法定位目标片段'); return false }
  const mutated = source.replace(old, 'onClick={clearAll}')
  const before = fails.length
  const okAgain = staticChecks(mutated)
  const red = !okAgain && fails.length > before
  console.log(`  TEETH 退回裸 clearAll ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return red
}

async function main() {
  const source = read(CENTER)
  console.log('[S] 静态判据')
  const staticOk = staticChecks(source)
  if (process.argv.includes('--teeth')) {
    const t = teeth(source)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  const all = staticOk && fails.length === 0
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(all ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
