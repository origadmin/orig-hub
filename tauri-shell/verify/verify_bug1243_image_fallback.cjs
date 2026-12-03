'use strict'
/**
 * BUG-1243 验收：坏图必须有保底回退，不得裸露浏览器破图 ICON。
 *
 * 三层（缺一即 FAIL）：
 *  A 静态契约：CoverImage 内置 broken 分支 + src 变化复位 + 按 kind 选图标；
 *     EpisodeList / ItemDetailDialog 不再用裸 <img> 承载可能失败的图。
 *  B 真栈：把卡片图 src 改成必然 404，必须出现 cover-image-fallback，
 *     且原 <img> 消失、无 naturalWidth===0 的可见破图。
 *  C 反向变异：删掉 broken 分支必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1243_image_fallback.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1243_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const F = {
  cover: 'tauri-shell/src/components/media/CoverImage.tsx',
  list: 'tauri-shell/src/components/media/EpisodeList.tsx',
  detail: 'tauri-shell/src/components/media/ItemDetailDialog.tsx',
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function inspect() {
  const c = read(F.cover)
  const l = read(F.list)
  const d = read(F.detail)
  return {
    // A1 失败分支存在且渲染统一占位（不是隐藏 / 不是空）
    fallbackBranch: /if \(broken\) \{/.test(c) && /data-testid="cover-image-fallback"/.test(c),
    // A2 换源必须复位（外部「404 回落原图」链路不被占位吞掉）
    resetOnSrc:
      /useEffect\(\(\) => \{\s*\n\s*setBroken\(false\)/.test(c) && /\}, \[src\]\)/.test(c),
    // A3 onError 先调外部再落本地占位
    onErrorChain: /onError\?\.\(e\)\s*\n\s*setBroken\(true\)/.test(c),
    // A4 占位按 kind 给图标（不是一律同一个）
    iconByKind: /kind === 'video' \? Film : kind === 'photo' \? ImageIcon : FileQuestion/.test(c),
    // A5 剧集列表与条目详情不再裸 <img> 承载可能失败的图
    noBareImg:
      /<CoverImage/.test(l) && !/<img\s*\n\s*src=\{ep\.poster/.test(l) &&
      /<CoverImage/.test(d),
  }
}

function staticGate() {
  const g = inspect()
  ok('A1 CoverImage 失败落统一占位', g.fallbackBranch)
  ok('A2 换源自动复位失败态', g.resetOnSrc)
  ok('A3 onError 先外部再占位', g.onErrorChain)
  ok('A4 占位按 kind 给图标', g.iconByKind)
  ok('A5 剧集列表/条目详情改用 CoverImage', g.noBareImg)
  return g
}

async function cdpGate() {
  console.log('=== B 真栈门 ===')
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 3000))
    const r = await p.evaluate(async () => {
      // 列表里可能首卡无封面（渲染的是图标占位），遍历找第一张真有 <img> 的卡
      const cards = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
      let card = null, img = null
      for (const c of cards) {
        const i = c.querySelector('img')
        if (i) { card = c; img = i; break }
      }
      if (!card || !img) return { err: 'no card with img', cards: cards.length }
      img.src = '/__bug1243_404__.png'
      await new Promise((res) => setTimeout(res, 1600))
      const fb = card.querySelector('[data-testid="cover-image-fallback"]')
      const still = card.querySelector('img')
      return {
        cards: cards.length,
        fallbackShown: !!fb,
        fallbackKind: fb ? fb.getAttribute('data-kind') : null,
        stillImg: !!still,
        brokenVisible: still ? (still.complete && still.naturalWidth === 0) : false,
      }
    })
    ok('B1 404 后出现统一占位', r.fallbackShown === true, JSON.stringify(r))
    ok('B2 原 <img> 已被替换（不留破图）', r.stillImg === false, JSON.stringify(r))
    ok('B3 无可见破图图标', r.brokenVisible === false, JSON.stringify(r))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1243_image_fallback.png'))
  } catch (e) {
    ok('B-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) { /* ignore */ }
  }
}

function teeth() {
  console.log('=== C 反向变异 ===')
  const mutants = [
    {
      name: 'C1 删掉 broken 分支（回到裸露破图）',
      file: F.cover,
      from: 'if (broken) {',
      to: 'if (false) {',
      mustRed: ['A1'],
    },
    {
      name: 'C2 换源不复位（回落原图链路被吞）',
      file: F.cover,
      from: '    setBroken(false)\n    setPortrait(false)\n  }, [src])',
      to: '    setPortrait(false)\n  }, [src])',
      mustRed: ['A2'],
    },
    {
      name: 'C3 剧集列表退回裸 <img>',
      file: F.list,
      from: '<CoverImage\n                      src={ep.poster ?? mediaItemUrl(ep.itemId)}',
      to: '<img\n                      src={ep.poster ?? mediaItemUrl(ep.itemId)}',
      mustRed: ['A5'],
    },
  ]
  for (const m of mutants) {
    const src = read(m.file)
    const crlf = src.includes('\r\n')
    const norm = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!norm.includes(m.from)) { ok(m.name + ' 锚点存在', false, 'anchor missing'); continue }
    const mutated = crlf ? norm.replace(m.from, m.to).replace(/\n/g, '\r\n') : norm.replace(m.from, m.to)
    fs.writeFileSync(path.join(ROOT, m.file), mutated)
    let red = []
    try {
      const g = inspect()
      if (!g.fallbackBranch) red.push('A1')
      if (!g.resetOnSrc) red.push('A2')
      if (!g.noBareImg) red.push('A5')
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), src)
    }
    ok(m.name + ' 判红', m.mustRed.every((x) => red.includes(x)), 'red=' + JSON.stringify(red))
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  if (!STATIC_ONLY) await cdpGate()
  if (TEETH) teeth()
  console.log(`\n结果 PASS=${pass} FAIL=${fail}`)
  process.exit(fail > 0 ? 1 : 0)
})().catch((e) => { console.error('FATAL', e.message); process.exit(1) })
