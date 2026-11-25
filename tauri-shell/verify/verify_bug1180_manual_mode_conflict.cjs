'use strict'

/**
 * BUG-1180 验收：手改 EP 号与编号模式/上下移/rebase 的冲突协调（规格 §4.5）。
 *
 * 纯函数层（ingestLanding.ts 用 esbuild 转 CJS 加载）：
 *   R1 手改值钉住：任一模式下 buildLandingRows 后 setLandingRowEpisode，值保留。
 *   R2 上下移连 manual 一起交换，手改标记不留在原 messageId。
 *   R3 手改 → 上下移 → rebase 不撞号。
 *   T 反向证伪：把 swap 改回旧写法（{...r} 不带 manual）必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1180_manual_mode_conflict.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const esbuild = require(path.resolve(__dirname, '../node_modules/esbuild'))

const ROOT = path.resolve(__dirname, '../..')
const SOURCE = path.resolve(ROOT, 'tauri-shell/src/domains/tg/ingestLanding.ts')
const TEETH = process.argv.includes('--teeth')
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
let compileSeq = 0
function compile(srcText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bug1180-'))
  const src = path.join(dir, 'ingestLanding.ts')
  const out = path.join(dir, 'out' + (compileSeq++) + '.cjs')
  fs.writeFileSync(src, srcText)
  esbuild.buildSync({ entryPoints: [src], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}
const seeds = () => [1001, 1002, 1003].map((id) => ({ messageId: id, kind: 'video', hint: null, hintEnd: null }))
const opt = { numbering: 'fromStart', startNo: 1, epMaxInSeason: 0, hasChosenSeries: false }
const nos = (rows) => rows.map((r) => r.episodeNo).join(',')
const marks = (rows) => rows.map((r) => r.episodeNo + (r.manual ? '*' : '')).join(' ')
function hasDup(rows) {
  const key = rows.filter((r) => r.kind === 'video').map((r) => r.episodeNo + ':' + r.episodePart)
  return new Set(key).size !== key.length
}

function run(m) {
  console.log('A. R1 hand-edit overrides every mode')
  for (const numbering of ['append', 'byTitle', 'fromStart', 'custom']) {
    const o = { ...opt, numbering }
    let rows = m.buildLandingRows(seeds(), o)
    rows = m.setLandingRowEpisode(rows, 1003, 10)
    ok('A-' + numbering + ' manual value pinned', rows.find((r) => r.messageId === 1003).episodeNo === 10 && rows.find((r) => r.messageId === 1003).manual, marks(rows))
  }

  console.log('B. R2 swap moves manual marker with the slot')
  let rows = m.buildLandingRows(seeds(), opt)
  rows = m.setLandingRowEpisode(rows, 1003, 10)
  const swapped = m.swapLandingRows(rows, 1003, 1002)
  const sA = swapped.find((r) => r.messageId === 1002)
  const sB = swapped.find((r) => r.messageId === 1003)
  ok('B1 value 10 moved to 1002 with manual=true', sA.episodeNo === 10 && sA.manual === true, marks(swapped))
  ok('B2 old row 1003 got 2 with manual=false', sB.episodeNo === 2 && sB.manual === false, marks(swapped))

  console.log('C. R3 rebase after manual+swap has no collision')
  const reb = m.rebaseLandingRows(swapped, seeds(), opt)
  ok('C1 no duplicate (episodeNo,part) after rebase', !hasDup(reb), nos(reb))
  ok('C2 rebased manual value still pinned on 1002', reb.find((r) => r.messageId === 1002).episodeNo === 10, marks(reb))

  if (TEETH) {
    console.log('D. reverse mutation (teeth)')
    const src = fs.readFileSync(SOURCE, 'utf8')
    const mutant = src
      .replace('episodeNo: b.episodeNo, episodePart: b.episodePart, manual: b.manual', 'episodeNo: b.episodeNo, episodePart: b.episodePart')
      .replace('episodeNo: a.episodeNo, episodePart: a.episodePart, manual: a.manual', 'episodeNo: a.episodeNo, episodePart: a.episodePart')
    ok('T1 mutant drops manual swap', mutant.includes('episodeNo: b.episodeNo, episodePart: b.episodePart }'))
    const m2 = compile(mutant)
    let r2 = m2.buildLandingRows(seeds(), opt)
    r2 = m2.setLandingRowEpisode(r2, 1003, 10)
    const sw2 = m2.swapLandingRows(r2, 1003, 1002)
    const rb2 = m2.rebaseLandingRows(sw2, seeds(), opt)
    ok('T2 mutant reproduces the collision (teeth red)', hasDup(rb2), marks(rb2))
  }
}

run(compile(fs.readFileSync(SOURCE, 'utf8')))
console.log(`\nRESULT ${pass} PASS / ${fails.length} FAIL`)
if (fails.length) { console.log('FAILED: ' + fails.join(' | ')); process.exitCode = 1 }
