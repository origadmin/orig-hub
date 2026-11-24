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
  tgPanel: 'src/components/TgPanel.tsx',
  zh: 'src/i18n/locales/zh-CN.json',
  mediaRs: '../download-engine/crates/orig-media/src/media.rs',
  routesRs: '../download-engine/crates/orig-media/src/routes.rs',
  storeRs: '../download-engine/crates/orig-media/src/store.rs',
  uiEntries: '../docs/standards/ui-entries.md',
}

function staticGate() {
  const panel = read(FILES.panel)
  const tgPanel = read(FILES.tgPanel)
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

  // ② 弹窗面板边界（BUG-1168 后重归复用唯一目标弹窗，面板在 TgPanel）
  const targetDlg = tgPanel.slice(tgPanel.indexOf('data-testid="tg-filter-cache-dialog"') - 900,
    tgPanel.indexOf('data-testid="tg-filter-cache-dialog"') + 900)
  ok('A5 唯一目标弹窗面板自带背景/边框/圆角/内边距',
    /bg-surface/.test(targetDlg) && /border border-border-subtle/.test(targetDlg) &&
    /rounded-lg/.test(targetDlg) && /p-4/.test(targetDlg) && /shadow-lg/.test(targetDlg))
  ok('A6 弹窗有 overlay/panel testid（真机可定位）',
    /data-testid="tg-filter-cache-dialog"/.test(targetDlg) &&
    !/data-testid="tg-filter-reingest-dialog"/.test(panel))
  ok('A7 新入口已登记台账', /tg-filter-cache-dialog/.test(ui))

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

  // ④ 前端下发判据（第二季遗漏的补修）
  ok('A12 下发判据抽成唯一纯函数 selectIngestMessageIds',
    /export function selectIngestMessageIds\(/.test(panel) &&
    /selectIngestMessageIds\(u\.members, \{/.test(panel))
  const fn = panel.slice(panel.indexOf('export function selectIngestMessageIds'), panel.indexOf('/** 命中行所属的'))
  ok('A13 显式落位放行已下载成员（第二季/fromStart/custom/landingRows）',
    /opts\.season > 1/.test(fn) &&
    /opts\.explicitNumbering/.test(fn) &&
    /opts\.wireNumberingMode === 'fromStart'/.test(fn) &&
    /opts\.wireNumberingMode === 'custom'/.test(fn) &&
    /opts\.landingRowIds\.length > 0/.test(fn) &&
    /\.filter\(\(m\) => explicitLanding \|\| !m\.downloaded\)/.test(fn))
  ok('A14 wire 编号模式单一真源（byTitle→fromStart 不漂移）',
    /choice\.numbering\?\.mode === 'byTitle' \? 'fromStart'/.test(panel) &&
    /numberingMode: wireNumberingMode/.test(panel) &&
    /seasonNo: season/.test(panel))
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
        if (url.includes('/api/media/items/by-refs')) return json({
          ids: { '-100123:100': 501, '-100123:101': 502 },
          kinds: { '-100123:100': 'video', '-100123:101': 'photo' },
        })
        if ((url.endsWith('/api/media/series') || url.includes('/api/media/series?')) && method === 'GET') {
          return json({ items: [{ id: 900, title: '第二季目标', episodeCount: 3, filingKey: 'tg:-100123:grp1' }] })
        }
        if (/\/api\/media\/series\/\d+(\?|$)/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '第二季目标', episodes: [{ id: 1, episodeNo: 4, season: 1, images: [] }] })
        if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
        if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) return json({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0 })
        if (/\/api\/media\/episodes\/\d+\/images/.test(url)) return json({ ok: true, attached: 1 })
        return native(input, init)
      }
    })
    await p.evaluate(async () => {
      const cache = await import('/src/lib/fetchCache.ts')
      cache.invalidateCache()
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
    const hook = await p.evaluate(() => {
      const h = window.__debugReingest
      return Boolean(h && Array.isArray(h.units()) && typeof h.open !== 'function')
    })
    ok('C1 只读探针可用且无 open 绕行（DEV 构建）', hook)
    if (!hook) return
    const opened = await p.evaluate(() => {
      const us = window.__debugReingest.units()
      const btn = document.querySelector('[data-testid="tg-filter-reingest"]')
      if (!us.length || !btn) return { ok: false, us }
      btn.click()
      return { ok: true, us }
    })
    ok('C1b 真实行尾按钮打开唯一目标弹窗', opened.ok, JSON.stringify(opened.us))
    await p.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="tg-filter-cache-dialog"]')),
      { timeout: 15000, intervalMs: 200 },
    )
    // 真实用户路径：改标题露出目标剧 → 选剧 900（BUG-1168 后一次选完）
    await p.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-cache-name"]')
      if (!el) return
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, '第二季目标')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await p.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')),
      { timeout: 15000, intervalMs: 200 },
    )
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')?.click())
    await new Promise(r => setTimeout(r, 250))
    // 真机几何 + 颜色：面板必须不透明、有边框、可见。
    const geom = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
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
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await new Promise(r => setTimeout(r, 1600))
    const calls = await p.evaluate(() => window.__calls.filter(c => /move-to-slot|series|\/images/.test(c.url) && c.method !== 'GET'))
    /* BUG-1164/1165 后：分集槽只收 video，photo 走集级挂图（/images）。
     * 本 stub 单元 = 1 video(501) + 1 photo(502)，故正确行为是
     * 1 条 move-to-slot + 1 条 /images（旧判据写死「两条 move-to-slot」是 1164 前的陈旧语义）。 */
    const slotCalls = calls.filter(c => /move-to-slot/.test(c.url))
    const imageCalls = calls.filter(c => /\/images/.test(c.url))
    ok('C6 重归按 kind 分流：video 走 move-to-slot(1) + photo 走挂图(1)',
      slotCalls.length === 1 && /501\/move-to-slot/.test(slotCalls[0]?.url || '')
      && imageCalls.length === 1,
      JSON.stringify(calls.map(c => c.method + ' ' + c.url.split('/api')[1])))
    ok('C7 重归请求不携带 title（标题不回退）',
      calls.every(c => !/"title"\s*:/.test(c.body || '')),
      JSON.stringify(calls.map(c => c.body)))

    // 真机直调纯函数：验证「第二季 7 集部分字节在盘」的下发集合。
    // 动态 import Vite 转译后的 TS 模块，测的是页面真实运行的函数，不是源码文本。
    const select = await p.evaluate(async () => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const fn = mod.selectIngestMessageIds
      if (typeof fn !== 'function') return { error: 'selectIngestMessageIds not exported' }
      const members = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ messageId: n, downloaded: n <= 4 }))
      const base = { season: 1, explicitNumbering: false, landingRowIds: [] }
      return {
        error: null,
        plain: fn(members, { ...base, wireNumberingMode: 'append' }),
        season2: fn(members, { ...base, season: 2, wireNumberingMode: 'append' }),
        fromStart: fn(members, { ...base, wireNumberingMode: 'fromStart' }),
        custom: fn(members, { ...base, wireNumberingMode: 'custom' }),
        byTitleAsWire: fn(members, { ...base, wireNumberingMode: 'fromStart', groupVideoOrder: [7, 6, 5] }),
      }
    })
    ok('C8 真机纯函数可导入（非源码文本断言）', !select.error, select.error || 'ok')
    if (!select.error) {
      ok('C9 普通 append 保持只下发缺字节成员（BUG-485/766 不回退）',
        select.plain.join(',') === '5,6,7', JSON.stringify(select.plain))
      ok('C10 第二季放行全部 7 条（已下载字节只补槽位、不重下）',
        select.season2.join(',') === '1,2,3,4,5,6,7', JSON.stringify(select.season2))
      ok('C11 fromStart/custom 同样放行已下载成员',
        select.fromStart.length === 7 && select.custom.length === 7,
        `fromStart=${select.fromStart.length} custom=${select.custom.length}`)
      ok('C12 组内用户序仍生效（BUG-965 不回退）',
        select.byTitleAsWire.slice(0, 3).join(',') === '7,6,5', JSON.stringify(select.byTitleAsWire))
    }
  } finally { await b.close() }
}

