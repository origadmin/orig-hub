#!/usr/bin/env node
'use strict'

/**
 * Q1 验收（2026-11-03 裁定反转 BUG-490）：播放页右栏「选集 / 介绍」TAB。
 *
 * 判据（对真实渲染 DOM，逐条打印实测值）：
 *   A  DOM 顺序：第一个 `viewer-tab-list`（选集）必须**早于** `viewer-tab-info`（介绍）。
 *   B  默认选中：播放态首屏 `viewer-tab-list` 的 `aria-pressed` === 'true'，
 *      `viewer-tab-info` 的 `aria-pressed` === 'false'（即默认停在选集）。
 *   C  面板：默认 `sideTab==='list'` ⇒ 选集面板（`episode-list` 系）渲染、
 *      `viewer-info`（介绍面板）不在 DOM（介绍退为第二档按需展开）。
 *
 * 反向证伪（验收的验收）：把默认 `sessionSideTab` 改回 `'info'` ⇒ B 必 FAIL，还原后必绿。
 *
 * Usage:  node verify/accept_q1_viewer_tabs.cjs
 * Env:    APP_PORT(默认5180) TG_URL(默认 http://127.0.0.1:19787)
 *         PROBE_SERIES(默认首个 series-card)
 * Exit:   0 = 全通过；1 = 环境失败；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT = path.resolve(process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-accept-q1'))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const TARGET_REL = 'tauri-shell/src/components/MediaViewer.tsx'
const TARGET_FILE = path.join(REPO_ROOT, TARGET_REL)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[accept] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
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
  } catch (_e) {
    return false
  }
}
async function setViewport(page, width, height) {
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, { sessionId: page.sessionId })
  await delay(650)
}
async function shot(page, name) {
  const f = path.join(OUT, name)
  try {
    await page.screenshot(f, { fullPage: true })
    let size = -1
    try { size = fs.statSync(f).size } catch (_e) {}
    console.log(`[accept] shot ${name} -> ${f} (${size} bytes)`)
  } catch (e) {
    console.log(`[accept] shot ${name} FAILED: ${e && e.message}`)
  }
}

/** 打开某剧集首集的播放页（MediaViewer）。 */
async function openViewerFromSeries(page, seriesId) {
  await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
  await waitTestidSoft(page, 'nav-series', 15000)
  await clickTestid(page, 'nav-series')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 20000 })
  await delay(700)
  const clicked = await page.evaluate((sid) => {
    const card = (sid ? document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) : null) || document.querySelector('[data-testid="series-card"]')
    if (!card) return false
    card.scrollIntoView({ block: 'center' })
    card.click()
    return true
  }, seriesId || null)
  if (!clicked) throw new Error('no series-card')
  await waitTestidSoft(page, 'episode-row-play', 15000)
  await delay(500)
  await clickTestid(page, 'episode-row-play')
  const ok = await waitTestidSoft(page, 'viewer-tab-list', 15000)
  if (!ok) throw new Error('viewer-tab-list never rendered (MediaViewer did not open?)')
  await delay(900)
}

const GATHER = () => {
  const list = document.querySelector('[data-testid="viewer-tab-list"]')
  const info = document.querySelector('[data-testid="viewer-tab-info"]')
  const all = Array.from(document.querySelectorAll('[data-testid^="viewer-tab-"]'))
  const idxList = all.indexOf(list)
  const idxInfo = all.indexOf(info)
  const listActive = list ? list.getAttribute('aria-pressed') === 'true' : false
  const infoActive = info ? info.getAttribute('aria-pressed') === 'true' : false
  const listPanel = !!document.querySelector('[data-testid="episode-list"]') || !!document.querySelector('[data-testid^="episode-list"]')
  const infoPanel = !!document.querySelector('[data-testid="viewer-info"]')
  return {
    hasList: !!list, hasInfo: !!info,
    idxList, idxInfo,
    domOrderOk: idxList >= 0 && idxInfo >= 0 && idxList < idxInfo,
    listActive, infoActive,
    defaultOk: listActive && !infoActive,
    listPanel, infoPanel,
  }
}

const sha256 = (t) => require('node:crypto').createHash('sha256').update(t, 'utf8').digest('hex')
function gitDiffOf(rel) {
  try { return execFileSync('git', ['-C', REPO_ROOT, 'diff', '--', rel], { encoding: 'utf8' }) } catch (_e) { return '' }
}

