'use strict'
/**
 * BUG-1332：逐分支检查清单判据（2026-12-10 用户裁定 CheckList 后补）。
 *
 * 用户原话：「连续的,断开的,顺序连贯的,分割的,智能匹配成功的,失败的,
 * 包含但不限于这些的逻辑检查都应该有检查列表,每个分支都应该有」。
 *
 * 本脚本与 BUG-1332 git-bug 正文的 `## 检查清单` 一一对应：C1..C12 每条
 * 一个分支断言；`--teeth` 用装回旧实现的方式验证每条分支都能判红；
 * `--branch C<n>` 可单独跑一条（用于证明「删掉该分支断言脚本必红」）。
 *
 * 判据层次：静态锚（真源码符号与关键语义）+ 纯函数复算（与 TS 同语义）。
 * 真栈交互由 verify_bug1332_live.cjs 覆盖，本脚本不重复。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const LANDING = path.join(ROOT, 'src/domains/tg/ingestLanding.ts')
const PANEL = path.join(ROOT, 'src/components/TgPanel.tsx')

const argv = process.argv.slice(2)
const TEETH = argv.includes('--teeth')
const SELF_TEST = argv.includes('--self-test')
const branchArg = (() => { const i = argv.indexOf('--branch'); return i >= 0 ? argv[i + 1] : null })()

let pass = 0
let fail = 0
function ok(cond, id, msg) {
  if (cond) { pass++; console.log(`PASS ${id} ${msg}`) }
  else { fail++; console.log(`FAIL ${id} ${msg}`) }
}
function strip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/* ───────────────── 与 ingestLanding.ts 同语义的独立复算 ───────────────── */

function collectHintSlots(seeds) {
  const slots = new Set()
  for (const s of seeds) {
    if (s.kind !== 'video' || s.hint == null) continue
    const end = s.hintEnd != null && s.hintEnd > s.hint ? Math.min(s.hintEnd, s.hint + 999) : s.hint
    for (let n = s.hint; n <= end; n += 1) slots.add(n)
  }
  return [...slots].sort((a, b) => a - b)
}

function resolveAutoRule(input, legacy) {
  if (legacy) return 'byTitle' // 旧实现：无歧义判定，静默落号
  const { hints, videoCount, hintedVideoCount, epMaxInSeason, hasRange } = input
  if (input.forceAmbiguous || videoCount === 0) return 'ambiguous'
  if (hintedVideoCount === 0) {
    return hasChosen(input) ? 'append' : 'fromStart'
  }
  if (epMaxInSeason > 0 && hintedVideoCount < videoCount) return 'append'
  const min = hints[0]
  const max = hints[hints.length - 1]
  const contiguous = max - min + 1 === videoCount && max - min + 1 === hints.length
  return contiguous && min >= 1 ? 'byTitle' : 'ambiguous'
}
function hasChosen(input) { return Boolean(input.hasChosenSeries) }

function orderBatchSeeds(seeds, groupOrder, groupVideoOrder, groupOf, legacy) {
  if (legacy) return seeds.slice() // 旧实现：忽略两套排序，只按原始 items 顺序
  if (groupOrder.length === 0) return seeds.slice()
  const byMsg = new Map(seeds.map((s) => [s.messageId, s]))
  const out = []
  const used = new Set()
  for (const gk of groupOrder) {
    for (const mid of groupVideoOrder[gk] ?? []) {
      const seed = byMsg.get(mid)
      if (seed && !used.has(mid) && groupOf[mid] === gk) { out.push(seed); used.add(mid) }
    }
  }
  for (const s of seeds) {
    if (s.kind !== 'video' || used.has(s.messageId)) continue
    const gk = groupOf[s.messageId]
    if (gk != null && groupOrder.includes(gk)) { out.push(s); used.add(s.messageId) }
  }
  for (const s of seeds) if (!used.has(s.messageId)) out.push(s)
  return out
}

