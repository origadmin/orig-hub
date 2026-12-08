#!/usr/bin/env node
'use strict'
/**
 * BUG-1309 判据：TG 筛选的可见文案/注释不得宣称匹配文件名。
 *
 * 判据源：docs/design/decisions/TG-FILTER-DOWNLOAD-EVAL.md §零之一
 *   用户 2026-10-22「我筛选的是内容不是文件名,内容在消息中不在文件中」
 *   用户 2026-12-08「过滤不看文件名,这是需求明确的. 现在又出现了回退」
 *
 * L1 纯口径函数：copyOk / commentOk / sqlOk（自测与牙齿共用，不依赖当前实现）。
 * L2 静态：zh-CN/en-US 的 tg.filterMatchOn、store.rs 匹配注释与筛选 SQL。
 * L3 反向：旧文案 / 旧注释 / caption OR file_name 各自必红。
 * L5 真 DOM：打开规则命中面板，筛选控件的 caption 提示不含「文件名」且明示消息正文。
 *   M20（2026-12-08 用户 NG「组件多了一行」）：第二行副条整行删除，口径改为控件 title 提示，
 *   故本判据从「副条可见文字」改为「控件 title」——需求变更驱动的判据重写，非随代码放宽。
 *
 * Run: node tauri-shell/verify/verify_bug1309_caption_only_copy.cjs [--static-only] [--self-test] [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1309_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0, skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------- L1：口径函数（可独立自测） ---------- */
function copyOk(zhSrc, enSrc) {
  let zh, en
  try { zh = JSON.parse(zhSrc)['tg.filterMatchOn'] } catch { return false }
  try { en = JSON.parse(enSrc)['tg.filterMatchOn'] } catch { return false }
  if (typeof zh !== 'string' || typeof en !== 'string' || !zh.trim() || !en.trim()) return false
  const zhGood = /消息正文|caption/.test(zh) && !/文件名|标题\/说明/.test(zh)
  const enGood = /message text|caption/i.test(en) && !/file ?name|title\/description/i.test(en)
  return zhGood && enGood
}

function commentOk(storeSrc) {
  const idx = storeSrc.indexOf('pub async fn filter_messages')
  if (idx < 0) return false
  const window = storeSrc.slice(Math.max(0, idx - 6000), idx)
  const matchLines = window.split('\n').filter((s) => /匹配字段由用户/.test(s))
  if (matchLines.length === 0) return false
  if (!matchLines.every((s) => /caption/.test(s) && !/file_name/.test(s))) return false
  const stale = window.split('\n').filter(
    (s) => /^\s*\/\//.test(s) && /file_name/.test(s) && /匹配|筛选/.test(s),
  )
  return stale.length === 0
}

function sqlOk(storeSrc) {
  const start = storeSrc.indexOf('pub async fn filter_messages_inner')
  if (start < 0) return false
  const tail = storeSrc.slice(start, start + 9000)
  const nextFn = tail.indexOf('pub async fn ', 10)
  const body = nextFn > 0 ? tail.slice(0, nextFn) : tail
  return /caption LIKE/.test(body) && !/file_name\s+LIKE/.test(body)
}

/* ---------- L2 静态 ---------- */
function staticGate() {
  const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
  const en = read('tauri-shell/src/i18n/locales/en-US.json')
  const store = read('download-engine/crates/orig-media/src/store.rs')
  ok('S1 zh-CN/en-US 副条只说匹配消息正文', copyOk(zh, en))
  ok('S2 筛选函数注释不再把文件名当匹配字段', commentOk(store))
  ok('S3 筛选 SQL 只有 caption LIKE', sqlOk(store))
}

