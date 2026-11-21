#!/usr/bin/env node
'use strict'
/**
 * BUG-1112/1128：调试面板动作 + OOM 可查埋点（纯静态 + 牙齿）。
 * 不依赖 dev 栈。守住的判据：点调试有 trace、heap 有采样、超阈值有事件。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

const vp = read('tauri-shell/src/components/media/VideoPlayer.tsx')
const spec = read('docs/standards/logging-and-forensics.md')

console.log('== 调试开关全入口留痕 ==')
check('D1 toggleDebug 统一三入口并写 debug.toggle trace',
  /const toggleDebug = useCallback/.test(vp) && /trace\('debug\.toggle'/.test(vp))
check('D2 D键/右键/按钮都走 toggleDebug',
  /toggleDebug\('key-d'\)/.test(vp) && /toggleDebug\('context-menu'\)/.test(vp) &&
  /toggleDebug\('button'\)/.test(vp))
check('D3 不再有裸 setDebug((d) => !d)',
  !/setDebug\(\(d\) => !d\)/.test(vp))
check('D4 trace 带 source/open/readyState（可判何时点、卡不卡）',
  /source,[\s\S]{0,160}open: next/.test(vp) && /readyState: videoRef\.current/.test(vp))

console.log('== OOM 可查：heap 采样 ==')
check('M1 每秒 tick 调 sampleMemory',
  /sampleMemory\(\)\s*\n\s*setTick/.test(vp))
check('M2 采 performance.memory used/limit',
  /usedJSHeapSize/.test(vp) && /jsHeapSizeLimit/.test(vp))
check('M3 超阈值写 memory.pressure 且节流',
  /trace\('memory\.pressure'/.test(vp) && /memWarned\.current/.test(vp) && />= 0\.85/.test(vp))
check('M4 面板显示 heap 行，无数据时隐藏',
  /heap && row\('内存 heap'/.test(vp))
check('M5 标准登记 memory.pressure 事件',
  /memory-pressure|memory\.pressure/.test(spec))

console.log('== 牙齿变异（删埋点必判红）==')
const broken1 = vp.replace(/trace\('debug\.toggle', \{[\s\S]{0,240}?\}\)/, '')
check('T1 删 debug.toggle trace 必判红',
  /trace\('debug\.toggle'/.test(vp) && !/trace\('debug\.toggle'/.test(broken1))
const broken2 = vp.replace(/[ \t]*trace\('memory\.pressure',[^\n]*\n/, '')
check('T2 删 memory.pressure trace 必判红',
  /trace\('memory\.pressure'/.test(vp) && !/trace\('memory\.pressure'/.test(broken2))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
