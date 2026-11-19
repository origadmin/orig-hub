#!/usr/bin/env node
/**
 * BUG-1090：插件管理里每个可见插件都要对「有无删除」给出明确答案。
 * 第三方 .ohplug 保留卸载按钮；内置 binary/service 不可删但必须显式说明原因。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src', 'components', 'SettingsPanel.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  ok('S1 第三方插件仍有卸载按钮', /uninstall-local-plugin-\$\{p\.id\}/.test(s.src) && /uninstallLocalPlugin\(p\.id\)/.test(s.src))
  ok('S2 空态解释内置组件不可删', /data-testid="plugins-no-uninstallable-hint"/.test(s.src) && /data-testid="plugins-builtin-no-uninstall"/.test(s.src))
  ok('S3 binary 卡逐个给不可删说明', /data-testid={`\$\{testPrefix\}-\$\{plugin\.id\}-no-uninstall`}/.test(s.src))
  ok('S4 service 卡给不可删说明', /data-testid="tg-plugin-no-uninstall"/.test(s.src))
  ok('S5 中英 i18n 齐备', ['builtinNoUninstall', 'binaryNoUninstall', 'serviceNoUninstall'].every((k) =>
    new RegExp(`"plugins\\.${k}"`).test(s.zh) && new RegExp(`"plugins\\.${k}"`).test(s.en)))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1600 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tabs"], [data-tab="plugins"]'), { timeout: 20000 }).catch(() => {})
    await sleep(600)
    // 设置页插件 tab
    const tabClicked = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-tab-plugins"]') || document.querySelector('[data-tab="plugins"]')
      if (el) { el.click(); return true }
      return false
    })
    if (tabClicked) await sleep(800)
    const dom = await page.evaluate(() => ({
      builtinHint: !!document.querySelector('[data-testid="plugins-builtin-no-uninstall"]'),
      serviceHint: !!document.querySelector('[data-testid="tg-plugin-no-uninstall"]'),
      binaryHints: document.querySelectorAll('[data-testid$="-no-uninstall"]').length,
      uninstallBtns: [...document.querySelectorAll('[data-testid^="uninstall-local-plugin-"]')].length,
      text: document.body.textContent.includes('不可卸载'),
    }))
    ok('R0 真栈插件页可见（含设置态）', dom.builtinHint || dom.serviceHint || dom.binaryHints > 0, JSON.stringify(dom))
    ok('R1 内置组件不可删说明在真栈可见', dom.serviceHint && dom.binaryHints >= 1, JSON.stringify(dom))
    ok('R2 说明文案明确「不可卸载」', dom.text, JSON.stringify(dom))
    ok('R3 无第三方插件时不伪造删除按钮', dom.uninstallBtns === 0, JSON.stringify(dom))

    const errs = [
      ...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools|cannot be a descendant|cannot contain a nested|api\/tg\/avatar/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    ok('R4 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutated = { ...s, src: s.src.replace('data-testid="tg-plugin-no-uninstall"', '') }
  const before = fails.length
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 移除服务插件说明 ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return red
}

async function main() {
  const s = { src: read(SRC), zh: read(ZH), en: read(EN) }
  console.log('[S] 静态判据')
  const staticOk = staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(staticOk && fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
