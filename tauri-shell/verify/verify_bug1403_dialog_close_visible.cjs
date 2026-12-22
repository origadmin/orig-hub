#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1403）：DialogShell 关闭按钮必须可见并定位在模态右上角。
 *
 * 用户 2026-12-23 原话：「弹窗的关闭按钮呢? 怎么关闭? 基础流程都没做好.」。
 * 根因：BUG-1389 加的 `.btn-hit{position:relative}` 在构建 CSS 中位于
 * `.absolute{position:absolute}` 之后，覆盖了 CLOSE_BTN 的 absolute 锚点，
 * ✕ 退化成面板前的流内元素，被挤到左上角外侧。
 *
 * ## 判据
 *   S1 源码 .btn-hit 不覆盖 absolute/fixed/sticky 定位类
 *   S2 CLOSE_BTN 保留 absolute right-3 top-3 z-30 与 btn-hit 命中扩展，关闭契约不退化
 *   T1–T3 牙齿：源码回退无条件 .btn-hit / 关闭按钮去 absolute / 去 btn-hit 必红
 *
 * ## 真栈（--live，读本仓构建 CSS 装 DialogShell fixture，量 computed 几何）
 *   L1 关闭按钮 computed position=absolute
 *   L2 关闭按钮落在模态面板右上角（不越界、不被挤出面板）
 *   L3 关闭按钮 ::after 命中区 ≥36×36，普通共享 Button 仍为 relative 命中扩展
 *   L4 CSS 层牙齿：注入无条件 .btn-hit{position:relative} 必量出 position=relative 且脱离右上角
 *
 * 用法：node tauri-shell/verify/verify_bug1403_dialog_close_visible.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const STYLES_REL = 'tauri-shell/src/styles.css'
const DIALOG_REL = 'tauri-shell/src/components/ui/dialog.tsx'
const ASSET_DIR = path.join(ROOT, 'tauri-shell/dist/assets')

const styles = read(STYLES_REL)
const dialog = read(DIALOG_REL)
const EXCLUDE = /:not\(\.(?:absolute|fixed|sticky)\)/

function btnHitRule(src) {
  const rules = [...src.matchAll(/^\.btn-hit(?!::)[^{]*\{[^}]*\}/gm)]
    .filter((m) => m[0].includes('position:'))
  return rules.length ? rules[0][0] : ''
}
function closeBtnClass(src) {
  return (src.match(/const CLOSE_BTN =\s*\n?\s*'([^']*)'/) || ['', ''])[1]
}
function evaluate(s, d) {
  const rule = btnHitRule(s)
  const sel = rule.split('{')[0]
  const s1 = Boolean(rule) && (rule.includes('position:') ? EXCLUDE.test(sel) : true)
  const cb = closeBtnClass(d)
  const s2 = ['absolute', 'right-3', 'top-3', 'z-30', 'btn-hit'].every((k) => cb.includes(k))
    && d.includes('onClick={onClose}') && d.includes('data-testid={closeTestId}')
    && d.includes("addEventListener('keydown'")
  return { s1, s2, cb, rule }
}

let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const main = evaluate(styles, dialog)
check('S1 源码 .btn-hit 不覆盖 absolute/fixed/sticky 定位', main.s1, main.rule)
check('S2 CLOSE_BTN 右上角锚点与关闭契约保留', main.s2, main.cb)

if (process.argv.includes('--teeth')) {
  const oldRule = '.btn-hit {\n  position: relative;\n}'
  check('牙齿 T1 源码回退无条件 .btn-hit 必红', !evaluate(oldRule, dialog).s1)
  check('牙齿 T2 关闭按钮去掉 absolute 必红',
    !evaluate(styles, dialog.replace('absolute right-3 top-3 z-30', 'right-3 top-3 z-30')).s2)
  check('牙齿 T3 关闭按钮去掉 btn-hit 命中扩展必红',
    !evaluate(styles, dialog.replace(main.cb, main.cb.replace('btn-hit ', ''))).s2)
}

console.log(`\n${pass} passed, ${fail} failed`)

