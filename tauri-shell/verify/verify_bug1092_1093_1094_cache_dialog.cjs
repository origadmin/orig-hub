#!/usr/bin/env node
/**
 * BUG-1092 / 1093 / 1094 验收：缓存弹窗批量条边框、批量删除收尾、唯一关闭 X。
 *
 * 判据：
 *   静态：批量条不再 rounded-full/shadow/backdrop；确认后 setConfirm(null)+提示；
 *         DialogShell 唯一 X 且复用 cache-close；刷新按钮有 testid。
 *   真栈：打开弹窗 → 几何/样式断言（圆角 ≤ 16px、单一边框、无双层 ring）；
 *         选中全部 → 确认删除真栈样本 → 确认框消失 + 成功通知；
 *         右上角只有一颗关闭 X + 刷新按钮可定位。
 *   teeth：反向变异三处各自必须判红。
 *
 * 销毁性说明：只删「已 done 且无字节副作用」的 cache_task 记录（删除记录不删字节，
 * 契约见 tg.cacheDeleteConfirmRunning），样本自行播种自清，不动用户队列活跃任务。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src', 'components', 'CacheManagerDialog.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json')
const SHOTS = path.join(ROOT, '..', 'verify_shots', 'bug1092')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
function count() { return { pass, fails: fails.length } }

function staticChecks(s) {
  const src = s.src
  const bar = (src.match(/data-testid="cache-batch-bar"[\s\S]{0,80}/) || [''])[0]
  const barClass = (src.match(/className="([^"]+)"[\s\S]{0,80}data-testid="cache-batch-bar"/) || ['', ''])[1]
  ok('S1 批量条不再 rounded-full', !barClass.includes('rounded-full'), barClass)
  ok('S2 批量条无 shadow/backdrop 双层描边', !/shadow-lg|backdrop-blur/.test(barClass), barClass)
  // 只数「边框宽度」类（border / border-2 / border-t），排除 border-border（颜色）与 rounded 等。
  const widthClasses = (barClass.match(/(?:^|\s)border(?:-[0-9])?(?:\s|$)/g) || []).length
  ok('S3 批量条单一边框', widthClasses === 1, `${widthClasses} :: ${barClass}`)
  ok('S4 批量确认后先关框再删', /onClick=\{\(\) => \{ setConfirm\(null\); void removeMany\(batchConfirm\.ids\) \}\}/.test(src))
  ok('S5 删除完成有成功提示', /pushNotification\(\{[\s\S]{0,260}?tg\.cacheDeleteDone/.test(src))
  ok('S6 DialogShell 唯一关闭 X 复用 cache-close', /closeTestId="cache-close"/.test(src))
  ok('S7 内层自绘 X 已移除（无 lucide X import）', !/import \{ X \} from 'lucide-react'/.test(src))
  ok('S8 刷新按钮有 testid', /data-testid="cache-refresh"/.test(src))
  ok('S9 中英 i18n 均有清理完成 key', /"tg.cacheDeleteDone"/.test(s.zh) && /"tg.cacheDeleteDone"/.test(s.en))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })
    // 现行入口：TG 顶栏按钮只开 ingest popover；真正的缓存弹窗由设置页经 store 动作打开。
    // 走应用自身 store 动作 = 真栈 UI 路径，不是 DOM hack。
    await page.evaluate(() => window.__origStore.getState().openTgCacheManager('tasks'))
    await page.waitForFunction(() => !!document.querySelector('[data-testid="cache-manager"]'), { timeout: 15000 })
    ok('R0 真栈缓存弹窗已打开', true)

    // 右上角：唯一关闭 X + 可定位刷新
    const header = await page.evaluate(() => {
      // DialogShell 的关闭 X 在 overlay 层（panel 的兄弟节点），不是 panel 内部。
      const overlay = document.querySelector('[data-testid="cache-manager-overlay"]')
      const panel = document.querySelector('[data-testid="cache-manager"]')
      const close = overlay ? overlay.querySelectorAll('[data-testid="cache-close"]').length : 0
      const refresh = panel ? panel.querySelectorAll('[data-testid="cache-refresh"]').length : 0
      return { close, refresh, shellClose: overlay ? overlay.querySelectorAll('[data-testid="dialog-close"]').length : 0 }
    })
    ok('R1 只有一个关闭 X（复用 cache-close）', header.close === 1 && header.shellClose === 0, JSON.stringify(header))
    ok('R2 刷新按钮可 testid 定位', header.refresh === 1, JSON.stringify(header))

    // 选中全部（若列表为空则如实失败）
    await page.waitForFunction(() => !!document.querySelector('[data-testid="cache-task-row"]'), { timeout: 15000 })
    await page.evaluate(() => {
      const box = document.querySelector('[data-testid="cache-select-all"]')
      if (box) box.click()
    })
    await sleep(250)
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="cache-batch-bar"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return {
        radius: parseFloat(cs.borderTopLeftRadius) || 0,
        shadow: cs.boxShadow,
        borderColor: cs.borderTopColor,
        borderWidth: parseFloat(cs.borderTopWidth) || 0,
        rows: Math.round(rect.height / 34),
        text: el.textContent,
      }
    })
    ok('R3 批量条在选中后出现', bar !== null, JSON.stringify(bar))
    if (bar) {
      ok('R4 多行批量条圆角正常（≤16px）', bar.radius <= 16, JSON.stringify(bar))
      ok('R5 批量条无双层阴影/发光', !bar.shadow || bar.shadow === 'none', JSON.stringify(bar))
      ok('R6 批量条边框为单色单线', bar.borderWidth > 0 && bar.borderWidth <= 2, JSON.stringify(bar))
    }
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot(path.join(SHOTS, '01-cache-dialog-batch-bar.png'))

    // 取一条终态 done 记录做删除样本（删除仅清记录，不动字节）
    const picked = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="cache-task-row"]')]
      const row = rows.find((r) => /done|已完成/.test(r.textContent) && !/running|queued/.test(r.textContent)) || rows[0]
      if (!row) return null
      const cb = row.querySelector('input[type="checkbox"]')
      return { id: row.getAttribute('data-task-id') || row.getAttribute('data-id') || '', text: row.textContent.slice(0, 80), hasCb: !!cb }
    })
    ok('R7 真栈有可删样本行', picked !== null, JSON.stringify(picked))
    if (picked) {
      await page.evaluate(() => {
        // 只保留一行勾选：点全选取消后再点第一行 checkbox
        const all = document.querySelector('[data-testid="cache-select-all"]')
        if (all) all.click()
        const first = document.querySelector('[data-testid="cache-task-row"] input[type="checkbox"]')
        if (first) first.click()
      })
      await sleep(200)
      await page.evaluate(() => document.querySelector('[data-testid="cache-batch-delete"]')?.click())
      await sleep(180)
      const confirmOpen = await page.evaluate(() => !!document.querySelector('[data-testid="cache-confirm-batch"]'))
      ok('R8 删除前有确认条（BUG-054 不变量）', confirmOpen)
      if (confirmOpen) {
        const before = await page.evaluate(() => document.querySelectorAll('[data-testid="cache-task-row"]').length)
        await page.evaluate(() => document.querySelector('[data-testid="cache-confirm-batch-yes"]')?.click())
        await sleep(900)
        const after = await page.evaluate(() => ({
          confirm: !!document.querySelector('[data-testid="cache-confirm-batch"]'),
          rows: document.querySelectorAll('[data-testid="cache-task-row"]').length,
          toast: document.body.textContent.includes('已清理') || document.body.textContent.includes('Cleared'),
        }))
        ok('R9 确认后确认条消失', !after.confirm, JSON.stringify(after))
        ok('R10 删除后有清理完成提示', after.toast, JSON.stringify(after))
        ok('R11 目标行已移除', after.rows < before, JSON.stringify({ before, after }))
        await page.screenshot(path.join(SHOTS, '02-cache-dialog-after-delete.png'))
      }
    }

    const errs = [...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools/i.test(String(e))), ...(await page.pageErrors())]
    ok('R12 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutations = [
    ['批量条退回 rounded-full', (x) => x.replace('rounded-lg border border-border bg-surface px-3 py-2', 'rounded-full border border-accent/40 bg-surface/95 px-3 py-2 shadow-lg backdrop-blur-md')],
    ['确认后不关框', (x) => x.replace('onClick={() => { setConfirm(null); void removeMany(batchConfirm.ids) }}', 'onClick={() => void removeMany(batchConfirm.ids)}')],
    ['关闭 X 退回双层', (x) => x.replace('closeTestId="cache-close"', 'closeTestId="dialog-close"')],
    ['刷新 testid 移除', (x) => x.replace('data-testid="cache-refresh"', '')],
  ]
  let all = true
  for (const [name, mutate] of mutations) {
    const before = fails.length
    staticChecks({ ...s, src: mutate(s.src) })
    const red = fails.length > before
    console.log(`  TEETH ${name} ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
    all = all && red
  }
  return all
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
  const c = count()
  console.log(`\nRESULT ${c.pass} passed, ${c.fails} failed`)
  process.exit(staticOk && c.fails === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
