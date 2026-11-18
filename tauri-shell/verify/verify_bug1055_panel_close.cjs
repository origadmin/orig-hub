#!/usr/bin/env node
/**
 * BUG-1055 小铃铛通知面板独立关闭按钮验收：静态 + 真栈 CDP + 反向证伪。
 *
 * 判据（用户 2026-11-18 报「小铃铛弹出不会自动隐藏,也没有手动关闭按钮(主要是没有关闭按钮)」）：
 *   1. 面板头部有独立关闭按钮（data-testid / aria-label / X 图标），与「清除全部」是两个不同按钮；
 *   2. 点关闭按钮 ⇒ 面板消失，但 store 通知**不被清除**（只关浮层，不清数据）；
 *   3. 反向证伪：把关闭按钮从源码移除，静态判据必红。
 *
 * 基址可用 ORIG_VERIFY_URL 覆盖。`--teeth` 只做内存反向变异，不写磁盘。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const CENTER = path.join(ROOT, 'src', 'shell', 'NotificationCenter.tsx')
const ENTRIES = path.join(ROOT, '..', 'docs', 'standards', 'ui-entries.md')
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  const center = s.center
  // 头部同时有「清除全部」与独立关闭按钮，且是两个不同 data-testid。
  const hasClose = /data-testid="notification-panel-close"/.test(center)
  const hasClear = /data-testid="notification-clear"/.test(center)
  // 从关闭按钮的 <button 开标签取片段（属性顺序：onClick/aria-label/title/className/data-testid）
  const closeTag = (center.match(/<button[\s\S]{0,400}?data-testid="notification-panel-close"/) || [''])[0]
  const closeOnlyHidesPanel = closeTag.includes('onClick={() => setOpen(false)}') &&
    !/clearAll|dismiss|clearNotifications/.test(closeTag)
  const closeHasAria = closeTag.includes("aria-label={t('common.close')}")
  ok('S1 面板有独立关闭按钮', hasClose)
  ok('S2 关闭按钮与清除全部是两个不同按钮', hasClose && hasClear &&
    'notification-panel-close' !== 'notification-clear')
  ok('S3 关闭按钮只 setOpen(false)（不调 clearAll/dismiss）', closeOnlyHidesPanel,
    `closeOnlyHidesPanel=${closeOnlyHidesPanel}`)
  ok('S4 关闭按钮有 aria-label（可访问性）', closeHasAria)
  ok('S5 ui-entries 已登记关闭入口', /notification-panel-close/.test(s.entries))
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
    ok('R0 真栈应用挂载且 store 可取', mounted)

    const TAG = 'BUG1055-关闭按钮-测试通知'
    await page.evaluate((msg) => {
      const s = window.__origStore.getState()
      s.clearNotifications()
      s.pushNotification({ id: 'bug1055-close', kind: 'error', message: msg, detail: '用于验证关闭不清数据' })
    }, TAG)
    await sleep(120)
    // 打开面板
    await page.evaluate(() => document.querySelector('[data-testid="notification-bell"]')?.click())
    await sleep(150)
    const before = await page.evaluate((msg) => ({
      panelOpen: Boolean(document.querySelector('[data-testid="notification-list"]')),
      closeBtn: Boolean(document.querySelector('[data-testid="notification-panel-close"]')),
      stored: window.__origStore.getState().notifications.some((n) => n.message.includes(msg)),
      rowExists: [...document.querySelectorAll('[data-testid="notification-row"]')].some((r) => r.textContent.includes(msg)),
    }), TAG)
    ok('R1 铃铛可打开面板', before.panelOpen)
    ok('R2 面板内有独立关闭按钮', before.closeBtn)
    ok('R3 测试通知在 store 与面板内', before.stored && before.rowExists, JSON.stringify(before))

    // 点关闭按钮（注意：该按钮无文字，只靠 testid 定位，符合「点击只准 testid」铁律）
    await page.evaluate(() => document.querySelector('[data-testid="notification-panel-close"]')?.click())
    await sleep(180)
    const after = await page.evaluate((msg) => ({
      panelOpen: Boolean(document.querySelector('[data-testid="notification-list"]')),
      stored: window.__origStore.getState().notifications.some((n) => n.message.includes(msg)),
    }), TAG)
    ok('R4 点关闭按钮后面板消失', !after.panelOpen, JSON.stringify(after))
    ok('R5 点关闭按钮不清 store 通知（与清除全部分工）', after.stored, JSON.stringify(after))
    await page.screenshot(path.join(ROOT, '..', 'verify_shots', 'bug1055', 'panel-close.png'))

    // 再次打开：面板仍能用（关闭不是销毁）
    await page.evaluate(() => document.querySelector('[data-testid="notification-bell"]')?.click())
    await sleep(150)
    const reopened = await page.evaluate(() => Boolean(document.querySelector('[data-testid="notification-list"]')))
    ok('R6 关闭后铃铛仍可再次打开面板', reopened)
    await page.evaluate(() => window.__origStore.getState().clearNotifications())

    const errs = [
      ...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    ok('R7 无新增页面/控制台错误（favicon 除外）', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutated = { ...s, center: s.center.replace('data-testid="notification-panel-close"', 'data-testid="notification-panel-close-TEETH"') }
  const r = staticChecks(mutated)
  console.log(`  TEETH 删除关闭按钮 testid ⇒ ${r ? '未判红(BAD)' : '判红(OK)'}`)
  return !r
}

async function main() {
  const s = { center: read(CENTER), entries: read(ENTRIES) }
  console.log('[S] 静态判据')
  const staticOk = staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈 CDP 判据')
  await runtime()
  const allOk = staticOk && fails.length === 0
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(allOk ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
