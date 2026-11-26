#!/usr/bin/env node
/**
 * BUG-1187 验收：主源卡片与副源组卡片之间零插入。
 *
 * 用户原话（2026-11-26）：「不同内容 / 展开全部 N 组来源 这2个标题+按钮的插入
 * 感觉让副源和主源之间割裂……卡片之间不要突兀地插入内容……标题根本不需要」。
 *
 * 静态判据：
 *   S1 源码无 episode-source-relation testid（关系标题彻底删除）
 *   S2 expand-all 按钮出现在「来源数」与「挂载入口」之间的标题行区域内
 *   S3 主源卡片后紧跟组容器，中间无 relation/expand-all 独立插入块
 * 真机判据（CDP，真栈 19786 + vite 5180）：
 *   R0 真栈可读剧集列表
 *   R1 聚焦到「主源 + ≥2 副源组」的剧集
 *   R2 页面无 episode-source-relation 元素
 *   R3 episode-source-info 直接子节点序列：标题行 → 主源卡片 → 组容器（相邻，无中间块）
 *   R4 expand-all 按钮位于标题行容器内（与来源数、挂载入口同级），不在卡片之间
 *   R5 几何：主源卡片底边到首个组卡片顶边距离 ≤ 8px（gap-1 容器间距），无文字带插入
 *   R6 expand-all 仍可一键展开/收起全部组（能力不丢）
 *   R7 无运行时错误
 * 反向证伪（--teeth）：
 *   把旧插入块（relation 标题 + 独立 expand-all 行）装回源码，静态 S1/S3 必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1187_no_insertion_between_cards.cjs [--teeth]
 */
'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE = path.resolve(__dirname, '../src/components/media/SeriesDetail.tsx')
const SHOT = path.resolve(__dirname, '../../verify_shots/bug1187-no-insertion.png')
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

/** 静态判据：直接读源码字符串，可注入变异做反向证伪。 */
function staticChecks(src) {
  check('S1 源码无 episode-source-relation testid', !src.includes('data-testid="episode-source-relation"'))

  // 标题行区域：三控件都在标题行；BUG-1188/R9 定序 count → attach → expand
  // （旧判据写死 expand 在 count 与 attach 之间，随 R9 顺序调整属判据陈旧）。
  const countIdx = src.indexOf('data-testid="episode-source-count"')
  const attachIdx = src.indexOf('data-testid="episode-source-attach"')
  const expandIdx = src.indexOf('data-testid="episode-sources-expand-all"')
  check('S2a 三控件齐备', countIdx > 0 && attachIdx > 0 && expandIdx > 0,
    `count=${countIdx} attach=${attachIdx} expand=${expandIdx}`)
  check('S2b 三控件按 R9 定序在标题行（count → attach → expand）',
    countIdx > 0 && attachIdx > countIdx && expandIdx > attachIdx,
    `count=${countIdx} attach=${attachIdx} expand=${expandIdx}`)

  // 主源卡片 testid 之后、组容器开头之间不应再出现 relation 或 expand-all。
  const primaryIdx = src.indexOf('data-testid="episode-source-primary-row"')
  const groupIdx = src.indexOf('data-testid="episode-source-group"')
  const between = src.slice(primaryIdx, groupIdx)
  check('S3 主源卡片与首个组卡片之间无 relation/expand-all 插入',
    !between.includes('episode-source-relation') && !between.includes('episode-sources-expand-all'),
    `between_len=${between.length}`)
}

