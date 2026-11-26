#!/usr/bin/env node
/**
 * BUG-1188 验收：来源标题行按钮顺序 = 集合增补（挂载）在左、集合查看（展开）在右。
 *
 * 用户原话（2026-11-26）：「按钮顺序——你的直觉有明确依据 修复问题，然后这点能不能
 * 整理成经验？我希望后期改动都能有一样的共识。」经验落 buttons.md §1.2 / gate R9。
 *
 * 静态判据（读源码，可注入变异做反向证伪）：
 *   S1 三控件齐备：count / attach / expand-all
 *   S2 DOM 顺序 count < attach < expand（挂载紧贴读数，展开退到最右）
 *   S3 注释含 BUG-1188/R9 判定依据（防无说明的顺序漂移）
 * 真机判据（CDP，真栈 19786 + vite 5180）：
 *   R0 真栈可读剧集列表
 *   R1 聚焦多来源组剧集的多源集
 *   R2 标题行容器直接子节点顺序 count → attach → expand
 *   R3 几何：attach.right ≤ expand.left（挂载在左、展开在右）
 *   R4 两按钮都在标题行容器内（BUG-1187 不回退：不插在卡片之间）
 *   R5 能力不丢：expand-all 一键展开/收起全部组（BUG-1110）
 *   R6 能力不丢：attach 点击打开候选面板（aria-controls 指向的容器存在）
 *   R7 无运行时错误
 * 反向证伪（--teeth）：把两按钮 JSX 换回旧顺序，静态 S2/S3 必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1188_button_order.cjs [--teeth]
 */
'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE = path.resolve(__dirname, '../src/components/media/SeriesDetail.tsx')
const SHOT = path.resolve(__dirname, '../../verify_shots/bug1188-button-order.png')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => { try { resolve(JSON.parse(buf)) } catch (e) { reject(e) } })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}
async function fixture() {
  const list = await getJson(`${ENGINE}/api/media/series`)
  for (const s of list.items || []) {
    const d = await getJson(`${ENGINE}/api/media/series/${s.id}`)
    for (const e of d.episodes || []) {
      const groups = new Set((e.sources || []).map((x) => x.contentHash || `item:${x.itemId}`))
      if (groups.size >= 2) return { id: s.id, episodeNo: e.episodeNo }
    }
  }
  return null
}

function staticChecks(src) {
  const countIdx = src.indexOf('data-testid="episode-source-count"')
  const attachIdx = src.indexOf('data-testid="episode-source-attach"')
  const expandIdx = src.indexOf('data-testid="episode-sources-expand-all"')
  check('S1 三控件齐备', countIdx > 0 && attachIdx > 0 && expandIdx > 0,
    `count=${countIdx} attach=${attachIdx} expand=${expandIdx}`)
  check('S2 DOM 顺序 count < attach < expand（增补在左、查看在右）',
    countIdx > 0 && attachIdx > countIdx && expandIdx > attachIdx,
    `count=${countIdx} attach=${attachIdx} expand=${expandIdx}`)
  check('S3 注释含 BUG-1188/R9 判定依据',
    /BUG-1188\/R9[\s\S]{0,700}data-testid="episode-source-attach"/.test(src))
}

/** 反向证伪：把 attach 与 expand 两块 JSX 互换回旧顺序，静态 S2 必须判红。 */
function teeth(src) {
  const before = fails.length
  // 从动作锚点反查块起始，避免整段 JSX 字符串因缩进/换行差异匹配失败
  const aStart = src.lastIndexOf('                    <button\n', src.indexOf('onClick={toggleAttach}'))
  const aEnd = src.indexOf('                    </button>\n', aStart) + '                    </button>\n'.length
  const eStart = src.lastIndexOf('                    {sourceGroups.length > 0 ? (\n', src.indexOf('onClick={toggleAllSourceGroups}'))
  const eEndBlock = '                    ) : null}\n'
  const eEnd = src.indexOf(eEndBlock, eStart) + eEndBlock.length
  if (!(aStart > 0 && aEnd > aStart && eStart >= aEnd && eEnd > eStart)) {
    console.log('  TEETH 变异注入失败（定位不到两按钮块）')
    return false
  }
  const attach = src.slice(aStart, aEnd)
  const expand = src.slice(eStart, eEnd)
  const mutated = src.slice(0, aStart) + expand + attach + src.slice(eEnd)
  const attachAfter = mutated.indexOf('data-testid="episode-source-attach"')
  const expandAfter = mutated.indexOf('data-testid="episode-sources-expand-all"')
  const injected = expandAfter < attachAfter
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 换回旧顺序 ⇒ injected=${injected} expandBeforeAttach=${expandAfter < attachAfter} ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return injected && red
}

async function state(page) {
  return page.evaluate(() => {
    const groups = [...document.querySelectorAll('[data-testid="episode-source-group"]')]
    return groups.map((g) => ({ open: g.dataset.open, hash: g.dataset.hash || '' }))
  })
}

