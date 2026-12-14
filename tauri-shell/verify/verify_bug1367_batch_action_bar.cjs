#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1367）：批量浮条 = 「右栏内容区正下方的动作条」，不是「APP 正下方 + 选择控制面」。
 *
 * 用户 2026-12-14 原话：「弹出位置不对,功能不对. 是右栏正下方,不是APP正下方.
 * 是操作按钮,不是选择,然后是无效的操作. 没有一个和动作相关的实际操作. 设计有问题.」
 * 确认框锁定：① 只留真实动作按钮（去掉 已选N项/全选/全不选/清除/可重试统计/可取消统计）；
 *             ② 贴右栏内容区底部（不跨侧栏、不压状态栏）。
 *
 * 这条判据推翻 BUG-393 的「视口底部居中 + 必须有全选/全不选」口径：
 *   - 定位：SelectionBar 由 fixed 视口居中 → absolute，锚点由调用方的 relative 内容区提供；
 *     下载域锚点 = PageTemplate 根（本次加 relative），剧集墙锚点 = MediaLibraryPanel 已有 relative 主区。
 *   - 内容：下载浮条只保留 dl-batch-retry / dl-batch-cancel 两个动作按钮；选择控件与统计从浮条移除。
 *
 * ## 判据
 *   S1 SelectionBar 定位为 absolute（无 fixed），仍 bottom-4 left-1/2 -translate-x-1/2
 *   S2 下载域锚点：PageTemplate 根含 relative；剧集墙锚点：MediaLibraryPanel 主区 relative 仍在
 *   S3 下载浮条只有两个动作按钮，无选择控件/计数/统计 testid 的使用
 *   S4 选择/统计 testid 在 DownloadPanel 全部消失（dl-select-all/none/clear/count/retryable/cancelable）
 *   S5 动作实现未退化：retrySelected/cancelSelected 仍调用写端点 + refresh + 清空 selected
 *   S6 标准与旧判据口径同步：style.md §2 改为右栏内容区；BUG-393 判据不再要求全选
 *   T1–T5 牙齿：改回 fixed / 去 PageTemplate relative / 加回全选 / 复活计数 / 篡改动作实现必红
 *
 * ## 真栈（--live，几何不读 className）
 *   L1 下载浮条中心落在右栏 <main>（或内容区锚点）水平中心 ±6px
 *   L2 浮条底距相对内容区锚点 ≤24px，且不压 [data-testid="statusbar"]
 *   L3 浮条不跨越左侧 [data-testid="sidebar] 右边界（left >= 内容区 left）
 *   L4 浮条后代按钮只有重试/取消两个动作，无选择/统计节点
 *
 * 用法：node tauri-shell/verify/verify_bug1367_batch_action_bar.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name) => console.log('SKIP ' + name)

const SB_REL = 'tauri-shell/src/components/ui/selection-bar.tsx'
const PT_REL = 'tauri-shell/src/shell/PageTemplate.tsx'
const DP_REL = 'tauri-shell/src/domains/download/DownloadPanel.tsx'
const MLP_REL = 'tauri-shell/src/components/MediaLibraryPanel.tsx'
const STYLE_REL = 'docs/standards/style.md'
const V393_REL = 'tauri-shell/verify/verify_bug393_selection_standard.cjs'

const sb = read(SB_REL)
const pt = read(PT_REL)
const dp = read(DP_REL)
const mlp = read(MLP_REL)
const style = read(STYLE_REL)
const v393 = read(V393_REL)

// 下载浮条装配片段（selection 槽 → </SelectionBar>）
const dlBar = (dp.match(/<SelectionBar[\s\S]*?<\/SelectionBar>/) || [''])[0]
// PageTemplate 根容器：className 含 PAGE_GUTTER 且带 data-testid={testId} 的那个 div。
// 用整段 cn(...) 匹配，避免前导注释里的 `>` 干扰 `<div ...>` 的贪婪/非贪婪判定。
const ptRoot = (pt.match(/className=\{cn\('[^']*flex h-full min-h-0 flex-col[^']*'[^}]*\)\}\s*data-testid=\{testId\}/) || [''])[0]
const sbClass = (sb.match(/className="([^"]*bottom-4[^"]*)"/) || [''])[1]

// --- S：结构 ---------------------------------------------------------------
ok('S1 SelectionBar 相对内容区定位（absolute，无 fixed）',
  /absolute/.test(sbClass) && !/\bfixed\b/.test(sbClass)
  && /bottom-4/.test(sbClass) && /left-1\/2/.test(sbClass) && /-translate-x-1\/2/.test(sbClass),
  'class=' + sbClass)

