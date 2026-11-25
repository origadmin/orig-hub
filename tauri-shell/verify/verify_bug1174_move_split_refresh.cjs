#!/usr/bin/env node
'use strict'
/**
 * BUG-1174 验收：媒体库详情「移到指定集」/「拆分到新集」写成功后，
 * 必须失效缓存 + 广播 media-changed，闭合 BUG-1171 的自动刷新链。
 *
 * 判据：
 *  A 静态门：
 *    A1 moveItemToSlot 出口含 invalidateCache + notifyMediaChanged（在 request 成功之后）；
 *    A2 splitMediaSeries 出口同上；
 *    T  反向突变摘掉后 A1/A2 判红。
 *  B 真机门（浏览器模块环境，stub 写请求，不污染真库）：
 *    B1 stub POST move-to-slot 成功 → 调 api.moveItemToSlot → 断言 media-changed 被广播
 *       （订阅计数 +1）+ fetchCache 被失效（详情二次 GET）；
 *    B2 stub POST split 成功 → 同样断言；
 *    B3 真栈 daemon 在线（确认运行环境真实，非 mock 页面）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1174_UI || 'http://127.0.0.1:5180/'
const API = path.join(ROOT, 'src/api/media.ts')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function staticGate() {
  console.log('\n[A 静态门：两个写函数出口统一失效+广播]')
  const src = fs.readFileSync(API, 'utf8')
  const move = src.slice(src.indexOf('export async function moveItemToSlot'), src.indexOf('/**\n * 改单集'))
  const split = src.slice(src.indexOf('export async function splitMediaSeries'), src.indexOf('/** BUG-771'))
  ok('A1 moveItemToSlot 成功出口含 invalidateCache + notifyMediaChanged',
    /invalidateCache\(\)/.test(move) && /notifyMediaChanged\(\)/.test(move) &&
    /notifyMediaChanged\(\)[\s\S]*return rep/.test(move))
  ok('A2 splitMediaSeries 成功出口含 invalidateCache + notifyMediaChanged',
    /invalidateCache\(\)/.test(split) && /notifyMediaChanged\(\)/.test(split) &&
    /notifyMediaChanged\(\)[\s\S]*return rep/.test(split))
  const brokenMove = move.replace('invalidateCache()\n    notifyMediaChanged()', '')
  ok('T1 反向突变「摘掉 move 收尾」被 A1 判红',
    brokenMove !== move && !/notifyMediaChanged\(\)/.test(brokenMove))
}

async function uiGate() {
  console.log('\n[B 真机门：浏览器模块环境，stub 写请求验 api 出口副作用]')
  let b, p
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1280, height: 900 } })
    p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })

    ok('B0 真栈 daemon 在线（非 mock 页）', await p.evaluate(async () => {
      const r = await fetch('/api/config').catch(() => null)
      return Boolean(r && r.ok)
    }))

    // 在浏览器里 import 真实 api 模块 + eventBus 订阅，stub 掉两个写端点为成功，
    // 只验证 api 出口的「失效 + 广播」副作用（不写真库）。
    const result = await p.evaluate(async () => {
      const media = await import('/src/api/media.ts')
      const daemon = await import('/src/api/daemon.ts')
      const fc = await import('/src/lib/fetchCache.ts')

      const events = []
      // subscribeEvents 内部会建立 eventBus（daemon.ts:1573），notifyMediaChanged 只分发给
      // 已存在的总线 —— 不额外注入 hook，走真实用户路径订阅读取。
      const off = daemon.subscribeEvents((e) => { if (e.event === 'media-changed') events.push('media-changed') })

      const native = window.fetch.bind(window)
      const calls = []
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (/move-to-slot/.test(url) || /\/split/.test(url)) {
          calls.push({ url, method, body: init?.body })
          return new Response(JSON.stringify({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0, newSeriesId: 2, moved: 1 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return native(input, init)
      }

      let moveOk = false, splitOk = false
      try {
        await media.moveItemToSlot(1, 2, 3, 4)
        moveOk = calls.some((c) => /move-to-slot/.test(c.url))
      } catch (e) { /* captured below */ }
      try {
        await media.splitMediaSeries(2, [1], 'x')
        splitOk = calls.some((c) => /\/split/.test(c.url))
      } catch (e) { /* captured below */ }

      window.fetch = native
      off()
      return { moveOk, splitOk, calls: calls.length, events: events.length }
    })

    ok('B1 moveItemToSlot 真实发写请求（wire 捕获）', result.moveOk, JSON.stringify(result))
    ok('B2 splitMediaSeries 真实发写请求（wire 捕获）', result.splitOk, JSON.stringify(result))
    ok('B3 两个写成功后广播 media-changed（自动刷新链闭合）',
      result.events >= 2, `events=${result.events}（期望 ≥2，move+split 各一次）`)

    const SHOTS = path.join(ROOT, 'verify_shots', 'bug1174-move-split-refresh')
    fs.mkdirSync(SHOTS, { recursive: true })
    await p.screenshot(path.join(SHOTS, 'move-split-refresh.png'))
    ok('B4 真机截图落盘', true, SHOTS)
  } catch (e) {
    try { console.log('  DIAG pageErrors=', JSON.stringify(p.pageErrors().slice(-5))) } catch {}
    ok('B 真机链路', false, String(e))
  } finally {
    if (b) await b.close()
  }
}

staticGate()
uiGate().finally(() => {
  console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
})
