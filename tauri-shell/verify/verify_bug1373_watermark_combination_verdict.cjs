#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1373 / BL15，用户 2026-12-15 组合判定裁定）：
 *   黑名单 = 污染水印、白名单 = 官方水印、未登记 = 未知。
 *   视频态组合推导：有黑（黑+白）⇒ 污染(2)；全白 ⇒ 官方(1)；
 *   白+未知 / 仅未知 / 中间态 / 无识别文字 ⇒ 未定(0)；OCR 不可用 ⇒ 未标注(0)。
 *
 *   C1 后端 `probe_mark_verdict(list_states, ocr_ok)` 按组合推导；探测先查名单态再判定。
 *   C2 前端纯函数 `deriveWatermarkVerdictFromStates()` 与后端同口径（真跑 TS 转译）。
 *   C3 TG 行标记 = 已入库 verdict 与探测派生 verdict 组合；未入库行黑水印必须显示（BL13 仍只渲染黑）。
 *   C4 登记为黑/白后即时重算探测 verdict；组级聚合按组合语义（不能 1 压过 0）。
 *   C5 入库透传只写确定态 1/2（0/非法不写），后端按源写入。
 *   C6 文案与用户语义一致：黑=污染水印、白=官方水印、未登记=未知。
 *   C7 反向（--teeth）：改坏组合规则 / 行标记丢探测 / 文案回退 / 透传写未定 ⇒ 对应判据必红。
 *
 * Run: node tauri-shell/verify/verify_bug1373_watermark_combination_verdict.cjs [--teeth]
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

const FILES = {
  routes: 'download-engine/crates/orig-media/src/routes.rs',
  verdictTs: 'tauri-shell/src/domains/tg/watermarkVerdict.ts',
  ingestTs: 'tauri-shell/src/domains/tg/ingestWatermarkVerdict.ts',
  panel: 'tauri-shell/src/components/TgFilterPanel.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
}
const S = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))
const slice = (src, a, b) => {
  const i = src.indexOf(a); if (i < 0) return ''
  const j = b ? src.indexOf(b, i) : -1
  return j < 0 ? src.slice(i) : src.slice(i, j)
}

// --- C1：后端组合判定 -------------------------------------------------------
function c1(s = S) {
  const fn = slice(s.routes, 'pub fn probe_mark_verdict', '/// BUG-1373：入队载荷')
  const probe = slice(s.routes, 'async fn probe_frames_watermark_mark', '/// verdict 标记的完整下发结构')
  return /fn probe_mark_verdict\s*\(\s*list_states:\s*&\[&str\]\s*,\s*ocr_ok:\s*bool\s*\)/.test(fn)
    && /!ocr_ok[\s\S]{0,120}WATERMARK_VERDICT_UNKNOWN/.test(fn)
    && /iter\(\)\.any\([^)]*"black"\)[\s\S]{0,120}WATERMARK_VERDICT_DIRTY/.test(fn)
    && /!list_states\.is_empty\(\)[\s\S]{0,160}\.all\([^)]*"white"\)[\s\S]{0,120}WATERMARK_VERDICT_ORIGINAL/.test(fn)
    && /probe_list_states_for_texts\(st, &admitted\)/.test(probe)
    && /probe_mark_verdict_at\(\s*&admitted\s*,\s*&state_names\s*,\s*true/.test(probe)
    && /"listStates"/.test(probe)
}

// --- C2：前端纯函数真跑 -----------------------------------------------------
function loadTs(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}
function c2(s = S) {
  let ex
  try { ex = loadTs(s.verdictTs) } catch { return false }
  const d = ex.deriveWatermarkVerdictFromStates
  if (typeof d !== 'function') return false
  return d([], false) === 0
    && d(['black', 'white'], false) === 0
    && d(['black'], true) === 2
    && d(['black', 'white'], true) === 2
    && d(['white'], true) === 1
    && d(['white', 'white'], true) === 1
    && d(['white', 'new'], true) === 0
    && d(['new'], true) === 0
    && d(['white', 'middle'], true) === 0
    && d([], true) === 0
}

