'use strict'
/**
 * BUG-1240 验收（BUG-1236 NG 重开）：「更换本集主图」必须真选图、真写库、**真变画面**。
 *
 * BUG-1236 只修了「剧集封面」(series-cover / coverItemId)，验收脚本也只测了那条链路 ——
 * 用户报的是「更换本集主图」(episode-poster / posterItemId)，目标错误，对策失效。
 *
 * 判据：
 *  A 静态契约门：选 video 候选必须把预览帧号写入 posterFrameIndex；SpriteThumb 回传帧号。
 *  B 真栈门（非静态）：
 *    B1 打开剧集详情
 *    B2 回读当前聚焦集的 posterItemId + 本集主图 img src
 *    B3 从 episode-poster-pick 入口打开换图器（不是 series-cover-pick）
 *    B4 找一张 video 候选（itemId ≠ 当前主图）—— 根因只在 video 分支现形
 *    B5 点候选 → 回读 episode 确认 posterItemId + posterFrameIndex 落库
 *    B6 **本集主图 img src 真变化**（核心：用户看到「换了没反应」）
 *    B7 夹具自清（残留=0）
 *  C 反向变异：装回「只写 posterItemId 不写帧号」必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1240_episode_poster_pick.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1240_DAEMON || 'http://127.0.0.1:19786'
const UI = process.env.BUG1240_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')
const F_DETAIL = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
function segment(src, startMark, endMark) {
  const a = src.indexOf(startMark)
  const b = a >= 0 ? src.indexOf(endMark, a) : -1
  return a >= 0 && b > a ? src.slice(a, b) : ''
}

/** 静态契约门：锁住根因 —— 帧号必须从 SpriteThumb 回传并写进 patchEpisode。 */
function inspect() {
  const d = read(F_DETAIL)
  const saveSeg = segment(d, 'const saveEpisodePoster =', 'const pickImage =')
  return {
    // A1 saveEpisodePoster 必须写 posterFrameIndex（根因：旧实现只写 posterItemId）
    framePersist:
      /patch\.posterFrameIndex = frame/.test(saveSeg) &&
      /pickFrameIndex\[itemId\]/.test(saveSeg) &&
      /const patch[\s\S]{0,120}posterItemId: itemId/.test(saveSeg),
    // A2 SpriteThumb 必须把预览中间帧 idx 回传父层（符号唯一，直接查全文）
    frameCapture:
      /onFrameIndex\?: \(index: number\) => void/.test(d) &&
      /cbRef\.current\.onFrameIndex\?\.\(idx\)/.test(d) &&
      /setPickFrameIndex\(\(s\) => \(s\[c\.itemId\] === idx \? s : \{ \.\.\.s, \[c\.itemId\]: idx \}\)\)/.test(d),
  }
}
function staticGate() {
  const g = inspect()
  ok('A1 选 video 候选把预览帧号写进 patchEpisode', g.framePersist)
  ok('A2 SpriteThumb 回传预览中间帧号', g.frameCapture)
  return g
}

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const short = (s) => s ? String(s).slice(0, 90) : null

async function fetchJson(url, init) {
  const r = await fetch(url, init)
  const t = await r.text()
  let j = null
  try { j = JSON.parse(t) } catch (_) { /* leave null */ }
  return { status: r.status, body: j, text: t }
}

/** 反向变异：装回旧实现（只写 posterItemId、不回传帧号）必须判红。 */
function teeth() {
  console.log('=== C 反向变异（装回旧实现必须判红）===')
  const mutants = [
    {
      name: 'C1 去掉 saveEpisodePoster 的帧号落库（BUG-1240 根因回归）',
      file: F_DETAIL,
      from: '      if (frame != null) patch.posterFrameIndex = frame',
      to: '      if (frame != null) void frame /* 旧实现：不写帧号 */',
      mustRed: ['A1'],
    },
    {
      name: 'C2 去掉 SpriteThumb 回传帧号',
      file: F_DETAIL,
      from: '        cbRef.current.onFrameIndex?.(idx)\n        cbRef.current.onReady()',
      to: '        cbRef.current.onReady()',
      mustRed: ['A2'],
    },
  ]
  for (const m of mutants) {
    const src = read(m.file)
    const crlf = src.includes('\r\n')
    const normalized = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!normalized.includes(m.from)) { ok(m.name + ' 变异锚点存在', false, 'anchor missing'); continue }
    const mutated0 = normalized.replace(m.from, m.to)
    const mutated = crlf ? mutated0.replace(/\n/g, '\r\n') : mutated0
    fs.writeFileSync(path.join(ROOT, m.file), mutated)
    let red = []
    try {
      const g = inspect()
      if (!g.framePersist) red.push('A1')
      if (!g.frameCapture) red.push('A2')
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), src)
    }
    const hit = m.mustRed.every((x) => red.includes(x))
    ok(m.name + ' 判红', hit, 'red=' + JSON.stringify(red))
  }
}

