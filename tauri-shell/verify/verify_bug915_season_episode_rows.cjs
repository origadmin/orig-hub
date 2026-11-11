#!/usr/bin/env node
'use strict'
/**
 * verify_bug915_season_episode_rows.cjs — 缓存入库弹窗：季一行、集一行，季号取集合最大值。
 *
 * 用户 2026-11-11 原话：
 *   「缓存入库,批量缓存入库也应该有自动推断集(从标题,按顺序,其他规则等等),然后才是手动选择.
 *     这里最重要的是集和季各自占用一行(展开不算). 所以当前实现有点问题.
 *     而且新建季没法正确计算正确季,显示错误.」
 *
 * 违规现场（旧实现）：
 *   1. 季行的「季（已选『X』，现有 N 季）」+ 下方「季号 N」是**两行**，且第一行是第三种形式
 *      （常驻解释句）；集行只在折叠态出现、展开后消失 ⇒ 季/集不同级；
 *   2. 季号用 `seasonCount`（= COUNT(DISTINCT season)）推导：季号 {1,3} ⇒ count=2，
 *      「新建下一季」算出季 3（撞已有季）—— 用户报的「新建季没法正确计算」。
 *
 * 三段（真实运行栈）：
 *   A vite 服务模块码：季号真源 = `maxSeasonNo`，无 `seasonCount + 1` 残留；
 *     季/集两行 testid 齐备；集号撞位与追加起点按 `epMaxInSeason`（季内最大集号）。
 *     三组反向变异（换回 seasonCount / 删集行 / 撞位改回 episodeCount）判红。
 *   B CDP 真弹窗 + 受控季号夹具（fetch 拦截 `/api/media/series/<id>` ⇒ 季 {1,3}）：
 *     「当前最末季」= 3（计数法会给 2）、「新建下一季」= 4（计数法会给 3）；
 *     两行 `top` 不同、高度一致；集行读数条数 = 顺序行条数；展开/收起可用。
 *   C 真 DOM 反向变异：隐藏季行 / 改季号文本 / 让两行同高，三条判据逐项判红后恢复。
 *
 * 零写入：不建剧集、不改库（详情响应在浏览器内被替换）。无 TG 夹具 `NO_FIXTURE` exit 2。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 20000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

/* ---------------- A. 模块码契约 ---------------- */

function contract(code) {
  return {
    // ① 季号真源 = 已有季号集合最大值
    seasonFromMaxSet:
      /const maxSeasonNo = /.test(code) && /Math\.max\(\.\.\.seasonNos\)/.test(code),
    // ② 不得再用「季数 + 1」推季号（D4 反向证伪）
    noSeasonCountArith: !/seasonCount \?\? 0\) \+ 1/.test(code) &&
      !/Math\.max\(1, chosen\?\.seasonCount/.test(code),
    // ③ 季、集各占一行
    seasonRow: /tg-filter-cache-season-row/.test(code),
    episodeRow: /tg-filter-cache-episode-row/.test(code),
    // ④ 集号撞位 / 追加起点按季内最大集号（引擎槽位分配也是按季）
    epMaxFromSeason: /const epMaxInSeason = /.test(code) &&
      /minHint <= epMaxInSeason/.test(code),
    // ⑤ 两行各带一颗带圈 ?（推断依据可见）
    seasonHelp: /tg-filter-cache-season-help/.test(code),
    episodeHelp: /tg-filter-cache-episode-help/.test(code),
    // ⑥ 旧「季（已选『X』，现有 N 季）」整句已消失
    noSeasonCountSentence: !/现有 \$\{chosen\.seasonCount/.test(code),
  }
}

async function segmentA() {
  console.log('[A] vite 服务模块码契约 + 反向变异验牙')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 100000, `bytes=${r.body.length}`)
  const c = contract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  const legacySeason = r.body.replace(
    'const maxSeasonNo = seasonNos.length > 0 ? Math.max(...seasonNos) : null',
    'const maxSeasonNo = (chosen?.seasonCount ?? 0)')
  check('A:reverse:季号换回 seasonCount 使 noSeasonCountArith/seasonFromMaxSet 判红',
    legacySeason !== r.body &&
    (contract(legacySeason).seasonFromMaxSet === false ||
      contract(legacySeason).noSeasonCountArith === false))

  const noEpisodeRow = r.body.replace(/tg-filter-cache-episode-row/g, 'episode-row-gone')
  check('A:reverse:删掉集行 testid 使 episodeRow 判红',
    contract(noEpisodeRow).episodeRow === false)

  const legacyCollide = r.body.replace('minHint <= epMaxInSeason',
    'minHint <= (chosen.episodeCount ?? 0)')
  check('A:reverse:撞位换回全剧 episodeCount 使 epMaxFromSeason 判红',
    legacyCollide !== r.body && contract(legacyCollide).epMaxFromSeason === false)

  evidence('bug915_module_contract.json', { contract: c, bytes: r.body.length })
}

