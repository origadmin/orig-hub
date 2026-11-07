#!/usr/bin/env node
'use strict'

/**
 * 剧集域 S2 跑批入口（BUG-841 处置第 3 条）。
 *
 * ## 为什么需要它
 *
 * MANIFEST 把剧集域脚本标成 S2，但「S2 = 只跑被改域」这条规则**没有可执行的入口**
 * —— 每次改动都得有人记得手工一个个点。BUG-841 的 7 项红就是这么静默累积了一个月：
 * 剧集域改了 BUG-604 / 695 / 771 / 800 / 814 五次，S2 一次没跑。
 * 验收资产不跟着功能走，等于没有（BUG-604 教训，此处第二次踩到）。
 *
 * ## 两级门禁（为什么不是「全绿才算过」）
 *
 * 域内脚本的**可用性**本身参差：有的依赖已失效的夹具，有的必须起隔离栈。
 * 把它们一律当阻塞项 ⇒ 门禁永远是红的 ⇒ 重新变成噪音（正是 BUG-841 的病症）。
 * 所以分两级，且分级依据写在这里而不是藏在某次对话里：
 *
 *   GATE  —— 本机真实栈可直接跑、当前全绿。任一红 ⇒ 退出码 2。
 *   WATCH —— 已知不可用，各自挂 BUG 号。红只计数并指向 BUG，不阻塞。
 *
 * 把一个脚本从 WATCH 提到 GATE 的唯一方式：修好它、跑绿、在本表改一行。
 * 反过来把 GATE 降成 WATCH 必须在 BUG 档里留证据（不许为了让门禁变绿而降级）。
 *
 * Usage: node tauri-shell/verify/run_series_domain_s2.cjs [--gate-only]
 * Exit:  0 = GATE 全过；2 = GATE 有红
 */

const { spawnSync } = require('node:child_process')
const path = require('node:path')

const VERIFY_DIR = __dirname

/** GATE：真实栈可跑且当前全绿。 */
const GATE = [
  ['verify_series_detail_633.cjs', '剧集详情语义（排版/封面/来源/失败态）'],
  ['verify_series_tab_604.cjs', '剧集独立成一级域后的导航与落点'],
  ['accept_move_to_slot_bug771.cjs', '源级移到指定集（BUG-771 替换后的唯一路径）'],
  ['verify_bug791_play_interval_semantics.cjs', '播放区间语义（标记=播放，全选=全播）'],
]

/**
 * WATCH：已知不可用，见 BUG-842。
 * 每一项的 `why` 必须是**可核验的事实**（不是「年久失修」这种说法）。
 */
const WATCH = [
  ['verify_series_detail_rows.cjs', 'BUG-842', '断言仍查 `episode-slot`，该 testid 在源码里已不存在'],
  ['verify_episode_unified_edit.cjs', 'BUG-842', 'await 15s 超时，待定位具体选择器'],
  ['verify_series_detail_layout.cjs', 'BUG-842', '夹具 series 5 已取不到；且默认聚焦断言待复核'],
  ['verify_episode_source_actions.cjs', 'BUG-842', '设计上必须起隔离栈（18761 + 库副本），非默认可跑'],
]

const gateOnly = process.argv.includes('--gate-only')

/**
 * 「环境瞬态」的指纹 —— 只用于**重试判定**，不用于判定通过。
 *
 * BUG-843 已把 `cdp.cjs` 的导航判据改成「页面可用」（就绪窗口 60s、超时后探
 * `document.readyState` + root 子节点），首次整页加载越过 30s 不再误判为失败。
 * 这里仍保留 `loadEventFired` 指纹，是为了兼容其它机器上的旧版 cdp 与真实的
 * 浏览器启动期不可达（`ECONNREFUSED`）—— 后者与页面加载无关，重试是对的。
 *
 * **断言失败不重试**：`FAILS:` / `N/M passed`（M>N）是脚本给出的产品结论，
 * 重试只会把真回归洗成「第二次过了」。
 */
const TRANSIENT =
  /timed out waiting for event Page\.loadEventFired|connect ECONNREFUSED|ECONNREFUSED 127\.0\.0\.1/i

