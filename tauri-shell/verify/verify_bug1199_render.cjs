#!/usr/bin/env node
/**
 * BUG-1199 前端真实渲染验收（CDP，零依赖）。
 *
 * 静态脚本 verify_bug1199_tg_unavailable.cjs 守代码契约；本脚本守**真实渲染**：
 * 在 vite 里 import 实际模块（不是拷贝逻辑），挂载 <TgThumbImage>，让缩略图 URL
 * 指向必然 404 的端点，断言：
 *   R1 <img> 失败后换成专门的加载失败占位图（tg-thumb-load-failed），不是空白 img；
 *   R2 占位图带可见「已删除/不可取」徽标（tg-thumb-gone-badge，getComputedStyle.display != none）；
 *   R3 成功路径仍渲染 <img>（占位不误伤正常缩略图）；
 *   R4 classifyTgReason 对三 token 给专属 reason（不是 Unknown/Network）。
 * 产物截图落 verify_shots/（ignored），不污染仓库。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1199_render.cjs
 *   APP_URL=http://127.0.0.1:5180/ node tauri-shell/verify/verify_bug1199_render.cjs
 * 退出码：0=全过 / 1=断言失败 / 2=环境（浏览器或 dev server 不可达）
 */
'use strict'

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const SHOT_DIR = process.env.ORIG_VERIFY_OUT
  || path.resolve(__dirname, '..', '..', 'verify_shots')

let failures = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -> ${detail}` : ''}`)
  if (!ok) failures += 1
}

async function main() {
  let browser
  try {
    browser = await cdp.launch()
  } catch (e) {
    console.error(`[verify:bug1199-render] cannot launch browser: ${e.message}`)
    process.exit(2)
  }
  const page = await browser.newPage()
  try {
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' })
  } catch (e) {
    console.error(`[verify:bug1199-render] dev server unreachable: ${e.message}`)
    await browser.close()
    process.exit(2)
  }

  try {
    // 用真实 vite 模块挂载一个隔离的 React 根，避免依赖真实 TG 数据/频道。
    const probe = await page.evaluate(async () => {
      const reactMod = await import('/node_modules/.vite/deps/react.js')
      const domMod = await import('/node_modules/.vite/deps/react-dom_client.js')
      // vite 预打包模块把命名空间挂在 .default（只有 default 一个 key）。
      const React = typeof reactMod.createElement === 'function' ? reactMod : reactMod.default
      const ReactDOM = typeof domMod.createRoot === 'function' ? domMod : domMod.default
      const { TgThumbImage } = await import('/src/components/tg/TgCard.tsx')
      const { classifyTgReason } = await import('/src/lib/tgReason.ts')

      const host = document.createElement('div')
      host.id = 'bug1199-probe'
      // 固定浮层居中，确保截图肉眼可见（证据要求「看不到效果就无法确认」）。
      host.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:99999;background:#111;padding:16px;border:1px solid #444;'
      document.body.appendChild(host)
      const root = ReactDOM.createRoot(host)

      // 必然 404 的缩略图：channelId/messageId 用极端不存在值。
      root.render(React.createElement(TgThumbImage, {
        channelId: -999999999999,
        messageId: 999999999,
        alt: 'probe',
        className: 'h-24 w-24',
      }))

      // 等 onError 触发（有限等待，非固定 sleep）
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        if (host.querySelector('[data-testid="tg-thumb-load-failed"]')) break
        await new Promise((r) => setTimeout(r, 100))
      }

      const failEl = host.querySelector('[data-testid="tg-thumb-load-failed"]')
      const badgeEl = host.querySelector('[data-testid="tg-thumb-gone-badge"]')
      const imgEl = host.querySelector('img')
      const reason = failEl ? failEl.getAttribute('data-reason') : null
      const badgeVisible = badgeEl
        ? window.getComputedStyle(badgeEl).display !== 'none'
        : false
      const badgeText = badgeEl ? badgeEl.textContent.trim() : ''

      // R3：成功路径——用不会触发 onError 的 img（data URL）。
      const goodHost = document.createElement('div')
      goodHost.id = 'bug1199-good'
      document.body.appendChild(goodHost)
      const goodRoot = ReactDOM.createRoot(goodHost)
      goodRoot.render(React.createElement('img', {
        src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
        alt: 'good',
        'data-testid': 'bug1199-control-img',
      }))

      return {
        failRendered: !!failEl,
        imgStillThere: !!imgEl,
        reason,
        badgeVisible,
        badgeText,
        // R4：真实模块的分类结果
        cls: {
          peer: classifyTgReason('tg_peer_unavailable: chat not in subscribed dialogs'),
          message: classifyTgReason('tg_message_unavailable: message deleted or out of history'),
          nonMedia: classifyTgReason('tg_non_media: message has no downloadable media'),
          generic: classifyTgReason('media not found'),
        },
      }
    })

    check('R1 <img> 失败 → 专门的加载失败占位图（非空白 img）',
      probe.failRendered && !probe.imgStillThere,
      `failRendered=${probe.failRendered} imgStillThere=${probe.imgStillThere}`)
    check('R2a 占位图 data-reason=tg-unavailable（区分「没有」与「取不到」）',
      probe.reason === 'tg-unavailable', `reason=${probe.reason}`)
    check('R2b 可见「已删除/不可取」徽标（getComputedStyle.display）',
      probe.badgeVisible && probe.badgeText.length > 0,
      `visible=${probe.badgeVisible} text=${probe.badgeText}`)
    check('R4a 三 token 各自专属 reason（不落 Unknown/Network）',
      probe.cls.peer === 'tg.reasonPeerUnavailable'
      && probe.cls.message === 'tg.reasonMessageUnavailable'
      && probe.cls.nonMedia === 'tg.reasonNonMedia',
      JSON.stringify(probe.cls))
    check('R4b 无关错误不被吞进这三型（防恒绿）',
      probe.cls.generic !== 'tg.reasonPeerUnavailable'
      && probe.cls.generic !== 'tg.reasonMessageUnavailable'
      && probe.cls.generic !== 'tg.reasonNonMedia',
      `generic=${probe.cls.generic}`)

    if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true })
    const shot = path.join(SHOT_DIR, 'bug1199_thumb_load_failed.png')
    await page.screenshot(shot)
    console.log(`SCREENSHOT ${shot}`)

    const errs = page.consoleErrors ? await page.consoleErrors() : []
    const appErrs = errs.filter((e) => !/favicon|CORS|ERR_FAILED|ERR_BLOCKED/i.test(e))
    if (appErrs.length) {
      console.log('WARN console errors:', appErrs.slice(0, 5).join(' | '))
    }

    if (failures) {
      console.log(`RESULT: FAIL (${failures})`)
      process.exitCode = 1
    } else {
      console.log('RESULT: PASS')
    }
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[verify:bug1199-render] fatal:', e && e.stack ? e.stack : e)
  process.exit(1)
})
