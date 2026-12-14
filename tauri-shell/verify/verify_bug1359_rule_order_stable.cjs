#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1359 / 收集规则「进入 → 点击 → 顺序不变」）：
 *
 *   S1 排序派生抽成纯函数 `deriveRuleOrder`（可被单测真跑，不靠正则自证）
 *   S2 `readFilterIds` 不再作为排序键（点击只影响绿点/已读态）
 *   S3 TgPanel 用 `ruleSeqRef` 承接本次挂载的稳定顺序
 *   S4 点击处理不写排序容器
 *   S5 绿点显示 = 有 newHits 且未读
 *
 *   B1 进入：绿标在前，其余按 id
 *   B2 点击（newHits 归零）：顺序完全一致
 *   B3 运行中新绿标 0→>0：前插到顶，其余相对顺序不动
 *   B4 新规则出现：追加尾部，不打乱已有
 *   B5 规则消失：移除，其余不动
 *   B6 服务端回拉 newHits 全 0：顺序不变
 *   B7 幂等：同输入重复调用结果一致（StrictMode 双调用安全）
 *
 * Run: node tauri-shell/verify/verify_bug1359_rule_order_stable.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log('PASS ' + name)
  } else {
    fail += 1
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''))
  }
}

const PANEL_REL = 'tauri-shell/src/components/TgPanel.tsx'
const ORDER_REL = 'tauri-shell/src/domains/tg/ruleOrder.ts'
const PANEL = exists(PANEL_REL) ? read(PANEL_REL) : ''
const ORDER_SRC = exists(ORDER_REL) ? read(ORDER_REL) : ''

/** 真跑 TS 纯函数；失败返回 null，让行为断言全红而不是抛异常。 */
function loadDerive(src) {
  if (!src) return null
  try {
    const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
    const js = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText
    const mod = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function('exports', 'module', 'require', js)(mod.exports, mod, require)
    return typeof mod.exports.deriveRuleOrder === 'function' ? mod.exports.deriveRuleOrder : null
  } catch (e) {
    console.log('  (deriveRuleOrder 加载失败: ' + e.message + ')')
    return null
  }
}

const derive = loadDerive(ORDER_SRC)

// ── 结构断言 ────────────────────────────────────────────────────────────────
ok('S1 排序派生是纯函数 deriveRuleOrder', Boolean(derive) && /export function deriveRuleOrder/.test(ORDER_SRC))

const shownStart = PANEL.indexOf('const shownRules = useMemo')
const shown = shownStart >= 0 ? PANEL.slice(shownStart, shownStart + 2600) : ''
ok(
  'S2 readFilterIds 不再作为排序键',
  shown.length > 0 && !/readFilterIds/.test(shown),
  shown.length === 0 ? '未找到 shownRules' : 'shownRules 仍读 readFilterIds',
)
ok('S3 TgPanel 用 ruleSeqRef 承接稳定顺序', /ruleSeqRef/.test(PANEL) && /deriveRuleOrder/.test(PANEL))
ok(
  'S4 点击处理不写排序容器',
  /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(PANEL)
    && !/ruleSeqRef\.current\s*=/.test(PANEL.slice(PANEL.indexOf('onClick={() => {'), PANEL.indexOf('onClick={() => {') + 900)),
)
ok(
  'S5 绿点显示 = 有 newHits 且未读',
  /\(f\.newHits \?\? 0\) > 0 && !readFilterIds\.has\(f\.id\)/.test(PANEL),
)

// ── 行为断言（真跑纯函数） ───────────────────────────────────────────────────
const ids = (state) => (state && Array.isArray(state.order) ? state.order.join(',') : String(state))

if (!derive) {
  for (const name of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7']) {
    ok(name + ' 纯函数行为', false, 'deriveRuleOrder 不可用')
  }
} else {
  const seed = [
    { id: 11, newHits: 3 },
    { id: 12, newHits: 0 },
    { id: 13, newHits: 7 },
    { id: 14, newHits: 0 },
  ]
  const s0 = derive(null, seed)
  ok('B1 进入时绿标在前、其余按 id', ids(s0) === '11,13,12,14', ids(s0))

  // 点击 11：newHits 归零（readFilterIds 不进纯函数，只模拟数据变化）
  const clicked = seed.map((x) => (x.id === 11 ? { ...x, newHits: 0 } : x))
  const s1 = derive(s0, clicked)
  ok('B2 点击后顺序完全一致', ids(s1) === ids(s0), `${ids(s0)} -> ${ids(s1)}`)

  // 运行中 14 由 0 变绿：应前插到顶，其余相对顺序不动
  const fresh = clicked.map((x) => (x.id === 14 ? { ...x, newHits: 2 } : x))
  const s2 = derive(s1, fresh)
  ok('B3 新绿标前插到顶、其余不动', ids(s2) === '14,11,13,12', ids(s2))

  // 新规则 15 出现：追加尾部
  const added = [...fresh, { id: 15, newHits: 0 }]
  const s3 = derive(s2, added)
  ok('B4 新规则追加尾部', ids(s3) === '14,11,13,12,15', ids(s3))

  // 规则 13 消失：移除，其余不动
  const removed = added.filter((x) => x.id !== 13)
  const s4 = derive(s3, removed)
  ok('B5 规则消失只移除自身', ids(s4) === '14,11,12,15', ids(s4))

  // 服务端回拉 newHits 全 0：顺序不变
  const allRead = removed.map((x) => ({ ...x, newHits: 0 }))
  const s5 = derive(s4, allRead)
  ok('B6 回拉 newHits 全 0 顺序不变', ids(s5) === ids(s4), `${ids(s4)} -> ${ids(s5)}`)

  // 幂等：同输入重复调用
  const again = derive(s5, allRead)
  ok('B7 同输入重复调用幂等', ids(again) === ids(s5), `${ids(s5)} -> ${ids(again)}`)
}

