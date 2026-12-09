#!/usr/bin/env node
'use strict'
/**
 * 判据：TG 命中行展开后只有一颗「在 TG 中查看」动作；状态栏铃铛角标不被底栏裁切。
 *
 * 事实根因：
 *  - HitRowWithDeep 折叠行 tail 已渲染 TgCardOpenInAppButton（media.viewInTg），
 *    HitDetailPane 内 TgHitDetail → TgCardDetail 动作行又无条件渲染一颗默认同文案按钮，
 *    同一 hit 行展开即出现两颗。
 *  - NotificationCenter 角标 class = `absolute -right-1 -top-1`，MainLayout footer = `h-8 overflow-hidden`；
 *    铃铛 h-7（28px）在 h-8（32px）内垂直居中只有 2px 上边距，-top-1 越界 4px ⇒ 顶部被裁 2px。
 *
 * 静态 S1–S5 / 反向 T1–T5 / 真栈 R1–R2（--live）。
 * 判据不随实现动：修法只改调用点传参或 class，判据仍断言“行内唯一 open 动作 + 角标不越界”。
 *
 * Run: node tauri-shell/verify/verify_tg_single_open_badge_geometry.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const PANEL = path.join(ROOT, 'src/components/TgPanel.tsx')
const CARD = path.join(ROOT, 'src/components/tg/TgMediaCard.tsx')
const HITUNIT = path.join(ROOT, 'src/components/tg/TgHitUnit.tsx')
const NOTIFY = path.join(ROOT, 'src/shell/NotificationCenter.tsx')
const LAYOUT = path.join(ROOT, 'src/shell/MainLayout.tsx')

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const panel = strip(fs.readFileSync(PANEL, 'utf8'))
const card = strip(fs.readFileSync(CARD, 'utf8'))
const hitunit = strip(fs.readFileSync(HITUNIT, 'utf8'))
const notify = strip(fs.readFileSync(NOTIFY, 'utf8'))
const layout = strip(fs.readFileSync(LAYOUT, 'utf8'))

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// 按「下一个 export function」切片取整个函数源码（含 props 类型 + JSX），
// 不用 { } 配平：类型字面量的 { 会让配平起点落在类型而非函数体。
function exportFn(src, name, nextName) {
  const start = src.indexOf(name)
  if (start < 0) return ''
  const end = src.indexOf(nextName, start)
  return end > start ? src.slice(start, end) : src.slice(start)
}

// 取 HitDetailPane 定义段（展开详情唯一宿主），不含 HitRowWithDeep、MessageBubble 等其他调用点。
function detailPane(src) {
  const start = src.indexOf('const HitDetailPane = memo(function HitDetailPane')
  const end = src.indexOf('const HitRowWithDeep = memo(')
  return start >= 0 && end > start ? src.slice(start, end) : ''
}

// 取 detailPane 内每个 <TgHitDetail ...> 调用段：以 <TgHitDetail 起，到下一个 <TgHitDetail 或段尾。
// 不用 /> 收尾：belowCaption 内嵌 LinkEmbeds 的 /> 会提前截断。
function hitDetailCalls(dp) {
  const marks = []
  let from = 0
  for (;;) {
    const i = dp.indexOf('<TgHitDetail', from)
    if (i < 0) break
    marks.push(i)
    from = i + 1
  }
  return marks.map((m, k) => dp.slice(m, k + 1 < marks.length ? marks[k + 1] : dp.length))
}

// S1：TgCardDetail 支持「只隐藏 open 按钮、保留其余动作」的显式开关（结构上让「不重复」可表达）。
const hasHideOpenProp = (c) => /hideOpenAction\??:\s*boolean/.test(c) &&
  /hideOpenAction\s*=\s*false/.test(c)
// S2：动作行内 open 按钮渲染受该开关门控（且开关参与「整行是否渲染」判断）。
const openGated = (c) => {
  const body = exportFn(c, 'export function TgCardDetail', 'export function TgLinkOriginChip')
  if (!body) return false
  const gated = /hideOpenAction\s*\?\s*null\s*:\s*\([\s\S]*?TgCardOpenInAppButton/.test(body)
  const rowGated = /hideActionRow\s*\|\|\s*\(hideOpenAction\s*&&\s*!actions\)/.test(body)
  return gated && rowGated
}
// S3：HitDetailPane 的两个 TgHitDetail 调用点都关闭 open 按钮（折叠行 tail 已提供）。
const detailClosesOpen = (s) => {
  const calls = hitDetailCalls(detailPane(s))
  return calls.length === 2 && calls.every((c) => /hideOpenAction/.test(c))
}
// S4：TgHitDetail 把开关透传给 TgCardDetail。
const hitunitForwards = (h) => /hideOpenAction\??:\s*boolean/.test(h) &&
  /hideOpenAction=\{hideOpenAction\}/.test(h)
// S5：角标不使用越出铃铛上边界的负 top，且铃铛容器不裁切。
const badgeSafe = (n) => {
  const badge = exportFn(n, 'export function NotificationCenter', 'function ToastCard')
  // 角标元素：取 <span ... data-testid="notification-badge"> 开标签内的 className。
  const open = badge.match(/<span[\s\S]{0,400}?data-testid="notification-badge"/)
  const cls = open ? (open[0].match(/className="([^"]*)"/)?.[1] ?? '') : ''
  const noNegativeTop = !!cls && !/(^|\s)-top-\d/.test(cls)
  // 铃铛按钮：含 notification-bell testid 的开标签，不得 overflow-hidden 裁切角标。
  const bellOpen = badge.match(/<button[\s\S]{0,400}?data-testid="notification-bell"/)
  const bellCls = bellOpen ? (bellOpen[0].match(/className="([^"]*)"/)?.[1] ?? '') : ''
  const bellOk = !!bellCls && !/overflow-hidden/.test(bellCls)
  return noNegativeTop && bellOk
}

check('S1 TgCardDetail 有显式 hideOpenAction 开关（默认 false）', hasHideOpenProp(card))
check('S2 动作行 open 按钮受 hideOpenAction 门控', openGated(card))
check('S3 HitDetailPane 两处 TgHitDetail 均关闭 open 按钮（行内唯一）', detailClosesOpen(panel))
check('S4 TgHitDetail 透传 hideOpenAction 至 TgCardDetail', hitunitForwards(hitunit))
check('S5 角标不使用越界负 top，铃铛容器不裁切', badgeSafe(notify))

if (process.argv.includes('--teeth')) {
  check('T1 去掉 hideOpenAction 门控必红', openGated(card.replace(
    /hideOpenAction\s*\?\s*null\s*:\s*\(/, '(')) === false)
  check('T2 恢复 HitDetailPane 任一处 open 按钮必红', detailClosesOpen(panel.replace(
    'hideOpenAction\n', '')) === false)
  check('T3 去掉 TgHitDetail 透传必红', hitunitForwards(hitunit.replace(
    'hideOpenAction={hideOpenAction}', '')) === false)
  check('T4 角标改回 -top-1 必红', badgeSafe(notify.replace(
    'top-0', '-top-1')) === false)
  check('T5 铃铛容器加 overflow-hidden 必红', badgeSafe(notify.replace(
    'className="relative flex h-7 w-7 shrink-0', 'className="relative flex h-7 w-7 shrink-0 overflow-hidden')) === false)
}

function snapshot() {
  const rows = [...document.querySelectorAll('[data-testid="tg-hit-row"]')]
  const openRows = rows.filter((r) => r.querySelector('[data-testid="tg-hit-detail"]'))
  const perRow = openRows.map((r) => r.querySelectorAll('[data-card-action="openInApp"]').length)
  const bell = document.querySelector('[data-testid="notification-bell"]')
  const badge = document.querySelector('[data-testid="notification-badge"]')
  const footer = document.querySelector('[data-testid="statusbar"]')
  let badgeGeo = null
  if (bell && badge && footer) {
    const b = badge.getBoundingClientRect()
    const f = footer.getBoundingClientRect()
    badgeGeo = {
      top: Math.round(b.top), bottom: Math.round(b.bottom),
      footerTop: Math.round(f.top), footerBottom: Math.round(f.bottom),
      inside: b.top >= f.top - 0.5 && b.bottom <= f.bottom + 0.5,
    }
  }
  return { openRows: openRows.length, perRow, badgeGeo }
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise((r) => setTimeout(r, 800))

    // 真栈读数：找一条展开命中行，数其内 open-in-app 动作数；同时读角标几何。
    const snap = await page.evaluate(snapshot)
    check('R1 展开命中行内 open-in-app 动作唯一（<=1）',
      snap.openRows === 0 || snap.perRow.every((n) => n <= 1),
      `openRows=${snap.openRows} perRow=${snap.perRow.join(',')}`)
    check('R2 铃铛角标完整落在底栏内', !!snap.badgeGeo && snap.badgeGeo.inside,
      snap.badgeGeo ? JSON.stringify(snap.badgeGeo) : 'no badge')
  } finally {
    await browser.close()
  }
}

;(async () => {
  summary()
  if (process.argv.includes('--live')) await live()
})()
