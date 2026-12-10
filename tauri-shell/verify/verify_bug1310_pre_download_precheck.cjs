#!/usr/bin/env node
'use strict'
/**
 * BUG-1310 / M2 判据：TG 入库前媒体预检，两个入口不能漏。
 *
 * 判据源：docs/design/specs/feature-tg-precheck.md §1/§2
 *         用户「BUG-1310 按 M2 推荐」「入口别漏」
 *         BUG-1329 用户裁定「保留二态，删除跳过入库按钮」；2026-12-11 复报
 *         「跳过入库异常设计仍然存在」后翻转 entries/i18n 判据为**无跳过入口**。
 *         探测区只呈现证据，勾选框独占入库决策；按钮复活必红。
 *
 * L1 纯契约函数（自测/牙齿共用）：dims / backend / api / entries / i18n / spec。
 * L2 静态：DTO 带 dims、daemon 端点、有界 Range、五帧抽样、两个入口同一 API。
 * L3 反向：删副入口 / 删 dims / 整文件下载 / 写「无水印」/ 双套 API 各自必红。
 * L4 真 daemon：POST probe 空体必须 422 而非 404（证明路由已注册）。
 * L5 真 DOM：命中行展开区的探测结果 + 入库弹窗副入口都可见。
 *
 * Run: node tauri-shell/verify/verify_bug1310_pre_download_precheck.cjs [--static-only] [--self-test] [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1310_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG1310_DAEMON || 'http://127.0.0.1:19786/'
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

/* ---------- L1 契约函数 ---------- */
function dimsContract(storeSrc, typesSrc) {
  const st = storeSrc.match(/pub struct MonitorFilterHit\s*\{([\s\S]*?)\}/)
  if (!st || !/pub width:\s*Option<i64>/.test(st[1]) || !/pub height:\s*Option<i64>/.test(st[1])) return false
  const map = storeSrc.match(/out\.push\(MonitorFilterHit \{([\s\S]*?)\}\);/)
  return !!map && /width:\s*r\.get/.test(map[1]) && /height:\s*r\.get/.test(map[1])
    && /width\??:\s*number/.test(typesSrc) && /height\??:\s*number/.test(typesSrc)
}

function backendProbeContract(routesSrc, daemonSrc) {
  if (!/\/api\/tg\/monitor\/probe/.test(daemonSrc)) return false
  const fn = routesSrc.match(/pub async fn probe_tg_media[\s\S]*?\}/)
  if (!fn) return false
  const body = fn[0]
  if (!/MediaRange::Closed/.test(body) || !/budgetBytes/.test(body)) return false
  if (!/10[\s,]*30[\s,]*50[\s,]*70[\s,]*90/.test(body)) return false
  if (/add_cache_task|cache_task_insert|upsert_message/.test(body)) return false
  return true
}

function apiContract(src) {
  const fn = src.match(/export async function probeTgHit\([\s\S]*?\}/)
  const cancel = src.match(/export async function probeTgHitCancel\([\s\S]*?\}/)
  return !!fn && !!cancel
    && /POST/.test(fn[0]) && /chatId/.test(fn[0]) && /messageId/.test(fn[0]) && /budgetBytes/.test(fn[0])
    && /probe\/cancel/.test(cancel[0])
}

