#!/usr/bin/env node
/**
 * BUG-1148 复报（2026-11-27）双门验收：
 *   ①「修正归属」按钮必须固定在行尾 tail 动作簇，长标题时不得随 meta 行换行掉第二行；
 *   ② 相册展开到成员即止，成员行无 chevron / 无二级详情。
 *
 * 静态门：扫真实源码（剥注释），断言按钮在 tail 不在 status、成员行 expandable=false、
 *         唯一模板有 expandable 闸门；`--teeth` 注入旧实现必须判红。
 * 真栈门：dev 5180 可达时按 CDP 量按钮与标题的同一水平带坐标，点开相册核对成员行
 *         不存在二级展开；不可达时只 SKIP 真栈门，静态门照常判。
 *
 * 运行：node verify/verify_bug1148_tg_ui.cjs [--teeth]
 * 退出码：0 通过；1 断言失败；2 牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const net = require('net')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components')
const OUT = path.join(__dirname, 'evidence', 'BUG-1148')
const FILTER = path.join(SRC, 'TgFilterPanel.tsx')
const MEDIA = path.join(SRC, 'tg', 'TgMediaCard.tsx')

const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
  return ok
}
function stripComments(txt) {
  return txt
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
}
function between(text, from, to, start = 0) {
  const a = text.indexOf(from, start)
  if (a < 0) return ''
  const b = text.indexOf(to, a + from.length)
  return b < 0 ? '' : text.slice(a, b)
}

/** 静态判据；返回违规数组，供牙齿复用。 */
function scan(filter, media) {
  const f = stripComments(filter)
  const m = stripComments(media)
  const errs = []
  const need = (id, ok, msg) => { if (!ok) errs.push(`${id} ${msg}`) }

  const statusSeg = between(f, 'status={', 'lead={')
  need('S1', statusSeg.length > 0 && !statusSeg.includes('tg-filter-reingest'),
    '「修正归属」仍在 status meta 行（长标题会随 flex-wrap 掉第二行）')

  const leadAt = f.indexOf('lead={')
  const tailSeg = between(f, 'tail={', '/>', leadAt)
  need('S2', tailSeg.includes('tg-filter-reingest') && tailSeg.includes('shrink-0'),
    '「修正归属」未进入固定行尾 tail 动作簇')

  need('S3', f.includes('expandable={false}'), '入库面成员行未关闭可展开能力')
  need('S4', !f.includes('memberExpanded') && !f.includes('tg-filter-member-detail'),
    '成员二级 state / 详情节点仍存在（展开到成员即止被破坏）')
  need('S5', m.includes('expandable = true') && m.includes('{expandable ? ('),
    '唯一模板缺 expandable 闸门（成员行无法通过模板终止展开）')
  need('S6', m.includes('{titleBlock}'), '标题/meta 块未复用同一 JSX（会长出第二套布局）')
  return errs
}

function tcpOpen(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port })
    const done = (ok) => { s.destroy(); resolve(ok) }
    s.setTimeout(700)
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
    s.once('timeout', () => done(false))
  })
}

