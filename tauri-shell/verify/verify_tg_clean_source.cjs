#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1350 / TG 干净源择优，S1–S4）：
 *   V1 剧集聚合条与 chip 同源 parseEpisodeRange，点 E<n> 与 chip 输入第<n>集结果一致；
 *   V2 同集来源对比区跨 onlyRegistered/onlyMissing 互斥取全集，只读展示证据；
 *   V3 verdict 三档→择优映射：干净 > 未标 > 脏，同档 height 降序，脏版永不淘汰；
 *   V4 五道闸：locked 短路、严格更优才切、事务留痕可撤销、写路径重算、解锁复位；
 *   V5 聚合条紧凑单行、不恢复已 NG 的常驻条；
 *   V6 §6.3 原位清单一个不动（chip / 互斥 / 默认不选 / 修正归属）；
 *   V7 真栈 API 读写回读：verdict/height 由用户写入，机器只据此切主、不写回 verdict。
 *
 * Run: node tauri-shell/verify/verify_tg_clean_source.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const S = {
  FILTER: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  LANDING: read('tauri-shell/src/domains/tg/ingestLanding.ts'),
  SPEC: read('docs/design/specs/feature-tg.md'),
  MEDIA: read('download-engine/crates/orig-media/src/media.rs'),
  ROUTES: read('download-engine/crates/orig-media/src/routes.rs'),
  TRANSCODE: read('download-engine/crates/orig-media/src/transcode.rs'),
}
const section = (src, from, to) => {
  const a = src.indexOf(from)
  if (a < 0) return ''
  const b = src.indexOf(to, a + from.length)
  return b > a ? src.slice(a, b) : src.slice(a)
}
const autoSection = (s = S) => section(s.MEDIA, 'pub async fn auto_pick_primary_on', 'impl Store {')
const switchSection = (s = S) => section(s.MEDIA, 'pub async fn switch_episode_source', '/// 摘除备用源')
const detachSection = (s = S) => section(s.MEDIA, 'pub async fn detach_episode_source', '/// BUG-1087')
const fileSection = (s = S) => section(s.MEDIA, 'pub async fn file_items_into_series', '/// 找出**零认领**')

