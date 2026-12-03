'use strict'
/**
 * BUG-1236 验收：更换主图必须真选图、真写库、真变画面；验收不得静态假绿。
 *
 * 三层判据（缺一即 FAIL，禁止恒绿）：
 *  A. 静态契约门：patchEpisode 与 patchSeries 同样失效缓存+广播；coverSaving 静默
 *     返回必须有可见反馈；photo 候选可点性不得被图片加载状态（ready）吞掉
 *     （BUG-1236 NG 2026-12-03「完全没法点」）；渲染层支持 video 封面。
 *  B. 真栈 wire 门：CDP 打开剧集详情 → 更换主图 → 点候选 → 捕获 PATCH body 的
 *     coverItemId → 回读详情确认落库 → 断言封面 src 指向所选条目 → 夹具自清。
 *  C. 反向变异：装回旧实现（去缓存失效 / 静默 return / photo ready 门槛 / 去 video
 *     封面分支）必须判红。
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
    // A2 saving 期间必须有可见反馈：候选 blocked 含 coverSaving + footer 两按钮 disabled
    noSilentReturn:
      /const blocked =\s*\n\s*coverSaving \|\|/.test(d) &&
      (d.match(/disabled=\{coverSaving\}/g) || []).length >= 2,
    // A3 BUG-1236 NG：photo 候选可点性与图片加载状态解耦。
    // blocked 段只由 coverSaving / (previewBusy && canGenerate) / (isVideo && failed && !canGenerate) 三者决定，
    // blocked 段内不得出现 `!ready && !canGenerate`（旧实现把 photo 加载门槛当禁用条件）。
    // 注意：只在 blocked 段做否定判断，代码注释里复述旧表达式不算回归。
    photoClick:
      (() => {
        const blk = segment(d, 'const blocked =', '// BUG-960')
        return /coverSaving \|\|/.test(blk) &&
          /\(previewBusy && canGenerate\) \|\|/.test(blk) &&
          /\(isVideo && failed && !canGenerate\)/.test(blk) &&
          !/\(!ready && !canGenerate\)/.test(blk) &&
          /if \(canGenerate\) \{\s*\n\s*void runSpriteGenerate\(\[c\.itemId\]\)\s*\n\s*return\s*\n\s*\}\s*\n\s*pickImage\(c\.itemId\)/.test(d)
      })(),
    // A4 渲染层支持 video 封面（否则选了视频封面画面不变）
    videoCoverRender:
      /resolveSeriesCover/.test(present) &&
      /coverKind === 'video' && detail\.coverItemId != null/.test(present) &&
      /mediaItemSpriteJpgUrl\(detail\.coverItemId\)/.test(present),
    // A5 BUG-1236 NG（2026-12-03 第四次）：受体由入口决定，弹窗内不再摆切换行。
    // 三个入口（series-cover-pick / episode-poster-pick / 生成图面板）都显式传 target，
    // 再让用户重选 = 冗余，且切了受体候选层不重算 ⇒「这个好了那个坏」的死循环。
    targetRowRemoved:
      !/data-testid="series-cover-target"/.test(d) &&
      !/setPickTarget\('cover'\)/.test(d) &&
      !/setPickTarget\('episode'\)/.test(d) &&
      /pickTarget === 'cover'/.test(d) &&
      /media\.series\.coverTargetCover/.test(d),
    // A6 四行 → 一行：层切换与生成按钮必须在同一容器 `series-cover-toolbar` 内。
    singleToolbar:
      /data-testid="series-cover-toolbar"/.test(d) &&
      (() => {
        const tb = segment(d, 'data-testid="series-cover-toolbar"', 'series-cover-only-active')
        return /series-cover-layers/.test(tb) && /series-cover-generate/.test(tb)
      })(),
    // A7 搜索框只在「其他图片」层渲染（本剧层个位数候选，过滤框无信息可筛）。
    filterOnlyOthers:
      /\{pickLayer === 'others' \? \(\s*\n\s*<ClearableInput/.test(d),
    // A8 本剧视频本体必须排除出「其他图片」层（否则层里出现无名视频条目）。
    ownVideoExcluded:
      /for \(const ep of detail\.episodes\) \{\s*\n\s*if \(ep\.itemId > 0\) s\.add\(ep\.itemId\)/.test(d),
    // A9 「本层只有当前图」必须给引导，指向唯一有别的图的层。
    onlyActiveHint:
      /series-cover-only-active/.test(d) && /media\.series\.coverPickOnlyActive/.test(d),
  }
}

function staticGate() {
  const g = inspect()
  ok('A1 patchEpisode 与 patchSeries 都失效缓存+广播', g.cacheSync)
  ok('A2 coverSaving 早退有可见反馈（非静默 return）', g.noSilentReturn)
  ok('A3 photo 候选 ready 门槛不吞点击', g.photoClick)
  ok('A4 渲染层支持 video 封面', g.videoCoverRender)
  ok('A5 受体切换行已删（入口即受体）', g.targetRowRemoved)
  ok('A6 层切换与生成按钮同一工具条', g.singleToolbar)
  ok('A7 搜索框只在「其他图片」层', g.filterOnlyOthers)
  ok('A8 本剧视频本体排除出「其他图片」层', g.ownVideoExcluded)
  ok('A9 「本层只有当前图」有切层引导', g.onlyActiveHint)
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
    // BUG-1236 NG：受体由入口决定 —— 弹窗内不得再有切换行；工具条必须单行。
    const shell = await p.evaluate(() => {
      const layers = document.querySelector('[data-testid="series-cover-layers"]')
      const gen = document.querySelector('[data-testid="series-cover-generate"]')
      const filter = document.querySelector('[data-testid="episode-image-series-filter"]')
      const title = document.querySelector('[data-testid="series-cover-picker"] h2')?.textContent || ''
      return {
        hasTargetRow: !!document.querySelector('[data-testid="series-cover-target"]'),
        sameRow: !!(layers && gen) &&
          Math.abs(layers.getBoundingClientRect().top - gen.getBoundingClientRect().top) < 4,
        filterVisible: !!filter && filter.getBoundingClientRect().height > 0,
        title,
      }
    })
    ok('B3a 无受体切换行', !shell.hasTargetRow, JSON.stringify(shell))
    ok('B3b 层与生成按钮同一行', shell.sameRow, JSON.stringify(shell))
    ok('B3c series 层无搜索框', !shell.filterVisible, JSON.stringify(shell))
    ok('B3d 标题写明受体（剧集封面）', /剧集封面|cover/i.test(shell.title), shell.title)

    // 找一张 ready 的可点候选（photo 或 video 抽帧）。
    // 本剧层可能只有「当前封面」本身 —— 那不是缺陷而是数据事实（A9 有引导），
    // 此时切到「其他图片」层取一张，才能验证「真换」。
    const findCell = async (excludeId) => {
      let c = null
      for (let i = 0; i < 40; i++) {
        c = await p.evaluate((ex) => {
          const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
            .find((x) => x.getAttribute('data-ready') === '1' && !x.disabled &&
              Number(x.getAttribute('data-item-id')) !== ex)
          if (!el) return null
          return { itemId: Number(el.getAttribute('data-item-id')), kind: el.getAttribute('data-kind') }
        }, excludeId)
        if (c) break
        await new Promise((r) => setTimeout(r, 400))
      }
      return c
    }
    let cell = await findCell(oldCover)
    if (!cell) {
      await p.evaluate(() => document.querySelector('[data-testid="series-cover-layer-others"]')?.click())
      await new Promise((r) => setTimeout(r, 1500))
      const othersFilter = await p.evaluate(() => {
        const f = document.querySelector('[data-testid="episode-image-series-filter"]')
        return !!f && f.getBoundingClientRect().height > 0
      })
      ok('B3e 其他图片层出现搜索框', othersFilter)
      cell = await findCell(oldCover)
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

    // ===== B9 入口2「本集主图」：两个换图功能都必须真生效（用户报「这个好了那个坏」）=====
    {
      const epBefore = (await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)).body?.episodes?.[0]
      let openedEp = false
      for (let i = 0; i < 40; i++) {
        openedEp = await p.evaluate(() => {
          const el = document.querySelector('[data-testid="episode-poster-pick"]')
          if (!el || el.offsetParent === null) return false
          el.click(); return true
        })
        if (openedEp) break
        await new Promise((r) => setTimeout(r, 300))
      }
      const epShell = await p.evaluate(() => {
        const t = document.querySelector('[data-testid="series-cover-picker"] h2')?.textContent || ''
        return { title: t, hasTargetRow: !!document.querySelector('[data-testid="series-cover-target"]') }
      })
      ok('B9a 本集主图入口可打开且标题写明集号', openedEp && /第\s*\d+\s*集/.test(epShell.title), JSON.stringify(epShell))
      ok('B9b 本集主图入口无受体切换行', !epShell.hasTargetRow)
      // 本集层若无第二张候选，切 others 取一张
      await p.evaluate(() => document.querySelector('[data-testid="series-cover-layer-others"]')?.click())
      await new Promise((r) => setTimeout(r, 1500))
      const epCell = await findCell(epBefore?.posterItemId ?? null)
      ok('B9c 本集主图有可点候选', !!epCell, JSON.stringify(epCell))
      if (epCell && epBefore) {
        await p.evaluate((id) => {
          const el = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
            .find((x) => Number(x.getAttribute('data-item-id')) === id)
          if (el && !el.disabled) el.click()
        }, epCell.itemId)
        await new Promise((r) => setTimeout(r, 1800))
        const epAfter = (await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)).body?.episodes?.[0]
        ok('B9d 本集主图写库（posterItemId 变化）',
          String(epAfter?.posterItemId) !== String(epBefore.posterItemId),
          `before=${epBefore.posterItemId} after=${epAfter?.posterItemId}`)
        // 夹具自清
        await fetchJson(`${DAEMON}/api/media/episodes/${epBefore.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            posterItemId: epBefore.posterItemId ?? null,
            posterFrameIndex: epBefore.posterFrameIndex ?? null,
          }),
        })
        const epRestored = (await fetchJson(`${DAEMON}/api/media/series/${seriesId}`)).body?.episodes?.[0]
        ok('B9e 本集主图夹具清理（残留=0）',
          String(epRestored?.posterItemId) === String(epBefore.posterItemId),
          `want=${epBefore.posterItemId} got=${epRestored?.posterItemId}`)
      }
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
      name: 'C2 去掉 coverSaving 可见反馈（静默吞点击）',
      file: F.detail,
      from: 'const blocked =\n          coverSaving ||\n          (previewBusy && canGenerate) ||\n          (isVideo && failed && !canGenerate)',
      to: 'const blocked =\n          false ||\n          (previewBusy && canGenerate) ||\n          (isVideo && failed && !canGenerate)',
      mustRed: ['A2'],
    },
    {
      name: 'C3 装回 photo !ready 门槛吞点击（BUG-1236 NG 回归）',
      file: F.detail,
      from: 'const blocked =\n          coverSaving ||\n          (previewBusy && canGenerate) ||\n          (isVideo && failed && !canGenerate)',
      to: 'const blocked =\n          coverSaving ||\n          (previewBusy && canGenerate) ||\n          (!ready && !canGenerate)',
      mustRed: ['A3'],
    },
    {
      name: 'C4 去掉渲染层 video 封面分支',
      file: F.present,
      from: "if (detail.coverKind === 'video' && detail.coverItemId != null) {\n    return mediaItemSpriteJpgUrl(detail.coverItemId)\n  }",
      to: '',
      mustRed: ['A4'],
    },
    {
      // BUG-1236 第四次 NG 的核心回归：把「受体切换行」装回去。
      name: 'C5 装回受体切换行（入口即受体的死循环回归）',
      file: F.detail,
      from: '            {/* BUG-1236（用户 2026-12-03「4 栏冗余 / 3 栏一个按钮占一行」）：',
      to: '            <div data-testid="series-cover-target"><button type="button" onClick={() => setPickTarget(\'cover\')}>x</button></div>\n            {/* BUG-1236（用户 2026-12-03「4 栏冗余 / 3 栏一个按钮占一行」）：',
      mustRed: ['A5'],
    },
    {
      // 搜索框无条件渲染（回到「本剧层也摆过滤框」的冗余）。
      name: 'C6 搜索框无条件渲染（本剧层也摆过滤框）',
      file: F.detail,
      from: "{pickLayer === 'others' ? (\n              <ClearableInput",
      to: "{true ? (\n              <ClearableInput",
      mustRed: ['A7'],
    },
    {
      // 本剧视频本体不再排除（「其他图片」层混入无名视频）。
      name: 'C7 本剧视频本体不排除（其他图片层混入本剧视频）',
      file: F.detail,
      from: '      if (ep.itemId > 0) s.add(ep.itemId)\n',
      to: '',
      mustRed: ['A8'],
    },
    {
      // 删掉「只有当前图」引导（用户再次面对「换不了」而不知去哪换）。
      name: 'C8 删掉「本层只有当前图」引导',
      file: F.detail,
      from: 'data-testid="series-cover-only-active"',
      to: 'data-testid="guidance-removed"',
      mustRed: ['A9'],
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
      if (!g.targetRowRemoved) red.push('A5')
      if (!g.singleToolbar) red.push('A6')
      if (!g.filterOnlyOthers) red.push('A7')
      if (!g.ownVideoExcluded) red.push('A8')
      if (!g.onlyActiveHint) red.push('A9')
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
