#!/usr/bin/env node
'use strict'
/**
 * BUG-1129：点击标签筛选后搜索框 placeholder 未消、状态误判为未输入。
 * 纯静态 + 牙齿变异，不依赖 dev 栈。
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

const search = read('tauri-shell/src/shell/FilesGlobalSearch.tsx')
const uiEntries = read('docs/standards/ui-entries.md')

console.log('== 修复落点 ==')
check('S1 placeholder 按「搜索词 或 chip」条件隐藏',
  /placeholder=\{filterViewSearchQuery\.trim\(\) \|\| chips\.length > 0 \? '' : t\('media\.search'\)\}/.test(search))
check('S2 不再无条件传 media.search 作为 placeholder',
  !/placeholder=\{t\('media\.search'\)\}/.test(search))
check('S3 ariaLabel 仍保留（无障碍标签不随 placeholder 消失）',
  /ariaLabel=\{t\('media\.search'\)\}/.test(search))
check('S4 规格登记 placeholder 判据',
  /placeholder 只提示「这里还没内容」/.test(uiEntries) && /BUG-1129/.test(uiEntries))

console.log('== 牙齿变异（改回无条件 placeholder 必判红）==')
const broken = search.replace(
  /placeholder=\{filterViewSearchQuery\.trim\(\) \|\| chips\.length > 0 \? '' : t\('media\.search'\)\}/,
  "placeholder={t('media.search')}")
check('T1 改回无条件传 placeholder 必判红',
  /chips\.length > 0 \? '' :/.test(search) && !/chips\.length > 0 \? '' :/.test(broken))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
