#!/usr/bin/env node
'use strict'
/**
 * BUG-1306 判据：剧集详情「组缺口提示」移除并撤档。
 *
 * 用户裁定（2026-12-08）：Remove and retract —— 撤 UI、文案、规格章节、入口登记与旧判据；
 * 底层 `recacheSeriesGap` / `derive_gap_msg_ids` 若仍被独立补缓存链路使用则保留。
 *
 * L2 静态：
 *   S1 SeriesDetail 无 series-gap-* / gapEntries / gapExpanded / cachingGap / recacheSeriesGap
 *   S2 zh-CN/en-US 无 media.series.gap* / cacheGap* 文案
 *   S2b 全部语言包无 media.series.gap* / cacheGap* 文案（撤档不留翻译幽灵）
 *   S3 types.ts 不再声明 gapMsgIds（后端字段保留，前端零消费）
 *   S4 feature-ingest 只留移除记录，旧 §6 与 ING-2 要求撤回
 *   S5 ui-entries / module-surfaces 无 series-gap-* 登记
 *   S6 MANIFEST 无旧 verify_bug1276_gap_detail.cjs 与 series-gap-inline 断言
 *   S7 旧判据文件不存在
 * L3 反向证伪：T1–T5 把任一撤档对象装回必须 FAIL
 * L5 真浏览器 DOM：详情面板零 `[data-testid^="series-gap"]` 且零缺口文案
 *
 * Run: node tauri-shell/verify/verify_bug1306_remove_series_gap.cjs [--static-only] [--self-test] [--teeth]
 * Env: BUG1306_UI=http://127.0.0.1:5180/
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1306_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
let skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

/* ---------- 可独立自测的契约函数 ---------- */
const detailRemoved = (s) =>
  !/series-gap-(inline|detail|toggle|recache-gap|entry)/.test(s) &&
  !/\b(gapEntries|gapExpanded|cachingGap|cacheGap)\b/.test(s) &&
  !/recacheSeriesGap/.test(s) &&
  !/media\.series\.(gap|cacheGap)/.test(s)

const i18nRemoved = (zh, en) =>
  [zh, en].every((s) => !/"media\.series\.(gap|cacheGap)[^"]*"/.test(s))

const allLocalesRemoved = (locales) =>
  locales.every((s) => !/"media\.series\.(gap|cacheGap)[^"]*"/.test(s))

const typesRemoved = (s) => !/gapMsgIds/.test(s)

const docsRemoved = (ingest, entries, surfaces) =>
  /## 6\. 组缺口提示移除记录（BUG-1306）/.test(ingest) &&
  !/## 6\. 组内容缺失标识（BUG-1276 第二轮 NG）/.test(ingest) &&
  /ING-2[^\n]*已撤回/.test(ingest) &&
  !/series-gap-/.test(entries) &&
  !/series-gap-/.test(surfaces)

const manifestRemoved = (s) =>
  !/verify_bug1276_gap_detail\.cjs/.test(s) && !/series-gap-inline/.test(s)

/* ---------- L2 静态 ---------- */
function staticGate() {
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
  const en = read('tauri-shell/src/i18n/locales/en-US.json')
  const types = read('tauri-shell/src/types.ts')
  const ingest = read('docs/design/specs/feature-ingest.md')
  const entries = read('docs/standards/ui-entries.md')
  const surfaces = read('docs/audit/module-surfaces.md')
  const manifest = read('tauri-shell/verify/MANIFEST.md')

  ok('S1 SeriesDetail 零组缺口提示实现', detailRemoved(detail))
  ok('S2 中英文案零 gap/cacheGap 键', i18nRemoved(zh, en))
  const localeDir = path.join(ROOT, 'tauri-shell/src/i18n/locales')
  const localeSources = fs.readdirSync(localeDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => fs.readFileSync(path.join(localeDir, f), 'utf8'))
  ok('S2b 全部语言包零组缺口文案', allLocalesRemoved(localeSources))
  ok('S3 types.ts 零 gapMsgIds 声明', typesRemoved(types))
  ok('S4 feature-ingest 只留移除记录且 ING-2 已撤回', docsRemoved(ingest, entries, surfaces))
  ok('S5 入口登记零 series-gap-* 行', docsRemoved(ingest, entries, surfaces))
  ok('S6 MANIFEST 零旧判据与旧 testid 断言', manifestRemoved(manifest))
  ok('S7 旧 verify_bug1276_gap_detail.cjs 已删除',
    !exists('tauri-shell/verify/verify_bug1276_gap_detail.cjs'))
}

