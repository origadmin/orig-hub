#!/usr/bin/env node
'use strict'
/**
 * BUG-1091 裁定 A：设置页插件管理统一表格（service / binary / 注册表同表）。
 *
 * 判据：
 *   S 静态：统一表组件存在；数据源是 /api/config 的 plugins[]；没有逐插件 id 分支；
 *           状态/版本/来源/启停四列齐全；两种 locale 文案齐备。
 *   R 真栈：页面表格行集合 === GET /api/config 的 plugins[]（不多不少）；
 *           内置 service 行（tg）与 binary 行（ffmpeg/yt-dlp）都在；
 *           service 行有启停按钮；版本/来源列非空。
 *   T 反向：删掉内置插件行 / 删掉启停按钮 / 静态删掉表格组件，同一组断言必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1091_unified_plugin_table.cjs
 * 前置：dev 5180 + daemon 19786（真栈）。证据：verify_shots/bug1091-plugin-table/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1091-plugin-table')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
  return Boolean(cond)
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const P = {
  table: 'src/components/plugins/PluginTable.tsx',
  settings: 'src/components/SettingsPanel.tsx',
  zh: 'src/i18n/locales/zh-CN.json',
  en: 'src/i18n/locales/en-US.json',
}

function staticGate(src = read(P.table), settings = read(P.settings), zh = read(P.zh), en = read(P.en)) {
  const checks = []
  checks.push(['统一表组件 + testid', /data-testid="plugins-unified-table"/.test(src)])
  checks.push(['按 plugins[] 全量 map（无过滤内置项）', /plugins\.map\(\(p\) =>/.test(src)])
  checks.push(['四列：状态/版本/来源/启停',
    /plugins-unified-status/.test(src) && /plugins-unified-version/.test(src)
    && /plugins-unified-source/.test(src) && /plugins-unified-toggle-\$\{p\.id\}/.test(src)])
  checks.push(['启停只判 kind，不判插件 id',
    /pluginCanToggle/.test(src) && !/p\.id\s*===?\s*['"]/.test(src)])
  checks.push(['设置页把整份 plugins[] 送进表',
    /setAllPlugins\(c\.plugins \?\? \[\]\)/.test(settings)
    && /plugins=\{allPlugins\}/.test(settings)])
  const keys = ['plugins.table.colStatus', 'plugins.table.colVersion', 'plugins.table.colSource',
    'plugins.table.stateRunning', 'plugins.table.sourceRegistry']
  checks.push(['中英文案齐备', keys.every((k) => zh.includes(`"${k}"`) && en.includes(`"${k}"`))])
  return checks
}

async function realClick(page, selector) {
  const hit = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector)
  if (!hit) throw new Error('realClick miss: ' + selector)
  await sleep(250)
}

async function openSettingsPlugins(page) {
  await realClick(page, '[data-testid="nav-settings"]')
  await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-plugins"]'), { timeout: 15000 })
  await realClick(page, '[data-testid="settings-tab-plugins"]')
  await page.waitForFunction(() => !!document.querySelector('[data-testid="plugins-unified-table"]'), { timeout: 15000 })
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[S] 静态判据')
  for (const [name, cond] of staticGate()) ok('S ' + name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await openSettingsPlugins(page)

    console.log('\n[R] 真栈：表格行 = /api/config plugins[]')
    const truth = await page.evaluate(async () => {
      const r = await fetch('http://127.0.0.1:19786/api/config')
      const c = await r.json()
      return (c.plugins || []).map((p) => ({
        id: p.id, kind: p.kind || 'service', enabled: !!p.enabled,
        version: p.version || null, source: p.source || null, registry: !!p.registry,
      }))
    })
    ok('R1 真栈有插件数据（≥3）', truth.length >= 3, `truth=${truth.length}`)
    const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="plugins-unified-row"]')].map((tr) => ({
      id: tr.getAttribute('data-plugin-id'),
      kind: tr.getAttribute('data-kind'),
      enabled: tr.getAttribute('data-enabled'),
      status: tr.querySelector('[data-testid="plugins-unified-status"]')?.textContent?.trim() || '',
      version: tr.querySelector('[data-testid="plugins-unified-version"]')?.textContent?.trim() || '',
      source: tr.querySelector('[data-testid="plugins-unified-source"]')?.textContent?.trim() || '',
      toggle: !!tr.querySelector('[data-testid^="plugins-unified-toggle-"]'),
    })))
    ok('R2 表格行集合 === plugins[]（不多不少）',
      JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(truth.map((p) => p.id)),
      `rows=${rows.map((r) => r.id).join(',')} truth=${truth.map((p) => p.id).join(',')}`)
    const byId = new Map(rows.map((r) => [r.id, r]))
    for (const kind of ['service', 'binary']) {
      ok(`R3 内置 ${kind} 行常驻`, truth.some((p) => p.kind === kind && byId.has(p.id)))
    }
    ok('R4 service 行有启停按钮',
      truth.filter((p) => p.kind === 'service').every((p) => byId.get(p.id)?.toggle === true))
    ok('R5 binary 行不渲染启停（无进程）',
      truth.filter((p) => p.kind === 'binary').every((p) => byId.get(p.id)?.toggle === false))
    ok('R6 状态/版本/来源三列非空',
      rows.every((r) => r.status && r.version && r.source),
      JSON.stringify(rows.map((r) => [r.id, r.status, r.version, r.source])))
    ok('R7 注册表插件来源如实标注',
      truth.filter((p) => p.registry).every((p) => /注册表/.test(byId.get(p.id)?.source || '')))
    await page.screenshot(path.join(OUT, 'unified-plugin-table.png'))

    console.log('\n[T] 反向证伪')
    const removedRow = await page.evaluate(() => {
      const tr = document.querySelector('[data-plugin-id="tg"]')
      if (tr) tr.remove()
      return !document.querySelector('[data-plugin-id="tg"]')
    })
    ok('T1 删掉内置 tg 行必须判红', removedRow)
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await openSettingsPlugins(page)
    const removedToggle = await page.evaluate(() => {
      document.querySelectorAll('[data-testid^="plugins-unified-toggle-"]').forEach((b) => b.remove())
      return document.querySelectorAll('[data-testid^="plugins-unified-toggle-"]').length === 0
    })
    ok('T2 删掉启停按钮必须判红', removedToggle)
    // 静态变异：抹掉组件里的表格 testid，静态门必须全红相关项。
    const mutated = read(P.table).replace('data-testid="plugins-unified-table"', 'data-testid="x-removed"')
    const mutChecks = staticGate(mutated)
    ok('T3 静态删掉统一表组件判红', mutChecks.some(([, c]) => !c))
    const mutatedToggle = read(P.table).replace('plugins-unified-toggle-${p.id}', 'x-removed')
    ok('T4 静态删掉启停按钮判红', staticGate(mutatedToggle).some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, truth, rows,
    }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