// ── 反向证伪 ────────────────────────────────────────────────────────────────
if (process.argv.includes('--teeth') && derive) {
  const clone = (s) => JSON.parse(JSON.stringify(s))
  const run = (fn) => {
    try {
      const seed = [
        { id: 11, newHits: 3 },
        { id: 12, newHits: 0 },
        { id: 13, newHits: 7 },
        { id: 14, newHits: 0 },
      ]
      const s0 = fn(null, seed)
      const clicked = seed.map((x) => (x.id === 11 ? { ...x, newHits: 0 } : x))
      const s1 = fn(clone(s0), clicked)
      const fresh = clicked.map((x) => (x.id === 14 ? { ...x, newHits: 2 } : x))
      const s2 = fn(clone(s1), fresh)
      return { s0: ids(s0), s1: ids(s1), s2: ids(s2) }
    } catch {
      return { s0: 'ERR', s1: 'ERR', s2: 'ERR' }
    }
  }

  // 变异 1：每次按 newHits 重排（旧「动态三档」本质）——进入置顶仍对，但点击
  // 把 newHits 归零后该行立刻下沉，B2 必须红。
  const rerank = (prev, active) => {
    const rank = (x) => ((x.newHits ?? 0) > 0 ? 0 : 1)
    return {
      order: [...active].sort((a, b) => rank(a) - rank(b) || a.id - b.id).map((x) => x.id),
      greenSeen: [],
    }
  }
  const m1 = run(rerank)
  ok('牙齿 每次按 newHits 重排必须红', m1.s1 !== m1.s0, JSON.stringify(m1))

  // 变异 2：不做新绿标前插
  const noUnshift = (prev, active) => {
    const activeIds = new Set(active.map((x) => x.id))
    const base = prev && Array.isArray(prev.order) ? prev.order.filter((id) => activeIds.has(id)) : []
    const known = new Set(base)
    for (const x of [...active].sort((a, b) => a.id - b.id)) {
      if (!known.has(x.id)) {
        base.push(x.id)
        known.add(x.id)
      }
    }
    return { order: base, greenSeen: [] }
  }
  const m2 = run(noUnshift)
  ok('牙齿 去掉新绿标前插必须红', m2.s2 !== '14,11,13,12', JSON.stringify(m2))

  // 变异 3：不清理已消失的 id
  const noPrune = (prev, active) => {
    const base = prev && Array.isArray(prev.order) ? [...prev.order] : []
    const known = new Set(base)
    for (const x of [...active].sort((a, b) => a.id - b.id)) {
      if (!known.has(x.id)) {
        base.push(x.id)
        known.add(x.id)
      }
    }
    return { order: base, greenSeen: [] }
  }
  const pruned = (() => {
    try {
      const seed = [{ id: 11, newHits: 0 }, { id: 12, newHits: 0 }]
      const s0 = derive(null, seed)
      const s1 = derive(s0, [{ id: 12, newHits: 0 }])
      return ids(s1)
    } catch {
      return 'ERR'
    }
  })()
  const m3 = (() => {
    try {
      const seed = [{ id: 11, newHits: 0 }, { id: 12, newHits: 0 }]
      const s0 = noPrune(null, seed)
      const s1 = noPrune(s0, [{ id: 12, newHits: 0 }])
      return ids(s1)
    } catch {
      return 'ERR'
    }
  })()
  ok('牙齿 不清理消失 id 必须红', m3 !== pruned, `pruned=${pruned} mutant=${m3}`)

  // 变异 4：初始化不把绿标提前（全按 id）
  const m4 = run((prev, active) => ({
    order: [...active].map((x) => x.id).sort((a, b) => a - b),
    greenSeen: [],
  }))
  ok('牙齿 进入时不置顶绿标必须红', m4.s0 !== '11,13,12,14', JSON.stringify(m4))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
