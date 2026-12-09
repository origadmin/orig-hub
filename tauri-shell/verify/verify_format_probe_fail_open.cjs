#!/usr/bin/env node
'use strict'
/**
 * Format probe 失败 fail-open 判据（规格 docs/design/specs/format-probe-fail-open.md）。
 * 探测在途仍等；探测明确失败/超时后按未知可直投放行 /raw。静态 S1–S7 / 反向 T1–T7。
 * Run: node tauri-shell/verify/verify_format_probe_fail_open.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const F = {
  api: 'tauri-shell/src/api/media.ts',
  viewer: 'tauri-shell/src/components/MediaViewer.tsx',
  player: 'tauri-shell/src/components/media/VideoPlayer.tsx',
}
const text = {}
for (const [k, rel] of Object.entries(F)) {
  const p = path.join(ROOT, rel)
  text[k] = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}
let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
const bodyOf = (s, anchor) => {
  const i = s.indexOf(anchor)
  if (i < 0) return ''
  const seg = s.slice(i)
  const rest = seg.slice(anchor.length)
  const m = rest.match(/\n(?=(?:export\s+)?(?:async\s+)?function\s|\nconst\s+\w+\s*=\s*useMemo|\nconst\s+\w+\s*=)/)
  return m ? seg.slice(0, anchor.length + m.index) : seg.slice(0, 3000)
}
const withSet = (s) => s
const fetchBody = (s) => bodyOf(s, 'export async function fetchItemFormat(')
const nativeBody = (s) => {
  const i = s.indexOf('const nativePlayable = useMemo(')
  if (i < 0) return ''
  return s.slice(i, i + 700)
}

const s1 = (s) => /itemFormatProbeFailed\s*=\s*new\s+Set\s*<\s*number\s*>\s*\(\s*\)/.test(s)
const s2 = (s) => /export\s+function\s+hasItemFormatProbeFailed\s*\(/.test(s)
const s3 = (s) => /if\s*\(\s*f\.available\s*\)/.test(fetchBody(s)) && /itemFormatProbeFailed\.add\s*\(\s*itemId\s*\)/.test(fetchBody(s))
const s4 = (s) => /if\s*\(\s*f\.available\s*\)\s*itemFormatProbeFailed\.delete\s*\(\s*itemId\s*\)/.test(fetchBody(s)) || (/itemFormatProbeFailed\.delete\s*\(\s*itemId\s*\)/.test(fetchBody(s)) && /if\s*\(\s*f\.available\s*\)/.test(fetchBody(s)))
const s5 = (s) => /hasItemFormatProbeFailed/.test(s)
const s6 = (s) => /hasItemFormatProbeFailed\s*\(\s*fmtId\s*\)/.test(nativeBody(s)) && /\?\s*true\s*:\s*undefined/.test(nativeBody(s))
const s7 = (s) => /const\s+formatPending\s*=\s*copyGateActive\s*&&\s*nativePlayable\s*==\s*null/.test(s)

check('S1 失败探测集合', s1(text.api))
check('S2 导出失败状态读取', s2(text.api))
check('S3 available:false 标记失败', s3(text.api))
check('S4 available:true 清理失败标记', s4(text.api))
check('S5 MediaViewer 导入失败状态', s5(text.viewer))
check('S6 失败后映射 nativePlayable=true', s6(text.viewer))
check('S7 VideoPlayer 在途门控未改', s7(text.player))

if (process.argv.includes('--teeth')) {
  const muts = [
    ['T1 删失败集合必红', text.api.replace('itemFormatProbeFailed = new Set<number>()', 'itemFormatProbeFailed = null'), s1],
    ['T2 删导出必红', text.api.replace('export function hasItemFormatProbeFailed', 'function hasItemFormatProbeFailed'), s2],
    ['T3 删失败标记必红', text.api.replace(/itemFormatProbeFailed\.add\(itemId\)/g, 'void 0'), s3],
    ['T4 删成功清理必红', text.api.replace(/itemFormatProbeFailed\.delete\(itemId\)/g, 'void 0'), s4],
    ['T5 删 viewer 读取必红', text.viewer.replace(/hasItemFormatProbeFailed/g, 'neverFailed'), s5],
    ['T6 失败改回 undefined 必红', text.viewer.replace('? true\n        : undefined', '? undefined\n        : undefined'), s6],
    ['T7 拆掉播放器门控必红', text.player.replace('const formatPending = copyGateActive && nativePlayable == null', 'const formatPending = false'), s7],
  ]
  for (const [name, mutated, checkFn] of muts) {
    check(name, checkFn(mutated) === false)
  }
}

summary()