async function main() {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1500))

    let seriesId = null
    for (let i = 0; i < 40; i++) {
      seriesId = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="series-card"]')
        if (!el || el.offsetParent === null) return null
        const id = Number(el.getAttribute('data-series-id'))
        el.click()
        return id || null
      })
      if (seriesId) break
      await new Promise((r) => setTimeout(r, 300))
    }
    ok('B1 剧集详情打开', !!seriesId, 'series=' + seriesId)
    if (!seriesId) return
    await new Promise((r) => setTimeout(r, 1000))

    const before = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
    ok('B2 详情回读', before.status === 200 && !!before.body)
    const eps = before.body?.episodes || []
    const cur = eps[0]
    const oldPoster = cur?.posterItemId ?? null
    ok('B2b 当前聚焦集可取', !!cur, 'ep=' + (cur?.id ?? null) + ' oldPoster=' + oldPoster)

    const srcBefore = await p.evaluate(() => {
      const im = document.querySelector('[data-testid="episode-preview-poster"]')
      return im ? im.getAttribute('src') : null
    })
    console.log('   poster src before=' + short(srcBefore))

    // 关键：走 episode-poster-pick 入口，不是 series-cover-pick
    let opened = false
    for (let i = 0; i < 40; i++) {
      opened = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="episode-poster-pick"]')
        if (!el || el.offsetParent === null) return false
        el.click(); return true
      })
      if (opened) break
      await new Promise((r) => setTimeout(r, 300))
    }
    ok('B3 本集主图换图器打开', opened)
    await new Promise((r) => setTimeout(r, 700))

    // 强制受体 = 本集主图（防默认落到 cover）
    await p.evaluate(() => document.querySelector('[data-testid="series-cover-target-episode"]')?.click())
    await new Promise((r) => setTimeout(r, 400))

    let cell = null
    for (let i = 0; i < 60; i++) {
      cell = await p.evaluate((excludeId) => {
        // 根因只在 video 分支现形：必须选一张 ready 的 video 候选（photo 无帧号概念）
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => x.getAttribute('data-kind') === 'video' &&
            x.getAttribute('data-ready') === '1' && !x.disabled &&
            Number(x.getAttribute('data-item-id')) !== excludeId)
        if (!el) return null
        return { itemId: Number(el.getAttribute('data-item-id')), kind: el.getAttribute('data-kind') }
      }, oldPoster)
      if (cell) break
      await new Promise((r) => setTimeout(r, 400))
    }
    ok('B4 存在可点 video 候选（≠ 当前主图）', !!cell && cell.kind === 'video', JSON.stringify(cell))

    if (cell) {
      await p.evaluate((id) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => Number(x.getAttribute('data-item-id')) === id)
        if (el && !el.disabled) el.click()
      }, cell.itemId)
      await new Promise((r) => setTimeout(r, 1800))

      // episode 数据只在 series detail 里回读（无独立 GET /episodes/:id）
      const after = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
      const afterEp = (after.body?.episodes || []).find((e) => e.id === cur.id)
      ok('B5 posterItemId 落库', afterEp?.posterItemId === cell.itemId,
        `want=${cell.itemId} got=${afterEp?.posterItemId}`)
      // BUG-1240 根因判据：video 候选必须同时落库帧号（旧实现缺此 ⇒ 画面不变）
      ok('B5b video 候选的预览帧号一并落库', afterEp?.posterFrameIndex != null,
        `posterFrameIndex=${afterEp?.posterFrameIndex}`)

      let srcAfter = null
      for (let i = 0; i < 30; i++) {
        srcAfter = await p.evaluate(() => {
          const im = document.querySelector('[data-testid="episode-preview-poster"]')
          if (!im) return null
          return im.getAttribute('src') + '|' + (im.getAttribute('data-poster-kind') || '')
        })
        if (srcAfter && srcAfter !== srcBefore) break
        await new Promise((r) => setTimeout(r, 300))
      }
      ok('B6 本集主图画面随选中变化（换了有反应）',
        !!srcAfter && srcAfter !== srcBefore,
        `before=${short(srcBefore)} after=${short(srcAfter)}`)

      // 夹具自清（posterItemId + 帧号都恢复；后端换条目会清帧号，显式写回更稳）
      await fetchJson(`${DAEMON}/api/media/episodes/${cur.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ posterItemId: oldPoster, posterFrameIndex: cur?.posterFrameIndex ?? null }),
      })
      const restored = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
      const restoredEp = (restored.body?.episodes || []).find((e) => e.id === cur.id)
      ok('B7 夹具自清（残留=0）',
        (restoredEp?.posterItemId ?? null) === oldPoster &&
        (restoredEp?.posterFrameIndex ?? null) === (cur?.posterFrameIndex ?? null),
        `want=${oldPoster}/${cur?.posterFrameIndex ?? null} got=${restoredEp?.posterItemId}/${restoredEp?.posterFrameIndex}`)
    }
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1240_episode_poster_pick.png'))
  } catch (e) {
    ok('B-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) { /* ignore */ }
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  if (TEETH) teeth()
  if (!STATIC_ONLY) {
    console.log('=== B 真栈门 ===')
    await main()
  }
  console.log(`总计: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
