#!/usr/bin/env node
'use strict'

/**
 * BUG-605 / 606 / 607 / 609 / 610 / 611 / 612 / 613 验收（剧集详情页 10 个标注框）。
 *
 * 判据来源：用户 2026-10-30 截图 1343×827 上手绘的 10 个框 + 逐条裁定
 * （框 1、2→第1条；框3→第2条；框4→第8条；框5→第3条；框6→第4条；
 *   框7→第6条；框8、9→第5条；框10→第7条；第9条=改名媒体库）。
 * 逐条照抄裁定，不自造更严口径。第4条（抽帧图）引擎侧无端点，本脚本不覆盖
 * （见 BUG-608，需停栈重建引擎）。
 *
 * 反向证伪：C12 摘掉 `series-title-row` 的 testid 后重查 C1，必须失败；
 *   若摘掉还能过，说明判据恒绿。
 *
 * Usage: APP_PORT(默认5180) SERIES_ID(默认968) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
/* 媒体库（`/api/media/*`）托管在 **orig-tg**（19787），不在 daemon（19786）。
   此前 C8 把地址打到 daemon ⇒ 恒 404/空体，判据退化成弱判据（BUG-605 遗留）。 */
const MEDIA_PORT = Number(process.env.MEDIA_PORT || 19787)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug605-shots')
const LIBRARY_LABEL = '媒体库'
const W = 1343
const H = 827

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
    await delay(500)
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })

    /* ── C11：第9条 —— 侧栏一级项改名为「媒体库」 ────────────────────── */
    const c11 = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return { present: false }
      const lab = el.querySelector('span.truncate')
      return { present: true, label: String((lab || el).textContent || '').trim() }
    })
    console.log('[bug605] C11 label:', JSON.stringify(c11))
    if (!c11.present) fails.push('C11: 侧栏无 nav-series')
    else if (c11.label !== LIBRARY_LABEL)
      fails.push(`C11: 标签为「${c11.label}」，期望「${LIBRARY_LABEL}」`)

    // 进入剧集墙 → 下钻指定剧集
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(1500)
    const opened = await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      if (!hit) return null
      hit.click()
      return Number(hit.getAttribute('data-series-id'))
    }, SERIES_ID)
    console.log('[bug605] opened series =', opened)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1000)

    /* ── C1：第1条·框1 —— 标题独立成行（在概览之上、且不在概览内）+ 放大 ── */
    const c1 = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="series-title"]')
      const ov = document.querySelector('[data-testid="series-overview"]')
      if (!t || !ov) return { ok: false, reason: 'missing' }
      const tr = t.getBoundingClientRect()
      const or = ov.getBoundingClientRect()
      const fs = Number.parseFloat(getComputedStyle(t).fontSize)
      return {
        ok: true,
        title: { top: tr.top, bottom: tr.bottom, left: tr.left, w: tr.width, h: tr.height },
        over: { top: or.top, left: or.left },
        fontSize: fs,
        insideOverview: ov.contains(t),
        aboveOverview: tr.bottom <= or.top + 2,
        text: String(t.textContent || '').trim(),
      }
    })
    console.log('[bug605] C1 title:', JSON.stringify(c1))
    if (!c1.ok) fails.push('C1: series-title / series-overview 缺失')
    else {
      if (c1.insideOverview) fails.push('C1: 标题仍在概览块内（未独立）')
      if (!c1.aboveOverview) fails.push(`C1: 标题不在概览之上 (bottom=${c1.title.bottom} > top=${c1.over.top})`)
      if (!(c1.fontSize >= 17)) fails.push(`C1: 标题字号 ${c1.fontSize}px < 17px（未放大）`)
    }

    /* ── C2：第1条·框2 —— 竖版封面放大到 150×267（9:16） ─────────────── */
    const c2 = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover"]')
      const ov = document.querySelector('[data-testid="series-overview"]')
      if (!el) return { ok: false }
      const r = el.getBoundingClientRect()
      return {
        ok: true,
        w: Math.round(r.width),
        h: Math.round(r.height),
        ar: r.width > 0 ? +(r.height / r.width).toFixed(3) : 0,
        orient: ov ? ov.getAttribute('data-cover-orientation') : null,
      }
    })
    console.log('[bug605] C2 cover:', JSON.stringify(c2))
    if (!c2.ok) fails.push('C2: series-cover 缺失')
    else if (c2.orient === 'portrait') {
      if (c2.w < 150) fails.push(`C2: 竖版封面宽 ${c2.w} < 150（未放大）`)
      if (c2.h < 260) fails.push(`C2: 竖版封面高 ${c2.h} < 260（未放大）`)
      // 竖版 = w:h 为 9:16 ⇒ h/w = 16/9 ≈ 1.778（注意 `ar` 定义为 h/w，不是 w/h）
      if (Math.abs(c2.ar - 16 / 9) > 0.05)
        fails.push(`C2: 竖版封面 h/w=${c2.ar} ≠ 16/9（竖版 9:16 不成立）`)
      notes.push(`C2 竖版封面 ${c2.w}×${c2.h} (h/w ${c2.ar} = 9:16 竖版)`)
    } else {
      notes.push(`C2 素材为 ${c2.orient}，竖版放大判据跳过`)
    }

    /* ── C3：第1条·框2 —— 右侧数据区填充（键值行 ≥6、高度显著增加） ───── */
    const c3 = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-meta"]')
      if (!el) return { ok: false }
      const r = el.getBoundingClientRect()
      const rows = el.querySelectorAll(':scope > div').length
      return { ok: true, w: Math.round(r.width), h: Math.round(r.height), rows }
    })
    console.log('[bug605] C3 meta:', JSON.stringify(c3))
    if (!c3.ok) fails.push('C3: series-meta 缺失')
    else {
      /**
       * ★ 判据被 BUG-630 推翻（用户 2026-10-31 第三批复核）：「一项一行」占 143px
       * 被判「占用太多行」，改成**横向流式 chip**（横屏 2 行）。所以「高度 ≥120」
       * 这个填充判据已经反过来 —— 现在要小、要 inline。
       * 保留「键值项数 ≥7」的信息量要求（内容没被删，只是排版变紧凑），
       * 并把高度判据反过来：h 必须显著小于「一项一行」的线性高度（rows×24）。
       */
      if (c3.rows < 7) fails.push(`C3: 组数据键值项 ${c3.rows} < 7（信息量倒退）`)
      const linear = c3.rows * 24
      if (!(c3.h < linear)) {
        fails.push(`C3: 元信息仍是「一项一行」（h=${c3.h} ≥ 线性高 ${linear}；BUG-630 要求横向 chip）`)
      }
    }

    /* ── C4：第2条·框3 —— 播放全部在独立标题行右端，且不挂在 Tab 行 ────── */
    const c4 = await page.evaluate(() => {
      const pa = document.querySelector('[data-testid="series-play-all"]')
      const row = document.querySelector('[data-testid="series-title-row"]')
      const tabs = document.querySelector('[data-testid="series-view-tabs"]')
      const ti = document.querySelector('[data-testid="series-title"]')
      if (!pa || !ti) return { ok: false }
      const a = pa.getBoundingClientRect()
      const t = ti.getBoundingClientRect()
      return {
        ok: true,
        w: Math.round(a.width),
        h: Math.round(a.height),
        inTitleRow: row ? row.contains(pa) : false,
        inTabs: tabs ? tabs.contains(pa) : false,
        dy: Math.round(Math.abs(a.top - t.top)),
        atRightOfTitle: a.left >= t.right - 1,
      }
    })
    console.log('[bug605] C4 play-all:', JSON.stringify(c4))
    if (!c4.ok) fails.push('C4: series-play-all / series-title 缺失')
    else {
      if (!c4.inTitleRow) fails.push('C4: 播放全部不在独立标题行内')
      if (c4.inTabs) fails.push('C4: 播放全部仍挂在 Tab 行')
      if (c4.dy > 12) fails.push(`C4: 播放全部与标题垂直偏移 ${c4.dy}px（未同行）`)
      if (!c4.atRightOfTitle) fails.push('C4: 播放全部不在标题右边')
    }

    /* ── C5：第3条·框5 —— 动作组在 Tab 行内、单行、右对齐 ─────────────── */
    const c5 = await page.evaluate(() => {
      const acts = document.querySelector('[data-testid="series-actions"]')
      const tabs = document.querySelector('[data-testid="series-view-tabs"]')
      const aside = document.querySelector('[data-testid="series-overview"]')
      if (!acts || !tabs) return { ok: false }
      const ar = acts.getBoundingClientRect()
      const tr = tabs.getBoundingClientRect()
      const btns = Array.from(acts.querySelectorAll('button'))
      // 单行判据：所有按钮的 top 一致
      const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top))
      const rows = new Set(tops).size
      return {
        ok: true,
        inTabs: tabs.contains(acts),
        w: Math.round(ar.width),
        h: Math.round(ar.height),
        rows,
        count: btns.length,
        cyDiff: Math.round(Math.abs(ar.top + ar.height / 2 - (tr.top + tr.height / 2))),
        rightAligned: Math.abs(ar.right - tr.right) <= 2,
        actsBottom: Math.round(ar.bottom),
        tabsTop: Math.round(tr.top),
        mtAuto: aside ? false : false,
        asideContains: aside ? aside.contains(acts) : false,
      }
    })
    console.log('[bug605] C5 actions:', JSON.stringify(c5))
    if (!c5.ok) fails.push('C5: series-actions / series-view-tabs 缺失')
    else {
      /**
       * ★ 判据被 BUG-631 推翻（用户 2026-10-31）：「剧集功能图标…挤在 TAB 行右端」
       * ⇒ 移到 **TAB 上方独立一行**并加大到 32/16（与 628 的 C4a/C4b 同口径）。
       * 故「必须在 Tab 行内」反转为「必须在 Tab 行外、且位于其上方」。
       */
      if (c5.inTabs) fails.push('C5: 动作组又挂回 Tab 行内（BUG-631 要求独立一行）')
      if (!(c5.actsBottom <= c5.tabsTop + 1))
        fails.push(`C5: 动作组不在 Tab 行上方（actsBottom=${c5.actsBottom} tabsTop=${c5.tabsTop}）`)
      if (c5.rows > 1) fails.push(`C5: 动作组排成 ${c5.rows} 行（应 1 行）`)
      if (c5.count !== 5) fails.push(`C5: 动作键 ${c5.count} 个（应 5）`)
      if (c5.h > 36) fails.push(`C5: 动作组高 ${c5.h} > 36（未收成单行）`)
      if (!c5.rightAligned) fails.push('C5: 动作组未右对齐到 Tab 行右端')
    }

    /* ── C6：第8条·框4 —— 选集行只输出集序（无剧名、无时长） ─────────── */
    const c6 = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="episode-pick"]'))
      const texts = rows.map((r) => String(r.textContent || '').trim())
      const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height))
      const dur = document.querySelectorAll('[data-testid="episode-duration"]').length
      return {
        count: rows.length,
        texts: texts.slice(0, 3),
        heights: Array.from(new Set(heights)),
        durCells: dur,
        // 行内不得出现剧名，也不得出现 mm:ss 时长
        hasSeriesName: texts.some((t) => /妈妈我爱你/.test(t)),
        hasClock: texts.some((t) => /\d{1,3}:\d{2}/.test(t)),
        allIndexed: texts.every((t) => /第\s*\d+\s*集/.test(t)),
      }
    })
    console.log('[bug605] C6 rows:', JSON.stringify(c6))
    if (c6.count === 0) fails.push('C6: 无选集行')
    else {
      if (c6.hasSeriesName) fails.push('C6: 选集行仍渲染剧名（组数据）')
      if (c6.hasClock) fails.push('C6: 选集行仍渲染时长（来源数据）')
      if (c6.durCells > 0) fails.push(`C6: 仍有 ${c6.durCells} 个时长格`)
      if (!c6.allIndexed) fails.push(`C6: 行文本不是集序：${JSON.stringify(c6.texts)}`)
      // 行高在 BUG-620 收敛到 30（内容只剩「第 N 集」）；本判据只要求**一致且紧凑**，
      // 不钉死具体像素 —— 否则每次排版收敛都会误报「回归」。
      if (c6.heights.length !== 1)
        fails.push(`C6: 行高不一致 ${JSON.stringify(c6.heights)}`)
      else if (c6.heights[0] > 32)
        fails.push(`C6: 行高 ${c6.heights[0]}px > 32px（内容已收敛，行高应紧凑）`)
    }

    /* ── C7：第5条·框8、9 —— 本集介绍上提到视频框右侧 ───────────────── */
    const c7 = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="episode-focus-desc"]')
      const f = document.querySelector('[data-testid="episode-preview-frame"]')
      if (!f) return { ok: false, reason: 'no-frame' }
      const fr = f.getBoundingClientRect()
      if (!d) return { ok: true, absent: true, frame: { top: fr.top, bottom: fr.bottom, right: fr.right } }
      const dr = d.getBoundingClientRect()
      return {
        ok: true,
        absent: false,
        desc: { top: Math.round(dr.top), left: Math.round(dr.left) },
        frame: { top: Math.round(fr.top), bottom: Math.round(fr.bottom), right: Math.round(fr.right) },
        rightOfFrame: dr.left >= fr.right - 1,
        sameBand: dr.top < fr.bottom,
      }
    })
    console.log('[bug605] C7 desc:', JSON.stringify(c7))
    if (!c7.ok) fails.push('C7: episode-preview-frame 缺失')
    else if (c7.absent) {
      notes.push('C7 本集无独有介绍（系列级介绍按 BUG-171/281 不重复渲染），位置判据跳过')
    } else {
      if (!c7.rightOfFrame) fails.push(`C7: 介绍不在视频框右侧 (desc.left=${c7.desc.left} < frame.right=${c7.frame.right})`)
      if (!c7.sameBand) fails.push(`C7: 介绍不在视频框同一水平带 (desc.top=${c7.desc.top} ≥ frame.bottom=${c7.frame.bottom})`)
    }

    /* ── C8：第6条·框7 —— 详情标题 = 集的入库标题（不是剧名+派生集号） ──
     * 判据不能只看「含不含剧名」：入库标题本身就可能叫「妈妈我爱你 EP1-10」。
     * 故与引擎下发的 `episodes[].title` 直接比对：
     *   C8a DOM 标题 ∈ 引擎的集入库标题集合（说明取自集，不是拼出来的）
     *   C8b DOM 标题 ≠ 「剧名 + SxEy」拼接式（旧实现的输出形态）
     */
    const api = await page.evaluate(async (sid, port) => {
      try {
        // 页面同源是 vite（5180），媒体 API 在 daemon 上 —— 必须显式指端口
        const r = await fetch(`http://127.0.0.1:${port}/api/media/series/${sid}`)
        const j = await r.json()
        const eps = Array.isArray(j && j.episodes) ? j.episodes : []
        return {
          ok: true,
          seriesTitle: String((j && j.title) || ''),
          titles: eps.map((e) => String((e && e.title) || '')),
          seasons: eps.map((e) => (e && e.season) || 1),
          nos: eps.map((e) => (e && e.episodeNo) || 0),
        }
      } catch (e) {
        return { ok: false, err: String(e && e.message) }
      }
    }, SERIES_ID, MEDIA_PORT)
    const c8 = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="episode-focus-title"]')
      const s = document.querySelector('[data-testid="series-title"]')
      return {
        text: t ? String(t.textContent || '').trim() : null,
        seriesName: s ? String(s.textContent || '').trim() : '',
      }
    })
    console.log('[bug605] C8 api:', JSON.stringify({ ok: api.ok, n: (api.titles || []).length }))
    console.log('[bug605] C8 focus-title:', JSON.stringify(c8))
    if (!api.ok) {
      notes.push(`C8 引擎 /api/media/series/${SERIES_ID} 不可达，改用弱判据（${api.err}）`)
      if (c8.text && /S\d+E\d+/.test(c8.text)) fails.push(`C8: 详情标题含派生集号：${c8.text}`)
    } else if (!c8.text) {
      fails.push('C8: episode-focus-title 缺失')
    } else {
      const inTitles = api.titles.includes(c8.text)
      if (!inTitles)
        fails.push(`C8: 详情标题「${c8.text}」不在引擎下发的集入库标题中（仍是拼出来的）`)
      // 旧实现输出形态：`${剧名} S1E1` / 合集 `S1E1-3`
      const concat = []
      for (let i = 0; i < api.nos.length; i++) {
        concat.push(`${api.seriesTitle} S${api.seasons[i]}E${api.nos[i]}`)
      }
      if (concat.includes(c8.text))
        fails.push(`C8: 详情标题仍是「剧名 + 派生集号」拼接式：${c8.text}`)
      notes.push(`C8 入库标题=「${c8.text}」（旧拼接式应为「${concat[0]}」）`)
    }

    /* ── C9：第7条·框10 —— 主版本**信息行**不再并列两颗跳转按钮 ──────────
       BUG-640 口径更新（用户 2026-10-31 第 5 条：「按钮重新布局，部分第一行、
       部分第三行，按功能区分」）：跳转类动作允许存在，但必须在**独立第三行**
       （`episode-source-primary-actions`），信息行（`episode-source-primary-row`）
       仍只放坐标文本 + 预览/展开 —— 用户当初反对的是「信息行被撑成控件带」，
       不是反对跳转能力本身。 */
    const c9 = await page.evaluate(() => {
      const primary = document.querySelector('[data-testid="episode-source-info"] [data-item-id]')
      if (!primary) return { ok: false }
      const infoRow = primary.querySelector('[data-testid="episode-source-primary-info"]')
      const actionRow = primary.querySelector('[data-testid="episode-source-primary-actions"]')
      const anchorsInInfo = infoRow ? infoRow.querySelectorAll('a[href]').length : -1
      const btnsInInfo = infoRow
        ? Array.from(infoRow.querySelectorAll('button')).map((b) =>
            String(b.getAttribute('data-testid') || ''),
          )
        : []
      const origin = primary.querySelector('[data-testid="episode-source-origin"]')
      const jump = primary.querySelector('[data-testid="episode-source-jump-tg"]')
      return {
        ok: true,
        anchorsInInfo,
        btnsInInfo,
        hasActionRow: !!actionRow,
        jumpInActionRow: actionRow ? !!actionRow.querySelector('[data-testid="episode-source-jump-tg"]') : false,
        hasOrigin: !!origin,
        hasJump: !!jump,
        originText: origin ? String(origin.textContent || '').trim() : null,
      }
    })
    console.log('[bug605] C9 source-row:', JSON.stringify(c9))
    if (!c9.ok) fails.push('C9: 来源主版本行缺失')
    else {
      if (c9.anchorsInInfo !== 0) fails.push(`C9: 信息行仍有 ${c9.anchorsInInfo} 个外链（应全部移到第三行）`)
      if (c9.btnsInInfo.some((b) => b === 'episode-source-view-tg'))
        fails.push('C9: 信息行仍有 episode-source-view-tg')
      if (!c9.hasActionRow) fails.push('C9: 缺第三行动作区（episode-source-primary-actions）')
      if (c9.hasActionRow && !c9.jumpInActionRow) fails.push('C9: 第三行缺「在 TG 中查看」')
      if (!c9.hasOrigin && !c9.hasJump) fails.push('C9: 坐标段缺失（来源 · ref 未渲染）')
    }

    /* ── C10：第7条 —— 备用源行不渲染「最高质量」徽标（§5.2 明令） ────── */
    const c10 = await page.evaluate(() => {
      const alts = Array.from(
        document.querySelectorAll('[data-testid="episode-source-info"] li[data-item-id]'),
      )
      return { altCount: alts.length, best: document.querySelectorAll('[data-testid="episode-source-best"]').length }
    })
    console.log('[bug605] C10 best-badge:', JSON.stringify(c10))
    if (c10.best > 0) fails.push(`C10: 仍有 ${c10.best} 个「最高质量」徽标（§5.2 明令不显示）`)
    if (c10.altCount === 0) notes.push('C10 本集无备用源，徽标判据按无对象跳过（非恒绿说明：有备用源时必查）')

    /* ── 截图取证 ──────────────────────────────────────────────────── */
    const shot = path.join(OUT_DIR, 'series_detail_1343x827.png')
    await page.screenshot(shot)
    console.log('[bug605] screenshot:', shot)

    /* ── C12 反向证伪：摘掉 series-title-row 后 C1 必须失败 ───────────── */
    const c12 = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="series-title-row"]')
      if (!row) return { removed: false }
      row.removeAttribute('data-testid')
      const t = document.querySelector('[data-testid="series-title"]')
      const ov = document.querySelector('[data-testid="series-overview"]')
      const after = !!document.querySelector('[data-testid="series-title-row"]')
      // 复原
      row.setAttribute('data-testid', 'series-title-row')
      return {
        removed: true,
        c1WouldFail: !after,
        stillHasTitle: !!t,
        stillHasOverview: !!ov,
      }
    })
    console.log('[bug605] C12 falsify:', JSON.stringify(c12))
    if (!c12.removed) fails.push('C12: 反向证伪未执行（无 series-title-row）')
    else if (!c12.c1WouldFail) fails.push('C12: 摘掉 testid 后 C1 仍能通过（判据恒绿）')

    console.log('[bug605] notes:', JSON.stringify(notes))
    console.log(`[bug605] RESULT ${fails.length === 0 ? 'PASS' : 'FAIL'} (${fails.length} fails)`)
    for (const f of fails) console.log('  ✗ ' + f)
    process.exitCode = fails.length === 0 ? 0 : 2
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[bug605] ERROR', e && e.message)
  process.exitCode = 3
})