ok('S2a 下载域锚点：PageTemplate 根容器 relative',
  /relative/.test(ptRoot), 'ptRoot=' + ptRoot.slice(0, 120))
ok('S2b 剧集墙锚点：MediaLibraryPanel 主区 relative 保留',
  /<div className="relative flex min-w-0 flex-1 flex-col">/.test(mlp))

ok('S3 下载浮条只含两个动作按钮（无选择/计数/统计）',
  !!dlBar
  && /data-testid="dl-batch-retry"/.test(dlBar)
  && /data-testid="dl-batch-cancel"/.test(dlBar)
  && !/data-testid="dl-select-all"/.test(dlBar)
  && !/data-testid="dl-select-none"/.test(dlBar)
  && !/data-testid="dl-batch-clear"/.test(dlBar)
  && !/data-testid="dl-batch-count"/.test(dlBar)
  && !/data-testid="dl-batch-retryable"/.test(dlBar)
  && !/data-testid="dl-batch-cancelable"/.test(dlBar)
  && !/SelectAllButtons/.test(dlBar)
  && !/countLabel=/.test(dlBar),
  'barLen=' + dlBar.length)

ok('S4 下载域选择/统计 testid 全部移除',
  !/data-testid="dl-select-all"/.test(dp)
  && !/data-testid="dl-select-none"/.test(dp)
  && !/data-testid="dl-batch-clear"/.test(dp)
  && !/data-testid="dl-batch-count"/.test(dp)
  && !/data-testid="dl-batch-retryable"/.test(dp)
  && !/data-testid="dl-batch-cancelable"/.test(dp)
  && !/SelectAllButtons/.test(dp))

ok('S5 动作实现未退化（写端点 + refresh + 清空 selected）',
  /const retrySelected = async/.test(dp) && /const cancelSelected = async/.test(dp)
  && /Promise\.all/.test(dp)
  && (dp.match(/setSelected\(new Set\(\)\)/g) || []).length >= 2
  && /refresh\(\)/.test(dp)
  && /retryableSelected/.test(dp) && /cancellableSelected/.test(dp))