/* ---------- L3 反向证伪 ---------- */
function teeth() {
  const zhClean = '{ "tg.filterMatchOn": "匹配 消息正文（caption）" }'
  const enClean = '{ "tg.filterMatchOn": "Matches the message text (caption)" }'
  const storeClean = [
    '/// 匹配字段由用户 2026-10-22 裁定：消息正文（caption）。',
    'pub async fn filter_messages_inner() { WHERE m.caption LIKE ?1 ESCAPE \'\\\\\' }',
  ].join('\n')
  ok('T1 装回中文旧文案必红', !copyOk('{ "tg.filterMatchOn": "匹配 标题/说明 与 文件名" }', enClean))
  ok('T2 装回英文旧文案必红', !copyOk(zhClean, '{ "tg.filterMatchOn": "Matches title/description and file name" }'))
  ok('T3 装回 caption + file_name 注释必红', !commentOk(storeClean.replace(
    '2026-10-22 裁定：消息正文（caption）',
    '2026-10-19 裁定：标题/说明（caption）+ 文件名（file_name）',
  )))
  ok('T4 装回 caption OR file_name SQL 必红', !sqlOk(storeClean.replace(
    'WHERE m.caption LIKE ?1',
    "WHERE (m.caption LIKE ?1 OR m.file_name LIKE ?1)",
  )))
}

/* ---------- 判据自身验牙 ---------- */
function selfTest() {
  const zhClean = '{ "tg.filterMatchOn": "匹配 消息正文（caption）" }'
  const enClean = '{ "tg.filterMatchOn": "Matches the message text (caption)" }'
  const storeClean = [
    '/// 匹配字段由用户 2026-10-22 裁定：消息正文（caption）。',
    'pub async fn filter_messages_inner() { WHERE m.caption LIKE ?1 ESCAPE \'\\\\\' }',
  ].join('\n')
  ok('ST1 干净夹具全过', copyOk(zhClean, enClean) && commentOk(storeClean) && sqlOk(storeClean))
  ok('ST2 文案缺键必红', !copyOk('{}', enClean))
  ok('ST3 注释只说文件属性不算过', !commentOk(storeClean.replace(
    '/// 匹配字段由用户 2026-10-22 裁定：消息正文（caption）。',
    '/// 匹配字段由用户裁定：文件名（file_name）。',
  )))
  ok('ST4 SQL 不含 caption LIKE 必红', !sqlOk(storeClean.replace('caption LIKE', 'caption =')))
  ok('ST5 匹配函数不存在必红', !sqlOk('pub async fn other() {}') && !commentOk('pub async fn other() {}'))
}

/* ---------- L5 真浏览器 DOM ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const { requireOrSkip } = require(path.join(ROOT, 'tauri-shell/verify/lib/preflight.cjs'))
  const pf = await requireOrSkip(['http://127.0.0.1:29786/', 'http://127.0.0.1:29787/'], { env: 'dev-backend' })
  if (!pf.reachable) { skip('L5 真 DOM', 'dev backend 不可达（BUG-1182 前置契约）'); return }
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="tg-filter-row"]')?.querySelector('button')
      btn?.scrollIntoView({ block: 'nearest' })
      btn?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 30000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
      { timeout: 30000 },
    )
    const snap = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="tg-filter-panel"]')
      const bar = panel.querySelector('[data-testid="tg-filter-chip-bar"]')
      return {
        text: (bar?.getAttribute('title') || '').trim(),
        rows: panel.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
      }
    })
    ok('R0 真命中面板可打开', snap.rows > 0, `rows=${snap.rows}`)
    ok('R1 控件提示不再宣称匹配文件名', !/文件名|file ?name/i.test(snap.text), JSON.stringify(snap.text))
    ok('R2 控件提示明示匹配消息正文', /消息正文|caption|message text/i.test(snap.text), JSON.stringify(snap.text))
    const out = path.join(ROOT, 'verify_shots', 'bug1309-caption-only-copy')
    fs.mkdirSync(out, { recursive: true })
    await page.screenshot(path.join(out, 'copy.png'))
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, skipped, snap }, null, 2))
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) selfTest()
  else { staticGate(); if (TEETH) teeth() }
  if (!SELF_TEST) await domGate()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS${skipped ? `, ${skipped} SKIP` : ''}`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
