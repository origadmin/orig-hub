#!/usr/bin/env node
'use strict'
/**
 * BUG-1128 播放器可回溯埋点（服务 P3 调试 OOM / P4 后台残留 / P5 快切崩溃）。
 * 纯静态 + 牙齿变异：P4/P5 根因未复现前，先保证「下次能从日志判出时序」。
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

console.log('== 播放器换源可回溯 ==')
check('P1 video.src 记 paused/ended/readyState（判切集时序）',
  /trace\('video.src', \{[\s\S]{0,220}paused:/.test(vp) &&
  /ended: v \? v\.ended/.test(vp) && /readyState: v \? v\.readyState/.test(vp))
check('P2 卸载清理记 isConnected/released/wasPlaying（判后台残留）',
  /trace\('video.unmount-cleanup'/.test(vp) &&
  /isConnected: v\.isConnected/.test(vp) && /released: !v\.isConnected/.test(vp) &&
  /wasPlaying:/.test(vp))

console.log('== 标准覆盖三问题 ==')
check('S1 日志标准列出播放器必落事件',
  /video\.src/.test(spec) && /video\.waiting/.test(spec) && /video\.error/.test(spec))
check('S2 OOM/Crashpad 关联规则在标准中登记为缺口+规则',
  /memory-pressure/.test(spec) && /Crashpad/.test(spec) && /关联/.test(spec))
check('S3 调查 runbook 要求先按 sid 串会话再下结论',
  /按 `<sid>` 串起/.test(spec) && /禁止用"日志没写所以没问题"下结论/.test(spec))

console.log('== 牙齿变异（删埋点必判红）==')
const broken = vp.replace(/trace\('video\.unmount-cleanup', \{[\s\S]{0,320}?\}\)/, '')
check('T1 删掉卸载埋点必判红',
  /video\.unmount-cleanup/.test(vp) && !/video\.unmount-cleanup/.test(broken))
const broken2 = vp.replace(/paused: v \? v\.paused : null,[\s\S]{0,200}readyState: v \? v\.readyState : null,/, '')
check('T2 删掉换源状态字段必判红',
  /paused: v \? v\.paused : null/.test(vp) && !/paused: v \? v\.paused : null/.test(broken2))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
