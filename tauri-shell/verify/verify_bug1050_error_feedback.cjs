#!/usr/bin/env node
'use strict'

/**
 * BUG-1050 验收：错误浮层唯一宿主 = 右下角通知中心；E2 上下布局；E3 点击不清理、
 * 点「清除」才删且错误不吃 ttl；E4 播放会话内无全局错误弹窗/底部异常浮字。
 *
 * 静态（S）：
 *   S1 顶部 `global-toast` 渲染块不存在；右下角 `notification-toast` 是唯一浮层。
 *   S2 卡片上下布局：message 与「清除」按钮不在同一 DOM 行（结构判据，不看 CSS）。
 *   S3 错误不吃 ttl（store 归一 + 视图跳过），卡片本体无 onClick，清除按钮在场。
 *   S4 E4：setError 在 viewer 存在时不推通知。
 *   S5 E4：播放中（isPlaying）不渲染 `player-decode-error-hint`。
 *   S6 i18n 双语 + ui-entries 登记。
 *
 * 真栈（R，CDP，dev 5180）：
 *   R1 应用挂载 + store 可用；
 *   R2 推一条带 ttl=100 的错误通知：右下角锚点、上下几何、400ms 后仍在、
 *      点正文不删、点「清除」才删（旧实现四组全红）；
 *   R3 viewer 存在时 setError 不产生错误通知；关 viewer 后同一入口正常弹右下角。
 *
 * 反向变异 `--teeth`：五组内存中装回旧实现，对应静态判据必须判红 + exit 1。
 * 不写磁盘、不污染 mtime。
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.join(ROOT, '..', 'verify_shots', 'bug1050')
fs.mkdirSync(SHOTS, { recursive: true })
const F = {
  main: path.join(ROOT, 'src', 'shell', 'MainLayout.tsx'),
  store: path.join(ROOT, 'src', 'store', 'useStore.ts'),
  center: path.join(ROOT, 'src', 'shell', 'NotificationCenter.tsx'),
  player: path.join(ROOT, 'src', 'components', 'media', 'VideoPlayer.tsx'),
  zh: path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json'),
  en: path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json'),
  entries: path.join(ROOT, '..', 'docs', 'standards', 'ui-entries.md'),
}
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function staticChecks(s) {
  const out = []
  const add = (name, pass, detail = '') => out.push({ name, pass, detail })

  add('S1 顶部 global-toast 渲染块已删除',
    !s.main.includes('data-testid="global-toast"') && !s.main.includes('left-1/2 top-4'),
    `main=${s.main.length}`)
  add('S1b 右下角通知中心是唯一浮层宿主',
    s.center.includes('data-testid="notification-toast"') && s.center.includes('bottom-9 right-3 z-[110]'))

  const card = s.center.slice(s.center.indexOf('function ToastCard'), s.center.indexOf('function ListRow'))
  const firstRowEnd = card.indexOf('</div>')
  const clearAt = card.indexOf('data-testid="notification-toast-clear"')
  add('S2 卡片上下布局（清除按钮不在消息行）',
    firstRowEnd > 0 && clearAt > firstRowEnd && card.includes('mt-1.5 flex flex-wrap items-center gap-1.5 pl-3.5'),
    `firstRowEnd=${firstRowEnd} clearAt=${clearAt}`)
  const outerTag = card.slice(card.indexOf('<div\n      className='), card.indexOf('>', card.indexOf('<div\n      className=')))
  add('S3a 卡片本体不挂 dismiss（点击不清理）', !outerTag.includes('onClick'), outerTag.slice(0, 80))
  add('S3b 错误不吃 ttl（store 归一 + 视图跳过）',
    s.store.includes("n.kind === 'error' ? { ...n, id, ttl: undefined") &&
    s.center.includes("if (n.kind === 'error') continue"))
  add('S3c 显式「清除」按钮在场', clearAt > 0 && s.center.includes('notifications.dismiss'))
  add('S4 E4：viewer 存在时 setError 不推通知',
    s.store.includes('if (!e || get().viewer) return'))
  add('S5 E4：播放中抑制解码异常浮字',
    s.player.includes("!fatal && !halted && !isPlaying && decode !== 'ok'"))
  add('S6 双语与 UI 入口登记',
    s.zh.includes('"notifications.dismiss"') && s.en.includes('"notifications.dismiss"') &&
    s.entries.includes('`notification-toast-clear`'))
  return out
}

function teeth() {
  const src = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)]))
  const cases = [
    {
      name: 'T1 装回顶部 toast 渲染 ⇒ S1 必红',
      check: 'S1 顶部 global-toast 渲染块已删除',
      mutate: (s) => ({ ...s, main: s.main + '\n<div data-testid="global-toast">old</div>\n' }),
    },
    {
      name: 'T2 清除按钮回消息行 ⇒ S2 必红',
      check: 'S2 卡片上下布局（清除按钮不在消息行）',
      mutate: (s) => ({ ...s, center: s.center.replace(
        '<div className="flex items-start gap-2">',
        '<div className="flex items-start gap-2" data-testid="notification-toast-clear">') }),
    },
    {
      name: 'T3 恢复错误 ttl 自动清 ⇒ S3b 必红',
      check: 'S3b 错误不吃 ttl（store 归一 + 视图跳过）',
      mutate: (s) => ({ ...s, center: s.center.replace("if (n.kind === 'error') continue", '') }),
    },
    {
      name: 'T4 去掉 viewer 抑制 ⇒ S4 必红',
      check: 'S4 E4：viewer 存在时 setError 不推通知',
      mutate: (s) => ({ ...s, store: s.store.replace('if (!e || get().viewer) return', 'if (!e) return') }),
    },
    {
      name: 'T5 恢复播放中 hint ⇒ S5 必红',
      check: 'S5 E4：播放中抑制解码异常浮字',
      mutate: (s) => ({ ...s, player: s.player.replace('!isPlaying && decode !==', 'decode !==') }),
    },
  ]
  let ok = true
  for (const c of cases) {
    const mutated = c.mutate(src)
    const r = staticChecks(mutated).find((x) => x.name === c.check)
    const red = r && !r.pass
    console.log(`${red ? 'PASS' : 'FAIL'}  ${c.name}${red ? '' : ' — 变异后仍绿，断言没牙'}`)
    if (!red) ok = false
  }
  return ok
}

async function runtime() {
  const results = []
  const check = (name, pass, detail = '') => {
    results.push({ name, pass })
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  }
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/', { timeout: 90000 })
    let mounted = false
    for (let i = 0; i < 100; i++) {
      mounted = await page.evaluate(() => Boolean(window.__origStore && document.querySelector('#root')?.children.length))
      if (mounted) break
      await sleep(300)
    }
    check('R1 真栈应用挂载且 store 可取', mounted)

    // 清空存量通知，避免启动时 TG 离线等常驻通知干扰几何判据。
    await page.evaluate(() => window.__origStore.getState().clearNotifications())
    const TAG = 'BUG1050-E3-测试错误'
    await page.evaluate((msg) => {
      window.__origStore.getState().pushNotification({
        id: 'bug1050-e3', kind: 'error', message: msg, detail: '120ms 后应仍常驻', ttl: 120,
      })
    }, TAG)
    await sleep(120)
    const geom = await page.evaluate((msg) => {
      const cards = [...document.querySelectorAll('[data-testid="notification-toast"]')]
      const card = cards.find((c) => c.textContent.includes(msg))
      if (!card) return null
      const msgEl = card.querySelector(':scope > div:first-child > span:last-child')
      const clear = card.querySelector('[data-testid="notification-toast-clear"]')
      if (!msgEl || !clear) return { found: true, missingParts: true }
      const m = msgEl.getBoundingClientRect()
      const b = clear.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      return {
        found: true,
        kind: card.getAttribute('data-kind'),
        clearBelow: b.top >= m.bottom - 2,
        rightAnchored: c.right > window.innerWidth - 420 && c.right <= window.innerWidth + 2,
        bottomAnchored: c.bottom > window.innerHeight - 220 && c.bottom <= window.innerHeight + 2,
        clearLabel: clear.textContent.trim(),
      }
    }, TAG)
    check('R2a 错误通知出现在右下角通知中心', Boolean(geom && geom.found && geom.kind === 'error' && geom.rightAnchored && geom.bottomAnchored), JSON.stringify(geom))
    check('R2b 上下布局：清除按钮在消息下方', Boolean(geom && geom.clearBelow), JSON.stringify(geom))
    check('R2c 清除按钮文案为「清除」', geom?.clearLabel === '清除', String(geom?.clearLabel))

    await page.screenshot(path.join(SHOTS, 'error-toast.png'))

    // 等超过 ttl(120ms)，错误必须仍在（E3）。
    await sleep(500)
    const afterTtl = await page.evaluate((msg) => [...document.querySelectorAll('[data-testid="notification-toast"]')]
      .some((c) => c.textContent.includes(msg)), TAG)
    check('R2d 超过 ttl 错误仍常驻（E3）', afterTtl)

    // 点卡片正文：不得清理。
    await page.evaluate((msg) => {
      const card = [...document.querySelectorAll('[data-testid="notification-toast"]')]
        .find((c) => c.textContent.includes(msg))
      card.querySelector(':scope > div:first-child > span:last-child').click()
    }, TAG)
    await sleep(120)
    const afterClick = await page.evaluate((msg) => [...document.querySelectorAll('[data-testid="notification-toast"]')]
      .some((c) => c.textContent.includes(msg)), TAG)
    check('R2e 点卡片正文不清理（E3）', afterClick)

    // 点「清除」：必须删除。
    await page.evaluate((msg) => {
      const card = [...document.querySelectorAll('[data-testid="notification-toast"]')]
        .find((c) => c.textContent.includes(msg))
      card.querySelector('[data-testid="notification-toast-clear"]').click()
    }, TAG)
    await sleep(150)
    const afterClear = await page.evaluate((msg) => [...document.querySelectorAll('[data-testid="notification-toast"]')]
      .some((c) => c.textContent.includes(msg)), TAG)
    check('R2f 点「清除」才删除（E3）', !afterClear)

    // E4：viewer 存在时 setError 不推通知；关闭 viewer 后同一入口正常。
    const PLAY_TAG = 'BUG1050-E4-播放期错误'
    const OP_TAG = 'BUG1050-E4-操作失败'
    await page.evaluate((a, b) => {
      const s = window.__origStore.getState()
      s.clearNotifications()
      s.openViewer({ items: [], index: 0 })
      s.setError(a)
    }, PLAY_TAG, OP_TAG)
    await sleep(150)
    const duringPlay = await page.evaluate((msg) => [...document.querySelectorAll('[data-testid="notification-toast"]')]
      .some((c) => c.textContent.includes(msg)), PLAY_TAG)
    check('R3a 播放会话内 setError 不产生错误弹窗（E4）', !duringPlay)

    await page.evaluate((msg) => {
      const s = window.__origStore.getState()
      s.closeViewer()
      s.setError(msg)
    }, OP_TAG)
    await sleep(150)
    const afterClose = await page.evaluate((msg) => [...document.querySelectorAll('[data-testid="notification-toast"][data-kind="error"]')]
      .some((c) => c.textContent.includes(msg)), OP_TAG)
    check('R3b 非播放态同一入口仍弹右下角错误（E4 不误伤）', afterClose)
    await page.evaluate(() => window.__origStore.getState().clearNotifications())

    // favicon.ico 的 404 是浏览器隐式探测（与产品无关），既有门禁一律排除。
    const errs = [
      ...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    check('R4 无新增页面/控制台错误（favicon 除外）', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    check('R0 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
  return results.every((r) => r.pass)
}

async function main() {
  const toothMode = process.argv.includes('--teeth')
  if (toothMode) {
    const ok = teeth()
    console.log(ok ? 'TEETH: OK（5/5 判红）' : 'TEETH: FAIL')
    process.exit(ok ? 0 : 1)
  }
  const src = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)]))
  const checks = staticChecks(src)
  for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const staticOk = checks.every((c) => c.pass)
  const runtimeOk = await runtime()
  const ok = staticOk && runtimeOk
  console.log(`verify_bug1050_error_feedback: ${ok ? 'PASS' : 'FAIL'}（静态 ${checks.filter((c) => c.pass).length}/${checks.length}）`)
  process.exit(ok ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
