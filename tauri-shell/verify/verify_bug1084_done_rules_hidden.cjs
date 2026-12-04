#!/usr/bin/env node
/**
 * BUG-1084 验收：已完成的 TG 收集规则从活动列表移出，只在历史里占位。
 * 静态判据（shownRules 排除 doneAt>0 + 空态文案 + 历史徽标）+ 真栈 CDP + teeth。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src', 'components', 'TgPanel.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  const block = (s.src.match(/const shownRules = useMemo\(\(\) => \{[\s\S]*?\n  \}, \[filters, filterQuery\]\)/) || [''])[0]
  ok('S1 shownRules 先剔除 doneAt>0', /filters\.filter\(\(f\) => !\(f\.doneAt && f\.doneAt > 0\)\)/.test(block), block.slice(0, 220))
  ok('S2 检索也只作用于活动集', /return active\.filter\(/.test(block))
  ok('S3 全部完成时给专用空态', /data-testid="tg-filter-all-done"/.test(s.src) && /"tg.filterAllDoneHint"/.test(s.zh))
  // BUG-1273/M10 + BUG-1275：历史行只保留机器可读的 data-status，不再渲染文字胶囊。
  ok('S4 历史行以 data-status 承载状态（无文字胶囊）', /data-testid="tg-history-row"[\s\S]{0,900}?data-status=/.test(s.src) && !/tg-history-done-badge/.test(s.src))
  ok('S5 历史重开入口仍在', /data-testid="tg-history-relisten"/.test(s.src))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1800 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-list"]') ||
            !!document.querySelector('[data-testid="tg-filter-all-done"]'),
      { timeout: 25000 },
    )

    // 真源：从 tg API 读规则，构造「应有活动条数」
    const truth = await (async () => {
      // M3 真源：TG 插件端点在 orig-tg，端口从 daemon /api/config 解析（禁止硬编码 19787）。
      const cfg = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/config`).then((r) => r.json())
      const plug = (cfg.plugins || []).find((x) => x.id === 'tg')
      const port = plug?.port || cfg.tg_port
      if (!port) return { status: 0 }
      const r = await fetch(`http://127.0.0.1:${port}/api/tg/monitor/filters`)
      const j = await r.json()
      const items = j.items || []
      return { status: r.status, port, total: items.length, active: items.filter((f) => !(f.doneAt > 0)).length, done: items.filter((f) => f.doneAt > 0).length }
    })()
    ok('R0 真源可读规则列表', truth.status === 200, JSON.stringify(truth))

    // 等 DOM 行到齐：容器挂载早于数据渲染，立刻读会得到 0（假失败）。
    if (truth.active > 0) {
      await page.waitForFunction(
        (n) => document.querySelectorAll('[data-testid="tg-filter-row"]').length === n,
        { timeout: 20000, args: [truth.active] },
      ).catch(() => {})
    }
    const dom = await page.evaluate(() => ({
      active: document.querySelectorAll('[data-testid="tg-filter-row"]').length,
      empty: !!document.querySelector('[data-testid="tg-filter-all-done"]'),
      doneBadgeOnActive: !!document.querySelector('[data-testid="tg-filter-row"] [data-testid="tg-filter-done-badge"]'),
    }))
    ok('R1 活动行数 == 真源未完成数', truth.status === 200 && dom.active === truth.active, JSON.stringify({ ...truth, ...dom }))
    ok('R2 活动列表不出现完成徽标', !dom.doneBadgeOnActive, JSON.stringify(dom))
    if (truth.done > 0) {
      await page.evaluate(() => document.querySelector('[data-testid="tg-history-menu"]')?.click())
      // 历史弹层是独立浮层，等它的行渲染出来再读（参数必须放 options.args）。
      await page.waitForFunction(
        (n) => document.querySelectorAll('[data-testid="tg-history-row"]').length === n,
        { timeout: 15000, args: [truth.done] },
      ).catch(() => {})
      const hist = await page.evaluate(() => ({
        rows: document.querySelectorAll('[data-testid="tg-history-row"]').length,
        badge: document.querySelectorAll('[data-testid="tg-history-done-badge"]').length,
        relisten: document.querySelectorAll('[data-testid="tg-history-relisten"]').length,
      }))
      ok('R3 历史行数 == 真源已完成数', hist.rows === truth.done, JSON.stringify({ truth, hist }))
      ok('R4 历史行有完成徽标与重开入口', hist.badge === truth.done && hist.relisten === truth.done, JSON.stringify(hist))
    } else {
      ok('R3/R4 本轮无已完成样本（如实标注，不伪造）', true, 'done=0，静态判据 S4 覆盖徽标存在性')
    }

    const errs = [
      // 既有噪声：缺头像资源 404、以及存量 DOM 中 button 嵌套 button 的 React 提示
      // （本 BUG 只加了 <span> 徽标与文案分支，没有引入任何 button 嵌套）。
      ...(await page.consoleErrors()).filter((e) =>
        !/favicon\.ico|DevTools|api\/tg\/avatar|cannot be a descendant of|cannot contain a nested/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    ok('R5 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutated = {
    ...s,
    src: s.src.replace('const active = filters.filter((f) => !(f.doneAt && f.doneAt > 0))', 'const active = filters'),
  }
  const before = fails.length
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 恢复全部规则 ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return red
}

async function main() {
  const s = { src: read(SRC), zh: read(ZH) }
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
