#!/usr/bin/env node
'use strict'
/**
 * BUG-1109：收集规则「修正归属」语义（用户 2026-11-20 定稿）。
 *  - 已入库单元才可点；触发 → 选新剧集 → 全部消息（视频/图片/内容同源）重归；
 *  - 重归走 moveItemToSlot（只改归属/槽位、不写标题）⇒ 标题禁止回退。
 * 静态 + 真栈 CDP（fetch stub 隔离写入）+ 反向变异 teeth。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots/bug1109')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = 'http://127.0.0.1:5180/'
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function staticChecks(src) {
  // 重归链路：by-refs 查全部 itemId + moveItemToSlot 逐个重归
  check('S1 修正用 moveItemToSlot 而非 enqueueCacheTask 覆写',
    /moveItemToSlot\(itemIds\[i\]/.test(src.panel))
  const confirmBlock = src.panel.slice(src.panel.indexOf('const confirmReingest'), src.panel.indexOf('const confirmReingest') + 4200)
  check('S2 confirmReingest 内不再走 enqueueCacheTask',
    !/enqueueCacheTask\(/.test(confirmBlock))
  check('S3 用 by-refs 查单元全部消息 itemId（按发布序）',
    /findMediaItemIdsByRefs\('tg', ordered\.map\(\(x\) => x\.ref\)\)/.test(confirmBlock) &&
    /messageId: m\.messageId/.test(src.panel))
  check('S4 标题禁止回退：目标剧集用当次选定真标题新建',
    /createSeries\(\{ title: reingestSeries\.title \}\)/.test(confirmBlock) &&
    /只改归属 \/ 槽位，不写/.test(src.panel))
  check('S5 重归接目标剧集现有最大集号之后',
    /const startNo = \(target\.episodeCount \?\? 0\) \+ 1/.test(confirmBlock))
  check('S6 只对整组已登记单元可点（by-refs 真源，不是 downloaded）',
    /const canReingest = !pickable && ingestedCount === u\.members\.length/.test(src.panel) &&
    /\{canReingest \? \(/.test(src.panel) &&
    /data-testid="tg-filter-reingest"/.test(src.panel))
  check('S10 存在缺项时先拒绝、零写入（不在查证前创建目标剧集）',
    /if \(missing\.length > 0\)/.test(confirmBlock) &&
    confirmBlock.indexOf('missing.length > 0') < confirmBlock.indexOf('createSeries('))
  check('S7 结果可见（重归条数 + 目标剧名）',
    /tg\.filterReingestDone', \{ n: itemIds\.length, title: reingestSeries\.title \}/.test(confirmBlock))
  check('S8 新入口已登记台账', /tg-filter-reingest-target/.test(src.uiEntries))
  check('S9 文案已定性为「修正归属/重归」', /"tg.filterReingest": "修正归属"/.test(src.zh))
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    window.__byRefsMode = 'all'
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      // 一条未完成的规则，保证活动列表渲染出可点的 filter-row
      if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
        return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 0 }] })
      }
      // 已入库命中（downloaded:true）两条
      if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
        return json({ items: [
          { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: '验收剧 EP1' },
          { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'photo', caption: '' },
        ] })
      }
      if (url.includes('/api/media/items/by-refs')) {
        const ids = window.__byRefsMode === 'none'
          ? {}
          : { '-100123:100': 501, '-100123:101': 502 }
        return json({ ids })
      }
      if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '目标剧集' })
      if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) return json({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0 })
      return native(input, init)
    }
  })
}

;(async () => {
  const src = {
    panel: read('src/components/TgFilterPanel.tsx'),
    uiEntries: read('../docs/standards/ui-entries.md'),
    zh: read('src/i18n/locales/zh-CN.json'),
  }
  staticChecks(src)

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)
    // 切走再切回 TG 域，让 TgPanel 用 stub 数据重新拉 filter 列表
    await page.evaluate(() => { const el = document.querySelector('[data-testid="nav-files"]'); if (el) el.click() })
    await new Promise((r) => setTimeout(r, 600))
    await page.evaluate(() => { const el = document.querySelector('[data-testid="nav-tg"]'); if (el) el.click() })
    await new Promise((r) => setTimeout(r, 2200))
    const rowCount = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-row"]').length)
    check('R0 stub 的收集规则渲染出可点行', rowCount > 0, `rows=${rowCount}`)
    await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-filter-row"] button')
      if (row) row.click()
    })
    await new Promise((r) => setTimeout(r, 2000))

    // dev hook 打开修正弹窗（目标剧集 id=900，真标题「目标剧集」）
    const opened = await page.evaluate(() => {
      const h = window.__debugReingest
      if (!h) return { ok: false, reason: 'no hook' }
      const us = h.units()
      if (us.length === 0) return { ok: false, reason: 'no units', us }
      h.open(us[0].key, 900, '目标剧集')
      return { ok: true, us }
    })
    check('R1 dev hook 可打开修正弹窗', opened.ok, JSON.stringify(opened))
    await new Promise((r) => setTimeout(r, 500))
    const target = await page.evaluate(() => {
      const e = document.querySelector('[data-testid="tg-filter-reingest-target"]')
      return e && getComputedStyle(e).display !== 'none' ? e.innerText : null
    })
    check('R2 弹窗显示目标剧集（真实可见）', !!target && /目标剧集/.test(target), target)

    await page.evaluate(() => { const b = document.querySelector('[data-testid="tg-filter-reingest-confirm"]'); if (b) b.click() })
    await new Promise((r) => setTimeout(r, 1200))
    const calls = await page.evaluate(() => window.__calls.filter((c) => /move-to-slot|by-refs|series\/900/.test(c.url)))
    const moves = calls.filter((c) => /move-to-slot/.test(c.url))
    check('R3 单元全部消息都查出 itemId', calls.some((c) => /by-refs/.test(c.url)))
    check('R4 每条已入库消息各重归一次（视频+图片）', moves.length === 2, `moves=${moves.length}`)
    const eps = moves.map((c) => JSON.parse(c.body).targetEpisodeNo).sort((a, b) => a - b)
    check('R5 重归接目标剧集尾部且集号递增（4/5）', JSON.stringify(eps) === '[4,5]', `eps=${eps}`)
    check('R6 重归请求不含标题字段（禁止标题回退的落点）',
      moves.every((c) => !/title/i.test(c.body || '')))
    const notice = await page.evaluate(() => {
      const e = document.querySelector('[data-testid="tg-filter-notice"]')
      return e ? e.innerText : null
    })
    check('R7 结果可见且含条数+剧名', !!notice && /2/.test(notice) && /目标剧集/.test(notice), notice)
    await page.screenshot(path.join(SHOTS, '01-reingest-done.png'))

    // R8：by-refs 返回空时，即使消息显示「已下载」也不得挂修正入口。
    await page.evaluate(() => {
      window.__byRefsMode = 'none'
      const files = document.querySelector('[data-testid="nav-files"]'); if (files) files.click()
    })
    await new Promise((r) => setTimeout(r, 500))
    await page.evaluate(() => {
      const tg = document.querySelector('[data-testid="nav-tg"]'); if (tg) tg.click()
    })
    await new Promise((r) => setTimeout(r, 1800))
    await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-filter-row"] button')
      if (row) row.click()
    })
    await new Promise((r) => setTimeout(r, 1600))
    const gated = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="tg-filter-reingest"]').length)
    check('R8 未登记单元不显示修正入口（downloaded ≠ ingested）', gated === 0, `buttons=${gated}`)
    await page.screenshot(path.join(SHOTS, '02-unregistered-no-entry.png'))

    // teeth：改回旧实现（confirmReingest 用 enqueueCacheTask）⇒ S1/S2 必红
    const broken = src.panel
      .replace('moveItemToSlot(itemIds[i], targetSeriesId, startNo + i, 1)', 'enqueueCacheTask({ chatId: u.channelId, messageIds: ids })')
    const origConfirm = src.panel.slice(src.panel.indexOf('const confirmReingest'), src.panel.indexOf('const confirmReingest') + 4200)
    const brokenConfirm = broken.slice(broken.indexOf('const confirmReingest'), broken.indexOf('const confirmReingest') + 4200)
    check('T1 反向变异：换回 enqueueCacheTask 必判红',
      !/enqueueCacheTask\(/.test(origConfirm) && /enqueueCacheTask\(/.test(brokenConfirm))
    const brokenGate = src.panel.replace(
      'const canReingest = !pickable && ingestedCount === u.members.length',
      'const canReingest = !pickable')
    check('T2 反向变异：删掉已登记判据必判红',
      /ingestedCount === u\.members\.length/.test(src.panel) &&
      !/ingestedCount === u\.members\.length/.test(brokenGate.slice(
        brokenGate.indexOf('const canReingest'), brokenGate.indexOf('const canReingest') + 180)))
  } finally {
    await browser.close()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error('FAIL script error', e); process.exitCode = 1 })
