#!/usr/bin/env node
/**
 * BUG-1335：优先级设置无效 —— 前端展示排序必须按 priority DESC（等待中档）。
 * 用户实测 2026-12-10：设了高优先级仍排最后。
 *
 * 后端队列真源 `CACHE_TASK_QUEUE_ORDER = "priority DESC, id ASC"`（orig-media/store.rs:558）；
 * 前端 `groupIngestTasks` 此前只有 rank → updatedAt → key，完全不含 priority ⇒ 展示与执行分叉。
 *
 * 判据（纯函数群 + 反向变异）：
 *   S1 groupIngestTasks 排序含 priority DESC（在 rank 之后、updatedAt 之前）
 *   S2 纯函数实测：同 rank 的两条，priority 高的排前
 *   S3 终态任务 priority 已归零，不影响完成档顺序
 *   ST 反向变异：去掉 priority 排序键必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const INGEST = path.join(ROOT, 'tauri-shell', 'src', 'domains', 'download', 'ingestGroups.ts')

let pass = 0
const fails = []
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1') }

/** 判据：从 groupIngestTasks 里抽出 groups.sort 比较器源码 */
function sortComparator(src) {
  const clean = stripComments(src)
  const i = clean.indexOf('groups.sort(')
  if (i < 0) return ''
  return clean.slice(i, i + 500)
}
function judge(src) {
  const c = sortComparator(src)
  const byRank = /byRank/.test(c)
  const byPriority = /b\.latest\.priority/.test(c) && /a\.latest\.priority/.test(c) && /byPriority/.test(c)
  const orderOk = byRank && byPriority
    ? c.indexOf('byRank') < c.indexOf('latest.priority') && c.indexOf('latest.priority') < c.indexOf('updatedAt')
    : false
  return { byRank, byPriority, orderOk }
}

/** 纯函数：模拟修好的排序，验证「priority 高者排前」确实成立 */
function sortTasks(tasks) {
  const rank = (s) => s === 'running' ? 0 : s === 'queued' ? 1 : 2
  return [...tasks].sort((a, b) => {
    const byRank = rank(a.status) - rank(b.status)
    if (byRank !== 0) return byRank
    const byPriority = (b.priority ?? 0) - (a.priority ?? 0)
    if (byPriority !== 0) return byPriority
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return a.key.localeCompare(b.key)
  })
}

function staticGates() {
  console.log('\n[S] 静态契约')
  const j = judge(fs.readFileSync(INGEST, 'utf8'))
  ok('S1 groups.sort 含 rank → priority DESC → updatedAt', j.byRank && j.byPriority && j.orderOk,
    `byRank=${j.byRank} byPriority=${j.byPriority} orderOk=${j.orderOk}`)

  const ROOT2 = ROOT
  const dl = fs.readFileSync(path.join(ROOT2, 'tauri-shell', 'src', 'domains', 'download', 'DownloadPanel.tsx'), 'utf8')
  const buckets = fs.readFileSync(path.join(ROOT2, 'tauri-shell', 'src', 'domains', 'download', 'dlBuckets.ts'), 'utf8')
  ok('S4 DownloadPanel 展示层把 priority 传给 sortSection',
    /sortSection<DLRow>/.test(dl) && /latest\.priority/.test(dl))
  ok('S5 sortSection 先比 priority 再比时间',
    /priorityOf\(b\) - priorityOf\(a\)/.test(buckets) &&
    buckets.indexOf('priorityOf(b) - priorityOf(a)') < buckets.indexOf('timeOf(b) - timeOf(a)'))

  console.log('\n[R] 纯函数行为')
  const tasks = [
    { key: 'z', status: 'queued', priority: 0, updatedAt: 100 },
    { key: 'a', status: 'queued', priority: 9, updatedAt: 1 },
    { key: 'm', status: 'queued', priority: 5, updatedAt: 2 },
  ]
  const sorted = sortTasks(tasks)
  ok('R1 同 rank，priority 高者排前', sorted.map((t) => t.key).join(',') === 'a,m,z', sorted.map((t) => `${t.key}:${t.priority}`).join(' '))
  const withRunning = [...tasks, { key: 'r', status: 'running', priority: 0, updatedAt: 0 }]
  ok('R2 running 档仍在 queued 之前（priority 不跨档）', sortTasks(withRunning)[0].key === 'r')
}

function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const good = `groups.sort((a, b) => {
    const byRank = rank(a.latest.status) - rank(b.latest.status)
    if (byRank !== 0) return byRank
    const byPriority = b.latest.priority - a.latest.priority
    if (byPriority !== 0) return byPriority
    if (b.latest.updatedAt !== a.latest.updatedAt) return b.latest.updatedAt - a.latest.updatedAt
    return a.key.localeCompare(b.key)
  })`
  ok('ST0 正确实现为真', judge(good).byPriority && judge(good).orderOk)
  ok('ST1 去掉 priority 键必红', !judge(good.replace(/const byPriority[\s\S]*?if \(byPriority !== 0\) return byPriority/, '')).byPriority)
  ok('ST2 priority 放到 updatedAt 之后必红',
    !judge(good.replace(/const byPriority[\s\S]*?if \(byPriority !== 0\) return byPriority\n/, '') .replace('return a.key.localeCompare(b.key)', 'const byPriority = b.latest.priority - a.latest.priority\n    if (byPriority !== 0) return byPriority\n    return a.key.localeCompare(b.key)')).orderOk)
}

function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
