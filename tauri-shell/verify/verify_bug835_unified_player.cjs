#!/usr/bin/env node
'use strict'

/**
 * BUG-835 / BUG-836 真实 UI 验收（CDP 零依赖，禁 playwright）。
 *
 * 判据（对真实渲染 DOM 逐条打印实测值）：
 *   A 从媒体库**单条视频**点击进入（无 seriesId 的那条路径）：
 *     `viewer-side` 存在、宽 300±2px、贴在 viewer 右缘；`viewer-tab-list` /
 *     `viewer-tab-info` 两档都在；`viewer-sequence` 存在（证明确实走了无剧集分支）。
 *   B `viewer-text`（底部剧情介绍窄条）**不存在** —— BUG-459:130 要求的撤销断言，
 *     此前从未有脚本覆盖。
 *   C 介绍只在右栏：点 `viewer-tab-info` ⇒ `viewer-info` 出现且正文 = API 的 description，
 *     底部 `viewer-text` 仍然不存在。
 *   D 状态底栏 `viewer-status-bar` 恒在且三段（播放文件 / 缓存进度 / 缓存文件）都非空，
 *     位于媒体区下方；三段带 `data-source` / `data-task-status` / `data-has-bytes` 事实属性。
 *   E 从剧集进入（有 seriesId）也是同一套骨架：右栏 300px、无底部正文条、状态底栏在。
 *
 * 反向证伪（验收的验收，两组独立注入）：
 *   RF1 装回旧门控 `hasSeries && seriesId && !sideCollapsed` ⇒ A 的右栏判据必 FAIL；
 *   RF2 把 `<PlaybackStatusBar/>` 换成 `{null}` ⇒ D 的状态底栏判据必 FAIL。
 *   每次注入后字节级还原 + sha256 + git diff 比对，并复跑主判据证明还原后仍绿。
 *
 * Usage: node verify/verify_bug835_unified_player.cjs
 * Env:   APP_PORT(默认5180) TG_URL(默认 http://127.0.0.1:19787) PROBE_ITEM(无剧集视频 id)
 * Exit:  0 = 全通过；1 = 环境失败；2 = 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')

const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const TG_URL = process.env.TG_URL || 'http://127.0.0.1:19787'
const OUT = path.resolve(process.env.ORIG_VERIFY_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'bug835'))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const TARGET_REL = 'tauri-shell/src/components/MediaViewer.tsx'
const TARGET_FILE = path.join(REPO_ROOT, TARGET_REL)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const sha256 = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex')
const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[bug835] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}
function gitDiffOf(rel) {
  try { return execFileSync('git', ['-C', REPO_ROOT, 'diff', '--', rel], { encoding: 'utf8' }) } catch (_e) { return '' }
}
function httpJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = ''
      res.on('data', (c) => { buf += c })
      res.on('end', () => { try { resolve(JSON.parse(buf)) } catch (e) { reject(e) } })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout ' + url)))
    req.on('error', reject)
  })
}

async function clickTestid(page, tid) {
  const ok = await page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
  if (!ok) throw new Error(`clickTestid: ${tid} not found`)
}
async function waitTestidSoft(page, tid, timeout = 12000) {
  try {
    await page.waitForFunction((t) => !!document.querySelector(`[data-testid="${t}"]`), { timeout, args: [tid] })
    return true
  } catch (_e) { return false }
}
async function setViewport(page, width, height) {
  await page.conn.send('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false }, { sessionId: page.sessionId })
  await delay(650)
}
async function shot(page, name) {
  const f = path.join(OUT, name)
  try {
    await page.screenshot(f, { fullPage: true })
    console.log(`[bug835] shot ${name} -> ${f} (${fs.statSync(f).size} bytes)`)
  } catch (e) { console.log(`[bug835] shot ${name} FAILED: ${e && e.message}`) }
}
/** vite 首次整页加载可 >30s（与改动无关）⇒ 带重试 + 打印 readyState */
async function gotoWithRetry(page, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
      return
    } catch (e) {
      const rs = await page.evaluate(() => document.readyState).catch(() => 'n/a')
      console.log(`[bug835] goto attempt ${i} failed: ${e && e.message} readyState=${rs}`)
      if (i === tries) throw e
      await delay(2500)
    }
  }
}

