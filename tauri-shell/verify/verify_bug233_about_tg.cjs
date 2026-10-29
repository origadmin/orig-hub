'use strict'
/**
 * BUG-233 真实 UI 验收（BUG-578 后落点更新）：设置-插件管理页签必须显示
 * Telegram 插件状态（服务层进程状态 + Telegram 链路状态），而不是只有 binary 组件。
 *
 * 驱动：nav-settings → settings-tab-plugins → 读 tg-toggle-status / tg-link-state。
 * 状态真源：daemon `/api/config`（BUG-358 起 plugins[] id="tg" 的
 * enabled/running/port/lastError，旧键 tg_* 兜底 —— BUG-423），
 * 探针据此核对 UI 文案，不内嵌文案字符串判断逻辑之外的期望值。
 */
const cdp = require('./lib/cdp.cjs')
const fs = require('fs')
const path = require('path')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, 'evidence', 'BUG-233')
fs.mkdirSync(OUT, { recursive: true })
const DAEMON = 'http://127.0.0.1:19786'

async function main() {
  const browser = await cdp.launch({ headless: false })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:5180/', { settleMs: 2500 })
  if (!await page.evaluate(() => { const b = document.querySelector('[data-testid="nav-settings"]'); if (!b) return false; b.click(); return true }))
    throw new Error('nav-settings not found')
  await delay(1500)
  if (!await page.evaluate(() => { const b = document.querySelector('[data-testid="settings-tab-plugins"]'); if (!b) return false; b.click(); return true }))
    throw new Error('settings-tab-plugins not found（设置页默认页签是「下载」，必须先切页签）')
  await delay(1500)

  const ui = await page.evaluate(() => {
    const status = document.querySelector('[data-testid="tg-toggle-status"]')
    const link = document.querySelector('[data-testid="tg-link-state"]')
    const card = status ? status.closest('[data-testid]')?.parentElement?.parentElement : null
    return {
      hasToggle: !!status,
      status: status ? status.textContent.trim() : null,
      link: link ? link.textContent.trim() : null,
      cardText: card ? card.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) : null,
    }
  })
  await page.screenshot(path.join(OUT, '1_plugins_tg.png'))

  const cfg = await page.evaluate(async (D) => {
    try {
      const r = await fetch(`${D}/api/config`)
      const d = await r.json()
      // BUG-423：BUG-358 起契约是 plugins[]（id 取插件）；旧键兜底兼容
      const plug = Array.isArray(d.plugins) ? d.plugins.find((x) => x && x.id === 'tg') : null
      return {
        enabled: plug ? plug.enabled === true : d.tg_enabled === true,
        running: plug ? plug.running === true : d.tg_running === true,
        port:
          plug && Number(plug.port) > 0
            ? Number(plug.port)
            : Number(d.tg_port) > 0
              ? Number(d.tg_port)
              : null,
        err: plug ? (plug.lastError ?? null) : (d.tg_last_error ?? null),
      }
    } catch (e) {
      return { error: e.message }
    }
  }, DAEMON)

  const problems = []
  if (!ui.hasToggle) problems.push('插件管理页无 TG 插件卡（tg-toggle-status 缺失）')
  if (!ui.status) problems.push('插件管理页 TG 状态文本为空（tg-toggle-status 缺失）')
  if (cfg.error) problems.push(`daemon /api/config 读取失败：${cfg.error}`)
  else {
    // 与引擎真源核对：开关状态必须一致（运行中 → 卡片文案含端口；停用 → 不能显示运行中）
    const all = `${ui.status} ${ui.cardText ?? ''}`
    if (cfg.enabled && cfg.running && cfg.port && !all.includes(String(cfg.port)))
      problems.push(`引擎报运行中(端口 ${cfg.port})，但插件管理页未显示端口：${ui.status}`)
    if (!cfg.enabled && /运行中/.test(String(ui.status)))
      problems.push(`引擎报已停用，插件管理页却显示运行中：${ui.status}`)
    // BUG-233 核心：服务层与链路层分开呈现 —— 服务在跑时必须能读到链路状态
    if (cfg.enabled && cfg.running && !ui.link)
      problems.push('服务运行中但链路层状态缺失（tg-link-state 未渲染，BUG-233 语义回归）')
  }
  console.log('ui:', JSON.stringify(ui))
  console.log('engine:', JSON.stringify(cfg))
  console.log(problems.length ? 'FAIL: ' + problems.join('; ') : 'PASS: 插件管理页显示 TG 服务层+链路层状态且与引擎真源一致')
  await browser.close()
  if (problems.length) process.exit(1)
}
main().catch((e) => { console.error('FAIL', e.message); process.exit(1) })