/* ---------------- 打开真实弹窗（与 BUG-912/913 同一路径） ---------------- */

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!has) {
    const menu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!menu) return false
    const row = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 }).then(() => true).catch(() => false)
    if (!row) return false
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!has) return false
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  return await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
}

/* ---------------- B. 真 DOM ---------------- */

function measure(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        h: Math.round(r.height), w: Math.round(r.width),
        visible: getComputedStyle(el).display !== 'none' && r.width > 0,
        text: (el.textContent || '').trim(),
        attrs: {
          season: el.getAttribute('data-season'),
          source: el.getAttribute('data-season-source'),
          epStart: el.getAttribute('data-ep-start'),
          epEnd: el.getAttribute('data-ep-end'),
          inferred: el.getAttribute('data-inferred'),
          expanded: el.getAttribute('data-expanded'),
        },
      }
    }
    const target = document.querySelector('[data-testid="tg-filter-cache-season-target"]')
    const tSpans = target ? Array.from(target.querySelectorAll('span')) : []
    return {
      season: box('[data-testid="tg-filter-cache-season-row"]'),
      episode: box('[data-testid="tg-filter-cache-episode-row"]'),
      target: {
        exists: !!target,
        label: tSpans[0] ? tSpans[0].textContent.trim() : '',
        value: tSpans[1] ? tSpans[1].textContent.trim() : '',
      },
      epTarget: box('[data-testid="tg-filter-cache-episode-target"]'),
      seasonHelp: box('[data-testid="tg-filter-cache-season-help"]'),
      episodeHelp: box('[data-testid="tg-filter-cache-episode-help"]'),
      advancedBlock: !!document.querySelector('[data-testid="tg-filter-cache-num-advanced-block"]'),
      orderRows: document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]').length,
      seriesRows: document.querySelectorAll('[data-testid="tg-filter-cache-series"]').length,
      tx: window.__fx915 || null,
    }
  })
}

/* 季号夹具：拦截 `/api/media/series/<id>` 详情，返回季 {1,3}（季 1 最末集 5、季 3 最末集 2）。
   计数法 seasonCount=2 ⇒ 「最末季」读 2、「下一季」读 3；最大值法必须读 3 / 4。 */
