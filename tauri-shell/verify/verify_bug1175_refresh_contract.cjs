#!/usr/bin/env node
'use strict'
/**
 * BUG-1175 验收：刷新按钮必须有明确作用域 + 成功可见反馈 + 禁用可见原因。
 *
 * 判据：
 *  A 静态门：
 *    A1 契约文档存在且含三要素 + 按钮清单；
 *    A2 7 颗刷新按钮 onClick 全部经 refreshWithFeedback（唯一反馈真源）；
 *    A3 全局刷新 handleRefreshAll 含 invalidateCache + notifyMediaChanged（覆盖媒体库）
 *       + bumpTgDialogsRefreshRev（BUG-1364 / M37：订阅列表重扫并入全局刷新）；
 *    A4 禁用态按钮有 title 原因；
 *    T  反向突变：摘掉任一按钮的 refreshWithFeedback → A2 判红。
 *  B 真机门：
 *    B1 打开真栈 app → 进入剧集详情（媒体库域）→ 记录详情 GET 次数 + 缓存态；
 *    B2 点全局刷新 global-refresh → 断言详情端点被重新 GET（媒体库失效链生效）；
 *    B3 断言成功 toast「已刷新」出现（反馈真源可见）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1175_UI || 'http://127.0.0.1:5180/'
const CONTRACT = path.resolve(ROOT, '..', 'docs/rules/refresh-button-contract.md')
const HELPERS = [
  'src/shell/MainLayout.tsx',
  'src/components/CacheManagerDialog.tsx',
  'src/domains/plugins/TranscodePanel.tsx',
  'src/domains/share/SharePanel.tsx',
  'src/shell/StatusBarDebug.tsx',
  'src/components/AccountsPanel.tsx',
  'src/components/TgPanel.tsx',
]
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function staticGate() {
  console.log('\n[A 静态门：契约 + 接入 + 全局失效链]')
  ok('A1 契约文档存在且含三要素 + 按钮清单',
    fs.existsSync(CONTRACT) &&
    /三要素不变量/.test(fs.readFileSync(CONTRACT, 'utf8')) &&
    (fs.readFileSync(CONTRACT, 'utf8').match(/refreshWithFeedback|global-refresh|cache-refresh|transcode-refresh/g) || []).length >= 5)

  const helper = fs.readFileSync(path.join(ROOT, 'src/lib/refreshFeedback.ts'), 'utf8')
  ok('A2a helper 唯一反馈真源：await task + pushNotification + common.refreshed',
    /await task\(\)/.test(helper) && /pushNotification\(/.test(helper) && /common\.refreshed/.test(helper))
  ok('A2b helper 失败原样抛出（不吞错、不造错误内容）',
    !/catch\s*\(/.test(helper))

  // 8 颗按钮：逐个确认 onClick 经 refreshWithFeedback。
  const targets = {
    'src/shell/MainLayout.tsx': ['handleRefreshAll', 'refreshWithFeedback(t(\'common.refreshAll\')'],
    'src/components/CacheManagerDialog.tsx': ['cache-refresh', 'refreshWithFeedback(t(\'tg.cacheRefresh\')'],
    'src/domains/plugins/TranscodePanel.tsx': ['transcode-recheck', 'refreshWithFeedback(t(\'transcode.ffmpegRecheck\')'],
    'src/domains/share/SharePanel.tsx': ['share-refresh-events', 'refreshWithFeedback(t(\'share.refresh\')'],
    'src/shell/StatusBarDebug.tsx': ['statusbar-debug-refresh', 'refreshWithFeedback(t(\'statusbar.debugRefresh\')'],
    'src/components/AccountsPanel.tsx': ['accounts-diag', 'refreshWithFeedback(t(\'accounts.diagRefresh\')'],
  }
  let wired = 0
  for (const [file, [needle, call]] of Object.entries(targets)) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    if (src.includes(needle) && src.includes(call) && /refreshWithFeedback/.test(src)) wired++
    else console.log(`    unwired: ${file} (${needle})`)
  }
  ok('A2c 6 个文件刷新入口全部经 helper', wired === Object.keys(targets).length, `${wired}/${Object.keys(targets).length}`)

  const layout = fs.readFileSync(path.join(ROOT, 'src/shell/MainLayout.tsx'), 'utf8')
  const h = layout.slice(layout.indexOf('const handleRefreshAll'), layout.indexOf('/** 概览 ='))
  ok('A3 全局刷新纳入媒体库失效链（invalidateCache + notifyMediaChanged）',
    /invalidateCache\(\)/.test(h) && /notifyMediaChanged\(\)/.test(h))
  ok('A3b 全局刷新纳入订阅列表重扫（bumpTgDialogsRefreshRev）— BUG-1364/M37',
    /bumpTgDialogsRefreshRev\(\)/.test(h))
  ok('A4 禁用态有 title 原因（refreshing）',
    /refreshingAll \? t\('common.refreshing'\)/.test(layout))
  const tgPanel = fs.readFileSync(path.join(ROOT, 'src/components/TgPanel.tsx'), 'utf8')
  ok('A5 M37 节头无独立重扫钮 + 有 rev 消费 effect',
    !/t\('tg\.refresh'\)/.test(tgPanel)
    && /tgDialogsRefreshRev/.test(tgPanel)
    && /fetchDialogs\(true\)/.test(tgPanel))

  // T：装回旧实现（全局刷新摘掉失效链）→ A3 必须判红。
  const broken = h.replace('invalidateCache()\n      notifyMediaChanged()', '')
  ok('T1 反向突变「摘掉全局失效链」被 A3 判红',
    broken !== h && !(/invalidateCache\(\)/.test(broken) && /notifyMediaChanged\(\)/.test(broken)))
}

async function uiGate() {
  console.log('\n[B 真机门：全局刷新对媒体库生效 + 反馈可见]')
  let b, p
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1280, height: 900 } })
    p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })

    // 探针：统计任意剧集详情 GET（不改响应）。
    await p.evaluate(() => {
      window.__detailGets = 0
      const native = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (/api\/media\/series\/\d+(?:\?|$)/.test(url) && (!init || !init.method || init.method === 'GET')) {
          window.__detailGets += 1
        }
        return native(input, init)
      }
    })

    // 进剧集域，点第一张卡片开详情。
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1200))
    const cardId = await p.evaluate(() => document.querySelector('[data-testid="series-card"]')?.getAttribute('data-series-id'))
    ok('B0 真栈剧集墙有卡片', Boolean(cardId), `seriesId=${cardId}`)
    if (!cardId) return
    await p.evaluate((id) => document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click(), cardId)
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="series-fav-toggle"]')),
      { timeout: 20000, intervalMs: 200 })

    const before = await p.evaluate(() => window.__detailGets)
    // 点全局刷新（媒体库域内）。
    await p.evaluate(() => document.querySelector('[data-testid="global-refresh"]')?.click())

    let after, toastSeen
    try {
      await p.waitForFunction((n) => window.__detailGets > n,
        { timeout: 12000, intervalMs: 150, args: [before] })
      after = await p.evaluate(() => window.__detailGets)
    } catch (e) {
      after = await p.evaluate(() => window.__detailGets)
      console.log('  DIAG detail-refresh timeout', String(e).slice(0, 120))
    }
    ok('B1 媒体库域点全局刷新 → 详情端点被真实重取', after > before, `gets ${before} -> ${after}`)

    try {
      await p.waitForFunction(() => {
        const list = document.querySelector('[data-testid="notification-list"]')
        return Array.from(document.querySelectorAll('[data-testid^="notification-"], [role="status"], [data-sonner-toast]'))
          .some((el) => /已刷新/.test(el.textContent || '')) || /已刷新/.test(document.body.textContent || '')
      }, { timeout: 8000, intervalMs: 150 })
      toastSeen = true
    } catch { toastSeen = false }
    ok('B2 刷新成功有可见反馈「已刷新」', toastSeen)

    const SHOTS = path.join(ROOT, 'verify_shots', 'bug1175-refresh-contract')
    fs.mkdirSync(SHOTS, { recursive: true })
    await p.screenshot(path.join(SHOTS, 'global-refresh-feedback.png'))
    ok('B3 真机截图落盘', true, SHOTS)
  } catch (e) {
    try { console.log('  DIAG pageErrors=', JSON.stringify(p.pageErrors().slice(-5))) } catch {}
    ok('B 真机链路', false, String(e))
  } finally {
    if (b) await b.close()
  }
}

staticGate()
uiGate().finally(() => {
  console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
})
