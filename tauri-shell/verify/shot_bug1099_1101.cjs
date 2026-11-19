#!/usr/bin/env node
/** BUG-1099/1100/1101 真栈截图：422 去配置 CTA、目录卡可重装、代理回读三态。 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1099_1101')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
fs.mkdirSync(OUT, { recursive: true })

async function intercept(page, pattern, responder) {
  await page.conn.send('Fetch.enable', { patterns: [{ urlPattern: pattern, requestStage: 'Response' }] }, { sessionId: page.sessionId })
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
      const { code, body } = responder(p)
      await page.conn.send('Fetch.fulfillRequest', {
        requestId: p.requestId, responseCode: code, responseHeaders: headers,
        body: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
      }, { sessionId: page.sessionId })
    } catch (_) {}
  })
  return async () => {
    off()
    try { await page.conn.send('Fetch.disable', {}, { sessionId: page.sessionId }) } catch (_) {}
  }
}

async function main() {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
    const stop422 = await intercept(page, '*api/plugin/stream-ingest/*', (p) =>
      /\/list(\?|$)/.test(p.request.url)
        ? { code: 422, body: { error: 'baseUrl not configured' } }
        : { code: 200, body: { items: [] } })
    await page.evaluate(() => document.querySelector('[data-testid="nav-plugin-stream-ingest"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-config-cta"]'), { timeout: 20000 })
    await page.screenshot(path.join(OUT, '01-plugin-422-config-cta.png'))
    await stop422()

    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-plugins"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-plugins"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="catalog-install-cdn-accel"]'), { timeout: 20000 }).catch(() => {})
    await page.evaluate(() => document.querySelector('[data-testid="catalog-install-cdn-accel"]')?.scrollIntoView({ block: 'center' }))
    await sleep(500)
    await page.screenshot(path.join(OUT, '02-plugin-catalog-installable.png'))

    const cfg = await fetch(`${DAEMON}/api/config`).then((r) => r.json())
    const stopProxy = await intercept(page, '*api/config/proxy*', () => ({
      code: 200,
      body: {
        ok: true, proxy: cfg.proxy,
        plugins: { applied: true, applyError: null, channels: [] },
        tg: {
          effective: cfg.proxy?.tgEffective ?? null, source: cfg.proxy?.tgSource ?? null,
          changed: true, runningBefore: true, restarted: true, applied: false,
          expectedMode: 'proxy', expectedSource: 'download-engine.toml [proxy].url',
          runningMode: 'direct', runningSource: 'none', applyError: null,
        },
      },
    }))
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-network"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-network"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-sec="network-proxy"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="proxy-save-apply"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="proxy-save-result"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="proxy-save-result"]')?.scrollIntoView({ block: 'center' }))
    await sleep(400)
    await page.screenshot(path.join(OUT, '03-proxy-mismatch-detail.png'))
    await stopProxy()
    console.log('shots ->', OUT)
  } finally {
    await browser.close()
  }
}
main().catch((e) => { console.error('shot failed:', e.message); process.exit(1) })
