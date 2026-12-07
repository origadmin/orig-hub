#!/usr/bin/env node
/**
 * BUG-1292 监控 +N 统计起点：窗口 SQL + 迁移销账 + 重置只进不退 + 槽位属性。
 *
 * 立项原因：`newCount` 原来只有「点开归零」一个复位动作，频道长期不点开就单调
 * 累计（实测 4 万余），界面只能靠显示封顶 `9999+` 掩盖。用户 2026-12-07 裁定 A：
 * 加一个**可重置的统计起点**（手动「从此重新统计」）。
 *
 * 本判据不查「按钮是否存在」了事，而是读：
 * - 两处计数 SQL 的窗口条件是否真的在（少一处 ⇒ 列表与详情口径分叉）；
 * - 迁移是否真的把存量起点推到库内最新（而不是留 0 继续背欠账）；
 * - 重置是否 `MAX(...)` 只进不退（直接赋值 ⇒ 消息被清理后欠账复活）；
 * - 徽标是否把起点挂成 `data-since` 属性且文案说清「自 X 起」；
 * - 行为判据（Rust 单测）是否在，避免只靠字符串糊过去。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1292_monitor_stat_origin.cjs
 *   node tauri-shell/verify/verify_bug1292_monitor_stat_origin.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  store: 'download-engine/crates/orig-media/src/store.rs',
  routes: 'download-engine/crates/orig-tg/src/routes.rs',
  panel: 'tauri-shell/src/components/TgPanel.tsx',
  api: 'tauri-shell/src/api/tg.ts',
  types: 'tauri-shell/src/types.ts',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
}

/** 窗口条件片段：两处计数 SQL 各一份。 */
const WINDOW_TOKEN = '> c.stat_from_at'
const SLOT_TESTID = 'tg-monitor-stat-reset'
const SINCE_ATTR = 'data-since={ch.statFromAt ?? 0}'

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

/** 抽某个 fn 的函数体（从签名到下一个顶格 `}`），把检查限制在函数内。 */
function fnBody(src, name) {
  const start = src.indexOf(`fn ${name}(`)
  if (start < 0) return ''
  const end = src.indexOf('\n}\n', start)
  return end < 0 ? src.slice(start) : src.slice(start, end)
}

function countOf(hay, needle) {
  return hay.split(needle).length - 1
}