async function clickTestId(page, id, nth = 0) {
  return page.evaluate((s, i) => {
    const el = document.querySelectorAll(`[data-testid="${s}"]`)[i]
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, id, nth)
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })

    const list = await getJson(`${ENGINE}/api/media/series?page=1&page_size=20`)
    const items = list.items || (Array.isArray(list) ? list : [])
    check('R0 真栈可读剧集列表', list && items.length > 0, `status items=${items.length}`)

    const f = await fixture()
    check('R1 聚焦到多来源组剧集', !!f, JSON.stringify(f))
    if (!f) throw new Error('no multi-group episode fixture')

    check('R1b 打开剧集域', await clickTestId(page, 'nav-series', 0))
    await sleep(900)
    const opened = await page.evaluate((id) => {
      const h = window.__origPanel
      if (!h || typeof h.openSeries !== 'function') return false
      h.openSeries(id)
      return true
    }, f.id)
    check('R1c 打开 fixture 剧集', opened, `id=${f.id}`)
    await sleep(800)
    const eps = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let focused = false
    for (let i = 0; i < eps; i += 1) {
      await clickTestId(page, 'episode-pick', i)
      await sleep(250)
      if ((await state(page)).length >= 2) { focused = true; break }
    }
    check('R1d 聚焦到多组来源的集', focused, `eps=${eps}`)
    if (!focused) throw new Error('could not focus multi-group episode in UI')
    await sleep(400)

    const probe = await page.evaluate(() => {
      const info = document.querySelector('[data-testid="episode-source-info"]')
      if (!info) return { missing: true }
      const count = info.querySelector('[data-testid="episode-source-count"]')
      const attach = info.querySelector('[data-testid="episode-source-attach"]')
      const expand = info.querySelector('[data-testid="episode-sources-expand-all"]')
      const header = count?.parentElement
      const order = header
        ? [...header.children].map((c) => c.getAttribute('data-testid') || c.tagName)
        : []
      const ar = attach?.getBoundingClientRect()
      const er = expand?.getBoundingClientRect()
      return {
        missing: false,
        order,
        attachLeft: ar ? Math.round(ar.left) : null,
        attachRight: ar ? Math.round(ar.right) : null,
        expandLeft: er ? Math.round(er.left) : null,
        expandRight: er ? Math.round(er.right) : null,
        bothInHeader: !!header && !!attach && !!expand && header.contains(attach) && header.contains(expand),
        controls: attach?.getAttribute('aria-controls') || '',
      }
    })
    check('R2 标题行子节点顺序 count → attach → expand',
      probe.missing === false &&
      probe.order.indexOf('episode-source-count') < probe.order.indexOf('episode-source-attach') &&
      probe.order.indexOf('episode-source-attach') < probe.order.indexOf('episode-sources-expand-all'),
      JSON.stringify(probe.order))
    check('R3 几何 attach.right ≤ expand.left（挂载在左）',
      probe.attachRight !== null && probe.expandLeft !== null && probe.attachRight <= probe.expandLeft + 1,
      `attach=[${probe.attachLeft},${probe.attachRight}] expand=[${probe.expandLeft},${probe.expandRight}]`)
    check('R4 两按钮都在标题行容器内（BUG-1187 不回退）', probe.bothInHeader === true, JSON.stringify(probe))

    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-info"]')
      if (el) el.scrollIntoView({ block: 'start' })
    })
    await sleep(300)
    await page.screenshot(SHOT)

    check('R5a expand-all 存在并可点', await clickTestId(page, 'episode-sources-expand-all', 0))
    await sleep(350)
    const afterOpen = await state(page)
    check('R5b expand-all 一键展开全部组',
      afterOpen.length >= 1 && afterOpen.every((g) => g.open === '1'), JSON.stringify(afterOpen))

    const controlsOk = await page.evaluate((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      const target = el?.getAttribute('aria-controls')
      return { hasTarget: !!target, targetExists: !!target && !!document.getElementById(target) }
    }, 'episode-source-attach')
    check('R6a attach 声明 aria-controls（候选容器点击后才渲染）',
      probe.controls.length > 0 && controlsOk.hasTarget, JSON.stringify({ probe, controlsOk }))
    check('R6b attach 点击可开合候选面板', await clickTestId(page, 'episode-source-attach', 0))
    await sleep(300)
    const candidateVisible = await page.evaluate((id) => {
      const el = document.getElementById(id)
      return !!el && getComputedStyle(el).display !== 'none'
    }, probe.controls)
    check('R6c 候选面板可见', candidateVisible, `controls=${probe.controls}`)

    const errs = [
      ...(await page.consoleErrors()).filter((x) => !/Failed to load resource|favicon\.ico/.test(String(x))),
      ...(await page.pageErrors()),
    ]
    check('R7 无运行时错误', errs.length === 0, JSON.stringify(errs.slice(0, 2)))
  } catch (e) {
    fails.push('CDP exception')
    console.log('  EXCEPTION ' + (e && e.stack ? e.stack : e))
  } finally {
    if (browser) await browser.close()
  }
}

async function main() {
  const src = fs.readFileSync(SOURCE, 'utf8')
  console.log('[S] 静态判据')
  staticChecks(src)
  if (TEETH) {
    const t = teeth(src)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真机判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