/** 从 API 找一条「无剧集归属 + 有介绍 + 有字节」的视频，作为用户路径的夹具。 */
async function pickProbeItem() {
  const d = await httpJson(`${TG_URL}/api/media/items?limit=60&offset=0`)
  const list = d.items || []
  const picked = process.env.PROBE_ITEM
    ? list.find((i) => i.id === Number(process.env.PROBE_ITEM))
    : list.find((i) => i.kind === 'video' && !i.seriesId && (i.description || '').trim() && i.bytesPresence === 'present')
  if (!picked) throw new Error('no video item without seriesId on first page (fixture unavailable)')
  return { id: picked.id, desc: (picked.description || '').replace(/\s+/g, ' ').trim() }
}

/**
 * 路径 A：文件管理 → **视频分类墙**（`tab !== 'all'` 才是 MediaCard 网格；
 * 「全部文件」是 Explorer 行列表，点卡片根 div 无效）→ 点封面 `media-card-cover`
 * ⇒ `openItem` → `openViewer`（用户说的「从视频->点击进入」）。
 */
async function openViewerFromCard(page, itemId) {
  await gotoWithRetry(page)
  if (!await waitTestidSoft(page, 'nav-files', 20000)) throw new Error('nav-files missing')
  await clickTestid(page, 'nav-files')
  if (!await waitTestidSoft(page, 'nav-child-cat-video', 10000)) throw new Error('nav-child-cat-video missing')
  await clickTestid(page, 'nav-child-cat-video')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="media-card"]').length > 0, { timeout: 20000 })
  await delay(900)
  const clicked = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="media-card"][data-item-id="${id}"] [data-testid="media-card-cover"]`)
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, itemId)
  if (!clicked) throw new Error(`media-card-cover for data-item-id=${itemId} not in current page`)
  if (!await waitTestidSoft(page, 'media-viewer', 20000)) throw new Error('media-viewer did not open')
  await delay(1000)
}

/** 路径 E：剧集 → 选集行播放（有 seriesId）。 */
async function openViewerFromSeries(page) {
  await gotoWithRetry(page)
  if (!await waitTestidSoft(page, 'nav-series', 20000)) throw new Error('nav-series missing')
  await clickTestid(page, 'nav-series')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 20000 })
  await delay(600)
  await page.evaluate(() => {
    const c = document.querySelector('[data-testid="series-card"]')
    if (c) c.click()
  })
  if (!await waitTestidSoft(page, 'episode-row-play', 15000)) throw new Error('episode-row-play missing')
  await delay(400)
  await clickTestid(page, 'episode-row-play')
  if (!await waitTestidSoft(page, 'media-viewer', 20000)) throw new Error('media-viewer did not open')
  await delay(1000)
}

const GATHER = () => {
  const q = (t) => document.querySelector(`[data-testid="${t}"]`)
  const viewer = q('media-viewer')
  const side = q('viewer-side')
  const bar = q('viewer-status-bar')
  const vr = viewer ? viewer.getBoundingClientRect() : null
  const sr = side ? side.getBoundingClientRect() : null
  const br = bar ? bar.getBoundingClientRect() : null
  // 只取每段的「值」（跳过标签 span），否则标签本身就够长 ⇒ 恒绿
  const segValue = (t) => {
    const el = q(t)
    if (!el) return ''
    return [...el.querySelectorAll('span')].slice(1)
      .map((s) => (s.textContent || '').trim()).join(' ').trim()
  }
  const texts = ['viewer-status-file', 'viewer-status-progress', 'viewer-status-cache'].map(segValue)
  return {
    hasViewer: !!viewer,
    hasSide: !!side,
    sideWidth: sr ? Math.round(sr.width) : -1,
    sideRightGap: sr && vr ? Math.round(vr.right - sr.right) : -1,
    hasTabList: !!q('viewer-tab-list'),
    hasTabInfo: !!q('viewer-tab-info'),
    hasSequence: !!q('viewer-sequence'),
    hasEpisodeList: !!document.querySelector('[data-testid^="episode-list"]'),
    hasViewerText: !!q('viewer-text'),
    hasStatusBar: !!bar,
    statusSegments: texts,
    statusAllNonEmpty: texts.every((x) => x.length > 2),
    statusAttrs: bar ? {
      source: bar.getAttribute('data-source'),
      task: bar.getAttribute('data-task-status'),
      bytes: bar.getAttribute('data-has-bytes'),
    } : null,
    statusAtBottom: br && vr ? Math.round(vr.bottom - br.bottom) : -1,
    infoPanel: !!q('viewer-info'),
    infoText: (() => { const el = q('viewer-info'); return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '' })(),
  }
}

/** 通用注入器：替换锚点 → 重新打开路径 A → 还原 → 返回实测。 */
async function injectAndGather(page, itemId, from, to, label) {
  const orig = fs.readFileSync(TARGET_FILE, 'utf8')
  const origHash = sha256(orig)
  const origDiff = gitDiffOf(TARGET_REL)
  const res = { label, defectFails: false, restored: false, shaMatch: false, diffMatch: false }
  if (!orig.includes(from)) { res.error = 'anchor not found: ' + from; return res }
  try {
    fs.writeFileSync(TARGET_FILE, orig.replace(from, to), 'utf8')
    await delay(2200) // 等 vite 重编译（项目已知模块缓存会陈旧 ⇒ 判据本身会揭穿假绿）
    await openViewerFromCard(page, itemId)
    const g = await page.evaluate(GATHER)
    res.injected = g
  } catch (e) {
    res.error = e && e.message ? e.message : String(e)
  } finally {
    try { fs.writeFileSync(TARGET_FILE, orig, 'utf8'); await delay(1800) } catch (_e) {}
    const now = fs.readFileSync(TARGET_FILE, 'utf8')
    res.restored = now === orig
    res.shaMatch = sha256(now) === origHash
    res.diffMatch = gitDiffOf(TARGET_REL) === origDiff
  }
  return res
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const probe = await pickProbeItem()
  const itemId = probe.id
  console.log(`[bug835] probe item (no seriesId) = ${itemId}, desc=${JSON.stringify(probe.desc.slice(0, 40))}`)
  const browser = await cdp.launch()
  let page
  try {
    page = await browser.newPage()
    await setViewport(page, 1440, 900)

    // ── A/B/D：从视频点击进入 ──
    await openViewerFromCard(page, itemId)
    await shot(page, 'A-single-video-viewer.png')
    const a = await page.evaluate(GATHER)
    console.log('[bug835] gathered A:', JSON.stringify(a))
    check('A1 右栏在无剧集归属路径也存在（统一版式）', a.hasSide, `hasSide=${a.hasSide}`)
    check('A2 右栏宽 300±2px', Math.abs(a.sideWidth - 300) <= 2, `width=${a.sideWidth}`)
    check('A3 右栏贴 viewer 右缘（±2px）', Math.abs(a.sideRightGap) <= 2, `gap=${a.sideRightGap}`)
    check('A4 选集/介绍两档 TAB 都在右侧', a.hasTabList && a.hasTabInfo, `list=${a.hasTabList} info=${a.hasTabInfo}`)
    check('A5 走的是无剧集分支（本次播放序列）', a.hasSequence, `sequence=${a.hasSequence}`)
    check('B 底部 viewer-text 剧情介绍条已撤销', !a.hasViewerText, `hasViewerText=${a.hasViewerText}`)
    check('D1 状态底栏恒在', a.hasStatusBar, `hasStatusBar=${a.hasStatusBar}`)
    check('D2 三段（播放文件/缓存进度/缓存文件）都非空', a.statusAllNonEmpty, JSON.stringify(a.statusSegments))
    check('D3 状态底栏带事实属性且播放源取自 streamSrc（video ⇒ proxy）',
      !!a.statusAttrs && a.statusAttrs.source === 'proxy' && a.statusAttrs.task !== null && a.statusAttrs.bytes !== null,
      JSON.stringify(a.statusAttrs))
    check('D4 状态底栏贴在 viewer 底部（±2px）', Math.abs(a.statusAtBottom) <= 2, `gap=${a.statusAtBottom}`)

    // ── C：介绍只在右栏 ──
    await clickTestid(page, 'viewer-tab-info')
    await delay(500)
    const c = await page.evaluate(GATHER)
    await shot(page, 'C-info-tab-right.png')
    check('C1 点「介绍」TAB ⇒ viewer-info 出现', c.infoPanel && c.infoText.length > 0, `len=${c.infoText.length}`)
    check('C2 右栏正文 = API 的 description（同一份，逐字前缀比对）',
      probe.desc.length >= 12 && c.infoText.includes(probe.desc.slice(0, 12)),
      `api=${JSON.stringify(probe.desc.slice(0, 20))} ui=${JSON.stringify(c.infoText.slice(0, 60))}`)
    check('C3 切到介绍后底部仍无 viewer-text', !c.hasViewerText, `hasViewerText=${c.hasViewerText}`)

    // ── E：从剧集进入也同一套骨架 ──
    await openViewerFromSeries(page)
    const e = await page.evaluate(GATHER)
    await shot(page, 'E-series-viewer.png')
    console.log('[bug835] gathered E:', JSON.stringify(e))
    check('E1 剧集路径右栏 300px', e.hasSide && Math.abs(e.sideWidth - 300) <= 2, `side=${e.hasSide} width=${e.sideWidth}`)
    check('E2 剧集路径无底部正文条', !e.hasViewerText, `hasViewerText=${e.hasViewerText}`)
    check('E3 剧集路径状态底栏三段齐全', e.hasStatusBar && e.statusAllNonEmpty, JSON.stringify(e.statusSegments))

    // ── 反向证伪 ──
    console.log('\n[bug835] ===== REVERSE FALSIFICATION =====')
    const rf1 = await injectAndGather(
      page, itemId,
      '{!sideCollapsed && (',
      '{hasSeries && seriesId && !sideCollapsed && (',
      'RF1 old side gating',
    )
    check('RF1 装回旧门控 ⇒ 无剧集路径右栏消失（A1 必败）',
      !!rf1.injected && rf1.injected.hasSide === false,
      `hasSide=${rf1.injected ? rf1.injected.hasSide : '-'} err=${rf1.error || '-'}`)

    const rf2 = await injectAndGather(
      page, itemId,
      '<PlaybackStatusBar item={cur} cacheTask={curTask} nativePlayable={nativePlayable} />',
      '{null}',
      'RF2 status bar removed',
    )
    check('RF2 撤掉状态底栏 ⇒ D1 必败',
      rf2.injected && rf2.injected.hasStatusBar === false,
      `hasStatusBar=${rf2.injected ? rf2.injected.hasStatusBar : '-'} err=${rf2.error || '-'}`)

    for (const rf of [rf1, rf2]) {
      check(`RF ${rf.label}: 字节级还原 + sha256 一致`, rf.restored === true && rf.shaMatch === true,
        `restored=${rf.restored} sha=${rf.shaMatch}`)
      check(`RF ${rf.label}: git diff 与注入前一致`, rf.diffMatch === true, `diffMatch=${rf.diffMatch}`)
    }

    // 还原后复跑主判据
    await openViewerFromCard(page, itemId)
    const fin = await page.evaluate(GATHER)
    await shot(page, 'Z-final.png')
    check('RF 还原后真实代码主判据仍 PASS',
      fin.hasSide && !fin.hasViewerText && fin.hasStatusBar && fin.statusAllNonEmpty && Math.abs(fin.sideWidth - 300) <= 2,
      `side=${fin.hasSide} width=${fin.sideWidth} text=${fin.hasViewerText} bar=${fin.hasStatusBar}`)

    const failed = checks.filter((x) => !x.pass)
    console.log('\n[bug835] === SUMMARY ===')
    console.log(`[bug835] total=${checks.length} passed=${checks.length - failed.length} failed=${failed.length}`)
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ itemId, checks, a, c, e, fin, rf1, rf2 }, null, 2))
    if (failed.length) {
      console.log('[bug835] FAILED:', failed.map((x) => x.name).join(' | '))
      process.exitCode = 2
    } else console.log('[bug835] ALL CHECKS PASSED')
  } finally {
    await browser.close()
  }
}

main().catch((e) => { console.error('[bug835] ERROR', e && e.message ? e.message : e); process.exit(1) })
