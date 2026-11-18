#!/usr/bin/env node
'use strict'
/**
 * verify_bug1061_favorite_sync.cjs — 媒体库收藏「点击没有任何反应」回归（BUG-1061）。
 *
 * 根因：SeriesCard.toggleFav 只翻本地 fav state + PATCH，从不回填父级 `series` 数组；
 * 而收藏 TAB 的过滤真源是 `series.filter(s => s.favorite === true)`（MediaLibraryPanel
 * 的 wallSeries）。于是「星亮了、收藏页里根本没有」——用户看到的就是点击没有反应。
 *
 * 修复：SeriesCard 写库成功后上报 onFavoriteChange(seriesId, favorite)；调用点
 * setSeries 回填真源 + 作废列表/统计缓存（重载后不回退）。
 *
 * 验收（静态 + 反向变异牙齿）：
 *   S1 SeriesCard 有 onFavoriteChange prop 且 toggleFav 成功分支调用它；
 *   S2 失败分支本地回滚（BUG-613 乐观更新契约不回退）；
 *   S3 调用点（MediaLibraryPanel）回填 setSeries 的 favorite + 作废列表缓存；
 *   S4 收藏 TAB 过滤仍以 series[].favorite 为真源（判定契约本身不变）；
 *   --teeth：删掉成功上报 ⇒ S1 必红；删掉父级回填 ⇒ S3 必红。
 *
 * 退出码：0=全绿；1=断言失败。
 * 运行：node verify_bug1061_favorite_sync.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const CARD = path.resolve(__dirname, '..', 'src', 'components', 'media', 'SeriesCard.tsx')
const PANEL = path.resolve(__dirname, '..', 'src', 'components', 'MediaLibraryPanel.tsx')
let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`) }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function gate() {
  const card = read(CARD)
  const panel = read(PANEL)

  // S1：prop 存在 + 成功(.then)分支上报
  ok('S1 SeriesCard 成功分支上报 onFavoriteChange',
    /onFavoriteChange\?: \(seriesId: number, favorite: boolean\) => void/.test(card) &&
    /\.then\(\(\) => \{[\s\S]{0,300}?onFavoriteChange\?\.\(series\.id, next\)/.test(card),
    'SeriesCard must report favorite change to parent after successful PATCH')

  // S2：失败回滚仍在（乐观更新契约）
  ok('S2 收藏失败本地回滚不回退',
    /\.catch\(\(e\) => \{\s*setFav\(!next\)/.test(card),
    'optimistic rollback on PATCH failure must remain')

  // S3：调用点回填父级 series.favorite + 作废列表缓存
  const hStart = panel.indexOf('onFavoriteChange={(id, favorite) => {')
  const hEnd = panel.indexOf('onTagClick={setActiveTagId}', hStart)
  const favHandler = hStart >= 0 && hEnd > hStart ? [panel.slice(hStart, hEnd)] : null
  const fh = favHandler ? favHandler[0] : ''
  ok('S3 MediaLibraryPanel 回填父级真源 + 作废缓存',
    /setSeries\(\(prev\) =>/.test(fh) &&
    /x\.id === id \? \{ \.\.\.x, favorite \} : x/.test(fh) &&
    /invalidateCache\(cacheKey\.seriesList/.test(fh),
    'call site must sync parent series array and invalidate list cache')

  // S4：收藏过滤真源仍是 series[].favorite（判定契约本身不变）
  ok('S4 收藏 TAB 过滤真源仍为 series[].favorite',
    /favOnly \? series\.filter\(\(s\) => s\.favorite === true\) : series/.test(panel),
    'favorite filter truth source unchanged')
}

function teeth() {
  // T0：删掉成功上报 ⇒ S1 必红（还原 mtime 用变异前的 st）
  const cSt = fs.statSync(CARD)
  const cOrig = read(CARD)
  const noReport = cOrig.replace(
    /      \.then\(\(\) => \{[\s\S]*?onFavoriteChange\?\.\(series\.id, next\)\s*\}\)/,
    '      .then(() => { /* removed */ })',
  )
  try {
    fs.writeFileSync(CARD, noReport, 'utf8')
    const c = read(CARD)
    ok('T0 反向变异（删成功上报）S1 判红',
      !/\.then\(\(\) => \{[\s\S]{0,300}?onFavoriteChange\?\.\(series\.id, next\)/.test(c),
      'S1 still green on mutated SeriesCard')
  } finally {
    fs.writeFileSync(CARD, cOrig, 'utf8')
    fs.utimesSync(CARD, new Date(cSt.atimeMs), new Date(cSt.mtimeMs))
  }

  // T1：删掉父级回填 setSeries ⇒ S3 必红
  const pSt = fs.statSync(PANEL)
  const pOrig = read(PANEL)
  const pLs = pOrig.split('\n')
  const hIdx = pLs.findIndex((l) => l.includes('onFavoriteChange={(id, favorite) =>'))
  let sIdx = -1
  if (hIdx >= 0) {
    for (let i = hIdx; i < pLs.length && i < hIdx + 20; i++) {
      if (pLs[i].trimStart().startsWith('setSeries((prev) =>')) { sIdx = i; break }
    }
  }
  if (sIdx >= 0) {
    // 删除 setSeries((prev) => ... ) 三行（含结尾 `)` 行）
    pLs.splice(sIdx, 3)
  }
  const noSync = pLs.join('\n')
  try {
    fs.writeFileSync(PANEL, noSync, 'utf8')
    const p = read(PANEL)
    const hs = p.indexOf('onFavoriteChange={(id, favorite) => {')
    const he = p.indexOf('onTagClick={setActiveTagId}', hs)
    const h = hs >= 0 && he > hs ? [p.slice(hs, he)] : null
    ok('T1 反向变异（删父级回填）S3 判红',
      !h || !/setSeries\(\(prev\) =>/.test(h[0]),
      'S3 still green on mutated MediaLibraryPanel')
  } finally {
    fs.writeFileSync(PANEL, pOrig, 'utf8')
    fs.utimesSync(PANEL, new Date(pSt.atimeMs), new Date(pSt.mtimeMs))
  }
}

console.log('[BUG-1061] 收藏写入父级同步验收')
gate()
if (process.argv.includes('--teeth')) teeth()
console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
