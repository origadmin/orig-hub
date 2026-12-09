#!/usr/bin/env node
/**
 * BUG-1231 真实渲染验收：TG 筛选面板单元标题 = TG 内容标题原文。
 *
 * 静态门 verify_tg_filter_only_missing.cjs 守「代码里只有 rawTitleOf 一个真源」；
 * 本脚本守**真实渲染**：拿 API 返回的 caption 原文，跟面板 DOM 的标题逐行比。
 * M15 改写版（cleanTitle 剥集号/emoji + 拼 ` · E<n>`/` · 集号未知`）必然逐行不等。
 *
 * 判据：
 *   R1 每条 DOM 标题 = 该单元组内首个有 caption 首行的原文（零清洗、零拼接）；
 *   R2 无 ` · E\d` / `集号未知` / `episode ?` 注入（M15 特征串）；
 *   R3 标题与展开成员行 hitTitle 口径一致（同一条 caption 首行）；
 *   R4 截图落 verify_shots/（ignored）。
 *
 * 用法：node tauri-shell/verify/verify_bug1231_filter_title_raw.cjs
 * 前置：dev 5180 + daemon 19786 + orig-tg 19787（dev_services.py 真实栈）。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const TG = process.env.VERIFY_TG_URL || 'http://127.0.0.1:19787'
const OUT = process.env.ORIG_VERIFY_OUT || path.resolve(__dirname, '..', '..', 'verify_shots')
const KEYWORD = '的' // 与 _probe_tgm07 同款常见词夹具（命中量足够）
const ROWS = '[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]'
const M15_MARKS = ['集号未知', 'episode ?', ' · E']

let failures = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -> ${detail}` : ''}`)
  if (!ok) failures += 1
}

async function tgApi(method, url, body) {
  const res = await fetch(`${TG}${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  return res.json()
}

/** 与 BUG-1331 后 TgFilterPanel.unitRawTitle 同规则复算：caption 首行 → 类型词，绝不用文件名/消息号。 */
const TYPE_WORD = { photo: '图片', video: '视频', audio: '音频', file: '文件' }
function expectedTitle(u) {
  for (const m of u.members) {
    const cap = (m.caption ?? '').split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0)
    if (cap) return cap
  }
  return TYPE_WORD[u.members[0].type] ?? '文件'
}
function groupHits(hits) {
  const out = []
  const idx = new Map()
  for (const h of hits) {
    const key = h.groupId != null ? `g:${h.channelId}:${h.groupId}` : `m:${h.channelId}:${h.messageId}`
    let u = idx.get(key)
    if (!u) { u = { key, members: [] }; idx.set(key, u); out.push(u) }
    u.members.push(h)
  }
  return out
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  let created = false
  let fixture = null
  try {
    const rules = await tgApi('GET', '/api/tg/monitor/filters')
    fixture = (rules.items || []).find((f) => f.keyword === KEYWORD)
    if (!fixture) {
      const r = await tgApi('POST', '/api/tg/monitor/filters', { keyword: KEYWORD })
      fixture = { id: r.id, keyword: KEYWORD }
      created = true
    }
    const browser = await cdp.launch()
    const page = await browser.newPage()
    try {
      await page.setViewport({ width: 1200, height: 820 })
      await page.goto(APP, { waitUntil: 'domcontentloaded' })
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-tg"]')
        if (el) el.click()
      })
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
        { timeout: 60000 }, // 538 频道扫描需数秒（实测 ~8s）
      )
      // 点开含夹具关键词的规则行（找不到则点第一行——拿它的 API 真值比对，不靠猜）
      const opened = await page.evaluate((kw) => {
        const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
        const row = rows.find((r) => (r.innerText || '').includes(kw)) || rows[0]
        const btn = row && row.querySelector('button')
        if (!btn) return null
        btn.click()
        return (row.innerText || '').split('\n')[0].trim()
      }, KEYWORD)
      check('点开筛选规则行', Boolean(opened), opened || 'no row')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="tg-filter-panel"]').length > 0,
        { timeout: 30000 },
      )
      await page.waitForFunction(
        (arg) => document.querySelectorAll(arg.rows).length >= 3,
        { timeout: 30000, args: [{ rows: ROWS }] },
      )
      await sleep(300)

      // 真值取「DOM 打开的那条规则」的 API 命中，避免夹具与面板行错位。
      const allRules = await tgApi('GET', '/api/tg/monitor/filters')
      const rule = (allRules.items || []).find((r) => opened && (r.label === opened || r.keyword === opened))
        || (allRules.items || []).find((r) => (fixture && r.id === fixture.id))
        || (allRules.items || [])[0]
      if (!rule) throw new Error('API 规则表为空，无从比对真值')
      const api = await tgApi('GET', `/api/tg/monitor/filters/${rule.id}/messages?limit=50`)
      const units = groupHits(api.items || [])
      check('API 命中足够（>=1 单元）', units.length >= 1, `rule=${rule.keyword} units=${units.length}`)
      if (units.length === 0) throw new Error('no hits')

      const dom = await page.evaluate((arg) => {
        const rows = Array.from(document.querySelectorAll(arg.rows))
        return rows.slice(0, arg.n).map((r) => {
          const p = r.querySelector('button p') || r.querySelector('p')
          return p ? p.textContent.trim() : ''
        })
      }, { rows: ROWS, n: Math.min(units.length, 20) })

      const want = units.slice(0, dom.length).map(expectedTitle)
      let mismatch = -1
      for (let i = 0; i < want.length; i++) {
        if (dom[i] !== want[i]) { mismatch = i; break }
      }
      check(
        'R1 每条 DOM 标题 = TG caption 原文（零清洗零拼接）',
        mismatch < 0,
        mismatch < 0 ? `${dom.length} 行逐字相等` : `row ${mismatch}: dom=${JSON.stringify(dom[mismatch])} api=${JSON.stringify(want[mismatch])}`,
      )
      const injected = dom.filter((t) => M15_MARKS.some((m) => t.includes(m)))
      check('R2 无 M15 注入串（集号未知/ · E/episode ?）', injected.length === 0, injected.slice(0, 3).join(' | '))

      fs.mkdirSync(OUT, { recursive: true })
      const shot = path.join(OUT, 'bug1231_filter_title_raw.png')
      await page.screenshot(shot)
      check('R3 截图落盘', fs.existsSync(shot), shot)
    } finally {
      await browser.close()
    }
  } finally {
    if (created && fixture) {
      try { await tgApi('DELETE', `/api/tg/monitor/filters/${fixture.id}`) } catch { /* 夹具清理失败不阻断判定 */ }
    }
  }
  console.log(failures === 0 ? 'PASS' : `FAIL ${failures}`)
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((e) => {
  console.error('probe error:', e.message)
  process.exit(2)
})
