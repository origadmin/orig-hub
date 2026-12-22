#!/usr/bin/env node
'use strict'
/**
 * BUG-1390 真栈判据（2026-12-22 闭合）：OAuth 授权码流 + 上传门禁端到端。
 *
 * 在 dev 栈（vite :5180 + daemon）上跑，本地起 stub 授权站点 模拟 `/api/v1/oauth/token`：
 *   R1 设置 → OAuth 授权分区可见
 *   R2 点「连接 OAuth 服务」后系统浏览器目标 = stub 的 /oauth/authorize，带真实回环端口
 *      （不是 :0）与 S256/state；同时拦截 window.open 不真开浏览器
 *   R3 未连接时上传端点返回 401（提示去设置授权）
 *   R4 模拟 对端 302 回调回环地址 → 200 成功页；stub 收到 /api/v1/oauth/token，
 *      PKCE S256(verifier) 与 authorizeUrl 的 code_challenge 一致
 *   R5 面板有界轮询后显示已连接（用户 alice）；上传端点放行（200 空批）
 *   R6 点「断开连接」→ stub 收到 /api/v1/oauth/revoke，状态回未连接，上传回 401
 *
 * 环境：DAEMON_URL 默认取 _lib_endpoints.resolve()（dev 栈需在跑）；
 *       ORIG_VERIFY_URL 默认 http://127.0.0.1:5180/
 */
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const cdp = require('./lib/cdp.cjs')
const endpoints = require('./_lib_endpoints.cjs')

const URL_ = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

function startStubEe() {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body })
      if (req.method === 'POST' && req.url === '/api/v1/oauth/token') {
        const payload = Buffer.from(JSON.stringify({ username: 'alice', scope: ['media.upload'] })).toString('base64url')
        const token = `hdr.${payload}.sig`
        const out = JSON.stringify({
          access_token: token,
          refresh_token: 'refresh-1',
          token_type: 'Bearer',
          expires_in: 3600,
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(out)
        return
      }
      if (req.method === 'POST' && req.url === '/api/v1/oauth/revoke') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ revoked: true }))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({ server, seen, base: `http://127.0.0.1:${port}` })
    })
  })
}