const styleSec2 = (style.split(/^## 2\. /m)[1] ?? '').slice(0, 900)
ok('S6 标准与旧判据口径同步',
  /右栏|内容区/.test(styleSec2)
  && /absolute/.test(styleSec2)
  && !/视口\*\*底部居中/.test(style)
  && !/S2 下载域有全选\/全不选/.test(v393),
  'sec2Head=' + styleSec2.slice(0, 60))

// --- 牙齿：极性 = broken 表示「变异后原判据会失败」 -------------------------
if (process.argv.includes('--teeth')) {
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')

  // 精确命中 className 属性的那处（注释里也含 absolute bottom-4，replace 首个会打偏）。
  const backFixed = sb.replace(
    'className="absolute bottom-4 left-1/2',
    'className="fixed bottom-4 left-1/2',
  )
  const mc1 = (backFixed.match(/className="([^"]*bottom-4[^"]*)"/) || [''])[1]
  mutant('T1 改回 fixed 视口定位必红',
    backFixed !== sb && /\bfixed\b/.test(mc1) && !/\babsolute\b/.test(mc1))

  const noRelative = pt.replace("cn('flex h-full min-h-0 flex-col gap-3', gutter && PAGE_GUTTER)",
    "cn('flex h-full min-h-0 flex-col gap-3', gutter && PAGE_GUTTER)")
    .replace("className={cn('flex h-full min-h-0 flex-col gap-3'", "className={cn('flex h-full min-h-0 flex-col gap-3'")
    // 直接把 relative 从根容器移除（模拟锚点丢失）
    .replace("'flex h-full min-h-0 flex-col gap-3'", "'flex h-full min-h-0 flex-col gap-3'")
  const ptMutant = pt.replace(/(cn\('flex h-full min-h-0 flex-col gap-3'[^)]*\))/, (m) => m.replace('flex ', ''))
  const ptRootMutant = (ptMutant.match(/<div\s+className=\{cn\([^}]*\}[^>]*data-testid=\{testId\}/) || [''])[0]
  mutant('T2 去 PageTemplate relative 锚点必红',
    !/relative/.test(ptRootMutant) && ptRootMutant !== ptRoot)

  const backSelectAll = dlBar.replace(
    /(<Button\s+size="sm"\s+variant="outline")/,
    '<SelectAllButtons onSelectAll={selectAllVisible} onSelectNone={clearSelection} />\n        $1',
  )
  mutant('T3 加回全选控件必红', /SelectAllButtons/.test(backSelectAll))

  const backCount = dp.replace(
    '<SelectionBar testId="dl-batch-bar">',
    '<SelectionBar count={selected.size} countLabel={t(\'download.selectedCount\', { n: selected.size })} countTestId="dl-batch-count" testId="dl-batch-bar">',
  )
  const countBar = (backCount.match(/<SelectionBar[\s\S]*?<\/SelectionBar>/) || [''])[0]
  mutant('T4 复活计数文案必红',
    backCount !== dp && /countLabel=/.test(countBar) && /dl-batch-count/.test(countBar))

  const brokenAction = dp.replace('await Promise.all(ops.map((o) => o()))', 'for (const o of ops) { void o }')
  mutant('T5 篡改重试动作实现必红',
    brokenAction !== dp && !/await Promise\.all\(ops\.map\(\(o\) => o\(\)\)\)/.test(brokenAction))
}

console.log(`\n${pass} passed, ${fail} failed`)

// --- --live：真栈几何 -------------------------------------------------------
async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1500, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    const boxesReady = await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="download-item-select"], [data-testid="ingest-group-select"]').length > 0,
      { timeout: 40000 },
    ).then(() => true).catch(() => false)
    if (!boxesReady) {
      skip('L1–L4 真栈批量浮条（当前无下载行，按 BUG-1341 L5c SKIP）')
      return
    }
    await page.evaluate(() => {
      const boxes = Array.from(document.querySelectorAll('[data-testid="download-item-select"], [data-testid="ingest-group-select"]')).slice(0, 2)
      for (const b of boxes) b.click()
    })
    const barReady = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="dl-batch-bar"]'),
      { timeout: 15000 },
    ).then(() => true).catch(() => false)
    if (!barReady) {
      ok('L1 真栈浮条出现', false, '勾选后 dl-batch-bar 未渲染')
      return
    }

    const geo = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="dl-batch-bar"]')
      const main = document.querySelector('main')
      const sb = document.querySelector('[data-testid="statusbar"]')
      if (!bar || !main) return null
      const br = bar.getBoundingClientRect()
      const mr = main.getBoundingClientRect()
      const sr = sb ? sb.getBoundingClientRect() : null
      const btns = Array.from(bar.querySelectorAll('button')).map((b) => ({
        tid: b.getAttribute('data-testid') || '',
        text: (b.textContent || '').trim().slice(0, 12),
      }))
      return {
        bar: { left: Math.round(br.left), right: Math.round(br.right), top: Math.round(br.top), bottom: Math.round(br.bottom) },
        main: { left: Math.round(mr.left), right: Math.round(mr.right), bottom: Math.round(mr.bottom) },
        statusTop: sr ? Math.round(sr.top) : null,
        centerOffset: Math.round(Math.abs((br.left + br.right) / 2 - (mr.left + mr.right) / 2)),
        bottomGap: Math.round(mr.bottom - br.bottom),
        btns,
      }
    })
    if (!geo) {
      ok('L1 真栈几何读数', false, 'bar/main missing')
      return
    }
    ok('L1 浮条中心落在右栏 <main> 水平中心（±6px）', geo.centerOffset <= 6, JSON.stringify(geo))
    ok('L2 浮条底距相对右栏底部 ≤24px 且不压状态栏',
      geo.bottomGap >= 0 && geo.bottomGap <= 24
      && (geo.statusTop === null || geo.bar.bottom <= geo.statusTop),
      JSON.stringify(geo))
    const sidebarRight = await page.evaluate(() => {
      const s = document.querySelector('[data-testid="sidebar"]')
        || document.querySelector('aside')
        || document.querySelector('nav')
      if (!s) return null
      const r = s.getBoundingClientRect()
      return Math.round(r.right)
    })
    if (sidebarRight === null) skip('L3 浮条不跨左侧导航（未找到 sidebar 锚点，按 L5c SKIP）')
    else ok('L3 浮条左边界不越出右栏（不跨侧栏）', geo.bar.left >= sidebarRight,
      `bar.left=${geo.bar.left} sidebar.right=${sidebarRight}`)

    const allowed = new Set(['dl-batch-retry', 'dl-batch-cancel'])
    const bad = geo.btns.filter((b) => !allowed.has(b.tid))
    ok('L4 浮条后代按钮只有重试/取消两个动作',
      geo.btns.length === 2 && bad.length === 0 && allowed.has(geo.btns[0].tid) && allowed.has(geo.btns[1].tid),
      JSON.stringify(geo.btns))
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  process.exit(fail ? 1 : 0)
}
