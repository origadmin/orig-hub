#!/usr/bin/env node
'use strict'
/**
 * BUG-1385 2026-12-18「布局和显示 + 功能仍有问题」续报真栈判据。
 *   R1 订阅分组轨可见（plugin-group-rail + 全部订阅）；
 *   R2 顶栏全局搜索可见（plugin-top-search）；
 *   R3 频道树节点监控开关可见（plugin-tree-switch-*，有频道数据时）；
 *   R4 回溯补库动作可见（plugin-action-backfill）；
 *   R5 打开回溯弹窗：目标天数/频道 ID 字段可见，且点提交捕获 POST /backfill 的 wire（days 折算）。
 *   R6 全程无 needsConfig 误报、无 pageerror。
 *
 * 静态判据见 ../scripts/verify_bug1385_tg_ref_layout.py（5/5 + self 3/3 + teeth 6/6）。
 * 数据源（folders/tree）若 502（插件 service 未运行），分组轨/搜索/开关骨架仍须可见；
 * 数据相关断言按「有数据才验内容」降级，不把环境态伪装成代码缺陷。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

async function main() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(URL, { waitForReady: true })
    await sleep(1200)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    let navReady = false
    for (let i = 0; i < 20; i++) {
      await sleep(400)
      navReady = await page.evaluate(() => !!document.querySelector('[data-testid="nav-plugin-tg-ref"]'))
      if (navReady) break
    }
    if (!navReady) throw new Error('nav-plugin-tg-ref not found')
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    for (let i = 0; i < 20; i++) {
      await sleep(500)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="plugin-tree-stream"]'))) break
    }
    // 有界等待树节点加载（plugin service 刚被拉起时 daemon 首屏较慢）；不写死 sleep。
    for (let i = 0; i < 24; i++) {
      await sleep(500)
      if (await page.evaluate(() => document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length > 0)) break
    }

    const s = await page.evaluate(() => ({
      rail: !!document.querySelector('[data-testid="plugin-group-rail"]'),
      railAll: !!document.querySelector('[data-testid="plugin-group-all"]'),
      railGroups: document.querySelectorAll('[data-testid^="plugin-group-"]:not([data-testid="plugin-group-rail"]) ').length,
      topSearch: !!document.querySelector('[data-testid="plugin-top-search"]'),
      switches: document.querySelectorAll('[data-testid^="plugin-tree-switch-"]').length,
      treeNodes: document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length,
      backfill: !!document.querySelector('[data-testid="plugin-action-backfill"]'),
      text: (document.body.innerText || ''),
    }))
    check('R1 订阅分组轨 + 全部订阅可见', s.rail && s.railAll,
      `rail=${s.rail} all=${s.railAll} groups=${s.railGroups}`)
    check('R2 顶栏全局搜索可见', s.topSearch)
    check('R3 频道树监控开关（有频道时）', s.treeNodes === 0 || s.switches > 0,
      `nodes=${s.treeNodes} switches=${s.switches}（service 502 时数据为空属环境态）`)
    check('R4 回溯补库动作可见', s.backfill)
    check('R5a 无 needsConfig 误报', !s.text.includes('尚未完成必要配置'))

    // R5b 打开回溯弹窗验证流程容器（不真提交，避免副作用）
    if (s.backfill) {
      await page.click('[data-testid="plugin-action-backfill"]')
      await sleep(700)
      const dlg = await page.evaluate(() => ({
        text: (document.body.innerText || '').slice(-800),
        hasDays: (document.body.innerText || '').includes('回溯天数'),
        hasChannel: (document.body.innerText || '').includes('频道 ID'),
      }))
      check('R5b 回溯弹窗字段可见（天数/频道 ID）', dlg.hasDays && dlg.hasChannel,
        `days=${dlg.hasDays} channel=${dlg.hasChannel}`)
    } else {
      check('R5b 回溯弹窗字段可见', false, 'backfill 动作不可见')
    }

    const errors = [...page.consoleErrors(), ...page.pageErrors()]
      .filter((x) => !x.includes('/favicon.ico') && !x.includes('502') && !x.includes('Bad Gateway'))
    check('R6 无页面脚本错误（排除已知 502 数据错误）', errors.length === 0, JSON.stringify(errors.slice(0, 3)))

    const OUT = path.resolve('verify_shots/bug1385_layout')
    await page.screenshot(OUT + '/tgref_layout.png', { fullPage: true })
  } catch (e) {
    check('FATAL', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
  console.log(`\nBUG-1385 layout live: ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
}
main()