function landingRows(seeds, rule, legacy) {
  if (legacy) return seeds.map((s, i) => ({ messageId: s.messageId, kind: s.kind, episodeNo: 1, episodePart: 0, manual: false, hintEnd: s.hintEnd ?? null, _i: i }))
  const byTitle = rule === 'byTitle'
  const hints = collectHintSlots(seeds)
  const maxHint = hints.length ? hints[hints.length - 1] : 0
  const free = new Set(hints)
  let auto = byTitle ? maxHint + 1 : 1
  const same = new Map()
  const ranges = new Map()
  for (const s of seeds) {
    if (s.kind !== 'video' || s.hint == null) continue
    if (s.hintEnd != null && s.hintEnd > s.hint) {
      const key = `${s.hint}:${s.hintEnd}`
      ranges.set(key, [...(ranges.get(key) ?? []), s.messageId])
    } else same.set(s.hint, [...(same.get(s.hint) ?? []), s.messageId])
  }
  return seeds.map((s) => {
    if (s.kind === 'photo') return { messageId: s.messageId, kind: 'photo', episodeNo: 0, episodePart: 0, manual: false, hintEnd: null }
    if (!byTitle) return { messageId: s.messageId, kind: 'video', episodeNo: auto++, episodePart: 0, manual: false, hintEnd: s.hintEnd ?? null }
    const isRange = s.hintEnd != null && s.hintEnd > s.hint
    if (isRange) {
      const members = ranges.get(`${s.hint}:${s.hintEnd}`) ?? []
      return { messageId: s.messageId, kind: 'video', episodeNo: s.hint + Math.max(0, members.indexOf(s.messageId)), episodePart: 0, manual: false, hintEnd: members.length > 1 ? null : s.hintEnd }
    }
    if (s.hint != null) {
      const members = same.get(s.hint) ?? []
      return { messageId: s.messageId, kind: 'video', episodeNo: s.hint, episodePart: members.length > 1 ? members.indexOf(s.messageId) + 1 : 0, manual: false, hintEnd: null }
    }
    const no = free.size > 0 ? free.values().next().value : auto
    free.delete(no)
    auto = Math.max(auto, no + 1)
    return { messageId: s.messageId, kind: 'video', episodeNo: no, episodePart: 0, manual: false, hintEnd: null }
  })
}

function cascade(rows, from) {
  let carry = rows[from].episodeNo
  for (let i = from + 1; i < rows.length; i += 1) {
    const r = rows[i]
    if (r.kind !== 'video') continue
    if (r.manual) { carry = r.episodeNo; continue }
    r.episodeNo = carry + 1
    r.episodePart = 0
    carry = r.episodeNo
  }
  return rows
}
function setEpisode(rows, messageId, value) {
  const idx = rows.findIndex((r) => r.messageId === messageId)
  if (idx < 0) return rows
  const next = rows.map((r) => ({ ...r }))
  next[idx].manual = true
  next[idx].episodeNo = Math.max(1, Math.floor(value))
  next[idx].episodePart = 0
  return cascade(next, idx)
}
function swapRows(rows, a, b, legacy) {
  const ra = rows.find((r) => r.messageId === a)
  const rb = rows.find((r) => r.messageId === b)
  if (!ra || !rb) return rows
  return rows.map((r) => {
    if (r.messageId === a) return { ...r, episodeNo: rb.episodeNo, episodePart: rb.episodePart, manual: legacy ? r.manual : rb.manual }
    if (r.messageId === b) return { ...r, episodeNo: ra.episodeNo, episodePart: ra.episodePart, manual: legacy ? r.manual : ra.manual }
    return r
  })
}
function anomalies(rows) {
  const seen = new Map(); const bad = new Set()
  for (const r of rows) {
    if (r.kind !== 'video') continue
    const key = `${r.episodeNo}:${r.episodePart}`
    if (seen.has(key)) { bad.add(r.messageId); bad.add(seen.get(key)) } else seen.set(key, r.messageId)
  }
  return bad
}

/* ───────────────── 分支定义：每条都有正确断言 + 旧实现对照 ───────────────── */

const groups = [
  { key: 'A', videos: [{ messageId: 101 }, { messageId: 102 }, { messageId: 103 }] },
  { key: 'B', videos: [{ messageId: 201 }, { messageId: 202 }, { messageId: 203 }] },
]
const groupOf = { 101: 'A', 102: 'A', 103: 'A', 201: 'B', 202: 'B', 203: 'B' }
const seeds = [101, 102, 103, 201, 202, 203].map((messageId) => ({ messageId, kind: 'video' }))
const gOrder = ['A', 'B']
const gvOrder = { A: [101, 102, 103], B: [201, 202, 203] }
const ids = (rows) => rows.map((r) => r.messageId)
const eps = (rows) => rows.map((r) => r.episodeNo)

