#!/usr/bin/env node
'use strict'
/**
 * BUG-1259 回归支线：主版本卡跨剧集改归入口（L2 静态 + L3 反向证伪）。
 *
 * 用户 2026-12-09：「主版本无法拆除；之前 A 剧集错误放入 B 剧集，当前流程没有弥补方案」
 * 事实：后端 move_item_to_slot 与前端 openMove/MoveToSlotDialog 都在；备用源行有
 * episode-source-move，主版本卡展开区没有。BUG-1259 曾声称落地 episode-source-reingest，
 * 但当前代码与规格台账零命中——本判据只钉「复用既有能力的入口对等」，不恢复旧 testid。
 *
 * Usage: node verify_bug1259_primary_source_relocate.cjs [--teeth] [--live]
 * Exit: 0 全通过 / 1 断言失败
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const FILE = path.join(ROOT, 'tauri-shell/src/components/media/SeriesDetail.tsx')
const SPEC = path.join(ROOT, 'docs/design/specs/feature-primary-source-relocate.md')
const src = fs.readFileSync(FILE, 'utf8')
const spec = fs.readFileSync(SPEC, 'utf8')

/** 剥注释：防止说明文字里的旧锚点把判据自己判绿。 */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

let failed = 0
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failed += 1
}

function primaryActionBlock(s) {
  const i = s.indexOf('data-testid="episode-source-primary-actions"')
  if (i < 0) return ''
  // 从该动作区起向后取到第三个 </div> 之前；足够覆盖整行按钮，不跨到下一块。
  let depth = 0
  let end = i
  for (let p = i; p < s.length; p += 1) {
    if (s.startsWith('<div', p)) depth += 1
    if (s.startsWith('</div>', p)) {
      depth -= 1
      if (depth === 0) { end = p + 6; break }
    }
  }
  return s.slice(i, end)
}

function checks(s) {
  const c = code(s)
  const block = primaryActionBlock(c)
  const altBlock = (() => {
    const i = c.indexOf('data-testid="episode-source-alt-actions"')
    return i < 0 ? '' : c.slice(i, i + 6000)
  })()

  // S1 入口存在且只在主版本动作区内（不是全局常驻）。
  check('S1 主版本展开区含 episode-source-primary-move',
    block.includes('data-testid="episode-source-primary-move"'))

  // S2 点击复用 openMove 唯一写路径。
  check('S2 主版本入口调用 openMove([cur.itemId])',
    /onClick=\{\(\)\s*=>\s*openMove\(\[cur\.itemId\]\)\}/.test(block))

  // S3 文案与 title 复用既有 key，不新增 i18n。
  check('S3 复用 media.episode.moveToSlot 文案',
    block.includes("t('media.episode.moveToSlot')"))
  check('S4 复用 media.series.moveSlotHint title',
    block.includes("t('media.series.moveSlotHint')"))

  // S5 主备两处共用同一个 openMove 写路径。
  check('S5 备用源 episode-source-move 仍调用 openMove',
    /data-testid="episode-source-move"[\s\S]{0,300}?openMove\(\[s\.itemId\]\)/.test(altBlock)
      || /openMove\(\[s\.itemId\]\)[\s\S]{0,300}?data-testid="episode-source-move"/.test(altBlock))

  // S6 展开门控未解：动作区仍包在 primarySourceOpen ? 里。
  const gateAt = c.lastIndexOf('{primarySourceOpen ? (', c.indexOf('data-testid="episode-source-primary-actions"'))
  check('S6 动作区仍受 primarySourceOpen 门控',
    gateAt >= 0 && c.indexOf('data-testid="episode-source-primary-actions"') - gateAt < 400)

  // S7 顶部常驻动作条不新增 move 按钮（避免按钮继续膨胀）。
  const topAt = c.indexOf('data-testid="series-move-selected"')
  check('S7 顶部常驻 series-move-selected 未被替换/删除',
    topAt >= 0 && c.slice(topAt, topAt + 600).includes('onClick'))

  // S8 规格落点已登记。
  check('S8 规格已登记主版本入口与判据',
    spec.includes('episode-source-primary-move') && spec.includes('verify_bug1259_primary_source_relocate'))
}

console.log('[L2] 主版本改归入口静态判据')
checks(src)

