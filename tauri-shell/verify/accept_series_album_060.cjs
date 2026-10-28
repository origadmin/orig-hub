#!/usr/bin/env node
/**
 * BUG-060 验收：剧集图册**按归属分组**浏览 + 灯箱范围收敛到本组。
 *
 * 判据（真实栈 + 引擎派生，不是 mock）：
 *   ① 守恒 —— 每部剧 `album` 各组图片数之和 == 该剧挂图去重后的条数
 *      （一张不丢、一张不重；同一张图挂多集只算一次）
 *   ② 分组可解释 —— 每组内图片的 `albumGroup` 必须彼此相等（`ungrouped` 组全 null）；
 *      `kind='episode'` 必须给出本剧内的 owner 集，且该集的 `albumGroup` 与组相等、
 *      且不是图片集。**归属只能来自「同批视频」，不得反推挂载集**
 *   ③ 组序稳定 —— `ungrouped` 若存在必须排在最后一组（否则用户每次看到的组序会跳）
 *   ④ UI 同源 —— 页面 `series-album-group` 的数量 / kind / albumGroup / count
 *      逐字等于 API 派生的 `album`
 *   ⑤ UI 组内计数 —— 每个组的缩略图数 == 该组 `data-count` == DOM 里的张数，
 *      且 `data-item-id` 顺序与 API 一致
 *   ⑥ 灯箱范围收敛 —— 点第 k 组第 2 张，`lightbox-position` 的「分母」== 该组张数
 *      （不是全剧张数），当前项 == 2
 *
 * `--mutation` 反向对照：合并两组 / 把 ungrouped 挪到最前 / 篡改 data-count。
 * ④⑤⑥ 必须随之失据 —— 否则它们只是恒绿的摆设。
 *
 * 不造数：分组是**派生量**，伪造数据只会让「分组正确」变成「伪造得正确」；
 * 3/2/5 这类逐字计数由引擎单测钉（`series_detail_carries_album_group_*_bug060`）。
 */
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

async function api(p) {
  const r = await fetch(`${TG}${p}`)
  const text = await r.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: r.status, body }
}

/** 该剧真实挂图去重数（真源 = episodes[].images，与 album 是同一批行的两种视图） */
function uniqueImages(episodes) {
  const s = new Set()
  for (const e of episodes || []) for (const img of e.images || []) s.add(img.itemId)
  return s
}

