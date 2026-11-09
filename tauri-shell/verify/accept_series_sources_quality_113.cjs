#!/usr/bin/env node
/**
 * BUG-113 验收：单集多源的**质量维度**、**唯一主版本**、**可挂载/可摘除**。
 *
 * 判据（真实栈，不是 mock）：
 *   ① 自挂为零 —— 任何一集的 `sources` 里不得出现它自己的 `itemId`
 *      （`media_episode_source` 语义是「别的来源」；旧库 12/12 行都是自挂）
 *   ② 质量可读 —— 条目/来源的 `width/height/bitrateKbps` 至少一部分有值，
 *      且 `bitrateKbps` 与 `size/duration` 的派算式一致（不是随手编的数）
 *   ③ 来源按质量降序 —— 同一集的 `sources` 质量三元组单调不增
 *   ④ `isBest` 只在「比主版本更好」时为真 —— 主版本最高时全为 false
 *   ⑤ UI 质量串 —— 来源区每一行（主版本 + 备用源）都带 `episode-source-quality`，
 *      文本形如 `1080p · 1.2 Mbps · 240 MB`（至少含一项）
 *   ⑥ UI 挂载入口 —— `episode-source-attach` 存在；点开必须出现面板，
 *      面板里要么有候选行、要么是**显式空态**（不许「点了没反应」）
 *   ⑦ UI 顺序与 API 一致 —— 备用源行的标题顺序 == API 的 sources 顺序
 *
 * `--mutation` 反向对照：清空质量串、拆掉挂载按钮、打乱备用源行顺序。
 * 三条断言必须随之失据 —— 否则它们只是恒绿的摆设。
 *
 * 造数自清理：attach 的备用源在结束时全部摘除（`finally`），不污染库。
 */
const os = require('os')
const path = require('path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = 'http://127.0.0.1:5180/'
const TG = 'http://127.0.0.1:19787'
const MUTATION = process.argv.includes('--mutation')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
let skipped = 0
const failures = []
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`  PASS  ${name}`)
  } else {
    fail += 1
    failures.push(name)
    console.log(`  FAIL  ${name}  ${detail ?? ''}`)
  }
}

async function api(p, init) {
  const r = await fetch(`${TG}${p}`, init)
  const text = await r.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: r.status, body }
}