const CHECKS = [
  {
    id: 'S1',
    name: '两处计数 SQL（list_channels / get_channel）都带统计起点窗口',
    test: (f) => countOf(f[REL.store], WINDOW_TOKEN) >= 2,
  },
  {
    id: 'S2',
    name: '迁移把存量起点推到库内最新（不是留 0 继续背欠账）',
    test: (f) => {
      const body = fnBody(f[REL.store], 'migrate_monitored_channel_stat_origin')
      return /SET stat_from_at = COALESCE\(\s*\n\s*\(SELECT MAX\(COALESCE\(m\.msg_date, m\.created_at\)\)/.test(body)
    },
  },
  {
    id: 'S3',
    name: '新库 schema 自带 stat_from_at（默认 0 = 不限）',
    test: (f) => /stat_from_at INTEGER NOT NULL DEFAULT 0/.test(f[REL.store]),
  },
  {
    id: 'S4',
    name: '重置起点只进不退（MAX 保护，消息被清理不得让欠账复活）',
    test: (f) => {
      const body = fnBody(f[REL.store], 'reset_channel_stat_origin')
      return /SET stat_from_at = MAX\(stat_from_at, COALESCE\(/.test(body)
    },
  },
  {
    id: 'S5',
    name: '全量重置端点已注册（POST /api/tg/monitor/stat-reset）',
    test: (f) => f[REL.routes].includes('"/api/tg/monitor/stat-reset"'),
  },
  {
    id: 'S6',
    name: '徽标把统计起点挂成 data-since 且文案说清「自 X 起」',
    test: (f) =>
      f[REL.panel].includes(SINCE_ATTR)
      && f[REL.panel].includes('tg.monitorNewHintSince'),
  },
  {
    id: 'S7',
    name: '节头有显式「重新统计」动作，无监控时禁用',
    test: (f) =>
      f[REL.panel].includes(`data-testid="${SLOT_TESTID}"`)
      && /disabled=\{statResetBusy \|\| monitoredList\.length === 0\}/.test(f[REL.panel]),
  },
  {
    id: 'S8',
    name: '两 locale 键齐全（monitorNewHintSince / statReset / statResetHint）',
    test: (f) => {
      const keys = ['tg.monitorNewHintSince', 'tg.statReset', 'tg.statResetHint']
      return [REL.zh, REL.en].every((rel) => {
        let cfg
        try { cfg = JSON.parse(f[rel]) } catch { return false }
        return keys.every((k) => typeof cfg[k] === 'string' && cfg[k].length > 0)
      })
    },
  },
  {
    id: 'S9',
    name: '前端 API 走同一端点，类型声明带 statFromAt',
    test: (f) =>
      f[REL.api].includes('export function resetTgMonitorStat')
      && f[REL.api].includes("'/api/tg/monitor/stat-reset'")
      && f[REL.types].includes('statFromAt?: number'),
  },
  {
    id: 'S10',
    name: '行为判据在（Rust 单测真跑窗口收窄，不靠字符串糊）',
    test: (f) => f[REL.store].includes('async fn bug1292_stat_origin_resets_accumulated_count()'),
  },
]

/** 反向证伪：装回旧实现必须 FAIL + exit 1。 */
const MUTATIONS = [
  {
    name: 'T1 去掉 list_channels 的窗口条件（退回只按 message_id 累计）',
    rel: REL.store,
    from: WINDOW_TOKEN,
    to: '> 0',
    mustRed: ['S1'],
  },
  {
    name: 'T2 迁移只补列不清欠账（SET stat_from_at = 0）',
    rel: REL.store,
    from: '(SELECT MAX(COALESCE(m.msg_date, m.created_at)) FROM media_message m',
    to: '(SELECT 0 FROM media_message m',
    mustRed: ['S2'],
  },
  {
    name: 'T3 重置直接赋值（去掉 MAX 只进不退保护）',
    rel: REL.store,
    from: 'SET stat_from_at = MAX(stat_from_at, COALESCE(',
    to: 'SET stat_from_at = COALESCE(',
    mustRed: ['S4'],
  },
  {
    name: 'T4 徽标不挂起点（只说 +N 不说自何时起）',
    rel: REL.panel,
    from: SINCE_ATTR,
    to: 'data-since-legacy={ch.statFromAt ?? 0}',
    mustRed: ['S6'],
  },
  {
    name: 'T5 撤掉节头「重新统计」动作',
    rel: REL.panel,
    from: `data-testid="${SLOT_TESTID}"`,
    to: `data-testid="${SLOT_TESTID}-legacy"`,
    mustRed: ['S7'],
  },
  {
    name: 'T6 后端撤掉端点注册',
    rel: REL.routes,
    from: '"/api/tg/monitor/stat-reset"',
    to: '"/api/tg/monitor/stat-reset-legacy"',
    mustRed: ['S5'],
  },
]

/**
 * 真栈判据（`--runtime`）：直接打 dev daemon 的监控端点，验证「重置 → 归零 → 幂等」。
 *
 * 静态判据只能证明代码长对了；这里证明**行为**对：重置前 +N 是累计值，重置后全量
 * 归零，再重置一次不倒退。缺了这一段，就是 BUG-1291 刚固化的「存在性断言不足」。
 */
async function runtime() {
  const BASE = `http://127.0.0.1:${process.env.TG_PORT || 19787}`
  const call = async (p, method = 'GET') => {
    const r = await fetch(BASE + p, { method })
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : null
  }
  let bad = 0
  const check = (id, name, ok, extra) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} ${name}${extra ? ' — ' + extra : ''}`)
    if (!ok) bad++
  }

  const before = await call('/api/tg/monitor/channels')
  check(
    'R1',
    '重置前列表可读且每条都带 statFromAt 字段',
    Array.isArray(before) && before.every((c) => 'statFromAt' in c),
    `${before.length} 个频道`,
  )
  const sumBefore = before.reduce((a, c) => a + (c.newCount || 0), 0)

  const res = await call('/api/tg/monitor/stat-reset', 'POST')
  check(
    'R2',
    'POST /stat-reset 返回 ok 且命中频道数与列表一致',
    res && res.ok === true && res.channels === before.length,
    JSON.stringify(res),
  )

  const after = await call('/api/tg/monitor/channels')
  const sumAfter = after.reduce((a, c) => a + (c.newCount || 0), 0)
  check('R3', '重置后全量 +N 归零（历史欠账销账）', sumAfter === 0, `${sumBefore} -> ${sumAfter}`)
  check(
    'R4',
    '有内容的频道都拿到起点（statFromAt > 0），空频道允许为 0',
    after.every((c) => (c.statFromAt || 0) > 0 || c.newCount === 0),
    after.map((c) => `${c.channelId}:${c.statFromAt || 0}`).join(','),
  )

  const again = await call('/api/tg/monitor/stat-reset', 'POST')
  const after2 = await call('/api/tg/monitor/channels')
  const monotonic = after2.every((c) => {
    const prev = after.find((p) => p.channelId === c.channelId)
    return (c.statFromAt || 0) >= ((prev && prev.statFromAt) || 0)
  })
  check('R5', '重复重置幂等：起点只进不退、计数仍为 0', again && again.ok === true && monotonic
    && after2.reduce((a, c) => a + (c.newCount || 0), 0) === 0)

  if (bad) {
    console.log(`verify_bug1292_monitor_stat_origin --runtime: FAIL (${5 - bad}/5)`)
    process.exit(1)
  }
  console.log('verify_bug1292_monitor_stat_origin --runtime: OK (5/5)')
}

/**
 * 真栈 UI 判据（`--shot`）：真实浏览器打开 TG 面板，量「重新统计」按钮与 +N 徽标。
 *
 * 只看源码字符串会说谎：按钮可能被挤出视口、徽标可能不渲染 `data-since`。
 * 这里读真实 DOM 的可见性、`data-since` 与 title 文案，并落截图。
 */
async function shot() {
  const cdp = require('./lib/cdp.cjs')
  const UI = process.env.BUG1292_UI || 'http://127.0.0.1:5180/'
  const SHOTS = path.join(ROOT, 'verify_shots', 'bug1292')
  fs.mkdirSync(SHOTS, { recursive: true })
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))
  let bad = 0
  const check = (id, name, ok, extra) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} ${name}${extra ? ' — ' + extra : ''}`)
    if (!ok) bad++
  }
  const waitFor = async (page, sel, timeout = 25000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
      if (n > 0) return n
      await delay(300)
    }
    return 0
  }
  const browser = await cdp.launch()
  const page = await browser.newPage()
  let skipped = 0
  try {
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-tg"]', 30000)
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-tg"]')
      if (el) el.click()
    })
    // 监控面板由 root 标题右槽的 `tg-monitor-menu` 打开（portal 到 body），
    // 不是常驻节 —— 不点它，节头按钮根本不会挂载。
    await waitFor(page, '[data-testid="tg-monitor-menu"]', 25000)
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (el) el.click()
    })
    const btn = await waitFor(page, '[data-testid="tg-monitor-stat-reset"]', 25000)
    check('U1', '监控节头「重新统计」按钮真实挂载', btn > 0)

    const probe = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-stat-reset"]')
      const rows = Array.from(document.querySelectorAll('[data-testid="tg-monitor-row"]'))
      const badges = Array.from(document.querySelectorAll('[data-testid="tg-monitor-new-badge"]'))
      const r = b ? b.getBoundingClientRect() : null
      return {
        btnText: b ? (b.textContent || '').trim() : null,
        btnVisible: !!(r && r.width > 0 && r.height > 0 && r.bottom <= window.innerHeight + 1),
        btnHeight: r ? Math.round(r.height) : 0,
        disabled: b ? !!b.disabled : null,
        rows: rows.length,
        badges: badges.length,
        firstBadge: badges[0]
          ? {
              count: badges[0].getAttribute('data-count'),
              since: badges[0].getAttribute('data-since'),
              title: badges[0].getAttribute('title') || '',
            }
          : null,
      }
    })
    check('U2', '按钮可见且在视口内（不被挤出/零尺寸）', probe.btnVisible && probe.btnHeight >= 20,
      `h=${probe.btnHeight}`)
    check('U3', '按钮文案是「重新统计」而非裸 i18n 键', probe.btnText === '重新统计', probe.btnText)
    check('U4', '按钮可用性与监控行数一致', probe.disabled === (probe.rows === 0),
      `rows=${probe.rows} disabled=${probe.disabled}`)
    /*
     * 徽标断言只在真的有 +N 行时才算数。新 CDP profile 没有 TG 会话，监控面板会
     * 落到「暂无监控频道」空态（截图可见），此时 U5/U6 无对象可量 —— 记 SKIP，
     * 不计入通过率，绝不拿空集冒充「通过」（BUG-1291 固化的存在性断言红线）。
     */
    if (probe.badges === 0) {
      console.log('SKIP U5/U6 — 本机无 +N 徽标（新浏览器 profile 无 TG 会话，监控列表为空态）')
      skipped = 2
    } else {
      check('U5', '徽标带 data-since 真值（不是缺失/假值）',
        !!(probe.firstBadge && Number(probe.firstBadge.since) > 0),
        JSON.stringify(probe.firstBadge))
      check('U6', '徽标 title 说清「自 X 起新增 N 条」（不是含糊的 +N）',
        /自 \d{4}-\d{2}-\d{2} 起新增/.test(probe.firstBadge.title),
        probe.firstBadge && probe.firstBadge.title)
    }

    await page.screenshot(path.join(SHOTS, '01-monitor-stat-reset.png'))
    console.log('BUG-1292 UI probe:', JSON.stringify(probe))
    console.log('BUG-1292 screenshot:', path.join(SHOTS, '01-monitor-stat-reset.png'))
  } finally {
    try { await browser.close() } catch { /* best effort */ }
  }
  if (bad) {
    console.log(`verify_bug1292_monitor_stat_origin --shot: FAIL (${4 - bad}/4 执行通过，另 ${skipped} 项 SKIP)`)
    process.exit(1)
  }
  console.log(`verify_bug1292_monitor_stat_origin --shot: OK (4/4 执行通过，${skipped} 项 SKIP，共 6 项)`)
}

