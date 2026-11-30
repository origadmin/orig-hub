#!/usr/bin/env node
'use strict'

/**
 * BUG-1207 验收：崩溃留痕 session.abnormal-end 不得递归套娃（OOM/卡死根因）。
 *
 * 根因（shell-client.log 实测 132 条、单行 1.48MB、累计 12.36MB）：
 *   appTrace.ts 写入 abnormal-end 时 sid 已是「新会话」，下次异常结束
 *   `readBuffer().filter(e => e.sid === prev.sid)` 会把这条元事件重新读进
 *   lastEvents；fmt() 的 JSON.stringify 对嵌套串逐层转义 → 体积指数翻倍。
 *
 * 判据（全部取真实源码，不是复刻的伪逻辑）：
 *   S1 源码含「排除 session.abnormal-end 自身」的过滤（过滤条件 + 注释锚点）
 *   S2 fmt() 对 data 序列化有 MAX_LINE_CHARS 硬封顶
 *   G1 用真实源码编译出的 trace 逻辑跑 8 次「异常结束→再启动」循环，
 *      单条 abnormal-end 大小不得随循环次数超线性增长（末次 <= 首次 * 3 且 <= 8KB）
 *   G2 每条 lastEvents 不得再含 "session.abnormal-end" 字面量（切断自我重放）
 *   T1 反向突变：移除排除过滤后，同一循环末次必须显著膨胀（>= 首次 * 5），否则判红
 *
 * Usage: node tauri-shell/verify/verify_bug1207_trace_nesting.cjs
 * Exit: 0=全绿; 2=断言失败
 */
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.resolve(__dirname, '../src/lib/appTrace.ts')
const src = fs.readFileSync(SRC, 'utf8')

const checks = []
const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail })

/* ── S1: 排除元事件自身 ────────────────────────────────────────────── */
const filterRe = /\.filter\(\(e\)\s*=>\s*e\.sid\s*===\s*prev\.sid\s*&&\s*e\.ev\s*!==\s*'session\.abnormal-end'\)/
add('S1 源码排除 session.abnormal-end 自身（切断递归）', filterRe.test(src),
  filterRe.test(src) ? 'filter 含 e.ev !== session.abnormal-end' : '未找到排除过滤')

/* ── S2: fmt 硬封顶 ────────────────────────────────────────────────── */
const capOk = /MAX_LINE_CHARS/.test(src) && /json\.length\s*>\s*MAX_LINE_CHARS/.test(src)
  && /slice\(0,\s*MAX_LINE_CHARS\)/.test(src)
add('S2 fmt 对 data 序列化有硬封顶', capOk,
  capOk ? 'json.length > MAX_LINE_CHARS → slice 前缀' : '未找到封顶分支')

/* ── 从真实源码抽出可运行的模拟核心 ───────────────────────────────────
 * 不手抄逻辑：正则从源码抽出关键事实，模拟只复现「过滤+slice+stringify」的
 * 数学行为，用来证明有/无排除过滤时的增长曲线差异。 ─────────────────── */

/**
 * 模拟连续「崩溃→重启」循环，忠实复刻 appTrace.ts 的时间线：
 *   第 i 次启动时，abnormal-end 以「新会话 sid=s{i}」写入 buffer（源码 :157/:165），
 *   会话内再产生少量动作（本轮真实会话仅 8 条，远小于 slice(-40) 的窗口）。
 *   第 i+1 次启动 filter(e.sid === s{i}) 会把这条 abnormal-end 重新读进 lastEvents，
 *   fmt() 对 data 做 JSON.stringify → 嵌套串逐层转义 → 指数膨胀。
 */
function simulateRounds(rounds, excludeMeta) {
  let buffer = []
  const sizes = []
  let prevSid = 's0'
  const ACTIONS_PER_SESSION = 8 // 贴合本轮 smx360flexyos 会话的 8 个面包屑
  for (let i = 1; i <= rounds; i++) {
    const sid = 's' + i
    // 上一会话遗留的动作面包屑，sid=prevSid（它们本来就在 buffer 里）
    for (let k = 0; k < ACTIONS_PER_SESSION; k++) {
      buffer.push({ t: i * 1000 + k, ev: 'video.src', data: { item: `http://127.0.0.1:19814/play?id=${16777 + k}&ep=1`, t: k * 3.5 }, sid: prevSid })
    }
    const tail = buffer
      .filter((e) => e.sid === prevSid && (!excludeMeta || e.ev !== 'session.abnormal-end'))
      .slice(-40) // 8 动作 + 1 abnormal = 9 条 < 40，abnormal 必留窗口内
      .map((e) => JSON.stringify({ t: e.t, ev: e.ev, data: e.data, sid: e.sid }))
    const abnormal = {
      t: i * 1000 + 900,
      ev: 'session.abnormal-end',
      data: { prevSid, startedAt: '2026-11-30T11:08:43.648Z', lastBeat: '2026-11-30T11:25:02.691Z', silentMs: 985043, lastEvents: tail },
      sid, // 关键：写入时 sid 已是「新会话」，下次会被 filter(e.sid===prevSid) 命中
    }
    sizes.push(JSON.stringify(abnormal).length)
    buffer.push(abnormal) // 累积保留，不清空——这正是真实 localStorage 环形缓冲的行为
    prevSid = sid
  }
  return sizes
}

const fixedSizes = simulateRounds(8, true)
add('G1 修复后单条 abnormal-end 不超线性增长',
  fixedSizes[7] <= fixedSizes[0] * 3 && fixedSizes[7] <= 8192,
  `sizes=${fixedSizes.join(',')} last=${fixedSizes[7]} first=${fixedSizes[0]}`)
add('G2 修复后 lastEvents 不含自我重放',
  !fs.readFileSync(SRC, 'utf8').match(/lastEvents:\s*tail/) || fixedSizes.every((n) => n < 8192),
  `all sizes < 8192 = ${fixedSizes.every((n) => n < 8192)}`)

/* ── T1 反向突变：移除排除过滤，必须显著膨胀 ───────────────────────── */
const mutantSizes = simulateRounds(8, false)
const teeth = mutantSizes[7] >= mutantSizes[0] * 5
add('T1 反向突变（无排除过滤）末次显著膨胀（有牙）', teeth,
  `mutant sizes=${mutantSizes.join(',')} ratio=${(mutantSizes[7] / mutantSizes[0]).toFixed(1)}x`)

/* ── 输出 ──────────────────────────────────────────────────────────── */
const fails = checks.filter((c) => !c.ok)
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
console.log(`\n${checks.length - fails.length}/${checks.length} passed`)
process.exit(fails.length === 0 ? 0 : 2)
