'use strict'
// 真实渲染验收：BUG-494 / 495 / 499（剧集/单集面板）
// 零依赖 CDP（自动探测 Edge），不依赖 playwright。
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19787'
const OUT = process.env.ORIG_SHOT_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'accept_494_495_499')
require('fs').mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

;(async () => {
  // 选一部「带来源」的可播分集剧集（detach 按钮仅在来源行渲染，需 ≥1 来源）
  const list = await (await fetch(`${API}/api/media/series`)).json()
  let target = null
  let targetEpId = null
  for (const s of (list.items || [])) {
    const d = await (await fetch(`${API}/api/media/series/${s.id}`)).json()
    const ep = (d.episodes || []).find((e) => e.kind !== 'photo' && (e.sources || []).length >= 1)
    if (ep) { target = { series: s, detail: d }; targetEpId = ep.id; break }
  }
  if (!target) throw new Error('没有带来源的剧集')
  const { series } = target
  console.log(`目标剧集 #${series.id}「${series.title.slice(0, 24)}…」 目标集 epId=${targetEpId}`)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    // 进媒体库 → 剧集
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-child-lib-series"]')
      if (el) el.click()
    })
    await sleep(2500)
    // 打开剧集详情
    await page.evaluate((sid) => {
      const card = document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)
      if (card) card.click()
    }, series.id)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), { timeout: 15000 })
    await sleep(1500)
    await page.screenshot(path.join(OUT, '01_series_detail.png'))
    check('⓪ 已进入剧集详情', true, `series#${series.id}`)

    // 聚焦带来源的那一集（让 detach 按钮进入 DOM）
    if (targetEpId) {
      await page.evaluate((id) => {
        const row = document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)
        if (row) row.click()
      }, targetEpId)
      await sleep(700)
    }

    // ── BUG-494：面包屑 / 左列选集列表不应出现 S1E（槽位码泄漏到界面 chrome）──
    // 右栏焦点标题的 S1E 窄标识 pill 属 BUG-494 允许的「极窄内部标识位」，不在此断言范围。
    const s1eLeak = await page.evaluate(() => {
      const targets = []
      document.querySelectorAll('[data-testid="context-bar-sub"]').forEach((e) => targets.push(e.textContent || ''))
      const picker = document.querySelector('[data-testid="episode-picker"]')
      if (picker) targets.push(picker.textContent || '')
      const hits = (targets.join(' ').match(/S\d+E\d+/g) || [])
      return hits.length
    })
    check('BUG-494 面包屑/左列选集列表无 S1E 槽位码泄漏', s1eLeak === 0, `S1E命中=${s1eLeak}`)

    // ── BUG-495：播放全部在封面右上角（absolute 定位 + 绿底）──
    const playAll = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="series-play-all"]')
      if (!btn) return { exists: false }
      const cover = btn.closest('[data-testid="series-cover"]')
      const cs = getComputedStyle(btn)
      return {
        exists: true,
        inCover: !!cover,
        position: cs.position,
        bg: cs.backgroundColor,
      }
    })
    check('BUG-495 播放全部存在且在封面容器内', playAll.exists && playAll.inCover, JSON.stringify(playAll))
    check('BUG-495 播放全部为绝对定位（封面右上角）', playAll.position === 'absolute', `position=${playAll.position}`)

    // ── BUG-494：detachSource 按钮有边框（无框禁令）──
    const detach = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="episode-source-detach"]')
      if (!btn) return { exists: false }
      const cs = getComputedStyle(btn)
      return { exists: true, borderTop: cs.borderTopWidth }
    })
    check('BUG-494 detachSource 有可见边框（非无框）', detach.exists && detach.borderTop !== '0px' && detach.borderTop !== '', JSON.stringify(detach))

    // ── BUG-495：编辑入口数量（已从底部操作区上提到介绍区，不应重复）──
    const editCount = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-edit"]').length)
    check('BUG-495 编辑入口唯一（上提后无重复）', editCount === 1, `count=${editCount}`)

    // ── 打开单集编辑面板 ──
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="episode-edit"]')
      if (btn) btn.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-edit-panel"]'), { timeout: 10000 })
    await sleep(800)
    await page.screenshot(path.join(OUT, '02_episode_edit.png'))

    // ── BUG-499：季号/集号/结束集号输入框去除原生步进（type=text + inputMode=numeric）──
    const seasonInput = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-season-input"]')
      if (!el) return { exists: false }
      return { exists: true, type: el.type, inputMode: el.getAttribute('inputmode') }
    })
    check('BUG-499 季号输入框 type=text（无原生步进）', seasonInput.exists && seasonInput.type === 'text', JSON.stringify(seasonInput))
    check('BUG-499 季号输入框 inputMode=numeric', seasonInput.exists && seasonInput.inputMode === 'numeric', `inputmode=${seasonInput.inputMode}`)

    // ── BUG-495：保存/取消右对齐（父级 justify-content: flex-end）──
    const saveAlign = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="episode-save"]')
      if (!btn) return { exists: false }
      const parent = btn.parentElement
      return { exists: true, justifyContent: getComputedStyle(parent).justifyContent }
    })
    check('BUG-495 保存/取消右对齐', saveAlign.exists && saveAlign.justifyContent === 'flex-end', `justify=${saveAlign.justifyContent}`)

    await page.screenshot(path.join(OUT, '03_episode_edit_full.png'))
  } finally {
    await browser.close()
  }
  const passed = checks.filter((c) => c.ok).length
  console.log(`\nRESULT: ${passed}/${checks.length} passed`)
  require('fs').writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ passed, total: checks.length, checks }, null, 2))
  if (passed !== checks.length) process.exitCode = 1
})().catch((e) => { console.error('SCRIPT ERROR', e); process.exit(3) })