function runChecks(files) {
  return CHECKS.filter((c) => !c.test(files)).map((c) => c.id)
}

function main() {
  const teeth = process.argv.includes('--teeth')
  if (process.argv.includes('--shot')) {
    shot().catch((e) => {
      console.log(`verify_bug1292_monitor_stat_origin --shot: FAIL — ${e.message}`)
      process.exit(1)
    })
    return
  }
  if (process.argv.includes('--runtime')) {
    runtime().catch((e) => {
      console.log(`verify_bug1292_monitor_stat_origin --runtime: FAIL — ${e.message}`)
      process.exit(1)
    })
    return
  }
  const files = loadFiles()
  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    if (failed.length) {
      console.log(`verify_bug1292_monitor_stat_origin: FAIL (${CHECKS.length - failed.length}/${CHECKS.length})`)
      process.exit(1)
    }
    console.log(`verify_bug1292_monitor_stat_origin: OK (${CHECKS.length}/${CHECKS.length})`)
    return
  }
  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点不存在（teeth 假绿）`)
      bad++
      continue
    }
    const mutated = { ...files, [m.rel]: files[m.rel].replace(m.from, m.to) }
    const failed = runChecks(mutated)
    const caught = m.mustRed.every((id) => failed.includes(id))
    console.log(`${caught ? 'ok  ' : 'FAIL'} ${m.name} → 命中 ${failed.join(',') || '无'}`)
    if (!caught) bad++
  }
  console.log(`verify_bug1292_monitor_stat_origin --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) {
    console.log('verify_bug1292_monitor_stat_origin --teeth: FAIL')
    process.exit(1)
  }
  console.log('verify_bug1292_monitor_stat_origin --teeth: OK')
}

main()