async function main() {
  const ep = await endpoints.resolve()
  const daemon = ep.daemon
  const stub = await startStubEe()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-ee-upload-'))
  fs.writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify({
    schema: 'orighub-export/1', seriesCount: 0, series: [],
  }))
  let browser
  try {
    // 起点：清掉可能残留的连接态，保证 R3 未连接分支可复现。
    await fetch(`${daemon}/api/oauth/disconnect`, { method: 'POST' }).catch(() => {})

    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(URL_, { waitForReady: true })
    await sleep(1000)

    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    for (let i = 0; i < 30; i++) {
      await sleep(300)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="settings-tab-oauthConnection"]'))) break
    }
    const tab = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-tab-oauthConnection"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { visible: r.width > 0 && r.height > 0, text: (el.innerText || '').trim() }
    })
    check('R1 设置页存在OAuth 授权分区 tab', !!tab && tab.visible && tab.text.includes('OAuth 授权'), tab ? `text="${tab.text}"` : 'tab missing')
    if (tab) {
      await page.evaluate(() => document.querySelector('[data-testid="settings-tab-oauthConnection"]')?.click())
      for (let i = 0; i < 30; i++) {
        await sleep(300)
        if (await page.evaluate(() => !!document.querySelector('[data-testid="oauth-connection-panel"]'))) break
      }
    }
    const panel = await page.evaluate(() => {
      const q = (t) => !!document.querySelector(`[data-testid="${t}"]`)
      return { panel: q('oauth-connection-panel'), baseUrl: q('oauth-base-url'), connect: q('oauth-connect'), status: q('oauth-status') }
    })
    check('R1b OAuthConnectionPanel 渲染完整', panel.panel && panel.baseUrl && panel.connect && panel.status, JSON.stringify(panel))

    // 拦截 window.open 捕获授权 URL（不真开浏览器）。
    await page.evaluate(() => {
      window.__eeOpen = null
      window.open = function (u) { window.__eeOpen = u; return null }
    })

    // R3：未连接时上传端点必须 401。
    const before = await fetch(`${daemon}/api/media/studio/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: stub.base, exportDir: tmpDir }),
    })
    const beforeBody = await before.text()
    check('R3 未连接时上传返回 401 且提示去OAuth 授权',
      before.status === 401 && beforeBody.includes('Content site not connected'), `status=${before.status} body=${beforeBody.slice(0, 120)}`)

    // 填 stub 地址并点连接。
    await page.evaluate((base) => {
      const input = document.querySelector('[data-testid="oauth-base-url"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, base)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, stub.base)
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="oauth-connect"]')?.click())

    let opened = null
    for (let i = 0; i < 50; i++) {
      await sleep(200)
      opened = await page.evaluate(() => window.__eeOpen)
      if (typeof opened === 'string' && opened.includes('/oauth/authorize')) break
    }
    check('R2 点「连接 OAuth 服务」打开 stub 授权页 URL', typeof opened === 'string' && opened.startsWith(`${stub.base}/oauth/authorize?`), `opened="${opened}"`)

    const authUrl = new URL(opened || 'http://invalid/')
    const redirectUri = authUrl.searchParams.get('redirect_uri') || ''
    const challenge = authUrl.searchParams.get('code_challenge') || ''
    const state = authUrl.searchParams.get('state') || ''
    const rport = Number((redirectUri.match(/^http:\/\/127\.0\.0\.1:(\d+)\/oauth\/callback$/) || [])[1] || 0)
    check('R2b 回环 redirect_uri 带真实端口（不是 :0）且 S256/state 齐全',
      rport > 0 && authUrl.searchParams.get('code_challenge_method') === 'S256' && challenge.length > 0 && state.length > 0,
      `redirect_uri="${redirectUri}"`)
    check('R2c client_id/scope 正确',
      authUrl.searchParams.get('client_id') === 'orighub-desktop'
      && (authUrl.searchParams.get('scope') || '').includes('media.upload'),
      `client_id=${authUrl.searchParams.get('client_id')} scope=${authUrl.searchParams.get('scope')}`)

    // R4：模拟 对端 302 回跳到回环地址（code + state）。
    const cb = await fetch(`${redirectUri}?code=test-code&state=${encodeURIComponent(state)}`)
    const cbText = await cb.text()
    check('R4 回环回调 200 且页面显示授权成功', cb.status === 200 && /授权成功|authorized/i.test(cbText), `status=${cb.status}`)

    let tokenReq = null
    for (let i = 0; i < 30; i++) {
      await sleep(200)
      tokenReq = stub.seen.find((r) => r.method === 'POST' && r.url === '/api/v1/oauth/token')
      if (tokenReq) break
    }
    let tokenBody = {}
    try { tokenBody = JSON.parse(tokenReq?.body || '{}') } catch {}
    const verifier = tokenBody.code_verifier || ''
    const calc = verifier ? crypto.createHash('sha256').update(verifier).digest('base64url') : ''
    check('R4b 换 token 打 /api/v1/oauth/token 且 PKCE 校验一致',
      !!tokenReq && tokenBody.grant_type === 'authorization_code' && tokenBody.code === 'test-code'
      && tokenBody.client_id === 'orighub-desktop' && tokenBody.redirect_uri === redirectUri
      && verifier.length >= 43 && calc === challenge,
      `verifier_len=${verifier.length} pkce_match=${calc === challenge}`)

    // R5：面板轮询转为已连接，显示用户 alice。
    let statusText = ''
    for (let i = 0; i < 40; i++) {
      await sleep(400)
      statusText = await page.evaluate(() => (document.querySelector('[data-testid="oauth-status"]')?.innerText || '').trim())
      if (/已连接|Connected/.test(statusText) && statusText.includes('alice')) break
    }
    check('R5 面板显示已连接（用户 alice）', /已连接|Connected/.test(statusText) && statusText.includes('alice'), `status="${statusText}"`)

    const after = await fetch(`${daemon}/api/media/studio/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: stub.base, exportDir: tmpDir }),
    })
    const afterBody = await after.text()
    check('R5b 已连接后上传端点放行（空 manifest → 200 空批）',
      after.status === 200 && afterBody.includes('"items"'), `status=${after.status} body=${afterBody.slice(0, 120)}`)

    // R6：断开连接。
    const hasDisconnect = await page.evaluate(() => !!document.querySelector('[data-testid="oauth-disconnect"]'))
    check('R6 已连接时显示「断开连接」按钮', hasDisconnect)
    if (hasDisconnect) {
      await page.evaluate(() => document.querySelector('[data-testid="oauth-disconnect"]')?.click())
      for (let i = 0; i < 30; i++) {
        await sleep(300)
        statusText = await page.evaluate(() => (document.querySelector('[data-testid="oauth-status"]')?.innerText || '').trim())
        if (/未连接|Not connected/.test(statusText)) break
      }
    }
    const revoked = stub.seen.some((r) => r.method === 'POST' && r.url === '/api/v1/oauth/revoke')
    const finalStatus = await fetch(`${daemon}/api/oauth/status`).then((r) => r.json()).catch(() => ({}))
    check('R6b 断开后状态回未连接且撤销请求到达授权站点',
      /未连接|Not connected/.test(statusText) && finalStatus.connected === false && revoked,
      `status="${statusText}" revoked=${revoked} api=${JSON.stringify(finalStatus)}`)

    const finalUpload = await fetch(`${daemon}/api/media/studio/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: stub.base, exportDir: tmpDir }),
    })
    check('R6c 断开后上传恢复 401', finalUpload.status === 401, `status=${finalUpload.status}`)

    console.log(`\nBUG-1390 OAuth 真栈判据: ${pass}/${pass + fail}`)
    return fail === 0 ? 0 : 1
  } finally {
    await fetch(`${daemon}/api/oauth/disconnect`, { method: 'POST' }).catch(() => {})
    if (browser) await browser.close().catch(() => {})
    stub.server.close()
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
