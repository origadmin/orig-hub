#!/usr/bin/env node
'use strict'
/**
 * BUG-1119 真栈验收：在线流入库 ⇒ daemon 媒体库两端一致。
 *
 * 用户口径：「入库了没数据，有数据没展示，不论什么原因都是两端不一致」。
 * 本脚本不认插件本地 collection.ohc 单方面成功，必须同时满足：
 *   A. 静态：ingest 真写 daemon items / PATCH 标题 / 合并 D18 便利剧 / 写真实集号 / 建虚拟合集；
 *   B. API：真栈入库后 items 搜索可命中、条目标题带剧名与集号、剧集槽位正确、ohc 可 Range 直投；
 *   C. UI：媒体库搜索框输入剧名后卡片真出现（不是只查 API）；
 *   D. 牙：装回旧实现（只写本地 ohc / 裸集号标题 / 不合并 / 不写真实集号）必须判红。
 *
 * 用法（仓库根）：
 *   node tauri-shell/verify/verify_bug1119_library_consistency.cjs
 *   node tauri-shell/verify/verify_bug1119_library_consistency.cjs --teeth
 *
 * 可选环境：
 *   BUG1119_ID / BUG1119_TITLE / BUG1119_FROM / BUG1119_TO  指定真栈入库对象；
 *   BUG1119_SKIP_INGEST=1 + BUG1119_MEDIA_IDS / BUG1119_SERIES_ID / BUG1119_OHC_ID
 *   只复验已完成入库，不再触发真实下载。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const PLUGIN = path.resolve(REPO, '..', 'orig-hub-stream-ingest')
const DAEMON = 'http://127.0.0.1:19786'
const PLUGIN_API = `${DAEMON}/api/plugin/stream-ingest`
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(REPO, 'verify_shots', 'bug1119')
fs.mkdirSync(OUT, { recursive: true })

const ID = process.env.BUG1119_ID || '14706'
const TITLE = process.env.BUG1119_TITLE || '高冷千金的贴身高手'
const FROM = Number(process.env.BUG1119_FROM || 1)
const TO = Number(process.env.BUG1119_TO || 4)
const SKIP_INGEST = process.env.BUG1119_SKIP_INGEST === '1'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function req(url, opts = {}) {
  const res = await fetch(url, opts)
  const buffer = Buffer.from(await res.arrayBuffer())
  const text = buffer.toString('utf8')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* binary/text body */ }
  return { status: res.status, json, text, buffer, headers: res.headers }
}
const jget = (p) => req(`${DAEMON}${p}`)
async function jpost(p, body) {
  return req(`${DAEMON}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function staticChecks() {
  const ingest = read(path.join(PLUGIN, 'lib', 'ingest.js'))
  const server = read(path.join(PLUGIN, 'server.js'))

  check('S1 入库登记 daemon media items', /daemonPost\('\/api\/media\/items'/.test(ingest))
  check('S2 条目标题带剧名与集号并 PATCH 回写', /title: `\$\{title\} 第\$\{r\.ep\}集`/.test(ingest) && /\}, 'PATCH'\)/.test(ingest))
  check('S3 目标剧按剧名精确命中或创建', /find\(\(s\) => s\.title === title\)/.test(ingest))
  check('S4 合并 D18 便利剧为单部', /\/api\/media\/series\/\$\{seriesId\}\/merge/.test(ingest) && /sourceIds: toMerge/.test(ingest))
  check('S5 分集按真实集号写槽', /episodeNo: ep, overwrite: false/.test(ingest))
  check('S6 同步创建 daemon 虚拟合集', /daemonPost\('\/api\/media\/ohc'/.test(ingest))
  check('S7 ingest 返回媒体库标识', /return \{ \.\.\.ohc, \.\.\.registered \}/.test(ingest))
  check('S8 UI 成功消息回读登记条数', /媒体库登记 \$\{r\.mediaIds\?\.length/.test(server))
  check('S9 产物根来自 daemon /api/config', /daemonGet\('\/api\/config'\)/.test(ingest) && /effective_download_root/.test(ingest))
  check('S10 入库前确保产物在下载根内', /await ensureOutputRoot\(cfg\)/.test(ingest))
}

if (process.argv.includes('--teeth')) {
  staticChecks()
  const ingest = read(path.join(PLUGIN, 'lib', 'ingest.js'))
  const server = read(path.join(PLUGIN, 'server.js'))
  const cases = [
    ['T1 只写本地 ohc 必判红',
      ingest.replace("daemonPost('/api/media/items', {", "daemonPost('/api/media/items-OLD', {"),
      () => !/daemonPost\('\/api\/media\/items'/.test(ingest.replace("daemonPost('/api/media/items', {", "daemonPost('/api/media/items-OLD', {"))],
    ['T2 裸集号标题必判红',
      ingest.replace('title: `${title} 第${r.ep}集`', 'title: `第${r.ep}集`'),
      () => !/title: `\$\{title\} 第\$\{r\.ep\}集`/.test(ingest.replace('title: `${title} 第${r.ep}集`', 'title: `第${r.ep}集`'))],
    ['T3 不合并便利剧必判红',
      ingest.replace('/api/media/series/${seriesId}/merge', '/api/media/series/${seriesId}/merge-OLD'),
      () => !/\/api\/media\/series\/\$\{seriesId\}\/merge`, \{ sourceIds: toMerge \}/.test(ingest.replace('/api/media/series/${seriesId}/merge', '/api/media/series/${seriesId}/merge-OLD'))],
    ['T4 集号塌成 1 必判红',
      ingest.replace('episodeNo: ep, overwrite: false', 'episodeNo: 1, overwrite: false'),
      () => !/episodeNo: ep, overwrite: false/.test(ingest.replace('episodeNo: ep, overwrite: false', 'episodeNo: 1, overwrite: false'))],
    ['T5 成功消息不报登记数必判红',
      server.replace('媒体库登记 ${r.mediaIds?.length || 0} 条', '入库完成'),
      () => !/媒体库登记 \$\{r\.mediaIds\?\.length/.test(server.replace('媒体库登记 ${r.mediaIds?.length || 0} 条', '入库完成'))],
    ['T6 产物退回插件目录必判红',
      ingest.replace("const runtime = await daemonGet('/api/config')", 'const runtime = null'),
      () => !/daemonGet\('\/api\/config'\)/.test(ingest.replace("const runtime = await daemonGet('/api/config')", 'const runtime = null'))],
  ]
  for (const [name, mutated, isRed] of cases) check(name, Boolean(mutated) && isRed())
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

;(async () => {
  const evidence = { startedAt: new Date().toISOString(), id: ID, title: TITLE, from: FROM, to: TO }
  let browser
  try {
    staticChecks()

    const health = await jget('/api/plugin/stream-ingest/health')
    evidence.health = { status: health.status, body: health.json }
    check('R0 插件健康可用且已配置', health.status === 200 && health.json?.available === true && health.json?.configured === true,
      JSON.stringify(health.json))

    const detail = await req(`${PLUGIN_API}/detail?id=${encodeURIComponent(ID)}`)
    evidence.remoteDetail = { status: detail.status, body: detail.json }
    check('R1 远端详情可读', detail.status === 200 && Array.isArray(detail.json?.episodes) && detail.json.episodes.length > 0,
      `${detail.status} eps=${detail.json?.episodes?.length || 0}`)
    if (detail.status !== 200 || !Array.isArray(detail.json?.episodes)) throw new Error('remote detail unavailable')
    const expectedEps = detail.json.episodes.map((e) => Number(e.ep)).filter((ep) => ep >= FROM && ep <= TO)
    check('R2 入库范围非空', expectedEps.length > 0, expectedEps.join(','))

    let ingestResp
    if (SKIP_INGEST) {
      ingestResp = {
        mediaIds: String(process.env.BUG1119_MEDIA_IDS || '').split(',').map(Number).filter((x) => x > 0),
        seriesId: Number(process.env.BUG1119_SERIES_ID || 0),
        libraryOhcId: process.env.BUG1119_OHC_ID || '',
        skipped: true,
      }
    } else {
      const r = await jpost('/api/plugin/stream-ingest/ingest', { id: ID, fromEp: FROM, toEp: TO })
      check('R3 真栈入库响应 200', r.status === 200, `${r.status} ${r.text.slice(0, 160)}`)
      if (r.status !== 200) throw new Error('ingest failed')
      ingestResp = r.json
    }
    evidence.ingest = ingestResp
    const mediaIds = Array.isArray(ingestResp.mediaIds) ? ingestResp.mediaIds : []
    const seriesId = Number(ingestResp.seriesId || 0)
    const ohcId = String(ingestResp.libraryOhcId || '')
    check('R4 登记 media item 数量与集数一致', mediaIds.length === expectedEps.length,
      `${mediaIds.length}/${expectedEps.length}`)
    check('R5 合并后的剧集 id 有效', seriesId > 0, `seriesId=${seriesId}`)
    check('R6 daemon 虚拟合集 id 有效', ohcId.length > 0, ohcId)
    if (mediaIds.length !== expectedEps.length || !seriesId || !ohcId) throw new Error('ingest response missing library ids')

    const q = encodeURIComponent(TITLE)
    const search = await jget(`/api/media/items?q=${q}&page_size=100`)
    evidence.search = { status: search.status, body: search.json }
    const searched = (search.json?.items || []).filter((x) => mediaIds.includes(x.id))
    check('R7 媒体库按剧名搜索 200', search.status === 200, `status=${search.status}`)
    check('R8 搜索命中本批全部条目', searched.length === mediaIds.length,
      `${searched.length}/${mediaIds.length} total=${search.json?.total}`)

    for (let i = 0; i < mediaIds.length; i += 1) {
      const mid = mediaIds[i]
      const ep = expectedEps[i]
      const item = await jget(`/api/media/items/${mid}`)
      evidence[`item_${mid}`] = { status: item.status, body: item.json }
      check(`R9.${i} item ${mid} 可读且标题为「${TITLE} 第${ep}集」`,
        item.status === 200 && item.json?.title === `${TITLE} 第${ep}集`,
        `${item.status} ${item.json?.title}`)
      check(`R10.${i} item ${mid} 归属目标剧且有字节路径`,
        Number(item.json?.seriesId) === seriesId && String(item.json?.filePath || '').length > 0,
        `seriesId=${item.json?.seriesId} path=${String(item.json?.filePath || '').slice(-40)}`)
    }

    const series = await jget(`/api/media/series/${seriesId}`)
    evidence.series = { status: series.status, body: series.json }
    check('R11 剧集详情 200 且剧名正确', series.status === 200 && series.json?.title === TITLE,
      `${series.status} ${series.json?.title}`)
    const eps = Array.isArray(series.json?.episodes) ? series.json.episodes : []
    const slotOk = eps.length >= expectedEps.length && expectedEps.every((ep, i) => {
      const hit = eps.find((e) => Number(e.itemId) === mediaIds[i])
      return hit && Number(hit.episodeNo) === ep
    })
    check('R12 剧集槽位等于真实集号', slotOk,
      JSON.stringify(eps.map((e) => ({ itemId: e.itemId, ep: e.episodeNo }))))
    check('R13 没有残留的 D18 单集便利剧归属', eps.length === mediaIds.length,
      `episodes=${eps.length} items=${mediaIds.length}`)

    const ohc = await jget(`/ohc/meta?id=${encodeURIComponent(ohcId)}`)
    evidence.ohc = { status: ohc.status, body: ohc.json }
    check('R14 daemon 虚拟合集 meta 200 且 schema=2', ohc.status === 200 && ohc.json?.schema === 2,
      `${ohc.status} schema=${ohc.json?.schema}`)
    const ohcItems = Array.isArray(ohc.json?.items) ? ohc.json.items : []
    check('R15 虚拟合集集序与文件一致', ohcItems.length === expectedEps.length && expectedEps.every((ep, i) =>
      Number(ohcItems[i].episode) === ep && String(ohcItems[i].file || '').length > 0),
      ohcItems.map((x) => x.episode).join(','))

    const seg = await req(`${DAEMON}/ohc/segment/${encodeURIComponent(ohcId)}/1`, {
      headers: { Range: 'bytes=0-1023' },
    })
    const segBuf = seg.buffer || Buffer.alloc(0)
    evidence.segment = {
      status: seg.status,
      contentRange: seg.headers.get('content-range') || '',
      bytes: segBuf.length,
      magic: segBuf.slice(4, 8).toString('latin1'),
    }
    check('R16 虚拟合集首集 Range 206 且为 MP4 字节',
      seg.status === 206 && segBuf.length > 0 && evidence.segment.magic === 'ftyp',
      JSON.stringify(evidence.segment))

    // BUG-323 权限边界：条目文件必须在 daemon 下载根内，否则 raw 一律 403，
    // 界面封面/正片就会「有记录没字节」。这是两端一致性的硬判据。
    const raw = await req(`${DAEMON}/api/media/items/${mediaIds[0]}/raw`, {
      headers: { Range: 'bytes=0-1023' },
    })
    const rawBuf = raw.buffer || Buffer.alloc(0)
    evidence.raw = {
      status: raw.status,
      itemId: mediaIds[0],
      contentRange: raw.headers.get('content-range') || '',
      bytes: rawBuf.length,
      magic: rawBuf.slice(4, 8).toString('latin1'),
      body: raw.status === 200 || raw.status === 206 ? '' : raw.text.slice(0, 200),
    }
    check('R16b media raw 206 且为 MP4 字节', raw.status === 206 && rawBuf.length > 0 && evidence.raw.magic === 'ftyp',
      JSON.stringify(evidence.raw))

    // UI：API 有数据还不够；媒体库搜索必须真渲染出来。
    browser = await cdp.launch({ headless: false })
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-series"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-search-input"]'), {
      timeout: 30000, intervalMs: 200,
    })
    await page.evaluate(({ selector, value }) => {
      const el = document.querySelector(selector)
      if (!el) throw new Error(`missing ${selector}`)
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, { selector: '[data-testid="media-search-input"]', value: TITLE })
    // 搜索是防抖的：设输入后必须等，不能在窗口内立刻断言。
    await page.waitForFunction((needle) =>
      [...document.querySelectorAll('[data-testid="series-card-root"]')]
        .some((el) => String(el.textContent || '').includes(needle)),
    { timeout: 30000, intervalMs: 300, args: [TITLE] })
    const ui = await page.evaluate((needle) => {
      const cards = [...document.querySelectorAll('[data-testid="series-card-root"]')]
      const hit = cards.find((el) => String(el.textContent || '').includes(needle))
      return {
        cards: cards.length,
        hit: !!hit,
        text: hit ? String(hit.textContent || '').replace(/\s+/g, ' ').slice(0, 200) : '',
      }
    }, TITLE)
    evidence.ui = ui
    check('R17 媒体库搜索 UI 真渲染目标剧集', ui.hit, JSON.stringify(ui))
    await page.screenshot(path.join(OUT, '01-library-search.png'))

    const errors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !String(x).includes('/favicon.ico'))
    evidence.consoleErrors = errors
    check('R18 无页面脚本错误', errors.length === 0, JSON.stringify(errors))
  } catch (e) {
    evidence.fatal = e && e.stack ? e.stack : String(e)
    console.error('FATAL', evidence.fatal)
    fail += 1
  } finally {
    if (browser) await browser.close().catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1119 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})()
