#!/usr/bin/env node
'use strict'
/**
 * BUG-1344/1345 判据：源码形状 + 反向证伪（L2）。
 * Run: node tauri-shell/verify/verify_bug1344_1345.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const REPO = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const nav = read('tauri-shell/src/shell/pluginNav.ts')
const detail = read('tauri-shell/src/domains/download/DownloadDetailSheet.tsx')
const routes = read('download-engine/crates/orig-daemon/src/routes.rs')
let pass = 0, fail = 0
const check = (name, ok) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`) }
const bodyOf = (src, fn) => {
  const i = src.indexOf(fn)
  if (i < 0) return ''
  let d = 0, s = src.indexOf('{', i)
  for (let j = s; j < src.length; j++) {
    if (src[j] === '{') d++
    else if (src[j] === '}' && --d === 0) return src.slice(s, j + 1)
  }
  return ''
}
// 1344: 侧栏入口只认 manifest.ui
const navBody = bodyOf(nav, 'usePluginNavItems')
check('S1 侧栏入口只认 ui（不含 hasService 或）',
  /\.filter\(\(p\)\s*=>\s*p\.enabled\s*&&\s*!!p\.ui\)/.test(navBody))
check('S2 侧栏过滤器代码不再引用 hasService（注释不算）',
  !navBody.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
    .join('\n').includes('hasService'))
check('S3 反向：装回 hasService 或条件必红',
  !/\.filter\([^)]*p\.ui\s*\|\|/.test(navBody))
// 1345a: 详情按钮 size sm
const detailBtns = detail.match(/data-testid="download-detail-open-(?:file|dir)"[\s\S]{0,10}/g) || []
check('S4 详情打开文件/目录按钮均为 size="sm"',
  (detail.match(/<Button\s+size="sm"[\s\S]{0,200}data-testid="download-detail-open-(?:file|dir)"/g) || []).length >= 2)
check('S5 反向：无裸 <Button> 详情按钮',
  !/<Button\s+variant=\{TONE_VARIANT\.secondary\}\s+title=\{t\('download\.item\.(?:reveal|openDir)Title'\)/.test(detail))
// 1345c: 0字节/空哈希不算已校验
check('S6 完整性判据含 total_size > 0',
  /integrityVerified[\s\S]{0,240}item\.total_size\s*>\s*0/.test(detail) ||
  /item\.hash_sha256\s*&&\s*item\.total_size\s*>\s*0/.test(detail))
check('S7 完整性判据含空串 SHA-256 常量',
  /EMPTY_SHA256\s*=\s*'e3b0c442/.test(detail))
check('S8 徽标只用 integrityVerified 派生',
  /data-verified=\{integrityVerified \? '1' : '0'\}/.test(detail))
// 1345b/c/d: redownload 不清零 total
const rd = bodyOf(routes, 'async fn redownload_one')
check('S9 重下不再把 total 清零', !/clean\.total\s*=\s*0/.test(rd))
check('S10 重下仍清字节/哈希',
  /clean\.downloaded\s*=\s*0/.test(rd) && /clean\.content_hash\s*=\s*None/.test(rd))
check('S11 反向：装回 clean.total=0 必红',
  !/clean\.total\s*=\s*0/.test(rd))
console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
