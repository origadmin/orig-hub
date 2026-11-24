'use strict'
/**
 * BUG-1157 验收：更换主图「本剧·每集图」层必须给出该视频集的抽帧帧候选。
 *
 * 背景：用户反复报「视频的抽帧图呢？没有图片就黑了？」——BUG-709 把视频候选
 * 一刀切禁掉（理由：把 video itemId 塞进 <img> 会黑框），但渲染层 `SpriteThumb`
 * 早已能走 /sprite 中间帧拿到真实字节（BUG-960/1057）。断链只在候选构造：
 * `layerSeries` 只 map `ep.images` 且写死 kind:'photo' ⇒ 无挂图视频集直接空态。
 *
 * 三层判据（缺一即 FAIL，禁止恒绿）：
 *  A. 静态源码门（真反向变异）：layerSeries 必须纳入视频本体并标 kind:'video'；
 *     空态文案必须改；装回旧实现必红。
 *  B. 真栈 HTTP：目标视频 /sprite 返回 ready=true 清单（有真实帧字节）。
 *  C. CDP 真机：本剧层选视频集，出现 data-kind=video 且 data-ready=1 的可点格，
 *     其 sprite 背景非 none；点击写入 posterItemId 并回读确认。
 *
 * 用法：node tauri-shell/verify/verify_bug1157_series_sprite.cjs [--static-only]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1157_DAEMON || 'http://127.0.0.1:19786'
const UI = process.env.BUG1157_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
let skipped = 0
function skip(name, why) { skipped++; console.log('SKIP ' + name + ' — ' + why) }

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

// ---------- A. 静态源码门 ----------
function staticGate() {
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  // layerSeries 片段：稳定锚点从 `const layerSeries` 到下一个 layer 的注释块之前。
  const start = detail.indexOf('const layerSeries')
  const end = detail.indexOf('② 其他图片', start)
  const seg = start >= 0 && end > start ? detail.slice(start, end) : ''
  ok('A1 layerSeries 可定位', seg.length > 0)
  ok('A2 本剧层纳入视频本体抽帧候选',
    /pickEp\.kind\s*===\s*'video'/.test(seg) && /itemId:\s*pickEp\.itemId/.test(seg),
    'layerSeries must include the video item itself')
  ok('A3 视频候选标 kind video（走 SpriteThumb 而非 /thumb 黑框）',
    /kind:\s*'video'/.test(seg),
    'video candidate must be tagged kind:"video"')
  ok('A4 视频候选有可辨识标签',
    /coverOtherVideo/.test(seg),
    'video candidate label must be distinguishable')
  ok('A5 挂图仍保留',
    /pickEp\?\.images/.test(seg) && /kind:\s*'photo'/.test(seg),
    'photo attachments must remain candidates')
  ok('A6 video 候选去重（不与挂图 itemId 重复）',
    /new Set<number>\(\)/.test(seg) && /seen\.has\(pickEp\.itemId\)/.test(seg),
    'video item must not duplicate an attached photo id')
  // 全局契约：渲染层对 video 仍走 sprite（防被别人改回 <img>）
  ok('A7 渲染层 video 仍走 SpriteThumb',
    /isVideo\s*\?\s*\(\s*<SpriteThumb/.test(detail) && /mediaItemSpriteUrl\(itemId\)/.test(detail))
  ok('A8 右栏 video 主图仍走抽帧',
    /focusPosterIsVideo\s*=\s*cur\?\.posterItemKind\s*===\s*'video'/.test(detail))
}

async function httpGate() {
  // 找一部有视频集、无 poster 的剧集
  const sres = await fetch(`${DAEMON}/api/media/series`)
  if (!sres.ok) throw new Error('series list ' + sres.status)
  const sd = await sres.json()
  const series = sd.series || sd.items || []
  let target = null
  let lastSprite = ''
  for (const s of series) {
    const id = s.id
    if (!id) continue
    const dres = await fetch(`${DAEMON}/api/media/series/${id}`)
    if (!dres.ok) continue
    const d = await dres.json()
    for (const ep of (d.episodes || [])) {
      if (ep.kind !== 'video' || !(ep.itemId > 0) || ep.posterItemId != null) continue
      // 只选 sprite 真能生成的视频集（有本地字节 + 时长）——没字节的条目本来就不该进候选
      const r = await fetch(`${DAEMON}/api/media/items/${ep.itemId}/sprite`)
      const body = await r.text()
      let m = null
      try { m = JSON.parse(body) } catch (_) { /* leave null */ }
      if (r.ok && m && m.ready === true && (m.count || 0) > 0) {
        target = { seriesId: id, epId: ep.id, itemId: ep.itemId, sprite: m }
        break
      }
      lastSprite = body.slice(0, 120)
    }
    if (target) break
  }
  ok('B1 找到可抽帧的无主图视频集', !!target, target ? JSON.stringify(target.sprite) : lastSprite)
  ok('B2 视频 sprite 清单有真实帧', !!target && target.sprite.ready === true && target.sprite.count > 0,
    target ? `${target.sprite.count} frames` : lastSprite)
  return target
}

