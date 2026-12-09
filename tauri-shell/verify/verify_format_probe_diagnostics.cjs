#!/usr/bin/env node
'use strict'
/**
 * Format probe 失败诊断判据（规格 docs/design/specs/format-probe-diagnostics.md）。
 * 只看“失败时能不能回答哪个 ffprobe、哪个来源、什么状态、多少 stdout、什么 stderr”，
 * 不改 available:false 对外契约。静态 S1–S9 / 反向 T1–T9。
 * Run: node tauri-shell/verify/verify_format_probe_diagnostics.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const REL = 'download-engine/crates/orig-media/src/routes.rs'
const p = path.join(ROOT, REL)
const src = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
const bodyOf = (text, anchor) => {
  const i = text.indexOf(anchor)
  if (i < 0) return ''
  const seg = text.slice(i)
  const rest = seg.slice(anchor.length)
  const m = rest.match(/\n(?=(?:pub\s+)?(?:async\s+)?fn\s)/)
  return m ? seg.slice(0, anchor.length + m.index) : seg.slice(0, 4000)
}
const view = (s) => ({
  withSource: bodyOf(s, 'fn resolve_ffprobe_path_with_source'),
  oldResolve: bodyOf(s, 'fn resolve_ffprobe_path('),
  format: bodyOf(s, 'pub async fn media_item_format('),
  probe: bodyOf(s, 'pub async fn ffprobe_format('),
})

const s1 = (v) => /fn\s+resolve_ffprobe_path_with_source\s*\(/.test(v.withSource) && /Option\s*<\s*\(\s*PathBuf\s*,\s*ToolSource\s*\)\s*>/.test(v.withSource)
const s2 = (v) => /resolve_ffprobe_path_with_source\s*\(/.test(v.oldResolve)
const s3 = (v) => /let\s+Some\s*\(\s*\(ffprobe,\s*ffprobe_source\)\s*\)\s*=\s*resolve_ffprobe_path_with_source/.test(v.format)
const s4 = (v) => /format probe failed/.test(v.format) && /ffprobe_source/.test(v.format) && /target:\s*"orig_media::format"/.test(v.format)
const s5 = (v) => /ffprobe=\{\}/.test(v.probe) && /stdout_bytes=\{\}/.test(v.probe) && /stderr=\{\}/.test(v.probe)
const s6 = (v) => /ffprobe timeout/.test(v.probe)
const s7 = (v) => /ffprobe spawn failed/.test(v.probe)
const s8 = (v) => /ffprobe json parse failed/.test(v.probe)
const s9 = (v) => /unavailable\(\s*"probe failed"\s*\)/.test(v.format)

const S = view(src)
check('S1 带来源 ffprobe 解析函数', s1(S))
check('S2 旧解析委托给带来源版本', s2(S))
check('S3 format 端点使用带来源解析', s3(S))
check('S4 format 失败日志含来源与 target', s4(S))
check('S5 ffprobe 失败日志含路径/stdout/stderr', s5(S))
check('S6 ffprobe 超时分支可诊断', s6(S))
check('S7 ffprobe 启动失败分支可诊断', s7(S))
check('S8 ffprobe JSON 解析失败分支可诊断', s8(S))
check('S9 对外契约仍是 probe failed', s9(S))

if (process.argv.includes('--teeth')) {
  const muts = [
    ['T1 删带来源函数必红', src.replace('fn resolve_ffprobe_path_with_source', 'fn resolve_ffprobe_path_removed'), s1],
    ['T2 去掉委托必红', src.replace('resolve_ffprobe_path_with_source(tg_data_dir).map(|(p, _)| p)', 'None'), s2],
    ['T3 format 改回丢来源解析必红', src.replace('let Some((ffprobe, ffprobe_source)) = resolve_ffprobe_path_with_source(&st.store.data_dir()) else', 'let Some(ffprobe) = resolve_ffprobe_path(&st.store.data_dir()) else'), s3],
    ['T4 删 format 失败日志必红', src.replace('format probe failed', 'probe failed without context'), s4],
    ['T5 删路径/stdout 字段必红', src.replace('ffprobe={} status={:?} stdout_bytes={} stderr={}', 'status={:?}'), s5],
    ['T6 删超时日志必红', src.replace('ffprobe timeout', 'timed out'), s6],
    ['T7 删启动失败日志必红', src.replace('ffprobe spawn failed', 'spawn failed'), s7],
    ['T8 删 JSON 解析失败日志必红', src.replace('ffprobe json parse failed', 'json parse failed'), s8],
    ['T9 改掉对外 reason 必红', src.replace('unavailable("probe failed")', 'unavailable("probe ok")'), s9],
  ]
  for (const [name, mutated, checkFn] of muts) {
    check(name, checkFn(view(mutated)) === false)
  }
}

summary()
