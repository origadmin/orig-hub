#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1402）：SelectionBar 多行 wrap 时容器圆角有界，不被 `rounded-full` 拉伸成椭圆。
 *
 * 用户 2026-12-23 原话：「底框异常且变形」。截图实证：媒体库剧集墙底部绿色圆角选择条
 * 折成两行（第一行 已选1条/全选本页/全不选/合并剧集/整理媒体库/批量打标/批量导出，
 * 第二行 批量删除/清空选择）后，容器圆角随高度 82px 被钳到约 41px，形成被拉伸的
 * 椭圆/大端帽 stadium，边角按钮被挤压。根因 `flex-wrap + rounded-full`：
 * `rounded-full` = 9999px，CSS 钳到高度一半，单行≈22px 是胶囊，两行≈41px 即变形。
 *
 * ## 判据
 *   S1 容器圆角有界且近胶囊：显式有界圆角 20–24px（如 rounded-3xl = 24px），禁 rounded-full
 *   S2 定位/计数/换行基线保留：absolute bottom-4 left-1/2 -translate-x-1/2、countLabel、flex-wrap
 *   S3 标准同步：docs/standards/style.md §2 容器规则与 §3 圆角表不再写死 rounded-full
 *   S4 兼容既有判据：verify_bug1367 定位断言、verify_bug393 跨条半径一致性不被破坏
 *   T1–T3 牙齿：改回 rounded-full / 无界 rounded-[9999px] / 标准回退 rounded-full 必红
 *
 * ## 真栈（--live，几何不读 className）
 *   L1 选择条出现时 borderTopLeftRadius 为有限有界值（20–24px），非无界大圆角
 *   L2 两行（height > 60px）时圆角仍恒定 ≤24px，不随高度膨胀成椭圆
 *
 * 用法：node tauri-shell/verify/verify_selectionbar_no_wrap_deform.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const SB_REL = 'tauri-shell/src/components/ui/selection-bar.tsx'
const STYLE_REL = 'docs/standards/style.md'
const V1367_REL = 'tauri-shell/verify/verify_bug1367_batch_action_bar.cjs'
const V393_REL = 'tauri-shell/verify/verify_bug393_selection_standard.cjs'

const sb = read(SB_REL)
const style = read(STYLE_REL)
const v1367 = read(V1367_REL)
const v393 = read(V393_REL)

/** 从 SelectionBar 源码提取容器 className（含 bottom-4 的那处属性，不读注释）。 */
function barClass(src) {
  return (src.match(/className="([^"]*bottom-4[^"]*)"/) || ['', ''])[1]
}

/** 解析容器圆角 px；rounded-full / 无界大圆角返回 Infinity。 */
function radiusPx(cls) {
  if (/\brounded-full\b/.test(cls)) return Infinity
  const arbitrary = cls.match(/\brounded-\[(\d+(?:\.\d+)?)px\]/)
  if (arbitrary) return Number(arbitrary[1])
  const token = cls.match(/\brounded-(2xl|3xl)\b/)
  if (token) return token[1] === '3xl' ? 24 : 16
  return 0
}

