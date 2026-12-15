#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1378）：筛选入库的目标预选必须是「筛选名同名剧 > 上次记忆 > 不选」。
 *
 * 用户 2026-12-16 原话：「可能是没进正确的剧集,但是这不应该,因为是从筛选->入库的?」
 * 旧实现 `const pick = mem ?? same` 让 localStorage 的上次剧集压过筛选名同名剧，
 * 随后 `seriesId: chosen.id` 把错剧钉进 cache_task.series_key。
 *
 * ## 判据
 *   S1 纯函数真源存在并导出 pickIngestTarget
 *   S2 TgPanel 挂载预选调用 pickIngestTarget(rows, defaultName, memoryTitle)
 *   S3 旧优先级 mem ?? same 不再出现
 *   S4 提交仍走 seriesId: chosen.id，contentType 未被本判据串改
 *   S5 规格 §2.4 + ING-7 台账写入优先级裁定
 *   D1–D4 真跑纯函数：同名优先 / 无同名回落记忆 / 无记忆不选 / trim 且不改入参
 *
 * ## 牙齿（--teeth）
 *   T1 纯函数装回记忆优先 ⇒ D1 必红
 *   T2 TgPanel 装回 mem ?? same ⇒ S2/S3 必红
 *   T3 纯函数去掉同名精确匹配 ⇒ D1 必红
 *
 * 用法：node tauri-shell/verify/verify_bug1378_filter_ingest_target.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const PANEL_REL = 'tauri-shell/src/components/TgPanel.tsx'
const MODULE_REL = 'tauri-shell/src/domains/tg/ingestTarget.ts'
const SPEC_REL = 'docs/design/specs/feature-ingest.md'
const panel = read(PANEL_REL)
const source = read(MODULE_REL)
const spec = read(SPEC_REL)

function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}

let mod = null
try { mod = loadModule(source) } catch { /* S1 会报红 */ }

const rows = [
  { id: 1, title: '筛选剧' },
  { id: 2, title: '上次剧' },
]

// --- S：结构 ---------------------------------------------------------------
ok('S1 纯函数真源存在并导出 pickIngestTarget',
  !!mod && typeof mod.pickIngestTarget === 'function')
ok('S2 TgPanel 挂载预选调用 pickIngestTarget(rows, defaultName, memoryTitle)',
  /import \{ pickIngestTarget \} from '\.\.\/domains\/tg\/ingestTarget'/.test(panel)
  && /pickIngestTarget\(rows, defaultName, memoryTitle\)/.test(panel))
ok('S3 旧优先级 mem ?? same 不再出现',
  !/mem\s*\?\?\s*same/.test(panel) && !/const pick\s*=\s*mem\b/.test(panel))
ok('S4 提交仍走 seriesId: chosen.id，contentType 不被串改',
  /seriesId: chosen\.id/.test(panel) && /contentType,/.test(panel))
ok('S5 规格 §2.4 + ING-7 台账写入优先级裁定',
  /同名剧必须优先于上次记忆/.test(spec) && /ING-7/.test(spec) && /BUG-1378/.test(spec))

// --- D：真跑纯函数 ---------------------------------------------------------
if (mod && typeof mod.pickIngestTarget === 'function') {
  const picked = mod.pickIngestTarget(rows, ' 筛选剧 ', '上次剧')
  ok('D1 同名优先于记忆', !!picked && picked.id === 1, JSON.stringify(picked))
  const fallback = mod.pickIngestTarget(rows, '新剧', '上次剧')
  ok('D2 无同名候选回落记忆', !!fallback && fallback.id === 2, JSON.stringify(fallback))
  const none = mod.pickIngestTarget(rows, '新剧', undefined)
  ok('D3 无同名且无记忆时不预选', none === null, JSON.stringify(none))
  const before = JSON.stringify(rows)
  const trimmed = mod.pickIngestTarget(rows, '上次剧 ', undefined)
  ok('D4 trim 后精确匹配且不改入参',
    !!trimmed && trimmed.id === 2 && JSON.stringify(rows) === before,
    JSON.stringify(trimmed))
} else {
  for (const n of ['D1', 'D2', 'D3', 'D4']) ok(n + ' 纯函数可真跑', false, '模块缺失或导出错误')
}

// --- 牙齿：装回旧实现必须红 ------------------------------------------------
if (process.argv.includes('--teeth')) {
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  const d1Red = (text) => {
    try {
      const m = loadModule(text)
      const got = m.pickIngestTarget(rows, '筛选剧', '上次剧')
      return !got || got.id !== 1
    } catch { return true }
  }

  const memoryFirst = source.replace(
    'if (same) return same\n  const remembered = memoryTitle?.trim() ?? \'\'',
    'const remembered = memoryTitle?.trim() ?? \'\'\n  if (remembered) return rows.find((row) => row.title === remembered) ?? null',
  )
  mutant('T1 纯函数装回记忆优先', memoryFirst !== source && d1Red(memoryFirst))

  const panelOld = panel.replace(
    'pickIngestTarget(rows, defaultName, memoryTitle)',
    'memoryTitle ? rows.find((r) => r.title === memoryTitle) : rows.find((r) => r.title === defaultName.trim())',
  )
  mutant('T2 TgPanel 装回 mem ?? same',
    panelOld !== panel && /memoryTitle \? rows\.find/.test(panelOld)
    && !/pickIngestTarget\(rows, defaultName, memoryTitle\)/.test(panelOld))

  const noExact = source.replace('row.title === wanted', 'row.title === \'\'')
  mutant('T3 纯函数去掉同名精确匹配', noExact !== source && d1Red(noExact))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
