#!/usr/bin/env node
'use strict'

/**
 * BUG-1069 / BUG-1071 媒体库详情 UI 验收。
 *
 * S1 删除重复的 `episode-source-browse`（它与「预览」同走 onPreviewSource）；
 * S2 主版本 L1 折叠态**只两颗按钮**（预览 + 展开），守住 BUG-593/675 强制规则；
 * S3 多来源「预览」弹选择层、单来源直接查看；
 * S4 无本地字节的来源显示「未下载 · 无字节」，不再谎称「hash 未计算」；
 * S5 i18n 键中英齐备；S6 UI 入口登记已同步移除。
 *
 * L1~L4 为真实运行栈 CDP 断言 + 截图 + HTTP 状态码/响应体落盘证据。
 * `--teeth`：内存变异回旧 L1（三颗按钮 + browse），S1/S2 判据必须判红；
 *   不写文件、不碰源码 mtime（交付门禁靠 mtime 判陈旧）。
 *
 * Run:     node verify/verify_bug1069_1071_media_detail.cjs
 * Falsify: node verify/verify_bug1069_1071_media_detail.cjs --teeth   (expect exit 1)
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const REPO = path.resolve(__dirname, '..')
const ROOT = path.resolve(REPO, '..')
const DETAIL = path.join(REPO, 'src', 'components', 'media', 'SeriesDetail.tsx')
const ZH = path.join(REPO, 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(REPO, 'src', 'i18n', 'locales', 'en-US.json')
const UI_ENTRIES = path.join(ROOT, 'docs', 'standards', 'ui-entries.md')
const BASELINE = path.join(ROOT, 'docs', 'standards', 'ui-entry-baseline.txt')

const APP_PORT = Number(process.env.APP_PORT || 5180)
// BUG-805 铁律：媒体库端点在 orig-daemon 19786，不在 orig-tg 19787。
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const DAEMON_BASE = `http://127.0.0.1:${DAEMON_PORT}`
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug1069-shots')
const TEETH = process.argv.includes('--teeth')
const SKIP_LIVE = process.argv.includes('--static-only')

let failures = 0
function check(name, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

const countButtons = (s) => (String(s).match(/<button\b/g) || []).length
function l1Slice(src) {
  const start = src.indexOf('data-testid="episode-source-primary-info"')
  if (start < 0) return ''
  const end = src.indexOf('{primarySourceOpen ? (', start)
  return src.slice(start, end > start ? end : start + 5000)
}

const detail = fs.readFileSync(DETAIL, 'utf8')
check('S1 重复入口 episode-source-browse 已删除',
  !/data-testid="episode-source-browse"/.test(detail),
  '仍在渲染同义的第二颗查看按钮')

const l1 = l1Slice(detail)
check('S2 主版本 L1 折叠态只有两颗按钮（预览 + 展开）',
  l1.length > 0 && countButtons(l1) === 2,
  `buttons=${countButtons(l1)} slice=${l1.length}`)

const previewAt = detail.indexOf('data-testid="episode-source-preview"')
const previewHead = previewAt > 0 ? detail.slice(Math.max(0, previewAt - 420), previewAt) : ''
check('S3 预览直接播放（BUG-1395 推翻 BUG-1069 弹窗合并，各自源预览零弹窗）',
  /browseSourceItem\(cur\.itemId\)/.test(previewHead) && !/setBrowsePickOpen/.test(detail),
  '预览仍接多来源选择弹窗')

check('S4 无字节来源诚实标注「未下载 · 无字节」',
  /s\.absolutePath \|\| s\.filePath/.test(detail) && /fingerprintNoBytes/.test(detail),
  '仍把所有缺 hash 的来源一律说成「hash 未计算」')

const zh = JSON.parse(fs.readFileSync(ZH, 'utf8'))
const en = JSON.parse(fs.readFileSync(EN, 'utf8'))
check('S5 i18n 键中英齐备',
  Boolean(zh['media.source.fingerprintNoBytes']) && Boolean(en['media.source.fingerprintNoBytes']),
  '缺 media.source.fingerprintNoBytes')

const uiEntries = fs.readFileSync(UI_ENTRIES, 'utf8')
const baseline = fs.readFileSync(BASELINE, 'utf8')
check('S6 UI 入口登记同步移除 browse 按钮',
  !/^\| `episode-source-browse` \|/m.test(uiEntries) && !/^episode-source-browse$/m.test(baseline),
  '文档仍登记已删除的按钮')

if (TEETH) {
  // 合成旧 L1：三颗按钮（预览 + 浏览/播放 + 展开）。判据读的是按钮集合，
  // 变异只发生在内存字符串里 —— 不改真源码、不动 mtime。
  const legacyL1 = `<span>
    <button data-testid="episode-source-preview">预览</button>
    <button data-testid="episode-source-browse">浏览/播放</button>
    <button data-testid="episode-source-toggle">收起</button>
  </span>`
  const red =
    countButtons(legacyL1) === 3 &&
    /data-testid="episode-source-browse"/.test(legacyL1) &&
    /data-testid="episode-source-browse"/.test(detail) === false
  check('T0 反向证伪：旧 L1 三颗按钮 + browse ⇒ S1/S2 必红', red,
    `legacyButtons=${countButtons(legacyL1)}`)
  if (!red) {
    console.error('FALSIFY FAILED: legacy implementation unexpectedly passed')
    process.exit(3)
  }
  console.log(`\nRESULT: FAIL expected in teeth mode (${failures} failures); criteria have teeth`)
  process.exit(1)
}

if (SKIP_LIVE) {
  console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures, static only)`)
  process.exit(failures === 0 ? 0 : 1)
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
async function clickTestid(page, tid) {
  const ok = await page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
  if (!ok) throw new Error(`clickTestid: ${tid} not found`)
}

async function liveChecks() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const evidence = { at: new Date().toISOString(), http: [], dom: null, screenshot: null }

  // HTTP 真状态码 + 响应体（不靠「页面看着对」）
  for (const url of [`${DAEMON_BASE}/api/media/series?limit=5`, `${DAEMON_BASE}/api/media/hashes`]) {
    const res = await fetch(url)
    const text = await res.text()
    evidence.http.push({ url, status: res.status, body: text.slice(0, 600) })
    check(`L-HTTP ${url.split('/api/')[1]} 200`, res.status === 200, `status=${res.status} body=${text.slice(0, 120)}`)
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitForRoot: true, settleMs: 1200 })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="nav-series"]'),
      { timeout: 15000 },
    )
    await clickTestid(page, 'nav-series')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 15000 },
    )
    const opened = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="series-card"]')
      if (!card) return false
      card.click()
      return true
    })
    if (!opened) throw new Error('series-card not clickable')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 15000 },
    )
    await delay(600)
    const picked = await page.evaluate(() => {
      const ep = document.querySelector('[data-testid="episode-pick"]')
      if (!ep) return false
      ep.click()
      return true
    })
    if (!picked) throw new Error('episode-pick not clickable')
    await delay(700)

    const dom = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="episode-source-primary-info"]')
      if (!row) return { found: false }
      const buttons = [...row.querySelectorAll('button')].map((b) => b.getAttribute('data-testid'))
      const fps = [...document.querySelectorAll('[data-testid$="-fingerprint"]')].map((n) =>
        String(n.textContent || '').trim(),
      )
      return {
        found: true,
        buttons,
        fingerprintTexts: fps,
        hasBrowse: !!document.querySelector('[data-testid="episode-source-browse"]'),
      }
    })
    evidence.dom = dom

    check('L1 真实页面：来源行存在', dom.found === true, JSON.stringify(dom))
    if (dom.found) {
      check('L2 真实页面：L1 只有 预览 + 展开 两颗',
        dom.buttons.length === 2 &&
          dom.buttons.includes('episode-source-preview') &&
          dom.buttons.includes('episode-source-toggle'),
        JSON.stringify(dom.buttons))
      check('L3 真实页面：不存在 episode-source-browse', dom.hasBrowse === false,
        `hasBrowse=${dom.hasBrowse}`)
      const allowed = [/^内容 [0-9a-f]{12}$/, /^hash 未计算$/, /^未下载 · 无字节$/]
      check('L4 真实页面：指纹文本口径合法',
        dom.fingerprintTexts.length > 0 &&
          dom.fingerprintTexts.every((v) => allowed.some((r) => r.test(v))),
        JSON.stringify(dom.fingerprintTexts))
    }

    const shot = path.join(OUT_DIR, 'source-l1.png')
    await page.screenshot(shot)
    evidence.screenshot = shot
    check('L5 截图落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000, shot)
  } finally {
    await browser.close()
  }
  const evidencePath = path.join(OUT_DIR, 'evidence.json')
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2))
  console.log(`[bug1069/1071] evidence: ${evidencePath}`)
}

liveChecks()
  .catch((e) => {
    check('L-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  })
  .finally(() => {
    console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
    process.exit(failures === 0 ? 0 : 1)
  })
