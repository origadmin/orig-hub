#!/usr/bin/env node
/**
 * BUG-1330：缓存入库选「手动创建的剧集」→ 点入库才报「没有可归档的键」。
 * 用户裁定：归档目标应在**选择时即不可表达**，而不是提交时才拒绝。
 *
 * 根因：TgPanel 剧集选择列表 visible.map 里所有剧集都可点选（含 filingKey 空的手动剧），
 * 直到 submit() 才检查 chosen.filingKey 报错。
 *
 * 判据（静态 + 反向变异）：
 *   S1 series 列表按钮对无 filingKey 的剧集 disabled（不可选）
 *   S2 无 filingKey 的剧集显示「手动创建，不可归入」提示
 *   S3 预选逻辑（记忆/同名）跳过无 filingKey 的剧集
 *   S4 submit 的 filingKey 保护仍在（双保险，不删）
 *   ST 反向变异：去掉 disabled / 去掉预选跳过必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const TG = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
let pass = 0
const fails = []
const ok = (n, c, d) => { if (c) { pass++; console.log(`  PASS ${n}`) } else { fails.push(n); console.log(`  FAIL ${n}${d ? ' :: ' + d : ''}`) } }
function strip(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1') }

function seriesBlock(src) {
  const c = strip(src)
  const i = c.indexOf('data-testid="tg-filter-cache-series"')
  if (i < 0) return ''
  return c.slice(Math.max(0, i - 1200), i + 100)
}
function judge(src) {
  const c = strip(src)
  const b = seriesBlock(src)
  return {
    s1: /disabled=\{notFilable\}/.test(b) && /notFilable\s*=\s*!s\.filingKey/.test(b),
    s2: /手动创建|不可归入|cannot be filed|Manually created|not filable/.test(b),
    s3: /filter\(\(r\)\s*=>\s*!!r\.filingKey\)/.test(c) && /if \(pick\) setSelectedId/.test(c),
    s4: /if \(!chosen\.filingKey\)/.test(c),
  }
}
function staticGates() {
  console.log('\n[S] 静态契约')
  const j = judge(fs.readFileSync(TG, 'utf8'))
  ok('S1 无 filingKey 剧集在选择列表 disabled', j.s1)
  ok('S2 无 filingKey 剧集标注不可归入', j.s2)
  ok('S3 预选跳过无 filingKey 剧集', j.s3)
  ok('S4 submit filingKey 双保险仍在', j.s4)
}
function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const good = `visible.map((s) => {
    const notFilable = !s.filingKey
    return <button disabled={notFilable} data-testid="tg-filter-cache-series">
      {notFilable ? '手动创建 · 不可归入' : s.title}
    </button>
  })`
  const pre = `setSeries(rows); const filing = rows.filter((r) => !!r.filingKey); const pick = filing.find(r => r.title === memoryTitle); if (pick) setSelectedId(pick.id)`
  const submit = `if (!chosen.filingKey) { setErr('...'); return }`
  ok('ST0 正确实现为真', judge(good + pre + submit).s1 && judge(good + pre + submit).s3)
  ok('ST1 去掉 disabled 必红', !judge(good.replace(' disabled={notFilable}', '') + pre + submit).s1)
  ok('ST2 去掉预选 filingKey 门必红',
    !judge(good + pre.replace('rows.filter((r) => !!r.filingKey)', 'rows') + submit).s3)
}
function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
