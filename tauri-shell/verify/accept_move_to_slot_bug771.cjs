'use strict'
/**
 * BUG-771 界面验收（真实栈 + 真实截图）：**源级「移到指定集」**。
 *
 * 背景（用户 2026-11-07 裁定）：「拆到已有剧集（指定集）」那个功能是**错的** —— 它把
 * 「把内容放进某个槽位」挂在**拆分**上（拆分要重编号、要新剧名），新功能可以包含它。
 * 正确动作是**移动**：指定第 X 集就落第 X 集，不累加、不后移，被占并入该集备用来源。
 * 所以本轮把拆分对话框的目的地分支整条删除，改成一个「移到指定集」动作，
 * 由两个入口共用：① 备用来源行（单源）② 多选态（批量）。
 *
 * 判据（全走 data-testid，禁模糊文本定位；不做任何写库操作）：
 *   C1 应用挂载
 *   C2 进入剧集域、卡片渲染
 *   C3 存在**多源剧集**（备用来源是「移到…」唯一入口，缺数据就无法验收）
 *   C4 直接打开该剧详情（dev 钩子 `__origPanel.openSeries`，按 id 不按标题点）
 *   C5 展开备用来源行后出现「移到…」按钮
 *   C6 点击 → 移动对话框出现
 *   C7 对话框文案是「指定第 X 集就落第 X 集 / 不累加」，且**不含**「起点」（旧错误暗示）
 *   C8 默认目标 = 本剧（允许把源挪到本剧另一集）
 *   C9 目标剧集下拉有真实选项
 *   C10 集号输入 3 ⇒ 原样保留 3（不 +1、不累加）
 *   C11 取消 ⇒ 对话框关闭（不写库）
 *   C12 **反向证伪**：拆分对话框已无「拆到已有剧集」开关，也无 `series-split-target-*`
 *   C13 多选态存在批量入口「移到指定集」
 *
 * 牙齿：C5/C6/C13 在旧实现上必红（旧版只有拆出为新集 / 拆分目的地）；
 *       C12 在旧实现上必红（旧版第 1 个 testid 就存在）。所以本脚本不是恒绿断言。
 *
 * 用法：node tauri-shell/verify/accept_move_to_slot_bug771.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug771-move')
fs.mkdirSync(SHOTS, { recursive: true })

let checks = 0
function check(name, ok, extra = '') {
  checks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
  if (!ok) process.exitCode = 1
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 10000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(buf))
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/** 找一个「有备用来源」的剧集 —— 这是本功能唯一入口的夹具要求。 */
async function findMultiSourceSeries(engine) {
  const list = await getJson(`${engine}/api/media/series?limit=200`)
  const items = Array.isArray(list) ? list : list.items || []
  for (const s of items) {
    let d
    try {
      d = await getJson(`${engine}/api/media/series/${s.id}`)
    } catch {
      continue
    }
    const multi = (d.episodes || []).filter((e) => (e.sources || []).length > 1)
    if (multi.length > 0) return { id: s.id, title: s.title || '', episodes: (d.episodes || []).length, multi: multi.length }
  }
  return null
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 300))
  }
  return 0
}

