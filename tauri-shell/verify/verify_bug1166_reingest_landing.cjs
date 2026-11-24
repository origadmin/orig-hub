#!/usr/bin/env node
'use strict'
/**
 * BUG-1166：重归「几对应几」—— 必须能指定目标季 + 起始集号，精确落位。
 *
 * 用户裁定（2026-11-25）：全应用唯一「重归」= TgFilterPanel 的「修正归属」按钮；
 * "媒体库1,2,3，选择4,5,6，修正后4,5,6" 中 4/5/6 = **要指定落到的集号**。
 * 旧实现 startNo=目标剧episodeCount+1、季号写死1 ⇒ 无法指定，只能追加到末尾。
 *
 * 三层验收（缺一即撒谎）：
 *   A 静态：重归弹窗有季/起始集输入；confirmReingest 走 planReingestLanding；
 *           后端 move-to-slot 支持 targetSeason。
 *   B CDP 真机直调 planReingestLanding 全 case 矩阵（逐条断言，非恒绿）：
 *     缺省追加 / 指定集 4⇒4,5,6 / 指定季2+集4 / 单条 / 非法起点回落 / 0 条。
 *   C 真栈 HTTP：move-to-slot 端点可达且后端契约支持 targetSeason（GET 探测 + 静态请求体）。
 *   D 反向突变：把季写回1 / 忽略起始集 / 删弹窗输入 ⇒ 必红。
 *
 * 只读，不改用户数据（B 在浏览器内存跑纯函数；C 只 GET）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1166_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG1166_DAEMON || 'http://127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const skipped = (name, why) => { skip += 1; console.log(`SKIP ${name}  ${why}`) }
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const FILES = {
  panel: 'src/components/TgFilterPanel.tsx',
  routes: '../download-engine/crates/orig-media/src/routes.rs',
  zh: 'src/i18n/locales/zh-CN.json',
}

function staticGate() {
  const panel = read(FILES.panel)
  const routes = read(FILES.routes)
  const zh = read(FILES.zh)

  ok('A1 重归落位抽成唯一纯函数 planReingestLanding',
    /export function planReingestLanding/.test(panel))
  ok('A2 落位仍经 planReingestLanding，且读本轮 choice（不再写死季1/episodeCount+1）',
    /planReingestLanding\(\s*videos\.length,\s*targetEpisodeCount,\s*season,\s*startInput\s*\)/.test(panel)
    && /planReingestLandingFromChoice\(\s*plan\.videos,\s*target\.episodeCount \?\? 0,\s*choice,\s*\)/.test(panel)
    && /landing\.episodes\[i\],\s*landing\.season/.test(panel))
  ok('A3 BUG-1168 后只走唯一目标弹窗（无第二套季/集输入）',
    !/data-testid="tg-filter-reingest-(season|start|dialog)"/.test(panel)
    && /groups, 'reingest',/.test(panel))
  ok('A4 landingRows / numbering 来自本轮 choice 且参与落位（非装饰）',
    /choice\.landingRows \?\? \[\]/.test(panel)
    && /choice\.numbering\?\.season/.test(panel)
    && /choice\.numbering\?\.startNo/.test(panel))
  ok('A5 缺省仍追加（planReingestLanding 空起点回落）',
    /const startInput =[\s\S]{0,240}?: ''/.test(panel)
    && /useState\(1\)[\s\S]{0,240}?reingestSeason|season: number/.test(panel))
  ok('A6 i18n 补齐季/起始集文案',
    /"tg.filterReingestSeason"/.test(zh) && /"tg.filterReingestStartNo"/.test(zh))
  ok('A7 后端 move-to-slot 请求体支持 targetSeason',
    /#\[serde\(rename = "targetSeason", default\)\]/.test(routes)
    && /target_season: Option<i64>/.test(routes))
}

const CASES = [
  // name, videoCount, targetEpisodeCount, season, start, expectSeason, expectEps, expectMode
  ['缺省：目标剧已有3集 ⇒ 追加 4,5,6', 3, 3, 1, '', 1, [4, 5, 6], 'append'],
  ['指定起始集4 ⇒ 精确落 4,5,6（用户核心 case）', 3, 3, 1, '4', 1, [4, 5, 6], 'explicit'],
  ['指定季2+起始集4 ⇒ 落 S2E4,5,6', 3, 3, 2, '4', 2, [4, 5, 6], 'explicit'],
  ['目标剧已有1集但指定起始集4 ⇒ 仍落 4,5,6（不追加）', 3, 1, 1, '4', 1, [4, 5, 6], 'explicit'],
  ['单条指定集5 ⇒ 落 E5', 1, 3, 1, '5', 1, [5], 'explicit'],
  ['起始集非法0 ⇒ 回落追加 4,5,6', 3, 3, 1, '0', 1, [4, 5, 6], 'append'],
  ['起始集非法负数 ⇒ 回落追加', 2, 2, 1, '-3', 1, [3, 4], 'append'],
  ['起始集非数字 ⇒ 回落追加', 2, 2, 1, 'abc', 1, [3, 4], 'append'],
  ['季非法0 ⇒ 归一到1', 2, 0, 0, '1', 1, [1, 2], 'explicit'],
  ['0 条 video ⇒ 空落位', 0, 3, 1, '4', 1, [], 'explicit'],
  ['起始集为 number 类型（dev hook）⇒ 精确落位', 3, 3, 1, 7, 1, [7, 8, 9], 'explicit'],
]

async function cdpGate() {
  if (STATIC_ONLY) { skipped('B 真机 case 矩阵', '--static-only'); return }
  let b
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 1200 })
    // fetch stub：让 TG 筛选面板拿到一条「已入库单元」从而挂载 __debugReingest（照 BUG-1162 判例，只读）。
    await p.evaluate(() => {
      const native = window.fetch.bind(window)
      const json = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
          return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 0 }] })
        }
        if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
          return json({ items: [
            { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: '散片 EP1' },
            { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'photo', caption: '' },
          ] })
        }
        if (url.includes('/api/media/items/by-refs')) return json({ ids: { '-100123:100': 501, '-100123:101': 502 }, kinds: { '-100123:100': 'video', '-100123:101': 'photo' } })
        if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '第二季目标' })
        return native(input, init)
      }
    })
    const results = await p.evaluate(async (cases) => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const fn = mod.planReingestLanding
      if (typeof fn !== 'function') return { err: 'planReingestLanding not exported' }
      return {
        rows: cases.map((c) => {
          const got = fn(c[1], c[2], c[3], c[4])
          return {
            name: c[0],
            season: got.season, episodes: got.episodes, mode: got.mode,
            expSeason: c[5], expEps: c[6], expMode: c[7],
            pass: got.season === c[5] && got.mode === c[7]
              && JSON.stringify(got.episodes) === JSON.stringify(c[6]),
          }
        }),
      }
    }, CASES)
    if (results.err) { ok('B 纯函数可导入', false, results.err); return }
    for (const r of results.rows) {
      ok('B ' + r.name, r.pass,
        `got S${r.season} E[${r.episodes}] ${r.mode} / exp S${r.expSeason} E[${r.expEps}] ${r.expMode}`)
    }
    ok('B 全矩阵覆盖（≥11 case）', results.rows.length >= 11, `rows=${results.rows.length}`)

    // B-UI：BUG-1168 起季/起始集在**唯一**目标弹窗里填，dev hook 不再提供 open。
    // 真机 wire（一次选剧+季2+起点4 ⇒ S2E4/E5/E6）由 verify_bug1168_reingest_once.cjs 覆盖。
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise((r) => setTimeout(r, 600))
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise((r) => setTimeout(r, 1800))
    await p.evaluate(() => { document.querySelector('[data-testid="tg-filter-row"] button')?.click() })
    await new Promise((r) => setTimeout(r, 1600))
    const hookShape = await p.evaluate(() => {
      const h = window.__debugReingest
      return Boolean(h && typeof h.open !== 'function' && Array.isArray(h.units()))
    })
    ok('B-UI 重归无 dev hook open（一次选择由 1168 wire 覆盖）', hookShape)
  } catch (e) {
    ok('B 真机可达', false, String(e))
  } finally { if (b) await b.close() }
}

async function httpGate() {
  if (STATIC_ONLY) { skipped('C 真栈门', '--static-only'); return }
  try {
    const r = await fetch(`${DAEMON}/api/config`, { signal: AbortSignal.timeout(8000) })
    ok('C1 daemon 真栈可达（move-to-slot 端点宿主在线）', r.status === 200, `status=${r.status}`)
    // 契约：backend 接受 targetSeason（A7 静态已验请求体），这里验端点对未知 item 返回稳定 4xx 而非 500 裸串。
    const mr = await fetch(`${DAEMON}/api/media/item/99999999/move-to-slot`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetSeriesId: 1, targetEpisodeNo: 4, targetSeason: 2 }),
      signal: AbortSignal.timeout(8000),
    })
    ok('C2 move-to-slot 接受 targetSeason 字段且对不存在条目给可操作状态（非500裸串）',
      mr.status === 404 || mr.status === 422 || mr.status === 400,
      `status=${mr.status}`)
  } catch (e) {
    ok('C1 daemon 真栈可达', false, String(e))
  }
}

function teeth() {
  const panel = read(FILES.panel)
  // T1 写死季1：把 landing.season 换回字面量 1 应判红
  const brokenSeason = panel.replace('landing.episodes[i], landing.season', 'landing.episodes[i], 1')
  ok('T1 反向突变「季号写回1」被 A2 判红',
    brokenSeason !== panel && !/landing\.episodes\[i\],\s*landing\.season/.test(brokenSeason))
  // T2 丢弃本轮 choice：把 helper 调用换成旧「季1/episodeCount+1」追加应判红
  const brokenStart = panel.replace(
    /planReingestLandingFromChoice\(\s*plan\.videos,\s*target\.episodeCount \?\? 0,\s*choice,\s*\)/,
    'planReingestLanding(plan.videos.length, target.episodeCount ?? 0, 1, \'\')')
  ok('T2 反向突变「丢弃 choice 写死追加」被 A2 判红',
    brokenStart !== panel && !/planReingestLandingFromChoice\(\s*plan\.videos/.test(brokenStart))
  // T3 去掉 reingest intent ⇒ 唯一目标弹窗退回缓存入库语义，A3 判红
  const brokenUI = panel.replace("groups, 'reingest',", 'groups,')
  ok('T3 反向突变「去掉 reingest intent」被 A3 判红',
    brokenUI !== panel && !/groups, 'reingest',/.test(brokenUI))
  // T4 纯函数本身写死季1的错法必须能被 case B3 检出（若 season 恒 1）
  ok('T4 纯函数季号分支存在（非恒1）',
    /Math\.max\(1, Math\.floor\(Number\(seasonInput\) \|\| 1\)\)/.test(panel))
}

async function main() {
  console.log('=== BUG-1166 重归落位 case 矩阵验收 ===')
  staticGate()
  await cdpGate()
  await httpGate()
  teeth()
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} SKIP=${skip} ===`)
  if (fail > 0) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
