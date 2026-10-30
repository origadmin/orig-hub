#!/usr/bin/env node
'use strict'

/**
 * 诊断探针（不进 MANIFEST）：剧集详情页 2026-10-31 九条诉求的现状取证。
 *
 * 只测不判：把「标题行 / 播放全部 / Tab 行底边线 / 图标动作组 / 选集行高 /
 * 右栏预览框 / 抽帧产物 / 介绍块与动作条先后 / 按钮文案字数」全部量出来，
 * 并落一张 1343×827 截图，供人工与后续 verify 脚本对照。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) OUT(截图路径)
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT = process.env.OUT || path.join(os.tmpdir(), 'probe-616.png')
const W = 1343
const H = 827

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await cdp.launch()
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
      () => !!document.querySelector('[data-testid="series-title-row"]'),
      { timeout: 20000 },
    )
    // 抽帧是异步的：给解码 + canvas 留时间
    await delay(4000)

    const out = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return {
          x: +r.left.toFixed(1),
          y: +r.top.toFixed(1),
          w: +r.width.toFixed(1),
          h: +r.height.toFixed(1),
          bottom: +r.bottom.toFixed(1),
          right: +r.right.toFixed(1),
        }
      }
      const txt = (sel) => {
        const el = document.querySelector(sel)
        return el ? String(el.textContent || '').trim() : null
      }

      const tabsRow = document.querySelector('[data-testid="series-view-tabs"]')
      const tabsCs = tabsRow ? getComputedStyle(tabsRow) : null
      const actions = [...document.querySelectorAll('[data-testid="series-actions"] button')].map(
        (b) => {
          const r = b.getBoundingClientRect()
          const cs = getComputedStyle(b)
          return {
            label: String(b.getAttribute('data-testid') || ''),
            x: +r.left.toFixed(1),
            y: +r.top.toFixed(1),
            w: +r.width.toFixed(1),
            h: +r.height.toFixed(1),
            bottom: +r.bottom.toFixed(1),
            borderBottom: cs.borderBottomWidth + ' ' + cs.borderBottomColor,
          }
        },
      )

      const rows = [...document.querySelectorAll('[data-testid="episode-pick"]')].map((r) => {
        const b = r.getBoundingClientRect()
        return { h: +b.height.toFixed(1), y: +b.top.toFixed(1) }
      })

      const probe = document.querySelector('[data-testid="episode-preview-probe"]')
      const probeInfo = probe
        ? {
            naturalW: probe.naturalWidth,
            naturalH: probe.naturalHeight,
            srcHead: String(probe.getAttribute('src') || '').slice(0, 40),
            len: String(probe.getAttribute('src') || '').length,
          }
        : null

      const zone = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { y: +r.top.toFixed(1), h: +r.height.toFixed(1), bottom: +r.bottom.toFixed(1) }
      }

      const btns = [...document.querySelectorAll('[data-testid="episode-primary-zone"] button')].map(
        (b) => ({
          id: b.getAttribute('data-testid') || '',
          label: String(b.textContent || '').trim(),
        }),
      )

      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        titleRow: rect('[data-testid="series-title-row"]'),
        title: rect('[data-testid="series-title"]'),
        playAll: rect('[data-testid="series-play-all"]'),
        overview: rect('[data-testid="series-overview"]'),
        tabsRow: rect('[data-testid="series-view-tabs"]'),
        tabsBorderBottom: tabsCs
          ? {
              width: tabsCs.borderBottomWidth,
              color: tabsCs.borderBottomColor,
              paddingBottom: tabsCs.paddingBottom,
              height: tabsCs.height,
            }
          : null,
        actions,
        actionsGapToLine:
          actions.length && tabsRow
            ? +(tabsRow.getBoundingClientRect().bottom - actions[0].bottom).toFixed(1)
            : null,
        rows: { count: rows.length, first: rows[0] || null, heights: rows.map((r) => r.h) },
        picker: rect('[data-testid="episode-picker"]'),
        frame: rect('[data-testid="episode-preview-frame"]'),
        probeInfo,
        actionBar: zone('[data-testid="episode-action-secondary"]'),
        descZone: zone('[data-testid="episode-desc-zone"]'),
        descText: txt('[data-testid="episode-focus-desc"]'),
        descLabelCount: document.querySelectorAll('[data-testid="episode-focus-desc-label"]').length,
        editBtnCount: document.querySelectorAll('[data-testid="episode-edit"]').length,
        primaryBtns: btns,
        imageGroup: zone('[data-testid="episode-deck"], [data-testid="episode-group"]'),
        rightScroll: (() => {
          const sec = document.querySelector('[data-testid="episode-preview-frame"]')?.closest('section')
          return sec ? { h: +sec.getBoundingClientRect().height.toFixed(1), sh: sec.scrollHeight } : null
        })(),
      }
    })

    fs.writeFileSync(OUT.replace(/\.png$/, '.json'), JSON.stringify(out, null, 2), 'utf8')
    console.log(JSON.stringify(out, null, 2))
    await page.screenshot(OUT)
    console.log('[probe] shot:', OUT)
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] FAILED:', e && e.stack ? e.stack : e)
  process.exit(2)
})
