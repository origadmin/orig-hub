#!/usr/bin/env node
'use strict'
/**
 * BUG-1141 —— 插件卡片墙几何与无限滚动哨兵的**真浏览器 A/B 验收**。
 *
 * 静态字符串断言只能证明「代码写了 gridAutoRows」，证明不了「卡片没有变成细条」。
 * 本脚本用**发布产物里的真实 CSS** 构造 100 张卡的 1200×780 页面，跑两种结构：
 *   - old：无 grid-auto-rows + 哨兵在外壳末尾（BUG-1141 复现态，必须 FAIL）
 *   - fixed：grid-auto-rows:max-content + 哨兵在滚动 grid 内（必须为高卡 + 真触底）
 *
 * 牙齿：old 变体必须真的压成细条；若 old 也变成高卡，说明探针失效，整条判红。
 * 依赖零 npm 包：复用 tauri-shell/verify/lib/cdp.cjs（Node 内置 WebSocket）。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const cdp = require('../tauri-shell/verify/lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const CSS_DIR = path.join(ROOT, 'tauri-shell/dist/assets')
const VIEW_W = 1200
const VIEW_H = 780
const CARD_COUNT = 100

function builtCss() {
  const css = fs.readdirSync(CSS_DIR).filter((f) => /^styles-.*\.css$/.test(f)).sort()
  if (!css.length) throw new Error('no built styles-*.css; run release build first')
  return path.join(CSS_DIR, css[css.length - 1])
}

function pageUrl(cssPath, fixed) {
  const cards = Array.from({ length: CARD_COUNT }, (_, i) => `
    <div class="flex min-w-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-surface-2/40">
      <div class="relative h-[220px] w-full shrink-0 overflow-hidden bg-surface-2">
        <div class="flex h-full items-center justify-center text-2xl text-fg-soft">&#9635;</div>
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-1 p-2">
        <div class="truncate text-xs font-medium text-fg-strong">title ${i}</div>
        <div class="mt-auto flex gap-1">
          <button class="rounded border px-2 py-1 text-[11px]">play</button>
          <button class="rounded border px-2 py-1 text-[11px]">ingest</button>
        </div>
      </div>
    </div>`).join('')
  const sentinel = '<div id="sentinel" class="h-px w-full shrink-0" style="grid-column:1 / -1"></div>'
  const grid = cards + (fixed ? sentinel : '')
  const tail = fixed ? '' : sentinel
  const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="file:///${cssPath.replace(/\\/g, '/')}">
<style>html,body{height:100%;margin:0}</style></head><body>
<div class="flex min-h-0 flex-1 flex-col gap-3" style="height:${VIEW_H}px;padding:12px">
  <div id="grid" class="grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-auto sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
       style="${fixed ? 'grid-auto-rows:max-content;' : ''}">${grid}</div>
  <div class="flex shrink-0 items-center justify-between"><span class="text-[11px]">status</span></div>
  ${tail}
</div></body></html>`
  const file = path.join(os.tmpdir(), `orighub-card-${fixed ? 'fixed' : 'old'}-${process.pid}.html`)
  fs.writeFileSync(file, html)
  return `file:///${file.replace(/\\/g, '/')}`
}

async function measure(browser, url) {
  const page = await browser.newPage()
  await page.goto(url, { waitForRoot: false, settleMs: 150 })
  const result = await page.evaluate(async () => {
    const grid = document.getElementById('grid')
    const sentinel = document.getElementById('sentinel')
    const card = grid.firstElementChild
    let fired = 0
    const ob = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) fired += 1
    }, { rootMargin: '200px' })
    ob.observe(sentinel)
    await new Promise((r) => setTimeout(r, 150))
    const before = fired
    const cardH = Math.round(card.getBoundingClientRect().height)
    const button = card.querySelector('button')
    const buttonH = button ? Math.round(button.getBoundingClientRect().height) : 0
    const scrollH = grid.scrollHeight
    grid.scrollTop = scrollH
    await new Promise((r) => setTimeout(r, 700))
    ob.disconnect()
    return {
      cardH, buttonH, scrollH,
      scrollTop: Math.round(grid.scrollTop),
      observerBefore: before,
      observerAfter: fired,
    }
  })
  return result
}

;(async () => {
  const css = builtCss()
  const browser = await cdp.launch()
  let oldR, fixedR
  try {
    oldR = await measure(browser, pageUrl(css, false))
    fixedR = await measure(browser, pageUrl(css, true))
  } finally {
    await browser.close()
  }
  const checks = [
    ['牙齿: 旧结构必须复现细条', oldR.cardH < 40, `old cardH=${oldR.cardH}`],
    ['旧结构无法内部滚动', oldR.scrollTop === 0, `old scrollTop=${oldR.scrollTop}`],
    ['修复后卡片恢复到海报高度', fixedR.cardH >= 200, `fixed cardH=${fixedR.cardH}`],
    ['修复后按钮真实可见', fixedR.buttonH >= 20, `fixed buttonH=${fixedR.buttonH}`],
    ['修复后网格内容溢出可滚动', fixedR.scrollH > VIEW_H, `fixed scrollH=${fixedR.scrollH}`],
    ['修复后哨兵初始不可见（不是死观察点）', fixedR.observerBefore === 0, `before=${fixedR.observerBefore}`],
    ['修复后滚到底才触发加载', fixedR.observerAfter >= 1, `after=${fixedR.observerAfter}`],
  ]
  let failed = 0
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} (${detail})`)
    if (!ok) failed += 1
  }
  console.log(`verify_plugin_card_geometry: ${failed === 0 ? 'OK' : 'FAIL'} (${checks.length - failed}/${checks.length})`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
