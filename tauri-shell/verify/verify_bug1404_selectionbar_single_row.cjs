#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1404）：SelectionBar 在正常右栏宽下必须单行排列，不能因 `left-1/2`
 * 的绝对定位 shrink-to-fit 把可用宽度砍成包含块 50%，造成第二行只剩两个按钮。
 *
 * 用户 2026-12-23 截图反馈：「这个能不能放一行,或者排版合适点,下面就2个按钮」。
 * 实测 760px 父容器下旧 class 宽 380px、高 82px、2 行；加 `w-max max-w-[calc(100%-2rem)]`
 * 后按内容取宽约 704px、高 46px、1 行；窄容器仍允许换行且圆角 24px 有界。
 *
 * ## 判据
 *   S1 容器显式 `w-max` + `max-w` 约束，保留 absolute bottom-4 left-1/2 -translate-x-1/2 flex-wrap
 *   S2 docs/standards/style.md §2 同步宽度约束与单行说明
 *   T1–T3 牙齿：去 w-max / 去 max-w / 标准回退必红
 * ## 真浏览器（--live，几何不读 className 结论）
 *   L1 760px 父容器：rows=1、height≤52px、width≤父宽-32px、水平居中
 *   L2 窄容器 360px：允许换行 rows≥2 且圆角恒 24px（不膨胀成椭圆）
 *   L3 CSS 层牙齿：去掉 w-max/max-w 的旧 class 在同一 fixture 必复现折行
 *
 * 用法：node tauri-shell/verify/verify_bug1404_selectionbar_single_row.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const SB_REL = 'tauri-shell/src/components/ui/selection-bar.tsx'
const STYLE_REL = 'docs/standards/style.md'
const sb = read(SB_REL)
const style = read(STYLE_REL)

function barClass(src) {
  return (src.match(/className="([^"]*bottom-4[^"]*)"/) || ['', ''])[1]
}
function styleSec2(text) {
  const i = text.indexOf('## 2. ')
  if (i < 0) return ''
  const rest = text.slice(i + 6)
  const j = rest.indexOf('## 3. ')
  return j < 0 ? rest : rest.slice(0, j)
}

let pass = 0
let fail = 0
const report = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}

function evaluate(src, styleText) {
  const cls = barClass(src)
  const sec2 = styleSec2(styleText)
  return [
    {
      name: 'S1 容器 w-max + max-w 约束且保留定位/换行基线',
      ok: !!cls
        && /\bw-max\b/.test(cls)
        && /\bmax-w-\[[^\]]+\]|\bmax-w-full\b/.test(cls)
        && ['absolute', 'bottom-4', 'left-1/2', '-translate-x-1/2', 'flex-wrap'].every((k) => cls.includes(k)),
      detail: 'class=' + cls,
    },
    {
      name: 'S2 标准 §2 同步宽度约束与单行说明',
      ok: sec2.includes('w-max') && sec2.includes('max-w') && (sec2.includes('单行') || sec2.includes('一行')),
      detail: 'sec2=' + sec2.slice(0, 100).replace(/\n/g, ' '),
    },
  ]
}

const base = evaluate(sb, style)
base.forEach((c) => report(c.name, c.ok, c.detail))

if (process.argv.includes('--teeth')) {
  const cls = barClass(sb)
  const mutants = [
    {
      label: 'T1 去掉 w-max 必红',
      src: sb.replace(cls, cls.replace(/\bw-max\s+/, '')),
      styleText: style,
      target: 'S1',
    },
    {
      label: 'T2 去掉 max-w 约束必红',
      src: sb.replace(cls, cls.replace(/\s*max-w-\[[^\]]+\]/, '')),
      styleText: style,
      target: 'S1',
    },
    {
      label: 'T3 标准 §2 回退无 w-max 必红',
      src: sb,
      styleText: style.replaceAll('w-max', ''),
      target: 'S2',
    },
  ]
  for (const m of mutants) {
    const hit = evaluate(m.src, m.styleText).find((c) => c.name.startsWith(m.target))
    const changed = m.src !== sb || m.styleText !== style
    const red = changed && hit && !hit.ok
    report('牙齿 ' + m.label, !!red, `改坏未让 ${m.target} 变红`)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)

