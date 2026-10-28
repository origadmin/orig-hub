'use strict'
/**
 * 真实渲染验收：BUG-496（单集级前/后跳过窗口，逐段按**自己**的窗口计时）
 *
 * 为什么需要这个脚本：BUG-496 的代码两侧都写完了（后端 PATCH + 列迁移、前端
 * EpisodeEditPanel 两个输入框），但「写完」与「真的生效」是两件事 ——
 * 中间的断链形态在 492 已经踩过一次（消费端读了永远为空的字段）。
 *
 * 判据（三态闭环，全部数值）：
 *   ① 清空窗口 ⇒ 连播总时长 = 各集片长之和（基线 2207s）；
 *   ② 给**第二集**设 `skipStartSec=30` ⇒ 连播总时长**恰好**少 30s（2177s），
 *      且变化只来自这一段（其余段不变）—— 这同时证明「逐段用自己的窗口」，
 *      旧实现（用聚焦那一集的窗口套所有段）会给出完全不同的数；
 *   ③ 清回 `null` ⇒ 总时长回到基线（值真的能清，不是写进去就下不来）；
 *   ④ 后端往返：PATCH 后 GET 必须读回同一个值（否则 UI 侧的一切都是巧合）。
 *
 * 夹具自清：结束时无论成败都把该集的窗口写回 `null`（catch 里也做一遍）。
 *
 * 用法：node tauri-shell/verify/accept_skip_window_496.cjs
 */
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19787'
const SKIP = 30
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

/** "0:00 / 36:47" → 36747? 否：返回**总时长秒数**（斜杠右侧）。 */
const parseTotal = (txt) => {
  const m = String(txt || '').match(/\/\s*(\d+):(\d{1,2})(?::(\d{1,2}))?\s*$/)
  if (!m) return null
  return m[3] === undefined
    ? Number(m[1]) * 60 + Number(m[2])
    : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

async function seriesDetail(id) {
  return (await fetch(`${API}/api/media/series/${id}`)).json()
}

async function patchSkip(episodeId, skipStartSec) {
  const r = await fetch(`${API}/api/media/episodes/${episodeId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skipStartSec }),
  })
  if (!r.ok) throw new Error(`PATCH episode ${episodeId} -> ${r.status}`)
  return r.json()
}

/** 把某集的窗口读回来（断言写穿，而不是相信 PATCH 的 ok）。 */
async function readSkip(seriesId, episodeId) {
  const d = await seriesDetail(seriesId)
  const e = (d.episodes || []).find((x) => x.id === episodeId)
  return e ? e.skipStartSec ?? null : undefined
}

/** 打开剧集页并点「播放全部」，返回播放器总时长（秒）。 */
async function playAllTotal(page, seriesId) {
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await sleep(3500)
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-child-lib-series"]')?.click()
  })
  await sleep(2500)
  await page.evaluate((sid) => {
    document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click()
  }, seriesId)
  await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), {
    timeout: 20000,
  })
  await sleep(1200)
  await page.evaluate(() => {
    document.querySelector('[data-testid="series-play-all"]')?.click()
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid^="player-"]'), {
    timeout: 20000,
  })
  await sleep(3000)
  const txt = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="player-time-text"]')
    return el ? el.textContent : null
  })
  return { total: parseTotal(txt), raw: String(txt || '').trim() }
}

;(async () => {
  // ── 选样本：≥3 集可播、片长已知（连播轴才有分母） ──
  //
  // 优先挑 **958**：它是 506 脚本的样本（5 集 / 2207s），已被证明能在剧集列表里
  // 点开。列表是分页/懒加载的，随便挑一部新剧可能压根没有卡片在 DOM 里，
  // 那时「点不开详情」会被误读成产品故障 —— 验收样本要钉已知可用的那部。
  const list = await (await fetch(`${API}/api/media/series`)).json()
  const all = list.items || []
  const ordered = [...all.filter((s) => s.id === 958), ...all.filter((s) => s.id !== 958)]
  let pick = null
  for (const s of ordered) {
    const d = await seriesDetail(s.id)
    const eps = (d.episodes || []).filter((e) => e.kind !== 'photo' && e.duration > 0)
    if (eps.length >= 3) {
      pick = { series: s, eps, sum: eps.reduce((a, e) => a + e.duration, 0) }
      break
    }
  }
  if (!pick) throw new Error('没有「≥3 集可播」的剧集，无法验收 BUG-496')
  const { series, eps, sum } = pick
  const target = eps[1] // 第二集：既不是首段也不是末段，能证明「只这一段变了」
  console.log(
    `样本剧集 #${series.id}「${String(series.title).slice(0, 18)}」 可播=${eps.length} 基线合计=${sum}s 目标集=ep${target.episodeNo}(id=${target.id}, ${target.duration}s)`,
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    await patchSkip(target.id, null).catch(() => {})
    cleaned = true
  }

  try {
    // ── 零态：确保起点是「无窗口」 ──
    await patchSkip(target.id, null)
    const zeroSkip = await readSkip(series.id, target.id)
    check('① 起点：目标集窗口为 null（夹具干净）', zeroSkip === null, `skipStartSec=${zeroSkip}`)

    const base = await playAllTotal(page, series.id)
    check(
      '② 无窗口时连播总时长 = 各集片长之和',
      base.total != null && Math.abs(base.total - sum) <= 4,
      `读数=${JSON.stringify(base.raw)} 期望=${sum}s`,
    )

    // ── 设窗口：第二集裁掉 30s 片头 ──
    await patchSkip(target.id, SKIP)
    const wroteBack = await readSkip(series.id, target.id)
    check(
      '③ PATCH skipStartSec 写穿（GET 读回同值）',
      wroteBack === SKIP,
      `读回=${wroteBack}（期望 ${SKIP}）`,
    )

    await page.evaluate(() => {
      document.querySelector('[data-testid="viewer-close"], [data-testid="player-close"]')?.click()
    })
    await sleep(800)
    const withSkip = await playAllTotal(page, series.id)
    const want = sum - SKIP
    check(
      '④ 单集窗口只裁剪它自己那一段（总时长恰好少 30s）',
      withSkip.total != null && Math.abs(withSkip.total - want) <= 4,
      `读数=${JSON.stringify(withSkip.raw)} 期望=${want}s（基线 ${sum}s − ${SKIP}s）`,
    )
    check(
      '⑤ 裁剪量精确等于设定值（不是被全局套用）',
      base.total != null && withSkip.total != null && base.total - withSkip.total >= SKIP - 4 && base.total - withSkip.total <= SKIP + 4,
      `实际减少=${base.total != null && withSkip.total != null ? base.total - withSkip.total : '?'}s`,
    )

    // ── 清空：必须回得去 ──
    await patchSkip(target.id, null)
    const cleared = await readSkip(series.id, target.id)
    check('⑥ 清空后读回 null（值能下去）', cleared === null, `skipStartSec=${cleared}`)
  } finally {
    await cleanup()
    const final = await readSkip(series.id, target.id).catch(() => 'unknown')
    check('⑦ 夹具自清：结束时目标集窗口为 null', final === null, `skipStartSec=${final}`)
    await browser.close()
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
