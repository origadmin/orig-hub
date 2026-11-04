/**
 * BUG-802 S2：构建号口径收口 —— 契约结论必须是**端点级**，不是两个编译期 hash 并列。
 *
 * 判据（真栈 CDP，零依赖）：
 *   A1 底栏状态面板真实打开（防「打到空气」恒绿）
 *   A2 ★ 契约行 data-ok=true 且 data-missing 为空（端点齐备）
 *   A3 ★ 契约行可见文本是端点级结论，且不含旧文案「界面与引擎不是同一次构建」
 *   A4 ★ 三类标识分开：壳二进制提交 / 引擎二进制提交 / UI 源码（dev = vite 实时源码），
 *        引擎提交与 /health.build 实测值一致
 *   A5 ★ 两个 locale 里旧死 key `about.engineBuildMismatch` 已删；`api/daemon.ts` 含对账真源
 *   B  ★ 真 A/B：CDP 网络层把 `/api/activity` 变成 404，重新打开面板后契约行必须
 *        **直出该端点名**（不是继续说「端点齐备」，也不是抛两个 hash）
 *
 * 牙齿 `--teeth`：把契约行装回旧实现的可观测结果（只有两个 hash 的旧提示、
 * 没有 data-missing、没有三类标识）⇒ A2/A3/A4 必红。
 * 数据安全：只读 UI + 网络拦截（仅本次浏览器会话），不改服务端、不写库。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug802')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')
const OLD_TEXT = '界面与引擎不是同一次构建'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

async function clickSel(page, sel, timeout = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.click()
      return true
    }, sel)
    if (hit) return true
    await delay(250)
  }
  return false
}

async function openPanel(page) {
  const close = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="engine-status-close"]')
    if (!el) return false
    el.click()
    return true
  })
  if (close) await delay(250)
  await clickSel(page, '[data-testid="statusbar-conn"]')
  return (await waitFor(page, '[data-testid="engine-status-contract"]', 20000)) > 0
}

/** 契约探测是 5 个并发 fetch，元素出现 ≠ 结果已到；必须等 data-ok 离开 unknown。 */
async function waitForContract(page, timeout = 12000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const state = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="engine-status-contract"]')
      return el ? el.getAttribute('data-ok') : null
    })
    if (state && state !== 'unknown') return true
    await delay(250)
  }
  return false
}

async function readRows(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="engine-status-contract"]')
    const i = document.querySelector('[data-testid="engine-status-identity"]')
    return {
      contract: c ? {
        ok: c.getAttribute('data-ok'),
        missing: c.getAttribute('data-missing'),
        text: (c.innerText || '').trim(),
      } : null,
      identity: i ? (i.innerText || '').trim() : null,
    }
  })
}

async function main() {
  const browser = await cdp.launch()
  let offFetch = null
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)

    // 引擎 build 真源：先读 /api/config.port（端口可能顺延），再取 /health.build。
    const cfg = await (await fetch('http://127.0.0.1:19786/api/config', {
      signal: AbortSignal.timeout(5000),
    })).json()
    const daemonPort = Number(cfg.port || 19786)
    const h = await (await fetch(`http://127.0.0.1:${daemonPort}/health`, {
      signal: AbortSignal.timeout(5000),
    })).json()

    const opened = await openPanel(page)
    check('A1 底栏状态面板真实打开', opened, `panel=${opened}`)
    const settled = await waitForContract(page)
    check('A1b 契约探测在 12s 内收敛（不把加载中当结论）', settled, `settled=${settled}`)

    if (TEETH) {
      // 装回旧实现的可观测结果：只有两个 hash 的提示、无端点级结论、无三类标识。
      await page.evaluate((oldText) => {
        const c = document.querySelector('[data-testid="engine-status-contract"]')
        if (c) {
          c.removeAttribute('data-missing')
          c.setAttribute('data-ok', 'true')
          c.textContent = `${oldText}（界面 2bfb82bcbbc2 / 引擎 8d9ca64ec2df）`
        }
        const i = document.querySelector('[data-testid="engine-status-identity"]')
        if (i) i.remove()
      }, OLD_TEXT)
    }

    const r = await readRows(page)
    check('A2 ★ 契约行报告端点齐备（data-ok=true / data-missing 为空）',
      !!r.contract && r.contract.ok === 'true' && r.contract.missing === '',
      JSON.stringify(r.contract))
    check('A3 ★ 契约行是端点级结论，且旧「两个 hash」文案消失',
      !!r.contract && r.contract.text.includes('端点齐备') && !r.contract.text.includes(OLD_TEXT),
      r.contract ? r.contract.text : 'null')
    const identityOk = !!r.identity &&
      r.identity.includes('壳二进制提交') &&
      r.identity.includes('引擎二进制提交') &&
      r.identity.includes('UI 源码') &&
      r.identity.includes('vite 实时源码') &&
      (!h.build || r.identity.includes(h.build))
    check('A4 ★ 三类标识分开且引擎提交与 /health.build 一致', identityOk,
      `identity=${JSON.stringify(r.identity)} healthBuild=${h.build}`)

    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json'), 'utf8'))
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json'), 'utf8'))
    const apiSrc = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/api/daemon.ts'), 'utf8')
    check('A5 ★ 旧死 key 双 locale 清除且对账真源在 api/daemon.ts',
      !Object.prototype.hasOwnProperty.call(zh, 'about.engineBuildMismatch') &&
      !Object.prototype.hasOwnProperty.call(en, 'about.engineBuildMismatch') &&
      apiSrc.includes('contractProbe') && apiSrc.includes('/api/media/series'),
      `zh=${'about.engineBuildMismatch' in zh} en=${'about.engineBuildMismatch' in en} probe=${apiSrc.includes('contractProbe')}`)

    await page.screenshot(path.join(SHOTS, TEETH ? '01-contract-teeth.png' : '01-contract.png'))

    if (!TEETH) {
      // 真 A/B：把界面必需端点之一改成 404，契约结论必须直出该端点名。
      await page.conn.send('Fetch.enable', {
        patterns: [{ urlPattern: '*api/activity*', requestStage: 'Request' }],
      }, { sessionId: page.sessionId })
      offFetch = page.conn.on('Fetch.requestPaused', async (p) => {
        if (p.sessionId && p.sessionId !== page.sessionId) return
        try {
          await page.conn.send('Fetch.fulfillRequest', {
            requestId: p.requestId,
            responseCode: 404,
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
            body: Buffer.from('{"error":"bug802 teeth"}', 'utf8').toString('base64'),
          }, { sessionId: page.sessionId })
        } catch (_e) { /* 页面关闭时静默收尾 */ }
      })
      await openPanel(page)
      await waitForContract(page)
      const broken = await readRows(page)
      const named = !!broken.contract &&
        broken.contract.ok === 'false' &&
        (broken.contract.missing || '').includes('/api/activity') &&
        broken.contract.text.includes('/api/activity') &&
        !broken.contract.text.includes(OLD_TEXT)
      check('B ★ 端点 404 时直出端点名 /api/activity（真 A/B，禁恒绿）', named,
        JSON.stringify(broken.contract))
      await page.screenshot(path.join(SHOTS, '02-endpoint-missing.png'))
      if (offFetch) { offFetch(); offFetch = null }
      await page.conn.send('Fetch.disable', {}, { sessionId: page.sessionId }).catch(() => {})
    }
  } finally {
    if (offFetch) offFetch()
    await browser.close()
  }
  console.log(`\nSUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(2) })
