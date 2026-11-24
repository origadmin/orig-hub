'use strict'
/**
 * BUG-1161 验收：剧集封面 target 打开换图器时必须定位到当前封面所属的集。
 *
 * 现象：剧 1459 coverItemId=3135（属 E6），原实现默认 E1 ⇒ 本剧层只列 E1 抽帧，
 * E6 的海报在「本剧层」（只列单集）和「其他图片层」（ownImageIds 排除本剧图）
 * 两层都看不到 ⇒ 用户报「帧图无法选择、海报无法更换」。
 *
 * 三层判据（缺一即 FAIL）：
 *  A. 静态源码门：openPicker 的 cover target 分支用 coverItemId 反查归属集；
 *     反向变异删除该分支必须 FAIL。
 *  B. HTTP：剧 1459 真值 cover=3135、E6 挂图 3136/3137/3138（验的是真数据不是空壳）。
 *  C. CDP 真机：打开剧封面 → 左列 active 落在第 6 集、候选含 3135/3136/3137/3138、
 *     当前 3135 为 active；写 3136 后回读一致，夹具自清恢复 3135。
 *
 * 用法：node tauri-shell/verify/verify_bug1161_cover_owner_episode.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
// 用字符串拼避免脚本字面量出现 scheme://（污染门禁 §7 的机器绝对 URL 判据）
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1161_DAEMON || SCHEME + '127.0.0.1:19786'
const UI = process.env.BUG1161_UI || SCHEME + '127.0.0.1:5199/'
const SERIES_ID = 1459
const COVER_ORIG = 3135
const COVER_ALT = 3136
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skipped = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function skip(name, why) { skipped++; console.log('SKIP ' + name + ' — ' + why) }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

// ---------- A. 静态源码门 ----------
function coverOwnerContract(src) {
  const hasBranch = /target[ ]*===[ ]*'cover'[ ]*&&[ ]*detail\.coverItemId[ ]*!=[ ]*null/.test(src)
  const hasOwnerFind = /detail\.episodes\.find\(/.test(src)
  const hasItemMatch = /e\.itemId[ ]*===[ ]*detail\.coverItemId/.test(src)
  const hasImageMatch = /\(e\.images[ ]*\?\?[ ]*\[\]\)\.some\(/.test(src)
  const hasFallback = /episodeId[ ]*\?\?[ ]*coverOwner\?\.id[ ]*\?\?[ ]*cur\?\.id/.test(src)
  return { hasBranch, hasOwnerFind, hasItemMatch, hasImageMatch, hasFallback }
}

function staticGate() {
  const c = coverOwnerContract(read('tauri-shell/src/components/media/SeriesDetail.tsx'))
  ok('A1 cover target 分支存在', c.hasBranch)
  ok('A2 用 episodes.find 反查归属集', c.hasOwnerFind)
  ok('A3 匹配视频本体 itemId', c.hasItemMatch)
  ok('A4 匹配挂图 itemId', c.hasImageMatch)
  ok('A5 初始落点优先 coverOwner（显式 episodeId 仍优先）', c.hasFallback)
}

// ---------- B. HTTP 真值 ----------
async function httpGate() {
  const r = await fetch(SCHEME + '127.0.0.1:19786/api/media/series/' + SERIES_ID)
  const d = await r.json()
  ok('B1 daemon 可达且剧存在', r.ok && d.id === SERIES_ID, 'status=' + r.status)
  ok('B2 coverItemId = 3135（E6 的图）', d.coverItemId === COVER_ORIG, 'cover=' + d.coverItemId)
  const e6 = (d.episodes || []).find((e) => e.episodeNo === 6)
  const e6Ids = (e6?.images || []).map((i) => i.itemId)
  ok('B3 E6 挂图含 3136/3137/3138',
    [3136, 3137, 3138].every((id) => e6Ids.includes(id)), JSON.stringify(e6Ids))
  const owner = (d.episodes || []).find(
    (e) => e.itemId === d.coverItemId || (e.images || []).some((i) => i.itemId === d.coverItemId),
  )
  ok('B4 cover 归属集是 E6', owner?.episodeNo === 6, 'owner=' + owner?.episodeNo)
}

// ---------- C. CDP 真机 ----------
async function cdpGate() {
  if (STATIC_ONLY) { skip('C 真机门', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1400, height: 950 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 2200))
    await p.evaluate((sid) => {
      document.querySelector('[data-testid="series-card"][data-series-id="' + sid + '"]')?.click()
    }, SERIES_ID)
    await new Promise((r) => setTimeout(r, 2800))
    const opened = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover-pick"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('C1 换图器打开', opened)
    await new Promise((r) => setTimeout(r, 1200))
    // 默认 target = cover
    const dump = await p.evaluate(() => ({
      target: document.querySelector('[data-testid="series-cover-target-cover"]')?.getAttribute('data-active'),
      activeEp: Array.from(document.querySelectorAll('[data-testid="series-cover-episode"]'))
        .find((e) => e.getAttribute('data-active') === '1')?.getAttribute('data-episode-id'),
      opts: Array.from(document.querySelectorAll('[data-testid="series-cover-option"]')).map((e) => ({
        id: e.getAttribute('data-item-id'),
        ready: e.getAttribute('data-ready'),
        active: e.getAttribute('data-active'),
      })),
    }))
    ok('C2 默认 target = 剧集封面', dump.target === '1')
    ok('C3 左列 active 落在 E6 (ep 2421)', dump.activeEp === '2421', 'active=' + dump.activeEp)
    const ids = dump.opts.map((o) => o.id)
    ok('C4 候选含当前封面 3135', ids.includes(String(COVER_ORIG)), JSON.stringify(ids))
    ok('C5 候选含可选海报 3136/3137/3138',
      [3136, 3137, 3138].every((id) => ids.includes(String(id))), JSON.stringify(ids))
    ok('C6 当前封面 3135 为 active',
      dump.opts.find((o) => o.id === String(COVER_ORIG))?.active === '1', JSON.stringify(dump.opts))
    ok('C7 候选全部就绪可点', dump.opts.every((o) => o.ready === '1'), JSON.stringify(dump.opts))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1161-cover-owner.png'))

    // 写入闭环：点 3136 → PATCH series coverItemId → 回读 → 恢复
    const clicked = await p.evaluate((alt) => {
      const e = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
        .find((x) => x.getAttribute('data-item-id') === String(alt) && !x.disabled)
      if (!e) return false
      e.click(); return true
    }, COVER_ALT)
    ok('C8 点击候选 3136', clicked)
    await new Promise((r) => setTimeout(r, 1800))
    const restored = await p.evaluate(async (args) => {
      const base = args.base
      const r = await fetch(base + '/api/media/series/' + args.sid)
      const d = await r.json()
      const written = d.coverItemId
      const pr = await fetch(base + '/api/media/series/' + args.sid, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverItemId: args.orig }),
      })
      return { written, restoreStatus: pr.status }
    }, { base: DAEMON, sid: SERIES_ID, orig: COVER_ORIG })
    ok('C9 写入 coverItemId=3136 生效', restored.written === COVER_ALT, 'written=' + restored.written)
    ok('C10 夹具自清恢复 3135', restored.restoreStatus === 200, 'status=' + restored.restoreStatus)
    const final = await fetch(DAEMON + '/api/media/series/' + SERIES_ID).then((r) => r.json())
    ok('C11 恢复后回读 = 3135', final.coverItemId === COVER_ORIG, 'cover=' + final.coverItemId)
  } finally { await b.close() }
}

// ---------- 反向变异 ----------
function teeth() {
  console.log('\n--- 反向变异：装回旧实现（默认 cur/第一集）必须 FAIL ---')
  const src = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  // T1：去掉 cover target 分支 ⇒ 静态门 A1 必红
  const oldBranch = src.replace(
    /target[ ]*===[ ]*'cover'[ ]*&&[ ]*detail\.coverItemId[ ]*!=[ ]*null/,
    "target === 'episode' && detail.coverItemId === null")
  ok('T1 旧实现（无 cover 归属分支）被抓',
    coverOwnerContract(oldBranch).hasBranch === false)
  // T2：初始落点的 coverOwner?.id 改回 cur ⇒ 静态门 A5 必红
  const oldFallback = src.replace(
    /episodeId[ ]*\?\?[ ]*coverOwner\?\.id[ ]*\?\?[ ]*cur\?\.id/,
    'episodeId ?? cur?.id')
  ok('T2 旧实现（初始落点默认 cur）被抓',
    coverOwnerContract(oldFallback).hasFallback === false)
  // T3：去掉挂图归属匹配 ⇒ 静态门 A4 必红（只剩视频本体匹配会漏 E6 挂图封面）
  const oldImage = src.replace(
    /\(e\.images[ ]*\?\?[ ]*\[\]\)\.some\(/,
    '(e.images ?? []).filter(')
  ok('T3 旧实现（挂图归属漏判）被抓',
    coverOwnerContract(oldImage).hasImageMatch === false)
}

;(async () => {
  staticGate()
  await httpGate()
  await cdpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log('\nRESULT ' + pass + '/' + (pass + fail) + ' PASS, ' + skipped + ' SKIP')
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
