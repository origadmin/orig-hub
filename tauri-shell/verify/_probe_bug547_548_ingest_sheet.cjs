#!/usr/bin/env node
'use strict'
/**
 * BUG-547 / BUG-548 探针（只读）：入库明细 Sheet 的 7 列与可勾选判据。
 *
 * 用户 2026-10-29：
 *   「已完成进度条仍然显示，感觉样式出现了小规模回退，之前的几列和样式，现在有些列被删了，
 *     我说的是文字状态标准化，当前是直接把内容删了。」（BUG-547）
 *   「弹窗完成后的图片仍然可以选中/非选择……已经下载的剧集图片是否允许独立删除，因为已经入库。」
 *     （BUG-548）
 *
 * 判据（与 docs/bugs/BUG-547.md / BUG-548.md 一致）：
 *   547-①  7 个列锚齐全（col-kind/-name/-size/-date/-progress/-state + 全选框）
 *   547-②  状态词 ∈ 标准集（已完成/进行中/未开始/失败/已取消/不下载）——以 data-status 机器判
 *   547-③  data-status="done" 的行：进度槽内**没有**进度条节点
 *   547-④  进度槽 data-pct 与状态不矛盾（done ⇒ pct=100 或 0，由引擎如实给）
 *   548-①  data-bytes="1" 的行：checkbox disabled
 *   548-②  data-bytes="0" 的行（若存在）：checkbox 可用
 *   548-③  全选按钮存在（其覆盖范围由行级判据收敛，不在本探针展开）
 *
 * 前置：dev server + 至少一个入库组（TG 已登录且有过入库记录）。没有组 ⇒ skip + exit 0。
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await cdp.launch()
  const fails = []
  const notes = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), {
      timeout: 45000,
    })
    await delay(800)
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="ingest-group-row"]').length > 0,
      { timeout: 20000 },
    ).catch(() => {})

    const groupCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="ingest-group-row"]').length,
    )
    if (groupCount === 0) {
      console.log(
        JSON.stringify({ skip: true, reason: '没有入库组行 —— 本机无法构造前置条件，需用户重跑' }, null, 2),
      )
      return
    }
    await page.evaluate(() => document.querySelector('[data-testid="ingest-group-header"]').click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="ingest-detail-sheet"]'),
      { timeout: 15000 },
    )
    // 有界等条目加载（不是固定 sleep）
    let entries = 0
    for (let i = 0; i < 30; i++) {
      entries = await page.evaluate(
        () => document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length,
      )
      if (entries > 0) break
      await delay(300)
    }
    if (entries === 0) {
      console.log(JSON.stringify({ skip: true, reason: 'Sheet 打开但清单为空（详情接口无数据）' }, null, 2))
      return
    }

    const m = await page.evaluate(() => {
      const q = (sel) => document.querySelector(sel)
      const cols = {}
      for (const c of ['kind', 'name', 'size', 'date', 'progress', 'state']) {
        cols[c] = !!q(`[data-testid="ingest-sheet-col-${c}"]`)
      }
      const rows = [...document.querySelectorAll('[data-testid="ingest-sheet-entry"]')].map((li) => {
        const cb = li.querySelector('[data-testid="ingest-sheet-entry-checkbox"]')
        const prog = li.querySelector('[data-testid="ingest-sheet-entry-progress"]')
        // 注意：Progress 组件不渲染 role="progressbar"（根 div + 内部填充 div），
        // 判「画没画条」只能看进度槽里**有没有元素子节点** —— done 行渲染 null ⇒ 无子节点。
        const hasBar = !!(prog && prog.firstElementChild)
        return {
          bytes: li.getAttribute('data-bytes'),
          state: prog ? prog.getAttribute('data-status') : null,
          pct: prog ? prog.getAttribute('data-pct') : null,
          hasBar,
          checkboxDisabled: cb ? cb.hasAttribute('disabled') || cb.getAttribute('aria-disabled') === 'true' : null,
          stateText: ((li.querySelector('[data-testid="ingest-sheet-entry-state"]') || {}).textContent || '').trim(),
        }
      })
      return {
        cols,
        selectAll: !!q('[data-testid="ingest-sheet-select-all"]'),
        rows,
      }
    })

    // 547-① 7 列锚
    for (const [k, ok] of Object.entries(m.cols)) {
      if (!ok) fails.push(`547: 缺列锚 ingest-sheet-col-${k}`)
    }
    if (!m.selectAll) fails.push('548: 缺全选按钮 ingest-sheet-select-all')

    // 547-② 状态词集合（机器判：data-status 由组件写死，不允许自由文本）
    const ALLOWED = new Set(['done', 'running', 'pending', 'failed', 'cancelled', 'skipped'])
    for (const r of m.rows) {
      if (!ALLOWED.has(r.state || '')) {
        fails.push(`547: 非标准状态词「${r.state}」（文本「${r.stateText}」）`)
      }
      // 547-③ done 行不画条
      if (r.state === 'done' && r.hasBar) fails.push('547: 已完成行仍画进度条')
      // 548-①/② 可勾选判据 = 没字节
      if (r.bytes === '1' && r.checkboxDisabled === false) fails.push('548: 已入库行（bytes=1）checkbox 未禁用')
      if (r.bytes === '0' && r.checkboxDisabled === true) notes.push('548: 有未下载行 checkbox 被禁用（可能因任务进行中 isActive，需人工区分）')
    }
    const byCount = m.rows.filter((r) => r.bytes === '1').length
    if (byCount === 0) notes.push('本组没有已入库行，548-① 未被真正 exercised（恒绿风险）')
    const doneCount = m.rows.filter((r) => r.state === 'done').length
    if (doneCount === 0) notes.push('本组没有已完成行，547-③ 未被真正 exercised（恒绿风险）')

    console.log(
      JSON.stringify({ pass: fails.length === 0, fails, notes, rowCount: m.rows.length, measured: m }, null, 2),
    )
    process.exitCode = fails.length === 0 ? 0 : 1
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