// --- C3：行标记组合 + 只渲染黑 ---------------------------------------------
function c3(s = S) {
  const markFn = slice(s.panel, 'const watermarkMarkVerdict', '/* ---- BUG-1362')
  const renderAt = s.panel.indexOf('data-testid="tg-filter-watermark-mark"')
  const before = renderAt >= 0 ? s.panel.slice(Math.max(0, renderAt - 500), renderAt) : ''
  return /manualWatermarkVerdict\(/.test(markFn)
    && /deriveWatermarkVerdictFromStates\(/.test(markFn)
    && /probes\[u\.key\]\?\.result/.test(markFn)
    && /Math\.max\(ingested, probeVerdict\)/.test(markFn)
    && /markVerdict === WATERMARK_VERDICT_DIRTY/.test(before)
}

// --- C4：登记即时重算 + 组级组合聚合 ---------------------------------------
function c4(s = S) {
  const reg = slice(s.panel, 'const registerRecognizedText', 'const recognizedTextsOf')
  return /setProbes\(\(prev\) =>/.test(reg)
    && /deriveWatermarkVerdictFromStates\(/.test(reg)
    && /listStates,\s*verdict/.test(reg)
    && /anyDirty\s*\?[\s\S]{0,40}WATERMARK_VERDICT_DIRTY/.test(s.panel)
    && /allOfficial\s*\?[\s\S]{0,40}WATERMARK_VERDICT_ORIGINAL/.test(s.panel)
}

// --- C5：入库只写确定态 1/2 ------------------------------------------------
function c5(s = S) {
  const fn = slice(s.routes, 'pub fn ingest_source_verdict', '/// 把探测抽出的 JPEG 帧')
  return /verdict !== 1 && verdict !== 2/.test(s.ingestTs)
    && /out\[String\(member\.messageId\)\] = verdict/.test(s.ingestTs)
    && /fn ingest_source_verdict/.test(fn)
    && /WATERMARK_VERDICT_ORIGINAL/.test(fn)
    && /WATERMARK_VERDICT_DIRTY/.test(fn)
    && /_ => None/.test(fn)
    && /ingest_source_verdict\(&req\.watermark_verdicts, \*msg_id\)/.test(s.routes)
}

// --- C6：文案语义 -----------------------------------------------------------
function c6(s = S) {
  const zh = JSON.parse(s.zh)
  const en = JSON.parse(s.en)
  return zh['media.watermark.stateBlack'] === '污染水印'
    && zh['media.watermark.stateWhite'] === '官方水印'
    && zh['media.watermark.newBadge'] === '未知'
    && zh['media.watermark.dirty'] === '污染水印'
    && zh['media.watermark.original'] === '官方水印'
    && zh['tg.watermarkColor.black'] === '污染水印'
    && zh['tg.watermarkColor.white'] === '官方水印'
    && en['media.watermark.stateBlack'] === 'Dirty watermark'
    && en['media.watermark.stateWhite'] === 'Official watermark'
    && en['media.watermark.newBadge'] === 'Unknown'
}

ok('C1 后端 probe_mark_verdict 按名单态组合推导（黑=污染/全白=官方/其余未定）', c1())
ok('C2 前端纯函数 deriveWatermarkVerdictFromStates 与后端同口径（真跑）', c2())
ok('C3 TG 行标记组合探测派生 verdict，行上只渲染黑水印', c3())
ok('C4 登记黑/白即时重算探测 verdict + 组级按组合语义聚合', c4())
ok('C5 入库透传只写确定态 1/2，后端按源写入', c5())
ok('C6 文案语义：黑=污染水印、白=官方水印、未登记=未知', c6())

if (process.argv.includes('--teeth')) {
  const teeth = [
    ['C1 后端去掉白名单全白分支', (x) => ({ ...x, routes: x.routes.replace('list_states.iter().all(|s| *s == "white")', 'false') }), c1],
    ['C2 前端把有黑判成未定', (x) => ({ ...x, verdictTs: x.verdictTs.replace("if (states.includes('black')) return 2", "if (states.includes('black')) return 0") }), c2],
    ['C2 前端把白+未知判成官方', (x) => ({ ...x, verdictTs: x.verdictTs.replace("states.every((s) => s === 'white')", 'true') }), c2],
    ['C3 行标记丢掉探测派生', (x) => ({ ...x, panel: x.panel.replace('const result = probes[u.key]?.result', 'const result = null') }), c3],
    ['C3 行上改回三态全渲染', (x) => ({ ...x, panel: x.panel.replace('markVerdict === WATERMARK_VERDICT_DIRTY', 'true') }), c3],
    ['C4 登记后不再重算探测 verdict', (x) => ({ ...x, panel: x.panel.replace('deriveWatermarkVerdictFromStates(', 'deriveX(') }), c4],
    ['C5 入库透传接受未定 0', (x) => ({ ...x, ingestTs: x.ingestTs.replace('verdict !== 1 && verdict !== 2', 'verdict === 3') }), c5],
    ['C6 文案回退成白=非水印', (x) => ({ ...x, zh: x.zh.replace('"media.watermark.stateWhite": "官方水印"', '"media.watermark.stateWhite": "白（非水印）"') }), c6],
  ]
  for (const [name, mutate, check] of teeth) {
    const m = mutate(S)
    const changed = Object.keys(S).some((k) => m[k] !== S[k])
    ok(`L3 ${name} ⇒ 判据必红`, changed && !check(m), changed ? '判据仍为真' : '变异未生效')
  }
}

console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
