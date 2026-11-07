#!/usr/bin/env node
'use strict'

/**
 * verify_bug843_nav_ready.cjs — 导航判据必须是「页面可用」，不是「load 事件在 30s 内发生」。
 *
 * BUG-843 现场：同一份代码、三端口全在跑，verify_series_detail_633 连续四次运行
 * 出现「红 / 29/29 / 29/29 / 红」，红的形态都是
 *   `CDP: timed out waiting for event Page.loadEventFired after 30000ms`。
 * 固定秒数的 load 事件是一个测运气的 oracle。修复在 lib/cdp.cjs：默认窗口 60s、
 * 可用 ORIG_VERIFY_NAV_TIMEOUT_MS 覆盖、超时后探针 document.readyState + root 子节点，
 * 页面确实没到才判死并打印诊断；CDP 命令超时仍封顶 30s。
 *
 * 本脚本自带一个「首屏资源长尾」的 HTTP 夹具（HTML 立刻返回且 root 已挂载，
 * 但一个 <img> 悬挂 N ms 才结束 ⇒ DOMContentLoaded 早于 load 事件），
 * 因此不需要 vite、不需要 dev 栈、不需要真实数据。四段，缺一不算通过：
 *
 *   A. 有牙反证（旧实现必红）：load 事件被推迟到 5s，导航窗口显式给 1.5s。
 *      旧实现直接抛 loadEventFired 超时；新实现探针发现 UI 已在 ⇒ 通过。
 *   B. 判据不放宽（恒绿反变异）：root 为空且 load 悬挂 ⇒ 必须抛错，
 *      且错误里带 readyState / rootChildren / 已等待毫秒数。
 *   C. 超时可配置：不传 options.timeout，改用 ORIG_VERIFY_NAV_TIMEOUT_MS=1200，
 *      同样的空 root 页面必须在 ~1.2s 内失败（若 env 未生效会等到 60s）。
 *   D. 死端口反向证伪：goto 到无人监听的端口必须快速失败，
 *      探针不得把「页面根本没到」洗成通过。
 *
 * 运行：node tauri-shell/verify/verify_bug843_nav_ready.cjs
 */

const http = require('node:http')
const net = require('node:net')
const cdp = require('./lib/cdp.cjs')

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

/** 起一个夹具：/ 立刻返回；/slow 悬挂 slowMs 后才结束，把 load 事件推后。 */
function startFixture() {
  const pending = new Set()
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/slow') {
      const ms = Number(url.searchParams.get('ms')) || 4000
      res.writeHead(200, { 'Content-Type': 'image/gif' })
      pending.add(res)
      const timer = setTimeout(() => {
        pending.delete(res)
        res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'))
      }, ms)
      res.on('close', () => {
        clearTimeout(timer)
        pending.delete(res)
      })
      return
    }
    const emptyRoot = url.searchParams.get('empty') === '1'
    const slowMs = Number(url.searchParams.get('ms')) || 4000
    const root = emptyRoot ? '<div id="root"></div>' : '<div id="root"><span data-ready="1">ready</span></div>'
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(
      `<!doctype html><html><head><title>nav fixture</title></head><body>${root}` +
        `<img src="/slow?ms=${slowMs}"></body></html>`,
    )
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () =>
          new Promise(done => {
            for (const res of pending) res.destroy()
            pending.clear()
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
            server.close(done)
            // 兜底：悬挂连接不能让验收脚本永远不退出。
            setTimeout(done, 1500).unref()
          }),
      })
    })
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port
      s.close(() => resolve(port))
    })
  })
}

async function expectGotoFailure(page, url, options, label) {
  const started = Date.now()
  let message = ''
  try {
    await page.goto(url, options)
  } catch (err) {
    message = String(err && err.message ? err.message : err)
  }
  const elapsed = Date.now() - started
  check(`${label}：必须判死`, message.length > 0, message.slice(0, 180) || '(未抛错)')
  return { message, elapsed }
}

