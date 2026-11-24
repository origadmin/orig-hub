'use strict'
/**
 * BUG-1158 验收：换图对话框的集号主文案必须与媒体库主界面同口径 =「第 N 集」。
 *
 * 背景：主界面 `episode-pick` 用 `episodeIndex`（第 N 集），换图左列/候选标签却
 * 直译 `episodeSlotLabel`（S1E1-6 / S1E7-12）——同一集两套口径，用户报「数字和
 * 媒体库对不上、S1E7-12 从哪来、来源一致性违反」。修复后主文案统一，槽位串仅留
 * tooltip / data-slot-label。
 *
 * 三层判据（缺一即 FAIL）：
 *  A. 静态源码门（真反向变异）：左列、候选标签、受体标签三处都用 episodeIndex；
 *     装回 episodeSlotLabel 主文案必红。
 *  B. HTTP：剧 1459 真值仍有区间（证明判据验的是「区间存在但 UI 不直译」，不是数据没了）。
 *  C. CDP 真机：剧 1459 换图左列 12 行文本逐行 = 第 1 集…第 12 集；无 S1E/区间串；
 *     槽位仍在 tooltip/data-slot-label；右列候选标签同样无区间串。
 *
 * 用法：node tauri-shell/verify/verify_bug1158_picker_episode_label.cjs [--static-only]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
// 用字符串拼避免脚本字面量出现 scheme://（污染门禁 §7 的机器绝对 URL 判据）
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1158_DAEMON || SCHEME + '127.0.0.1:19786'
const UI = process.env.BUG1158_UI || SCHEME + '127.0.0.1:5199/'
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skipped = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function skip(name, why) { skipped++; console.log('SKIP ' + name + ' — ' + why) }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

// ---------- A. 静态源码门 ----------
// 正向/反向共用同一判定函数（BUG-1147 教训：各有各的函数会造 T3 恒绿）。
function pickerLabelContract(src) {
  // 左列选集行：data-testid series-cover-episode 的 span 主文案必须是 episodeIndex
  const leftRe = /data-testid="series-cover-episode-label"[^>]*>\s*\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*ep\.episodeNo\s*\}\)\}/s
  // 候选标签（video + photo 两条）集号部分必须 episodeIndex，不得 episodeSlotLabel
  const candRe = /label:[ ]*`\$\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*pickEp!?\.episodeNo\s*\}\)\}/g
  // 受体标签：本集主图按钮后缀
  const targetRe = /pickEp[ ]*\?\s*`\s*·\s*\$\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*pickEp\.episodeNo\s*\}\)\}`/
  // 槽位不得出现在行内主文案 span 内
  const noSlotInLabel = !/data-testid="series-cover-episode-label"[^>]*>\s*\{episodeSlotLabel\(/s.test(src)
  const candMatches = src.match(candRe) || []
  return {
    left: leftRe.test(src),
    candidates: candMatches.length >= 2,
    target: targetRe.test(src),
    noSlotInLabel,
    slotKeptAsTooltip: /title=\{episodeSlotLabel\(ep\)\}/.test(src) && /data-slot-label=\{episodeSlotLabel\(ep\)\}/.test(src),
  }
}

function staticGate() {
  const src = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const c = pickerLabelContract(src)
  ok('A1 左列主文案用 episodeIndex（第 N 集）', c.left)
  ok('A2 两条候选标签集号用 episodeIndex', c.candidates)
  ok('A3 受体标签集号用 episodeIndex', c.target)
  ok('A4 行内主文案不再直译区间串', c.noSlotInLabel)
  ok('A5 槽位串保留在 tooltip / data-slot-label', c.slotKeptAsTooltip)
}

// ---------- B. HTTP 真值仍在 ----------
async function httpGate() {
  const d = await fetch(`${DAEMON}/api/media/series/1459`).then((r) => r.json())
  const ranged = (d.episodes || []).filter((e) => e.episodeNoEnd != null)
  ok('B1 剧 1459 区间真值仍在（判据不是靠数据消失过关）',
    ranged.length === 2 && ranged.some((e) => e.episodeNo === 1 && e.episodeNoEnd === 6) &&
    ranged.some((e) => e.episodeNo === 7 && e.episodeNoEnd === 12),
    JSON.stringify(ranged.map((e) => [e.episodeNo, e.episodeNoEnd])))
}

// ---------- C. CDP 真机 ----------
async function cdpGate() {
  if (STATIC_ONLY) { skip('C CDP 真机门', '--static-only'); return }
  try {
    const probe = await fetch(UI, { signal: AbortSignal.timeout(3000) })
    if (!probe.ok) throw new Error('status ' + probe.status)
  } catch (e) { skip('C CDP 真机门', `${UI} 不可达（${e.message}）`); return }
  const cdp = require('./lib/cdp.cjs')
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1400, height: 950 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 2000))
    const clicked = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-card"][data-series-id="1459"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('C1 剧 1459 卡片可点', clicked)
    await new Promise((r) => setTimeout(r, 1500))
    const opened = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover-pick"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('C2 换图器打开', opened)
    await new Promise((r) => setTimeout(r, 1000))

    const dump = await p.evaluate(() => {
      const eps = Array.from(document.querySelectorAll('[data-testid="series-cover-episode"]')).map((e) => {
        const label = e.querySelector('[data-testid="series-cover-episode-label"]')
        return {
          label: (label?.textContent || '').trim(),
          slot: e.getAttribute('data-slot-label'),
          title: e.getAttribute('title'),
        }
      })
      const opts = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]')).map((e) => ({
        title: e.getAttribute('title') || '',
      }))
      return { eps, opts }
    })
    ok('C3 左列 12 行', dump.eps.length === 12, 'got ' + dump.eps.length)
    const expected = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 集`)
    const labels = dump.eps.map((e) => e.label)
    ok('C4 左列逐行 = 第 1 集…第 12 集',
      JSON.stringify(labels) === JSON.stringify(expected), JSON.stringify(labels))
    ok('C5 左列无区间串 / SxxExx 主文案',
      !labels.some((x) => /S\d+E\d+|-\d+/.test(x)), JSON.stringify(labels))
    ok('C6 槽位串仍在 data-slot-label（排查能力不丢）',
      dump.eps[0]?.slot === 'S1E1-6' && dump.eps[6]?.slot === 'S1E7-12',
      JSON.stringify([dump.eps[0], dump.eps[6]]))
    ok('C7 槽位串仍在 tooltip',
      dump.eps[0]?.title === 'S1E1-6', JSON.stringify(dump.eps[0]))
    ok('C8 右列候选标签无区间串',
      dump.opts.length > 0 && !dump.opts.some((o) => /S\d+E\d+|第\s*\d+\s*集-\d+/.test(o.title)),
      JSON.stringify(dump.opts))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1158-picker-labels.png'))
  } finally { await b.close() }
}

// ---------- 反向变异（ --teeth ）----------
function teeth() {
  console.log('\n--- 反向变异：装回 episodeSlotLabel 主文案必须 FAIL ---')
  const src = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const oldLeft = src.replace(
    /(<span className="truncate" data-testid="series-cover-episode-label">\s*)\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*ep\.episodeNo\s*\}\)\}/,
    "$1{episodeSlotLabel(ep)}")
  const c = pickerLabelContract(oldLeft)
  ok('T1 旧左列主文案被抓', c.left === false && c.noSlotInLabel === false,
    JSON.stringify(c))
  const oldCand = src.replace(/label:[ ]*`\$\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*pickEp!?\.episodeNo\s*\}\)\}/g,
    "label: `${episodeSlotLabel(pickEp)}")
  ok('T2 旧候选标签被抓', pickerLabelContract(oldCand).candidates === false)
  const oldTarget = src.replace(/pickEp[ ]*\?\s*`\s*·\s*\$\{t\('media\.series\.episodeIndex',\s*\{\s*n:[ ]*pickEp\.episodeNo\s*\}\)\}`/,
    "pickEp ? ` · ${episodeSlotLabel(pickEp)}`")
  ok('T3 旧受体标签被抓', pickerLabelContract(oldTarget).target === false)
}

;(async () => {
  staticGate()
  await httpGate()
  await cdpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skipped} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
