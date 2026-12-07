#!/usr/bin/env node
/* BUG-1288：自动计算第五模式（T1–T5）判据：七分支纯函数 + 静态源码 + 牙齿反向证伪。 */
'use strict'
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src/domains/tg/ingestLanding.ts')
const PANEL = path.join(REPO, 'src/components/TgPanel.tsx')
const STD = path.resolve(REPO, '../docs/standards/ingest-dialog-standard.md')
const panel = fs.readFileSync(PANEL, 'utf8')
const std = fs.readFileSync(STD, 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function loadModule(sourceText = null) {
  const esbuild = require('esbuild')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1288-'))
  const out = path.join(dir, 'ingestLanding.cjs')
  if (sourceText == null) {
    esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  } else {
    esbuild.buildSync({
      stdin: { contents: sourceText, loader: 'ts', resolveDir: path.dirname(SRC) },
      bundle: true, format: 'cjs', platform: 'node', outfile: out,
    })
  }
  return require(out)
}
const srcText = fs.readFileSync(SRC, 'utf8')
const { resolveAutoRule } = loadModule()
const rule = (hints, videoCount, hintedVideoCount, epMaxInSeason, hasChosenSeries, hasRange = false) =>
  resolveAutoRule({ hints, videoCount, hintedVideoCount, epMaxInSeason, hasChosenSeries, hasRange })
/** 截图真实形态：标题 EP10–EP110 由 collectHintSlots 展开为 10..110 共 101 个槽位。 */
const screenshotRangeHints = Array.from({ length: 101 }, (_, i) => 10 + i)

// 11-25 档 §4.3 / §5 七分支
check('B1 空季连续标题号 ⇒ byTitle', rule([1, 2, 3], 3, 3, 0, false) === 'byTitle')
check('B2 单组区间标题且视频数≤跨度 ⇒ byTitle', rule([1, 2], 2, 1, 0, true, true) === 'byTitle')
check('B3 已有季撞号 ⇒ append', rule([10, 11], 2, 2, 16, true) === 'append')
check('B3b 截图形态 EP10–EP110 区间 ⇒ byTitle', rule(screenshotRangeHints, 5, 1, 16, true, true) === 'byTitle')
check('B4 混合有号/无号可填空槽 ⇒ byTitle', rule([2], 3, 1, 0, true) === 'byTitle')
check('B5 全无号 + 已有季 ⇒ append', rule([], 3, 0, 16, true) === 'append')
check('B6 全无号 + 空季新建 ⇒ fromStart', rule([], 3, 0, 0, false) === 'fromStart')
check('B7 不连续且跨度溢出 ⇒ ambiguous', rule([1, 9], 2, 2, 0, false) === 'ambiguous')
check('B7b forceAmbiguous ⇒ ambiguous', resolveAutoRule({ hints: [1, 2], videoCount: 2, hintedVideoCount: 2, epMaxInSeason: 0, hasChosenSeries: false, hasRange: false, forceAmbiguous: true }) === 'ambiguous')

check('S1 TgPanel 默认 auto', /useState<IngestNumberingMode>\('auto'\)/.test(panel))
check('S2 resolveAutoRule 被调用', /resolveAutoRule\(\{/.test(panel))
check('S3 第五选项存在', /\['auto', zh \? '自动计算' : 'Auto'/.test(panel))
check('S4 规则名可见（自动计算·）', /自动计算·\$\{autoRule/.test(panel))
check('S5 ambiguous 阻断提交', /effNumbering === 'auto' && autoRule === 'ambiguous'/.test(panel))
check('S6 backend enum 只收解析后的具体模式', /const backendNumberingMode =[\s\S]{0,160}effectiveNumbering/.test(panel))
check('S7 标准 D8 改五模式', /五选一/.test(std) && /resolveAutoRule/.test(std))

const fourOnly = panel.replace("useState<IngestNumberingMode>('auto')", "useState<IngestNumberingMode>('append')")
check('T1 装回默认追加必须红', !/useState<IngestNumberingMode>\('auto'\)/.test(fourOnly))
const noOption = panel.replace(/\['auto', zh \? '自动计算' : 'Auto'[^\n]*\n/, '')
check('T2 删第五选项必须红', !/\['auto', zh \? '自动计算' : 'Auto'/.test(noOption))
const hidden = panel.replace(/const inferredNumbering: IngestNumberingMode = 'auto'/, "const inferredNumbering: IngestNumberingMode = hasHints ? 'append' : 'fromStart'")
check('T3 装回隐藏推断必须红', !/const inferredNumbering: IngestNumberingMode = 'auto'/.test(hidden))
const oldStd = std.replace(/五选一/, '四选一')
check('T4 标准退回四选一必须红', !/五选一/.test(oldStd))
/* T5 牙齿：装回「先撞号就追加」的旧顺序（去掉区间短路），截图 B3b 必须判红。 */
const shortCircuit = "  if (rangeOk) return 'byTitle'"
const regressed = srcText.replace(shortCircuit, "  if (false && rangeOk) return 'byTitle'")
check('T5 区间优先级被移除必须红', regressed !== srcText &&
  loadModule(regressed).resolveAutoRule({
    hints: screenshotRangeHints, videoCount: 5, hintedVideoCount: 1,
    epMaxInSeason: 16, hasChosenSeries: true, hasRange: true,
  }) === 'append')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