async function clickTestId(page, id, { timeout = 10000, nth = 0 } = {}) {
  const sel = `[data-testid="${id}"]`
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate(
      (s, i) => {
        const els = document.querySelectorAll(s)
        const el = els[i]
        if (!el) return false
        el.scrollIntoView({ block: 'center' })
        el.click()
        return true
      },
      sel,
      nth,
    )
    if (hit) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

;(async () => {
  const engine = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await page.evaluate(() => document.readyState).catch(() => null)

    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1 app mounted', navs > 0, `nav=${navs}`)

    check('C2 open series domain', await clickTestId(page, 'nav-series'))
    await new Promise((r) => setTimeout(r, 1200))
    const cards = await waitFor(page, '[data-testid="series-card"]', 15000)
    check('C2 series cards rendered', cards > 0, `cards=${cards}`)

    // C3 夹具：多源剧集（备用来源行是「移到…」的唯一入口）
    const fixture = await findMultiSourceSeries(engine)
    check(
      'C3 multi-source series fixture',
      !!fixture,
      fixture ? `id=${fixture.id} "${fixture.title}" eps=${fixture.episodes} multi=${fixture.multi}` : 'none',
    )
    if (!fixture) throw new Error('no multi-source series: cannot verify source-level move')

    // C4 按 id 打开（不用标题点卡片：标题可重复，精确点按 id 才是确定行为）
    const opened = await page.evaluate((sid) => {
      const hook = window.__origPanel
      if (!hook || typeof hook.openSeries !== 'function') return 'no-hook'
      hook.openSeries(sid)
      return 'ok'
    }, fixture.id)
    check('C4 open series by id (dev hook)', opened === 'ok', String(opened))
    const picker = await waitFor(page, '[data-testid="episode-picker"]', 20000)
    check('C4 episode picker rendered', picker > 0, `picked=${picker}`)

    // C5 选中一个**多源集**（来源列表只渲染当前聚焦集的源），再展开备用来源行
    const totalEps = await page.evaluate(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length,
    )
    let multiIdx = -1
    for (let i = 0; i < totalEps; i += 1) {
      const clicked = await clickTestId(page, 'episode-pick', { nth: i, timeout: 3000 })
      if (!clicked) break
      await new Promise((r) => setTimeout(r, 500))
      const n = await page.evaluate(
        () => document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length,
      )
      if (n > 0) {
        multiIdx = i
        break
      }
    }
    check('C5 focused an episode that has extra sources', multiIdx >= 0, `index=${multiIdx}/${totalEps}`)
    await page.screenshot(path.join(SHOTS, '01-series-detail.png'))
    check('C5 expand secondary source', await clickTestId(page, 'episode-source-alt-toggle'))
    await new Promise((r) => setTimeout(r, 400))
    const moveBtn = await waitFor(page, '[data-testid="episode-source-move"]', 8000)
    check('C5 "move to episode" button present', moveBtn > 0, `count=${moveBtn}`)
    // 文案必须真本地化：缺 i18n 键时 t() 会回退成 `media.episode.moveToSlot: N` 这种键路径，
    // 那等于给用户看源码标识符（本轮实测就踩到过，故立成断言）。
    const moveLabel = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-move"]')
      return el ? (el.textContent || '').trim() : ''
    })
    check(
      'C5 button label is localized (no i18n key leak)',
      moveLabel.length > 0 && !moveLabel.includes('media.') && !moveLabel.includes(':'),
      JSON.stringify(moveLabel),
    )

    // C6 对话框
    check('C6 open move dialog', await clickTestId(page, 'episode-source-move'))
    const dlg = await waitFor(page, '[data-testid="series-move-dialog"]', 8000)
    check('C6 move dialog visible', dlg > 0)
    await page.screenshot(path.join(SHOTS, '02-move-dialog.png'))

    // C7 文案语义
    const wording = await page.evaluate(() => {
      const hint = document.querySelector('[data-testid="series-move-hint"]')
      const box = document.querySelector('[data-testid="series-move-dialog"]')
      return { hint: hint ? hint.textContent || '' : '', all: box ? box.textContent || '' : '' }
    })
    check(
      'C7 hint states exact slot, no accumulation',
      wording.hint.includes('指定第') && wording.hint.includes('不累加'),
      JSON.stringify(wording.hint.trim().slice(0, 40)),
    )
    check(
      'C7 wording must NOT say 起点',
      !wording.all.includes('起点'),
      '旧「指定起点/起点集号」暗示累加，与裁定冲突',
    )

    // C8 默认目标 = 本剧（允许把源挪到本剧另一集，所以本剧必须在候选里且默认选中）
    // 注意：BUG-872 起目标剧集改为 NativeSelect（自定义弹层），触发器是 <button> 而非原生
    // <select>，故读 textContent（默认选中项文案 = `${title}（本剧）`）而非 .value。
    const targetText = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="series-move-target-series"]')
      return btn ? (btn.textContent || '').trim() : ''
    })
    check('C8 default target is the current series', targetText.includes(fixture.title), `text=${targetText}`)

    // C9 目标剧集下拉：BUG-872 起为 NativeSelect 自定义弹层，需先点击触发器展开，
    // 再数 [role="option"]；同时取弹层几何，做 BUG-872 的「不溢出视口右缘」断言。
    await clickTestId(page, 'series-move-target-series')
    let options = 0
    let geo = null
    const optStarted = Date.now()
    while (Date.now() - optStarted < 8000) {
      geo = await page.evaluate(() => {
        const dlg = document.querySelector('[data-testid="series-move-dialog"]')
        const trigger = document.querySelector('[data-testid="series-move-target-series"]')
        const popup = dlg ? dlg.querySelector('[role="listbox"]')?.parentElement : null
        if (!trigger || !popup) return null
        const tr = trigger.getBoundingClientRect()
        const pr = popup.getBoundingClientRect()
        return {
          innerW: window.innerWidth,
          popupRight: pr.right,
          triggerW: tr.width,
          popupW: pr.width,
        }
      })
      options = await page.evaluate(
        () => document.querySelectorAll('[data-testid="series-move-dialog"] [role="option"]').length,
      )
      if (options >= 2 && geo) break
      await new Promise((r) => setTimeout(r, 400))
    }
    check('C9 target series list loaded (can cross series)', options >= 2, `options=${options}`)
    // BUG-872 几何断言：弹层右缘不溢出视口；且弹层宽度被触发器宽度约束（w-full，非内容自适应）。
    // 反向变异（弹层改 w-auto / 内容自适应）⇒ popupW > triggerW 且 popupRight 可能 > innerW ⇒ 两断言必红。
    check(
      'BUG-872 popup right edge does not overflow viewport',
      !!geo && geo.popupRight <= geo.innerW + 1,
      geo ? `popupRight=${geo.popupRight.toFixed(1)} innerW=${geo.innerW}` : 'no popup',
    )
    check(
      'BUG-872 popup width bounded by trigger (no content-driven overflow)',
      !!geo && geo.popupW <= geo.triggerW + 1,
      geo ? `popupW=${geo.popupW.toFixed(1)} triggerW=${geo.triggerW.toFixed(1)}` : 'no popup',
    )
    // CDP 页面包装没有 Playwright 的 keyboard 门面，真实按键走 pressKey（cdp.cjs）。
    await page.pressKey('Escape')
    await new Promise((r) => setTimeout(r, 300))
    const popupClosed = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-move-dialog"] [role="option"]').length,
    )
    check('BUG-872 popup closes on Escape before episode input step',
      popupClosed === 0, `options=${popupClosed}`)

    // C10 集号 3 原样保留（不 +1、不累加）
    const setEp = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-move-target-episode"]')
      if (!el) return { ok: false }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, '3')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return { ok: true }
    })
    await new Promise((r) => setTimeout(r, 400))
    const epValue = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-move-target-episode"]')
      return el ? el.value : ''
    })
    check('C10 set target episode', setEp.ok === true)
    check('C10 episode number stays exactly 3 (no +1)', epValue === '3', `value=${epValue}`)
    const seasonValue = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-move-target-season"]')
      return el ? el.value : ''
    })
    check('C10 season input has a value', Number(seasonValue) >= 1, `value=${seasonValue}`)
    await page.screenshot(path.join(SHOTS, '03-move-target-3.png'))

    // C11 取消 = 关对话框且不写库（用遮罩点击，与用户关闭路径一致）
    const dismissed = await page.evaluate(() => {
      const overlay = document.querySelector('[data-testid="series-move-dialog"]')
      if (!overlay) return 'missing'
      overlay.click()
      return 'clicked'
    })
    await new Promise((r) => setTimeout(r, 500))
    const stillOpen = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-move-dialog"]').length,
    )
    check('C11 dismiss on overlay click', dismissed === 'clicked')
    check('C11 dialog closed without writing', stillOpen === 0, `open=${stillOpen}`)

    // C12 反向证伪：拆分对话框已无「拆到已有剧集」分支
    const splitEntry = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-split"]').length,
    )
    check('C12 split entry present', splitEntry > 0, `count=${splitEntry}`)
    check('C12 open split dialog', await clickTestId(page, 'series-split'))
    await waitFor(page, '[data-testid="series-split-dialog"]', 8000)
    const leftovers = await page.evaluate(() => ({
      toExisting: document.querySelectorAll('[data-testid="series-split-to-existing"]').length,
      targetSeries: document.querySelectorAll('[data-testid="series-split-target-series"]').length,
      targetEp: document.querySelectorAll('[data-testid="series-split-target-episode"]').length,
      titleInput: document.querySelectorAll('[data-testid="series-split-title"]').length,
    }))
    check(
      'C12 old "into existing series" switch removed',
      leftovers.toExisting === 0,
      `found=${leftovers.toExisting}`,
    )
    check(
      'C12 old split target controls removed',
      leftovers.targetSeries === 0 && leftovers.targetEp === 0,
      JSON.stringify(leftovers),
    )
    check('C12 split still creates a new series (title input kept)', leftovers.titleInput === 1)
    await page.screenshot(path.join(SHOTS, '04-split-dialog-no-target.png'))
    await page.evaluate(() => {
      const overlay = document.querySelector('[data-testid="series-split-dialog"]')
      if (overlay) overlay.click()
    })
    await new Promise((r) => setTimeout(r, 400))

    // C13 多选态批量入口
    const enterSelect = await clickTestId(page, 'series-multi-play')
    const selectBar = await waitFor(page, '[data-testid="series-select-bar"]', 6000)
    check('C13 enter select mode', enterSelect, `bar=${selectBar}`)
    const batchBtn = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-move-selected"]').length,
    )
    check('C13 batch "move to episode" entry present', batchBtn > 0, `count=${batchBtn}`)
    await page.screenshot(path.join(SHOTS, '05-select-bar.png'))
  } finally {
    await page.screenshot(path.join(SHOTS, '99-last.png')).catch(() => null)
    await browser.close()
    console.log(`checks=${checks} failed=${process.exitCode ? 1 : 0}`)
  }
})().catch((e) => {
  console.error('SCRIPT ERROR:', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
