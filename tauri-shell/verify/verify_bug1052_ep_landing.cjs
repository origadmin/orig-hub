'use strict'

/**
 * BUG-1052 验收（BUG-1066 修订）：缓存入库弹窗「最终入库 EP」必须单一真源、可从提示确认。
 *
 * 根因（用户报「逻辑黑洞」）：同一弹窗三套 EP 算法并存——徽标、forecast、组内序各算一套，
 * 截图出现「徽标 EP1/EP2，却提示落位 EP4–EP8」。BUG-1052 先收敛为单一 landingRows 真源；
 * BUG-1066 再把「标题集号」与「追加」拆成互斥模式，避免底部选着追加却按标题绝对号落位。
 *
 * 判据：
 *   F1  byTitle + 季内已有 EP1-3 ⇒ 1,2,3,4,5（旧绝对语义仍有显式出口）。
 *   F1b append + 有标题集号 + 季内已有 EP1-3 ⇒ 4,5,6,7,8（BUG-1066：必须从尾部续）。
 *   F2  append + 无标题集号 ⇒ 4,5,6,7,8。
 *   F3  custom 起点 ⇒ 7,8,9,10,11（标题绝对号不再越过起始号）。
 *   S1  epStart/epEnd 从 previewEps 派生；S2 forecast 读 epText。
 *   S3  help 明说「最终入库=徽标」；mode 读 effNumbering，不因有标题号就谎称 byTitle。
 *   S4  告警说明追加只给相对顺序；S5 submit 仍下发 landingRows。
 *
 * 反向证伪（--teeth）：装回「append 仍按标题绝对号落位」⇒ F1b 必红。
 *
 * Run:     node verify/verify_bug1052_ep_landing.cjs
 * Falsify: node verify/verify_bug1052_ep_landing.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestLanding.ts')
const TSPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const TEETH = process.argv.includes('--teeth')

let failures = 0
function check(name, ok, detail) {
  const tag = ok ? 'PASS' : 'FAIL'
  if (!ok) failures++
  console.log(`${tag} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1052-')),
    'ingestLanding.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const { buildLandingRows } = loadModule()

// 截图同款数据：5 条视频，前两条标题带集号 EP1 / EP2，后三条无集号；季内已存在 EP1-3。
const seedsNumbered = [
  { messageId: 1, kind: 'video', hint: 1, hintEnd: null },
  { messageId: 2, kind: 'video', hint: 2, hintEnd: null },
  { messageId: 3, kind: 'video', hint: null, hintEnd: null },
  { messageId: 4, kind: 'video', hint: null, hintEnd: null },
  { messageId: 5, kind: 'video', hint: null, hintEnd: null },
]
const seedsNoNumber = seedsNumbered.map((s) => ({ ...s, hint: null }))

function eps(seeds, opt) {
  return buildLandingRows(seeds, opt).filter((r) => r.kind === 'video').map((r) => r.episodeNo)
}
const appendOpt = { numbering: 'append', startNo: 1, epMaxInSeason: 3, hasChosenSeries: true }

// --teeth：装回 BUG-1066 之前的语义——append 仍按标题绝对号落位、忽略目标季尾部。
function teethEps(seeds, opt) {
  if (opt.numbering === 'append') {
    return eps(seeds, { ...opt, numbering: 'byTitle' })
  }
  return eps(seeds, opt)
}
const calcEps = TEETH ? teethEps : eps

console.log('=== BUG-1052 落位真源验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

const byTitle = calcEps(seedsNumbered, { ...appendOpt, numbering: 'byTitle' }).join(',')
check('F1 byTitle 保留标题绝对号：季内 EP1-3 ⇒ 1,2,3,4,5',
  byTitle === '1,2,3,4,5', `got=${byTitle}`)

const numbered = calcEps(seedsNumbered, appendOpt).join(',')
check('F1b BUG-1066 append 从目标季尾部续：有标题号 + 季内 EP1-3 ⇒ 4,5,6,7,8',
  numbered === '4,5,6,7,8', `got=${numbered}`)

const nonumber = eps(seedsNoNumber, appendOpt).join(',')
check('F2 无标题集号 append 同样续尾：季内 EP1-3 ⇒ 4,5,6,7,8',
  nonumber === '4,5,6,7,8', `got=${nonumber}`)

const custom = calcEps(seedsNumbered, { ...appendOpt, numbering: 'custom', startNo: 7 }).join(',')
check('F3 custom：标题绝对号不再越权，从起点递推 ⇒ 7,8,9,10,11',
  custom === '7,8,9,10,11', `got=${custom}`)

const src = fs.readFileSync(TSPANEL, 'utf8')
check('S1 epStart/epEnd 从 previewEps 派生',
  /const epStart = previewEps\.length > 0 \? Math\.min\(\.\.\.previewEps\)/.test(src) &&
  /const epEnd = previewEps\.length > 0 \? Math\.max\(\.\.\.previewEps\)/.test(src),
  'previewEps 派生缺失')
check('S2 forecast 从 epText 派生，无「起追加」假预测',
  /季 \$\{effSeason\} · \$\{epText\}/.test(src) && !/起追加/.test(src),
  'forecast 未统一')
check('S3a help 明说最终入库=徽标',
  /最终入库集号 = 上方「顺序」区每条的 EP 徽标/.test(src), 'help 缺真源说明')
check('S3b mode 读 effNumbering，不因有标题号就谎称按标题集号',
  /effNumbering === 'append'[\s\S]{0,160}'追加'[\s\S]{0,240}effNumbering === 'byTitle'/.test(src),
  'mode 仍按 hasHints 谎称')
check('S4 告警说明 append 只给相对顺序（旧「按标题入库」文案已废）',
  !/「追加」不改变这些编号/.test(src) && /只用于识别相对顺序/.test(src) && /撞已有集则并入备用源/.test(src),
  '旧告警仍在')
check('S5 submit 仍下发 landingRows 真源',
  /landingRows,/.test(src) && /explicitNumbering:\s*true/.test(src),
  'submit 未下发 landingRows')

console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
process.exit(failures === 0 ? 0 : 1)
