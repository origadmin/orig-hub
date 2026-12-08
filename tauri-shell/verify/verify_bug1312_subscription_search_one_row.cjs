#!/usr/bin/env node
'use strict'
/**
 * BUG-1312：订阅频道搜索区「频道」标签与输入框必须同一行。
 * 静态锚 + 真栈 CDP 视口相对几何 + 截图；--teeth 注入旧两行布局必红。
 * Run: node tauri-shell/verify/verify_bug1312_subscription_search_one_row.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../../verify_shots/bug1312')
const TEETH = process.argv.includes('--teeth')
fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 只返回分组搜索块；旧实现 = 标签 mb-1 block + 容器非 flex 两行。 */
function block(src) {
  const scope = src.indexOf('data-testid="tg-group-search-scope"')
  const a = src.lastIndexOf('<div ', scope)
  const anchor = src.indexOf('ClearableInput', scope)
  const b = src.indexOf('</div>', anchor)
  return a >= 0 && anchor > a && b > a ? src.slice(a, b) : ''
}
function oneRow(fragment) {
  const scope = fragment.match(/<span[^>]*data-testid="tg-group-search-scope"[^>]*>/)?.[0] ?? ''
  const input = fragment.match(/containerClassName="[^"]*"/)?.[0] ?? ''
  const outer = fragment.match(/<div className="[^"]*">/)?.[0] ?? ''
  if (!scope || !input || !outer) return false
  if (/mb-1|block/.test(scope)) return false
  if (!/shrink-0/.test(scope)) return false
  if (!/\bflex\b/.test(outer) || !/items-center/.test(outer)) return false
  if (!/flex-1/.test(input)) return false
  return true
}
function staticChecks() {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/TgPanel.tsx'), 'utf8')
  const frag = block(src)
  check('S1 分组搜索区源码锚存在', !!frag, `len=${frag.length}`)
  check('S2 标签与输入框同一行（无 mb-1 block，容器 flex items-center，输入框 flex-1）',
    oneRow(frag), frag.slice(0, 240).replace(/\s+/g, ' '))
  return src
}

async function liveChecks() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-group-row"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-group-row"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-group-search-scope"]'), { timeout: 20000 })
    await sleep(400)
    const m = await page.evaluate(() => {
      const scope = document.querySelector('[data-testid="tg-group-search-scope"]')
      const input = document.querySelector('input[placeholder="搜索频道标题或用户名"], [data-testid="tg-group-search-clear"]')
        ?.parentElement?.querySelector('input[type=search]')
      const row = scope?.parentElement
      const rect = (el) => { const r = el?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, cy: r.y + r.height / 2 } : null }
      return { scope: rect(scope), input: rect(input), row: rect(row), text: (scope?.textContent || '').trim() }
    })
    check('R1 真栈进入分组模式且标签文案为「频道」', m.text === '频道', JSON.stringify(m.text))
    check('R2 标签与搜索框视口相对中心 Y 差 ≤8px',
      !!m.scope && !!m.input && Math.abs(m.scope.cy - m.input.cy) <= 8, JSON.stringify(m))
    check('R3 搜索区容器为单行（高 ≤44px）', !!m.row && m.row.h <= 44, JSON.stringify(m.row))
    await page.screenshot(path.join(OUT, 'subscription-search-one-row.png'))
  } finally {
    await browser.close()
  }
}

async function main() {
  staticChecks()
  if (TEETH) {
    // 反向证伪：在内存里把单行布局装回两行，S2 谓词必须红（零文件写入）。
    const frag = block(fs.readFileSync(path.join(ROOT, 'src/components/TgPanel.tsx'), 'utf8'))
    const oldScope = '<span className="mb-1 block text-[12px] text-muted" data-testid="tg-group-search-scope">'
    const oldOuter = '<div className="border-b border-border-subtle/60 px-3 pb-2 pt-2">'
    const mutant = frag
      .replace(/<span[^>]*data-testid="tg-group-search-scope"[^>]*>/, oldScope)
      .replace(/<div className="[^"]*">/, oldOuter)
      .replace(/containerClassName="[^"]*"/, 'containerClassName="relative"')
    check('T1 反向突变后 S2 谓词必红', !oneRow(mutant), mutant.slice(0, 200).replace(/\s+/g, ' '))
    check('T2 未突变源码 S2 谓词复绿', oneRow(frag))
    console.log(`RESULT ${pass}/${pass + fail}`)
    if (fail) process.exitCode = 1
    return
  }
  await liveChecks()
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error('FATAL', e); process.exitCode = 1 })
