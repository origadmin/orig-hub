#!/usr/bin/env node
/**
 * BUG-1330 → BUG-1374 口径更新（用户 2026-12-15 裁定）：
 *   「手动剧集不可作为归档目标」被推翻 —— 媒体库里存在的剧集（含手动创建）必须能入库。
 * 本判据现校验**修订后的选择面契约**（与 `verify_bug1374_manual_series_filing.cjs` 同源，
 * 各自独立可跑）：
 *   S1 剧集选择按钮不再按 filingKey disabled
 *   S2 列表不再标注「不可归入 / not filable」
 *   S3 预选（记忆/同名）不再跳过无 filingKey 的剧集
 *   S4 submit 不再以 `!chosen.filingKey` 拒绝，而是带 seriesId 提交
 *   ST 反向变异：装回 BUG-1330 旧实现四判据必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const TG = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
let pass = 0
const fails = []
const ok = (n, c, d) => { if (c) { pass++; console.log(`  PASS ${n}`) } else { fails.push(n); console.log(`  FAIL ${n}${d ? ' :: ' + d : ''}`) } }
function strip(s) {
  return s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}
function seriesBlock(src) {
  const c = strip(src)
  const i = c.indexOf('data-testid="tg-filter-cache-series"')
  if (i < 0) return ''
  return c.slice(Math.max(0, i - 1200), i + 1400)
}
function judge(src) {
  const c = strip(src)
  const b = seriesBlock(src)
  const at = c.indexOf('loadSeriesCatalog()')
  const pre = at >= 0 ? c.slice(at, at + 900) : ''
  const sa = c.indexOf('const submit = async')
  const sub = sa >= 0 ? c.slice(sa, sa + 2200) : ''
  return {
    s1: b !== '' && !/disabled=\{[^}]*filingKey[^}]*\}/.test(b) && !/notFilable\s*=\s*!s\.filingKey/.test(b),
    s2: b !== '' && !/不可归入|not filable|cannot be filed|Manually created series has no filing key/.test(b),
    s3: pre !== '' && !/filter\(\(r\)\s*=>\s*!!r\.filingKey\)/.test(pre) && /const pick = mem \?\? same/.test(pre),
    s4: sub !== '' && !/if\s*\(\s*!chosen\.filingKey\s*\)/.test(sub) && /seriesId:\s*chosen\.id/.test(sub),
  }
}
function staticGates() {
  console.log('\n[S] 静态契约（BUG-1374 修订口径）')
  const j = judge(fs.readFileSync(TG, 'utf8'))
  ok('S1 手动剧集按钮可点（不按 filingKey 禁用）', j.s1)
  ok('S2 列表无「不可归入」文案', j.s2)
  ok('S3 预选不跳过无 filingKey 剧集', j.s3)
  ok('S4 submit 带 seriesId 且不守卫 filingKey', j.s4)
}
function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const oldImpl = `
    loadSeriesCatalog().then((rows) => { const filing = rows.filter((r) => !!r.filingKey); const mem = memoryTitle ? filing.find((r) => r.title === memoryTitle) : undefined; const pick = mem ?? same })
    visible.map((s) => { const notFilable = !s.filingKey; return <button disabled={notFilable} data-testid="tg-filter-cache-series">{notFilable ? '手动创建 · 不可归入' : s.title}</button> })
    const submit = async () => { if (!chosen.filingKey) { setErr('...'); return } props.onSubmit({ seriesId: chosen.id }) }`
  const j = judge(oldImpl)
  ok('ST0 BUG-1330 旧实现四判据必红', !j.s1 && !j.s2 && !j.s3 && !j.s4)
  ok('ST1 只去掉 disabled 仍因文案/预选/守卫红', !judge(oldImpl.replace(' disabled={notFilable}', '')).s1)
}
function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
