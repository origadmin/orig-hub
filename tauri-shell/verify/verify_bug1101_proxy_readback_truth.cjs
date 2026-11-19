#!/usr/bin/env node
/**
 * BUG-1101：代理保存的回读结论必须可判定 —— 超时与字段错配不能混成一句。
 *
 * 静态：后端 8s 有界回读；前端三态分支；中英 i18n 齐备；结果 DOM 有 testid。
 * 真栈：真读 daemon 配置与 orig-tg /api/tg/diag（一致即不应误报），
 *       再经 CDP 注入两种 PUT 响应，验证界面分别给出「未响应」与具体字段差异。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const ROUTES = path.resolve(ROOT, '..', 'download-engine', 'crates', 'orig-daemon', 'src', 'routes.rs')
const PANEL = path.join(ROOT, 'src', 'components', 'SettingsPanel.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  const windowBlock = s.routes.match(/async fn tg_diag_readback[\s\S]{0,1600}?\n\}/)?.[0] || ''
  ok('S1 回读窗口放宽到 8 秒', /Duration::from_secs\(8\)/.test(windowBlock), windowBlock.slice(0, 200))
  ok('S2 超时与错配分支分开', /readbackMissing/.test(s.panel) && /tg\.runningMode == null/.test(s.panel))
  ok('S3 错配文案带四个字段', /expectedSource: tg\.expectedSource/.test(s.panel) && /runningSource: tg\.runningSource/.test(s.panel))
  ok('S4 结果有 testid', /data-testid="proxy-save-result"/.test(s.panel))
  ok('S5 中英 i18n 齐备', ['readbackTimeout', 'mismatch'].every((k) =>
    new RegExp(`"proxy\\.tg\\.${k}"`).test(s.zh) && new RegExp(`"proxy\\.tg\\.${k}"`).test(s.en)))
  return fails.length === 0
}

async function runtime() {
  let browser
  let stop = async () => {}
  try {
    const cfg = await fetch(`${DAEMON}/api/config`).then((r) => r.json())
    const base = String(cfg.tg_port || 19787)
    const diag = await fetch(`http://127.0.0.1:${base}/api/tg/diag`).then((r) => r.json()).catch(() => ({}))
    const expected = cfg.proxy?.tgEffective ? 'proxy' : 'direct'
    ok('R0 真栈配置与运行 diag 同时可读', Boolean(diag.proxy_mode), JSON.stringify({ mode: diag.proxy_mode, source: diag.proxy_source, expected }))
    ok('R1 当前一致态不误报', diag.proxy_mode === expected, JSON.stringify({ running: diag.proxy_mode, expected }))

    browser = await cdp.launch()
    const page = await browser.newPage()
    const mode = { value: 'timeout' }
    let served = 0
    await page.conn.send('Fetch.enable', {
      patterns: [{ urlPattern: '*api/config/proxy*', requestStage: 'Response' }],
    }, { sessionId: page.sessionId })
    const off = page.conn.on('Fetch.requestPaused', async (p) => {
      if (p.sessionId && p.sessionId !== page.sessionId) return
      try {
        const headers = [
          { name: 'content-type', value: 'application/json' },
          { name: 'access-control-allow-origin', value: '*' },
          { name: 'access-control-allow-headers', value: '*' },
          { name: 'access-control-allow-methods', value: 'GET,POST,PUT,OPTIONS' },
        ]
        if (p.request.method === 'OPTIONS') {
          await page.conn.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204, responseHeaders: headers, body: '' }, { sessionId: page.sessionId })
          return
        }
        const timeout = mode.value === 'timeout'
        const body = {
          ok: true,
          proxy: cfg.proxy,
          plugins: { applied: true, applyError: null, channels: [] },
          tg: {
            effective: cfg.proxy?.tgEffective ?? null,
            source: cfg.proxy?.tgSource ?? null,
            changed: true,
            runningBefore: true,
            restarted: true,
            applied: false,
            expectedMode: 'proxy',
            expectedSource: 'download-engine.toml [proxy].url',
            runningMode: timeout ? null : 'direct',
            runningSource: timeout ? null : 'none',
            applyError: null,
          },
        }
        await page.conn.send('Fetch.fulfillRequest', {
          requestId: p.requestId, responseCode: 200, responseHeaders: headers,
          body: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
        }, { sessionId: page.sessionId })
        served++
      } catch (e) { console.error('[bug1101] fulfill failed:', e && e.message) }
    })
    stop = async () => {
      off()
      try { await page.conn.send('Fetch.disable', {}, { sessionId: page.sessionId }) } catch (_) {}
    }

    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-network"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-network"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-sec="network-proxy"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="proxy-save-apply"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="proxy-save-result"]'), { timeout: 20000 })
    const t1 = await page.evaluate(() => (document.querySelector('[data-testid="proxy-save-result"]')?.textContent || '').trim())
    ok('R2 未读到回读时说「没有响应」', /没有响应|重新检测|再点一次保存/.test(t1), t1)
    ok('R3 拦截真实发生', served > 0, String(served))

    mode.value = 'mismatch'
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="proxy-save-apply"]')?.click())
    await sleep(900)
    const t2 = await page.evaluate(() => (document.querySelector('[data-testid="proxy-save-result"]')?.textContent || '').trim())
    ok('R4 字段错配时列出运行值与期望值', /direct/.test(t2) && /proxy/.test(t2) && /none/.test(t2), t2)
    ok('R5 错配文案不再是笼统「请重试」', t2 !== t1 && !/^已保存，但运行进程回读不一致/.test(t2), t2)
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    await stop()
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutants = [
    ['窗口退回 3 秒', { ...s, routes: s.routes.replace('Duration::from_secs(8)', 'Duration::from_secs(3)') }],
    ['合并为一种提示', { ...s, panel: s.panel.replace(/readbackMissing/g, 'alwaysSame') }],
    ['中文文案缺失', { ...s, zh: s.zh.replace(/"proxy\.tg\.mismatch": "[^"]*",\n/, '') }],
  ]
  let all = true
  for (const [name, m] of mutants) {
    const before = fails.length
    staticChecks(m)
    const red = fails.length > before
    ok(`TEETH ${name}`, red)
    all = all && red
  }
  return all
}

async function main() {
  const s = { routes: read(ROUTES), panel: read(PANEL), zh: read(ZH), en: read(EN) }
  console.log('[S] 静态判据')
  staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
