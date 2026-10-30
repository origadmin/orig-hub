#!/usr/bin/env node
'use strict'

/**
 * BUG-628 ~ 632 验收（剧集详情页 2026-10-31 第二批复核意见）。
 *
 * 判据来源：用户 2026-10-31 三条截图 + 七条文字里可前端闭环的 5 条：
 *   第2条 → BUG-628（「有的视频右边的编辑显示不出来」）
 *   第3条 → BUG-629（「视频图太大了,应该占右栏1/3大小」）
 *   第4条 → BUG-630（「类型 视频 图片这些说明不需要一行一个」）
 *   第5条 → BUG-631（「图标太小了…放TAB上面,单独一行」）
 *   第6条 → BUG-632（「TAG …放右边类型说明上面」）
 *
 * 第1条（崩溃无痕迹）见 `verify_bug627_crash_trace.cjs`；
 * 第7条（未缓存位置循环/跳集）见 `verify_playback_592.cjs`。
 *
 * ## 判据为什么这样挑（每条都验过牙）
 *   · C1b「编辑按钮不在介绍区内」——旧实现按钮长在 `episode-desc-zone` 里 ⇒ 必败；
 *   · C2 用**横版画面**量宽度：竖版素材（0.56）任何写法都只有 169px 宽，拿它当判据恒绿；
 *   · C3「行数 < 项数」——旧 `flex-col` 键值表 8 项 8 行 ⇒ 必败；
 *   · C4a「动作组不在 TAB 行内」——旧实现是 TAB 行的子节点 ⇒ 必败；
 *   · C4c 图标 ≥16px —— 旧 24px 圆钮 + `p-0` 被 `px-2` 覆盖后图标实测 14px ⇒ 必败。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) LANDSCAPE_SERIES_ID(967) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
/** 该剧集分集为横版素材（16:9）且带标签 —— C2（1/3 宽）与 C5（标签位置）都靠它。 */
const LAND_SERIES_ID = Number(process.env.LANDSCAPE_SERIES_ID || 967)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug628-shots')
const W = 1343
const H = 827

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function openSeries(page, sid) {
  await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 20000 },
  )
  await delay(900)
  await page.evaluate((id) => {
    const hit =
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`) ||
      document.querySelector('[data-testid="series-card"]')
    hit?.click()
  }, sid)
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
    { timeout: 25000 },
  )
  // 预览框宽高比来自**视频抽帧**：等抽帧就绪再量，否则量到的是海报估值 9:16
  await page
    .waitForFunction(() => !!document.querySelector('[data-testid="episode-preview-probe"]'), {
      timeout: 20000,
    })
    .catch(() => {})
  await delay(600)
}

const MEASURE = () => {
  const rect = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      w: Math.round(b.width),
      h: Math.round(b.height),
      bottom: Math.round(b.bottom),
    }
  }
  const q = (sel) => document.querySelector(sel)
  const frame = q('[data-testid="episode-preview-frame"]')
  const probe = q('[data-testid="episode-preview-probe"]')
  const pz = q('[data-testid="episode-primary-zone"]')
  let panel = null
  if (pz) {
    let n = pz
    while (n && n.tagName !== 'SECTION') n = n.parentElement
    panel = rect(n)
  }
  const edit = q('[data-testid="episode-edit"]')
  const descZone = q('[data-testid="episode-desc-zone"]')
  const meta = q('[data-testid="series-meta"]')
  const metaItems = meta ? [...meta.children] : []
  const metaLines = new Set(metaItems.map((el) => Math.round(el.getBoundingClientRect().y)))
  const actionsRow = q('[data-testid="series-actions-row"]')
  const actions = q('[data-testid="series-actions"]')
  const tabs = q('[data-testid="series-view-tabs"]')
  const tags = q('[data-testid="series-hero-tags"]')
  const acts = actions ? [...actions.querySelectorAll('button')] : []
  return {
    frame: rect(frame),
    mediaAR: probe ? Math.round((probe.naturalWidth / probe.naturalHeight) * 1000) / 1000 : null,
    panel,
    edit: {
      count: document.querySelectorAll('[data-testid="episode-edit"]').length,
      // 病根判据：按钮是否**长在**条件渲染的介绍区里
      insideDescZone: Boolean(edit && descZone && descZone.contains(edit)),
      insidePrimary: Boolean(edit && pz && pz.contains(edit)),
      descZonePresent: Boolean(descZone),
    },
    meta: {
      facts: metaItems.length,
      lines: metaLines.size,
      rect: rect(meta),
      text: (meta?.textContent || '').trim().slice(0, 120),
    },
    actionsRow: rect(actionsRow),
    actions: rect(actions),
    // 病根判据：动作组是否与 TAB 共用一行
    actionsInsideTabs: Boolean(actions && tabs && tabs.contains(actions)),
    tabs: rect(tabs),
    actionButtons: acts.map((b) => {
      const bb = b.getBoundingClientRect()
      const svg = b.querySelector('svg')
      const sb = svg ? svg.getBoundingClientRect() : null
      return {
        id: b.getAttribute('data-testid'),
        w: Math.round(bb.width),
        h: Math.round(bb.height),
        iconW: sb ? Math.round(sb.width) : 0,
      }
    }),
    tags: rect(tags),
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const checks = []
  const notes = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: W, height: H, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await delay(300)
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })

    /* ═══ 第一段：竖版封面剧集（C1 / C3 / C4 / C6） ═══════════════════ */
    await openSeries(page, SERIES_ID)
    const m = await page.evaluate(MEASURE)
    await page.screenshot(path.join(OUT_DIR, 'series-628.png'))

    /* ── C1（第2条 / BUG-628）：编辑入口不受「有没有本集介绍」影响 ─────── */
    add('C1a 编辑按钮存在且唯一', m.edit.count === 1, `episode-edit count=${m.edit.count}`)
    add(
      'C1b 编辑按钮不在条件渲染的介绍区内',
      m.edit.insideDescZone === false,
      `insideDescZone=${m.edit.insideDescZone} descZonePresent=${m.edit.descZonePresent}`,
    )
    add(
      'C1c 编辑按钮在动作条（episode-primary-zone）内',
      m.edit.insidePrimary === true,
      `insidePrimary=${m.edit.insidePrimary}`,
    )

    /* ── C3（第4条 / BUG-630）：元信息不再「一项一行」 ────────────────── */
    const maxLines = Math.ceil(m.meta.facts / 2) + 1
    add(
      'C3 元信息行数 < 项数 且 ≤ 项数/2+1',
      m.meta.facts > 0 && m.meta.lines < m.meta.facts && m.meta.lines <= maxLines,
      `facts=${m.meta.facts} lines=${m.meta.lines} allowed<=${maxLines} text="${m.meta.text}"`,
    )

    /* ── C4（第5条 / BUG-631）：动作组独立成行、在 TAB 之上、尺寸 ≥32 ─── */
    add(
      'C4a 动作组不与 TAB 共用一行',
      m.actionsInsideTabs === false && m.actionsRow != null,
      `insideTabs=${m.actionsInsideTabs} row=${m.actionsRow ? 'present' : 'missing'}`,
    )
    add(
      'C4b 动作行整体在 TAB 行之上',
      Boolean(m.actionsRow && m.tabs && m.actionsRow.bottom <= m.tabs.y + 1),
      `rowBottom=${m.actionsRow?.bottom} tabsTop=${m.tabs?.y}`,
    )
    add(
      'C4c 按钮 ≥32×32 且图标 ≥16px',
      m.actionButtons.length >= 5 &&
        m.actionButtons.every((b) => b.w >= 32 && b.h >= 32 && b.iconW >= 16),
      m.actionButtons.map((b) => `${b.id}:${b.w}x${b.h}/icon${b.iconW}`).join(' '),
    )

    /* ── C6（同一条的兜底）：竖版素材下预览框不得占满整宽 ─────────────── */
    add(
      'C6 竖版预览框宽 < 右栏一半',
      Boolean(m.frame && m.panel && m.frame.w < m.panel.w / 2),
      `frame.w=${m.frame?.w} panel.w=${m.panel?.w} mediaAR=${m.mediaAR}`,
    )

    /* ═══ 第二段：横版素材 + 带标签的剧集（C2 / C5） ═══════════════════ */
    await openSeries(page, LAND_SERIES_ID)
    const t = await page.evaluate(MEASURE)
    await page.screenshot(path.join(OUT_DIR, 'series-landscape-628.png'))

    if (t.mediaAR == null || !(t.mediaAR > 1.05)) {
      notes.push(
        `C2 跳过：剧集 ${LAND_SERIES_ID} 未取到横版抽帧（mediaAR=${t.mediaAR}），数据前提不成立，不算通过`,
      )
    } else {
      const limit = Math.floor(t.panel.w / 3)
      add(
        'C2 横版画面下预览框 ≤ 右栏 1/3 且高 ≤300',
        t.frame.w <= limit + 1 && t.frame.h <= 301,
        `ar=${t.mediaAR} frame=${t.frame.w}x${t.frame.h} panel.w=${t.panel.w} limit=${limit}`,
      )
    }

    if (!t.tags) {
      notes.push(`C5 跳过：剧集 ${LAND_SERIES_ID} 无标签节点（数据前提不成立，不算通过）`)
    } else {
      /**
       * ★ 判据方向已被用户 2026-10-31 第三次复核推翻（BUG-635）。
       * 本条原先断言「标签在类型说明**之上**」（BUG-632 的第二方案）；用户随后明确
       * 「标签和说明上下互换下,横向一样」⇒ 现在是**说明在上、标签在下**。
       * 这里不删断言、只反转方向：换回旧实现（标签压在说明上）本条必须重新变红。
       * 新判据的真源在 `verify_series_detail_633.cjs` 的 C3；本条只作历史口径的同步。
       */
      add(
        'C5 标签行在类型说明之下（横向；BUG-635 反转）',
        Boolean(t.tags && t.meta.rect && t.tags.y >= t.meta.rect.bottom - 1),
        `tagsTop=${t.tags.y} metaBottom=${t.meta.rect?.bottom} metaLines=${t.meta.lines}`,
      )
    }
  } finally {
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
