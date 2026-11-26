'use strict'

/**
 * BUG-1063 验收：区间标题「第13-14集」必须在组内序、底部读数、landingRows、后端载荷四处统一。
 *
 * 根因：parseEpisodeRange 能读 13/14，但旧 parseEpisodeHint / hintEpisode 是两份同款四正则，
 * 遇到「第13-14集」落到裸「N集」取尾段 14 ⇒ 组内序 EP14 EP14、底部 EP14–EP14；
 * buildLandingRows 又把同区间两视频切成 13-1/13-2。四处不是同一真源。
 *
 * Run:     node verify/verify_bug1063_range_landing.cjs
 * Falsify: node verify/verify_bug1063_range_landing.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestLanding.ts')
const TSPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const TGFILTER = path.join(REPO, 'src', 'components', 'TgFilterPanel.tsx')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1063-')),
    'ingestLanding.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const { parseEpisodeRange, buildLandingRows } = loadModule()
let failures = 0
function check(name, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

const TITLE = '《琼明神女录 黄豆版》第13-14集 连载中 全系列完整版'
// BUG-1066：BUG-1063 验的是「标题区间 = 绝对落位」，新语义下必须用 byTitle；
// append/fromStart/custom 只给相对顺序，不能承载这条断言。
const opt = { numbering: 'byTitle', startNo: 1, epMaxInSeason: 0, hasChosenSeries: false }
const rangeSeeds = [
  { messageId: 111, kind: 'video', hint: 13, hintEnd: 14 },
  { messageId: 112, kind: 'video', hint: 13, hintEnd: 14 },
]
const singleSeeds = [
  { messageId: 211, kind: 'video', hint: 13, hintEnd: null },
  { messageId: 212, kind: 'video', hint: 13, hintEnd: null },
]

/** 旧四正则解析器：对「第13-14集」取尾段 14，用于反向证伪。 */
function legacyParse(text) {
  const compact = (text || '').replace(/\s+/g, '')
  for (const re of [/第(\d{1,4})[集话期回]/, /[Ss]\d{1,3}[Ee](\d{1,4})/, /(?:^|[^\dA-Za-z])(?:EP|Ep|ep|E|e)(\d{1,4})(?![\d])/, /(\d{1,4})[集话]/]) {
    const m = compact.match(re)
    if (m) return Number(m[1])
  }
  return null
}

/** 旧 buildLandingRows：同 hint 一律切分子号，区间终点不参与落位。 */
function legacyRows(seeds) {
  return seeds.map((s, i) => ({
    episodeNo: 13,
    episodePart: i + 1,
    hintEnd: 14,
  }))
}

console.log('=== BUG-1063 区间落位单一真源验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

const parsed = parseEpisodeRange(TITLE)
check('P1 parseEpisodeRange 区间起点=13、终点=14',
  parsed.hint === 13 && parsed.hintEnd === 14,
  JSON.stringify(parsed))

const rows = buildLandingRows(rangeSeeds, opt)
const eps = rows.map((r) => r.episodeNo).join(',')
const parts = rows.map((r) => r.episodePart).join(',')
const ends = rows.map((r) => r.hintEnd).join(',')
check('L1 两视频 + 第13-14集 ⇒ EP13/EP14，不切 13-1/13-2',
  eps === '13,14' && parts === '0,0', `eps=${eps} parts=${parts}`)
check('L2 展开后的每行不带 episode_no_end（避免每行又成合集）',
  ends === ',', `hintEnds=${ends}`)

const single = buildLandingRows(singleSeeds, opt)
check('L3 多视频同提示单号 13 ⇒ 仍切 13-1/13-2',
  single.map((r) => `${r.episodeNo}-${r.episodePart}`).join(',') === '13-1,13-2',
  single.map((r) => `${r.episodeNo}-${r.episodePart}`).join(','))

const one = buildLandingRows([rangeSeeds[0]], opt)[0]
check('L4 单视频 + 区间 ⇒ 一条 EP13，保留 episode_no_end=14',
  one.episodeNo === 13 && one.hintEnd === 14 && one.episodePart === 0,
  JSON.stringify(one))

const tspanel = fs.readFileSync(TSPANEL, 'utf8')
check('S1 TgPanel.parseEpisodeHint 委托 parseEpisodeRange，不再四正则取尾段',
  /return parseEpisodeRange\(text(?:, rules)?\)\.hint/.test(tspanel) &&
    !/第\(\\d\{1,4\}\)\[集话期回\]/.test(tspanel.slice(tspanel.indexOf('export function parseEpisodeHint'), tspanel.indexOf('export function parseEpisodeHint') + 500)),
  'parseEpisodeHint 仍独立取尾段')
check('S2 底部 minHint/maxHint 由 collectHintSlots 展开区间派生',
  /const hintSlots = collectHintSlots\(/.test(tspanel) &&
    /const epHints = hintSlots/.test(tspanel) &&
    !/\.map\(\(it\) => parseEpisodeHint\(it\.caption/.test(tspanel),
  'min/max 仍走旧单数字解析器')
check('S3 已删除独立图片目标选择器（BUG-1064 同源门禁）',
  !/data-testid="tg-photo-target"/.test(tspanel) && !/photoTargets,/.test(tspanel),
  'photoTargets / 图片归属区仍在')

const tgfilter = fs.readFileSync(TGFILTER, 'utf8')
check('S4 TgFilterPanel 无本地 hintEpisode，组内序 ep 来自 buildLandingRows',
  !/function hintEpisode\(/.test(tgfilter) &&
    /buildLandingRows\(seeds,/.test(tgfilter) &&
    /ep: landing\[i\]\?\.episodeNo/.test(tgfilter),
  '组内序仍由单数字正则派生')

if (TEETH) {
  const legacyHint = legacyParse(TITLE)
  const legacyEps = legacyRows(rangeSeeds).map((r) => `${r.episodeNo}-${r.episodePart}`).join(',')
  const red = legacyHint === 14 && legacyEps === '13-1,13-2'
  check('T0 反向证伪：旧解析器给 14/14 且旧落位给 13-1/13-2，判据必红', red,
    `legacyHint=${legacyHint} legacyRows=${legacyEps}`)
  if (!red) {
    console.error('FALSIFY FAILED: legacy implementation unexpectedly passed')
    process.exit(3)
  }
  console.log(`\nRESULT: FAIL expected in teeth mode (${failures} failures); criteria have teeth`)
  process.exit(1)
}

console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
process.exit(failures === 0 ? 0 : 1)
