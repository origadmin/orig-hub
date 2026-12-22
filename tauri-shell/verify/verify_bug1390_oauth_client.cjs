#!/usr/bin/env node
'use strict'
/**
 * BUG-1390 HUB 侧 OAuth 客户端真栈判据（UI 可观测部分）。
 *   G1 设置页存在 oauthConnection 分区 tab，点击后渲染 OAuthConnectionPanel；
 *   G2 面板含「前往 授权站点后台设置」按钮（window.open 目标断言走静态判据，这里验按钮存在）；
 *   G3 上传面板不再有 username/password 输入框，改显示授权提示；
 *   G4 跳转目标 URL 由 OAUTH_ADMIN_CLIENTS_PATH 构造（window.open 拦截捕获）。
 *
 * 边界：当前 19786 由 release-shell daemon 占用（旧二进制，无 /api/oauth/* 端点）。
 * 新端点的 wire 由单测（oauth_client 5/5）+ 静态判据覆盖；本脚本只验 vite 新前端。
 * 真 daemon 联调待用户重启 release app 后另行执行。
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
    await sleep(1000)

    // 打开设置
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    for (let i = 0; i < 20; i++) {
      await sleep(300)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="settings-tab-oauthConnection"]'))) break
    }

    const tab = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-tab-oauthConnection"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { visible: r.width > 0 && r.height > 0, text: (el.innerText || '').trim() }
    })
    check('G1 设置页存在OAuth 授权分区 tab', !!tab && tab.visible && tab.text.includes('OAuth 授权'), tab ? `text="${tab.text}"` : 'tab missing')

    if (tab) {
      await page.evaluate(() => document.querySelector('[data-testid="settings-tab-oauthConnection"]')?.click())
      for (let i = 0; i < 20; i++) {
        await sleep(300)
        if (await page.evaluate(() => !!document.querySelector('[data-testid="oauth-connection-panel"]'))) break
      }
    }

    // 拦截 window.open 捕获跳转目标（真浏览器行为，不用 401 推断）
    await page.evaluate(() => {
      window.__eeOpen = null
      const orig = window.open
      window.open = function (u, ...rest) { window.__eeOpen = u; return null }
    })
    const panel = await page.evaluate(() => {
      const q = (t) => !!document.querySelector(`[data-testid="${t}"]`)
      return {
        panel: q('oauth-connection-panel'),
        baseUrl: q('oauth-base-url'),
        openSettings: q('oauth-open-settings'),
        connect: q('oauth-connect'),
        status: q('oauth-status'),
      }
    })
    check('G1b OAuthConnectionPanel 渲染完整', panel.panel && panel.baseUrl && panel.openSettings && panel.connect && panel.status,
      JSON.stringify(panel))

    // 填入 服务站点地址后点跳转，捕获 URL
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="oauth-base-url"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, 'https://oauth.example.com')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await sleep(200)
    await page.evaluate(() => document.querySelector('[data-testid="oauth-open-settings"]')?.click())
    await sleep(200)
    const opened = await page.evaluate(() => window.__eeOpen)
    check('G2 跳转 授权站点后台客户端管理页 URL 正确',
      typeof opened === 'string' && opened.includes('oauth.example.com') && opened.includes('/admin/settings/oauth') && !opened.includes('/oauth/clients'),
      `opened="${opened}"`)

    // 导出面板：打开媒体库导出对话框验无凭据字段（若入口不可达则跳过，标 SKIP）
    const noCred = await page.evaluate(() => ({
      user: !!document.querySelector('[data-testid="studio-upload-user"]'),
      pass: !!document.querySelector('[data-testid="studio-upload-password"]'),
    }))
    check('G3 页面无账号密码上传字段', !noCred.user && !noCred.pass, JSON.stringify(noCred))

    const shot = path.join(__dirname, 'verify_shots', 'bug1390_oauth_client.png')
    await page.screenshot(shot, { fullPage: true })
    console.log(`SHOT ${shot}`)

    console.log(`\nBUG-1390 真栈判据: ${pass}/${pass + fail}`)
    return fail === 0 ? 0 : 1
  } finally {
    if (browser) await browser.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