if (process.argv.includes('--teeth')) {
  console.log('[L3] 反向证伪')
  const cases = [
    ['T1 删主版本入口 ⇒ S1 必红', (s) => s.replace('data-testid="episode-source-primary-move"', 'data-testid="episode-source-primary-move-removed"'), 'S1 主版本展开区含 episode-source-primary-move'],
    ['T2 改成本地假写 ⇒ S2 必红', (s) => s.replace('onClick={() => openMove([cur.itemId])}', 'onClick={() => setPrimarySourceOpen(false)}'), 'S2 主版本入口调用 openMove([cur.itemId])'],
    ['T3 解掉展开门控 ⇒ S6 必红', (s) => s.split('{primarySourceOpen ? (').join('{primarySourceOpen || true ? ('), 'S6 动作区仍受 primarySourceOpen 门控'],
    ['T4 换掉备用源写路径 ⇒ S5 必红', (s) => s.replace('onClick={() => openMove([s.itemId])}', 'onClick={() => setMoveOpen(true)}'), 'S5 备用源 episode-source-move 仍调用 openMove'],
  ]
  let red = 0
  for (const [name, mutate, target] of cases) {
    const before = failed
    const mutated = mutate(src)
    // 只回跑被点名的判据，避免变异污染其他 check 计数。
    const c = code(mutated)
    const block = primaryActionBlock(c)
    const i = c.indexOf('data-testid="episode-source-alt-actions"')
    const altBlock = i < 0 ? '' : c.slice(i, i + 6000)
    const res = {
      'S1 主版本展开区含 episode-source-primary-move': block.includes('data-testid="episode-source-primary-move"'),
      'S2 主版本入口调用 openMove([cur.itemId])': /onClick=\{\(\)\s*=>\s*openMove\(\[cur\.itemId\]\)\}/.test(block),
      'S5 备用源 episode-source-move 仍调用 openMove':
        /data-testid="episode-source-move"[\s\S]{0,300}?openMove\(\[s\.itemId\]\)/.test(altBlock)
          || /openMove\(\[s\.itemId\]\)[\s\S]{0,300}?data-testid="episode-source-move"/.test(altBlock),
      'S6 动作区仍受 primarySourceOpen 门控': (() => {
        const gateAt = c.lastIndexOf('{primarySourceOpen ? (', c.indexOf('data-testid="episode-source-primary-actions"'))
        return gateAt >= 0 && c.indexOf('data-testid="episode-source-primary-actions"') - gateAt < 400
      })(),
    }
    const hit = res[target] === false
    failed = before // 还原计数，变异结果只打印
    console.log(`${hit ? 'PASS' : 'FAIL'} ${name}`)
    if (hit) red += 1
  }
  if (red !== cases.length) failed += 1
  console.log(`TEETH: ${red === cases.length ? 'OK' : 'FAIL'} (${red}/${cases.length})`)
}

const LIVE = process.argv.includes('--live')

async function live() {
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const SERIES_ID = Number(process.env.BUG1259_SERIES || 967)
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    const until = Date.now() + 15000
    while (Date.now() < until && !await page.evaluate(() => Boolean((window).__origPanel?.openSeries))) {
      await new Promise((r) => setTimeout(r, 150))
    }
    await page.evaluate((sid) => (window).__origPanel.openSeries(sid), SERIES_ID)
    const rowAt = Date.now() + 15000
    while (Date.now() < rowAt && !await page.evaluate(() =>
      Boolean(document.querySelector('[data-testid="episode-source-primary-row"]')))) {
      await new Promise((r) => setTimeout(r, 150))
    }

    // L5-1 折叠态：改归入口不存在（只留 L1 信息 + 预览/展开）。
    const collapsed = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="episode-source-primary-move"]').length)
    check('L1 折叠态主版本无改归按钮', collapsed === 0, `count=${collapsed}`)

    // 展开主版本卡。
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    const openAt = Date.now() + 12000
    while (Date.now() < openAt && !await page.evaluate(() =>
      Boolean(document.querySelector('[data-testid="episode-source-primary-actions"]')))) {
      await new Promise((r) => setTimeout(r, 150))
    }
    const expanded = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-primary-move"]')
      return el ? {
        visible: getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0,
        text: (el.innerText || '').trim(),
        title: el.getAttribute('title') || '',
      } : null
    })
    check('L2 展开后改归按钮可见且有文案',
      Boolean(expanded && expanded.visible && expanded.text.length > 0), JSON.stringify(expanded))

    // L5-3 点击真开目标弹窗（复用既有写路径，而非本地假写）。
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-primary-move"]')?.click())
    const dialogAt = Date.now() + 12000
    while (Date.now() < dialogAt && !await page.evaluate(() =>
      Boolean(document.querySelector('[data-testid="series-move-dialog"]')))) {
      await new Promise((r) => setTimeout(r, 150))
    }
    const dialog = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-move-dialog"]')
      return el ? { visible: getComputedStyle(el).display !== 'none', text: (el.innerText || '').slice(0, 120) } : null
    })
    check('L3 点击后打开既有改归弹窗', Boolean(dialog && dialog.visible), JSON.stringify(dialog))
  } finally {
    await browser.close()
  }
}

;(async () => {
  if (LIVE) await live()
  console.log(`verify_bug1259_primary_source_relocate: ${failed ? `${failed} FAIL` : 'ALL PASS'}`)
  process.exit(failed ? 1 : 0)
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : String(e))
  process.exit(1)
})
