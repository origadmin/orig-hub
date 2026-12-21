#!/usr/bin/env node
/**
 * verify_taskbar_slots_live.cjs — 任务栏固定槽位的真 DOM 验证（A 方案 2026-12-21）。
 *
 * 与 verify_taskbar_slots.cjs（静态源码）互补：本脚本在真浏览器里读
 * `footer[data-testid=statusbar]` 下带 data-slot 的元素，断言：
 *  - L1 底栏 7 槽全部渲染，data-slot / data-slot-order 齐全；
 *  - L2 按 data-slot-order 1..7 严格递增（固定序），无缺无重；
 *  - L3 每槽在 DOM 中可见（offsetParent 或 rect 非空）且文本非空；
 *  - L4 无旁路摘要：footer 内带 data-testid 但无 data-slot 的裸元素（除根节点）为零；
 *  - L5 播放栏 3 槽（进入播放器后）固定序。
 *
 * 用法：node tauri-shell/verify/verify_taskbar_slots_live.cjs
 * 依赖：dev 栈已起（vite 5180）。APP_URL 可覆盖。
 */
'use strict'

const path = require('node:path')
const cdp = require(path.resolve(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const FOOTER_SLOTS = [
  'slot.status.aggregate', 'slot.library.readout', 'slot.plugin.tg',
  'slot.ingest.entry', 'slot.debug.entry', 'slot.conn.state', 'slot.notification',
]
const results = []
function push(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

async function main() {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1200, height: 780 })
    await page.goto(APP, { timeout: 60000 })
    // 等 React 挂载 + 底栏出现
    await page.waitForFunction(() => !!document.querySelector('[data-testid="statusbar"]'), { timeout: 30000 })

    const dom = await page.evaluate(() => {
      const footer = document.querySelector('[data-testid="statusbar"]')
      if (!footer) return { error: 'no footer' }
      const slotted = [...footer.querySelectorAll('[data-slot]')].map((el) => ({
        slot: el.getAttribute('data-slot'),
        order: Number(el.getAttribute('data-slot-order')),
        text: (el.textContent || '').trim().slice(0, 40),
        visible: !!(el.offsetParent || el.getClientRects().length),
      }))
      // 旁路摘要 = 不属于任何 data-slot 元素后代、且不是根节点的裸 testid。
      // 槽位内部动作（如 restart-plugin-action）是 slot 后代，不算旁路。
      const bareTestIds = [...footer.querySelectorAll('[data-testid]')]
        .filter((el) => {
          if (el.getAttribute('data-testid') === 'statusbar') return false
          if (el.hasAttribute('data-slot')) return false
          return !el.closest('[data-slot]')
        })
        .map((el) => el.getAttribute('data-testid'))
      return { slotted, bareTestIds }
    })

    if (dom.error) { push('L0 底栏存在', false, dom.error); return finish() }
    push('L0 底栏存在', true)

    const bySlot = Object.fromEntries(dom.slotted.map((s) => [s.slot, s]))
    const allPresent = FOOTER_SLOTS.every((s) => !!bySlot[s])
    push('L1 底栏 7 槽全部渲染', allPresent, `found=${dom.slotted.length}`)

    const orders = dom.slotted.map((s) => s.order).sort((a, b) => a - b)
    const seqOk = orders.length === 7 && orders.every((o, i) => o === i + 1)
    push('L2 按 data-slot-order 1..7 固定序', seqOk, orders.join(','))

    // 图标类槽（入库/调试/通知）只要求可见；文本类槽（状态/库占用/插件/连接）要求文本非空。
    const ICON_SLOTS = new Set(['slot.ingest.entry', 'slot.debug.entry', 'slot.notification'])
    const badSlots = FOOTER_SLOTS.filter((s) => {
      const e = bySlot[s]
      return !e || !e.visible || (!ICON_SLOTS.has(s) && e.text.length === 0)
    })
    push('L3 每槽可见（文本槽文本非空）', badSlots.length === 0, badSlots.join(',') || 'all ok')

    push('L4 无旁路摘要（footer 内无裸 testId）', dom.bareTestIds.length === 0, dom.bareTestIds.join(','))

    // 真 DOM 反向证伪：注入 DOM 变异后重测，必须判红
    if (process.argv.includes('--teeth')) {
      const teeth = []
      // 牙1 顺序漂移：删掉中间一槽的 data-slot-order，序断言必须红。
      // 注：React 受控 data-* 属性 setAttribute 会被同步回滚，故用 removeAttribute
      //     （React 对静态 prop 的属性删除不即时回滚，能真实观测到漂移）。
      const swap = await page.evaluate(() => {
        const el = document.querySelector('[data-slot="slot.plugin.tg"]')
        if (!el) return false
        el.removeAttribute('data-slot-order')
        const os = [...document.querySelectorAll('footer[data-testid="statusbar"] [data-slot]')]
          .map((e) => e.getAttribute('data-slot-order')).filter((x) => x !== null).map(Number).sort((x, y) => x - y)
        return !(os.length === 7 && os.every((o, i) => o === i + 1))
      })
      teeth.push(['顺序漂移必红', swap])
      await page.goto(APP, { timeout: 60000 })
      await page.waitForFunction(() => !!document.querySelector('[data-testid="statusbar"]'), { timeout: 30000 })
      // 牙2 删槽：删掉插件槽的 data-slot
      const drop = await page.evaluate(() => {
        const el = document.querySelector('[data-slot="slot.plugin.tg"]')
        if (!el) return false
        el.removeAttribute('data-slot')
        const need = ['slot.status.aggregate', 'slot.library.readout', 'slot.plugin.tg', 'slot.ingest.entry', 'slot.debug.entry', 'slot.conn.state', 'slot.notification']
        return !need.every((s) => !!document.querySelector(`[data-slot="${s}"]`))
      })
      teeth.push(['删槽必红', drop])
      await page.goto(APP, { timeout: 60000 })
      await page.waitForFunction(() => !!document.querySelector('[data-testid="statusbar"]'), { timeout: 30000 })
      // 牙3 旁路摘要：在 footer 内塞一个不属于任何槽的裸 testid
      const bypass = await page.evaluate(() => {
        const footer = document.querySelector('footer[data-testid="statusbar"]')
        if (!footer) return false
        const junk = document.createElement('span')
        junk.setAttribute('data-testid', 'bypass-summary')
        footer.appendChild(junk)
        const bare = [...footer.querySelectorAll('[data-testid]')].filter((el) => {
          if (el.getAttribute('data-testid') === 'statusbar') return false
          if (el.hasAttribute('data-slot')) return false
          return !el.closest('[data-slot]')
        })
        return bare.length > 0
      })
      teeth.push(['旁路摘要必红', bypass])
      for (const [name, ok] of teeth) push(`牙齿 ${name}`, ok)
      await page.goto(APP, { timeout: 60000 })
      await page.waitForFunction(() => !!document.querySelector('[data-testid="statusbar"]'), { timeout: 30000 })
    }

    // L5 播放栏：默认未进入播放器，仅当存在时验证；不存在记 SKIP（非 FAIL）
    const pb = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="viewer-status-bar"]')
      if (!bar) return null
      return [...bar.querySelectorAll('[data-slot]')].map((el) => ({
        slot: el.getAttribute('data-slot'),
        order: Number(el.getAttribute('data-slot-order')),
      })).sort((a, b) => a.order - b.order)
    })
    if (pb) {
      const pbOk = pb.length === 3 && pb[0].slot === 'slot.viewer.file' &&
        pb[1].slot === 'slot.viewer.progress' && pb[2].slot === 'slot.viewer.cache'
      push('L5 播放栏 3 槽固定序', pbOk, pb.map((x) => x.slot).join(' > '))
    } else {
      console.log('SKIP L5 播放栏未挂载（默认视图无播放器）')
    }
  } finally {
    await browser.close()
  }
  finish()
}

function finish() {
  const pass = results.filter((r) => r.ok).length
  const fail = results.filter((r) => !r.ok).length
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  if (fail > 0) process.exit(1)
}

main().catch((e) => { console.error('ERROR', e.message); process.exit(1) })
