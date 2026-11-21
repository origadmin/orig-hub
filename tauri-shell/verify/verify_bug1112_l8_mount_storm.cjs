#!/usr/bin/env node
'use strict'
/**
 * BUG-1112 / L8：调试面板「常驻挂载 + 可见性 gate」防重挂风暴（纯静态 + 牙齿）。
 * 不依赖 dev 栈。守住：toggle 只切 visible、隐藏态零请求零重渲染、无视频上 backdrop-blur。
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
const doc = read('docs/design/decisions/log-first-forensics-six-issues-2026-11-21.md')

console.log('== L8 常驻挂载，不再条件渲染 ==')
check('S1 Overlay 无条件挂载、只传 visible',
  /<PlayerDebugOverlay[\s\S]{0,240}visible=\{debug\}\s*\/>/.test(vp) &&
  !/\{debug && \(\s*\n\s*<PlayerDebugOverlay/.test(vp))
check('S2 组件签名接收 visible prop',
  /visible,\s*\n\}: \{/.test(vp) && /visible: boolean/.test(vp))
check('S3 visible 用 ref 镜像且不进 effect 依赖数组',
  /const visibleRef = useRef\(visible\)/.test(vp) &&
  /visibleRef\.current = visible/.test(vp) &&
  !/\},\s*\[activeSrc, videoRef, startedRef, sampleMemory, visible\]\)/.test(vp))

console.log('== L8 隐藏态零成本 ==')
check('G1 轮询 poll 隐藏时只复查、不发请求',
  /const poll = async \(\) => \{[\s\S]{0,200}if \(!visibleRef\.current\)[\s\S]{0,140}return/.test(vp))
check('G2 probe 隐藏时只复查、不发请求',
  /const probe = async \(\) => \{[\s\S]{0,200}if \(!visibleRef\.current\)[\s\S]{0,140}return/.test(vp))
check('G3 setInterval 隐藏时不采样不 setTick',
  /const id = window\.setInterval\(\(\) => \{[\s\S]{0,120}if \(!visibleRef\.current\) return/.test(vp))
check('G4 rVFC 隐藏时不记录帧样本',
  /const onFrame = \(now: number\) => \{[\s\S]{0,180}if \(visibleRef\.current\)/.test(vp))
check('G5 去掉 Overlay 上的 backdrop-blur、隐藏用 display:none',
  /'pointer-events-none absolute left-2 top-2[^']*shadow-xl'/.test(vp) &&
  !/'pointer-events-none absolute left-2 top-2[^']*backdrop-blur/.test(vp) &&
  /!visible && 'hidden'/.test(vp))

console.log('== L8 trace 移出渲染期 updater ==')
check('T1 toggleDebug 用 ref 同步、trace 在事件处理器内',
  /const next = !debugRef\.current[\s\S]{0,200}setDebug\(next\)[\s\S]{0,80}trace\('debug\.toggle'/.test(vp) &&
  !/setDebug\(\(d\) => \{[\s\S]{0,200}trace\('debug\.toggle'/.test(vp))
check('T2 一次点击一条 trace（无 updater 内副作用）',
  !/setDebug\(\(d\) => !d\)/.test(vp))

console.log('== 文档留痕 ==')
check('D1 取证档有 L8 台账 + 根因修正章节',
  /\| L8 \|/.test(doc) && /#### L8（2026-11-21 缓存交付后复报）/.test(doc))

console.log('== 牙齿变异（改回旧实现必判红）==')
const broken1 = vp.replace(/<PlayerDebugOverlay([\s\S]{0,240}?)visible=\{debug\}(\s*\/>) /, '{debug && (<PlayerDebugOverlay$1$2)}')
check('Z1 改回 {debug && <Overlay/>} 必判红',
  /<PlayerDebugOverlay[\s\S]{0,240}visible=\{debug\}\s*\/>/.test(vp) &&
  !/\{debug && \(\s*\n\s*<PlayerDebugOverlay/.test(broken1))
const broken2 = vp.replace("!visible && 'hidden',", 'backdrop-blur-sm')
check('Z2 恢复 backdrop-blur 必判红',
  /!visible && 'hidden'/.test(vp) && !/!visible && 'hidden'/.test(broken2))
const broken3 = vp.replace(/if \(!visibleRef\.current\) return/, '')
check('Z3 隐藏态仍 setTick 必判红',
  /if \(!visibleRef\.current\) return/.test(vp) && !/if \(!visibleRef\.current\) return/.test(broken3))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
