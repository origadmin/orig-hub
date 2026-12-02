'use strict'
/**
 * BUG-1236 验收：更换主图必须真选图、真写库、真变画面；验收不得静态假绿。
 *
 * 三层判据（缺一即 FAIL，禁止恒绿）：
 *  A. 静态契约门：patchEpisode 与 patchSeries 同样失效缓存+广播；coverSaving 静默
 *     返回必须有可见反馈；候选 ready 门槛不得吞掉 photo 点击；渲染层支持 video 封面。
 *  B. 真栈 wire 门：CDP 打开剧集详情 → 更换主图 → 点候选 → 捕获 PATCH body 的
 *     coverItemId → 回读详情确认落库 → 断言封面 src 指向所选条目 → 夹具自清。
 *  C. 反向变异：装回旧实现（去缓存失效 / 静默 return / ready 吞点击）必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1236_cover_pick.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1236_DAEMON || 'http://127.0.0.1:19786'
const UI = process.env.BUG1236_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

const F = {
  detail: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  api: 'tauri-shell/src/api/media.ts',
  present: 'tauri-shell/src/lib/episodePresentation.ts',
}

function segment(src, startMark, endMark) {
  const a = src.indexOf(startMark)
  const b = a >= 0 ? src.indexOf(endMark, a) : -1
  return a >= 0 && b > a ? src.slice(a, b) : ''
}

function inspect() {
  const d = read(F.detail)
  const api = read(F.api)
  const present = read(F.present)
  const patchEp = segment(api, 'export async function patchEpisode(', '/** 挂条目为某集的备用来源')
  const patchSe = segment(api, 'export async function patchSeries(', 'BUG-1195：删除剧集')

  return {
    // A1 两处 PATCH 都失效缓存+广播（唯一根因之一：episode 缺）
    cacheSync:
      /invalidateCache\(\)/.test(patchSe) && /notifyMediaChanged\(\)/.test(patchSe) &&
      /invalidateCache\(\)/.test(patchEp) && /notifyMediaChanged\(\)/.test(patchEp),
    // A2 saving 期间必须有可见反馈：候选 disabled 表达式 + footer 两按钮 disabled
    noSilentReturn:
      /disabled=\{coverSaving \|\| \(previewBusy && canGenerate\) \|\| \(!ready && !canGenerate\)\}/.test(d) &&
      (d.match(/disabled=\{coverSaving\}/g) || []).length >= 2,
    // A3 候选点击不得被 ready 门槛吞掉：未 ready 视频走生成，其余照常 pickImage
    photoClick:
      /if \(!ready\) \{\s*\n\s*if \(canGenerate\) void runSpriteGenerate\(\[c\.itemId\]\)\s*\n\s*return\s*\n\s*\}\s*\n\s*pickImage\(c\.itemId\)/.test(d),
    // A4 渲染层支持 video 封面（否则选了视频封面画面不变）
    videoCoverRender:
      /resolveSeriesCover/.test(present) &&
      /coverKind === 'video' && detail\.coverItemId != null/.test(present) &&
      /mediaItemSpriteJpgUrl\(detail\.coverItemId\)/.test(present),
  }
}

function staticGate() {
  const g = inspect()
  ok('A1 patchEpisode 与 patchSeries 都失效缓存+广播', g.cacheSync)
  ok('A2 coverSaving 早退有可见反馈（非静默 return）', g.noSilentReturn)
  ok('A3 photo 候选 ready 门槛不吞点击', g.photoClick)
  ok('A4 渲染层支持 video 封面', g.videoCoverRender)
  return g
}

async function fetchJson(url, init) {
  const r = await fetch(url, init)
  const t = await r.text()
  let j = null
  try { j = JSON.parse(t) } catch (_) { /* leave null */ }
  return { status: r.status, body: j, text: t }
}

