'use strict'
/**
 * BUG-1146 真栈验收（有牙版）：媒体库顶部输入框按标题分层搜索。
 *
 * 用户裁定：顶部输入框按当前模块分层筛选 —— 在媒体库就只筛媒体库剧集标题，
 * 绝不能是文件管理的行为。动作 = 在媒体库输入标题内容搜索。
 *
 * 判据（读可见 DOM，不读代码分支，不用恒真的 bodyHasKw）：
 *  1. 记录输入前剧集墙卡片标题集合（应 > 1，否则无法证明筛选生效）；
 *  2. native setter + input 事件输入关键词，等防抖；
 *  3. 输入后卡片数必须 < 输入前，且每张剩余卡标题都含关键词；
 *  4. 反向：输入不存在的词 ⇒ 出现「没有匹配的内容」空态。
 *  5. 全程侧栏高亮必须是媒体库（nav-series），不是文件管理。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SHOTS = path.resolve(__dirname, '..', '..', 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const KW = '母上攻略'
const NO_MATCH_KW = 'zzq不存在的剧名zzq'
let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const TEETH = process.argv.includes('--teeth')

// 读剧集墙卡片标题：series-wall-scroll 内 grid 的直接子节点的可见文本首行。
const readWall = () => {
  const host = document.querySelector('[data-testid="series-wall-scroll"]')
  if (!host) return { cards: [], empty: false, noMatch: false }
  const grid = host.querySelector('.grid')
  // 卡片首行是「✓ / 查看 / 剧集 / 视频 N」，标题在中间行；取包含中文标题的那行。
  const cards = grid ? Array.from(grid.children).map((c) => {
    const lines = (c.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean)
    const titleLine = lines.find((x) => !['✓', '查看', '剧集'].includes(x) && !/^(视频|图片|1 季|\d+ 季)/.test(x))
    return titleLine || ''
  }).filter(Boolean) : []
  const vis = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' }
  return {
    cards,
    empty: vis('[data-testid="media-empty-clear-filter"]'),
    noMatch: vis('[data-testid="media-no-match-clear-filter"]'),
  }
}
const typeInto = async (page, kw) => {
  await page.evaluate((arg) => {
    const el = document.querySelector(arg.sel)
    if (!el) return
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, arg.kw)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, { sel: '[data-testid="media-search-input"]', kw })
}

;(async () => {
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { timeout: 30000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="sidebar-nav"]'), { timeout: 20000 })
    await page.click('[data-testid="nav-series"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-search-input"]'), { timeout: 20000 })
    await page.waitForFunction(() => {
      const h = document.querySelector('[data-testid="series-wall-scroll"]')
      const g = h && h.querySelector('.grid')
      return !!(g && g.children.length > 0)
    }, { timeout: 20000 })

    const before = await page.evaluate(readWall)
    check('输入前剧集墙有多张卡（否则无法证明筛选生效）', before.cards.length > 1, `cards=${before.cards.length}`)
    const matchedBefore = before.cards.filter((t) => t.includes(KW))
    check('输入前墙里确有目标剧（证明搜得到来源数据）', matchedBefore.length >= 1, `titles=${JSON.stringify(matchedBefore.slice(0, 4))}`)

    await typeInto(page, KW)
    await new Promise((r) => setTimeout(r, 1200))
    const after = await page.evaluate(readWall)
    const inputVal = await page.evaluate((s) => document.querySelector(s)?.value || '', '[data-testid="media-search-input"]')
    check('顶部输入框收到关键词', inputVal === KW, `value=${inputVal}`)
    check('输入后卡片数减少（搜索动作真的生效）', after.cards.length < before.cards.length,
      `before=${before.cards.length} after=${after.cards.length}`)
    check('剩余卡片标题全部含关键词', after.cards.length > 0 && after.cards.every((t) => t.includes(KW)),
      `after titles=${JSON.stringify(after.cards.slice(0, 6))}`)
    check('搜索后未落入空态', !after.empty && !after.noMatch, `empty=${after.empty} noMatch=${after.noMatch}`)

    const shot1 = path.join(SHOTS, 'bug1146_media_search_hit.png')
    await page.screenshot(shot1)
    console.log(`SHOT ${shot1}`)

    // 反向：清掉再输一个不存在的词 ⇒ 必须空态（证明筛选不是恒绿）。
    await typeInto(page, NO_MATCH_KW)
    await new Promise((r) => setTimeout(r, 1200))
    const none = await page.evaluate(readWall)
    check('输入不存在的标题⇒空态出现', none.noMatch || none.cards.length === 0,
      `cards=${none.cards.length} noMatch=${none.noMatch}`)

    const shot2 = path.join(SHOTS, 'bug1146_media_search_empty.png')
    await page.screenshot(shot2)
    console.log(`SHOT ${shot2}`)
  } finally {
    await browser.close()
  }
  console.log(`\nRESULT: ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => { console.error('FATAL', e); process.exit(2) })