/** 跑一个脚本，返回 { ok, line }。ok **只认退出码**，不靠子串嗅探输出。 */
function run(name) {
  const started = Date.now()
  const r = spawnSync('node', [path.join(VERIFY_DIR, name)], {
    cwd: path.join(VERIFY_DIR, '..', '..'),
    encoding: 'utf8',
    timeout: 600_000,
    env: process.env,
  })
  const out = `${r.stdout || ''}${r.stderr || ''}`
  const lines = out.trim().split(/\r?\n/)
  const tail = lines.slice(-3).join(' | ')
  const dur = ((Date.now() - started) / 1000).toFixed(0)
  /**
   * 判据 = 退出码。子串嗅探在这里会撒谎：这些脚本的汇总行本身就写着
   * `checks=28 failed=0`，用 /failed/i 去匹配会把**通过**读成失败
   * （本脚本第一版就是这么错的，跑出 2/4 假红）。超时/崩溃由 signal 反映。
   */
  const ok = r.status === 0 && !r.signal
  return { ok, tail, dur, status: r.status, signal: r.signal, out, transient: !ok && TRANSIENT.test(out) }
}

/** GATE 项：瞬态红允许一次重试；断言红立即返回。 */
function runGate(name) {
  process.stdout.write(`[GATE ] ${name} ... `)
  let r = run(name)
  let retried = false
  if (!r.ok && r.transient) {
    retried = true
    process.stdout.write('transient, retry ... ')
    r = run(name)
  }
  process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} (${r.dur}s)${retried ? ' [重试后通过]' : ''}\n`)
  if (retried && !r.ok) {
    process.stdout.write(`        两次都失败（第二次仍为瞬态或断言红）\n`)
  }
  return { ...r, retried }
}

function main() {
  const rows = []
  for (const [name, what] of GATE) {
    const r = runGate(name)
    rows.push({ level: 'GATE', name, what, ...r })
  }

  if (!gateOnly) {
    for (const [name, bug, why] of WATCH) {
      process.stdout.write(`[WATCH] ${name} ... `)
      const r = run(name)
      // WATCH 的红是预期内的：只记录，不判负。
      process.stdout.write(`${r.ok ? 'PASS（可提到 GATE）' : `known-red ${bug}`} (${r.dur}s)\n`)
      rows.push({ level: 'WATCH', name, what: `${bug}: ${why}`, ...r })
    }
  }

  const gate = rows.filter((r) => r.level === 'GATE')
  const gateRed = gate.filter((r) => !r.ok)
  const watchRed = rows.filter((r) => r.level === 'WATCH' && !r.ok)
  const watchGreen = rows.filter((r) => r.level === 'WATCH' && r.ok)

  console.log('\n── 剧集域 S2 汇总 ─────────────────────────────')
  console.log(`GATE  ${gate.length - gateRed.length}/${gate.length} 绿`)
  const retried = gate.filter((r) => r.retried && r.ok)
  if (retried.length > 0) {
    // 诚实标注：这些项是「重试后通过」，说明本机环境在抖，不是门禁放宽。
    console.log(`  其中 ${retried.length} 项「瞬态红，重试后通过」：${retried.map((r) => r.name).join(', ')}`)
  }
  for (const r of gateRed) console.log(`  ✗ ${r.name}  ${r.tail.slice(0, 160)}`)
  if (!gateOnly) {
    console.log(`WATCH ${watchRed.length} 项已知红（挂 BUG-842），${watchGreen.length} 项已可用`)
    for (const r of watchRed) console.log(`  · ${r.name}  ${r.what}`)
    for (const r of watchGreen) console.log(`  ↑ ${r.name} 已绿，可以从 WATCH 提到 GATE`)
  }
  console.log('──────────────────────────────────────────────')

  if (gateRed.length > 0) {
    console.log(`GATE 失败 ${gateRed.length} 项 —— 剧集域改动不可交付。`)
    process.exit(2)
  }
  console.log('GATE 全过。')
}

main()
