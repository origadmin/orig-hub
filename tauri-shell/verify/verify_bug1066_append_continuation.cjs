'use strict'

/**
 * BUG-1066 验收：缓存入库「追加」必须从目标季已有最大集号之后续排。
 *
 * 用户原话：「缓存入库 -> 1~5（已经有旧的1~5），底部默认追加，但是正确的应该是 6 开始，
 * 当前解析的是对的，但是 TAB 在追加上就显得不对了。追加应该是从 6 开始。」
 *
 * 根因：`buildLandingRows` 在 `append` 下仍让有标题号的行直接落 `hint`，
 * 且 TgPanel 的 mode/help/warning 按 `hasHints` 显示「按标题集号」，
 * 于是底部选着「追加」、读数却是 EP1–EP5，写库也落 EP1–EP5。
 *
 * 判据：
 *   P1 标题 `1~5` 解析为区间 1..5；
 *   L1 append + 目标季 EP1–EP5 + 新批 1~5 ⇒ EP6–EP10；
 *   L2 byTitle 仍保留旧绝对语义 ⇒ EP1–EP5；
 *   L3 单视频区间 `1~5` 在 append 下按跨度平移 ⇒ EP6–EP10；
 *   L4 多视频区间 `13-14` 在 append 下展开为 EP6/EP7，不切 6-1/6-2；
 *   L5 多视频同提示 13 在 append 下落 EP6-1/EP6-2；
 *   L6 空目标季 append 退化为标题起点，不把 13-14 压成 EP1/EP2；
 *   L7 custom 忽略标题绝对号；
 *   S1–S5 弹窗四模式互斥、标签/help/warning 与 effNumbering 同源、组内序仍 byTitle；
 *   D1–D2 设计真源写入四模式裁定。
 *
 * 反向证伪（--teeth）：装回「append 仍按标题绝对号」⇒ L1 必红。
 *
 * Run:     node verify/verify_bug1066_append_continuation.cjs
 * Falsify: node verify/verify_bug1066_append_continuation.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const ROOT = path.resolve(REPO, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestLanding.ts')
const TSPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const TGFILTER = path.join(REPO, 'src', 'components', 'TgFilterPanel.tsx')
const DESIGN = path.join(ROOT, 'docs', 'design', 'architecture', 'tg-ingest-flow-analysis.md')
const MEDIA_RULES = path.join(ROOT, 'docs', 'MEDIA-RULES.md')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1066-')),
    'ingestLanding.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const { parseEpisodeRange, collectHintSlots, buildLandingRows } = loadModule()
let failures = 0
function check(name, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

const appendOpt = {
  numbering: 'append',
  startNo: 1,
  epMaxInSeason: 5,
  hasChosenSeries: true,
}
const seeds1to5 = [1, 2, 3, 4, 5].map((n) => ({
  messageId: 100 + n,
  kind: 'video',
  hint: n,
  hintEnd: null,
}))
const seedsRange1to5 = [{ messageId: 201, kind: 'video', hint: 1, hintEnd: 5 }]
const seedsRange13to14 = [
  { messageId: 301, kind: 'video', hint: 13, hintEnd: 14 },
  { messageId: 302, kind: 'video', hint: 13, hintEnd: 14 },
]
const seedsSame13 = [
  { messageId: 401, kind: 'video', hint: 13, hintEnd: null },
  { messageId: 402, kind: 'video', hint: 13, hintEnd: null },
]

function eps(seeds, opt) {
  return buildLandingRows(seeds, opt).filter((r) => r.kind === 'video').map((r) => r.episodeNo)
}

console.log('=== BUG-1066 追加续号验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

const parsed = parseEpisodeRange('1~5')
check('P1 标题 1~5 解析为区间 1..5',
  parsed.hint === 1 && parsed.hintEnd === 5,
  JSON.stringify(parsed))
check('P2 collectHintSlots 展开 1..5 为五个槽位',
  collectHintSlots(seeds1to5).join(',') === '1,2,3,4,5',
  collectHintSlots(seeds1to5).join(','))

const appended = eps(seeds1to5, appendOpt).join(',')
check('L1 已有 EP1–EP5 + 新批 1~5 + append ⇒ 6,7,8,9,10',
  appended === '6,7,8,9,10', `got=${appended}`)

const byTitle = eps(seeds1to5, { ...appendOpt, numbering: 'byTitle' }).join(',')
check('L2 byTitle 仍按标题绝对号落 1,2,3,4,5（撞号并入保留）',
  byTitle === '1,2,3,4,5', `got=${byTitle}`)

const singleRange = buildLandingRows(seedsRange1to5, appendOpt)[0]
check('L3 单视频区间 1~5 + append ⇒ EP6 且终点平移到 10',
  singleRange.episodeNo === 6 && singleRange.hintEnd === 10 && singleRange.episodePart === 0,
  JSON.stringify(singleRange))

const rangeRows = buildLandingRows(seedsRange13to14, appendOpt)
check('L4 两视频区间 13-14 + 已有 EP5 ⇒ EP6/EP7，不切 6-1/6-2',
  rangeRows.map((r) => r.episodeNo).join(',') === '6,7' &&
    rangeRows.map((r) => r.episodePart).join(',') === '0,0' &&
    rangeRows.map((r) => r.hintEnd).join(',') === ',',
  JSON.stringify(rangeRows))

const sameRows = buildLandingRows(seedsSame13, appendOpt)
check('L5 两视频同提示 13 + append ⇒ EP6-1/EP6-2',
  sameRows.map((r) => `${r.episodeNo}-${r.episodePart}`).join(',') === '6-1,6-2',
  JSON.stringify(sameRows))

const freshRange = eps(seedsRange13to14, { ...appendOpt, epMaxInSeason: 0, hasChosenSeries: false })
check('L6 空目标季 append 退化为标题起点 13/14，不压成 1/2',
  freshRange.join(',') === '13,14', `got=${freshRange.join(',')}`)

const custom = eps(seeds1to5, { ...appendOpt, numbering: 'custom', startNo: 7 }).join(',')
check('L7 custom 忽略标题绝对号 ⇒ 7,8,9,10,11',
  custom === '7,8,9,10,11', `got=${custom}`)

const tspanel = fs.readFileSync(TSPANEL, 'utf8')
check('S1 弹窗四模式互斥且默认 append',
  /useState<'append' \| 'byTitle' \| 'fromStart' \| 'custom'>\('append'\)/.test(tspanel) &&
    /\['append',[\s\S]{0,200}\['byTitle',/.test(tspanel),
  '四模式未落地')
check('S2 模式标签读 effNumbering，不再按 hasHints 谎称按标题集号',
  /effNumbering === 'append'[\s\S]{0,160}'追加'[\s\S]{0,240}effNumbering === 'byTitle'/.test(tspanel) &&
    !/\{hasHints\s*\n\s*\? zh\s*\n\s*\? '按标题集号'/.test(tspanel),
  'mode 仍按 hasHints 分支')
check('S3 help / warning 说明 append 只给相对顺序',
  /标题集号只决定相对顺序/.test(tspanel) &&
    /只用于识别相对顺序/.test(tspanel) &&
    /要按标题原集号入库请改选「按标题集号」/.test(tspanel) &&
    !/「追加」不改变这些编号/.test(tspanel),
  '旧 help/warning 仍在')
check('S4 byTitle 映射为后端 from_start，绝对落位仍由 landingRows 承载',
  /choice\.numbering\?\.mode === 'byTitle'\s*\n\s*\? 'fromStart'/.test(tspanel) &&
    /const backendNumberingMode = effNumbering === 'byTitle' \? 'fromStart' : effNumbering/.test(tspanel),
  '后端映射缺失')

const tgfilter = fs.readFileSync(TGFILTER, 'utf8')
check('S5 组内序预览用 byTitle，保留 13-14 ⇒ EP13/EP14',
  /numbering: 'byTitle'/.test(tgfilter) && /ep: landing\[i\]\?\.episodeNo/.test(tgfilter),
  '组内序仍套用追加偏移')

const design = fs.readFileSync(DESIGN, 'utf8')
const mediaRules = fs.readFileSync(MEDIA_RULES, 'utf8')
check('D1 设计真源记录 M12 与四模式互斥表',
  /`M12`/.test(design) && /编号模式互斥（BUG-1066/.test(design) && /EP6–EP10/.test(design),
  '设计文档未写入 BUG-1066 裁定')
check('D2 MEDIA-RULES 写入四选互斥规则',
  /编号模式四选互斥（BUG-1066）/.test(mediaRules) && /`按标题集号`/.test(mediaRules),
  'MEDIA-RULES 未写入')

if (TEETH) {
  // 旧实现：append 下有标题号的行直接落 hint，等价于 byTitle。
  const legacy = eps(seeds1to5, { ...appendOpt, numbering: 'byTitle' }).join(',')
  const red = legacy === '1,2,3,4,5' && legacy !== '6,7,8,9,10'
  check('T0 反向证伪：旧 append 按标题绝对号落 1..5，L1 必红', red,
    `legacy=${legacy}`)
  if (!red) {
    console.error('FALSIFY FAILED: legacy implementation unexpectedly passed')
    process.exit(3)
  }
  console.log(`\nRESULT: FAIL expected in teeth mode (${failures} failures); criteria have teeth`)
  process.exit(1)
}

console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
process.exit(failures === 0 ? 0 : 1)