const INSTALL_FIXTURE = () => {
  window.__fx915 = { hits: 0, ids: [] }
  const orig = window.fetch
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    const m = url.match(/\/api\/media\/series\/(\d+)(?:\?.*)?$/)
    if (m && (!init || (init.method || 'GET').toUpperCase() === 'GET')) {
      window.__fx915.hits++
      window.__fx915.ids.push(Number(m[1]))
      const body = {
        id: Number(m[1]), title: 'BUG915 fixture', kind: 'series', createdAt: 0, updatedAt: 0,
        episodeCount: 7, seasonCount: 2, tags: [], poster: null,
        episodes: [
          { id: 9101, itemId: 9101, season: 1, episodeNo: 5 },
          { id: 9102, itemId: 9102, season: 3, episodeNo: 2 },
        ],
      }
      return new Response(JSON.stringify(body), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    return orig(input, init)
  }
  return true
}

async function segmentB(page) {
  console.log('\n[B] CDP 真弹窗：季一行、集一行、季号 = 集合最大值')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-series"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})
  const base = await measure(page)
  check('B:剧集列表非空壳（可选中一部剧）', base.seriesRows > 0, `series=${base.seriesRows}`)

  // 季/集两行在**未选剧集**时也必须存在（全新剧集也要能看到季 1 / 集落位）
  check('B:未选剧集时季行在位', !!base.season && base.season.visible)
  check('B:未选剧集时集行在位', !!base.episode && base.episode.visible)
  check('B:未选剧集时季号 = 1（全新剧集）', base.target.value === '1', JSON.stringify(base.target))

  await page.evaluate(INSTALL_FIXTURE)
  await page.click('[data-testid="tg-filter-cache-series"]')
  await page.waitForFunction(
    () => (window.__fx915 && window.__fx915.hits > 0) && document.querySelector(
      '[data-testid="tg-filter-cache-season-row"]')?.getAttribute('data-season-source') === 'latest',
    { timeout: 15000, intervalMs: 150 })
  const m1 = await measure(page)
  check('B:季号详情夹具被真实拉取一次', m1.tx && m1.tx.hits >= 1, JSON.stringify(m1.tx))
  // D4 牙口：季 {1,3} 的计数是 2、最大值是 3。计数法会读成 2。
  check('B:★ 当前最末季 = 集合最大值 3（计数法会给 2）', m1.target.value === '3',
    JSON.stringify(m1.target))
  check('B:季行数据属性与读数同源', m1.season.attrs.season === '3', m1.season.attrs.season)
  // 季 3 已有 EP1-EP2，标题却给 EP1-EP7 ⇒ 推断必须自己判为「需确认」并展开，不静默落位
  check('B:★ 集号与目标季已有集相撞 ⇒ 强制展开（不静默落位）',
    m1.advancedBlock === true && m1.episode.attrs.expanded === 'true')

  await page.click('[data-testid="tg-filter-cache-season-mode-append"]')
  await new Promise((r) => setTimeout(r, 250))
  const m2 = await measure(page)
  check('B:★ 新建下一季 = 最大值 + 1 = 4（计数法会给 3，与已有季相撞）',
    m2.target.value === '4', JSON.stringify(m2.target))
  check('B:季行来源标记 = append', m2.season.attrs.source === 'append', m2.season.attrs.source)
  check('B:季 4 是空季 ⇒ 无撞位、自动折叠', m2.advancedBlock === false)

  await page.click('[data-testid="tg-filter-cache-num-advanced"]')
  await new Promise((r) => setTimeout(r, 250))
  const m3 = await measure(page)
  check('B:点「自定义」展开手动三选块',
    m3.advancedBlock === true && m3.episode.attrs.expanded === 'true')
  check('B:展开后集行仍在（不再被展开块吃掉）', !!m3.episode && m3.episode.visible)
  const collapsed = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="tg-filter-cache-num-collapse"]')
    if (b) { b.click(); return true }
    return false
  })
  await new Promise((r) => setTimeout(r, 250))
  const m4 = await measure(page)
  check('B:点「收起」回到自动推断', collapsed && m4.advancedBlock === false)

  await page.click('[data-testid="tg-filter-cache-season-mode-custom"]')
  await page.waitForFunction(
    () => !!document.querySelector('input[data-testid="tg-filter-cache-season-custom"]'),
    { timeout: 5000, intervalMs: 100 })
  check('B:模式 radio 与手填框 testid 不撞车（唯一状态点）',
    await page.evaluate(() => {
      const all = document.querySelectorAll('[data-testid="tg-filter-cache-season-custom"]')
      return all.length === 1 && all[0].tagName === 'INPUT'
    }))
  const typed = await page.evaluate(() => {
    const host = document.querySelector('input[data-testid="tg-filter-cache-season-custom"]')
    if (!host) return { ok: false, why: 'no input' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(host, '7')
    host.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true, tag: host.tagName, value: host.value }
  })
  check('B:自定义季号输入框可写', typed.ok === true, JSON.stringify(typed))
  await new Promise((r) => setTimeout(r, 250))
  const m5 = await measure(page)
  check('B:自定义季号手填 7 ⇒ 季号读数 7', m5.target.value === '7', JSON.stringify(m5.target))

  // 回到默认「当前最末季」再量几何与集行（自动推断态）
  await page.click('[data-testid="tg-filter-cache-season-mode-latest"]')
  await new Promise((r) => setTimeout(r, 250))
  const m6 = await measure(page)
  check('B:★ 季、集各占一行（top 不同）',
    m6.season.top !== m6.episode.top, `${m6.season.top} vs ${m6.episode.top}`)
  check('B:★ 季、集两行等高（±2px）',
    Math.abs(m6.season.h - m6.episode.h) <= 2, `${m6.season.h} vs ${m6.episode.h}`)
  check('B:两行不嵌套（集行在季行下方）', m6.episode.top > m6.season.bottom - 2,
    `${m6.season.bottom} -> ${m6.episode.top}`)
  check('B:季行带圈 ? 在位且是圆形',
    !!m6.seasonHelp && m6.seasonHelp.visible && m6.seasonHelp.h >= 16,
    JSON.stringify(m6.seasonHelp && { h: m6.seasonHelp.h, w: m6.seasonHelp.w }))
  check('B:集行带圈 ? 在位', !!m6.episodeHelp && m6.episodeHelp.visible)

  const epStart = Number(m6.episode.attrs.epStart)
  const epEnd = Number(m6.episode.attrs.epEnd)
  check('B:集行读数 = EP 区间文本',
    /^EP\d+([-\u2013]EP\d+)?$/.test(m6.epTarget.text.replace(/^(落位|Range)\s*/, '')), m6.epTarget.text)
  check('B:★ 集行区间宽度 = 顺序区视频条数（同一真源）',
    m6.orderRows > 0 && epEnd - epStart + 1 === m6.orderRows,
    `EP${epStart}-EP${epEnd} vs rows=${m6.orderRows}`)
  check('B:集行给出的推断结果取自标题集号',
    m6.episode.attrs.inferred === 'fromStart', m6.episode.attrs.inferred)

  await page.screenshot(path.join(SHOTS, 'bug915_season_episode_rows.png'))
  console.log(`  screenshot -> ${path.join(SHOTS, 'bug915_season_episode_rows.png')}`)
  return { base, m1, m2, m3, m4, m5, m6 }
}

