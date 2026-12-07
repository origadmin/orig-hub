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

function runChecks(files) {
  return CHECKS.filter((c) => !c.test(files)).map((c) => c.id)
}

function main() {
  const teeth = process.argv.includes('--teeth')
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
