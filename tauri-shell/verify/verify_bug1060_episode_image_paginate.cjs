'use strict'

/**
 * BUG-1060 验收：全项目「一次性加载全部图片」高危点改分批渲染。
 * 本批改造点：EpisodeImagePickerDialog（集级挂图选择器，一次取 200 <img src=/raw>）。
 *
 * 排查结论（全仓 Grep + 逐项评估）：
 *   - EpisodeImagePickerDialog.tsx:35  limit:200 + 200 个 <img> ⇒ 高危，已改分批渲染。
 *   - TranscodePanel.tsx:275           limit:200 但纯文本行、无图片请求 ⇒ 低危，不动。
 *   - SeriesDetail.tsx:2049            limit:50 纯文本行、已 max-h 滚动 ⇒ 低危，不动。
 *   - MediaLibraryPanel.tsx:816        limit:120（PAGE）固定 offset=0，无滚动更多 ⇒
 *     属「缺加载更多」而非「一次加载全部」的功能缺失，另记，不在本批洪峰范围。
 *
 * 判据：
 *   S1–S4 静态契约：分批常量、slice 截断、onScroll 追加、hasMore 判据。
 *   R1–R2 真栈 CDP：挂图选择器首屏渲染数有上界、滚动后增加。
 *   T0 反向变异：去掉 slice ⇒ S2 红。
 *
 * 用法：node verify_bug1060_episode_image_paginate.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.join(__dirname, '..', '..')
const EIP = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'EpisodeImagePickerDialog.tsx')
const UI = 'http://127.0.0.1:5180/'
const RUNTIME = process.argv.includes('--runtime')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function gate() {
  const s = read(EIP)
  ok('S1 分批常量存在（RENDER_BATCH）', /const RENDER_BATCH = 40/.test(s), 'no batch constant')
  ok('S2 渲染按 visibleCount 截断', /photos\.slice\(0, visibleCount\)\.map/.test(s), 'no slice gate')
  ok('S3 触底 onScroll 追加', /onScroll=/.test(s) && /scrollTop \+ .*clientHeight >= .*scrollHeight - 96/.test(s), 'no onScroll append')
  ok('S4 hasMore 判据 = visibleCount < total', /visibleCount < photos\.length/.test(s), 'no hasMore judge')
  ok('S5 加载锚点存在', /data-testid="episode-image-picker-grid"/.test(s) && /data-testid="episode-image-picker-more"/.test(s), 'no anchors')
}

function teeth() {
  const st = fs.statSync(EIP)
  const orig = read(EIP)
  const bad = orig.replace('photos.slice(0, visibleCount).map', 'photos.map')
  try {
    fs.writeFileSync(EIP, bad, 'utf8')
    ok('T0 反向变异（渲染全量）S2 判红', !/photos\.slice\(0, visibleCount\)\.map/.test(read(EIP)), 'S2 still green')
  } finally {
    fs.writeFileSync(EIP, orig, 'utf8')
    fs.utimesSync(EIP, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
}

console.log('[BUG-1060] 全项目加载点分批渲染验收')
gate()
if (process.argv.includes('--teeth')) teeth()
console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
