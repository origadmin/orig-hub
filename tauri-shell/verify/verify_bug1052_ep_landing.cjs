'use strict'

/**
 * BUG-1052 验收：缓存入库弹窗「最终入库 EP」必须单一真源、可从提示确认。
 *
 * 根因（用户报「逻辑黑洞」）：同一弹窗三套 EP 算法并存——
 *   ① 卡片徽标 = landingRows[].episodeNo（真正写库，标题带集号时直接用集号）；
 *   ② 集行/forecast「落位 EP4 起」= epMaxInSeason+1（纯展示，不入库）；
 *   ③ 组内序预览 = hintEpisode（第三套解析）。
 * 结果截图里徽标 EP1/EP2 却提示「落位 EP4–EP8」，用户无法确认入库到底是 1..5 还是 4..8。
 *
 * 修复（方案 B）：标题集号为唯一入库真源，集行/forecast/help/mode 全部从
 *   buildLandingRows(rowSeeds, landingOpts) 的 previewEps 派生，与卡片徽标、写库 override 同源。
 *
 * 判据：
 *   F1 有标题集号 + append + 季内已有 EP1-3 ⇒ 落位 1,2,3,4,5（不是 4..8）。
 *   F2 无标题集号 + append + 季内已有 EP1-3 ⇒ 落位 4,5,6,7,8（追加偏移只对无集号生效）。
 *   F3 custom 起点 ⇒ 从起点递推；标题集号优先级高于 append 偏移。
 *   S1 TgPanel 集行 epStart/epEnd 从 previewEps 派生（不再 epMaxInSeason+1）。
 *   S2 forecast 文案读 epText（与徽标同源），不再出现「起追加」假预测。
 *   S3 help 明说「最终入库=徽标」；mode 有标题集号时显示「按标题集号」，不谎称追加。
 *   S4 告警文案：有标题集号时说明按标题入库、不再「越编越大」。
 *   S5 submit 仍下发 landingRows（真源未被绕过）。
 *
 * 反向证伪（--teeth）：把落位公式换回「append 用 epMaxInSeason+1 覆盖所有行」⇒ F1 必红。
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

// --teeth：把 append 偏移错误地套到所有行（旧 bug 的等价形态）——会吞掉标题集号。
function teethEps(seeds, opt) {
  if (opt.numbering === 'append') {
    return seeds.filter((s) => s.kind === 'video').map((_, i) => opt.epMaxInSeason + 1 + i)
  }
  return eps(seeds, opt)
}
const calcEps = TEETH ? teethEps : eps

console.log('=== BUG-1052 落位真源验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

const numbered = calcEps(seedsNumbered, appendOpt).join(',')
check('F1 标题集号优先：append + 季内 EP1-3 ⇒ 1,2,3,4,5（非 4..8）',
  numbered === '1,2,3,4,5', `got=${numbered}`)

const nonumber = eps(seedsNoNumber, appendOpt).join(',')
check('F2 无标题集号才追加：append + 季内 EP1-3 ⇒ 4,5,6,7,8',
  nonumber === '4,5,6,7,8', `got=${nonumber}`)

const custom = calcEps(seedsNumbered, { ...appendOpt, numbering: 'custom', startNo: 7 }).join(',')
check('F3 custom：标题集号行优先，无集号行从起点递推 ⇒ 1,2,7,8,9',
  custom === '1,2,7,8,9', `got=${custom}`)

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
check('S3b 有标题集号时 mode 显示「按标题集号」，不谎称追加',
  /hasHints\s*\n\s*\? zh\s*\n\s*\? '按标题集号'/.test(src), 'mode 仍谎称追加')
check('S4 告警不再对有集号批次说「越编越大」',
  !/⚠ 将追加到 EP\$\{epMaxInSeason \+ 1\} 起/.test(src) && /撞已有集则并入备用源/.test(src),
  '旧告警仍在')
check('S5 submit 仍下发 landingRows 真源',
  /landingRows,/.test(src) && /explicitNumbering:\s*true/.test(src),
  'submit 未下发 landingRows')

console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
process.exit(failures === 0 ? 0 : 1)