async function cdpGate() {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1500))

    // 打开一张剧集详情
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
    if (!seriesId) { ok('B1 剧集详情打开', false, '无 series-card'); await b.close(); return }
    ok('B1 剧集详情打开', true, 'series ' + seriesId)
    await new Promise((r) => setTimeout(r, 1000))

      const before = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
    ok('B2 详情回读', before.status === 200 && !!before.body)
    const oldCover = before.body?.coverItemId ?? null
    const coverSrcBefore = await p.evaluate(() => {
      const im = document.querySelector('[data-testid="series-cover"] img')
      return im ? im.getAttribute('src') : null
    })

    // 开换图器（cover 受体是默认）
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
    ok('B3 换图器打开', opened)
    await p.evaluate(() => document.querySelector('[data-testid="series-cover-target-cover"]')?.click())
    await new Promise((r) => setTimeout(r, 400))

    // 找一张 ready 的可点候选（photo 或 video 抽帧，两者都是合法封面来源）
    let cell = null
    for (let i = 0; i < 60; i++) {
      cell = await p.evaluate((excludeId) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => x.getAttribute('data-ready') === '1' && !x.disabled &&
            Number(x.getAttribute('data-item-id')) !== excludeId)
        if (!el) return null
        return {
          itemId: Number(el.getAttribute('data-item-id')),
          kind: el.getAttribute('data-kind'),
        }
      }, oldCover)
      if (cell) break
      await new Promise((r) => setTimeout(r, 400))
    }
    ok('B4 存在可点候选（photo 或已就绪 video 抽帧）', !!cell, JSON.stringify(cell))
    if (cell) {
      await p.evaluate((id) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => Number(x.getAttribute('data-item-id')) === id)
        if (el && !el.disabled) el.click()
      }, cell.itemId)
      await new Promise((r) => setTimeout(r, 1800))

      // 落库真源：coverItemId = 候选 id（比 wire 更硬，直接读回）
      const after = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
      ok('B5 点候选触发写库（coverItemId 变化）',
        after.body?.coverItemId !== oldCover || oldCover === cell.itemId,
        `old=${oldCover} got=${after.body?.coverItemId}`)
      ok('B6 coverItemId 落库', after.body?.coverItemId === cell.itemId,
        `old=${oldCover} want=${cell.itemId} got=${after.body?.coverItemId}`)

      // 画面真变化（用户核心诉求「换了没反应」）：onChanged 重取后封面 src 必变
      let coverSrcAfter = null
      for (let i = 0; i < 30; i++) {
        coverSrcAfter = await p.evaluate(() => {
          const im = document.querySelector('[data-testid="series-cover"] img')
          return im ? im.getAttribute('src') : null
        })
        if (coverSrcAfter && coverSrcAfter !== coverSrcBefore) break
        await new Promise((r) => setTimeout(r, 300))
      }
      ok('B6b 封面画面随选中变化（换了有反应）',
        !!coverSrcAfter && coverSrcAfter !== coverSrcBefore,
        `before=${coverSrcBefore} after=${coverSrcAfter}`)

      // 重开换图器验证持久 + 封面 src 指向所选条目
      await p.evaluate(() => document.querySelector('[data-testid="series-cover-pick"]')?.click())
      await new Promise((r) => setTimeout(r, 900))
      const active = await p.evaluate((id) => {
        const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((x) => Number(x.getAttribute('data-item-id')) === id)
        return el ? el.getAttribute('data-active') : null
      }, cell.itemId)
      ok('B7 重开仍选中（持久写入）', active === '1', 'active=' + active)

      // 夹具自清：恢复原 coverItemId
      await fetchJson(`${DAEMON}/api/media/series/${seriesId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverItemId: oldCover }),
      })
      const restored = await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)
      ok('B8 验收夹具清理（残留=0）', (restored.body?.coverItemId ?? null) === oldCover,
        `want=${oldCover} got=${restored.body?.coverItemId}`)
    }
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1236_cover_pick.png'))
  } catch (e) {
    ok('B-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) { /* ignore */ }
  }
}

function teeth() {
  console.log('=== C 反向变异（装回旧实现必须判红）===')
  const mutants = [
    {
      name: 'C1 去掉 patchEpisode 的 invalidateCache',
      file: F.api,
      from: '  invalidateCache()\n  notifyMediaChanged()\n  return res\n}\n\n/** 挂条目为某集的备用来源',
      to: '  return res\n}\n\n/** 挂条目为某集的备用来源',
      mustRed: ['A1'],
    },
    {
      name: 'C2 去掉候选 disabled 可见反馈（静默吞点击）',
      file: F.detail,
      from: 'disabled={coverSaving || (previewBusy && canGenerate) || (!ready && !canGenerate)}',
      to: 'disabled={false}',
      mustRed: ['A2'],
    },
    {
      name: 'C3 让 photo 未 ready 一律吞点击',
      file: F.detail,
      from: 'if (!ready) {\n                if (canGenerate) void runSpriteGenerate([c.itemId])\n                return\n              }\n              pickImage(c.itemId)',
      to: 'if (!ready) return\n              pickImage(c.itemId)',
      mustRed: ['A3'],
    },
    {
      name: 'C4 去掉渲染层 video 封面分支',
      file: F.present,
      from: "if (detail.coverKind === 'video' && detail.coverItemId != null) {\n    return mediaItemSpriteJpgUrl(detail.coverItemId)\n  }",
      to: '',
      mustRed: ['A4'],
    },
  ]
  for (const m of mutants) {
    const src = read(m.file)
    // 文件可能是 CRLF（Windows checkout），锚点统一按 LF 匹配，写回时保留原行尾。
    const crlf = src.includes('\r\n')
    const normalized = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!normalized.includes(m.from)) { ok(m.name + ' 变异锚点存在', false, 'anchor missing'); continue }
    const mutated0 = normalized.replace(m.from, m.to)
    const mutated = crlf ? mutated0.replace(/\n/g, '\r\n') : mutated0
    const saved = src
    fs.writeFileSync(path.join(ROOT, m.file), mutated)
    let red = []
    try {
      const g = inspect()
      if (!g.cacheSync) red.push('A1')
      if (!g.noSilentReturn) red.push('A2')
      if (!g.photoClick) red.push('A3')
      if (!g.videoCoverRender) red.push('A4')
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), saved) // 反向变异还原 mtime 由 check-delivery 处理
    }
    const hit = m.mustRed.length ? m.mustRed.every((x) => red.includes(x)) : red.length > 0
    ok(m.name + ' 判红', hit, 'red=' + JSON.stringify(red))
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  if (!STATIC_ONLY) {
    console.log('=== B 真栈 wire 门 ===')
    await cdpGate()
  }
  if (TEETH) teeth()
  console.log(`\n结果 PASS=${pass} FAIL=${fail}`)
  process.exit(fail > 0 ? 1 : 0)
})().catch((e) => { console.error('FATAL', e.message); process.exit(1) })