function teeth() {
  const panel = read(FILES.panel)
  const tgPanel = read(FILES.tgPanel)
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
  const brokenDlg = tgPanel.replace(
    'className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"',
    'className="flex flex-col gap-3"')
  const brokenTarget = brokenDlg.slice(brokenDlg.indexOf('data-testid="tg-filter-cache-dialog"') - 900,
    brokenDlg.indexOf('data-testid="tg-filter-cache-dialog"') + 900)
  ok('T2 删面板背景判红',
    !/bg-surface/.test(brokenTarget) && /bg-surface/.test(tgPanel.slice(tgPanel.indexOf('data-testid="tg-filter-cache-dialog"') - 900,
      tgPanel.indexOf('data-testid="tg-filter-cache-dialog"') + 900)))
  // T3：恢复已入库早退（无守卫）→ A9 必红
  const brokenEarly = routes.replace('if bytes_all && already_filed {', 'if bytes_all {')
  ok('T3 删落位守卫判红', !/if bytes_all && already_filed/.test(brokenEarly))
  // T4：恢复旧文案 → A4 必红
  const brokenZh = zh.replace('重归失败：该条目不在资料库中', '请先用「入库选中」把它加入一部剧集后再重归')
  ok('T4 恢复旧错误文案判红',
    /请先用「入库选中」把它加入一部剧集后再重归/.test(brokenZh) &&
    !/请先用「入库选中」把它加入一部剧集后再重归/.test(zh))
  // T5：装回裸 `!m.downloaded`（旧前端短路）→ A13 必红
  const brokenIds = panel.replace(
    '    .filter((m) => explicitLanding || !m.downloaded)\n    .map((m) => m.messageId)',
    '    .filter((m) => !m.downloaded)\n    .map((m) => m.messageId)')
  ok('T5 装回旧前端下载过滤判红',
    /\.filter\(\(m\) => !m\.downloaded\)\n    \.map\(\(m\) => m\.messageId\)/.test(brokenIds) &&
    !/\.filter\(\(m\) => !m\.downloaded\)\n    \.map\(\(m\) => m\.messageId\)/.test(panel))
}

;(async () => {
  staticGate()
  await cdpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skip} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
