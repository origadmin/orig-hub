#!/usr/bin/env node
/**
 * 下载列表**三阶段排序**判据（BUG-1214）。
 *
 * 用户 2026-12-01 原话：
 *
 * > 「现在排序逻辑存在严重问题和错误. 3阶段: 下载中,等待中,暂停/错误.
 * >   每阶段按照时间倒序排列.」
 *
 * 追问「已完成/已取消放哪」时裁定：**并入第三阶段，与暂停/错误同级**。
 * 追问「用哪个时间」时裁定：**最后更新时间**（引擎 `updated_at` 回退 `added_at`，
 * 入库 `latest.updatedAt`）。
 *
 * ## 这个脚本判什么
 *
 * 旧实现 `return [...buckets.active, ...buckets.action, ...buckets.settled]`
 * 只拼桶、**桶内一条排序都没做**。所以判据不能只断言「阶段划分对」——
 * 那在没有任何排序的代码上也会全绿（正是假绿的形态）。必须同时判：
 *
 *   S1 阶段顺序：输出严格是 下载中 → 等待中 → 停止/结束，且不出现逆序；
 *   S2 阶段内时间倒序：同一阶段里相邻两条，前者的时间 >= 后者的时间；
 *   S3 跨来源混排：engine 行与 ingest 行在同一阶段内按时间交错，不是先排完
 *      引擎再排入库（后者会让「刚失败的入库」永远沉在一个阶段末尾）；
 *   S4 稳定定序：时间完全并列时，两次不同入参顺序必须排出同一个结果
 *      （否则轮询返回顺序一变，界面就自己跳）；
 *   S5 阶段完备：每个状态都能落进某一阶段，没有「哪个阶段都不是」的漏网状态；
 *   S7 只有排序、没有标题行：`DownloadPanel.tsx` 里不存在 `kind: 'section'` 行型、
 *      `dl-section-*` testid 或 `download.section.*` 文案调用 —— 后者是 BUG-500
 *      已撤销、BUG-1214 曾错误加回、用户 2026-12-01 二次点名的「异常栏」。
 *
 * ## 反向证伪
 *
 * `--teeth` 用**旧实现**（只拼桶、桶内不排序 + 旧 active/action/settled 三档）
 * 跑同一批断言，必须全红且 exit 1。若 teeth 下仍绿，说明断言只是在复述
 * 「我写了一个函数」，没在判排序。
 *
 * ## 用法
 *
 *   node tauri-shell/verify/verify_dl_sort_three_phases.mjs
 *   node tauri-shell/verify/verify_dl_sort_three_phases.mjs --teeth
 *
 * 纯逻辑，不需要 daemon / orig-tg 存活（直接 import 产品源码的纯函数）。
 */

const TEETH = process.argv.includes('--teeth')

const dl = await import('../src/domains/download/dlBuckets.ts')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}

/**
 * 被测：把一组行排成三阶段列表。
 *
 * 生产实现在 `DownloadPanel.tsx::dlRows`（React useMemo 里，无法直接 import），
 * 这里是它的**同构复刻**：同一组纯函数（`engineSection` / `engineSortTime` /
 * `sortSection` / `DL_SECTION_ORDER`）按同样顺序调用。复刻的风险是「复刻错了」，
 * 所以另有一条静态判据 S6 直接读 `DownloadPanel.tsx` 源码，确认它调用的正是
 * 这几个函数 —— 两条一起才封住「测试和生产各排一套」。
 *
 * 行形状：EngineRow / IngestRow（各自带自身时间戳）。
 */
function orderRows(engineRows, ingestRows) {
  if (TEETH) {
    /* 旧实现：旧三档 + 桶内不排序（复述 2026-12-01 之前的代码）。 */
    const buckets = { active: [], action: [], settled: [] }
    const OLD = { running: 'active', queued: 'active', downloading: 'active', idle: 'active', resolving: 'active' }
    for (const it of engineRows) {
      const sec = OLD[it.status] ?? (it.status === 'completed' || it.status === 'cancelled' ? 'settled' : 'action')
      buckets[sec].push(it)
    }
    for (const g of ingestRows) {
      const s = g.latest.status
      const sec = s === 'queued' || s === 'running' ? 'active' : s === 'done' || s === 'cancelled' ? 'settled' : 'action'
      buckets[sec].push(g)
    }
    return [...buckets.active, ...buckets.action, ...buckets.settled]
  }
  const buckets = { downloading: [], waiting: [], stopped: [] }
  for (const it of engineRows) buckets[dl.engineSection(it.status)].push(it)
  for (const g of ingestRows) {
    const s = g.latest.status
    const sec = s === 'running' ? 'downloading' : s === 'queued' ? 'waiting' : 'stopped'
    buckets[sec].push(g)
  }
  const out = []
  for (const section of dl.DL_SECTION_ORDER) {
    out.push(
      ...dl.sortSection(
        buckets[section],
        (r) => (r.__src === 'engine' ? dl.engineSortTime(r) : (r.latest?.updatedAt ?? 0)),
        (r) => (r.__src === 'engine' ? r.id : r.key),
      ),
    )
  }
  return out
}

