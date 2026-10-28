'use strict'
/**
 * 真实渲染验收：BUG-506（单个视频被画成无数段 / 时间错乱）
 *
 * 背景（用户 2026-10-28）：打开**一个**视频，进度条上却有 N 段。
 * 两条病根：
 *   ① 连播意图缺失 —— 剧集页点某一集与点「播放全部」走同一条扩容路径，
 *      于是点单集也得到整部剧集的贯通时间轴。
 *   ② 跳过窗口串段 —— 每段的长度按「当前聚焦那一集」的窗口裁剪（BUG-496 未落地时）。
 *
 * 本脚本在真实栈上区分这两条路径，并对「无分段」这类**否定式断言**做反向变异验牙。
 * 零依赖 CDP（自动探测 Edge），不依赖 playwright。
 */
const fs = require('fs')
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19787'
const OUT = process.env.ORIG_SHOT_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'accept_506')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const MARK_SEL = '[data-testid="player-timeline-mark"]'
const TIME_SEL = '[data-testid="player-time-text"]'

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

/** "1:26:16 / 1:32:38" → 总秒数；认不出来返回 null。 */
const parseTotal = (txt) => {
  const m = String(txt || '').match(/\/\s*(\d+):(\d{1,2})(?::(\d{1,2}))?\s*$/)
  if (!m) return null
  return m[3] === undefined
    ? Number(m[1]) * 60 + Number(m[2])
    : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

;(async () => {
  // ── 前置：挑一部「多集全部可播」的剧集，否则「有无分段」两种情形无法拉开对比 ──
  const list = await (await fetch(`${API}/api/media/series`)).json()
  let pick = null
  for (const s of list.items || []) {
    const d = await (await fetch(`${API}/api/media/series/${s.id}`)).json()
    const eps = d.episodes || []
    const ok = eps.filter((e) => e.kind !== 'photo' && e.hasBytes !== false && e.duration > 0)
    if (ok.length >= 3) {
      pick = { series: s, detail: d, playable: ok, sumDur: ok.reduce((a, e) => a + e.duration, 0) }
      break
    }
  }
  if (!pick) throw new Error('没有「≥3 集可播」的剧集，无法验收')
  const { series, detail, playable, sumDur } = pick
  console.log(
    `样本剧集 #${series.id}「${String(series.title).slice(0, 20)}」 分集=${detail.episodes.length} 可播=${playable.length} 期望合计时长=${sumDur}s`,
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    // ═══════════ 场景 A：点**某一集**（非连播）⇒ 单段，不得有分段 ═══════════
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-child-lib-series"]')?.click()
    })
    await sleep(2500)
    await page.evaluate((sid) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click()
    }, series.id)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="series-cover"]'),
      { timeout: 20000 },
    )
    await sleep(1200)

    await page.evaluate(() => {
      document.querySelector('[data-testid="episode-row-play"]')?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid^="player-"]'), {
      timeout: 20000,
    })
    await sleep(2500)
    await page.screenshot(path.join(OUT, '01_single_episode.png'))

    const singleMarks = await page.evaluate((sel) => document.querySelectorAll(sel).length, MARK_SEL)
    check(
      '① 点单集＝单段时间轴（无数段现象已消除）',
      singleMarks === 0,
      `分段节点=${singleMarks}（期望 0）`,
    )

    const singleTxt = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      return el ? el.textContent : null
    }, TIME_SEL)
    const singleTotal = parseTotal(singleTxt)
    const firstDur = playable[0].duration
    check(
      '② 点单集＝总时长就是这一集的片长（不是全剧集合计）',
      singleTotal != null && Math.abs(singleTotal - firstDur) <= 3,
      `读数=${JSON.stringify(String(singleTxt).trim())} 本集=${firstDur}s 全剧应=${sumDur}s`,
    )

    // ── 反向变异：注入分段节点，"无分段"检测器必须能命中（证明断言不是恒绿） ──
    await page.evaluate((sel) => {
      const host = document.querySelector(sel)?.parentElement || document.body
      for (let i = 0; i < 2; i++) {
        const d = document.createElement('div')
        d.setAttribute('data-testid', 'player-timeline-mark')
        host.appendChild(d)
      }
    }, TIME_SEL)
    const mutated = await page.evaluate((sel) => document.querySelectorAll(sel).length, MARK_SEL)
    check('③ 反向变异：注入 2 个分段节点后检测器必须命中', mutated === 2, `节点=${mutated}（期望 2）`)
    await page.evaluate((sel) => {
      document.querySelectorAll(sel).forEach((n) => n.remove())
    }, MARK_SEL)
    const afterCleanup = await page.evaluate(
      (sel) => document.querySelectorAll(sel).length,
      MARK_SEL,
    )
    check('④ 变异清理后回到 0（检测器可信且不留残骸）', afterCleanup === 0, `节点=${afterCleanup}`)

    // ═══════════ 场景 B：点「播放全部」⇒ 连播意图成立，恢复贯通轴 ═══════════
    await page.evaluate(() => {
      document.querySelector('[data-testid="viewer-close"], [data-testid="player-close"]')?.click()
    })
    await sleep(800)
    await sleep(1200)
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-child-lib-series"]')?.click()
    })
    await sleep(2500)
    await page.evaluate((sid) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click()
    }, series.id)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), {
      timeout: 20000,
    })
    await sleep(1200)
    await page.screenshot(path.join(OUT, '02_series_detail.png'))

    await page.evaluate(() => {
      document.querySelector('[data-testid="series-play-all"]')?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid^="player-"]'), {
      timeout: 20000,
    })
    await sleep(3000)
    await page.screenshot(path.join(OUT, '03_play_all_continuous.png'))

    const contMarks = await page.evaluate((sel) => document.querySelectorAll(sel).length, MARK_SEL)
    const wantMarks = playable.length - 1
    check(
      '⑤ 播放全部＝贯通全局轴仍在（BUG-491 需求未被误删）',
      contMarks > 0 && contMarks === wantMarks,
      `分段边界=${contMarks} 期望=${wantMarks}（可播 ${playable.length} 段）`,
    )

    const contTxt = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      return el ? el.textContent : null
    }, TIME_SEL)
    const contTotal = parseTotal(contTxt)
    check(
      '⑥ 播放全部＝总时长等于各段片长之和（逐段按自己的时长累计）',
      contTotal != null && Math.abs(contTotal - sumDur) <= 4,
      `读数=${JSON.stringify(String(contTxt).trim())} 期望=${sumDur}s`,
    )
    check(
      '⑦ 两条路径必须给出不同读数（单集 ≠ 全剧合计）',
      singleTotal != null && contTotal != null && contTotal !== singleTotal,
      `单集=${singleTotal}s 连播=${contTotal}s`,
    )
  } finally {
    await browser.close()
  }

  const failed = checks.filter((c) => !c.ok)
  console.log(`\n合计 ${checks.length} 项，PASS ${checks.length - failed.length}，FAIL ${failed.length}`)
  console.log(`截图目录：${OUT}`)
  if (failed.length) process.exitCode = 1
})().catch((e) => {
  console.error('验收脚本异常：', e)
  process.exitCode = 1
})