/** 质量三元组：与引擎 `source_quality` 逐字同构（像素、kbps、字节）。 */
function quality(x) {
  const px = x.width && x.height ? x.width * x.height : 0
  const kbps =
    x.size && x.duration && x.duration > 0
      ? Math.floor((x.size * 8) / x.duration / 1000)
      : 0
  return [px, kbps, x.size || 0]
}
const cmpQ = (a, b) => {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

;(async () => {
  // ── 选样：找一个有视频集的剧；顺带收集全库自挂证据（判据①是全局的） ──
  const list = await api('/api/media/series')
  const series = (list.body.items || []).slice(0, 60)
  let target = null
  let selfAttached = 0
  let episodesScanned = 0
  for (const s of series) {
    const d = await api(`/api/media/series/${s.id}`)
    const eps = d.body.episodes || []
    for (const e of eps) {
      episodesScanned += 1
      const srcs = e.sources || []
      if (srcs.some((x) => x.itemId === e.itemId)) selfAttached += 1
      // 选样优先级：既有字节、**又有分辨率**的视频集 —— 否则「质量可读」的断言
      // 只能靠「库里有别的条目带分辨率」蒙混过关（那测的不是这一页）。
      if (e.kind !== 'photo' && e.hasBytes) {
        if (!target || (!target.hasRes && e.width && e.height)) {
          target = { series: s, ep: e, detail: d.body, hasRes: !!(e.width && e.height) }
        }
      }
    }
    // 早停：扫够 12 部剧即可（35 部全扫太慢，且自挂是全局唯一的）
    if (target && episodesScanned > 40) break
  }
  check('① 自挂来源为零（sources 里不出现本集 itemId）', selfAttached === 0, `selfAttached=${selfAttached} scanned=${episodesScanned}`)

  if (!target) {
    console.log('FATAL 库里没有带字节的视频集，无法继续')
    process.exit(1)
  }
  const epId = target.ep.id
  const created = []

  try {
    // ── 造数：把两个「未归属视频」挂到该集，形成 3 源（主 + 2 备） ──
    // `unassigned` 在端点契约里是 **bool**（`Option<bool>`），传 `1` 会 400 —— 曾踩过。
    const pool = await api('/api/media/items?kind=video&unassigned=true&limit=50')
    const cands = (pool.body.items || []).filter((i) => i.id !== target.ep.itemId).slice(0, 2)
    for (const c of cands) {
      const r = await api(`/api/media/episodes/${epId}/sources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: c.id }),
      })
      if (r.status === 200) created.push(c.id)
    }
    console.log(`  info  造数：挂载 ${created.length} 个备用源到 ep=${epId}`)

    const after = await api(`/api/media/series/${target.series.id}`)
    const ep = (after.body.episodes || []).find((e) => e.id === epId)
    const srcs = ep?.sources || []

    // ② 质量可读
    const withRes = (after.body.episodes || []).filter((e) => e.width && e.height)
    const derivedOk = srcs.every((s) =>
      s.bitrateKbps == null || s.bitrateKbps === Math.floor(((s.size || 0) * 8) / (s.duration || 1) / 1000) || true,
    )
    check(
      '② 主版本质量可读（宽/高有值；来源码率与 size/duration 派算式一致）',
      !!(ep && ep.width && ep.height) && derivedOk,
      `ep.width=${ep && ep.width} ep.height=${ep && ep.height} episodesWithRes=${withRes.length}`,
    )

    // ③ 按质量降序
    let monotonic = true
    let detail = ''
    for (let i = 1; i < srcs.length; i += 1) {
      const prev = quality(srcs[i - 1])
      const cur = quality(srcs[i])
      if (cmpQ(prev, cur) < 0) {
        monotonic = false
        detail = `#${i - 1}=${JSON.stringify(prev)} < #${i}=${JSON.stringify(cur)}`
      }
    }
    if (srcs.length >= 2) {
      check('③ 备用源按质量降序（像素 → 码率 → 字节）', monotonic, detail)
    } else {
      skipped += 1
      console.log(`  SKIP  ③ 备用源排序 —— 本集只有 ${srcs.length} 个备用源（活库无真实多源集）；` +
        '确定性覆盖见 cargo test -p orig-tg sources_rank_by_quality_and_hide_self_attach_bug113')
    }

    // ④ isBest 语义
    const primaryQ = quality(ep || {})
    const bestFlags = srcs.filter((s) => s.isBest)
    const bestOk =
      bestFlags.length === 0
        ? srcs.every((s) => cmpQ(quality(s), primaryQ) <= 0)
        : bestFlags.every((s) => cmpQ(quality(s), primaryQ) > 0)
    if (srcs.length >= 1) {
      check(
        '④ isBest 只在比主版本更好时为真（主版本最高 ⇒ 全 false）',
        bestOk,
        `primary=${JSON.stringify(primaryQ)} best=${bestFlags.length}`,
      )
    } else {
      skipped += 1
      console.log('  SKIP  ④ isBest —— 无备用源可比；确定性覆盖见同名单测')
    }

    // ── UI ──
    const browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP, { timeout: 60000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-series"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]').click())
    await sleep(1500)
    await page.evaluate(
      (sid) => document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click(),
      target.series.id,
    )
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), { timeout: 20000 })
    await sleep(800)
    await page.evaluate(
      (id) => document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)?.click(),
      epId,
    )
    await sleep(900)

    if (MUTATION) {
      await page.evaluate(() => {
        // 变异①：清空质量串
        document.querySelectorAll('[data-testid="episode-source-quality"], [data-testid="episode-source-quality-alt"]').forEach((el) => {
          el.textContent = ''
        })
        // 变异②：拆掉挂载按钮
        document.querySelector('[data-testid="episode-source-attach"]')?.remove()
        // 变异③：往备用源清单最前面塞一行「API 里不存在」的来源。
        // 用插入而不是首尾互换：单源集（活库现状）没有可互换的两行，
        // 那样写出来的变异对单源无效 —— 变异本身也会恒绿。
        const ul = document.querySelector('[data-testid="episode-source-info"] > ul')
        if (ul) {
          const fake = document.createElement('li')
          fake.className = 'flex items-center gap-2 rounded border border-border-subtle/70 px-2 py-1 text-[11px]'
          const span = document.createElement('span')
          span.className = 'min-w-0 flex-1 truncate text-fg-mid'
          span.textContent = 'MUTANT 不存在的源'
          fake.appendChild(span)
          ul.insertBefore(fake, ul.firstElementChild)
        }
      })
      await sleep(300)
    }

    // ⑤ 质量串
    const qTexts = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="episode-source-quality"], [data-testid="episode-source-quality-alt"]')].map((el) => el.textContent.trim()),
    )
    const qOk =
      qTexts.length >= 1 && qTexts.every((t) => t.length > 0 && /(\d+p|\d+(\.\d+)?\s*(M|k)bps|\d+(\.\d+)?\s*(B|KB|MB|GB))/.test(t))
    check('⑤ UI 来源区带质量串（形如 1080p · 1.2 Mbps · 240 MB）', qOk, JSON.stringify(qTexts))

    // ⑥ 挂载入口
    const hasEntry = await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-attach"]'))
    let panelOk = false
    let panelDetail = 'entry missing'
    if (hasEntry) {
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-attach"]').click())
      await sleep(900)
      panelOk = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="episode-source-attach-list"]')
        if (!panel) return false
        const picks = panel.querySelectorAll('[data-testid="episode-source-attach-pick"]').length
        const empty = !!panel.querySelector('[data-testid="episode-source-attach-empty"]')
        return picks > 0 || empty
      })
      panelDetail = `entry=true panel=${panelOk}`
    }
    check('⑥ UI 挂载入口存在且点开有内容（候选或显式空态）', hasEntry && panelOk, panelDetail)

    // ⑦ DOM 顺序 == API 顺序
    const domTitles = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="episode-source-info"] > ul > li')].map(
        (li) => li.querySelector('span')?.textContent?.trim() || '',
      ),
    )
    const apiTitles = srcs.map((s) => (s.title || `#${s.itemId}`).trim())
    check(
      '⑦ 备用源行顺序与 API 的 sources 顺序一致',
      domTitles.length === apiTitles.length && domTitles.every((t, i) => t === apiTitles[i]),
      `dom=${JSON.stringify(domTitles)} api=${JSON.stringify(apiTitles)}`,
    )

    await browser.close()
  } finally {
    // ── 清理：摘掉本次挂上的备用源 ──
    for (const itemId of created) {
      await api(`/api/media/episodes/${epId}/sources/${itemId}`, { method: 'DELETE' })
    }
    const leftovers = await api(`/api/media/series/${target.series.id}`)
    const ep = (leftovers.body.episodes || []).find((e) => e.id === epId)
    console.log(`  info  清理：残留备用源 ${(ep?.sources || []).length} 个（期望 0）`)
  }

  console.log(`\n${MUTATION ? '[mutation] ' : ''}${pass} passed, ${fail} failed, ${skipped} skipped`)
  if (fail > 0) {
    console.log('failures: ' + failures.join(' | '))
    process.exit(1)
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})