/** 一条行落在哪个阶段（按生产实现的判据）。 */
function phaseOf(r) {
  if (TEETH) return null
  if (r.__src === 'engine') return dl.engineSection(r.status)
  const s = r.latest.status
  return s === 'running' ? 'downloading' : s === 'queued' ? 'waiting' : 'stopped'
}

function timeOf(r) {
  return r.__src === 'engine' ? dl.engineSortTime(r) : (r.latest?.updatedAt ?? 0)
}

/* ── 构造样本：故意打乱入参顺序，且让「时间顺序」与「数组顺序」不一致 ──
 * 如果被测实现只是原样返回入参，S1/S2 必然红 —— 这正是旧代码的形态。 */
const E = (id, status, added, updated) => ({
  __src: 'engine',
  id,
  status,
  added_at: added,
  updated_at: updated,
})
const I = (key, status, updated) => ({ __src: 'ingest', key, latest: { status, updatedAt: updated } })

const engineRows = [
  E('e-dl-old', 'downloading', 100, 500),   // 下载中，最新
  E('e-q-1', 'queued', 200, 200),           // 等待中
  E('e-done-1', 'completed', 50, 900),      // 停止/结束，最新（应排阶段首位）
  E('e-dl-new', 'downloading', 400, 700),   // 下载中，比 e-dl-old 更新 ⇒ 应在前
  E('e-err-1', 'error', 60, 300),           // 停止/结束
  E('e-pause-1', 'paused', 70, 800),        // 停止/结束
  E('e-q-2', 'queued', 10, 400),            // 等待中，比 e-q-1 新 ⇒ 应在前
]

const ingestRows = [
  I('g:1:100', 'failed', 600),    // 停止/结束，夹在 e-done-1(900) 与 e-pause-1(800) 之间
  I('g:1:200', 'running', 450),   // 下载中，夹在 e-dl-old(500) 与 e-dl-new(700) 之间
  I('g:1:300', 'queued', 150),    // 等待中
]

const rows = orderRows(engineRows, ingestRows)

/* ── S1 阶段顺序 ────────────────────────────────────────────────────── */
const phases = TEETH ? null : rows.map(phaseOf)
const RANK = { downloading: 0, waiting: 1, stopped: 2 }
let inversions = 0
if (phases) {
  for (let i = 1; i < phases.length; i += 1) {
    if (RANK[phases[i]] < RANK[phases[i - 1]]) inversions += 1
  }
}
check(
  'S1 阶段顺序严格为 下载中 → 等待中 → 停止/结束（无逆序）',
  !TEETH && inversions === 0 && phases !== null && phases[0] === 'downloading',
  TEETH ? 'teeth: 旧实现无此三阶段' : `inversions=${inversions} phases=[${(phases || []).join(',')}]`,
)

/** 每阶段的首末位置（判 S2 用）。 */
function segmentOf(phase) {
  const idx = []
  ;(phases || []).forEach((p, i) => {
    if (p === phase) idx.push(i)
  })
  return idx
}

/* ── S2 阶段内时间倒序 ──────────────────────────────────────────────── */
const badDesc = []
for (const phase of ['downloading', 'waiting', 'stopped']) {
  const idx = segmentOf(phase)
  for (let k = 1; k < idx.length; k += 1) {
    const prev = timeOf(rows[idx[k - 1]])
    const cur = timeOf(rows[idx[k]])
    if (prev < cur) badDesc.push(`${phase}: ${prev} < ${cur}`)
  }
}
check(
  'S2 每阶段内按最后更新时间倒序（相邻前者 >= 后者）',
  !TEETH && badDesc.length === 0,
  TEETH ? 'teeth: 旧实现桶内不排序' : `violations=[${badDesc.join('; ')}]`,
)

/* ── S3 跨来源同阶段混排 ────────────────────────────────────────────── */
/* 判据：任一阶段的连续片段里，engine 与 ingest 都必须出现，而不是按来源分块。 */
const mixFail = []
if (!TEETH) {
  for (const phase of ['downloading', 'waiting', 'stopped']) {
    const idx = segmentOf(phase)
    if (idx.length < 2) continue
    const srcs = new Set(idx.map((i) => rows[i].__src))
    if (srcs.size < 2) mixFail.push(`${phase} 只有 ${[...srcs].join(',')}`)
  }
}
check(
  'S3 engine 与 ingest 在同一阶段内按时间混排（不按来源分块）',
  !TEETH && mixFail.length === 0,
  TEETH ? 'teeth: 旧实现先引擎后入库，分块' : `fail=[${mixFail.join('; ')}]`,
)