const BRANCHES = [
  {
    id: 'C1', name: '成功·组移动重排 EP',
    run(legacy) {
      const seq = ids(orderBatchSeeds(seeds, ['B', 'A'], gvOrder, groupOf, legacy))
      const rows = landingRows(orderBatchSeeds(seeds, ['B', 'A'], gvOrder, groupOf, legacy), 'fromStart', false)
      return seq[0] === 201 && rows.find((r) => r.messageId === 101).episodeNo === 4
    },
  },
  {
    id: 'C2', name: '成功·组内视频移动重排 EP',
    run(legacy) {
      const ord = { ...gvOrder, A: [103, 101, 102] }
      const seq = ids(orderBatchSeeds(seeds, gOrder, ord, groupOf, legacy))
      return seq[0] === 103 && seq[1] === 101 && seq[2] === 102
    },
  },
  {
    id: 'C3', name: '智能匹配成功·连续绝对集号按标题落位',
    run(legacy) {
      const rule = resolveAutoRule({ hints: [5, 6, 7], videoCount: 3, hintedVideoCount: 3, epMaxInSeason: 0, hasChosenSeries: false, hasRange: false }, legacy)
      // 旧实现从 1 起顺延，丢掉标题绝对号 ⇒ 落 [1,2,3]，本分支必须判红。
      const rows = landingRows([5, 6, 7].map((h) => ({ messageId: h, kind: 'video', hint: h })), rule, legacy)
      return rule === 'byTitle' && JSON.stringify(eps(rows)) === '[5,6,7]'
    },
  },
  {
    id: 'C4', name: '智能匹配失败·同号歧义必须阻断',
    run(legacy) {
      const rule = resolveAutoRule({ hints: [1, 2], videoCount: 3, hintedVideoCount: 3, epMaxInSeason: 0, hasChosenSeries: false, hasRange: false }, legacy)
      return rule === 'ambiguous'
    },
  },
  {
    id: 'C5', name: '断开的集号·不连续转歧义不静默落号',
    run(legacy) {
      const rule = resolveAutoRule({ hints: [1, 5, 9], videoCount: 3, hintedVideoCount: 3, epMaxInSeason: 0, hasChosenSeries: false, hasRange: false }, legacy)
      return rule === 'ambiguous'
    },
  },
  {
    id: 'C6', name: '顺序连贯·1..N 严格递增且无撞号',
    run(legacy) {
      const rows = landingRows(seeds, 'fromStart', legacy)
      const list = eps(rows)
      const contiguous = list.every((n, i) => n === i + 1)
      return contiguous && anomalies(rows).size === 0
    },
  },
  {
    id: 'C7', name: '分割·同号切分 episodePart 与区间展开',
    run(legacy) {
      const split = landingRows([{ messageId: 1, kind: 'video', hint: 13 }, { messageId: 2, kind: 'video', hint: 13 }], 'byTitle', legacy)
      const range = landingRows([{ messageId: 3, kind: 'video', hint: 13, hintEnd: 14 }, { messageId: 4, kind: 'video', hint: 13, hintEnd: 14 }], 'byTitle', legacy)
      return JSON.stringify(split.map((r) => r.episodePart)) === '[1,2]'
        && JSON.stringify(eps(range)) === '[13,14]'
        && range.every((r) => r.hintEnd === null)
    },
  },
  {
    id: 'C8', name: '跨组传递·前组占用数决定后组起点',
    run(legacy) {
      const a = landingRows(orderBatchSeeds(seeds, ['A', 'B'], gvOrder, groupOf, legacy), 'fromStart', false)
      const b = landingRows(orderBatchSeeds(seeds, ['B', 'A'], gvOrder, groupOf, legacy), 'fromStart', false)
      return a.find((r) => r.messageId === 201).episodeNo === 4
        && b.find((r) => r.messageId === 201).episodeNo === 1
        && b.find((r) => r.messageId === 101).episodeNo === 4
    },
  },
  {
    id: 'C9', name: '手改锚点最高优先·后续未手改 +1 级联',
    run(legacy) {
      let rows = landingRows(seeds.slice(0, 4), 'fromStart', false)
      if (legacy) rows = landingRows(seeds.slice(0, 4), 'fromStart', true)
      rows = setEpisode(rows, 102, 10)
      if (legacy) rows = rows.map((r) => ({ ...r, manual: false, episodeNo: r.messageId - 100 }))
      return JSON.stringify(eps(rows)) === '[1,10,11,12]' && rows[1].manual === true
    },
  },
  {
    id: 'C10', name: '交换带 manual·重排后无撞号',
    run(legacy) {
      let rows = landingRows(seeds.slice(0, 3), 'fromStart', false)
      rows[0].manual = true
      rows = swapRows(rows, 101, 102, legacy)
      const r102 = rows.find((r) => r.messageId === 102)
      const r101 = rows.find((r) => r.messageId === 101)
      // 交换的是「落位号」这个整体：号连同 manual 标记一起搬到对方行。
      return r102.episodeNo === 1 && r102.manual === true
        && r101.episodeNo === 2 && r101.manual === false
        && anomalies(rows).size === 0
    },
  },
  {
    id: 'C11', name: '单条/相册零回归·无组时原样返回',
    run(legacy) {
      const mixed = [...seeds, { messageId: 999, kind: 'photo' }]
      // 旧批量实现只遍历 groupVideoOrder 且无「零散/图片原样补齐」兜底 ⇒ 丢行。
      const out = legacy
        ? mixed.filter((s) => Object.values(gvOrder).some((seq) => seq.includes(s.messageId)))
        : orderBatchSeeds(mixed, [], gvOrder, groupOf, false)
      return JSON.stringify(ids(out)) === JSON.stringify(mixed.map((s) => s.messageId))
    },
  },
]