/** 全部主判据；teeth 复用同一函数对变异体求值，保证「改坏必红」不是伪牙齿。 */
function checkAll(src, styleText) {
  const cls = barClass(src)
  const r = radiusPx(cls)
  const sec2 = (styleText.split(/^## 2\. /m)[1] ?? '').split(/^## 3\. /m)[0]
  const radiusRow = (styleText.split('\n').find((ln) => /^\|\s*圆角\s*\|/.test(ln)) || '')

  return [
    {
      name: 'S1 容器圆角有界且近胶囊（20–24px，禁 rounded-full）',
      ok: r >= 20 && r <= 24,
      detail: `radius=${r}px class=${cls}`,
    },
    {
      name: 'S2 定位/计数/换行基线保留（BUG-1367 / BUG-406 兼容）',
      ok: /absolute/.test(cls) && !/\bfixed\b/.test(cls)
        && /bottom-4/.test(cls) && /left-1\/2/.test(cls) && /-translate-x-1\/2/.test(cls)
        && /flex-wrap/.test(cls) && /items-center/.test(cls)
        && /countLabel/.test(src),
      detail: `class=${cls}`,
    },
    {
      name: 'S3a 标准 §2 容器规则改为有界圆角（无 rounded-full）',
      ok: /rounded-3xl/.test(sec2) && !/rounded-full/.test(sec2),
      detail: `sec2=${sec2.slice(0, 160).replace(/\n/g, ' ')}`,
    },
    {
      name: 'S3b 标准 §3 圆角表不再写死 rounded-full',
      ok: /rounded-3xl/.test(radiusRow) && !/rounded-full/.test(radiusRow),
      detail: `row=${radiusRow}`,
    },
    {
      name: 'S4 兼容既有判据（1367 定位 / 393 跨条半径一致性不被破坏）',
      ok: /bottom-4/.test(v1367) && /-translate-x-1\/2/.test(v1367)
        && /seriesWall\.radius === dl\.radius/.test(v393),
      detail: '既有判据断言未改坏',
    },
  ]
}

let pass = 0
let fail = 0
const report = (results, tag) => {
  for (const c of results) {
    if (c.ok) { pass += 1; console.log(`PASS ${tag}${c.name}`) }
    else { fail += 1; console.log(`FAIL ${tag}${c.name}${c.detail ? ' — ' + c.detail : ''}`) }
  }
}

const mainResults = checkAll(sb, style)
report(mainResults, '')

if (process.argv.includes('--teeth')) {
  const mutants = [
    {
      label: 'T1 容器改回 rounded-full 必红',
      src: sb.replace('gap-2 rounded-3xl border border-accent/40', 'gap-2 rounded-full border border-accent/40'),
      styleText: style,
      target: 'S1',
    },
    {
      label: 'T2 容器改无界 rounded-[9999px] 必红',
      src: sb.replace('gap-2 rounded-3xl border border-accent/40', 'gap-2 rounded-[9999px] border border-accent/40'),
      styleText: style,
      target: 'S1',
    },
    {
      label: 'T3 标准 §2 容器规则回退 rounded-full 必红',
      src: sb,
      styleText: style.replace('rounded-3xl border border-accent/40', 'rounded-full border border-accent/40'),
      target: 'S3a',
    },
    {
      label: 'T4 标准 §3 圆角表回退 rounded-full 必红',
      src: sb,
      styleText: style.replace('浮层/胶囊 `rounded-3xl`', '浮层/胶囊 `rounded-full`'),
      target: 'S3b',
    },
  ]
  for (const m of mutants) {
    const res = checkAll(m.src, m.styleText)
    const hit = res.find((c) => c.name.startsWith(m.target))
    const okMutant = m.src !== sb || m.styleText !== style
    const red = okMutant && hit && !hit.ok
    if (red) { pass += 1; console.log('PASS 牙齿 ' + m.label) }
    else { fail += 1; console.log('FAIL 牙齿 ' + m.label + ' — 改坏未让 ' + m.target + ' 变红') }
  }
}

console.log(`\n${pass} passed, ${fail} failed`)

async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  // 读本仓最新构建 CSS + 实际 SelectionBar class 串，装真浏览器量 computed 几何：
  // 不依赖 dev 栈存活，也不读 className 字面作几何结论（BUG-1402 判据口径）。
  const assetDir = path.join(ROOT, 'tauri-shell/dist/assets')
  const cssFile = fs.readdirSync(assetDir)
    .filter((f) => /^styles-.*\.css$/.test(f))
    .sort((a, b) => fs.statSync(path.join(assetDir, b)).mtimeMs - fs.statSync(path.join(assetDir, a)).mtimeMs)[0]
  if (!cssFile) throw new Error('no built styles-*.css found; run `npm run build` in tauri-shell')
  const css = fs.readFileSync(path.join(assetDir, cssFile), 'utf8')
  const cls = barClass(sb)
  if (!cls) throw new Error('SelectionBar container class not found')

  const BTNS = ['已选 1 条', '全选本页', '全不选', '合并剧集', '整理媒体库', '批量打标', '批量导出', '批量删除', '清空选择']
  const fixtureHtml = (extra) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0">
<div style="position:relative;width:760px;height:220px;background:#1b1b1b">
<div id="root"><div data-testid="series-selection-bar" class="${cls}${extra}">${BTNS.map((b) => `<button style="height:28px;padding:0 8px;border:1px solid #555;border-radius:6px;background:#262626;color:#ddd;font-size:11px;white-space:nowrap">${b}</button>`).join('')}</div></div>
</div></body></html>`
  const measure = async (page, tag, extra) => {
    const f = path.join(ROOT, '.workbuddy-ai', `sb-deform-fixture-${tag}.html`)
    fs.writeFileSync(f, fixtureHtml(extra), 'utf8')
    await page.goto('file:///' + f.replace(/\\/g, '/'), { waitUntil: 'domcontentloaded', settleMs: 300 })
    return page.evaluate(() => {
      const bar = document.querySelector('[data-testid="series-selection-bar"]')
      const cs = getComputedStyle(bar)
      const r = bar.getBoundingClientRect()
      const rows = [...new Set(Array.from(bar.querySelectorAll('button')).map((b) => Math.round(b.getBoundingClientRect().top)))]
      return { w: Math.round(r.width), h: Math.round(r.height), radius: cs.borderTopLeftRadius, rows: rows.length }
    })
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 260 })
    const geo = await measure(page, 'fixed', '')
    const px = Number.parseFloat(geo.radius)
    const ok1 = Number.isFinite(px) && px >= 20 && px <= 24
    console.log(`${ok1 ? 'PASS' : 'FAIL'} L1 真浏览器圆角有界 20–24px — ${JSON.stringify(geo)} (css=${cssFile})`)
    const ok2 = geo.rows >= 2 && geo.h > 60 && px <= 24 && px < geo.h / 2
    console.log(`${ok2 ? 'PASS' : 'FAIL'} L2 两行 wrap 圆角不随高度膨胀成椭圆 — ${JSON.stringify(geo)}`)
    // CSS 层反向证伪：同一 fixture 注入无界圆角，必量出 >24px 的变形端帽
    const bad = await measure(page, 'bad', ' rounded-full')
    const badPx = Number.parseFloat(bad.radius)
    const ok3 = bad.rows >= 2 && badPx > 24 && badPx >= bad.h / 2 - 1
    console.log(`${ok3 ? 'PASS' : 'FAIL'} L3 CSS 层牙齿：无界圆角两行必量出变形 — ${JSON.stringify(bad)}`)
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
