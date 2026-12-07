#!/usr/bin/env node
/* BUG-1286：进入时按 newHits 置顶、会话内顺序稳定（静态 + 牙齿反向证伪）。 */
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '../src/components/TgPanel.tsx')
const s = fs.readFileSync(SRC, 'utf8')
let passed = 0, failed = 0
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { failed += 1; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const shownStart = s.indexOf('const shownRules = useMemo')
const shown = s.slice(shownStart, shownStart + 2200)
const refDeclared = /const ruleOrderRef = useRef<number\[\] \| null>\(null\)/.test(s)
const snapshotOnce = /ruleOrderRef\.current == null && active\.length > 0/.test(shown)
const newHitsKey = /sort\(\(a, b\) => Number\(\(b\.newHits \?\? 0\) > 0\) - Number\(\(a\.newHits \?\? 0\) > 0\)\)/.test(shown)
const stableOrder = /const snap = ruleOrderRef\.current/.test(shown) && /snap\.indexOf\(a\.id\)/.test(shown) && /snap\.indexOf\(b\.id\)/.test(shown)
const filterUsesOrdered = /return ordered\.filter\(/.test(shown)
const clickStart = s.indexOf('setFilters((prev) =>')
const click = s.slice(clickStart, clickStart + 700)
const clickKeepsOrder = /newHits: 0/.test(click) && !/sort\(/.test(click)

check('S1 挂载级排序快照 ref 存在', refDeclared)
check('S2 快照只建一次', snapshotOnce)
check('S3 排序键 = newHits>0 置顶', newHitsKey)
check('S4 后续取序读快照而非每轮重排', stableOrder)
check('S5 检索过滤作用于快照顺序', filterUsesOrdered)
check('S6 点击已读只清 newHits，不重排', clickKeepsOrder)

const noKey = shown.replace(/Number\(\(b\.newHits \?\? 0\) > 0\) - Number\(\(a\.newHits \?\? 0\) > 0\)/, 'a.id - b.id')
check('T1 去掉 newHits 排序键必须红', !/Number\(\(b\.newHits \?\? 0\) > 0\) - Number\(\(a\.newHits \?\? 0\) > 0\)/.test(noKey))
const everyRender = shown.replace('ruleOrderRef.current == null && active.length > 0', 'active.length > 0')
check('T2 改成每轮重排必须红', !/ruleOrderRef\.current == null && active\.length > 0/.test(everyRender))
const resortByNew = shown.replace(/const snap = ruleOrderRef\.current[\s\S]{0,420}?return ordered/, "const snap = null\n    if (q === '') return active")
check('T3 去掉快照取序必须红', !/snap\.indexOf\(a\.id\)/.test(resortByNew))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
