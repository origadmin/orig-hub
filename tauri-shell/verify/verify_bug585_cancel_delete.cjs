#!/usr/bin/env node
/**
 * BUG-585 验收：TG 行「取消」必须停而不删，「删除」才删记录。
 *
 * 根因（BUG-569 迁移引入）：daemon `tg_control` 把 `cancel` 与 `delete` 都映到
 * `DELETE /api/cache/tasks/:id`（delete_task）——点「取消」= 删记录，重试入口
 * 随之消失（「取消后内容被删除无法再开」）。修复后 cancel 走
 * `POST /api/cache/tasks/cancel?ids=`（cancel_task_kernel，记录保留）。
 *
 * 本脚本（playback+engine, S2）：
 *   1. 从 /api/activity?scope=all 取一条**终态** tg: 行（interrupted/error/cancelled）；
 *   2. POST /api/downloads/<id>?action=cancel —— 修复后期望 HTTP 422
 *      （取消内核拒终态行，原因直出「cancel only applies to queued|running」）；
 *      若拿到 2xx = 旧二进制（cancel 被当 delete 执行，记录已被删）= 回归；
 *   3. 复查 /api/activity：该行**必须仍在**（停而不删）。
 *
 * 断言计数：本脚本 5 个 check 调用点。
 * 注意：在**修复前**的二进制上跑第 2 步会删掉该终态行——那正是要抓的回归本身。
 */
const endpoints = require('./_lib_endpoints.cjs')

let passed = 0
let failed = 0
function check(name, cond, detail) {
  if (cond) {
    passed++
    console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function getJson(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url} -> ${r.status}`)
  return r.json()
}

async function main() {
  const ep = await endpoints.resolve()
  const daemon = ep.daemon
  check('endpoints resolved', Boolean(daemon), `daemon=${daemon}`)

  // 1) 找一条终态 tg: 行
  const act = await getJson(`${daemon}/api/activity?scope=all`)
  const tasks = act.tasks ?? []
  const terminal = ['interrupted', 'error', 'cancelled', 'failed', 'done']
  const row = tasks.find(
    (t) => String(t.id ?? '').startsWith('tg:') && terminal.includes(String(t.status)),
  )
  check('terminal tg row found', Boolean(row), row ? `${row.id} (${row.status})` : 'none in scope=all')

  // 2) cancel 终态行 → 期望 422（不是 2xx）
  const res = await fetch(`${daemon}/api/downloads/${row.id}?action=cancel`, { method: 'POST' })
  check(
    'cancel on terminal tg row rejected (4xx, not silently executed)',
    res.status >= 400 && res.status < 500,
    `HTTP ${res.status}（2xx = 旧二进制把 cancel 当 delete 执行）`,
  )

  // 3) 记录必须还在
  const act2 = await getJson(`${daemon}/api/activity?scope=all`)
  const still = (act2.tasks ?? []).some((t) => t.id === row.id)
  check('record kept after cancel (停而不删)', still, row.id)

  // 4) 对照组：delete 动词仍是删除端点（对**不存在**的 id 404，不动任何真实记录）
  const del = await fetch(`${daemon}/api/downloads/tg:999999999?action=delete`, { method: 'POST' })
  check('delete on nonexistent tg id -> 404', del.status === 404, `HTTP ${del.status}`)

  console.log(`\n[bug585] ${passed} passed, ${failed} failed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('[bug585] fatal:', e.message)
  process.exit(1)
})