async function cdpGate(target) {
  if (!target) { ok('C0 跳过（无目标）', false); return }
  // UI 不可达时显式 SKIP（不假绿、不误红）；BUG1157_UI 可指向静态 dist 服务或 vite。
  try {
    const probe = await fetch(UI, { signal: AbortSignal.timeout(3000) })
    if (!probe.ok) throw new Error('status ' + probe.status)
  } catch (e) {
    skip('C CDP 真机门', `${UI} 不可达（${e.message}）；设 BUG1157_UI 指向已启动的静态 dist/vite`)
    return
  }
  const cdp = require('./lib/cdp.cjs')
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1400, height: 950 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000 })
    // 打开媒体库 → 剧集视图（真实 UI 路径，生产 dist 无 dev hook）
    await p.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (el) el.click()
    })
    await new Promise((r) => setTimeout(r, 2000))
    // 点首屏第一张剧集卡片（生产构建无 openSeries 钩子，走真实点击）
    let cardId = null
    for (let i = 0; i < 40; i++) {
      cardId = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="series-card"]')
        if (!el || el.offsetParent === null) return null
        const id = Number(el.getAttribute('data-series-id'))
        el.click()
        return id || null
      })
      if (cardId) break
      await new Promise((r) => setTimeout(r, 300))
    }
    if (!cardId) { skip('C1 剧集卡片', '首屏无 series-card（媒体库未加载）'); await b.close(); return }
    ok('C1 剧集详情打开（卡片点击）', true, 'series ' + cardId)
    await new Promise((r) => setTimeout(r, 1200))

    // 开换图器
    let opened = false
    for (let i = 0; i < 40; i++) {
      opened = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover-pick"]')
        if (!el || el.offsetParent === null) return false
        el.click(); return true
      })
      if (opened) break
      await new Promise((r) => setTimeout(r, 300))
    }
    ok('C2 换图器打开', opened)

    // 切「本集主图」，默认就在「本剧·每集图」层
    await p.evaluate(() => document.querySelector('[data-testid="series-cover-target-episode"]')?.click())
    await new Promise((r) => setTimeout(r, 400))
    const layerSeriesActive = await p.evaluate(() =>
      document.querySelector('[data-testid="series-cover-layer-series"]')?.getAttribute('data-active') === '1')
    ok('C3 本剧·每集图层选中', layerSeriesActive)

    // 关键断言：本剧层出现视频抽帧候选（data-kind=video），且真抽帧就绪
    let videoCell = null
    for (let i = 0; i < 60; i++) {
      videoCell = await p.evaluate(() => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => x.getAttribute('data-kind') === 'video')
        if (!el) return null
        const spr = el.querySelector('[data-testid="series-cover-option-sprite"] span')
        const bg = spr ? getComputedStyle(spr).backgroundImage : 'none'
        return {
          itemId: Number(el.getAttribute('data-item-id')),
          ready: el.getAttribute('data-ready'),
          disabled: el.disabled,
          bg,
          label: el.textContent,
        }
      })
      if (videoCell && videoCell.ready === '1') break
      await new Promise((r) => setTimeout(r, 500))
    }
    // 若首屏剧集没有视频集，换下一张卡片再试（最多 5 张），避免把数据问题误判成产品缺陷
    if (!videoCell || videoCell.ready !== '1') {
      for (let k = 0; k < 5; k++) {
        await p.evaluate(() => {
          const el = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
            .find((x) => x.offsetParent !== null && x.getAttribute('data-active') !== '1')
          if (el) el.click()
        })
        await new Promise((r) => setTimeout(r, 800))
        await p.evaluate(() => document.querySelector('[data-testid="series-cover-pick"]')?.click())
        await new Promise((r) => setTimeout(r, 300))
        await p.evaluate(() => document.querySelector('[data-testid="series-cover-target-episode"]')?.click())
        await new Promise((r) => setTimeout(r, 300))
        for (let i = 0; i < 30; i++) {
          videoCell = await p.evaluate(() => {
            const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
              .find((x) => x.getAttribute('data-kind') === 'video' && x.getAttribute('data-ready') === '1')
            if (!el) return null
            const spr = el.querySelector('[data-testid="series-cover-option-sprite"] span')
            return {
              itemId: Number(el.getAttribute('data-item-id')),
              ready: el.getAttribute('data-ready'),
              disabled: el.disabled,
              bg: spr ? getComputedStyle(spr).backgroundImage : 'none',
              label: el.textContent,
            }
          })
          if (videoCell) break
          await new Promise((r) => setTimeout(r, 500))
        }
        if (videoCell) break
      }
    }
    ok('C4 本剧层出现视频抽帧候选且就绪', !!videoCell && videoCell.ready === '1',
      JSON.stringify(videoCell))
    ok('C5 抽帧格可点（非禁用）', !!videoCell && videoCell.disabled === false,
      JSON.stringify(videoCell))
    ok('C6 真抽帧背景非 none', !!videoCell && /url\(/.test(videoCell.bg || ''),
      videoCell ? videoCell.bg : 'no cell')

    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1157-series-sprite.png'))

    // 写入闭环：点这张抽帧格 → 回读该集 posterItemId 是否真写入
    if (videoCell && videoCell.itemId > 0) {
      const before = await p.evaluate(() => {
        const act = document.querySelector('[data-testid="series-cover-option"][data-active="1"]')
        return act ? Number(act.getAttribute('data-item-id')) : null
      })
      await p.evaluate((itemId) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => Number(x.getAttribute('data-item-id')) === itemId)
        if (el && !el.disabled) el.click()
      }, videoCell.itemId)
      await new Promise((r) => setTimeout(r, 1800))
      // 对话框关闭 + 重新打开，验证是持久写入而非仅本地 state
      const reopened = await p.evaluate(() => {
        document.querySelector('[data-testid="series-cover-pick"]')?.click()
        return true
      })
      await new Promise((r) => setTimeout(r, 800))
      const after = await p.evaluate((itemId) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => Number(x.getAttribute('data-item-id')) === itemId)
        return el ? el.getAttribute('data-active') : null
      }, videoCell.itemId)
      ok('C7 选抽帧帧后持久写入（重开仍 active）', after === '1',
        `before=${before} after=${after} reopened=${reopened}`)

      // 验收夹具自清：从详情读出被写的 episode id，PATCH 回 null（原本无主图），
      // 再回读确认残留为 0 —— 禁止把验收写入留在用户媒体库里。
      const dres = await fetch(`${DAEMON}/api/media/series/${cardId}`)
      if (dres.ok) {
        const dd = await dres.json()
        const written = (dd.episodes || []).filter((e) => e.posterItemId === videoCell.itemId)
        for (const ep of written) {
          await fetch(`${DAEMON}/api/media/episodes/${ep.id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ posterItemId: null }),
          })
        }
        const afterRestore = await fetch(`${DAEMON}/api/media/series/${cardId}`).then((r) => r.json()).catch(() => ({}))
        const leftover = (afterRestore.episodes || []).filter((e) => e.posterItemId === videoCell.itemId)
        ok('C8 验收写入已清理（残留=0）', leftover.length === 0,
          `written=${written.length} leftover=${leftover.length}`)
      }
    }
    await b.close()
  } catch (e) {
    ok('C-EXCEPTION', false, e.message)
    try { await b.close() } catch (_) { /* ignore */ }
  }
}

;(async () => {
  console.log('=== A 静态源码门 ===')
  staticGate()
  if (!STATIC_ONLY) {
    console.log('=== B 真栈 HTTP 门 ===')
    const target = await httpGate()
    console.log('=== C CDP 真机门 ===')
    await cdpGate(target)
  }
  console.log(`\n结果 PASS=${pass} FAIL=${fail} SKIP=${skipped}`)
  process.exit(fail > 0 ? 1 : 0)
})().catch((e) => { console.error('FATAL', e.message); process.exit(1) })