async function main() {
  const fixture = await startFixture()
  const base = `http://127.0.0.1:${fixture.port}`
  const browser = await cdp.launch()
  const savedEnv = process.env.ORIG_VERIFY_NAV_TIMEOUT_MS

  console.log('[0] 默认上限（源码常量）')
  try {
    check('NAV_TIMEOUT_DEFAULT_MS 已放宽到 60000', cdp.NAV_TIMEOUT_DEFAULT_MS === 60000, String(cdp.NAV_TIMEOUT_DEFAULT_MS))
    check('默认窗口严格大于旧的 30000ms', cdp.NAV_TIMEOUT_DEFAULT_MS > 30000, `${cdp.NAV_TIMEOUT_DEFAULT_MS} > 30000`)
    check('CDP 命令超时仍封顶 30000ms（卡死的浏览器仍快速失败）', cdp.NAV_COMMAND_TIMEOUT_MS === 30000, String(cdp.NAV_COMMAND_TIMEOUT_MS))

    const page = await browser.newPage()

    console.log('\n[A] 旧实现必红：load 悬挂 5s，导航窗口只给 1.5s，但 UI 已在')
    await page.goto(`${base}/?ms=5000`, { timeout: 1500, settleMs: 0 })
    const rootChildren = await page.evaluate(() => document.querySelector('#root').children.length)
    check('页面已可用（root 已挂载）', rootChildren > 0, `rootChildren=${rootChildren}`)
    check('goto 未因「load 事件没等到」误判失败', true, 'load 事件落在窗口外，探针接受')

    console.log('\n[B] 判据不放宽：root 为空 + load 悬挂 ⇒ 必须判死且带诊断')
    const b = await expectGotoFailure(page, `${base}/?empty=1&ms=4000`, { timeout: 1200, settleMs: 0 }, 'B')
    check('B：失败必须来自导航就绪探针（不是后续 waitForRoot 兜底）', /not ready after/.test(b.message), b.message.slice(0, 160))
    check('B：错误信息含 readyState', /readyState=/.test(b.message), b.message.slice(0, 160))
    check('B：错误信息含 rootChildren=0（探针真的读了 DOM）', /rootChildren=0/.test(b.message), b.message.slice(0, 160))
    check('B：错误信息含已等待毫秒数', /after \d+ms/.test(b.message), b.message.slice(0, 160))

    console.log('\n[C] ORIG_VERIFY_NAV_TIMEOUT_MS 覆盖生效（不传 options.timeout）')
    process.env.ORIG_VERIFY_NAV_TIMEOUT_MS = '1200'
    const c = await expectGotoFailure(page, `${base}/?empty=1&ms=5000`, { settleMs: 0 }, 'C')
    check('C：约 1.2s 即失败，而非默认 60s', c.elapsed < 4500, `${c.elapsed}ms < 4500ms`)
    check('C：失败来自导航就绪探针', /not ready after/.test(c.message), c.message.slice(0, 160))
    check('C：仍带着 DOM 诊断', /readyState=/.test(c.message) && /rootChildren=0/.test(c.message), c.message.slice(0, 160))
    delete process.env.ORIG_VERIFY_NAV_TIMEOUT_MS

    console.log('\n[D] 死端口反向证伪：探针不得把「页面没到」洗成通过')
    const dead = await freePort()
    const d = await expectGotoFailure(page, `http://127.0.0.1:${dead}/`, { timeout: 1500, settleMs: 0 }, 'D')
    check('D：快速失败（< 4s）', d.elapsed < 4000, `${d.elapsed}ms`)
    check('D：错误是导航失败而非 load 事件探针', /navigation to .* failed|not ready after/.test(d.message), d.message.slice(0, 160))
  } finally {
    if (savedEnv === undefined) delete process.env.ORIG_VERIFY_NAV_TIMEOUT_MS
    else process.env.ORIG_VERIFY_NAV_TIMEOUT_MS = savedEnv
    await browser.close()
    await fixture.close()
  }

  console.log(`\n[verify] PASS — BUG-843 导航判据 ${checks}/${checks}`)
}

main().catch(e => {
  console.error('\n[verify] FAIL — ' + (e && e.message ? e.message : e))
  process.exit(1)
})