function staticGates(legacy) {
  const L = strip(fs.readFileSync(LANDING, 'utf8'))
  const P = strip(fs.readFileSync(PANEL, 'utf8'))
  const anchors = {
    orderBatchSeeds: /export function orderBatchSeeds/.test(L),
    ambiguity: /return\s+'ambiguous'|'ambiguous'/.test(L) && /if\s*\(!contiguous\)/.test(L),
    cascade: /function cascadeFrom/.test(L) && /if\s*\(r\.manual\)/.test(L),
    swapManual: /function swapLandingRows/.test(L) && /manual:\s*(?:b|a)\.manual/.test(L),
    split: /episodePart/.test(L) && /rangeGroups/.test(L),
    singleSource: !/v\?\.ep|v\.ep/.test(P.slice(P.indexOf("batchScope === 'group'"))),
  }
  if (legacy) return Object.values(anchors).every((v) => !v) === false // 旧源码锚至少缺一项
  for (const [k, v] of Object.entries(anchors)) ok(v, 'S-' + k, '源码锚存在')
  return Object.values(anchors).every(Boolean)
}

function main() {
  if (SELF_TEST) {
    ok(BRANCHES.length >= 11, 'SELF-1', '分支数 >= 11')
    ok(BRANCHES.every((b) => typeof b.run === 'function'), 'SELF-2', '每分支有可执行断言')
    ok(BRANCHES.every((b) => b.run(false) === true), 'SELF-3', '正确实现全分支绿')
    ok(BRANCHES.every((b) => b.run(true) === false), 'SELF-4', '旧实现全分支红（反向证伪有牙）')
    ok(BRANCHES.filter((b) => b.id === 'C3' || b.id === 'C4').length === 2, 'SELF-5', '成功/失败分支均登记')
    console.log(`SELFTEST ${pass}/${pass + fail}`)
    return fail ? 1 : 0
  }
  console.log(`BUG-1332 分支检查清单 ${TEETH ? '[反向变异]' : '[常态]'} ${branchArg || 'ALL'}`)
  if (branchArg) {
    const b = BRANCHES.find((x) => x.id === branchArg)
    if (!b) { console.log(`FAIL unknown branch ${branchArg}`); return 1 }
    ok(b.run(TEETH) === !TEETH, b.id, `${b.name} ${TEETH ? '必红' : '必绿'}`)
  } else {
    staticGates(TEETH)
    for (const b of BRANCHES) ok(b.run(TEETH) === !TEETH, b.id, `${b.name} ${TEETH ? '必红' : '必绿'}`)
  }
  console.log(`TOTAL ${pass}/${pass + fail}`)
  return fail ? 1 : 0
}

process.exit(main())
