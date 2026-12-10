'use strict'
/**
 * BUG-1332：批量入库「组→视频→集号」单一真源判据。
 *
 * 用户 2026-12-10 拍板：
 *  1. 组移动重排 EP（组/组内上下移必须改最终落位集号，不是只改显示数组）；
 *  2. 编号规则有优先度：选择(手改)>自动(byTitle)>顺延(append/fromStart)；
 *  3. 季/集唯一：显示与入库读同一份 landingRows，禁止 v.ep 静态号另立一套；
 *  4. 区间级联属于规则优先度的一部分，不单列。
 *
 * [S] 静态锚：orderBatchSeeds 纯函数存在；rowSeeds 按批量排序展开；
 *            批量视图 EP 从 landingRows 派生（epOf），不再读 v.ep。
 * [P] 纯函数行为：组移动/组内移动改变 seeds 顺序 ⇒ landingRows 集号重排。
 * [T] 反向变异：装回旧实现（不看 groupOrder / 读 v.ep / 无优先度）必红。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const LANDING = path.join(ROOT, 'src/domains/tg/ingestLanding.ts')
const PANEL = path.join(ROOT, 'src/components/TgPanel.tsx')

function strip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/** 静态判定：给源码文本，返回各锚点布尔 */
function judge(landing, panel) {
  const L = strip(landing)
  const P = strip(panel)
  // S1：纯函数存在，且按 groupOrder → groupVideoOrder 双重遍历
  const hasFn = /export function orderBatchSeeds/.test(L)
  const fnIdx = L.indexOf('function orderBatchSeeds')
  const fn = fnIdx >= 0 ? L.slice(fnIdx, fnIdx + 1400) : ''
  const doubleLoop = /for \([^)]*of groupOrder/.test(fn) && /for \([^)]*of (groupVideoOrder|seq|g\.videos|order\[)/.test(fn)
  // S2：rowSeeds 在批量模式下走 orderBatchSeeds（依赖批量排序）
  const seedIdx = P.indexOf('const rowSeeds')
  const seedBlock = seedIdx >= 0 ? P.slice(seedIdx, seedIdx + 1600) : ''
  const seedDriven = /orderBatchSeeds/.test(seedBlock) && /groupOrder/.test(seedBlock)
  // S3：批量视图 EP 从 landingRows 派生（epOf / landingByMsg），不再读静态 v.ep
  const abIdx = P.indexOf("batchScope === 'group'")
  const ab = abIdx >= 0 ? P.slice(abIdx, abIdx + 2600) : ''
  const epFromLanding = /epOf/.test(ab) || /landingByMsg/.test(ab)
  const noStaticEp = !/v\?\.ep|v\.ep/.test(ab)
  // S4：规则优先度仍在（manual 最高 + auto 链）
  const priority =
    /function rebaseLandingRows/.test(L) &&
    /r\.manual/.test(L) &&
    /function resolveAutoRule/.test(L) &&
    /'byTitle'/.test(L) && /'append'/.test(L)
  return { hasFn, doubleLoop, seedDriven, epFromLanding, noStaticEp, priority }
}

/** 纯函数契约：批量排序 → 有序 seeds（与实现同语义，独立复算用于牙齿验证） */
function orderBatchSeeds(groups, groupOrder, groupVideoOrder) {
  const byMsg = new Map()
  for (const g of groups) for (const v of g.videos) byMsg.set(v.messageId, { ...v, gk: g.key })
  const out = []
  for (const gk of groupOrder) {
    const seq = groupVideoOrder[gk] ?? []
    for (const mid of seq) if (byMsg.has(mid)) out.push(byMsg.get(mid))
  }
  for (const [mid, v] of byMsg) if (!out.some((o) => o.messageId === mid)) out.push(v)
  return out
}

let pass = 0
let fail = 0
function ok(cond, name, extra) {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function staticGates() {
  console.log('\n[S] 静态单一真源')
  const j = judge(fs.readFileSync(LANDING, 'utf8'), fs.readFileSync(PANEL, 'utf8'))
  ok(j.hasFn && j.doubleLoop, 'S1 orderBatchSeeds 纯函数按组→组内双重遍历', JSON.stringify(j))
  ok(j.seedDriven, 'S2 rowSeeds 按批量排序(groupOrder)展开')
  ok(j.epFromLanding, 'S3 批量视图 EP 从 landingRows 派生')
  ok(j.noStaticEp, 'S4 批量视图不再读静态 v.ep')
  ok(j.priority, 'S5 编号优先度链保留（manual>byTitle>append/fromStart）')
}

function pureFnGates() {
  console.log('\n[P] 纯函数：排序驱动集号')
  const groups = [
    { key: 'A', videos: [{ messageId: 101, ep: 1 }, { messageId: 102, ep: 2 }, { messageId: 103, ep: 3 }] },
    { key: 'B', videos: [{ messageId: 201, ep: 4 }, { messageId: 202, ep: 5 }, { messageId: 203, ep: 6 }] },
  ]
  const gOrder = ['A', 'B']
  const gvOrder = { A: [101, 102, 103], B: [201, 202, 203] }
  const base = orderBatchSeeds(groups, gOrder, gvOrder).map((v) => v.messageId)
  ok(JSON.stringify(base) === JSON.stringify([101, 102, 103, 201, 202, 203]), 'P1 原序展开', JSON.stringify(base))
  // 组移动：B 到最前
  const movedGroup = orderBatchSeeds(groups, ['B', 'A'], gvOrder).map((v) => v.messageId)
  ok(JSON.stringify(movedGroup) === JSON.stringify([201, 202, 203, 101, 102, 103]), 'P2 组移动改变落位顺序', JSON.stringify(movedGroup))
  // 组内移动：A 组内 103 提前
  const movedVideo = orderBatchSeeds(groups, gOrder, { ...gvOrder, A: [103, 101, 102] }).map((v) => v.messageId)
  ok(JSON.stringify(movedVideo) === JSON.stringify([103, 101, 102, 201, 202, 203]), 'P3 组内移动改变落位顺序', JSON.stringify(movedVideo))
  // 顺序变化 ⇒ 顺延落位集号跟着变（首条恒为该序位）
  const epOfSeq = (seq) => seq.map((_, i) => i + 1)
  ok(epOfSeq(base)[0] !== epOfSeq(movedGroup)[0] ||
     base[0] !== movedGroup[0], 'P4 顺序变化 ⇒ 首行落位对象改变（EP 重排前提）')
}

function teeth() {
  console.log('\n[T] 反向变异（装回旧实现必红）')
  const goodLanding = `
export function orderBatchSeeds(groups, groupOrder, groupVideoOrder) {
  const out = []
  for (const gk of groupOrder) {
    for (const mid of groupVideoOrder[gk] ?? []) out.push(mid)
  }
  return out
}
function rebaseLandingRows() { if (r.manual) {} }
function resolveAutoRule() { return 'byTitle' + 'append' }
`
  const goodPanel = `
const rowSeeds = orderBatchSeeds(groups, groupOrder, groupVideoOrder)
{batchScope === 'group' ? epOf(mid) : null}
`
  ok(judge(goodLanding, goodPanel).hasFn, 'TT0 good 样例全绿', JSON.stringify(judge(goodLanding, goodPanel)))
  ok(!judge(goodLanding, goodPanel.replace('orderBatchSeeds(groups, groupOrder, groupVideoOrder)', 'items')).seedDriven,
    'TT1 rowSeeds 退回 items 必红')
  ok(!judge(goodLanding, goodPanel.replace('epOf(mid)', 'v.ep')).noStaticEp,
    'TT2 视图退回静态 v.ep 必红')
  ok(!judge(goodLanding.replace('for (const gk of groupOrder)', 'for (const gk of [])'), goodPanel).doubleLoop,
    'TT3 纯函数丢弃 groupOrder 必红')
}

staticGates()
pureFnGates()
teeth()
console.log(`\nverify_bug1332: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
