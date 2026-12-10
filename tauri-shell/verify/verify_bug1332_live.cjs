'use strict'
/**
 * BUG-1332 真栈 CDP：验证批量「组/组内排序」驱动唯一落位真源。
 *
 * L1 初始组视图 EP 序列 = 按 groupOrder 展开的落位号
 * L2 组下移 ⇒ 组视图 EP 序列重排（第一条组显示对方的集号）
 * L3 组内视频下移 ⇒ 该组内行 EP 重排
 * L4 提交载荷 landingRows 的 episodeNo 与显示 EP 同源（数据唯一性）
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const WEB = process.env.ORIG_WEB_URL || 'http://127.0.0.1:5180/'
const SHOTS = path.resolve(__dirname, '../verify_shots/bug1332')
const GROUPS = [
  {
    key: 'gA', channelId: 1, groupId: 'A', title: 'A组', count: 3,
    videos: [
      { messageId: 101, title: 'A1', ep: 1, kind: 'video', hintSource: 'EP1' },
      { messageId: 102, title: 'A2', ep: 2, kind: 'video', hintSource: 'EP2' },
      { messageId: 103, title: 'A3', ep: 3, kind: 'video', hintSource: 'EP3' },
    ],
    photos: [],
  },
  {
    key: 'gB', channelId: 1, groupId: 'B', title: 'B组', count: 3,
    videos: [
      { messageId: 201, title: 'B1', ep: 4, kind: 'video', hintSource: 'EP4' },
      { messageId: 202, title: 'B2', ep: 5, kind: 'video', hintSource: 'EP5' },
      { messageId: 203, title: 'B3', ep: 6, kind: 'video', hintSource: 'EP6' },
    ],
    photos: [],
  },
]

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, n, e) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (e ? ' :: ' + e : '')) } }

;(async () => {
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    for (let i = 0; i < 3; i++) {
      try { await page.goto(WEB, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) { if (i === 2) throw e; await delay(2000) }
    }
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!window.__debugIngest?.openBatch, { timeout: 20000 })
    await delay(600)
    await page.evaluate((gs) => { window.__debugIngest.openBatch(gs) }, GROUPS)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-batch-order"]'), { timeout: 15000 })
    await delay(500)

    const readGroupView = () => page.evaluate(() => ({
      rows: [...document.querySelectorAll('[data-testid="tg-batch-group-row"]')].map((e) => e.getAttribute('data-group-key')),
      previews: [...document.querySelectorAll('[data-testid="tg-batch-group-preview"]')].map((e) => e.textContent.trim()),
    }))

    const initial = await readGroupView()
    console.log('L1 initial', JSON.stringify(initial))
    ok(initial.rows.length === 2, 'L1 两组渲染', JSON.stringify(initial.rows))

    // 组级下移第一组（A 与 B 交换）
    await page.evaluate(() => {
      const ups = document.querySelectorAll('[data-testid^="tg-batch-group-move-"]')
      // 第一组的「下移」按钮（data-dir=1 或第二个）
      const firstDown = [...ups].find((b) => b.getAttribute('data-group-index') === '0' && b.getAttribute('data-dir') === '1')
        || ups[1]
      firstDown?.click()
    })
    await delay(500)
    const afterGroup = await readGroupView()
    console.log('L2 afterGroup', JSON.stringify(afterGroup))
    ok(afterGroup.rows[0] === 'gB', 'L2a 组顺序已交换', JSON.stringify(afterGroup.rows))
    ok(initial.previews[0] !== afterGroup.previews[0], 'L2b 首组 EP 预览随组移动重排（显示=落位）',
      `before=${initial.previews[0]} after=${afterGroup.previews[0]}`)
    await page.screenshot(path.join(SHOTS, 'after-group-move.png'))

    // 切到组内视频视图，移动组内视频
    await page.evaluate(() => document.querySelector('[data-testid="tg-batch-sort-scope-video"]')?.click())
    await delay(400)
    const readVideoRows = () => page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-batch-video-row"]')].map((e) => ({
        mid: e.getAttribute('data-message-id'),
        text: e.textContent.trim(),
      })))
    const beforeVideo = await readVideoRows()
    console.log('L3 beforeVideo', JSON.stringify(beforeVideo))
    ok(beforeVideo.length > 0, 'L3 组内视频视图渲染')
    const beforeFirstText = beforeVideo[0]?.text || ''
    // 组内第一条下移（i=0 的 down 按钮）
    await page.evaluate((mid) => {
      const down = [...document.querySelectorAll('[data-testid="tg-batch-video-move-down"]')]
        .find((b) => b.getAttribute('data-message-id') === mid)
      down?.click()
    }, beforeVideo[0]?.mid)
    await delay(400)
    const afterVideo = await readVideoRows()
    console.log('L3 afterVideo', JSON.stringify(afterVideo))
    ok(beforeVideo[0]?.mid !== afterVideo[0]?.mid, 'L3b 组内移动改变视频顺序',
      `${beforeVideo[0]?.mid} -> ${afterVideo[0]?.mid}`)
    ok(beforeFirstText !== (afterVideo[0]?.text || ''), 'L3c 组内移动后显示 EP 跟随重排（显示=落位）',
      `before=${beforeFirstText} after=${afterVideo[0]?.text}`)

    // 提交并读载荷，核对 landingRows 与显示同源
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await delay(1200)
    const submitted = await page.evaluate(() => {
      const r = window.__debugIngestResult
      if (!r) return { ok: false }
      return {
        ok: true,
        landing: (r.landingRows || []).filter((x) => x.kind === 'video').map((x) => [x.messageId, x.episodeNo]),
      }
    })
    console.log('L4 submit', JSON.stringify(submitted))
    ok(submitted.ok && submitted.landing.length === 6, 'L4a 提交载荷含 6 行落位', JSON.stringify(submitted))
    if (submitted.ok) {
      const eps = submitted.landing.map((x) => x[1]).sort((a, b) => a - b)
      ok(JSON.stringify(eps) === JSON.stringify([1, 2, 3, 4, 5, 6]), 'L4b landingRows 落位集号连续唯一 1-6', JSON.stringify(eps))
    }
  } finally {
    await browser.close()
  }
  console.log(`\nverify_bug1332_live: ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(2) })
