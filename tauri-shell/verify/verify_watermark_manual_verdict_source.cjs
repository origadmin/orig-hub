#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1352 / D1 用户裁定「配置中人为标示」）：
 *   MV1 纯函数行为：单元 verdict 只由 `media_item.watermark_verdict` 汇总，脏>正常>未标；
 *   MV2 TG 面板不读探测 verdict 作标记（BUG-1362 起也不再展示 OCR 原文）；
 *   MV3 按集跳过规则只认人为配置的黑态名单，机器 verdict 不参与；
 *   MV4 未入库行不展示 OCR 水印原文（BUG-1362 用户裁定）。
 *
 * 编号用 MV<n> 而非 M<n>：`M<n>` 是本仓保留的「讨论节点代号」命名空间，
 * 由 `check-docs.py` C7 强制要求进文末台账；判据项不得占用。
 *
 * Run: node tauri-shell/verify/verify_watermark_manual_verdict_source.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const MODULE_REL = 'tauri-shell/src/domains/tg/watermarkVerdict.ts'
const PANEL_REL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const src = read(MODULE_REL)
const panel = read(PANEL_REL)

// MV1：真跑纯函数（不是匹配新代码串），用 TypeScript 转成 CJS 后在隔离沙箱执行。
function loadFn(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports.manualWatermarkVerdict
}
const fn = loadFn(src)
ok('P1 未标条目汇总为未确认', fn(['a', 'b'], { a: 0, b: 0 }) === 0)
ok('P2 仅人为标正常才显示正常', fn(['a'], { a: 1 }) === 1)
ok('P3 人为标脏压过正常', fn(['a', 'b'], { a: 1, b: 2 }) === 2)
ok('P4 无关 ref 与空值不误判', fn(['a', 'b'], { a: null, b: undefined, other: 2 }) === 0)
ok('P5 探测文字不在入参里，无法影响 verdict', fn.length === 2)

// MV2/MV3：数据流锚点（判据盯语义，不盯变量名）。
const noProbeVerdict = (s) =>
  !/probeVerdict/.test(s)
  && !/watermark\?\.verdict/.test(s)
  && /manualWatermarkVerdict\(unitRefs\(u\)\.map\(\(x\) => x\.ref\), watermarkVerdicts\)/.test(s)
const noMachineRule = (s) => {
  const a = s.indexOf('function watermarkRuleHitOf(')
  const b = s.indexOf('\n}', a)
  const body = a >= 0 && b > a ? s.slice(a, b) : ''
  return !!body && !/mark\?\.verdict/.test(body) && /s\.state === 'black'/.test(body)
}
// BUG-1362（用户 2026-12-14）：未入库行不展示 OCR 水印原文。
const textHidden = (s) =>
  !/data-watermark-text=/.test(s) && !/watermarkTextOf/.test(s)
ok('MV2 面板 verdict 只走人工标示纯函数', noProbeVerdict(panel))
ok('MV3 跳过规则只认配置黑态名单', noMachineRule(panel))
ok('MV4 未入库行不展示 OCR 水印原文', textHidden(panel))

if (process.argv.includes('--teeth')) {
  const mutantFn = src.replace('if (v === 2) return 2', 'if (v === 2) return 0')
  let red = false
  try { red = loadFn(mutantFn)(['a', 'b'], { a: 1, b: 2 }) !== 2 } catch { red = true }
  ok('牙齿 P 汇总优先级改坏必红', mutantFn !== src && red, '纯函数变异未变红')

  const withProbe = panel.replace(
    'manualWatermarkVerdict(unitRefs(u).map((x) => x.ref), watermarkVerdicts)',
    'probes[u.key]?.result?.watermark?.verdict ?? manualWatermarkVerdict(unitRefs(u).map((x) => x.ref), watermarkVerdicts)',
  )
  ok('牙齿 MV2 恢复机器判脏必红', withProbe !== panel && !noProbeVerdict(withProbe))
  const withMachineRule = panel.replace(
    "return (mark?.listStates ?? []).some((s) => s.state === 'black')",
    "if (mark?.verdict === WATERMARK_VERDICT_DIRTY) return true\n  return (mark?.listStates ?? []).some((s) => s.state === 'black')",
  )
  ok('牙齿 MV3 规则回读探测 verdict 必红', withMachineRule !== panel && !noMachineRule(withMachineRule))
  ok('牙齿 MV4 恢复水印文字展示必红', !textHidden(panel + '\nvoid watermarkTextOf(u)'))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
