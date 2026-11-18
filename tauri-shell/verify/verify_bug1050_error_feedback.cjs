#!/usr/bin/env node
'use strict'

/**
 * BUG-1050 + BUG-1054 验收（合并）：错误浮层唯一宿主 = 右下角通知中心；E2 上下布局；
 * BUG-1054 裁定：右下角弹窗**一律按 ttl 自动消失**；
 * BUG-1074 用户新裁定：每张 toast 必须有**主动关闭按钮**（只关视图、不删 store）；
 * 「删除 / 清除全部」只在小铃铛面板；E4 播放会话内无全局错误弹窗/底部异常浮字。
 *
 * 变更说明：原 BUG-1050 E3「错误不吃 ttl、点清除才删」已被用户 2026-11-18 推翻（BUG-1054）；
 * BUG-1054 的「无清除按钮」又被用户 2026-11-19 推翻（BUG-1074）——toast 要有关闭出口，
 * 但关闭 ≠ 从 store 删除（那是铃铛面板的职责）。本脚本同步为 E3″ 契约，其余 E1/E2/E4 保持。
 *
 * 静态（S）：
 *   S1 顶部 `global-toast` 不存在；右下角 `notification-toast` 是唯一浮层。
 *   S2 卡片上下布局：message 与时间/detail、操作分行（结构判据，不看 CSS）。
 *   S3 E3″：store 给无 ttl 的错误补默认 ttl；视图无 error 豁免；右下角有主动关闭按钮、无 store 清除按钮。
 *   S4 铃铛面板：单条「删除」+ 批量「清除全部」。
 *   S5 E4：setError 在 viewer 存在时不推通知；播放中不渲染解码异常浮字。
 *   S6 i18n 双语 + ui-entries 登记。
 *
 * 真栈（R，CDP，dev 5180）：
 *   R1 挂载；R2 错误通知右下角锚点 + 上下几何（有关闭按钮），超过 ttl 后自动消失；
 *   R2e 主动点关闭 → toast 消失但 store 仍保留；R3 viewer 存在时 setError 不推通知；R4 无页面错误。
 *
 * 反向变异 `--teeth`：装回旧实现，对应静态判据必须判红 + exit 1，不写磁盘。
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
  notifications: path.join(ROOT, 'src', 'store', 'notifications.ts'),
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
  const opsAt = card.indexOf('mt-1.5 flex flex-wrap items-center gap-1.5 pl-3.5')
  add('S2 卡片上下布局（操作行在消息下方）',
    firstRowEnd > 0 && opsAt > firstRowEnd && opsAt > 0,
    `firstRowEnd=${firstRowEnd} opsAt=${opsAt}`)
  const outerTag = card.slice(card.indexOf('<div\n      className='), card.indexOf('>', card.indexOf('<div\n      className=')))
  add('S2b 卡片本体不挂 onClick', !outerTag.includes('onClick'), outerTag.slice(0, 80))

  // BUG-1054 E3′
  add('S3a 错误无 ttl 时 store 补默认值',
    s.store.includes("n.kind === 'error' && n.ttl == null") && s.notifications.includes('DEFAULT_TOAST_TTL_MS'))
  add('S3b 视图无 error 豁免（ttl 对所有类型生效）',
    !s.center.includes("if (n.kind === 'error') continue"))
  add('S3c 右下角 toast 有主动关闭按钮（BUG-1074）',
    card.includes('data-testid="notification-toast-close"') &&
      card.includes('onClick={onClose}') &&
      s.center.includes('onClose={() => setToastIds((prev) => prev.filter((id) => id !== n.id))}'),
    'toast 缺少 notification-toast-close，或关闭未走视图过滤')
  add('S3d toast 关闭只移出视图、不出现 store 清除按钮',
    !card.includes('data-testid="notification-toast-clear"'),
    'toast 里仍有清 store 的按钮')

  // BUG-1053 命名分层
  add('S4a 铃铛面板批量=清除全部',
    s.center.includes("t('notifications.clearAll')") && s.center.includes('data-testid="notification-clear"'))
  add('S4b 铃铛列表单条=删除',
    s.center.includes("t('notifications.delete')") && s.center.includes('data-testid="notification-row-dismiss"'))
  add('S4c i18n 双语含 delete/clearAll',
    s.zh.includes('"notifications.delete"') && s.zh.includes('"notifications.clearAll"') &&
    s.en.includes('"notifications.delete"') && s.en.includes('"notifications.clearAll"'))

  add('S5a E4：viewer 存在时 setError 不推通知', s.store.includes('if (!e || get().viewer) return'))
  add('S5b E4：播放中抑制解码异常浮字',
    s.player.includes("!fatal && !halted && !isPlaying && decode !== 'ok'"))
  add('S6 UI 入口登记', s.entries.includes('`notification-toast`'))
  return out
}

function teeth() {
  const src = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)]))
  const cases = [
    { name: 'T1 装回顶部 toast ⇒ S1 必红', check: 'S1 顶部 global-toast 渲染块已删除',
      mutate: (s) => ({ ...s, main: s.main + '\n<div data-testid="global-toast">old</div>\n' }) },
    { name: 'T2 错误恢复不吃 ttl ⇒ S3a 必红', check: 'S3a 错误无 ttl 时 store 补默认值',
      mutate: (s) => ({ ...s, store: s.store.replace("n.kind === 'error' && n.ttl == null", 'false') }) },
    { name: 'T3 视图恢复 error 豁免 ⇒ S3b 必红', check: 'S3b 视图无 error 豁免（ttl 对所有类型生效）',
      mutate: (s) => ({ ...s, center: s.center.replace('for (const n of added) {', "for (const n of added) {\n        if (n.kind === 'error') continue // TEETH") }) },
    { name: 'T4 去掉 toast 主动关闭按钮 ⇒ S3c 必红', check: 'S3c 右下角 toast 有主动关闭按钮（BUG-1074）',
      mutate: (s) => ({ ...s, center: s.center.replace('data-testid="notification-toast-close"', 'data-testid="toast-no-close"') }) },
    { name: 'T4b toast 关闭改成直接删 store ⇒ S3c 必红', check: 'S3c 右下角 toast 有主动关闭按钮（BUG-1074）',
      mutate: (s) => ({ ...s, center: s.center.replace('onClose={() => setToastIds((prev) => prev.filter((id) => id !== n.id))}', 'onClose={() => dismiss(n.id)}') }) },
    { name: 'T5 批量按钮改回「清空」⇒ S4a 必红', check: 'S4a 铃铛面板批量=清除全部',
      mutate: (s) => ({ ...s, center: s.center.replace("t('notifications.clearAll')", "t('notifications.clear')") }) },
    { name: 'T6 去掉 viewer 抑制 ⇒ S5a 必红', check: 'S5a E4：viewer 存在时 setError 不推通知',
      mutate: (s) => ({ ...s, store: s.store.replace('if (!e || get().viewer) return', 'if (!e) return') }) },
    { name: 'T7 恢复播放中 hint ⇒ S5b 必红', check: 'S5b E4：播放中抑制解码异常浮字',
      mutate: (s) => ({ ...s, player: s.player.replace('!isPlaying && decode !==', 'decode !==') }) },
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

    await page.evaluate(() => window.__origStore.getState().clearNotifications())
    const TAG = 'BUG1054-自动消失-测试错误'
    await page.evaluate((msg) => {
      window.__origStore.getState().pushNotification({
        id: 'bug1054-e3', kind: 'error', message: msg, detail: '120ms 后应自动消失', ttl: 120,
      })
    }, TAG)
    await sleep(60)
    const geom = await page.evaluate((msg) => {
      const cards = [...document.querySelectorAll('[data-testid="notification-toast"]')]
      const card = cards.find((c) => c.textContent.includes(msg))
      if (!card) return null
      const msgEl = card.querySelector(':scope > div:first-child > span:last-child')
      const close = card.querySelector('[data-testid="notification-toast-close"]')
      const clear = card.querySelector('[data-testid="notification-toast-clear"]')
      const c = card.getBoundingClientRect()
      const m = msgEl?.getBoundingClientRect()
      return {
        found: true, kind: card.getAttribute('data-kind'),
        hasCloseButton: Boolean(close),
        hasClearButton: Boolean(clear),
        rightAnchored: c.right > window.innerWidth - 420 && c.right <= window.innerWidth + 2,
        bottomAnchored: c.bottom > window.innerHeight - 220 && c.bottom <= window.innerHeight + 2,
        opsBelow: m ? c.bottom >= m.bottom : false,
      }
    }, TAG)
    check('R2a 错误通知右下角锚点', Boolean(geom && geom.found && geom.kind === 'error' && geom.rightAnchored && geom.bottomAnchored), JSON.stringify(geom))
    check('R2b 右下角 toast 有主动关闭按钮（BUG-1074）', geom?.hasCloseButton === true, JSON.stringify(geom))
    check('R2b2 toast 无 store 清除按钮（关闭≠删除）', geom?.hasClearButton === false, JSON.stringify(geom))
    await page.screenshot(path.join(SHOTS, 'error-toast.png'))

    // 超过 ttl：右下角 toast 自动消失；但 store 仍保留（铃铛里可查）。
    await sleep(400)
    const afterTtl = await page.evaluate((msg) => ({
      toastGone: ![...document.querySelectorAll('[data-testid="notification-toast"]')].some((c) => c.textContent.includes(msg)),
      stillStored: window.__origStore.getState().notifications.some((n) => n.message.includes(msg)),
    }), TAG)
    check('R2c 超过 ttl 右下角 toast 自动消失（E3′）', afterTtl.toastGone, JSON.stringify(afterTtl))
    check('R2d 自动消失后 store 仍保留（铃铛可查）', afterTtl.stillStored, JSON.stringify(afterTtl))

    // BUG-1074：用一条**无 ttl 的常驻通知**测主动关闭 —— 它不会自动消失，
    // 只能靠用户点 X 关掉，正是「无主动关闭按钮」缺陷的真实受害场景。
    const STICKY = 'BUG1074-主动关闭-sticky'
    await page.evaluate((msg) => {
      window.__origStore.getState().pushNotification({
        id: 'bug1074-close', kind: 'info', message: msg,
      })
    }, STICKY)
    await sleep(150)
    const beforeClose = await page.evaluate((msg) =>
      [...document.querySelectorAll('[data-testid="notification-toast"]')].some((c) => c.textContent.includes(msg)), STICKY)
    check('R2e0 常驻通知 toast 已渲染', beforeClose)
    await page.evaluate((msg) => {
      const card = [...document.querySelectorAll('[data-testid="notification-toast"]')]
        .find((c) => c.textContent.includes(msg))
      card?.querySelector('[data-testid="notification-toast-close"]')?.click()
    }, STICKY)
    await sleep(150)
    const afterToastClose = await page.evaluate((msg) => ({
      toastGone: ![...document.querySelectorAll('[data-testid="notification-toast"]')].some((c) => c.textContent.includes(msg)),
      stillStored: window.__origStore.getState().notifications.some((n) => n.message.includes(msg)),
    }), STICKY)
    check('R2e 主动关闭后 toast 消失（BUG-1074）', afterToastClose.toastGone, JSON.stringify(afterToastClose))
    check('R2f 主动关闭后 store 仍保留（铃铛可查）', afterToastClose.stillStored, JSON.stringify(afterToastClose))

    // 铃铛面板：单条删除 + 批量清除全部。
    await page.evaluate(() => document.querySelector('[data-testid="notification-bell"]').click())
    await sleep(120)
    const bell = await page.evaluate((msg) => {
      const panel = document.querySelector('[data-testid="notification-list"]')
      if (!panel) return { panel: false }
      const row = [...panel.querySelectorAll('[data-testid="notification-row"]')].find((r) => r.textContent.includes(msg))
      const clearAll = panel.querySelector('[data-testid="notification-clear"]')
      const del = row?.querySelector('[data-testid="notification-row-dismiss"]')
      return {
        panel: true,
        clearAllLabel: clearAll?.textContent.trim() || '',
        deleteLabel: del?.textContent.trim() || '',
      }
    }, TAG)
    check('R2g 铃铛面板批量按钮=清除全部', bell.clearAllLabel === '清除全部', JSON.stringify(bell))
    check('R2h 铃铛面板单条按钮=删除', bell.deleteLabel === '删除', JSON.stringify(bell))

    // 单条删除：从 store 移除。
    await page.evaluate((msg) => {
      const row = [...document.querySelectorAll('[data-testid="notification-row"]')].find((r) => r.textContent.includes(msg))
      row.querySelector('[data-testid="notification-row-dismiss"]').click()
    }, TAG)
    await sleep(120)
    const afterDelete = await page.evaluate((msg) => window.__origStore.getState().notifications.some((n) => n.message.includes(msg)), TAG)
    check('R2i 铃铛单条删除从 store 移除', !afterDelete)
    await page.evaluate(() => window.__origStore.getState().clearNotifications())

    // E4：viewer 存在时 setError 不推通知；关 viewer 后同一入口正常。
    const PLAY_TAG = 'BUG1050-E4-播放期错误'
    const OP_TAG = 'BUG1050-E4-操作失败'
    await page.evaluate((a) => {
      const s = window.__origStore.getState()
      s.clearNotifications()
      s.openViewer({ items: [], index: 0 })
      s.setError(a)
    }, PLAY_TAG)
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
  if (process.argv.includes('--teeth')) {
    const ok = teeth()
    console.log(ok ? 'TEETH: OK（7/7 判红）' : 'TEETH: FAIL')
    process.exit(ok ? 0 : 1)
  }
  const src = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)]))
  const checks = staticChecks(src)
  for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const staticOk = checks.every((c) => c.pass)
  const runtimeOk = await runtime()
  const ok = staticOk && runtimeOk
  console.log(`verify_bug1050+1054: ${ok ? 'PASS' : 'FAIL'}（静态 ${checks.filter((c) => c.pass).length}/${checks.length}）`)
  process.exit(ok ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