// V1 聚合条：与 chip 同一集号真源，点 E<n> 进入 episodeChip 并参与 AND 过滤
const v1 = (s = S) => /parseEpisodeRange[\s\S]{0,200}episodeRules/.test(s.FILTER)
  && /function episodeNumbersOfUnit\(/.test(s.FILTER)
  && /const \[episodeChip, setEpisodeChip\] = useState<number \| null>\(null\)/.test(s.FILTER)
  && /data-testid=\{`tg-filter-episode-E\$\{n\}`\}/.test(s.FILTER)
  && /episodeChip === null \|\| episodeNumbersOfUnit\(u, episodeRules\)\.includes\(episodeChip\)/.test(s.FILTER)
  && /function normalizeCnEpisodeText\(/.test(s.LANDING)
  && /normalizeCnEpisodeText\(/.test(s.LANDING.slice(s.LANDING.indexOf('export function parseEpisodeRange')))

// V2 对比区：显式跨互斥取全集；只展示 verdict/分辨率/体积/时长，不写 verdict
const v2 = (s = S) => /const \[compareHits, setCompareHits\]/.test(s.FILTER)
  && /listTgMonitorFilterMessages\(filter\.id,[\s\S]{0,160}onlyRegistered: false/.test(s.FILTER)
  && /data-testid="tg-filter-episode-compare"/.test(s.FILTER)
  && /data-testid="tg-filter-episode-compare-row"/.test(s.FILTER)
  && /const v = watermarkMarkVerdict\(u\)/.test(s.FILTER)
  && /data-verdict=\{v\}/.test(s.FILTER)
  && /compareUnits/.test(s.FILTER)
  && /m\?\.width && m\?\.height/.test(s.FILTER)
  && !/addBlacklist\(/.test(s.FILTER.slice(s.FILTER.indexOf('data-testid="tg-filter-episode-compare"'), s.FILTER.indexOf('data-testid="tg-filter-episode-compare"') + 6000))

// V3 verdict 三档：真源只读 media_item.watermark_verdict；未标独立居中；同档高度降序；
// 脏版只排后，绝不从媒体库删除。
const v3 = (s = S) => {
  const auto = autoSection(s)
  return /pub fn clean_source_tier\(verdict: i64\) -> u8/.test(s.MEDIA)
    && /1 => CLEAN_TIER_CLEAN/.test(s.MEDIA)
    && /2 => CLEAN_TIER_DIRTY/.test(s.MEDIA)
    && /_ => CLEAN_TIER_UNKNOWN/.test(s.MEDIA)
    && /COALESCE\(i\.watermark_verdict, 0\), COALESCE\(i\.height, 0\)/.test(auto)
    && /-c\.height\.max\(0\)/.test(s.MEDIA)
    && /clean_source_strictly_better\(&best, &current\)/.test(auto)
    && /INSERT INTO media_episode_source/.test(auto)
    && !/DELETE FROM media_item/.test(auto)
    && /auto_pick_primary_for_item/.test(s.MEDIA)
}

// V4 五道闸：locked 整体短路、严格更优才切、事务+旧主留备用可撤销、
// 只在写路径重算（挂源 / 标 verdict / 批量归档 / 转码挂回）、摘空源表解锁。
const v4 = (s = S) => {
  const auto = autoSection(s)
  const sw = switchSection(s)
  const detach = detachSection(s)
  const filing = fileSection(s)
  return /if locked == 1/.test(auto)
    && /return Ok\(false\)/.test(auto)
    && /ta < tb \|\| \(ta == tb && a\.height\.max\(0\) > b\.height\.max\(0\)\)/.test(s.MEDIA)
    && /BEGIN IMMEDIATE/.test(auto)
    && /COMMIT/.test(auto)
    && /ROLLBACK/.test(auto)
    && /UPDATE media_episode SET item_id = \?2, primary_locked = 1/.test(sw)
    && /UPDATE media_episode SET primary_locked = 0/.test(detach)
    && /auto_pick_primary\(id\)/.test(s.ROUTES)
    && /auto_pick_primary_for_item\(id\)/.test(s.ROUTES)
    && /auto_pick_primary\(ep_id\)/.test(s.ROUTES)
    && /auto_pick_primary\(ep\)/.test(filing)
    && /auto_pick_primary\(ep\)\.await/.test(s.TRANSCODE)
}

// V5 紧凑单行：横向滚动 + nowrap，禁用 flex-wrap；不得出现已 NG 的旧常驻条 testid
const v5 = (s = S) => /data-testid="tg-filter-episode-bar"/.test(s.FILTER)
  && /overflow-x-auto/.test(s.FILTER)
  && /whitespace-nowrap/.test(s.FILTER)
  && !/tg-filter-precise/.test(s.FILTER)

// V6 原位清单：chip / 两互斥开关 / 默认不选 / 修正归属仍在
const v6 = (s = S) => /containerTestid="tg-filter-chip-bar"/.test(s.FILTER)
  && /data-testid="tg-filter-only-missing"/.test(s.FILTER)
  && /data-testid="tg-filter-only-registered"/.test(s.FILTER)
  && /setSelected\(new Set\(\)\)/.test(s.FILTER)
  && /reingestTestId="tg-filter-reingest"/.test(s.FILTER)
  && /## 9\.10/.test(s.SPEC)

const CHECKS = [['V1 剧集聚合条与 chip 同源（含中文集号）', v1],
  ['V2 同集对比区跨互斥取全集且只读', v2],
  ['V3 verdict 三档与脏版永不淘汰', v3],
  ['V4 选主五道闸与写路径接入', v4],
  ['V5 聚合条紧凑单行、旧常驻条未复活', v5],
  ['V6 原位清单零改动', v6]]
for (const [name, fn] of CHECKS) ok(name, fn())

if (process.argv.includes('--teeth')) {
  const mutant = (key, from, to, check, label) => {
    const next = { ...S, [key]: S[key].replace(from, to) }
    ok(`牙齿 ${label}`, next[key] !== S[key] && !check(next), '改坏未让判据变红')
  }
  mutant('FILTER', /const \[episodeChip, setEpisodeChip\] = useState<number \| null>\(null\)/,
    'const [episodeChip, setEpisodeChip] = useState<number | null>(6)', v1, 'V1 默认锁死 E6')
  mutant('FILTER', /episodeChip === null \|\| episodeNumbersOfUnit\(u, episodeRules\)\.includes\(episodeChip\)/,
    'true', v1, 'V1 聚合条不参与过滤')
  mutant('LANDING', /function normalizeCnEpisodeText\(/, 'function oldCnEpisodeText(', v1, 'V1 中文集号归一被删')
  mutant('FILTER', /onlyRegistered: false/, 'onlyRegistered: true', v2, 'V2 对比沿用互斥开关')
  mutant('FILTER', /data-testid="tg-filter-episode-compare"/, 'data-testid="gone"', v2, 'V2 对比区消失')
  mutant('FILTER', /overflow-x-auto/, 'flex-wrap', v5, 'V5 聚合条换行')
  mutant('FILTER', /containerTestid="tg-filter-chip-bar"/, 'containerTestid="gone"', v6, 'V6 chip 被移除')
  mutant('MEDIA', /_ => CLEAN_TIER_UNKNOWN/, '_ => CLEAN_TIER_CLEAN', v3, 'V3 未标当干净')
  mutant('MEDIA', /-c\.height\.max\(0\)/, 'c.height.max(0)', v3, 'V3 同档高度升序')
  mutant('MEDIA', /if locked == 1/, 'if locked == 0', v4, 'V4 locked 短路反向')
  mutant('MEDIA',
    /ta < tb \|\| \(ta == tb && a\.height\.max\(0\) > b\.height\.max\(0\)\)/,
    'ta < tb', v4, 'V4 同档高度不参与')
  mutant('MEDIA', /UPDATE media_episode SET item_id = \?2, primary_locked = 1/,
    'UPDATE media_episode SET item_id = ?2', v4, 'V4 人工切主不落锁')
  mutant('ROUTES', /auto_pick_primary\(id\)/, 'auto_pick_primary(-id)', v4, 'V4 挂源写路径不重算')
  mutant('ROUTES', /auto_pick_primary_for_item\(id\)/, 'auto_pick_primary_for_item(-id)',
    v4, 'V4 标记写路径不重算')
  mutant('MEDIA', /for ep in touched \{\s*let _ = self\.auto_pick_primary\(ep\)\.await\?;\s*\}/,
    `for ep in touched {
            let _ = self.auto_pick_primary(-ep).await?;
        }`, v4, 'V4 批量归档不重算')
}

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

async function liveGates() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      for (const r of rows) {
        const c = r.querySelector('[data-testid="tg-filter-hits-count"]')
        if (!((Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0) > 0)) continue
        const b = r.querySelector('button')
        if (!b) continue
        b.click()
        await new Promise((z) => setTimeout(z, 1500))
        if (document.querySelector('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')) return true
      }
      return false
    })
    if (!picked) { ok('L5 真栈命中夹具', false, 'dev 栈没有可用命中规则'); return }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-episode-bar"]'),
      { timeout: 30000 },
    )
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-episode-bar"]')
      const btns = [...el.querySelectorAll('[data-testid^="tg-filter-episode-E"]')]
      const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top))
      return { count: btns.length, height: Math.round(el.getBoundingClientRect().height),
        tops: [...new Set(tops)] }
    })
    ok('L5a 剧集聚合条单行紧凑', bar.count > 0 && bar.height <= 60 && bar.tops.length <= 1,
      JSON.stringify(bar))
    const n = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid^="tg-filter-episode-E"]')]
      const best = rows.map((b) => ({ b, n: Number((b.innerText.match(/\((\d+)\)/) || [])[1] || 0) }))
        .sort((a, b) => b.n - a.n)[0]
      if (!best) return null
      best.b.click()
      return Number((best.b.getAttribute('data-testid') || '').replace(/\D/g, ''))
    })
    if (!n) { ok('L5b 可点集号', false, '聚合条没有可点集号'); return }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-episode-compare"]'),
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"]').length > 0,
      { timeout: 30000 },
    ).catch(() => {})
    const compare = await page.evaluate(() => ({
      active: document.querySelector('[data-testid^="tg-filter-episode-E"][data-active="1"]')?.getAttribute('data-testid'),
      rows: [...document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"]')]
        .map((r) => ({ key: r.getAttribute('data-unit-key'), verdict: r.getAttribute('data-verdict') })),
      captions: [...document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"] span[title]')]
        .map((s) => s.getAttribute('title') || '').filter(Boolean),
    }))
    ok('L5b 同集对比区呈现全集来源与 verdict',
      compare.active === `tg-filter-episode-E${n}` && compare.rows.length > 0
        && compare.rows.every((r) => ['0', '1', '2'].includes(r.verdict)),
      JSON.stringify({ n, active: compare.active, rows: compare.rows.length }))

    // 静态 V1 已钉死「与 chip 同一 parseEpisodeRange 真源」；真栈这里核对聚合计数、
    // 可见单元与跨互斥对比区三者同源，避免日历式 caption 让 chip 文本对照变成假红。
    const byEpisode = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')]
        .map((r) => r.getAttribute('data-unit-key')).sort())
    const barCount = await page.evaluate((num) => {
      const b = document.querySelector(`[data-testid="tg-filter-episode-E${num}"]`)
      return Number(((b ? b.innerText : '').match(/\((\d+)\)/) || [])[1] || 0)
    }, n)
    const compareKeys = compare.rows.map((r) => r.key)
    ok('L5c 聚合计数 = 可见单元 ⊆ 跨互斥对比全集', byEpisode.length > 0
      && barCount === byEpisode.length
      && byEpisode.every((k) => compareKeys.includes(k)),
      JSON.stringify({ n, barCount, visible: byEpisode.length, compare: compareKeys.length }))

    const inPlace = await page.evaluate(() => ({
      chip: !!document.querySelector('[data-testid="tg-filter-chip-bar"]'),
      missing: !!document.querySelector('[data-testid="tg-filter-only-missing"]'),
      registered: !!document.querySelector('[data-testid="tg-filter-only-registered"]'),
    }))
    ok('L5d chip 与互斥开关原位保留', inPlace.chip && inPlace.missing && inPlace.registered,
      JSON.stringify(inPlace))

    // V7 真栈读写回读：用 API 造一集两源，用户写 verdict/height，机器只据它切主，
    // 不把 verdict 写回去；人工切主短路自动选主；摘空备用源收敛。
    const daemonBase = process.env.DAEMON_BASE || 'http://127.0.0.1:29786'
    const liveClean = await page.evaluate(async (base) => {
      const req = async (url, method = 'GET', body) => {
        const r = await fetch(base + url, {
          method,
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        })
        const text = await r.text()
        if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text.slice(0, 200)}`)
        return text ? JSON.parse(text) : {}
      }
      const tag = Date.now()
      const imported = await req('/api/media/items', 'POST', {
        items: [
          { source: 'tg', ref: `990001:${tag}`, title: '择优脏高清', kind: 'video' },
          { source: 'tg', ref: `990001:${tag + 1}`, title: '择优干净低清', kind: 'video' },
        ],
      })
      const [dirty, clean] = imported.ids
      if (!dirty || !clean) throw new Error(`import ids missing: ${JSON.stringify(imported)}`)
      await req(`/api/media/items/${dirty}`, 'PATCH', { watermarkVerdict: 2, height: 2160 })
      await req(`/api/media/items/${clean}`, 'PATCH', { watermarkVerdict: 1, height: 720 })
      // 批量导入会给每条自动建单集剧；`media_episode.item_id` 全库唯一，先只删自动剧
      // （deleteSource 省略 = 保留条目）再建本夹具的目标剧，避免撞唯一键。
      for (const id of [dirty, clean]) {
        const item = await req(`/api/media/items/${id}`)
        if (item.seriesId) await req(`/api/media/series/${item.seriesId}`, 'DELETE')
      }
      const sidRes = await req('/api/media/series', 'POST', { title: `择优真栈 ${tag}` })
      const sid = sidRes.id
      const epRes = await req(`/api/media/series/${sid}/episodes`, 'POST', {
        itemId: dirty, season: 99, episodeNo: 1,
      })
      const ep = epRes.id
      const attach = await req(`/api/media/episodes/${ep}/sources`, 'POST', { itemId: clean })
      const readEp = async () => {
        const d = await req(`/api/media/series/${sid}`)
        const e = (d.episodes || []).find((x) => x.id === ep) || {}
        return {
          primary: e.itemId,
          sources: (e.sources || []).map((s) => s.itemId),
        }
      }
      const afterAttach = await readEp()
      const patch = await req(`/api/media/items/${dirty}`, 'PATCH', {
        watermarkVerdict: 1, height: 1080,
      })
      const afterPatch = await readEp()
      await req(`/api/media/episodes/${ep}/sources/primary`, 'POST', { itemId: clean })
      const afterManual = await readEp()
      const lockedPatch = await req(`/api/media/items/${dirty}`, 'PATCH', {
        watermarkVerdict: 1, height: 4320,
      })
      const afterLockedPatch = await readEp()
      const itemFacts = {
        dirty: await req(`/api/media/items/${dirty}`),
        clean: await req(`/api/media/items/${clean}`),
      }
      const detach = await req(`/api/media/episodes/${ep}/sources/${dirty}`, 'DELETE')
      const afterDetach = await readEp()
      return {
        ids: { dirty, clean, sid, ep },
        attachPicked: attach.primaryPicked,
        patchPicked: patch.primaryPicked,
        lockedPicked: lockedPatch.primaryPicked,
        afterAttach,
        afterPatch,
        afterManual,
        afterLockedPatch,
        afterDetach,
        detachOk: detach.ok === true,
        facts: {
          dirty: { verdict: itemFacts.dirty.watermarkVerdict, height: itemFacts.dirty.height },
          clean: { verdict: itemFacts.clean.watermarkVerdict, height: itemFacts.clean.height },
        },
      }
    }, daemonBase)
    ok('L7a 挂源写路径按 verdict 切到干净版', liveClean.attachPicked === true
      && liveClean.afterAttach.primary === liveClean.ids.clean, JSON.stringify(liveClean.afterAttach))
    ok('L7b 标记写路径按同档 height 切主且脏版留作备用', liveClean.patchPicked === 1
      && liveClean.afterPatch.primary === liveClean.ids.dirty
      && liveClean.afterPatch.sources.includes(liveClean.ids.clean), JSON.stringify(liveClean.afterPatch))
    ok('L7c 人工切主锁定后自动选主短路', liveClean.afterManual.primary === liveClean.ids.clean
      && liveClean.lockedPicked === 0
      && liveClean.afterLockedPatch.primary === liveClean.ids.clean
      && liveClean.afterLockedPatch.sources.includes(liveClean.ids.dirty),
      JSON.stringify({ manual: liveClean.afterManual, locked: liveClean.afterLockedPatch }))
    ok('L7d verdict/height 真栈回读且机器未改写', liveClean.facts.dirty.verdict === 1
      && liveClean.facts.dirty.height === 4320
      && liveClean.facts.clean.verdict === 1
      && liveClean.facts.clean.height === 720
      && liveClean.detachOk
      && liveClean.afterDetach.sources.length === 0, JSON.stringify(liveClean.facts))

    const evidenceDir = path.join(ROOT, 'tauri-shell', 'verify_shots', 'bug1350')
    const evidencePath = path.join(evidenceDir, 'clean_source_live.json')
    fs.mkdirSync(evidenceDir, { recursive: true })
    fs.writeFileSync(evidencePath, JSON.stringify({
      topic: 'BUG-1350 clean source preference',
      capturedAt: new Date().toISOString(),
      app: APP,
      daemonBase,
      l5: { bar, compare, episode: n, byEpisode, barCount, inPlace },
      l7: liveClean,
    }, null, 2))
    ok('L7e 真栈证据落盘', fs.existsSync(evidencePath) && fs.statSync(evidencePath).size > 200,
      evidencePath)
  } finally {
    await browser.close?.()
  }
}
function finish() {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  liveGates().then(finish).catch((e) => { ok('L5 真栈异常', false, String(e)); finish() })
} else finish()
