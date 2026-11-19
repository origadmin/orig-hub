#!/usr/bin/env node
/**
 * BUG-1047 状态语义收敛（方案 A）验收：静态 + CDP 真实渲染 + 反向证伪。
 *
 * 用户 2026-11-18 报「可直放为什么缓存 / 为什么转码 / 状态乱」。方案 A：
 * 投递词（可直放/已转码/…）从常驻可见位撤下，只留 title 诊断串 + data-* 锚点；
 * 常驻视图只留一颗主灯。判据不是「字段在不在」，而是：
 *   - 可见 DOM 里**没有**投递词 span（否则「可直放·可直放」同义重复复辟）；
 *   - title / data-* 诊断仍在（BUG-1043 正交语义没被推翻）；
 *   - 废弃词「已缓存」在可见 DOM / title 诊断串里均不得复现；
 *   - 主灯词「可直放」在播放页右栏真实可见（不是只有圆点）；
 *   - 门控未碰：data-state 仍由 episodePlayState 决定。
 *
 * 基址可覆盖：ORIG_WEB_BASE / ORIG_SERIES_ID / SKIP_CDP=1。
 * `--teeth` 反向证伪：把可见 span 装回源码，S 门必须判红，且还原内容 + mtime。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const WEB = (process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/').replace(/\/+$/, '') + '/'
const SERIES_ID = Number(process.env.ORIG_SERIES_ID || 964)
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1047')
const STATE_TSX = path.join(ROOT, 'tauri-shell/src/components/media/episodePlayState.tsx')
const ZH_JSON = path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json')
const EN_JSON = path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json')

let pass = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const VISIBLE_SPAN = `  const delivery = deliveryWord ? (
    <span
      className="whitespace-nowrap text-[10px] opacity-55"
      data-testid="episode-delivery-state"
    >
      · {deliveryWord}
    </span>
  ) : null
`

const visibleSpanAbsent = (ui) =>
  !/data-testid="episode-delivery-state"/.test(ui) && !/const delivery = deliveryWord/.test(ui)
const onlyBodyRendered = (ui) => (ui.match(/\{body\}/g) || []).length >= 2 && !/\{delivery\}/.test(ui)

function staticGates(ui) {
  console.log('\n[S] 静态：投递词撤出可见位，诊断留在 title/data-*')
  ok('S1 可见投递词 span 不存在', visibleSpanAbsent(ui))
  ok('S2 两处 return 只渲染 body', onlyBodyRendered(ui))
  ok('S3 投递诊断仍在 title 串',
    /\[hint\.word, cacheWord, hint\.detail, deliveryWord\]/.test(ui))
  ok('S4 data-* 锚点保留（BUG-1043 正交语义不推翻）',
    /'data-delivery-state': ep\.deliveryState/.test(ui) &&
    /'data-transcode-state': ep\.transcodeState/.test(ui) &&
    /'data-cache-status': cacheStatus/.test(ui))
  ok('S5 主状态仍由 episodePlayState 决定，投递态不改 data-state',
    /'data-state': hint\.state/.test(ui) &&
    !/deliveryState[\s\S]{0,200}'data-state'/.test(ui))
  ok('S6 deliveryStateWord() 保留供明细按需取用',
    /deliveryStateWord\(ep\.deliveryState\)/.test(ui))
  const zh = JSON.parse(read(ZH_JSON))
  const en = JSON.parse(read(EN_JSON))
  ok('S7 「已缓存」绝对废弃：i18n 可见主状态与聚合均改可直放',
    zh['media.episode.statePlayable'] === '可直放' &&
    zh['media.cacheStatus.cached'] === '可直放' &&
    zh['media.series.factCached'] === '可直放' &&
    en['media.episode.statePlayable'] === 'Direct play' &&
    en['media.cacheStatus.cached'] === 'Direct play' &&
    en['media.series.factCached'] === 'Direct play')
}

async function cdpGates() {
  if (process.env.SKIP_CDP === '1') { console.log('\n[C] 跳过（SKIP_CDP=1）'); return }
  const cdp = require('./lib/cdp.cjs')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))
  try {
    const page = await browser.newPage()
    for (let i = 0; i < 3; i++) {
      try { await page.goto(WEB, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) { console.log(`  goto#${i + 1} failed: ${e.message}`); if (i === 2) throw e; await delay(2000) }
    }
    // 真实交互链（BUG-394：禁模糊文本点击）：剧集 → 卡片 → 详情 → 播放
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 30000 })
    await delay(1200)
    await page.evaluate((sid) => {
      const cards = [...document.querySelectorAll('[data-testid="series-card"]')]
      const match = cards.find((c) => Number(c.getAttribute('data-series-id')) === sid)
      ;(match || cards[0])?.click()
    }, SERIES_ID)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-focus-title"]'), { timeout: 30000 })
    await delay(900)

    const detailProbe = await page.evaluate(() => {
      const dots = Array.from(document.querySelectorAll('[data-testid="episode-play-state"]'))
      const words = Array.from(document.querySelectorAll('[data-testid="episode-delivery-state"]'))
      return {
        dots: dots.length,
        visibleDeliverySpans: words.length,
        sample: dots.slice(0, 5).map((d) => ({
          visibleText: (d.textContent || '').replace(/\s+/g, ' ').trim(),
          title: d.getAttribute('title') || '',
          state: d.getAttribute('data-state'),
          delivery: d.getAttribute('data-delivery-state'),
          display: getComputedStyle(d).display,
        })),
      }
    })
    console.log('  CDP detail probe', JSON.stringify(detailProbe))
    ok('C1 详情行无可见投递词 span',
      detailProbe.dots > 0 && detailProbe.visibleDeliverySpans === 0)
    ok('C2 详情行 title 保留投递诊断且不再出现废弃词',
      detailProbe.sample.length > 0 && detailProbe.sample.every((d) =>
        d.title.includes('可直放') && !d.title.includes('已缓存') &&
        ['raw', 'proxy', 'unavailable'].includes(d.delivery)),
      JSON.stringify(detailProbe.sample))
    const shot1 = path.join(SHOTS, 'series-detail-no-delivery.png')
    await page.screenshot(shot1, { fullPage: false })
    ok('C3 详情截图落盘', fs.existsSync(shot1) && fs.statSync(shot1).size > 10000, shot1)

    // 进播放页右栏验主灯词真实可见
    await page.evaluate(() => document.querySelector('[data-testid="episode-row-play"]')?.click())
    await delay(3500)
    const viewerProbe = await page.evaluate(() => {
      const dots = Array.from(document.querySelectorAll('[data-testid^="episode-list-play-state-"]'))
      const words = Array.from(document.querySelectorAll('[data-testid="episode-delivery-state"]'))
      return {
        dots: dots.length,
        visibleDeliverySpans: words.length,
        sample: dots.slice(0, 5).map((d) => ({
          visibleText: (d.textContent || '').replace(/\s+/g, ' ').trim(),
          state: d.getAttribute('data-state'),
          delivery: d.getAttribute('data-delivery-state'),
          display: getComputedStyle(d).display,
        })),
      }
    })
    console.log('  CDP viewer probe', JSON.stringify(viewerProbe))
    ok('C4 播放页右栏无可见投递词 span',
      viewerProbe.dots > 0 && viewerProbe.visibleDeliverySpans === 0)
    ok('C5 播放页右栏主灯词「可直放」真实可见（非 hidden 假绿）',
      viewerProbe.sample.length > 0 && viewerProbe.sample.every((d) =>
        d.visibleText.includes('可直放') && !d.visibleText.includes('已缓存') &&
        d.display !== 'none' && d.state === 'playable'),
      JSON.stringify(viewerProbe.sample))
    const shot2 = path.join(SHOTS, 'viewer-no-delivery.png')
    await page.screenshot(shot2, { fullPage: false })
    ok('C6 播放页截图落盘', fs.existsSync(shot2) && fs.statSync(shot2).size > 10000, shot2)
  } finally {
    await browser.close()
  }
}

function teeth() {
  console.log('\n[T] 反向证伪：装回可见投递词 span，S1 必须判红')
  const st = fs.statSync(STATE_TSX)
  const orig = read(STATE_TSX)
  if (!orig.includes('const body = withLabel')) {
    console.log('  SKIP teeth: anchor missing')
    return
  }
  const broken = orig.replace('  const body = withLabel ? (', VISIBLE_SPAN + '  const body = withLabel ? (')
  try {
    fs.writeFileSync(STATE_TSX, broken, 'utf8')
    const ui = read(STATE_TSX)
    // 用与正向完全相同的判据函数：装回可见 span 定义 ⇒ S1 必须判红（返回 false）。
    const s1Red = !visibleSpanAbsent(ui)
    fs.writeFileSync(STATE_TSX, orig, 'utf8')
    // 用 utimesSync(秒/毫秒 Date) 还原 mtime：check-delivery 的陈旧判据按 mtime 比较，
    // 反向证伪只还原内容会把源码时间戳推新 ⇒ 交付门禁假红（项目既有铁律）。
    fs.utimesSync(STATE_TSX, st.atimeMs / 1000, st.mtimeMs / 1000)
    ok('T1 装回可见 span ⇒ S1 判红', s1Red)
    const stAfter = fs.statSync(STATE_TSX)
    ok('T2 磁盘内容与 mtime 均还原',
      read(STATE_TSX) === orig &&
      stAfter.mtimeMs === st.mtimeMs &&
      stAfter.size === st.size,
      `before.mtimeMs=${st.mtimeMs} after.mtimeMs=${stAfter.mtimeMs}`)
  } catch (e) {
    ok('T0 反向证伪执行', false, e.message)
  }
}

;(async () => {
  console.log('BUG-1047 状态语义收敛验收（方案 A）')
  console.log('\n== 正向 ==')
  staticGates(read(STATE_TSX))
  await cdpGates()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\n结果: ${pass} passed / ${fails.length} failed`)
  if (fails.length) { console.log('FAILED:', fails.join(', ')); process.exit(1) }
})().catch((e) => { console.error('FATAL', e); process.exit(1) })
