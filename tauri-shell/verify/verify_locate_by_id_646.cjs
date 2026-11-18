#!/usr/bin/env node
'use strict'

/**
 * BUG-646 验收：TG 跳转不再因「数据过老」失败（按 id 定点回源）。
 *
 * 用户 2026-10-31 第 3 条原话：
 *   「视频跳转经常因为数据过老跳转失败: 未能在 TG 面板定位到对应的来源消息
 *     （可能已被删除或不在可加载范围内）需要解决」
 *
 * 判据分两层（引擎契约 + UI 落地）：
 *   C1 引擎 `GET /api/tg/message/:chat/:msg` 对库里已存在的消息返回 200 且
 *      `item.id === 请求的 messageId`（定点取回的必须是**那一条**，不是邻居）；
 *   C2 对不存在的 id 返回 404（「没有」与「取不到」必须可辨）；
 *   C3 UI：从剧集详情点「在 TG 中查看」后，面板出现 `tg-located-pin` 或目标消息被高亮；
 *   C4 同一轮里不出现「未能在 TG 面板定位」的失败 toast（旧实现的稳态失败）。
 *
 * Usage: APP_PORT(5180) DAEMON_PORT(19786) SERIES_ID(485) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 485)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug646-shots')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let TG_PORT = null
async function tgPort() {
  if (TG_PORT) return TG_PORT
  for (let p = DAEMON_PORT; p < DAEMON_PORT + 8; p += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/tg/monitor/filters`)
      if (r.ok) {
        TG_PORT = p
        return p
      }
    } catch {
      /* 继续 */
    }
  }
  throw new Error('tg api not found in port range')
}

/** 取一个「库里有」的 (chatId, messageId) —— 用监控频道消息首条。
 *
 *  ⚠ 接口形状不统一：`/api/tg/monitor/channels` 回的是**裸数组**，而
 *  `/api/tg/monitor/messages` 回 `{items, hasMore}`。只认 `{items}` 的写法会让
 *  样本永远是空 → 脚本以「没有任何监控消息」退出，看起来像环境问题，
 *  实际是脚本读错了契约（这类假失败最耗时）。两种形状都收。
 */
const rows = (x) => (Array.isArray(x) ? x : x && Array.isArray(x.items) ? x.items : [])

async function sampleMessage() {
  const p = await tgPort()
  const chans = await (await fetch(`http://127.0.0.1:${p}/api/tg/monitor/channels`)).json()
  for (const ch of rows(chans)) {
    const chatId = ch.channelId ?? ch.chatId ?? ch.id
    if (!chatId) continue
    const page = await (
      await fetch(`http://127.0.0.1:${p}/api/tg/monitor/messages?channelId=${chatId}&limit=5`)
    ).json()
    const msg = rows(page)[0]
    if (msg && msg.messageId) {
      return { chatId, messageId: msg.messageId, caption: msg.caption || '' }
    }
  }
  return null
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  const notes = []

  const p = await tgPort()
  const sample = await sampleMessage()
  if (!sample) {
    console.error('没有任何监控消息可作样本，无法验收')
    process.exit(2)
  }

  /* ── C1 / C2：引擎契约 ─────────────────────────────────────── */
  const okRes = await fetch(`http://127.0.0.1:${p}/api/tg/message/${sample.chatId}/${sample.messageId}`)
  const okBody = await okRes.json().catch(() => ({}))
  add(
    'C1 定点取回：200 且 item.id 与请求的 messageId 一致',
    okRes.status === 200 && Number(okBody?.item?.id) === Number(sample.messageId),
    `status=${okRes.status} item.id=${okBody?.item?.id} want=${sample.messageId}`,
  )
  fs.writeFileSync(path.join(OUT_DIR, 'by-id-200.json'), JSON.stringify(okBody, null, 1))

  const missRes = await fetch(`http://127.0.0.1:${p}/api/tg/message/${sample.chatId}/999999999`)
  const missBody = await missRes.text()
  /**
   * 只认 404 会被「路由不存在」蒙混过关 —— 旧的 orig-tg 二进制没有这条路由，
   * axum 对未知路径同样回 404，于是 C2 会在**根本没实现**的机器上恒绿。
   * 所以必须同时核对响应体是本路由的 JSON（`error` 里写清 message not found），
   * 也就是「这条路由在」+「它判定没有这条消息」，两件事都得成立。
   */
  let missJson = null
  try {
    missJson = JSON.parse(missBody)
  } catch {
    /* 非 JSON = 不是本路由回的 */
  }
  add(
    'C2 不存在的 id → 404 且响应体是本路由的 JSON（区别于「没有这条路由」）',
    missRes.status === 404 && /message not found/i.test(String(missJson?.error ?? '')),
    `status=${missRes.status} body=${missBody.slice(0, 120)}`,
  )

  /* ── C3 / C4：UI 落地 ─────────────────────────────────────── */
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(700)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      hit?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1500)

    const jumped = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="episode-source-jump-tg"]')
      if (!btn) return false
      btn.click()
      return true
    })
    add('C3 前置：剧集详情存在「在 TG 中查看」入口并已点击', jumped, `clicked=${jumped}`)

    let state = null
    const t0 = Date.now()
    while (Date.now() - t0 < 40000) {
      state = await page.evaluate(() => ({
        pin: !!document.querySelector('[data-testid="tg-located-pin"]'),
        focused: !!document.querySelector('[data-tg-highlight="true"]'),
        toast: (document.querySelector('[data-testid="notification-toast"][data-kind="error"]')?.textContent || '').trim(),
        locating: !!document.querySelector('[data-testid="tg-locating"]'),
      }))
      if (state.pin || state.focused) break
      if (state.toast.includes('未能在 TG 面板定位')) break
      await delay(700)
    }
    await page.screenshot(path.join(OUT_DIR, 'locate-646.png'))
    add(
      'C3 跳转落地：出现定位卡或被高亮的目标消息',
      Boolean(state && (state.pin || state.focused)),
      `pin=${state?.pin} focused=${state?.focused} elapsed=${Math.round((Date.now() - t0) / 1000)}s`,
    )
    add(
      'C4 不再出现「未能在 TG 面板定位」失败提示',
      Boolean(state) && !state.toast.includes('未能在 TG 面板定位'),
      `toast="${state?.toast}"`,
    )
    notes.push(`定位卡=${state?.pin ? '是（不在本地历史范围内，已定点取回）' : '否（本地存量即命中）'}`)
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
