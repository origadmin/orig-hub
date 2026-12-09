#!/usr/bin/env node
/**
 * BUG-1334：媒体库搜索标签 —— 去 # 前缀 / 字号放大 / 空输入时退格删最后一枚标签。
 * 用户实测 2026-12-10 截图：标签 `#有五个姐姐的我`。
 *
 * 判据（静态 + 反向变异）：
 *   S1 标签 label 不再拼 `#`（MediaLibraryPanel）
 *   S2 标签字号 ≥ 12px（FilesGlobalSearch，从 11px 提升）
 *   S3 空输入 Backspace 删除最后一枚 chip（FilesGlobalSearch onKeyDown）
 *   S4 TokenSearchInput 透传 onKeyDown（input props 未被吞）
 *   ST 反向变异：装回 # / 去掉退格 / 保留 11px 必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')

let pass = 0
const fails = []
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1') }

const LIB = 'components/MediaLibraryPanel.tsx'
const GLOBAL = 'shell/FilesGlobalSearch.tsx'
const TOKEN = 'components/ui/token-search-input.tsx'

function judge(lib, global, token) {
  const l = stripComments(lib)
  const g = stripComments(global)
  const t = stripComments(token)
  const s1 = !/#\$\{name/.test(l) && !/label:\s*`#/.test(l)
  const s2 = /text-\[(1[2-9]|[2-9]\d)px\]/.test(g)
  const s3 = /onKeyDown/.test(g) && /Backspace/.test(g) && /removeChip/.test(g) && /filterViewSearchQuery/.test(g)
  const s4 = !/'onKeyDown'/.test(t) && /\{\.\.\.rest\}/.test(t)
  return { s1, s2, s3, s4 }
}

function staticGates() {
  console.log('\n[S] 静态契约')
  const j = judge(read(LIB), read(GLOBAL), read(TOKEN))
  ok('S1 标签无 # 前缀', j.s1)
  ok('S2 标签字号 ≥ 12px', j.s2)
  ok('S3 空输入 Backspace 删最后一枚 chip', j.s3)
  ok('S4 TokenSearchInput 透传 onKeyDown', j.s4)
}

function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const goodLib = "chips.push({ key: 'tag', label: name ?? activeTagId })"
  const goodGlobal = `text-[13px]
  onKeyDown={(e) => { if (e.key === 'Backspace' && !filterViewSearchQuery && chips.length) removeChip?.(chips[chips.length-1].key) }}`
  const goodToken = '...rest'
  ok('ST0 正确实现为真', judge(goodLib, goodGlobal, goodToken).s1 &&
    judge(goodLib, goodGlobal, goodToken).s2 && judge(goodLib, goodGlobal, goodToken).s3)
  ok('ST1 装回 # 前缀必红', !judge(goodLib.replace('label: name', 'label: `#${name}`'), goodGlobal, goodToken).s1)
  ok('ST2 去掉退格必红', !judge(goodLib, goodGlobal.replace(/onKeyDown[\s\S]*/, ''), goodToken).s3)
  ok('ST3 字号回退 11px 必红', !judge(goodLib, goodGlobal.replace('text-[13px]', 'text-[11px]'), goodToken).s2)
}

function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
