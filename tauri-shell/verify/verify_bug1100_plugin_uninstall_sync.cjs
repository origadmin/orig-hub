#!/usr/bin/env node
/**
 * BUG-1100：插件卸载后状态必须即时翻转；下载弹窗的 CDN 加速源来源必须直出。
 *
 * 静态：安装/卸载都重读 catalog；后端卸载广播 config 变更；中英 i18n 齐备。
 * 真栈：catalog 里 cdn-accel 已卸载 ⇒ 目录卡可重装；新建下载弹窗明确
 *       标注加速源来自引擎内置清单（与插件无关），不再让用户误判为残留。
 * --teeth：抹掉任一修复必须判红。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SETTINGS = path.join(ROOT, 'src', 'components', 'SettingsPanel.tsx')
const ROUTES = path.resolve(ROOT, '..', 'download-engine', 'crates', 'orig-daemon', 'src', 'routes.rs')
const DIALOG = path.join(ROOT, 'src', 'domains', 'download', 'AddDownloadDialog.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  const uninstallBlock = s.settings.match(/const uninstallLocalPlugin[\s\S]{0,1400}?\n  \}/)?.[0] || ''
  const importBlock = s.settings.match(/const importLocalPlugin[\s\S]{0,1800}?\n  \}/)?.[0] || ''
  ok('S1 卸载后重读 catalog', /loadCatalog\(\)/.test(uninstallBlock), uninstallBlock.slice(-160))
  ok('S2 本地安装后同样重读 catalog', /loadCatalog\(\)/.test(importBlock))
  ok('S3 后端卸载广播配置变更', /notify_config_changed\("plugin_uninstall"\)/.test(s.routes))
  ok('S4 下载弹窗直出内置来源', /data-testid="add-dialog-cdn-builtin-source"/.test(s.dialog))
  ok('S5 内置来源仅在无插件源时出现', /sources\.every\(\(s\) => s\.from !== 'plugin'\)/.test(s.dialog))
  ok('S6 中英 i18n 齐备', /"download\.addDialog\.cdnBuiltinSource"/.test(s.zh) && /"download\.addDialog\.cdnBuiltinSource"/.test(s.en))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    const remote = await fetch(`${DAEMON}/api/plugins/catalog`).then((r) => r.json()).catch(() => ({}))
    const cdn = (remote.items || []).find((x) => x.id === 'cdn-accel')
    ok('R0 后端真源：cdn-accel 已卸载', Boolean(cdn) && cdn.installed === false, JSON.stringify(cdn))

    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1600 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tabs"], [data-tab="plugins"]'), { timeout: 20000 }).catch(() => {})
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-tab-plugins"]') || document.querySelector('[data-tab="plugins"]')
      if (el) el.click()
    })
    await sleep(900)
    const card = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="catalog-install-cdn-accel"]')
      return el ? { text: (el.textContent || '').trim(), disabled: el.disabled } : null
    })
    ok('R1 已卸载插件的目录卡恢复可重装', Boolean(card) && card.disabled === false && /安装/.test(card.text) && !/已安装/.test(card.text), JSON.stringify(card))

    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="context-new-download"]'), { timeout: 20000 }).catch(() => {})
    await page.evaluate(() => document.querySelector('[data-testid="context-new-download"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="add-dialog-cdn-accel"]'), { timeout: 20000 })
    await sleep(500)
    const src = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="add-dialog-cdn-builtin-source"]')
      return el ? (el.textContent || '').trim() : null
    })
    ok('R2 下载弹窗直出内置来源说明', Boolean(src) && /内置/.test(src), String(src))

    const errs = [
      ...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools|cannot be a descendant|cannot contain a nested|api\/tg\/avatar/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    ok('R3 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutants = [
    ['卸载不重读 catalog', { ...s, settings: s.settings.replace('      loadCatalog()\n    } catch (e) {\n      setLocalImportErr', '    } catch (e) {\n      setLocalImportErr') }],
    ['后端不广播', { ...s, routes: s.routes.replace('st.notify_config_changed("plugin_uninstall");', '') }],
    ['下载弹窗不标注来源', { ...s, dialog: s.dialog.replace('data-testid="add-dialog-cdn-builtin-source"', '') }],
    ['英文 i18n 缺失', { ...s, en: s.en.replace(/"download\.addDialog\.cdnBuiltinSource": "[^"]*",\n/, '') }],
  ]
  let all = true
  for (const [name, m] of mutants) {
    const before = fails.length
    staticChecks(m)
    const red = fails.length > before
    ok(`TEETH ${name}`, red)
    all = all && red
  }
  return all
}

async function main() {
  const s = {
    settings: read(SETTINGS), routes: read(ROUTES), dialog: read(DIALOG),
    zh: read(ZH), en: read(EN),
  }
  console.log('[S] 静态判据')
  staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
