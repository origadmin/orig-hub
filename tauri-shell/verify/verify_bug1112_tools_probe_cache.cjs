#!/usr/bin/env node
'use strict'
/**
 * BUG-1112 根因修复：调试面板每次挂载触发 /api/tools 的 3–8s ffmpeg 能力探测，
 * 13 次快速 toggle ⇒ 探测风暴 ⇒ 渲染进程卡死/OOM。
 * 修复：fetchTgTools 会话内缓存 + 并发去重，配置 PUT 才失效/回填。
 * 纯静态 + 牙齿，不依赖 dev 栈。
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

const tg = read('tauri-shell/src/api/tg.ts')
const vp = read('tauri-shell/src/components/media/VideoPlayer.tsx')
const doc = read('docs/standards/logging-and-forensics.md')

// 截 fetchTgTools 区块
const block = tg.slice(tg.indexOf('let tgToolsCache'), tg.indexOf('export function invalidateTgToolsCache'))

console.log('== 根因修复：tools 探测缓存 ==')
check('C1 fetchTgTools 命中缓存直接返回，不再发请求',
  /if \(tgToolsCache\) return Promise\.resolve\(tgToolsCache\)/.test(tg))
check('C2 并发去重（inflight 共享 Promise）',
  /if \(tgToolsInflight\) return tgToolsInflight/.test(tg) && /tgToolsInflight = run/.test(tg))
check('C3 成功后回填缓存，finally 清 inflight',
  /tgToolsCache = v/.test(block) && /tgToolsInflight = null/.test(block))
check('C4 配置 PUT 是唯一失效口：ffmpeg 回填、ytdlp 局部更新',
  /tgToolsCache = v/.test(tg) && /\.\.\.tgToolsCache, ytdlp: v/.test(tg))
check('C5 提供诊断用失效入口',
  /export function invalidateTgToolsCache/.test(tg))
check('C6 根因注释写明 3–8s 探测与 13 次 toggle',
  /3–8 秒/.test(tg) && /13 次 toggle/.test(tg))

console.log('== 调试面板仍每次挂载调用（被缓存吸收）==')
check('P1 面板挂载调用 fetchTgTools 且有 cancelled 保护',
  /void fetchTgTools\(\)/.test(vp) && /if \(!cancelled\) setServer/.test(vp))
check('P2 debug.toggle / memory.pressure 埋点仍在（可查）',
  /trace\('debug\.toggle'/.test(vp) && /trace\('memory\.pressure'/.test(vp))

console.log('== 牙齿变异（去掉缓存必判红）==')
const broken = tg.replace(/if \(tgToolsCache\) return Promise\.resolve\(tgToolsCache\)\n/, '')
check('T1 删掉缓存命中必判红',
  /if \(tgToolsCache\) return Promise\.resolve\(tgToolsCache\)/.test(tg) &&
  !/if \(tgToolsCache\) return Promise\.resolve\(tgToolsCache\)/.test(broken))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