;(async () => {
  const list = await api('/api/media/series')
  // 全库扫（123 部，本地请求毫秒级）：判据③「未分组存在」只出现在个别剧上，
  // 抽样 40 部会漏掉它 —— 抽样导致 SKIP 等于用采样口径掩盖覆盖面。
  const series = list.body.items || []

  let conservationBad = ''
  let explainBad = ''
  let orderBad = ''
  let ungroupedSeen = 0
  let groupsSeen = 0
  let seriesScanned = 0
  let target = null

  for (const s of series) {
    const d = await api(`/api/media/series/${s.id}`)
    const body = d.body || {}
    const eps = body.episodes || []
    const album = body.album || []
    if (album.length === 0) continue
    seriesScanned += 1
    groupsSeen += album.length

    // ① 守恒
    const uniq = uniqueImages(eps)
    const sum = album.reduce((n, g) => n + (g.images || []).length, 0)
    if (sum !== uniq.size && !conservationBad) {
      conservationBad = `series=${s.id} sum=${sum} unique=${uniq.size}`
    }
    // ① 顺带：组内不得重复同一 itemId（重复挂载不得产生第二张缩略图）
    for (const g of album) {
      const ids = (g.images || []).map((x) => x.itemId)
      if (new Set(ids).size !== ids.length && !conservationBad) {
        conservationBad = `series=${s.id} group=${g.key} 组内重复 itemId`
      }
    }

    // ② 分组可解释
    const epById = new Map(eps.map((e) => [e.id, e]))
    for (const g of album) {
      const gs = (g.images || []).map((x) => x.albumGroup ?? null)
      if (new Set(gs).size > 1 && !explainBad) {
        explainBad = `series=${s.id} group=${g.key} 组内 albumGroup 不一致 ${JSON.stringify(gs)}`
      }
      if (g.kind === 'ungrouped') {
        ungroupedSeen += 1
        if (gs.some((x) => x != null) && !explainBad) {
          explainBad = `series=${s.id} ungrouped 组里有带 batch 的图 ${JSON.stringify(gs)}`
        }
      } else if (g.albumGroup == null && !explainBad) {
        explainBad = `series=${s.id} group=${g.key} kind=${g.kind} 但 albumGroup 为空`
      }
      if (g.kind === 'episode') {
        const owner = epById.get(g.ownerEpisodeId)
        if (!owner) {
          explainBad = `series=${s.id} group=${g.key} owner=${g.ownerEpisodeId} 不在本剧分集里`
        } else if ((owner.albumGroup ?? null) !== (g.albumGroup ?? null)) {
          explainBad = `series=${s.id} group=${g.key} owner.albumGroup=${owner.albumGroup} != ${g.albumGroup}`
        } else if (owner.kind === 'photo') {
          explainBad = `series=${s.id} group=${g.key} owner 是图片集（不得作为归属）`
        }
      }
    }

    // ③ 组序：ungrouped 必须最后
    const lastUngroupedIdx = album.reduce((acc, g, i) => (g.kind === 'ungrouped' ? i : acc), -1)
    if (lastUngroupedIdx >= 0 && lastUngroupedIdx !== album.length - 1 && !orderBad) {
      orderBad = `series=${s.id} ungrouped 在 ${lastUngroupedIdx}/${album.length - 1}`
    }

    // 选 UI 靶子：优先多组、且优先含 ungrouped 的剧（那样能同时验「未分组」）
    const score = album.length + (album.some((g) => g.kind === 'ungrouped') ? 10 : 0)
    if (!target || score > target.score) {
      target = { series: s, body, score }
    }
  }

  console.log(`  info  扫描 ${seriesScanned} 部有挂图的剧，共 ${groupsSeen} 个分组，ungrouped 组 ${ungroupedSeen} 个`)
  check('① 守恒（组内计数之和 == 挂图去重数，组内不重复）', conservationBad === '', conservationBad)
  check('② 分组可解释（组内同批次；episode 组的 owner 同批次且非图片集）', explainBad === '', explainBad)
  if (ungroupedSeen > 0) {
    check('③ 组序稳定（ungrouped 恒最后一组）', orderBad === '', orderBad)
  } else {
    skipped += 1
    console.log(
      '  SKIP  ③ ungrouped 组序 —— 活库扫描范围内无「无批次」挂图；' +
        '确定性覆盖见 cargo test -p orig-tg album_batch_without_video_is_not_attributed_to_holder_episode_bug060',
    )
  }

  if (!target) {
    console.log('FATAL 库里没有任何带挂图的剧集，无法继续 UI 断言')
    process.exit(1)
  }

  const album = target.body.album || []
  const sid = target.series.id
  console.log(`  info  UI 靶子：series=${sid}「${target.series.title}」groups=${album.length}`)

  // ── UI ──
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto(APP, { timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-child-lib-series"]'), { timeout: 60000 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-child-lib-series"]').click())
  await sleep(1500)
  await page.evaluate(
    (id) => document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click(),
    sid,
  )
  await page.waitForFunction(() => !!document.querySelector('[data-testid="series-album"]'), { timeout: 20000 })
  await sleep(600)

  if (MUTATION) {
    await page.evaluate(() => {
      const albumEl = document.querySelector('[data-testid="series-album"]')
      if (!albumEl) return
      const groups = [...albumEl.querySelectorAll('[data-testid="series-album-group"]')]
      // 变异①：合并两组（删掉第二组）—— 「组数/计数与 API 同源」必须失据
      if (groups.length > 1) groups[groups.length - 1].remove()
      // 变异②：把 ungrouped 挪到最前（组序判据在 API 侧，这里造 UI 侧错觉）
      const un = albumEl.querySelector('[data-testid="series-album-group"][data-kind="ungrouped"]')
      if (un && albumEl.firstElementChild) albumEl.insertBefore(un, albumEl.children[1] || null)
      // 变异③：篡改第一组的 data-count，并删掉它一张图
      const g0 = albumEl.querySelector('[data-testid="series-album-group"]')
      if (g0) {
        g0.setAttribute('data-count', String(Number(g0.getAttribute('data-count')) + 1))
        g0.querySelector('[data-testid="series-album-item"]')?.remove()
      }
    })
    await sleep(300)
  }

  // ④ UI 组数/属性与 API 同源
  const domGroups = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="series-album-group"]')].map((el) => ({
      kind: el.getAttribute('data-kind'),
      albumGroup: el.getAttribute('data-album-group') || '',
      count: Number(el.getAttribute('data-count')),
      owner: el.getAttribute('data-owner-episode') || '',
      holder: el.getAttribute('data-holder-episode') || '',
      head: (el.querySelector('[data-testid="series-album-group-head"]')?.textContent || '').trim(),
      items: [...el.querySelectorAll('[data-testid="series-album-item"]')].map((b) => ({
        id: Number(b.getAttribute('data-item-id')),
      })),
    })),
  )
  const apiGroups = album.map((g) => ({
    kind: g.kind,
    albumGroup: g.albumGroup == null ? '' : String(g.albumGroup),
    count: (g.images || []).length,
    owner: g.ownerEpisodeId == null ? '' : String(g.ownerEpisodeId),
    holder: g.holderEpisodeId == null ? '' : String(g.holderEpisodeId),
    items: (g.images || []).map((x) => ({ id: x.itemId })),
  }))
  const sameShape =
    domGroups.length === apiGroups.length &&
    domGroups.every(
      (d, i) =>
        d.kind === apiGroups[i].kind &&
        d.albumGroup === apiGroups[i].albumGroup &&
        d.count === apiGroups[i].count &&
        d.owner === apiGroups[i].owner &&
        d.holder === apiGroups[i].holder,
    )
  check(
    '④ UI 组数与属性逐字等于 API 派生（kind / albumGroup / count / owner / holder）',
    sameShape,
    `dom=${JSON.stringify(domGroups.map((d) => [d.kind, d.albumGroup, d.count, d.owner, d.holder]))} api=${JSON.stringify(
      apiGroups.map((d) => [d.kind, d.albumGroup, d.count, d.owner, d.holder]),
    )}`,
  )

  // ⑤ 组内计数与顺序
  let countBad = ''
  domGroups.forEach((d, i) => {
    if (countBad) return
    if (d.items.length !== d.count) countBad = `group#${i} items=${d.items.length} data-count=${d.count}`
    const apiIds = (apiGroups[i]?.items || []).map((x) => x.id)
    const domIds = d.items.map((x) => x.id)
    if (JSON.stringify(apiIds) !== JSON.stringify(domIds)) {
      countBad = `group#${i} 顺序不一致 dom=${JSON.stringify(domIds)} api=${JSON.stringify(apiIds)}`
    }
    if (!d.head) countBad = `group#${i} 分组头为空`
  })
  // 组头必须能**两两指认**：同一个组头出现两次 = 用户分不清哪批是哪批
  // （活库实证：series=5 曾出现两个「同批图片」，因为两批都没有同批视频）
  const heads = domGroups.map((d) => d.head)
  const dupHead = heads.find((h, i) => h && heads.indexOf(h) !== i)
  check(
    '⑤ 组内缩略图数与顺序（items == data-count == API 顺序，组头非空且两两不同）',
    countBad === '' && !dupHead,
    countBad || (dupHead ? `重复组头 ${JSON.stringify(dupHead)} in ${JSON.stringify(heads)}` : ''),
  )

  // ⑥ 灯箱范围收敛：挑一个 >=2 张的组，点第 2 张。
  // **优先非首组**：在「全剧平铺」的旧实现下，非首组的分子会是该图在全剧里的
  // 全局序号（≠2）、分母是全剧张数（≠本组张数）—— 两条都会失据；
  // 只测首组的话，分母碰巧相同时会假绿。
  const cand = domGroups.map((d, i) => ({ d, i })).filter((x) => x.d.items.length >= 2)
  const chosen = cand.find((x) => x.i >= 1) || cand[0]
  const pickIdx = chosen ? chosen.i : -1
  if (pickIdx >= 0) {
    const want = domGroups[pickIdx].count
    const wantImg = album[pickIdx].images[1]
    const wantItem = wantImg.itemId
    await page.evaluate((i) => {
      const g = document.querySelectorAll('[data-testid="series-album-group"]')[i]
      g.querySelectorAll('[data-testid="series-album-item"]')[1].click()
    }, pickIdx)
    await sleep(700)
    const lb = await page.evaluate(() => {
      const pos = document.querySelector('[data-testid="lightbox-position"]')
      const img = document.querySelector('[data-testid="lightbox"] img')
      return { pos: pos ? pos.textContent.trim() : null, src: img ? img.getAttribute('src') : null }
    })
    // 文案形如「2 / 5」：分母必须 == 本组张数，分子 == 2
    const m = /(\d+)\s*\/\s*(\d+)/.exec(lb.pos || '')
    const lbOk = !!m && Number(m[2]) === want && Number(m[1]) === 2
    check(
      '⑥ 灯箱页数收敛到本组（分母 == 该组张数，不是全剧张数）',
      lbOk,
      `pos=${JSON.stringify(lb.pos)} expect=2/${want} group#${pickIdx} 全剧张数=${domGroups.reduce(
        (n, d) => n + d.count,
        0,
      )}`,
    )
    // ⑥b 灯箱当前图必须是刚点的那一条：优先比对 poster，没有 poster 时按条目 id 定位
    const src = String(lb.src || '')
    const srcOk = wantImg.poster ? src.includes(wantImg.poster) : src.includes(String(wantItem))
    check(
      '⑥b 灯箱当前图 == 点击的那个条目',
      srcOk,
      `itemId=${wantItem} poster=${wantImg.poster ?? 'null'} src=${src.slice(0, 90)}`,
    )
    await page.evaluate(() => document.querySelector('[data-testid="lightbox-close"]')?.click())
    await sleep(300)
  } else {
    skipped += 1
    console.log('  SKIP  ⑥ 灯箱范围 —— 靶子剧没有任何 >=2 张的分组')
  }

  await browser.close()

  console.log('')
  console.log(
    `${MUTATION ? '[MUTATION] ' : ''}${pass} passed, ${fail} failed, ${skipped} skipped` +
      (fail ? `  failed: ${failures.join(' | ')}` : ''),
  )
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
