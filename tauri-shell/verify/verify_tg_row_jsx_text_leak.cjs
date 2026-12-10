#!/usr/bin/env node
'use strict'
/**
 * 事故级回归判据：TG 入库行 status 插槽的 JSX 文本泄漏。
 *
 * 现象（用户 2026-12-11 截图）：界面上把源码文本
 *   `submitted.has(k) ? (` / `): !pickable ? (` / `): null`
 * 当普通文字渲染出来。根因：这段三元写在 `<>...</>` fragment 的子节点位置，
 * 却没包在 `{}` 里 —— JSX 把裸文本当 child，条件表达式**从不求值**。
 *
 * 本判据静态钉死：status fragment 内的每个三元/条件节点都在 `{}` 表达式里，
 * 且没有把 `? (` `) : null` 这类源码片段作为文本节点留下。
 * 牙齿：把 `{submitted.has(k) ? (` 改回裸 `submitted.has(k) ? (` 必须 FAIL。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'tauri-shell/src/components/TgFilterPanel.tsx')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

function sliceStatusFragment(src) {
  const i = src.indexOf('status={')
  if (i < 0) return ''
  const j = src.indexOf('>', i) // status={
  const k = src.indexOf('\n                  }', j) // 结束 status= 的 `}`（本节缩进）
  return src.slice(j + 1, k > j ? k : j + 4000)
}

function check() {
  const src = fs.readFileSync(SRC, 'utf8')
  const frag = sliceStatusFragment(src)

  // T1: submitted 三元必须包在 {} 里
  ok('T1 submitted.has(k) 三元在 {} 表达式内',
    /\{\s*submitted\.has\(k\)\s*\?\s*\(/.test(frag),
    'status fragment 内应有 {submitted.has(k) ? (')

  // T2: 不能有裸的 `submitted.has(k) ? (`（行首无 {）
  ok('T2 无裸 submitted 三元文本节点',
    !/^[\s/]*submitted\.has\(k\)\s*\?\s*\(/m.test(frag),
    '裸 submitted.has(k) ? ( 会被渲染成文本')

  // T3: 不能有裸露的 `) : null` 作为 fragment 顶层文本节点。
  // 合法写法里 `) :` 出现在 {"..." ? (...) : ...} 表达式内部，行首会带 `) :`，
  // 但它必须处于 `{}` 未闭合区间内。用大括号深度判断，避免误伤表达式内部。
  function bareTextLines(text) {
    const out = []
    let depth = 0
    for (const raw of text.split('\n')) {
      const line = raw.trim()
      // 统计本行大括号净变化（忽略字符串字面量里的花括号——本文件该片段无此情况）
      const opens = (line.match(/\{/g) || []).length
      const closes = (line.match(/\}/g) || []).length
      const atTop = depth === 0
      if (atTop && /^\) : (!pickable|null)/.test(line)) out.push(line)
      depth += opens - closes
      if (depth < 0) depth = 0
    }
    return out
  }
  const leaked = bareTextLines(frag)
  ok('T3 无裸露的条件分支文本残片', leaked.length === 0,
    leaked.length ? leaked.map((x) => x.slice(0, 50)).join(' | ') : '')

  // T4: 水印 verdict 标记仍在（本次修复不能回退功能）
  ok('T4 水印 verdict 标记仍在 status 内',
    /data-testid="tg-filter-watermark-mark"/.test(frag),
    'tg-filter-watermark-mark 丢失')

  // T5: fragment 内所有顶层条件节点都在 {} 内 —— 抓任意新增的裸三元
  const bare = frag.split('\n').filter((l) => {
    const s = l.trim()
    return /^[A-Za-z_$][\w.()\[\]\'" ]*\?\s*[\(<]/.test(s)
      && !s.startsWith('{')
      && !s.startsWith('/*')
      && !s.startsWith('*')
  })
  ok('T5 fragment 内无其它裸条件文本节点', bare.length === 0,
    bare.length ? '裸节点: ' + bare.map((x) => x.trim().slice(0, 60)).join(' | ') : '')
}

function teeth() {
  const src = fs.readFileSync(SRC, 'utf8')
  const mutated = src.replace('{submitted.has(k) ? (', 'submitted.has(k) ? (')
  if (mutated === src) { ok('L3 牙齿：变异目标存在', false, '找不到 {submitted.has(k) ? ('); return }
  const tmp = path.join(ROOT, 'tauri-shell/src/components/.__teeth_TgFilterPanel.tsx')
  fs.writeFileSync(tmp, mutated, 'utf8')
  try {
    // 直接读变异文件重跑 check 逻辑（内联，避免 require 缓存）
    const frag = sliceStatusFragment(mutated)
    ok('L3 牙齿：裸三元必须变红',
      !/\{\s*submitted\.has\(k\)\s*\?\s*\(/.test(frag)
      && /^[\s/]*submitted\.has\(k\)\s*\?\s*\(/m.test(frag),
      '变异后判据未变红')
  } finally {
    fs.unlinkSync(tmp)
  }
}

check()
if (process.argv.includes('--teeth')) teeth()
console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
