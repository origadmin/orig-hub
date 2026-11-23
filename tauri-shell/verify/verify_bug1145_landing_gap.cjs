'use strict'

/**
 * BUG-1145 验收：TG 入库组内序错乱。
 *
 * 用户原话：「【AI短剧】《母上攻略》EP1-3集花魁版，3 条，组内序 EP1 EP4 EP5，
 * 正确位 1 2 3，有时候还出现 1 10 11 12。连最基础的 +1 都不会算吗？」
 *
 * 根因：`buildLandingRows` byTitle 分支把 `collectHintSlots` 展开的区间**终点**
 * 当续排锚点（`byTitleBase = maxHint + 1`），而 TG 相册只有首条带 caption
 * （EP1-3），另两条无 hint ⇒ 落 4/5。区间 1-9 ⇒ 落 10/11/12。
 *
 * 判据（byTitle）：
 *   G1 区间首条 + 2 条无 hint ⇒ 1,2,3（填区间空槽，不再从终点+1续）
 *   G2 首行 hintEnd 不得保留 3（否则一条吃三集，仍写 episode_no_end）
 *   G3 区间 1-9 + 3 条无 hint ⇒ 1,2,3,4（不得出现 10+）
 *   G4 不回归 BUG-1066：混合绝对号 [1-3, hint=10, null, null] ⇒ 1,10,11,12
 *   G5 不回归 BUG-1066：5 条各有单号 hint ⇒ 1,2,3,4,5
 *   G6 不回归 BUG-1063：两条同区间 13-14 ⇒ 13,14，hintEnd 清空
 *   G7 不回归 BUG-1066：append 目标季 EP5 + 批 1~5 ⇒ 6,7,8,9,10
 *   G8 无 hint 的纯批次（相册无标题）⇒ 1,2,3（原顺序语义）
 *
 * 反向证伪（--teeth）：把锚点换回「区间终点+1」⇒ G1/G2/G3 必红。
 *
 * Run:     node verify/verify_bug1145_landing_gap.cjs
 * Falsify: node verify/verify_bug1145_landing_gap.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestLanding.ts')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1145-')),
    'ingestLanding.cjs',
  )
  let source = fs.readFileSync(SRC, 'utf8')
  if (TEETH) {
    // 反向证伪：禁用空槽填充 + 把锚点换回「区间展开终点+1」的旧错法。
    // 双管齐下确保 G1/G2/G3 确实退回旧行为，防止断言恒绿。
    source = source.replace(
      'if (byTitle && freeSlots.length > 0)',
      'if (false /* TEETH */ && freeSlots.length > 0)',
    )
    source = source.replace(
      'let auto = byTitle ? byTitleAnchor + 1 : sequentialBase',
      'let auto = byTitle ? byTitleBase : sequentialBase',
    )
    if (!source.includes('byTitle ? byTitleBase') || !source.includes('/* TEETH */')) {
      throw new Error('teeth: failed to install old anchor back')
    }
  }
  const tmpTs = path.join(path.dirname(out), 'ingestLanding.ts')
  fs.writeFileSync(tmpTs, source)
  esbuild.buildSync({ entryPoints: [tmpTs], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const { parseEpisodeRange, buildLandingRows } = loadModule()
let failures = 0
function check(name, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

const byTitle = { numbering: 'byTitle', startNo: 1, epMaxInSeason: 0, hasChosenSeries: false }
const append5 = { numbering: 'append', startNo: 1, epMaxInSeason: 5, hasChosenSeries: true }

function rows(seeds, opt) {
  return buildLandingRows(seeds, opt).filter((r) => r.kind === 'video')
}
function eps(seeds, opt) {
  return rows(seeds, opt).map((r) => r.episodeNo).join(',')
}

console.log('=== BUG-1145 组内序空槽续排验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

const p = parseEpisodeRange('【AI短剧】《母上攻略》EP1-3集花魁版')
check('P1 标题 EP1-3 解析为 {hint:1,hintEnd:3}', p.hint === 1 && p.hintEnd === 3, JSON.stringify(p))

// 相册只有首条带 caption；另两条无标题（用户真实数据形态）
const album = [
  { messageId: 101, kind: 'video', hint: 1, hintEnd: 3 },
  { messageId: 102, kind: 'video', hint: null, hintEnd: null },
  { messageId: 103, kind: 'video', hint: null, hintEnd: null },
]
check('G1 EP1-3 + 3 条 ⇒ 1,2,3', eps(album, byTitle) === '1,2,3', `got=${eps(album, byTitle)}`)
check('G2 首行 hintEnd 不得保留 3', rows(album, byTitle)[0].hintEnd == null,
  `got=${JSON.stringify(rows(album, byTitle)[0])}`)

const album9 = [
  { messageId: 201, kind: 'video', hint: 1, hintEnd: 9 },
  { messageId: 202, kind: 'video', hint: null, hintEnd: null },
  { messageId: 203, kind: 'video', hint: null, hintEnd: null },
  { messageId: 204, kind: 'video', hint: null, hintEnd: null },
]
check('G3 EP1-9 + 4 条 ⇒ 1,2,3,4（无 10+）', eps(album9, byTitle) === '1,2,3,4', `got=${eps(album9, byTitle)}`)

// BUG-1066 保留：混合绝对号，hint=10 是真实绝对落位，无 hint 行接其后
const mixed = [
  { messageId: 301, kind: 'video', hint: 1, hintEnd: 3 },
  { messageId: 302, kind: 'video', hint: 10, hintEnd: null },
  { messageId: 303, kind: 'video', hint: null, hintEnd: null },
  { messageId: 304, kind: 'video', hint: null, hintEnd: null },
]
check('G4 混合绝对号 1-3 + 10 + 2 无提示 ⇒ 1,10,11,12',
  eps(mixed, byTitle) === '1,10,11,12', `got=${eps(mixed, byTitle)}`)

const singles = [1, 2, 3, 4, 5].map((n) => ({ messageId: 400 + n, kind: 'video', hint: n, hintEnd: null }))
check('G5 byTitle 5 条单号 hint ⇒ 1,2,3,4,5', eps(singles, byTitle) === '1,2,3,4,5', `got=${eps(singles, byTitle)}`)

const sameRange = [
  { messageId: 501, kind: 'video', hint: 13, hintEnd: 14 },
  { messageId: 502, kind: 'video', hint: 13, hintEnd: 14 },
]
const sr = rows(sameRange, byTitle)
check('G6 两条同区间 13-14 ⇒ 13,14 且 hintEnd 清空',
  sr.map((r) => r.episodeNo).join(',') === '13,14' && sr.every((r) => r.hintEnd == null),
  JSON.stringify(sr.map((r) => ({ no: r.episodeNo, end: r.hintEnd }))))

check('G7 append + 目标季 EP5 + 批 1~5 ⇒ 6,7,8,9,10', eps(singles, append5) === '6,7,8,9,10', `got=${eps(singles, append5)}`)

const noHint = [1, 2, 3].map((n) => ({ messageId: 600 + n, kind: 'video', hint: null, hintEnd: null }))
check('G8 全无 hint ⇒ 1,2,3', eps(noHint, byTitle) === '1,2,3', `got=${eps(noHint, byTitle)}`)

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
