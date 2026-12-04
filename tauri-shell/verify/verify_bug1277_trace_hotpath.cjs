#!/usr/bin/env node
'use strict'
/**
 * BUG-1277 判据：`trace()` 热路径必须是 O(1)，不得整环重写 localStorage。
 *
 * 症状：点播放器调试 ICON 卡约 5 秒。
 * 根因：每条面包屑都 getItem + JSON.parse + stringify + setItem 整个环形缓冲（≈1MB 同步写）。
 *
 *   S1 trace 热路径不再调用 readBuffer()（内存真源 memBuf）
 *   S2 trace 热路径不再 writeJSON(BUFFER_KEY, …)（整环重写移出热路径）
 *   S3 有 LAST_KEY 单条同步写（崩溃安全仍成立）
 *   S4 有 schedulePersist + persistNow（节流 + 退出补写）
 *   S5 traceDump / __orighubTrace 读内存缓冲
 *   牙齿：
 *   T1 把整环重写装回 trace 必红
 *   T2 删掉 LAST_KEY 同步写必红
 *   T3 删掉 memBuf 内存真源必红
 *
 * 用法：node verify_bug1277_trace_hotpath.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/lib/appTrace.ts')
const src = fs.readFileSync(FILE, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

/** 取 `export function trace(...) { ... }` 的函数体（到下一个顶层 `}`）。 */
function traceBody(c) {
  const i = c.indexOf('export function trace(')
  if (i < 0) return ''
  const open = c.indexOf('{', i)
  let depth = 0
  for (let j = open; j < c.length; j += 1) {
    if (c[j] === '{') depth += 1
    else if (c[j] === '}') {
      depth -= 1
      if (depth === 0) return c.slice(open, j + 1)
    }
  }
  return c.slice(open)
}

const s1 = (c) => !/readBuffer\(\)/.test(traceBody(c))
const s2 = (c) => !/writeJSON\(\s*BUFFER_KEY/.test(traceBody(c))
const s3 = (c) => /writeJSON\(\s*LAST_KEY/.test(traceBody(c))
const s4 = (c) => /function schedulePersist\(/.test(c) && /function persistNow\(/.test(c)
const s5 = (c) =>
  /export function traceDump\(\)[^}]*buffer\(\)/.test(c) &&
  /__orighubTrace = \(\) => buffer\(\)/.test(c)
const s6 = (c) => /let memBuf: TraceEntry\[\] \| null = null/.test(c)

check('S1 trace 热路径不再 readBuffer()', s1(code), traceBody(code).slice(0, 80))
check('S2 trace 热路径不再整环 writeJSON(BUFFER_KEY)', s2(code))
check('S3 有 LAST_KEY 单条同步写（崩溃安全）', s3(code))
check('S4 有 schedulePersist + persistNow', s4(code))
check('S5 traceDump / __orighubTrace 读内存缓冲', s5(code))
check('S6 有内存真源 memBuf', s6(code))
const vpc = fs.readFileSync(path.join(REPO, 'tauri-shell/src/components/media/VideoPlayer.tsx'), 'utf8')
const s7 = (c) => {
  const i = c.indexOf('data-testid="player-debug-overlay"')
  const seg = i < 0 ? '' : c.slice(i, i + 500)
  return /bg-black px-3 py-2 text-\[11px\]/.test(seg) && !/bg-black\/80/.test(seg) && !/shadow-xl/.test(seg)
}
check('S7 调试叠层不透明且无阴影（NG 复报：逐帧合成）', s7(vpc))

if (process.argv.includes('--teeth')) {
  const body = traceBody(code)
  check(
    'T1 把整环重写装回 trace 必红',
    s2(code.replace(body, body.replace('writeJSON(LAST_KEY, entry)', 'writeJSON(BUFFER_KEY, buffer())'))) === false,
  )
  check(
    'T2 删掉 LAST_KEY 同步写必红',
    s3(code.replace('writeJSON(LAST_KEY, entry)', '')) === false,
  )
  check(
    'T3 删掉 memBuf 内存真源必红',
    s6(code.replace('let memBuf: TraceEntry[] | null = null', '')) === false,
  )
  check(
    'T4 叠层装回 bg-black/80 + shadow-xl 必红',
    s7(vpc.replace("'pointer-events-none absolute left-2 top-2 z-50 w-[300px] rounded-md border border-white/15 bg-black px-3 py-2 text-[11px] leading-5'", "'pointer-events-none absolute left-2 top-2 z-50 w-[300px] rounded-md border border-white/15 bg-black/80 px-3 py-2 text-[11px] leading-5 shadow-xl'")) === false,
  )
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exitCode = fail ? 1 : 0
