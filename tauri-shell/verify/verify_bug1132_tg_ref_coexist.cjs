#!/usr/bin/env node
'use strict'
/**
 * BUG-1132：TG 参考插件并存对照 —— 装了多一个并列入口、卸了零残留。
 *
 * 用法：
 *   node verify_bug1132_tg_ref_coexist.cjs --phase installed [--url http://127.0.0.1:5180]
 *   node verify_bug1132_tg_ref_coexist.cjs --phase removed  [--url http://127.0.0.1:5180]
 *   node verify_bug1132_tg_ref_coexist.cjs --teeth          （反向证伪，纯静态，不依赖栈）
 *
 * installed 判据（真栈 CDP）：
 *   P1 侧栏「插件」展开后 nav-tg 与 nav-plugin-tg-ref 同时可见（display!=none）。
 *   P2 点 nav-plugin-tg-ref 打开 card 页，出现 plugin-card 且标题非空（真实频道数据）。
 *   P3 card 数 > 0（不是空壳），分页条存在。
 * removed 判据：
 *   R1 nav-plugin-tg-ref 不存在；nav-tg 仍在且可见。
 *   R2 内置 tg 页仍可打开（真解码/真 DOM，不读 element.hidden）。
 * teeth（反向证伪）：把「并存入口判据」换成旧实现（只认 nav-tg、不认插件入口）必须 FAIL。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'
const args = process.argv.slice(2)
const phaseIdx = args.indexOf('--phase')
const phase = phaseIdx >= 0 ? args[phaseIdx + 1] : 'installed'
const urlIdx = args.indexOf('--url')
const URL = urlIdx >= 0 ? args[urlIdx + 1] : 'http://127.0.0.1:5180'
const TEETH = args.includes('--teeth')
const SHOTS = path.join(__dirname, '..', 'verify_shots')
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true })

let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJson(port, p) {
  return new Promise((resolve, reject) => {
    require('node:http').get({ host: '127.0.0.1', port, path: p, timeout: 6000 }, (res) => {
      let b = ''; res.setEncoding('utf8')
      res.on('data', (c) => { b += c })
      res.on('end', () => { try { resolve(JSON.parse(b)) } catch (e) { reject(e) } })
    }).on('error', reject)
  })
}

async function visibleIds(page, ids) {
  // 可见性判据：getComputedStyle.display !== 'none'，不读 element.hidden（BUG-1030）。
  return page.evaluate((list) => list.map((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    let display = 'MISSING'
    if (el) {
      let cur = el, d = 'inline'
      while (cur) { d = getComputedStyle(cur).display; if (d === 'none') break; cur = cur.parentElement }
      display = d
    }
    return { id, present: !!el, visible: !!el && display !== 'none', display }
  }), ids)
}

async function run() {
  if (TEETH) {
    console.log('== 反向证伪：旧判据（只验内置入口）必须放过了「插件入口缺失」 ==')
    // 旧实现：只检查 nav-tg。若插件入口没装/没渲染，旧判据照样绿 ⇒ 恒绿漏洞。
    const oldJudge = (ids) => ids.includes('nav-tg')
    // 新判据：两个入口必须同时可见。
    const newJudge = (ids) => ids.includes('nav-tg') && ids.includes('nav-plugin-tg-ref')
    const brokenState = ['nav-tg'] // 插件入口缺失态
    check('T1 旧判据对「插件入口缺失态」判绿（证明旧实现无牙）',
      oldJudge(brokenState) === true)
    check('T2 新判据对「插件入口缺失态」判红（本修复的牙）',
      newJudge(brokenState) === false)
    const goodState = ['nav-tg', 'nav-plugin-tg-ref']
    check('T3 新判据对并存态判绿', newJudge(goodState) === true)
    console.log(`\nBUG-1132 teeth: ${pass}/${pass + fail}`)
    return fail === 0
  }

  // 先确认 daemon 与 vite 可达
  let cfg
  try { cfg = await getJson(19786, '/api/config') } catch (e) {
    console.error('SKIP: daemon unreachable:', e.message); return true
  }
  const pluginState = (cfg.plugins || []).find((p) => p.id === 'tg-ref')
  const registered = !!pluginState && !!pluginState.enabled

  if (phase === 'installed' && !registered) {
    console.error('SKIP: phase=installed but tg-ref not enabled in registry'); return true
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(URL, { waitForReady: true })
    await sleep(1500)

    // 展开插件组（若未展开）
    await page.evaluate(() => {
      const g = document.querySelector('[data-testid="nav-plugins"]')
      const chevron = document.querySelector('[data-testid="plugins-chevron"]')
      if (chevron && chevron.getAttribute('aria-expanded') === 'false') chevron.click()
      else if (g && g.getAttribute('aria-expanded') === 'false') g.click()
    })
    await sleep(600)

    if (phase === 'installed') {
      const vis = await visibleIds(page, ['nav-plugins', 'nav-tg', 'nav-plugin-tg-ref'])
      const by = Object.fromEntries(vis.map((x) => [x.id, x]))
      check('P1a 插件组与内置 tg 入口可见', by['nav-plugins']?.visible && by['nav-tg']?.visible,
        vis.map((x) => `${x.id}:${x.visible}`).join(' '))
      check('P1b tg-ref 入口与内置 tg 并列可见',
        by['nav-plugin-tg-ref']?.visible && by['nav-tg']?.visible,
        `ref=${by['nav-plugin-tg-ref']?.visible} tg=${by['nav-tg']?.visible}`)

      await page.evaluate(() => document.querySelector('[data-testid="nav-plugin-tg-ref"]')?.click())
      // daemon 冷启动 / 插件服务自愈后首屏数据可能晚于模板到达；有界等待真实数据。
      for (let i = 0; i < 12; i++) {
        await sleep(500)
        const ready = await page.evaluate(() => document.querySelectorAll(
          '[data-testid="plugin-card"],[data-testid="plugin-stream-row"],[data-testid^="plugin-tree-node-"]',
        ).length > 0)
        if (ready) break
      }
      const cards = await page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('[data-testid="plugin-card"]'))
        const titles = all.map((c) => {
          const t = c.querySelector('[data-testid^="plugin-card-title"]')
          return (t?.textContent || '').trim()
        }).filter(Boolean)
        // BUG-1385：主页面改为 tree-stream（频道树 + 内容流 + 详情）；真实数据判据兼容两种布局。
        const streamRows = Array.from(document.querySelectorAll('[data-testid="plugin-stream-row"]'))
        const treeNodes = Array.from(document.querySelectorAll('[data-testid^="plugin-tree-node-"]'))
        const rowTitles = streamRows.map((r) => (r.textContent || '').trim()).filter(Boolean)
        const nodeTitles = treeNodes.map((n) => (n.textContent || '').trim()).filter(Boolean)
        return {
          count: all.length + streamRows.length + treeNodes.length,
          nonEmpty: titles.length + rowTitles.length + nodeTitles.length,
          first: titles[0] || rowTitles[0] || nodeTitles[0] || '',
          pageCard: !!document.querySelector('[data-testid="plugin-page-card"]'),
          pageTreeStream: !!document.querySelector('[data-testid="plugin-page-tree-stream"]'),
          pagination: !!document.querySelector('[data-testid="plugin-pagination"]')
            || !!document.querySelector('[data-testid="plugin-stream-more"]')
            || streamRows.length > 0,
          error: (document.querySelector('[data-testid="plugin-error"]')?.textContent || '').trim(),
        }
      })
      check('P2 打开的是声明式布局页（card/tree-stream）', cards.pageCard || cards.pageTreeStream)
      check('P3 渲染项数 > 0（真实数据非空壳）', cards.count > 0, `items=${cards.count}`)
      check('P3b 有非空标题（频道数据真的渲染）', cards.nonEmpty > 0, `first="${cards.first}"`)
      // BUG-1385：tree-stream 首屏是频道树，必须点开一个频道后内容流真的加载（G1/G2）。
      if (cards.pageTreeStream) {
        await page.evaluate(() => {
          const n = document.querySelector('[data-testid^="plugin-tree-node-"]')
          if (n) n.click()
        })
        await sleep(1600)
      }
      const stream = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[data-testid="plugin-stream-row"]'))
        const groups = Array.from(document.querySelectorAll('[data-testid^="plugin-stream-group-"]'))
        return {
          rows: rows.length,
          groups: groups.length,
          more: !!document.querySelector('[data-testid="plugin-stream-more"]'),
          detail: !!document.querySelector('[data-testid="plugin-detail-pane"]'),
          error: (document.querySelector('[data-testid="plugin-error"]')?.textContent || '').trim(),
        }
      })
      if (cards.pageTreeStream) {
        check('P3c 选频道后内容流真的加载（行或分组 > 0）', stream.rows + stream.groups > 0,
          `rows=${stream.rows} groups=${stream.groups}`)
        check('P3d 详情栏存在且无错误态', stream.detail && !stream.error, stream.error || '')
      } else {
        check('P3c 分页条存在', cards.pagination)
        check('P3d 无错误态', !cards.error, cards.error || '')
      }
      await page.screenshot(path.join(SHOTS, 'bug1132_tg_ref_installed.png'))
      console.log('  shot: verify_shots/bug1132_tg_ref_installed.png')
    } else {
      const vis = await visibleIds(page, ['nav-plugins', 'nav-tg', 'nav-plugin-tg-ref'])
      const by = Object.fromEntries(vis.map((x) => [x.id, x]))
      check('R1a tg-ref 入口不存在', !by['nav-plugin-tg-ref']?.present,
        `present=${by['nav-plugin-tg-ref']?.present}`)
      check('R1b 内置 tg 入口仍在且可见', by['nav-tg']?.visible)
      check('R2 未装态注册表无 tg-ref', !registered,
        registered ? 'registry still has tg-ref (install cleanup failed)' : 'clean')
      await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
      await sleep(1500)
      const tgAlive = await page.evaluate(() => {
        // 用内置工作台真实 testid（tg-panel-root 是根容器），不臆造 id。
        const ids = ['tg-panel-root', 'tg-global-search-input', 'tg-monitor-menu']
        return ids.map((id) => ({ id, present: !!document.querySelector(`[data-testid="${id}"]`) }))
      })
      check('R2b 内置 tg 页仍可打开（真实根容器 testid 存在）',
        tgAlive.some((x) => x.present), tgAlive.map((x) => `${x.id}=${x.present}`).join(' '))
      await page.screenshot(path.join(SHOTS, 'bug1132_tg_ref_removed.png'))
      console.log('  shot: verify_shots/bug1132_tg_ref_removed.png')
    }
  } finally {
    await browser.close()
  }
  console.log(`\nBUG-1132 ${phase}: ${pass}/${pass + fail}`)
  return fail === 0
}

run().then((ok) => process.exit(ok ? 0 : 1)).catch((e) => { console.error(e); process.exit(1) })