/* ---------- L3 反向证伪（用合成夹具，不依赖当前实现状态） ---------- */
function teeth() {
  const cleanDetail = 'const x = 1'
  const cleanI18n = '{ "other": "x" }'
  const cleanTypes = 'export interface GroupManifest { slotted: number }'
  const cleanEntries = '| other | x |'
  const cleanSurfaces = '| media | other |'
  const cleanIngest = [
    '## 6. 组缺口提示移除记录（BUG-1306）',
    '| `ING-2` | 已撤回：用户裁定移除并撤档 |',
  ].join('\n')
  const cleanManifest = '| verify_other.cjs | x | S2 |'
  const oldIngest = [
    '## 6. 组内容缺失标识（BUG-1276 第二轮 NG）',
    'series-gap-inline 必须可展开为逐条明细',
  ].join('\n')

  ok('T1 装回 series-gap-inline 必红',
    !detailRemoved(cleanDetail + '<div data-testid="series-gap-inline">x</div>'))
  ok('T2 装回 gapInline 文案键必红',
    !i18nRemoved(cleanI18n.replace('}', ', "media.series.gapInline": "x" }'), cleanI18n))
  ok('T3 装回 gapMsgIds 类型字段必红',
    !typesRemoved(cleanTypes.replace('slotted: number', 'gapMsgIds: number[]')))
  ok('T4 装回旧 §6 要求必红',
    !docsRemoved(oldIngest, cleanEntries, cleanSurfaces))
  ok('T5 装回旧判据 MANIFEST 行必红',
    !manifestRemoved(cleanManifest + '\n| verify_bug1276_gap_detail.cjs | x | S2 |'))
  ok('T6 任一语言包装回缺口文案必红',
    !allLocalesRemoved([cleanI18n, cleanI18n.replace('}', ', "media.series.gapBar": "x" }')]))
}

/* ---------- 自测：正负例都不依赖当前实现 ---------- */
function selfTest() {
  ok('ST1 干净实现判据通过', detailRemoved('const x = 1'))
  ok('ST2 缺口 UI 变异必红', !detailRemoved('data-testid="series-gap-detail"'))
  ok('ST3 中英文案删尽才通过',
    i18nRemoved('{ "media.series.other": "x" }', '{ "media.series.other": "x" }') &&
    !i18nRemoved('{ "media.series.cacheGap": "x" }', '{}'))
  ok('ST4 旧规格与登记一起撤才通过',
    docsRemoved(
      '## 6. 组缺口提示移除记录（BUG-1306）\n| `ING-2` | 已撤回 |',
      '| other | x |',
      '| media | other |',
    ) &&
    !docsRemoved('## 6. 组内容缺失标识（BUG-1276 第二轮 NG）', '| other |', '| other |'))
  ok('ST5 MANIFEST 删旧判据才通过',
    manifestRemoved('| verify_other.cjs | x | S2 |') &&
    !manifestRemoved('| verify_bug1276_gap_detail.cjs | x | S2 |'))
  ok('ST6 types.ts 删 gapMsgIds 才通过',
    typesRemoved('export interface X { slotted: number }') &&
    !typesRemoved('export interface X { gapMsgIds: number[] }'))
  ok('ST7 全部语言包删缺口文案才通过',
    allLocalesRemoved(['{}', '{ "other": 1 }']) &&
    !allLocalesRemoved(['{}', '{ "media.series.gapBar": "x" }']))
}

/* ---------- L5 真浏览器 DOM ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(1600)
    const ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="series-card"]'))
        .slice(0, 8)
        .map((el) => el.getAttribute('data-series-id'))
        .filter(Boolean))
    let opened = false
    for (const sid of ids) {
      await page.evaluate((id) => {
        document.querySelector('[data-testid="series-card"][data-series-id="' + id + '"]')?.click()
      }, sid)
      await sleep(900)
      opened = await page.evaluate(() => !!document.querySelector('[data-testid="series-detail-layout"]'))
      if (opened) break
    }
    ok('L5-0 真详情页可打开', opened, JSON.stringify(ids))
    if (!opened) return
    const found = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="series-gap"]'))
        .map((el) => el.getAttribute('data-testid')))
    ok('L5-1 真 DOM 零组缺口标记', found.length === 0, found.join(','))
    const text = await page.evaluate(() => document.body.innerText)
    ok('L5-2 真 DOM 零组缺口文案',
      !/组内还有|补缓存缺失|查看\s*\d+\s*条明细/.test(text))
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) {
    selfTest()
    console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
    process.exitCode = fail ? 1 : 0
    return
  }
  staticGate()
  if (TEETH) teeth()
  await domGate()
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  fail += 1
  console.error('FAIL harness error', e)
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = 1
})
