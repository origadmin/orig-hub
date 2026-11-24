#!/usr/bin/env node
'use strict'
/**
 * BUG-1162：用户报「功能全部被破坏」，三处基础功能失效：
 *  ① 修正归属对已入库散片报「请先入库再重归」（自相矛盾的 409）；
 *  ② 修正归属确认弹窗异常透明（children 裸 div，无面板边界，BUG-1022 复发）；
 *  ③ 明确第二季 7 集入库后数据完全丢失（alreadyIngested 早退吞 seasonNo）。
 *
 * 验收三层：A 静态源码契约（含三处真源） / B 单测已覆盖判据（脚本外 cargo test）
 *          / C CDP 真机（fetch stub 隔离写入，测弹窗不透明 + 重归真正发出）
 *          / D 反向变异 teeth（改回旧实现必须判红）。
 * 不碰用户真实数据：C 层全部 fetch stub，零写库。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.BUG1162_UI || 'http://127.0.0.1:5180/'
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
  zh: 'src/i18n/locales/zh-CN.json',
  mediaRs: '../download-engine/crates/orig-media/src/media.rs',
  routesRs: '../download-engine/crates/orig-media/src/routes.rs',
  storeRs: '../download-engine/crates/orig-media/src/store.rs',
  uiEntries: '../docs/standards/ui-entries.md',
}

function staticGate() {
  const panel = read(FILES.panel)
  const zh = read(FILES.zh)
  const media = read(FILES.mediaRs)
  const routes = read(FILES.routesRs)
  const store = read(FILES.storeRs)
  const ui = read(FILES.uiEntries)

  // ① 散片重归：后端删掉「item not in any episode」前置 return
  const moveCore = media.slice(media.indexOf('async fn move_item_in_tx'), media.indexOf('/// 若给定集行'))
  ok('A1 后端 move_item_in_tx 不再前置拒绝散片',
    !/return Err\(libsql::Error::Misuse\("item not in any episode"\.into\(\)\)\)/.test(moveCore) &&
    /BUG-1162/.test(moveCore))
  ok('A2 无旧挂位时散片走 add_episode_ranged 新建主条目',
    /add_episode_ranged\(target_series_id, item_id, target_season, target_episode_no, None\)/.test(moveCore))
  ok('A3 前端修正归属仍按 media_item 登记放行（不是 downloaded）',
    /const canReingest = !pickable && ingestedCount === u\.members\.length/.test(panel))
  ok('A4 错误文案不再让用户「先入库再重归」',
    !/请先用「入库选中」把它加入一部剧集后再重归/.test(zh) &&
    /重归失败：该条目不在资料库中/.test(zh))

  // ② 弹窗面板边界
  const reingestDlg = panel.slice(panel.indexOf('{reingestKey && reingestSeries ? ('), panel.indexOf('{reingestKey && reingestSeries ? (') + 2200)
  ok('A5 确认弹窗 children 自己带面板背景/边框/圆角/内边距',
    /data-testid="tg-filter-reingest-panel-body"/.test(reingestDlg) &&
    /bg-surface/.test(reingestDlg) && /border border-border-subtle/.test(reingestDlg) &&
    /rounded-lg/.test(reingestDlg) && /p-4/.test(reingestDlg) && /shadow-lg/.test(reingestDlg))
  ok('A6 弹窗有 overlay/panel testid（真机可定位）',
    /testId="tg-filter-reingest-dialog"/.test(reingestDlg) &&
    /panelTestId="tg-filter-reingest-panel"/.test(reingestDlg))
  ok('A7 新入口已登记台账', /tg-filter-reingest-panel-body/.test(ui))

  // ③ 第二季入库短路
  ok('A8 store 新增「是否已落目标季」判据方法',
    /pub async fn all_claimed_filed_in_season\(/.test(store) &&
    /NOT EXISTS \([\s\S]{0,300}media_episode/.test(store))
  const handler = routes.slice(routes.indexOf('let all_claimed ='), routes.indexOf('// 去重键：整组按'))
  ok('A9 alreadyIngested 早退加显式落位意图守卫',
    /let explicit_landing =/.test(handler) &&
    /req\.season_no\.unwrap_or\(1\) > 1/.test(handler) &&
    /all_claimed_filed_in_season\(/.test(handler) &&
    /if bytes_all && already_filed/.test(handler))
  ok('A10 显式季号/逐行落位都算落位意图',
    /req\.explicit_numbering/.test(handler) && /!req\.landing_rows\.is_empty\(\)/.test(handler))
  ok('A11 早退仍补写 content_type（不回退 BUG-1079/1080）',
    /apply_ingest_content_type\(/.test(handler))
}

async function cdpGate() {
  if (STATIC_ONLY) { skipped('C 真机门', '--static-only'); return }
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1440, height: 960 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 1200 })
    // 装 fetch stub：只服务重归所需端点，其余放行（只读）。
    // 必须先 goto 再装，然后切走/切回 TG 域让 TgPanel 用 stub 重新拉规则列表。
    await p.evaluate(() => {
      const native = window.fetch.bind(window)
      window.__calls = []
      const json = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        window.__calls.push({ url, method, body: (init && init.body) || null })
        if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
          return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 0 }] })
        }
        if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
          return json({ items: [
            { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: '散片 EP1' },
            { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'photo', caption: '' },
          ] })
        }
        if (url.includes('/api/media/items/by-refs')) return json({ ids: { '-100123:100': 501, '-100123:101': 502 } })
        if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '第二季目标' })
        if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
        if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) return json({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0 })
        return native(input, init)
      }
    })
    // 切走再切回 TG 域，让规则列表用 stub 数据重新拉（照 BUG-1109 流程）。
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise(r => setTimeout(r, 600))
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise(r => setTimeout(r, 2200))
    const rule = await p.evaluate(() => {
      const btn = document.querySelector('[data-testid="tg-filter-row"] button')
      btn?.click()
      return document.querySelectorAll('[data-testid="tg-filter-row"]').length
    })
    ok('C0 找到验收规则入口', rule > 0, 'rows=' + rule)
    await new Promise(r => setTimeout(r, 2000))
    const hook = await p.evaluate(() => typeof window.__debugReingest === 'object' && typeof window.__debugReingest.open === 'function')
    ok('C1 __debugReingest 验收钩子可用（DEV 构建）', hook)
    if (!hook) return
    const opened = await p.evaluate(() => {
      const h = window.__debugReingest
      const us = h.units()
      if (us.length === 0) return { ok: false, us }
      h.open(us[0].key, 900, '第二季目标')
      return { ok: true, us }
    })
    ok('C1b 用真实单元 key 打开弹窗', opened.ok, JSON.stringify(opened.us))
    await p.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="tg-filter-reingest-panel-body"]')),
      { timeout: 15000, intervalMs: 200 },
    )
    // 真机几何 + 颜色：面板必须不透明、有边框、可见。
    const geom = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-reingest-panel-body"]')
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        bg: cs.backgroundColor,
        border: cs.borderTopWidth,
        radius: cs.borderTopLeftRadius,
        display: cs.display,
        w: Math.round(r.width), h: Math.round(r.height),
        text: (el.textContent || '').slice(0, 200),
      }
    })
    const opaque = geom.bg && !/rgba\([^)]*,\s*0\)/.test(geom.bg) && geom.bg !== 'transparent'
    ok('C2 弹窗面板真实不透明（非透明假象）', opaque, JSON.stringify(geom))
    ok('C3 面板有可见边框与圆角', parseFloat(geom.border) >= 1 && parseFloat(geom.radius) >= 1,
      `border=${geom.border} radius=${geom.radius}`)
    ok('C4 面板非 none 且尺寸合理', geom.display !== 'none' && geom.w > 200 && geom.h > 80,
      `${geom.w}x${geom.h} display=${geom.display}`)
    ok('C5 面板含目标剧名（一眼见真）', geom.text.includes('第二季目标'), geom.text)
    await p.screenshot(path.join(SHOTS, 'bug1162-reingest-dialog.png'), { fullPage: false })

    // 点确认：重归必须真正发出 move-to-slot，且请求体不含标题字段（标题不回退）。
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest-confirm"]')?.click())
    await new Promise(r => setTimeout(r, 1600))
    const calls = await p.evaluate(() => window.__calls.filter(c => /move-to-slot|series/.test(c.url) && c.method !== 'GET'))
    ok('C6 重归发出 move-to-slot（两条）',
      calls.filter(c => /move-to-slot/.test(c.url)).length === 2,
      JSON.stringify(calls.map(c => c.method + ' ' + c.url.split('/api')[1])))
    ok('C7 重归请求不携带 title（标题不回退）',
      calls.every(c => !/"title"\s*:/.test(c.body || '')),
      JSON.stringify(calls.map(c => c.body)))
  } finally { await b.close() }
}

function teeth() {
  const panel = read(FILES.panel)
  const media = read(FILES.mediaRs)
  const routes = read(FILES.routesRs)
  const zh = read(FILES.zh)
  // T1：装回散片前置拒绝 → A1 必红
  const brokenMove = media.replace(
    '        let src_series = cur.map(|c| c.1);',
    '        if cur.is_none() && cur_sec.is_empty() { return Err(libsql::Error::Misuse("item not in any episode".into())); }\n        let src_series = cur.map(|c| c.1);',
  )
  const rejectRe = /return Err\(libsql::Error::Misuse\("item not in any episode"/
  ok('T1 装回散片拒绝判红',
    rejectRe.test(brokenMove) && !rejectRe.test(media),
    `broken=${rejectRe.test(brokenMove)} current=${rejectRe.test(media)}`)
  // T2：删面板样式 → A5 必红
  const brokenDlg = panel.replace(
    'className="flex w-full max-w-md flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"',
    'className="flex flex-col gap-3"')
  ok('T2 删面板背景判红',
    !/data-testid="tg-filter-reingest-panel-body"[\s\S]{0,80}bg-surface/.test(brokenDlg))
  // T3：恢复已入库早退（无守卫）→ A9 必红
  const brokenEarly = routes.replace('if bytes_all && already_filed {', 'if bytes_all {')
  ok('T3 删落位守卫判红', !/if bytes_all && already_filed/.test(brokenEarly))
  // T4：恢复旧文案 → A4 必红
  const brokenZh = zh.replace('重归失败：该条目不在资料库中', '请先用「入库选中」把它加入一部剧集后再重归')
  ok('T4 恢复旧错误文案判红',
    /请先用「入库选中」把它加入一部剧集后再重归/.test(brokenZh) &&
    !/请先用「入库选中」把它加入一部剧集后再重归/.test(zh))
}

;(async () => {
  staticGate()
  await cdpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skip} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