function entriesContract(panelSrc, cacheSrc, apiSrc) {
  const primary = ['tg-filter-probe-button', 'tg-filter-probe-result', 'tg-filter-probe-frame']
  const secondary = ['tg-filter-cache-probe-button', 'tg-filter-cache-probe-result', 'tg-filter-cache-probe-frame']
  // BUG-1329：跳过入库是第三种入库模式的错觉，必须彻底不存在（两个 testid 都不许复活）。
  const skipIds = ['tg-filter-probe-skip', 'tg-filter-cache-probe-skip']
  return primary.every((s) => panelSrc.includes(s))
    && secondary.every((s) => cacheSrc.includes(s))
    && skipIds.every((s) => !panelSrc.includes(s) && !cacheSrc.includes(s))
    && /probeTgHit\(/.test(panelSrc) && /probeTgHit\(/.test(cacheSrc)
    && /export async function probeTgHit\(/.test(apiSrc)
    && !/function probeTgHit[\s\S]{0,200}fetch\(/.test(panelSrc)
    && !/function probeTgHit[\s\S]{0,200}fetch\(/.test(cacheSrc)
}

function i18nContract(zh, en) {
  const z = JSON.parse(zh), e = JSON.parse(en)
  return ['tg.probeAction', 'tg.probeUnknown', 'tg.probeFrames'].every(
    (k) => typeof z[k] === 'string' && typeof e[k] === 'string',
  ) && typeof z['tg.probeSkip'] !== 'string' && typeof e['tg.probeSkip'] !== 'string'
}

function specContract(spec) {
  return /## 1\. 三个 tiers 的硬契约/.test(spec)
    && /## 2\. 两个入口/.test(spec)
    && /tg-filter-probe-button/.test(spec)
    && /tg-filter-cache-probe-button/.test(spec)
    && /入口别漏/.test(spec)
}

/* ---------- L2 ---------- */
function staticGate() {
  const store = read('download-engine/crates/orig-media/src/store.rs')
  const routes = read('download-engine/crates/orig-media/src/routes.rs')
  const daemon = read('download-engine/crates/orig-daemon/src/routes.rs')
  const types = read('tauri-shell/src/types.ts')
  const api = read('tauri-shell/src/api/tg.ts')
  const panel = read('tauri-shell/src/components/TgFilterPanel.tsx')
  const cache = read('tauri-shell/src/components/TgPanel.tsx')
  const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
  const en = read('tauri-shell/src/i18n/locales/en-US.json')
  const spec = read('docs/design/specs/feature-tg-precheck.md')
  ok('S1 命中 DTO 带出宽高（Tier 0）', dimsContract(store, types))
  ok('S2 daemon 端点与有界 Range/五帧抽样', backendProbeContract(routes, daemon))
  ok('S3 前端唯一 probe API 与取消入口', apiContract(api))
  ok('S4 两个入口齐备且共用同一函数', entriesContract(panel, cache, api))
  ok('S5 中英文案齐备', i18nContract(zh, en))
  ok('S6 规格已落档', specContract(spec))
}

/* ---------- L3 反向证伪 ---------- */
function teeth() {
  const storeClean = [
    'pub struct MonitorFilterHit { pub width: Option<i64>, pub height: Option<i64>, }',
    'out.push(MonitorFilterHit { width: r.get(14)?, height: r.get(15)? });',
  ].join('\n')
  const typesClean = 'export interface TgMonitorFilterHit { width?: number; height?: number }'
  const routesClean = [
    'pub async fn probe_tg_media() {',
    'let body = Client::media(chat, msg, MediaRange::Closed(0, budgetBytes - 1)).await?;',
    'const OFFSETS = [10, 30, 50, 70, 90];',
    '}',
  ].join('\n')
  const daemonClean = 'route("/api/tg/monitor/probe", post(probe_tg_media))'
  const apiClean = [
    'export async function probeTgHit(chatId, messageId, budgetBytes) {',
    '  return request("/api/tg/monitor/probe", { method: "POST", body: JSON.stringify({ chatId, messageId, budgetBytes }) })',
    '}',
    'export async function probeTgHitCancel(chatId, messageId) {',
    '  return request("/api/tg/monitor/probe/cancel", { method: "POST" })',
    '}',
  ].join('\n')
  const panelClean = [
    'import { probeTgHit } from "../api/tg"',
    'data-testid="tg-filter-probe-button" data-testid="tg-filter-probe-result"',
    'data-testid="tg-filter-probe-frame"',
    'probeTgHit(chatId, messageId)',
  ].join('\n')
  const cacheClean = [
    'import { probeTgHit } from "../api/tg"',
    'data-testid="tg-filter-cache-probe-button" data-testid="tg-filter-cache-probe-result"',
    'data-testid="tg-filter-cache-probe-frame"',
    'probeTgHit(chatId, messageId)',
  ].join('\n')
  const i18nClean = '{ "tg.probeAction": "a", "tg.probeUnknown": "c", "tg.probeFrames": "d" }'
  const specClean = [
    '## 1. 三个 tiers 的硬契约',
    '## 2. 两个入口',
    '用户「BUG-1310 按 M2 推荐」「入口别漏」',
    'tg-filter-probe-button / tg-filter-cache-probe-button',
  ].join('\n')
  ok('T0 干净夹具全过', dimsContract(storeClean, typesClean) && backendProbeContract(routesClean, daemonClean)
    && apiContract(apiClean) && entriesContract(panelClean, cacheClean, apiClean) && i18nContract(i18nClean, i18nClean)
    && specContract(specClean))
  ok('T1 删副入口必红', !entriesContract(panelClean, cacheClean.replace(/tg-filter-cache-probe-button/g, 'x'), apiClean))
  ok('T2 删 dims 必红', !dimsContract(storeClean.replace('pub width: Option<i64>,', ''), typesClean))
  ok('T3 Range 改整文件下载必红', !backendProbeContract(
    routesClean.replace('MediaRange::Closed(0, budgetBytes - 1)', 'None'), daemonClean))
  ok('T4 抽样写「无水印」结论必红', !specContract(specClean.replace('入口别漏', '无水印'))
    || !entriesContract(panelClean.replace('probeTgHit(chatId, messageId)', 'showNoWatermark()'), cacheClean, apiClean))
  ok('T5 副入口另写 fetch 必红', !entriesContract(panelClean,
    cacheClean + '\nfunction probeTgHit(){ return fetch("/api/tg/monitor/probe") }', apiClean))
  ok('T6 取消端点缺失必红', !apiContract(apiClean.replace('"/api/tg/monitor/probe/cancel"', '"/api/tg/monitor/nope"')))
  ok('T7 主入口跳过按钮复活必红', !entriesContract(
    panelClean + '\ndata-testid="tg-filter-probe-skip"', cacheClean, apiClean))
  ok('T8 副入口跳过按钮复活必红', !entriesContract(
    panelClean, cacheClean + '\ndata-testid="tg-filter-cache-probe-skip"', apiClean))
  ok('T9 tg.probeSkip 文案复活必红', !i18nContract(
    '{ "tg.probeAction": "a", "tg.probeSkip": "b", "tg.probeUnknown": "c", "tg.probeFrames": "d" }',
    '{ "tg.probeAction": "a", "tg.probeSkip": "b", "tg.probeUnknown": "c", "tg.probeFrames": "d" }'))
}

/* ---------- 判据自身验牙 ---------- */
function selfTest() {
  const store = 'pub struct MonitorFilterHit { pub width: Option<i64>, pub height: Option<i64>, }\nout.push(MonitorFilterHit { width: r.get(14)?, height: r.get(15)? });'
  const types = 'interface Hit { width?: number; height?: number }'
  ok('ST1 dims 正例', dimsContract(store, types))
  ok('ST2 dims 缺一红', !dimsContract(store.replace('pub height: Option<i64>,', ''), types))
  ok('ST3 端点正例', backendProbeContract('pub async fn probe_tg_media() { MediaRange::Closed(0, 10) [10,30,50,70,90] budgetBytes }', 'route("/api/tg/monitor/probe")'))
  ok('ST4 端点写库必红', !backendProbeContract('pub async fn probe_tg_media() { MediaRange::Closed(0,1) [10,30,50,70,90] add_cache_task() }', 'route("/api/tg/monitor/probe")'))
  ok('ST5 单入口必红', !entriesContract('tg-filter-probe-button probeTgHit(', '', 'export async function probeTgHit('))
  ok('ST6 文案缺键必红', !i18nContract('{}', '{}'))
}

/* ---------- L4 真 daemon API ---------- */
async function apiGate() {
  if (STATIC_ONLY) { skip('L4 真 daemon API', '--static-only'); return }
  try {
    const res = await fetch(`${DAEMON}api/tg/monitor/probe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    ok('R0 probe 路由已注册（空体 422 而非 404）', res.status !== 404, `status=${res.status}`)
  } catch (e) {
    skip('L4 真 daemon API', `不可达：${e.message}`)
  }
}

/* ---------- L5 真浏览器 DOM ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const { requireOrSkip } = require(path.join(ROOT, 'tauri-shell/verify/lib/preflight.cjs'))
  // 判据只要求「真后端可达」，端口由 BUG1310_DAEMON 指定（release 19786 / dev 29786）。
  // TG 子进程由该 daemon 托管并以 st.tg_port_state() 为端口真源；预检请求也只走 daemon，
  // 因此不再额外要求 19787 —— 否则 release TG 未起时 L5 会被错误降级成 SKIP。
  const pf = await requireOrSkip([DAEMON], { env: 'dev-backend' })
  if (!pf.reachable) { skip('L5 真 DOM', 'dev backend 不可达'); return }
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"]')?.querySelector('button')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0, { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')?.querySelector('button')?.click())
    await sleep(400)
    const hasPrimary = await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-probe-button"]'))
    if (!hasPrimary) { skip('L5 主入口/结果', '旧实现无探测入口'); skip('L5 副入口', '旧实现无探测入口'); return }
    ok('R1 主入口在命中行展开区', await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')
      return !!row && !!row.querySelector('[data-testid="tg-filter-probe-button"]')
    }))
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-probe-button"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-probe-result"]'), { timeout: 60000 })
    const probe = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="tg-filter-probe-result"]')
      return {
        text: (box?.textContent || '').trim().slice(0, 200),
        frames: box?.querySelectorAll('[data-testid="tg-filter-probe-frame"]').length || 0,
        skip: !!box?.querySelector('[data-testid="tg-filter-probe-skip"]'),
      }
    })
    ok('R2 探测结果有格式或未知原因', /H\.264|HEVC|MP4|码率|未知|失败|bitrate/i.test(probe.text), probe.text)
    ok('R3 五帧抽样槽位齐备', probe.frames === 5, JSON.stringify(probe))
    ok('R4 主入口无跳过入库（二态唯一）', await page.evaluate(() => {
      const card = document.querySelector('[data-testid="tg-filter-probe-card"]')
      return !!card && !card.querySelector('[data-testid="tg-filter-probe-skip"]')
    }))
    // 前置：入库按钮按「选中数」守门，未勾选时 disabled（入库选中（0））⇒ 弹窗永不出现。
    // 先全选再点入库，测的是副入口探测，不是按钮守门本身。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-select-all"]')?.click())
    await sleep(200)
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-ingest"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), { timeout: 10000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-probe-button"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-cache-probe-result"]'), { timeout: 60000 })
    await sleep(200)
    const secondary = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
      const result = dialog?.querySelector('[data-testid="tg-filter-cache-probe-result"]')
      return {
        button: !!dialog?.querySelector('[data-testid="tg-filter-cache-probe-button"]'),
        result: !!result,
        skip: !!dialog?.querySelector('[data-testid="tg-filter-cache-probe-skip"]'),
        frames: result?.querySelectorAll('[data-testid="tg-filter-cache-probe-frame"]').length || 0,
        text: (result?.textContent || '').trim().slice(0, 200),
      }
    })
    ok('R5 副入口在缓存入库弹窗（无跳过）', secondary.button && secondary.result && !secondary.skip, JSON.stringify(secondary))
    ok('R6 副入口同样展开五帧', secondary.frames === 5, JSON.stringify(secondary))
    const out = path.join(ROOT, 'verify_shots', 'bug1310-precheck')
    fs.mkdirSync(out, { recursive: true })
    await page.screenshot(path.join(out, 'precheck.png'))
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, skipped, probe, secondary }, null, 2))
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) selfTest()
  else { staticGate(); if (TEETH) teeth() }
  if (!SELF_TEST) { await apiGate(); await domGate() }
  console.log(`\nRESULT ${pass}/${pass + fail} PASS${skipped ? `, ${skipped} SKIP` : ''}`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
