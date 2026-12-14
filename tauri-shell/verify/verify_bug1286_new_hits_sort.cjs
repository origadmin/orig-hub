#!/usr/bin/env node
/*
 * BUG-1286 原判据：进入时按 newHits 置顶、已读后顺序稳定。
 * 2026-12-12 BUG-1353 曾改成「动态三档、已读下沉第二档」，2026-12-14 用户裁定
 * 那是严重回退（点击后顺序变更），本判据恢复 BUG-1286 原始语义并保留
 * BUG-1353 的「新绿标浮顶」：
 *   进入置顶 + 点击不变 + 新绿标前插。
 * 完整行为判据见 verify_bug1359_rule_order_stable.cjs（真跑纯函数）。
 */
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '../src/components/TgPanel.tsx')
const s = fs.readFileSync(SRC, 'utf8')
const ORDER = fs.readFileSync(path.resolve(__dirname, '../src/domains/tg/ruleOrder.ts'), 'utf8')
let passed = 0, failed = 0
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { failed += 1; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const shownStart = s.indexOf('const shownRules = useMemo')
const shown = s.slice(shownStart, shownStart + 2600)

check('S1 顺序由纯函数 deriveRuleOrder 派生', /deriveRuleOrder\(/.test(shown))
check('S2 读集不参与排序键（点击不改顺序）', !/readFilterIds/.test(shown))
check('S3 新绿标前插到顶', /base\.unshift\(id\)/.test(ORDER))
check('S4 点击仍写入读集（绿点/已读态）',
  /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(s))
check('S5 排序容器只在 shownRules 写一次',
  (s.match(/ruleSeqRef\.current\s*=/g) || []).length === 1)

const mutant = (from, to, pred) => {
  const next = s.replace(from, to)
  return next !== s && !pred(next)
}
check('T1 排序派生改回按 rank 重排必须红',
  mutant('deriveRuleOrder(ruleSeqRef.current, active)', '[...active].sort((a, b) => a.id - b.id)',
    (x) => /deriveRuleOrder\(ruleSeqRef\.current, active\)/.test(x)))
check('T2 读集塞回排序派生必须红',
  mutant('const next = deriveRuleOrder(ruleSeqRef.current, active)',
    'const next = deriveRuleOrder(ruleSeqRef.current, active.filter((f) => !readFilterIds.has(f.id)))',
    (x) => {
      const w = x.slice(x.indexOf('const shownRules = useMemo'), x.indexOf('const shownRules = useMemo') + 2600)
      return !/readFilterIds/.test(w)
    }))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
