#!/usr/bin/env node
/**
 * BUG-1043 投递形态语义：静态 + 真栈 HTTP + CDP 可见性验收。
 *
 * 判据不是「字段存在」，而是三个正交事实互不串味：
 *   - 有源字节 ⇒ cacheStatus 恒 `cached`，无论代理在不在（BUG-979/980 不回退门控）；
 *   - deliveryState 只由后端 `derive_delivery_status()` 一处派生，前端禁止现拼（BUG-845）；
 *   - UI 的次级文案只读后端字段，不得改灯色 / 不锁 `<video>`。
 *
 * 基址可用环境变量覆盖（隔离栈验收）：
 *   ORIG_DAEMON_BASE=http://127.0.0.1:19790 ORIG_WEB_BASE=http://127.0.0.1:5181/
 *   ORIG_SERIES_ID=964  SKIP_CDP=1
 * `--teeth` 反向证伪：把 derive_cache_status 装回「无代理即 caching」必须判红。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = (process.env.ORIG_DAEMON_BASE || 'http://127.0.0.1:19786').replace(/\/+$/, '')
const WEB = (process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/').replace(/\/+$/, '') + '/'
const SERIES_ID = Number(process.env.ORIG_SERIES_ID || 964)
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1043')
const MEDIA_RS = path.join(ROOT, 'download-engine/crates/orig-media/src/media.rs')
const MEDIA_TS = path.join(ROOT, 'tauri-shell/src/api/media.ts')
const STATE_TSX = path.join(ROOT, 'tauri-shell/src/components/media/episodePlayState.tsx')

let pass = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`)
  return r.json()
}

async function staticGates() {
  console.log('\n[S] 静态单一真源门')
  const rs = read(MEDIA_RS)
  const ts = read(MEDIA_TS)
  const ui = read(STATE_TSX)
  ok('S1 Rust 只有一处 derive_cache_status 定义',
    (rs.match(/pub fn derive_cache_status\(/g) || []).length === 1)
  ok('S2 Rust 只有一处 derive_delivery_status 定义',
    (rs.match(/pub fn derive_delivery_status\(/g) || []).length === 1)
  ok('S3 缓存主状态不看 stream_ready',
    /pub fn derive_cache_status\(has_bytes: bool, _stream_ready: bool\)/.test(rs) &&
    /if has_bytes \{ "cached" \} else \{ "uncached" \}/.test(rs))
  ok('S4 投递态不返回 preparing/failed 门控值',
    !/derive_delivery_status[\s\S]{0,300}"failed"/.test(rs))
  ok('S5 TS 声明三个正交字段',
    /deliveryState\?: DeliveryState/.test(ts) &&
    /transcodeState\?: TranscodeState/.test(ts) &&
    /needsTranscode\?: boolean/.test(ts))
  ok('S6 TS 注释不再把 cached 说成可直放，也不复辟废弃词',
    !/cached（字节在且可直放）/.test(ts) &&
    !/所以状态灯的「已缓存」取本字段/.test(ts) &&
    !/已缓存/.test(ts))
  ok('S7 UI 只读后端字段，不现拼',
    /deliveryStateWord\(ep\.deliveryState\)/.test(ui) &&
    !/hasBytes[\s\S]{0,80}deliveryState\s*=/.test(ui))
  ok('S8 UI 投递态不改 data-state / 不锁 video',
    /data-delivery-state': ep\.deliveryState/.test(ui) &&
    !/deliveryState[\s\S]{0,200}(disabled|canPlay)/.test(ui))
  // BUG-1047 A：投递词降为纯诊断字段，常驻可见 span 必须消失（否则「已缓存·可直放」同义重复）。
  ok('S9 投递词不进常驻可见位（BUG-1047 A）',
    !/data-testid="episode-delivery-state"/.test(ui) &&
    !/const delivery = deliveryWord/.test(ui))
  ok('S10 投递诊断仍保留在 title 与 data-* 锚点',
    /\[hint\.word, cacheWord, hint\.detail, deliveryWord\]/.test(ui) &&
    /'data-delivery-state': ep\.deliveryState/.test(ui))
}

async function httpGates() {
  console.log(`\n[H] 真栈 HTTP（${DAEMON}）`)
  const items = await getJson(`${DAEMON}/api/media/items?page=1&page_size=200`)
  ok('H1 条目下发新字段', items.items.length > 0 &&
    items.items.every((x) => Object.prototype.hasOwnProperty.call(x, 'deliveryState') &&
      Object.prototype.hasOwnProperty.call(x, 'transcodeState') &&
      Object.prototype.hasOwnProperty.call(x, 'needsTranscode')))
  ok('H2 有字节条目 cacheStatus 恒 cached，投递态 raw/proxy',
    items.items.filter((x) => x.bytesPresence === 'present').length > 0 &&
    items.items.filter((x) => x.bytesPresence === 'present').every((x) =>
      x.cacheStatus === 'cached' && ['raw', 'proxy'].includes(x.deliveryState)),
    JSON.stringify(items.items.filter((x) => x.bytesPresence === 'present')
      .slice(0, 3).map((x) => [x.cacheStatus, x.deliveryState])))
  ok('H3 无字节条目不可用且无转码',
    items.items.filter((x) => x.bytesPresence !== 'present').every((x) =>
      x.deliveryState === 'unavailable' && x.transcodeState === 'none' && !x.needsTranscode))

  const detail = await getJson(`${DAEMON}/api/media/series/${SERIES_ID}`)
  const eps = detail.episodes || []
  ok('H4 分集下发新字段', eps.length > 0 &&
    eps.every((x) => Object.prototype.hasOwnProperty.call(x, 'deliveryState') &&
      Object.prototype.hasOwnProperty.call(x, 'transcodeState')))
  ok('H5 有字节分集主状态不再谎报 caching', eps.filter((x) => x.hasBytes).length > 0 &&
    eps.filter((x) => x.hasBytes).every((x) => x.cacheStatus === 'cached' &&
      ['raw', 'proxy'].includes(x.deliveryState)),
    JSON.stringify(eps.slice(0, 3).map((x) => [x.cacheStatus, x.deliveryState, x.hasBytes])))
  ok('H6 needsTranscode 不参与缓存状态',
    eps.every((x) => !x.needsTranscode || x.cacheStatus === 'cached'))
}

async function cdpGates() {
  if (process.env.SKIP_CDP === '1') { console.log('\n[C] 跳过（SKIP_CDP=1）'); return }
  const cdp = require('./lib/cdp.cjs')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    const delay = (ms) => new Promise((r) => setTimeout(r, ms))
    // 剧集列表在 vite 文件变更后首次整页加载可 >30s；导航带重试（沿用 bug350 探针）。
    for (let i = 0; i < 3; i++) {
      try { await page.goto(WEB, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) {
        console.log(`  goto#${i + 1} failed: ${e.message}`)
        if (i === 2) throw e
        await delay(2000)
      }
    }
    // 走真实交互链（导航 → 剧集卡片 → 详情），不依赖 dev-only 调试钩子（BUG-394 禁模糊文本点击）。
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 25000 })
    await delay(1200)
    // 优先点中与 SERIES_ID 匹配的卡片（卡片带 data-series-id 时用之兜底），否则首张。
    await page.evaluate((sid) => {
      const cards = [...document.querySelectorAll('[data-testid="series-card"]')]
      const match = cards.find((c) => Number(c.getAttribute('data-series-id')) === sid)
      ;(match || cards[0])?.click()
    }, SERIES_ID)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 25000 })
    await delay(900)
    const probe = await page.evaluate(() => {
      const dots = Array.from(document.querySelectorAll('[data-testid="episode-play-state"]'))
      const words = Array.from(document.querySelectorAll('[data-testid="episode-delivery-state"]'))
      return {
        dots: dots.length,
        words: words.length,
        sample: dots.slice(0, 4).map((d) => ({
          title: d.getAttribute('title') || '',
          state: d.getAttribute('data-state'),
          delivery: d.getAttribute('data-delivery-state'),
          transcode: d.getAttribute('data-transcode-state'),
        })),
      }
    })
    console.log('  CDP probe', JSON.stringify(probe))
    // BUG-1047 A：投递词从常驻可见位撤下，只在 title 诊断串 + data-* 锚点保留。
    ok('C1 投递词不再有常驻可见 span（BUG-1047 A）', probe.dots > 0 && probe.words === 0)
    const DELIVERY_WORD = { raw: '可直放', proxy: '已转码', part: '边转边播', live: '实时转码', unavailable: '不可用' }
    ok('C2 投递诊断仍在 title + data-*，且废弃词不复现',
      probe.sample.length > 0 && probe.sample.every((d) =>
        !d.title.includes('已缓存') &&
        (d.delivery === 'unavailable' || d.title.includes(DELIVERY_WORD[d.delivery])) &&
        ['raw', 'proxy', 'part', 'live', 'unavailable'].includes(d.delivery) &&
        ['playable', 'unplayable', 'processing', 'error', 'cancelled', 'missing'].includes(d.state)),
      JSON.stringify(probe.sample))
    const shot = path.join(SHOTS, 'episode-delivery-state.png')
    await page.screenshot(shot, { fullPage: false })
    ok('C3 截图落盘', fs.existsSync(shot) && fs.statSync(shot).size > 10000, shot)
  } finally {
    await browser.close()
  }
}

function teeth() {
  console.log('\n[T] 反向证伪（装回旧实现必须判红）')
  const st = fs.statSync(MEDIA_RS)
  const orig = read(MEDIA_RS)
  // 正则兼容 CRLF：Windows 工作树里 \n 实为 \r\n，字面串匹配会假报「锚点缺失」。
  const oldRe = /if has_bytes \{ "cached" \} else \{ "uncached" \}/
  const mutant = 'if has_bytes { if _stream_ready { "cached" } else { "caching" } } else { "uncached" }'
  if (!oldRe.test(orig)) { ok('T1 反向证伪锚点', false, '源码锚点缺失'); return }
  fs.writeFileSync(MEDIA_RS, orig.replace(oldRe, mutant))
  try {
    const r = spawnSync('cargo', ['test', '-p', 'orig-media', '--lib', 'derive_delivery_status'], {
      cwd: path.join(ROOT, 'download-engine'), encoding: 'utf8', timeout: 300000,
    })
    ok('T1 旧「无代理即 caching」实现必判红', r.status !== 0)
  } finally {
    fs.writeFileSync(MEDIA_RS, orig)
    // mtime 必须还原：check-delivery.py 用产物 vs 源码 mtime 判陈旧。
    fs.utimesSync(MEDIA_RS, st.atimeMs / 1000, st.mtimeMs / 1000)
    console.log('  T-restored: 源码内容与 mtime 均已还原')
  }
}

async function main() {
  await staticGates()
  await httpGates()
  await cdpGates()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nBUG-1043: ${pass} passed / ${fails.length} failed`)
  if (fails.length) { console.log('FAILED:', fails.join(', ')); process.exit(1) }
}

main().catch((e) => { console.error('FATAL', e); process.exit(2) })