function builtCss() {
  const files = fs.readdirSync(ASSET_DIR).filter((f) => /^styles-.*\.css$/.test(f))
    .map((f) => ({ f, m: fs.statSync(path.join(ASSET_DIR, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m)
  if (!files.length) throw new Error('no built styles-*.css; run `npm run build` in tauri-shell')
  return { name: files[0].f, css: fs.readFileSync(path.join(ASSET_DIR, files[0].f), 'utf8') }
}

async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const { name, css } = builtCss()
  const cb = closeBtnClass(dialog)
  const fixtureHtml = (extraCss) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}\n${extraCss}</style></head><body style="margin:0">
<div id="root"><div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" data-testid="item-detail-overlay">
  <div class="relative w-full max-w-lg">
    <button type="button" class="${cb}" data-testid="dialog-close" aria-label="关闭"><svg class="h-4 w-4" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2"/></svg></button>
    <div class="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg" data-testid="item-detail-dialog" role="dialog">
      <div class="shrink-0 border-b border-border-subtle px-4 py-3 pr-12"><h2 class="truncate text-base font-semibold">f0c2577f174aca3fcba19b52c311062f--100445769759...</h2></div>
      <div class="min-h-0 flex-1 overflow-y-auto p-4"><button class="btn-hit inline-flex h-8 items-center px-3" data-testid="sample-btn">普通按钮</button></div>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-3"><button>打开</button><button>打开目录</button><button>删除</button></div>
    </div>
  </div>
</div></div></body></html>`

  const measure = async (page, tag, extraCss) => {
    const f = path.join(ROOT, '.workbuddy-ai', `dialog-close-fixture-${tag}.html`)
    fs.writeFileSync(f, fixtureHtml(extraCss), 'utf8')
    await page.goto('file:///' + f.replace(/\\/g, '/'), { waitUntil: 'domcontentloaded', settleMs: 300, waitForRoot: false })
    return page.evaluate(() => {
      const btn = document.querySelector('[data-testid="dialog-close"]')
      const panel = document.querySelector('[data-testid="item-detail-dialog"]')
      const sample = document.querySelector('[data-testid="sample-btn"]')
      const br = btn.getBoundingClientRect(), pr = panel.getBoundingClientRect()
      const bcs = getComputedStyle(btn), after = getComputedStyle(btn, '::after')
      return {
        position: bcs.position,
        insideTopRight: br.right <= pr.right + 1 && br.left >= pr.right - 48
          && br.top >= pr.top - 1 && br.bottom <= pr.top + 48,
        afterW: parseFloat(after.width) || 0,
        afterH: parseFloat(after.height) || 0,
        samplePosition: getComputedStyle(sample).position,
        btn: { x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height) },
        panel: { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height) },
      }
    })
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1120, height: 700 })
    const geo = await measure(page, 'fixed', '')
    const l1 = geo.position === 'absolute'
    console.log(`${l1 ? 'PASS' : 'FAIL'} L1 关闭按钮 computed position=absolute — ${JSON.stringify(geo)} (css=${name})`)
    const l2 = geo.insideTopRight
    console.log(`${l2 ? 'PASS' : 'FAIL'} L2 关闭按钮落在模态右上角 — ${JSON.stringify(geo)}`)
    const l3 = geo.afterW >= 36 && geo.afterH >= 36 && geo.samplePosition === 'relative'
    console.log(`${l3 ? 'PASS' : 'FAIL'} L3 命中区 ≥36px 且普通 Button 仍 relative — ${JSON.stringify(geo)}`)
    // CSS 层牙齿：注入无条件 .btn-hit{position:relative}，必须量出脱离右上角
    const bad = await measure(page, 'bad', '.btn-hit{position:relative}')
    const l4 = bad.position === 'relative' && !bad.insideTopRight
    console.log(`${l4 ? 'PASS' : 'FAIL'} L4 CSS 层牙齿：无条件 .btn-hit 必量出按钮脱离右上角 — ${JSON.stringify(bad)}`)
    return [l1, l2, l3, l4].filter((x) => !x).length
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live()
    .then((lf) => { process.exitCode = (fail + lf) > 0 ? 1 : 0 })
    .catch((e) => { console.error('LIVE ERROR', e); process.exitCode = 1 })
} else {
  process.exitCode = fail > 0 ? 1 : 0
}
