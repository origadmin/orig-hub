#!/usr/bin/env node
'use strict'
/**
 * BUG-1377：水印候选人工补录 / 纠正 / 可信度。
 * Run: node tauri-shell/verify/verify_bug1377_manual_watermark_correction.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(REPO, 'verify_shots', 'bug1377')
const TEETH = process.argv.includes('--teeth')
const LIVE = process.argv.includes('--live')
fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function loadCorrection() {
  const esbuild = require('esbuild')
  const src = path.join(ROOT, 'src/domains/media/watermarkCorrection.ts')
  if (!fs.existsSync(src)) return null
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-1377-')), 'correction.cjs')
  esbuild.buildSync({ entryPoints: [src], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out).normalizeWatermarkCorrection
}

function predicates(src) {
  const schema = src.schema
  const routes = src.routes
  const daemon = src.daemon
  const api = src.api
  const ui = src.ui
  const spec = src.spec
  const candidateDdl = (schema.match(/CREATE TABLE IF NOT EXISTS media_watermark_candidate \([\s\S]*?\n        \);/) || [''])[0]
  const patchBody = (routes.match(/pub struct WatermarkCandidatePatch \{[\s\S]*?\n\}/) || [''])[0]
  const manualFn = (routes.match(/pub async fn add_manual_watermark_candidate[\s\S]*?\n\}/) || [''])[0]
  const patchFn = (routes.match(/pub async fn decide_media_watermark_candidate[\s\S]*?\n\}/) || [''])[0]
  return {
    ddlColumns: /source TEXT NOT NULL DEFAULT 'ocr'/.test(candidateDdl) &&
      /confidence REAL NOT NULL DEFAULT 0/.test(candidateDdl) &&
      /original_text TEXT/.test(candidateDdl),
    migration: /pragma_table_info\('media_watermark_candidate'\)/.test(schema) &&
      /ALTER TABLE media_watermark_candidate ADD COLUMN source/.test(schema) &&
      /ALTER TABLE media_watermark_candidate ADD COLUMN confidence/.test(schema) &&
      /ALTER TABLE media_watermark_candidate ADD COLUMN original_text/.test(schema),
    patchContract: /pub text: Option<String>/.test(patchBody) &&
      /pub confidence: Option<f64>/.test(patchBody) &&
      /pub verdict: Option<i64>/.test(patchBody),
    manualWritesCandidateOnly: /INSERT INTO media_watermark_candidate/.test(manualFn) &&
      /'manual'/.test(manualFn) && !/ItemPatch/.test(manualFn),
    patchDoesNotWriteItemWithoutVerdict: /if body\.verdict\.is_some\(\)/.test(patchFn) &&
      /body\.text|body\.confidence/.test(patchFn),
    route: /watermark\/candidates\/manual/.test(daemon) &&
      /add_manual_watermark_candidate/.test(daemon),
    api: /export async function addManualWatermarkCandidate/.test(api) &&
      /export async function correctWatermarkCandidate/.test(api) &&
      /confidence\?: number/.test(api) && /source\?: 'ocr' \| 'manual'/.test(api),
    ui: /data-testid="watermark-manual-text"/.test(ui) &&
      /data-testid="watermark-manual-confidence"/.test(ui) &&
      /data-testid="watermark-manual-add"/.test(ui) &&
      /data-testid="watermark-candidate-correct"/.test(ui) &&
      /data-testid="watermark-candidate-original"/.test(ui),
    spec: /## 10\. 人工补录与纠正/.test(spec) && /BUG-1377/.test(spec),
  }
}

function currentSources() {
  return {
    schema: read('download-engine/crates/orig-media/src/schema.rs'),
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    daemon: read('download-engine/crates/orig-daemon/src/routes.rs'),
    api: read('tauri-shell/src/api/media.ts'),
    ui: read('tauri-shell/src/components/media/ItemEditDialog.tsx'),
    spec: read('docs/design/specs/feature-watermark-candidate-backend.md'),
  }
}

function staticChecks() {
  const src = currentSources()
  const p = predicates(src)
  check('S1 候选表 DDL 三列齐备', p.ddlColumns)
  check('S2 旧库迁移三列且幂等', p.migration)
  check('S3 PATCH 契约含可选文字/可信度/判定', p.patchContract)
  check('S4 人工补录只写候选表', p.manualWritesCandidateOnly)
  check('S5 PATCH 无 verdict 时不写 item', p.patchDoesNotWriteItemWithoutVerdict)
  check('S6 daemon 注册补录路由', p.route)
  check('S7 前端 API 契约扩展', p.api)
  check('S8 UI 补录与纠正锚点', p.ui)
  check('S9 规格先行', p.spec)

  const fn = loadCorrection()
  check('P0 纯函数存在', typeof fn === 'function')
  if (typeof fn === 'function') {
    const ok = fn({ text: '  xunse.org ', confidence: 95 })
    check('P1 合法输入裁剪并回显', JSON.stringify(ok) === JSON.stringify({ text: 'xunse.org', confidence: 95 }), JSON.stringify(ok))
    check('P2 空文字拒绝', fn({ text: '   ', confidence: 95 }) === null)
    check('P3 越界/NaN 拒绝', fn({ text: 'x', confidence: 101 }) === null && fn({ text: 'x', confidence: Number.NaN }) === null)
    const strings = fn({ text: ' hddj33.com ', confidence: '88' })
    check('P4 字符串置信度可解析', JSON.stringify(strings) === JSON.stringify({ text: 'hddj33.com', confidence: 88 }), JSON.stringify(strings))
  }

  if (TEETH) {
    const old = {
      schema: src.schema.replace(/source TEXT NOT NULL DEFAULT 'ocr',?\n\s*confidence REAL NOT NULL DEFAULT 0,?\n\s*original_text TEXT,?\n?/, ''),
      routes: src.routes.replace(/pub text: Option<String>,\s*\n\s*pub confidence: Option<f64>,/, '').replace(/pub verdict: Option<i64>/, 'pub verdict: i64'),
      daemon: src.daemon.replace(/\/api\/media\/items\/:id\/watermark\/candidates\/manual[\s\S]{0,200}/, ''),
      api: src.api.replace(/export async function addManualWatermarkCandidate[\s\S]*?\n\}/, '').replace(/export async function correctWatermarkCandidate[\s\S]*?\n\}/, ''),
      ui: src.ui.replace(/data-testid="watermark-manual-text"/g, '').replace(/data-testid="watermark-candidate-correct"/g, ''),
      spec: src.spec.replace(/## 10\. 人工补录与纠正[\s\S]*$/, ''),
    }
    const q = predicates(old)
    check('T1 装回旧契约后静态判据必红',
      !q.ddlColumns && !q.patchContract && !q.route && !q.api && !q.ui && !q.spec,
      JSON.stringify(q))
    check('T2 未突变源码九项判据复绿', Object.values(p).every(Boolean), JSON.stringify(p))
  }
  return p
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' },
    })
    // 非 video：pendingMediaFocus 消费分支直接落到 ItemDetailDialog，
    // 不会进入 openSeries / resolveUnfiledSeriesId 的剧集兜底。
    const item = {
      id: 777001, source: 'tg', ref: '777001:1', kind: 'file',
      title: 'BUG1377 水印纠正样本', sourceTitle: '', description: '', contentType: 'main',
      hasWatermark: true, watermarkVerdict: 0, tags: [], addedAt: 1765000000,
    }
    const candidate = {
      id: 991, itemId: item.id, text: 'xuns e.org', bboxX: 0, bboxY: 0, bboxW: 0, bboxH: 0,
      firstT: 0, lastT: 0, spanSec: 0, coverage: 0, frameIndices: [], verdict: 0,
      blacklisted: false, matchedText: null, listState: 'new', createdAt: 1765000000,
      source: 'ocr', confidence: 0, originalText: null,
    }
    window.__bug1377 = { calls: [], candidates: [candidate], blacklist: [], verdict: 0 }
    const fold = (s) => String(s || '').trim().toLowerCase()
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = ((init && init.method) || 'GET').toUpperCase()
      const body = init && init.body ? JSON.parse(init.body) : null
      window.__bug1377.calls.push({ url, method, body })
      if (/\/api\/media\/items\/777001\/watermark\/candidates\/manual/.test(url)) {
        window.__bug1377.candidates.unshift({
          ...candidate, id: 992, text: body.text, confidence: body.confidence,
          source: 'manual', originalText: null,
        })
        return json({ ok: true, itemId: item.id, candidateId: 992, itemVerdictWritten: false })
      }
      if (/\/api\/media\/items\/777001\/watermark\/candidates\/991/.test(url) && method === 'PATCH') {
        const c = window.__bug1377.candidates.find((x) => x.id === 991)
        if (c) {
          c.originalText = c.originalText ?? c.text
          c.text = body.text ?? c.text
          c.confidence = body.confidence ?? c.confidence
          c.source = 'manual'
        }
        return json({ ok: true, itemVerdictWritten: body.verdict !== undefined })
      }
      if (/\/api\/media\/items\/777001\/watermark\/candidates/.test(url)) {
        const candidates = window.__bug1377.candidates.map((c) => {
          const hit = window.__bug1377.blacklist.find((b) => fold(b.text) === fold(c.text))
          return hit
            ? { ...c, blacklisted: true, matchedText: hit.text, listState: hit.state }
            : { ...c, blacklisted: false, matchedText: null, listState: 'new' }
        })
        return json({ ok: true, itemId: item.id, candidates })
      }
      if (/\/api\/media\/items\?/.test(url) && method === 'GET') {
        return json({ items: [item], total: 1 })
      }
      if (/\/api\/media\/items\/by-ref\?/.test(url) && method === 'GET') {
        return json({ id: item.id })
      }
      if (/\/api\/media\/watermark-blacklist$/.test(url) && method === 'GET') {
        return json({ items: window.__bug1377.blacklist })
      }
      if (/\/api\/media\/watermark-blacklist$/.test(url) && method === 'POST') {
        const id = window.__bug1377.blacklist.length + 1
        window.__bug1377.blacklist.push({
          id, text: body.text, state: body.state || 'black', createdAt: 1765000000,
        })
        return json({ id })
      }
      if (/\/api\/media\/items\/777001$/.test(url) && method === 'GET') return json(item)
      return native(input, init)
    }
  })
}

async function liveChecks() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await installStub(page)
    // 真入口：先挂载媒体库面板，再用应用级焦点信号直达该条目的详情框。
    // 不能走 files-chevron → nav-child-cat-video：那是文件域 cat:video，
    // 渲染 FileListView，不会挂载媒体库 MediaCard / ItemDetailDialog。
    await page.waitForFunction(() => !!window.__origStore?.getState?.()?.setPendingMediaFocus, { timeout: 20000 })
    // 当前侧栏把媒体库入口标成 nav-series（正文可见「媒体库」）；
    // 旧判据里的 nav-media 是历史锚点，已不存在。
    const navClicked = await page.evaluate(() => {
      const button = document.querySelector('[data-testid="nav-series"]')
      button?.click()
      return !!button
    })
    if (!navClicked) throw new Error('nav-series not found')
    await sleep(300)
    const focused = await page.evaluate(() => {
      const setFocus = window.__origStore.getState().setPendingMediaFocus
      if (typeof setFocus !== 'function') return false
      setFocus('tg:777001:1')
      return true
    })
    if (!focused) throw new Error('setPendingMediaFocus not available')
    if (process.env.BUG1377_DEBUG) {
      const state = await page.evaluate(() => ({
        urls: (window.__bug1377?.calls || []).map((c) => c.url).filter((u) => u.includes('/api/media/items')).slice(-12),
        detail: !!document.querySelector('[data-testid="item-detail-dialog"]'),
        body: (document.body.innerText || '').slice(0, 400),
      }))
      console.log('DEBUG', JSON.stringify(state))
    }
    await page.waitForFunction(() => !!document.querySelector('[data-testid="item-detail-dialog"]'), { timeout: 20000 })
    const opened = await page.evaluate(() => {
      const edit = document.querySelector('[data-testid="item-detail-edit"]')
      edit?.click()
      return !!edit
    })
    if (!opened) throw new Error('item-detail-edit not found')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="watermark-candidates-panel"]'), { timeout: 20000 })

    const before = await page.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="watermark-candidate-row"]').length,
      verdict: window.__bug1377.verdict,
    }))
    check('R0 候选区已打开', before.rows > 0, JSON.stringify(before))

    await page.evaluate(() => {
      const set = (testid, value) => {
        const el = document.querySelector(`[data-testid="${testid}"]`)
        if (!el) return
        const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      set('watermark-manual-text', 'xunse.org')
      set('watermark-manual-confidence', '95')
    })
    await page.evaluate(() => document.querySelector('[data-testid="watermark-manual-add"]')?.click())
    await page.waitForFunction(() => !!Array.from(document.querySelectorAll('[data-testid="watermark-candidate-row"]'))
      .find((r) => r.textContent?.includes('xunse.org')), { timeout: 10000 })
    const added = await page.evaluate(() => ({
      text: Array.from(document.querySelectorAll('[data-testid="watermark-candidate-row"]'))
        .find((r) => r.textContent?.includes('xunse.org'))?.textContent || '',
      post: window.__bug1377.calls.filter((c) => c.method === 'POST' && c.url.includes('/watermark/candidates/manual')),
      verdict: window.__bug1377.verdict,
    }))
    check('R1 补录 xunse.org 可见且不写 item verdict',
      added.text.includes('95%') && added.post.length === 1 && added.verdict === 0, JSON.stringify(added))

    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('[data-testid="watermark-candidate-row"]'))
        .find((r) => r.textContent?.includes('xuns e.org'))
      row?.querySelector('[data-testid="watermark-candidate-correct"]')?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="watermark-candidate-correct-text"]'), { timeout: 10000 })
    await page.evaluate(() => {
      const set = (testid, value) => {
        const el = document.querySelector(`[data-testid="${testid}"]`)
        const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      set('watermark-candidate-correct-text', 'xunse.org')
      set('watermark-candidate-correct-confidence', '90')
    })
    await page.evaluate(() => document.querySelector('[data-testid="watermark-candidate-correct-save"]')?.click())
    await page.waitForFunction(() => window.__bug1377.calls.some((c) => c.method === 'PATCH' && c.body?.text), { timeout: 10000 })
    // PATCH 已发出只证明请求到达；还要等后端回包 + loadCandidates() 重渲染完成。
    await page.waitForFunction(() => !!document.querySelector('[data-testid="watermark-candidate-original"]'), { timeout: 10000 })
    const corrected = await page.evaluate(() => ({
      calls: window.__bug1377.calls.filter((c) => c.method === 'PATCH' && c.body?.text),
      original: Array.from(document.querySelectorAll('[data-testid="watermark-candidate-original"]')).map((e) => e.textContent || ''),
      verdict: window.__bug1377.verdict,
    }))
    check('R2 纠正文字与可信度保留原识别',
      corrected.calls.length === 1 && corrected.calls[0].body.confidence === 90 &&
      corrected.original.some((x) => x.includes('xuns e.org')) && corrected.verdict === 0,
      JSON.stringify(corrected))

    // C5/C7：补录后的文字登记黑名单，候选命中即时刷新；名单写入不得代写 item verdict。
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="watermark-blacklist-input"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set
        setter.call(input, 'xunse.org')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      document.querySelector('[data-testid="watermark-blacklist-add"]')?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="watermark-candidate-blacklist-hit"]'), { timeout: 10000 })
    const blacklisted = await page.evaluate(() => ({
      hitRows: Array.from(document.querySelectorAll('[data-testid="watermark-candidate-row"]'))
        .filter((r) => r.textContent?.includes('xunse.org') && r.querySelector('[data-testid="watermark-candidate-blacklist-hit"]')).length,
      posts: window.__bug1377.calls.filter((c) => c.method === 'POST' && c.url.includes('/api/media/watermark-blacklist')),
      verdict: window.__bug1377.verdict,
    }))
    check('R3 补录文字登记黑名单后候选即时命中且不写 verdict',
      blacklisted.hitRows >= 1 && blacklisted.posts.length === 1 &&
      blacklisted.posts[0].body.text === 'xunse.org' && blacklisted.verdict === 0,
      JSON.stringify(blacklisted))

    await page.screenshot(path.join(OUT, 'manual-correction.png'))
  } finally {
    await browser.close()
  }
}

function main() {
  staticChecks()
  if (LIVE) {
    liveChecks().catch((e) => { fail += 1; console.error('FAIL live error', e) }).finally(() => {
      console.log(`RESULT ${pass}/${pass + fail}`)
      if (fail) process.exitCode = 1
    })
    return
  }
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main()
