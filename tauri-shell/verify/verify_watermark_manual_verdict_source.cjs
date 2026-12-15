#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1373 / BL15 用户 2026-12-15 组合判定裁定）：
 *   黑名单=污染水印、白名单=官方水印、未登记=未知。
 *   视频态组合推导：有黑（黑+白）⇒ 污染(2)；全白 ⇒ 官方(1)；
 *   白+未知 / 仅未知 / 中间态 / 无识别文字 ⇒ 未定(0)；OCR 不可用 ⇒ 未标注(0)。
 *
 *   MV1 纯函数行为：`deriveWatermarkVerdictFromStates()` 组合推导 + `manualWatermarkVerdict()` 汇总；
 *   MV2 TG 面板标记 = 已入库 verdict 与未入库探测派生 verdict 的组合（探测黑水印必须显示）；
 *   MV3 按集跳过规则命中污染判定（verdict=2 或名单黑态）；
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
function loadExports(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}
const ex = loadExports(src)
const manual = ex.manualWatermarkVerdict
const derive = ex.deriveWatermarkVerdictFromStates
ok('P1 未标条目汇总为未确认', manual(['a', 'b'], { a: 0, b: 0 }) === 0)
ok('P2 已入库正常态汇总为官方', manual(['a'], { a: 1 }) === 1)
ok('P3 污染压过官方', manual(['a', 'b'], { a: 1, b: 2 }) === 2)
ok('P4 无关 ref 与空值不误判', manual(['a', 'b'], { a: null, b: undefined, other: 2 }) === 0)
ok('D1 OCR 不可用恒为未标注', derive(['black', 'white'], false) === 0 && derive([], false) === 0)
ok('D2 全白判官方', derive(['white'], true) === 1 && derive(['white', 'white'], true) === 1)
ok('D3 有黑（含黑+白）判污染', derive(['black'], true) === 2 && derive(['black', 'white'], true) === 2)
ok('D4 白+未知判未定', derive(['white', 'new'], true) === 0)
ok('D5 仅未知判未定', derive(['new'], true) === 0 && derive(['new', 'new'], true) === 0)
ok('D6 中间态/无文字判未定', derive(['white', 'middle'], true) === 0 && derive([], true) === 0)

// MV2/MV3：数据流锚点（判据盯语义，不盯变量名）。
const combinesProbe = (s) => {
  const i = s.indexOf('const watermarkMarkVerdict')
  const j = s.indexOf('/* ---- BUG-1362', i)
  const body = i >= 0 ? s.slice(i, j > i ? j : i + 1200) : ''
  return !!body
    && /deriveWatermarkVerdictFromStates\(/.test(body)
    && /manualWatermarkVerdict\(unitRefs\(u\)\.map\(\(x\) => x\.ref\), watermarkVerdicts\)/.test(body)
    && /probes\[u\.key\]\?\.result/.test(body)
    && /watermarkMarkVerdict/.test(s)
}
const ruleDirty = (s) => {
  const a = s.indexOf('function watermarkRuleHitOf(')
  const b = s.indexOf('\n}', a)
  const body = a >= 0 && b > a ? s.slice(a, b) : ''
  return !!body
    && /mark\?\.verdict === WATERMARK_VERDICT_DIRTY/.test(body)
    && /s\.state === 'black'/.test(body)
}
// BUG-1362（用户 2026-12-14）：未入库行不展示 OCR 水印原文。
const textHidden = (s) =>
  !/data-watermark-text=/.test(s) && !/watermarkTextOf/.test(s)
ok('MV2 面板标记组合已入库 verdict 与探测派生 verdict', combinesProbe(panel))
ok('MV3 跳过规则命中污染判定（verdict=2 或名单黑态）', ruleDirty(panel))
ok('MV4 未入库行不展示 OCR 水印原文', textHidden(panel))

if (process.argv.includes('--teeth')) {
  const mutantFn = src.replace("if (states.includes('black')) return 2", "if (states.includes('black')) return 0")
  let red = false
  try { red = loadExports(mutantFn).deriveWatermarkVerdictFromStates(['black', 'white'], true) !== 2 } catch { red = true }
  ok('牙齿 D3 有黑判污染改坏必红', mutantFn !== src && red, '纯函数变异未变红')

  const noProbe = panel.replace('const result = probes[u.key]?.result', 'const result = null')
  ok('牙齿 MV2 去掉探测派生必红', noProbe !== panel && !combinesProbe(noProbe))
  const noRuleVerdict = panel.replace(
    'return mark?.verdict === WATERMARK_VERDICT_DIRTY\n    || (mark?.listStates ?? []).some((s) => s.state === \'black\')',
    "return (mark?.listStates ?? []).some((s) => s.state === 'black')",
  )
  ok('牙齿 MV3 规则丢污染判定必红', noRuleVerdict !== panel && !ruleDirty(noRuleVerdict))
  ok('牙齿 MV4 恢复水印文字展示必红', !textHidden(panel + '\nvoid watermarkTextOf(u)'))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