/* ---------------- C. 真 DOM 反向变异 ---------------- */

/** 三条「必须能被打假」的判据（与 B 段同一批谓词）。 */
function predicates(m) {
  return {
    rowsStacked: !!m.season && !!m.episode && m.season.visible && m.episode.visible &&
      m.season.top !== m.episode.top,
    rowsEqualHeight: !!m.season && !!m.episode && Math.abs(m.season.h - m.episode.h) <= 2,
    seasonIsSetMax: m.target.value === '3',
  }
}

async function segmentC(page, snap) {
  console.log('\n[C] 真 DOM 反向变异：三条判据必须有牙')
  const b0 = predicates(await measure(page))
  for (const [k, v] of Object.entries(b0)) check(`C:基线:${k}`, v)

  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-season-row"]').style.display = 'none'
  })
  check('C:隐藏季行后 rowsStacked 判红', predicates(await measure(page)).rowsStacked === false)
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-season-row"]').style.display = ''
  })
  check('C:恢复季行后 rowsStacked 重新为真', predicates(await measure(page)).rowsStacked === true)

  await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-filter-cache-episode-row"]')
    row.style.height = '52px'
  })
  check('C:把集行拉高到 52px 后 rowsEqualHeight 判红',
    predicates(await measure(page)).rowsEqualHeight === false)
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-episode-row"]').style.height = ''
  })
  check('C:恢复行高后 rowsEqualHeight 重新为真',
    predicates(await measure(page)).rowsEqualHeight === true)

  await page.evaluate(() => {
    const spans = document.querySelectorAll('[data-testid="tg-filter-cache-season-target"] span')
    window.__oldSeasonText = spans[1].textContent
    spans[1].textContent = '2' // 计数法给出的错误值
  })
  check('C:把季号文本改成计数法的 2 后 seasonIsSetMax 判红',
    predicates(await measure(page)).seasonIsSetMax === false)
  await page.evaluate(() => {
    const spans = document.querySelectorAll('[data-testid="tg-filter-cache-season-target"] span')
    spans[1].textContent = window.__oldSeasonText
  })
  check('C:恢复季号文本后 seasonIsSetMax 重新为真',
    predicates(await measure(page)).seasonIsSetMax === true)
  void snap
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    const opened = await openCacheDialog(page)
    if (!opened) {
      console.log('\nNO_FIXTURE: 真实栈没有可用的 TG 缓存入库入口，UI 段未验收（不假绿）。')
      evidence('bug915_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    const snap = await segmentB(page)
    await segmentC(page, snap)
    evidence('bug915_measurements.json', snap)
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug915_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug915_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