async function reverseFalsify(page) {
  const from = "let sessionSideTab: 'list' | 'info' = 'list'"
  const to = "let sessionSideTab: 'list' | 'info' = 'info'"
  const orig = fs.readFileSync(TARGET_FILE, 'utf8')
  const origHash = sha256(orig)
  const origDiff = gitDiffOf(TARGET_REL)
  const res = { defectFails: false, restored: false, shaMatch: false, diffMatch: false }
  if (!orig.includes(from)) { res.error = 'anchor not found: ' + from; return res }
  try {
    fs.writeFileSync(TARGET_FILE, orig.replace(from, to), 'utf8')
    await delay(1500)
    await openViewerFromSeries(page)
    const g = await page.evaluate(GATHER)
    res.injected = g
    res.defectFails = !(g.defaultOk)
    res.defectDetail = `listActive=${g.listActive} infoActive=${g.infoActive}`
  } catch (e) {
    res.error = e && e.message ? e.message : String(e)
  } finally {
    try { fs.writeFileSync(TARGET_FILE, orig, 'utf8'); await delay(1500) } catch (_e) {}
    const now = fs.readFileSync(TARGET_FILE, 'utf8')
    res.restored = now === orig
    res.shaMatch = sha256(now) === origHash
    res.diffMatch = gitDiffOf(TARGET_REL) === origDiff
  }
  return res
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  let page
  try {
    page = await browser.newPage()
    await setViewport(page, 1440, 900)

    await openViewerFromSeries(page, process.env.PROBE_SERIES ? Number(process.env.PROBE_SERIES) : null)
    await shot(page, 'A-viewer-tabs.png')
    const g = await page.evaluate(GATHER)
    console.log('[accept] gathered:', JSON.stringify(g))

    check('A: DOM order 选集(list) BEFORE 介绍(info)', g.domOrderOk, `idxList=${g.idxList} idxInfo=${g.idxInfo}`)
    check('B: default 选集 active (aria-pressed=true)', g.listActive, `listActive=${g.listActive}`)
    check('B: 介绍 NOT active by default', !g.infoActive, `infoActive=${g.infoActive}`)
    check('C: 选集面板渲染', g.listPanel, `listPanel=${g.listPanel}`)
    check('C: 介绍面板默认不在 DOM（退为按需展开）', !g.infoPanel, `infoPanel=${g.infoPanel}`)

    // 反向证伪：把默认改回 info ⇒ B 必 FAIL，还原后必绿
    console.log('\n[accept] ===== REVERSE FALSIFICATION =====')
    const rf = await reverseFalsify(page)
    check('RF: 默认改回 info ⇒ 默认选中判据 FAIL', rf.defectFails === true, `detail=${rf.defectDetail || ''} err=${rf.error || '-'}`)
    check('RF: 文件字节级还原 (sha256 match)', rf.restored === true && rf.shaMatch === true, `restored=${rf.restored} shaMatch=${rf.shaMatch}`)
    check('RF: git diff 与注入前一致', rf.diffMatch === true, `diffMatch=${rf.diffMatch}`)

    // 还原后再跑一次主断言，证明真实代码仍绿
    await openViewerFromSeries(page, process.env.PROBE_SERIES ? Number(process.env.PROBE_SERIES) : null)
    const gFinal = await page.evaluate(GATHER)
    check('RF: 还原后真实代码主判据仍 PASS', gFinal.domOrderOk && gFinal.defaultOk && gFinal.listPanel && !gFinal.infoPanel,
      `order=${gFinal.domOrderOk} default=${gFinal.defaultOk} listPanel=${gFinal.listPanel} infoPanel=${gFinal.infoPanel}`)
    await shot(page, 'Z-final.png')

    const failed = checks.filter((c) => !c.pass)
    console.log('\n[accept] === SUMMARY ===')
    console.log(`[accept] total=${checks.length} passed=${checks.length - failed.length} failed=${failed.length}`)
    if (failed.length) { console.log('[accept] FAILED:', failed.map((c) => c.name).join(' | ')); process.exitCode = 2 }
    else console.log('[accept] ALL CHECKS PASSED')
  } finally {
    if (page) { try { await shot(page, 'Z-final2.png') } catch (_e) {} }
    await browser.close()
  }
}

main().catch((e) => { console.error('[accept] ERROR', e && e.message ? e.message : e); process.exit(1) })