async function liveChecks() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeoutMs: 60000 })
    await sleep(3200)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await sleep(4500)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const ruleInfo = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      const counts = rows.map((r) => r.querySelector('[data-testid="tg-filter-hits-count"]')?.textContent ?? '')
      const idx = counts.findIndex((s) => /[1-9]/.test(s))
      rows[idx < 0 ? 0 : idx]?.querySelector('button')?.click()
      return { rows: rows.length, counts: counts.slice(0, 8), picked: idx < 0 ? 0 : idx }
    })
    console.log(`[info] filter rules: ${JSON.stringify(ruleInfo)}`)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-panel"]'),
      { timeout: 20000 },
    )
    let reingest = 0
    for (let i = 0; i < 12 && !reingest; i++) {
      await sleep(1400)
      reingest = await page.evaluate(() =>
        document.querySelectorAll('[data-testid="tg-filter-reingest"]').length)
    }
    record('L0 真栈存在「修正归属」按钮（几何判据前提）', reingest > 0, `n=${reingest}`)

    if (reingest > 0) {
      const geo = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="tg-filter-reingest"]')
        const row = btn?.closest('[data-card-shell="row"]')
        const title = row?.querySelector('p')
        const b = btn?.getBoundingClientRect()
        const t = title?.getBoundingClientRect()
        return {
          inMeta: !!btn?.closest('[class*="gap-x-2"]'),
          dy: b && t ? Math.abs(b.top - t.top) : -1,
          rightOfTitle: b && t ? b.left >= t.right - 10 : false,
        }
      })
      record('L1 按钮不在 meta 行', !geo.inMeta, `inMeta=${geo.inMeta}`)
      record('L2 按钮与标题同一水平带（不换行掉第二行）', geo.dy >= 0 && geo.dy <= 16, `dy=${geo.dy}`)
      record('L3 按钮位于标题右侧行尾', geo.rightOfTitle, `right=${geo.rightOfTitle}`)
      await page.screenshot(path.join(OUT, 'L_reingest_tail.png'))
    }

    await page.evaluate(() => {
      const group = [...document.querySelectorAll('[data-testid="tg-filter-group"]')]
        .find((g) => g.querySelector('[data-testid="tg-filter-reingest"]'))
      group?.querySelector('button[data-message-id]')?.click()
    })
    await sleep(900)
    const leaf = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-member-row"]')]
      const shellOf = (r) => r.closest('[data-card-shell="row"]')
      return {
        members: rows.length,
        clickableTitle: rows.filter((r) =>
          shellOf(r)?.querySelector('button[data-message-id], button[aria-expanded]')).length,
        details: document.querySelectorAll('[data-testid="tg-filter-member-detail"]').length,
        thumbs: rows.filter((r) =>
          shellOf(r)?.querySelector('[data-testid="tg-thumb"]')).length,
        openInApp: rows.filter((r) =>
          shellOf(r)?.querySelector('[data-card-action="openInApp"]')).length,
      }
    })
    record('L4 相册展开出成员行（非恒绿前提）', leaf.members > 0, `n=${leaf.members}`)
    if (leaf.members > 0) {
      record('L5 成员行无 chevron / 展开热区', leaf.clickableTitle === 0,
        `clickable=${leaf.clickableTitle}`)
      record('L6 成员行无二级详情节点', leaf.details === 0, `details=${leaf.details}`)
      record('L7 成员行保留缩略图与定位出口', leaf.thumbs === leaf.members && leaf.openInApp === leaf.members,
        `thumbs=${leaf.thumbs} links=${leaf.openInApp}`)
      await page.screenshot(path.join(OUT, 'L_member_leaf.png'))
    }
    const errs = page.pageErrors()
    record('L8 无页面运行时错误', errs.length === 0, `n=${errs.length}`)
  } finally {
    await browser.close()
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const filter = fs.readFileSync(FILTER, 'utf8')
  const media = fs.readFileSync(MEDIA, 'utf8')
  const errs = scan(filter, media)
  for (const e of errs) record(e.split(' ')[0], false, e.slice(3))

  if (process.argv.includes('--teeth')) {
    const TEETH = [
      { name: 'T1 把「修正归属」塞回 meta 行', mutate: (t) =>
        t.replace('status={', 'status={<span data-testid="tg-filter-reingest" /> ') },
      { name: 'T2 成员行恢复可二级展开', mutate: (t) =>
        t.replace('expandable={false}', 'expandable={true}') },
      { name: 'T3 恢复成员二级详情节点', mutate: (t) =>
        t.replace('tg-filter-member-row', 'tg-filter-member-detail') },
    ]
    let badTeeth = 0
    for (const tooth of TEETH) {
      const red = scan(tooth.mutate(filter), media).length > 0
      console.log(`${red ? '[ok  ]' : '[FAIL]'} ${tooth.name}`)
      if (!red) badTeeth++
    }
    if (badTeeth) {
      console.error(`teeth invalid: ${badTeeth}/${TEETH.length}`)
      process.exit(2)
    }
  }

  if (await tcpOpen('127.0.0.1', 5180)) await liveChecks()
  else console.log('[SKIP] dev 5180 不可达，真栈几何门跳过（静态门已执行）')

  const failed = results.filter((r) => !r.ok)
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
    at: new Date().toISOString(), results,
  }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`)
  if (failed.length) process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