async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const assetDir = path.join(ROOT, 'tauri-shell/dist/assets')
  const cssFile = fs.readdirSync(assetDir)
    .filter((f) => /^styles-.*\.css$/.test(f))
    .sort((a, b) => fs.statSync(path.join(assetDir, b)).mtimeMs - fs.statSync(path.join(assetDir, a)).mtimeMs)[0]
  if (!cssFile) throw new Error('no built styles-*.css found; run `npm run build` in tauri-shell')
  const css = fs.readFileSync(path.join(assetDir, cssFile), 'utf8')
  const cls = barClass(sb)
  if (!cls) throw new Error('SelectionBar container class not found')

  const ITEMS = ['已选 1 条', '全选本页', '全不选', '合并剧集', '整理媒体库', '批量打标', '批量导出', '批量上传', '批量删除', '清空选择']
  const itemsHtml = ITEMS.map((text, i) => i === 0
    ? `<span style="font-size:11px;font-weight:500;white-space:nowrap">${text}</span>`
    : `<button style="height:28px;padding:0 8px;border:1px solid #555;border-radius:6px;background:#262626;color:#ddd;font-size:11px;white-space:nowrap">${text}</button>`
  ).join('')
  const fixtureHtml = (parentW, barCls) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0">
<div style="position:relative;width:${parentW}px;height:180px;background:#1b1b1b">
<div id="root"><div data-testid="series-selection-bar" class="${barCls}">${itemsHtml}</div></div>
</div></body></html>`

  const measure = async (page, tag, parentW, barCls) => {
    const f = path.join(ROOT, '.workbuddy-ai', `sb-single-row-${tag}.html`)
    fs.writeFileSync(f, fixtureHtml(parentW, barCls), 'utf8')
    await page.goto('file:///' + f.replace(/\\/g, '/'), { waitUntil: 'domcontentloaded', settleMs: 200 })
    return page.evaluate((pw) => {
      const bar = document.querySelector('[data-testid="series-selection-bar"]')
      const cs = getComputedStyle(bar)
      const r = bar.getBoundingClientRect()
      const tops = [...new Set(Array.from(bar.querySelectorAll('button')).map((b) => Math.round(b.getBoundingClientRect().top)))]
      const parent = bar.parentElement.getBoundingClientRect()
      return {
        parentW: pw,
        w: Math.round(r.width),
        h: Math.round(r.height),
        rows: tops.length,
        radius: cs.borderTopLeftRadius,
        centerOffset: Math.round(Math.abs((r.left + r.right) / 2 - (parent.left + parent.right) / 2)),
      }
    }, parentW)
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 260 })
    const wide = await measure(page, 'wide', 760, cls)
    const ok1 = wide.rows === 1 && wide.h <= 52 && wide.w <= 728 && wide.centerOffset <= 2
    console.log(`${ok1 ? 'PASS' : 'FAIL'} L1 760px 父容器单行居中 — ${JSON.stringify(wide)} (css=${cssFile})`)

    const narrow = await measure(page, 'narrow', 360, cls)
    const npx = Number.parseFloat(narrow.radius)
    const ok2 = narrow.rows >= 2 && Number.isFinite(npx) && npx >= 20 && npx <= 24
    console.log(`${ok2 ? 'PASS' : 'FAIL'} L2 窄容器 360px 换行且圆角有界 — ${JSON.stringify(narrow)}`)

    const oldCls = cls.replace(/\bw-max\s+/, '').replace(/\s*max-w-\[[^\]]+\]/, '')
    const bad = await measure(page, 'bad', 760, oldCls)
    const ok3 = oldCls !== cls && bad.rows >= 2 && bad.w <= 420
    console.log(`${ok3 ? 'PASS' : 'FAIL'} L3 CSS 层牙齿：无宽度约束旧 class 必复现折行 — ${JSON.stringify(bad)}`)
    return [ok1, ok2, ok3].filter((x) => !x).length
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