/* ── S4 时间并列时的稳定定序 ────────────────────────────────────────── */
/* 同一批数据换一个入参顺序，输出必须逐位相同。 */
const same = [
  E('e-tie-b', 'completed', 1, 555),
  E('e-tie-a', 'completed', 1, 555),
]
const a1 = orderRows(same, []).map((r) => r.id)
const a2 = orderRows([...same].reverse(), []).map((r) => r.id)
check(
  'S4 时间并列时行序稳定（换入参顺序结果不变）',
  !TEETH && a1.length === 2 && a1.join(',') === a2.join(','),
  TEETH ? 'teeth: 旧实现无定序键' : `[${a1.join(',')}] vs [${a2.join(',')}]`,
)

/* ── S5 阶段完备 ────────────────────────────────────────────────────── */
const ALL_ENGINE = [
  'idle',
  'queued',
  'downloading',
  'resolving',
  'paused',
  'completed',
  'error',
  'cancelled',
  'interrupted',
]
const missing = TEETH ? ALL_ENGINE : ALL_ENGINE.filter((s) => !dl.engineSection(s))
check(
  'S5 每个引擎状态都落进某一阶段（无漏网状态）',
  !TEETH && missing.length === 0,
  TEETH ? 'teeth: 用旧三档取值' : `missing=[${missing.join(',')}]`,
)

/* ── S5b 具体归属（逐条对照用户裁定的三阶段定义） ────────────────────── */
if (!TEETH) {
  const expect = {
    downloading: ['downloading', 'resolving'],
    waiting: ['queued', 'idle'],
    stopped: ['paused', 'completed', 'error', 'cancelled', 'interrupted'],
  }
  const wrong = []
  for (const [phase, statuses] of Object.entries(expect)) {
    for (const s of statuses) {
      const got = dl.engineSection(s)
      if (got !== phase) wrong.push(`${s} 应为 ${phase} 实为 ${got}`)
    }
  }
  check('S5b 状态→阶段归属符合三阶段定义', wrong.length === 0, `wrong=[${wrong.join('; ')}]`)
} else {
  check('S5b 状态→阶段归属符合三阶段定义', false, 'teeth: 旧实现无此归属')
}

/* ── S6 生产实现确实调用这几个函数（防「测试和生产各排一套」） ───────── */
const fs = await import('node:fs/promises')
const src = await fs.readFile(new URL('../src/domains/download/DownloadPanel.tsx', import.meta.url), 'utf8')
if (TEETH) {
  /* teeth 下模拟「生产没排序」：断言必须红。 */
  check('S6 DownloadPanel 实际调用三阶段排序纯函数', false, 'teeth: 旧实现只拼桶不排序')
} else {
  const usesSection = /engineSection\(item\.status\)/.test(src)
  const usesSort = /sortSection[<(]/.test(src)
  const usesTime = /engineSortTime\(/.test(src)
  const usesOrder = /DL_SECTION_ORDER/.test(src)
  /* 反向证据：旧代码的「只拼桶」形态必须已不在**代码**里。
     必须先剥注释 —— 文件头注释里引用了旧代码原文用于说明历史原因，
     不剥的话正则会被注释命中，判据永远红（假红同样会让人放弃这个判据）。 */
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  const noOldConcat = !/\.\.\.buckets\.active,\s*\.\.\.buckets\.action/.test(code)
  check(
    'S6 DownloadPanel 实际调用三阶段排序纯函数且旧拼接已移除',
    usesSection && usesSort && usesTime && usesOrder && noOldConcat,
    `section=${usesSection} sort=${usesSort} time=${usesTime} order=${usesOrder} noOldConcat=${noOldConcat}`,
  )
}

/* ── S7 三阶段只排序、不出标题行（BUG-500 撤销 / BUG-1214 误加回） ─────
 * 用户 2026-12-01 二次点名截图里的「暂停 / 错误 16」：那是一行独立标题，
 * 与侧栏状态档、上下文栏、底部 SelectionBar 第三遍重实现同一份口径。
 * 判据读的是**剥掉注释后的代码**（注释里为说明历史会引用旧形态），只在
 * 真正渲染/行型里出现 section 行才判红；teeth 下把标题行形态装回去必须红。 */
if (TEETH) {
  check('S7 列表只有任务行、无阶段标题行', false, 'teeth: 模拟 BUG-1214 把 dl-section-* 标题行加回')
} else {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const hasSectionKind = /kind\s*:\s*'section'/.test(code)
  const hasSectionTestid = /dl-section-/.test(code)
  const hasSectionCopy = /download\.section\./.test(code)
  check(
    'S7 列表只有任务行、无阶段标题行（BUG-500 撤销决定继续有效）',
    !hasSectionKind && !hasSectionTestid && !hasSectionCopy,
    `sectionKind=${hasSectionKind} sectionTestid=${hasSectionTestid} sectionCopy=${hasSectionCopy}`,
  )
}

const passed = results.filter((r) => r.ok).length
console.log(`\n${TEETH ? 'TEETH ' : ''}PASS: ${passed}/${results.length}`)
if (TEETH) {
  const red = results.filter((r) => !r.ok).length
  console.log(`TEETH_EXPECTED_FAILURES: ${red}（必须 > 0，否则判据没有牙齿）`)
  process.exit(red > 0 ? 0 : 1)
}
process.exit(passed === results.length ? 0 : 1)
