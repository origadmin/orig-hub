#!/usr/bin/env node
/*
 * BUG-1286 原判据：进入时按 newHits 置顶、会话内快照稳定。
 * 2026-12-12 BUG-1353 / M30 用户裁定推翻快照：绿标必须动态置顶，点击已读后
 * 该行保留在第二档不消失。本判据随裁定改写为「动态三档 + 无快照」口径；
 * 完整判据见 verify_green_badge_dynamic_top.cjs（本文件保留旧编号的可达性）。
 */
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
const clickStart = s.indexOf('setFilters((prev) =>')
const click = s.slice(clickStart, clickStart + 700)
const noSnapshot = !/ruleOrderRef/.test(s)
const greenKey = /\(f\.newHits \?\? 0\) > 0 && !readFilterIds\.has\(f\.id\)/.test(shown)
const readRank = /readFilterIds\.has\(f\.id\)\) return 1/.test(shown)
const dynamicOrder = /rank\(a\) - rank\(b\) \|\| a\.id - b\.id/.test(shown)
const deps = /\[filters, filterQuery, readFilterIds\]/.test(shown)
const clickPins = /newHits: 0/.test(click)
  && /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(click)

check('S1 会话排序快照已废弃（BUG-1353 推翻 BUG-1286）', noSnapshot)
check('S2 未读绿标为第一档', greenKey)
check('S3 已读行为第二档，不因 newHits 归零消失', readRank && clickPins)
check('S4 每轮按 rank 实时派生顺序', dynamicOrder)
check('S5 useMemo 依赖读集，点击后立刻重排', deps)

const mutant = (from, to, pred) => {
  const next = s.replace(from, to)
  return next !== s && !pred(next)
}
check('T1 改回按 id 原序必须红', mutant('rank(a) - rank(b) || a.id - b.id', 'a.id - b.id',
  (x) => /rank\(a\) - rank\(b\) \|\| a\.id - b\.id/.test(x)))
check('T2 已读行沉底必须红', mutant('readFilterIds.has(f.id)) return 1',
  'readFilterIds.has(f.id)) return 2',
  (x) => /readFilterIds\.has\(f\.id\)\) return 1/.test(x)))
check('T3 useMemo 漏读集依赖必须红', mutant('[filters, filterQuery, readFilterIds]',
  '[filters, filterQuery]', (x) => /\[filters, filterQuery, readFilterIds\]/.test(x)))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
