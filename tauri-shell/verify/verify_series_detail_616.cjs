#!/usr/bin/env node
'use strict'

/**
 * BUG-616 ~ 623 验收（剧集详情页 2026-10-31 九条诉求里可在前端闭环的部分）。
 *
 * 判据来源：用户 2026-10-31 两张截图（图上 1/2/3/4/5 与 2.1/2.2/2.3/2.4 标注）+
 * 逐条文字。对应关系：
 *   第1条 → BUG-616（播放全部与标题同高）
 *   第2条 → BUG-617（动作组边框不与 Tab 横线重叠）
 *   第3条 → BUG-618（本集介绍移到动作条下方「3」位置）
 *   第4条 → BUG-619（预览框用视频抽帧，且随集切换；supersede BUG-608）
 *   第5条 → BUG-620（选集行空隙过大）
 *   第7条 → BUG-622（预览框放大到看得清）
 *   第8条 → BUG-623（按钮文案 ≤6 字）
 * 第6条（两个编辑按钮是否移到 2.1）与第9条（标题取自 TG 组数据）是**待拍板/引擎**
 * 事项（BUG-621 / BUG-624），本脚本不设判据 —— 不拿「没做」冒充「通过」。
 *
 * 反向证伪：C10 摘掉抽帧图的 testid 后重跑 C4 的判据，必须**失败**；
 * 若摘掉还能过，说明 C4 恒绿。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug616-shots')
const W = 1343
const H = 827
const MAX_LABEL = 6

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const fails = []
  const notes = []
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: W, height: H, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await delay(400)
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })

    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(1200)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      if (hit) hit.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    // 抽帧异步：留给解码 + canvas
    await delay(4500)

    /* ── C1（第1条）：播放全部与标题同高、同一条中线、不挤占标题 ──────── */
    const c1 = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="series-title-row"]')
      const btn = document.querySelector('[data-testid="series-play-all"]')
      const ti = document.querySelector('[data-testid="series-title"]')
      if (!row || !btn || !ti) return { ok: false }
      const r = row.getBoundingClientRect()
      const b = btn.getBoundingClientRect()
      const t = ti.getBoundingClientRect()
      return {
        ok: true,
        rowH: +r.height.toFixed(1),
        btnH: +b.height.toFixed(1),
        dCenterY: +Math.abs((b.top + b.bottom) / 2 - (t.top + t.bottom) / 2).toFixed(1),
        btnBottomLeak: +(b.bottom - r.bottom).toFixed(1),
        titleW: +t.width.toFixed(1),
        titleText: String(ti.textContent || '').trim(),
      }
    })
    console.log('[bug616] C1:', JSON.stringify(c1))
    if (!c1.ok) fails.push('C1: series-title-row / series-play-all / series-title 缺失')
    else {
      if (Math.abs(c1.btnH - c1.rowH) > 0.6)
        fails.push(`C1: 播放全部高 ${c1.btnH} ≠ 标题行高 ${c1.rowH}（未同高）`)
      if (c1.dCenterY > 1.5)
        fails.push(`C1: 播放全部与标题中线偏差 ${c1.dCenterY}px（未对齐）`)
      if (c1.btnBottomLeak > 0)
        fails.push(`C1: 播放全部底边溢出标题行 ${c1.btnBottomLeak}px`)
      if (c1.titleW < 100)
        fails.push(`C1: 标题可用宽仅 ${c1.titleW}px（被按钮挤占）`)
      if (!c1.titleText) fails.push('C1: 标题行为空（量到的不是剧名节点）')
    }

    /* ── C2（第2条）：动作组底边不压 Tab 行横线、单行、右对齐 ─────────── */
    const c2 = await page.evaluate(() => {
      const tabs = document.querySelector('[data-testid="series-view-tabs"]')
      const acts = document.querySelector('[data-testid="series-actions"]')
      if (!tabs || !acts) return { ok: false }
      const tr = tabs.getBoundingClientRect()
      const btns = Array.from(acts.querySelectorAll('button')).map((b) => {
        const r = b.getBoundingClientRect()
        return { id: b.getAttribute('data-testid'), h: +r.height.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1) }
      })
      if (!btns.length) return { ok: false, reason: 'no-buttons' }
      const gap = Math.min(...btns.map((b) => +(tr.bottom - b.bottom).toFixed(1)))
      return {
        ok: true,
        gapBottomToLine: gap,
        rowH: +tr.height.toFixed(1),
        rows: new Set(btns.map((b) => Math.round(b.top / 2))).size,
        count: btns.length,
        btns,
      }
    })
    console.log('[bug616] C2:', JSON.stringify(c2))
    if (!c2.ok) fails.push('C2: series-view-tabs / series-actions 缺失')
    else {
      if (c2.gapBottomToLine < 2)
        fails.push(`C2: 动作钮底边距横线 ${c2.gapBottomToLine}px（<2px 即相切/重叠）`)
      if (c2.rows !== 1) fails.push(`C2: 动作钮排成 ${c2.rows} 行（应恒一行）`)
      if (c2.count !== 5) notes.push(`C2 动作钮 ${c2.count} 个（期望 5）`)
    }

    /* ── C3（第3条）：介绍块在动作条下方、右栏、且撑满右列到底 ──────────
       BUG-664 红框 2 改了契约：预览框改为**垂直居中**（用户 2026-11-02
       「视频图按 2 居中」），框底不再等于列底 ⇒ 「介绍块底 = 框底」这条旧判据
       必然假败，改为「介绍块底 = episode-focus-top 底」，并补一条
       「框中心 = 列中心」（新契约的可执行投影）。这是换契约，不是放宽。 */
    const c3 = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="episode-action-secondary"]')
      const zone = document.querySelector('[data-testid="episode-desc-zone"]')
      const frame = document.querySelector('[data-testid="episode-preview-frame"]')
      const row = document.querySelector('[data-testid="episode-focus-top"]')
      if (!bar || !zone || !frame || !row) return { ok: false }
      const b = bar.getBoundingClientRect()
      const z = zone.getBoundingClientRect()
      const f = frame.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      return {
        ok: true,
        barBottom: +b.bottom.toFixed(1),
        zoneTop: +z.top.toFixed(1),
        zoneBottom: +z.bottom.toFixed(1),
        zoneLeft: +z.left.toFixed(1),
        frameRight: +f.right.toFixed(1),
        frameBottom: +f.bottom.toFixed(1),
        rowBottom: +r.bottom.toFixed(1),
        frameCenterY: +(f.top + f.height / 2).toFixed(1),
        rowCenterY: +(r.top + r.height / 2).toFixed(1),
        belowBar: z.top >= b.bottom - 1,
        inRightCol: z.left >= f.right - 1,
        fillGap: +Math.abs(z.bottom - r.bottom).toFixed(1),
        centerDelta: +Math.abs(f.top + f.height / 2 - (r.top + r.height / 2)).toFixed(1),
      }
    })
    console.log('[bug616] C3:', JSON.stringify(c3))
    if (!c3.ok) fails.push('C3: episode-action-secondary / episode-desc-zone / episode-preview-frame / episode-focus-top 缺失')
    else {
      if (!c3.belowBar) fails.push(`C3: 介绍块 top ${c3.zoneTop} 未在动作条下沿 ${c3.barBottom} 之下`)
      if (!c3.inRightCol) fails.push('C3: 介绍块不在预览框右侧列')
      if (c3.fillGap > 24) fails.push(`C3: 介绍块底 ${c3.zoneBottom} 与列底 ${c3.rowBottom} 差 ${c3.fillGap}px（未填满右侧空洞）`)
      if (c3.centerDelta > 2) fails.push(`C3: 预览框中心 ${c3.frameCenterY} 与列中心 ${c3.rowCenterY} 差 ${c3.centerDelta}px（未居中，BUG-664 红框 2）`)
    }

    /* ── C4（第4条）：预览框渲染的是**视频抽帧**（data-uri，非海报 URL）── */
    const readProbe = () =>
      page.evaluate(() => {
        const img = document.querySelector('[data-testid="episode-preview-probe"]')
        if (!img) return { present: false }
        const src = String(img.getAttribute('src') || '')
        return {
          present: true,
          isDataUri: src.startsWith('data:image/'),
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          len: src.length,
          head: src.slice(0, 24),
        }
      })
    const c4 = await readProbe()
    console.log('[bug616] C4:', JSON.stringify(c4))
    if (!c4.present) fails.push('C4: 无 episode-preview-probe（预览框仍渲染海报/挂图）')
    else {
      if (!c4.isDataUri) fails.push('C4: 抽帧图 src 不是 data-uri（说明用的还是条目 URL）')
      if (!(c4.naturalW > 0 && c4.naturalH > 0)) fails.push('C4: 抽帧图未解码（natural 尺寸为 0）')
    }

    /* ── C5（第4条后半）：切到第 3 集，抽帧图必须换 ──────────────────── */
    const before = c4.present ? (await readProbe()).head + ':' + (await readProbe()).len : ''
    await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-testid="episode-pick"]')
      const target = rows[2]
      if (target) target.click()
    })
    await delay(5000)
    const after = await readProbe()
    const switched = after.present && `${after.head}:${after.len}` !== before
    console.log('[bug616] C5 before/after:', before, '=>', after.present ? after.head + ':' + after.len : 'none')
    if (!after.present) fails.push('C5: 切换分集后抽帧图消失')
    else if (!switched) fails.push('C5: 切换分集后抽帧图未变化（仍不随主源切换）')

    /* ── C6（第5条）：选集行高收紧且一致 ─────────────────────────────── */
    const c6 = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="episode-pick"]'))
      const hs = rows.map((r) => +r.getBoundingClientRect().height.toFixed(1))
      return {
        n: hs.length,
        max: hs.length ? Math.max(...hs) : 0,
        min: hs.length ? Math.min(...hs) : 0,
        unique: [...new Set(hs)],
      }
    })
    console.log('[bug616] C6:', JSON.stringify(c6))
    if (c6.n === 0) fails.push('C6: 无 episode-pick 行')
    else {
      if (c6.max > 32) fails.push(`C6: 选集行高 ${c6.max}px > 32px（空隙仍过大）`)
      if (c6.unique.length !== 1) fails.push(`C6: 行高不一致 ${JSON.stringify(c6.unique)}`)
    }

    /* ── C7（第7条）：预览框放大，且框形 = 画面宽高比（无黑边） ────────── */
    const c7 = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="episode-preview-frame"]')
      const img = document.querySelector('[data-testid="episode-preview-probe"]')
      if (!f) return { ok: false }
      const r = f.getBoundingClientRect()
      const nw = img ? img.naturalWidth : 0
      const nh = img ? img.naturalHeight : 0
      return {
        ok: true,
        w: +r.width.toFixed(1),
        h: +r.height.toFixed(1),
        frameAR: +(r.width / r.height).toFixed(3),
        mediaAR: nw > 0 && nh > 0 ? +(nw / nh).toFixed(3) : null,
        visibleW: nw > 0 && nh > 0 ? +(r.width * Math.min(1, r.height / (r.width * (nh / nw)))).toFixed(1) : null,
      }
    })
    console.log('[bug616] C7:', JSON.stringify(c7))
    if (!c7.ok) fails.push('C7: episode-preview-frame 缺失')
    else {
      if (c7.h < 280) fails.push(`C7: 预览框高 ${c7.h}px < 280px（未放大）`)
      if (c7.mediaAR == null) fails.push('C7: 拿不到画面宽高比（抽帧未就绪）')
      else if (Math.abs(c7.frameAR - c7.mediaAR) > 0.04)
        fails.push(`C7: 框比例 ${c7.frameAR} ≠ 画面比例 ${c7.mediaAR}（仍有黑边/裁切）`)
    }

    /* ── C8（第8条）：右栏与左栏动作钮文案 ≤ 6 字 ─────────────────────── */
    const c8 = await page.evaluate((max) => {
      const pick = (root) =>
        Array.from(document.querySelectorAll(root)).map((b) => ({
          id: b.getAttribute('data-testid') || '',
          label: String(b.textContent || '').trim(),
        }))
      const groups = {
        right: '[data-testid="episode-primary-zone"] button',
        left: '[data-testid="series-actions"] button',
        desc: '[data-testid="episode-desc-zone"] button',
      }
      const out = {}
      for (const [k, sel] of Object.entries(groups)) {
        out[k] = pick(sel).map((x) => ({ ...x, len: [...x.label].length }))
      }
      const over = []
      for (const arr of Object.values(out)) for (const b of arr) if (b.len > max) over.push(b)
      return { groups: out, over }
    }, MAX_LABEL)
    console.log('[bug616] C8:', JSON.stringify(c8))
    if (c8.over.length) fails.push(`C8: 超 ${MAX_LABEL} 字按钮 ${JSON.stringify(c8.over)}`)
    else notes.push(
      `C8 按钮文案全部 ≤${MAX_LABEL} 字：` +
        JSON.stringify(Object.fromEntries(Object.entries(c8.groups).map(([k, v]) => [k, v.map((b) => b.label)]))),
    )

    /* ── C9：介绍标签 / 编辑入口各只出现一次（不留空壳） ───────────────── */
    const c9 = await page.evaluate(() => ({
      label: document.querySelectorAll('[data-testid="episode-focus-desc-label"]').length,
      edit: document.querySelectorAll('[data-testid="episode-edit"]').length,
      desc: document.querySelectorAll('[data-testid="episode-focus-desc"]').length,
    }))
    console.log('[bug616] C9:', JSON.stringify(c9))
    if (c9.label !== 1) fails.push(`C9: 「本集介绍」标签 ${c9.label} 处（应恒 1）`)
    if (c9.edit !== 1) fails.push(`C9: 本集编辑入口 ${c9.edit} 处（应恒 1）`)
    if (c9.desc !== 1) fails.push(`C9: 介绍正文 ${c9.desc} 处（应恒 1）`)

    /* ── C10：反向证伪 —— 摘掉抽帧图 testid，C4 判据必须失败 ───────────── */
    const falsified = await page.evaluate(() => {
      const img = document.querySelector('[data-testid="episode-preview-probe"]')
      if (!img) return { applied: false }
      img.setAttribute('data-testid', 'episode-preview-probe-removed')
      const still = document.querySelector('[data-testid="episode-preview-probe"]')
      return { applied: true, c4WouldPass: !!still }
    })
    console.log('[bug616] C10:', JSON.stringify(falsified))
    if (!falsified.applied) fails.push('C10: 无法施加反向变异（抽帧图不存在）')
    else if (falsified.c4WouldPass) fails.push('C10: 摘掉 testid 后 C4 仍成立 ⇒ C4 恒绿')

    const shot = path.join(OUT_DIR, 'series-detail-616.png')
    await page.screenshot(shot)
    console.log('[bug616] shot:', shot)
  } finally {
    await browser.close()
  }

  console.log('\n=== summary ===')
  for (const n of notes) console.log('note:', n)
  if (fails.length) {
    console.error('FAILED', fails.length)
    for (const f of fails) console.error(' -', f)
    process.exit(2)
  }
  console.log('ALL PASS (C1..C10)')
}

main().catch((e) => {
  console.error('[bug616] FAILED:', e && e.stack ? e.stack : e)
  process.exit(2)
})