/** 反向证伪：把旧插入块装回源码，静态断言必须判红。 */
function teeth(src) {
  const before = fails.length
  // 变异 1：重新插入 relation 标题（旧实现）
  const mutated = src.replace(
    '                {sourceGroups.length > 0 ? (\n                  <div className="flex flex-col gap-1">',
    `                {relation !== null ? (\n                  <p data-testid="episode-source-relation">旧标题</p>\n                ) : null}\n` +
    `                {sourceGroups.length > 0 ? (\n                  <div className="flex flex-col gap-1">\n` +
    `                    <button data-testid="episode-sources-expand-all">旧按钮</button>`,
  )
  const injected = mutated.includes('data-testid="episode-source-relation"')
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 装回旧 relation 标题+独立按钮行 ⇒ injected=${injected} ${red ? '判红(OK)' : '未判红(BAD)'}`)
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
    check('R1 聚焦到主源+≥2副源组的剧集', !!f, JSON.stringify(f))
    if (!f) throw new Error('no multi-group episode fixture')

    // 通过 data-testid 导航到剧集详情（沿用 verify_bug1183 的真实导航契约）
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
    // 遍历选集，聚焦到有多来源组的那一集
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
      const primary = info.querySelector('[data-testid="episode-source-primary-row"]')
      const groups = [...info.querySelectorAll('[data-testid="episode-source-group"]')]
      const expand = info.querySelector('[data-testid="episode-sources-expand-all"]')
      const count = info.querySelector('[data-testid="episode-source-count"]')
      const attach = info.querySelector('[data-testid="episode-source-attach"]')
      const relation = document.querySelector('[data-testid="episode-source-relation"]')
      // 直接子节点序列（跳过注释节点）
      const children = [...info.children].map((c) => ({
        testid: c.getAttribute('data-testid') || '',
        cls: (c.className || '').toString().slice(0, 60),
        text: (c.textContent || '').trim().slice(0, 40),
      }))
      const pr = primary?.getBoundingClientRect()
      const gr = groups[0]?.getBoundingClientRect()
      // expand 是否落在标题行容器内（count/attach 的父容器）
      const header = count?.parentElement
      return {
        missing: false,
        hasRelation: !!relation,
        children,
        nGroups: groups.length,
        gapPrimaryToGroup: pr && gr ? Math.round(gr.top - pr.bottom) : null,
        expandInHeader: !!expand && !!header && header.contains(expand),
        expandInGroupContainer: !!expand && !!groups[0] && groups[0].parentElement?.contains(expand),
        expandTestid: !!expand,
      }
    })
    check('R2 页面无 episode-source-relation 元素', probe.missing === false && probe.hasRelation === false,
      JSON.stringify(probe))
    check('R3 主源卡片与组容器顺序相邻（无中间插入块）', (() => {
      if (probe.missing) return false
      const ids = probe.children.map((c) => c.testid)
      const pi = ids.indexOf('episode-source-primary-row')
      // 首个「含 episode-source-group 子节点」的容器紧跟主源卡片之后
      const after = probe.children[pi + 1]
      return pi >= 0 && after && after.testid === '' && probe.nGroups >= 1
    })(), JSON.stringify(probe.children))
    check('R4 expand-all 并入标题行容器（非卡片之间）', probe.expandInHeader === true,
      JSON.stringify({ inHeader: probe.expandInHeader, inGroupContainer: probe.expandInGroupContainer }))
    check('R5 主源卡片底边到首个组卡片顶边 ≤ 8px（无文字带插入）',
      probe.gapPrimaryToGroup !== null && probe.gapPrimaryToGroup <= 8,
      `gap=${probe.gapPrimaryToGroup}px`)
    // 截图前把来源区滚进视口，确保证据可见（该集有图组，来源区默认在视口下方）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-info"]')
      if (el) el.scrollIntoView({ block: 'start' })
    })
    await sleep(300)
    await page.screenshot(SHOT)

    // 能力不丢：expand-all 仍可切换全部组
    const beforeOpen = await state(page)
    check('R6a expand-all 存在', probe.expandTestid === true)
    await clickTestId(page, 'episode-sources-expand-all', 0)
    await sleep(350)
    const afterOpen = await state(page)
    check('R6b expand-all 一键展开全部组',
      afterOpen.length >= 1 && afterOpen.every((g) => g.open === '1'),
      JSON.stringify({ before: beforeOpen, after: afterOpen }))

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
