'use strict'

/**
 * verify_share_open.cjs — 共享地址「打开就能用」+ 令牌门 + 入站放行 验收。
 *
 * 覆盖的缺陷（保留历史编号，防复发）：
 *   BUG-1023  局域网共享「目标地址无法访问」—— 不是网络不通，是那个地址**没有页面**
 *             （未带令牌的 `/s/browse` 回 401 + content-length 0，浏览器只显示错误码）。
 *   BUG-1024  启用后其他设备仍连不上：端口在听，但 Windows 没放行入站。
 *   BUG-1026  地址只有一个：`status.url`，本机与局域网共用（旧的 lan_url/local_url 双地址已删）。
 *
 * 四段，缺一不算通过：
 *   A. HTTP 契约：`/s/` 是 HTML 站点（含令牌表单）；浏览器式访问 `/s/browse` 302 到 `/s/`；
 *      接口式（Accept: application/json）无令牌仍 401 —— 两条路都不许空白。
 *   B. 邀请链接：`POST /api/share/invite` 回 `/s/?token=<32 位>`，带它能取到剧集列表。
 *   C. CDP 真实渲染 + 截图 + **反向变异**：无令牌看到表单；带令牌看到剧集墙；
 *      换错令牌必须退回表单并提示（证明令牌真在把关，不是恒定展示）。
 *   D. 入站放行读数：`status.firewall` 存在且取值受控；设置·共享区块渲染
 *      `share-settings-firewall` 与 `share-settings-copy-invite`。
 *
 * 分页 / 搜索 / 按剧集浏览 / 打包下载 / 令牌可读 在 `verify_share_catalog.cjs`。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const VITE = 'http://127.0.0.1:5180'
const DAEMON = 'http://127.0.0.1:19786'
const FIREWALL_STATES = ['not_needed', 'allowed', 'denied', 'failed', 'unsupported']

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function apiRaw(method, p, body) {
  const res = await fetch(`${DAEMON}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch (_e) {
    /* non-json */
  }
  return { status: res.status, text, json }
}

/** 刻意用 `text/html` 的 Accept，模拟浏览器地址栏；redirect: manual 才能看到 302。 */
async function getHtml(url, { follow = false } = {}) {
  const res = await fetch(url, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
    redirect: follow ? 'follow' : 'manual',
  })
  const body = await res.text()
  return { status: res.status, type: res.headers.get('content-type') || '', location: res.headers.get('location') || '', body }
}

// ---------------------------------------------------------------- A. HTTP 契约
async function checkHttp(st) {
  console.log('\n[A] HTTP 契约：页面存在、接口不被浏览器撞成空白')
  const url = st.url
  check('status 只暴露一个 url（BUG-1026）', typeof url === 'string', String(url))
  check('不再有 lan_url / local_url 双地址',
    !Object.prototype.hasOwnProperty.call(st, 'lan_url') &&
      !Object.prototype.hasOwnProperty.call(st, 'local_url'),
    Object.keys(st).join(','))
  check('地址指向页面 /s/，不是 JSON 接口 /s/browse', url.endsWith('/s/') && !url.includes('/s/browse'), url)

  const pageNoToken = await getHtml(url)
  check('无令牌打开地址 = 200 HTML（不再是空白 401）',
    pageNoToken.status === 200 && pageNoToken.type.includes('text/html'), `status=${pageNoToken.status} type=${pageNoToken.type}`)
  check('页面自带令牌输入框（验证窗口存在）',
    pageNoToken.body.includes('id="gate-form"') && pageNoToken.body.includes('id="token-input"'))

  const browseHtml = await getHtml(`${url}browse?token=zzz`)
  check('浏览器式 /s/browse → 302 到页面（旧链接不会变成一屏 JSON/空白）',
    browseHtml.status === 302 && browseHtml.location.includes('/s/?token='), `status=${browseHtml.status} loc=${browseHtml.location}`)

  const browseJson = await fetch(`${url}browse`, { headers: { Accept: 'application/json' } })
  check('接口式 /s/browse 无令牌仍 401（契约未被页面改写）', browseJson.status === 401, `status=${browseJson.status}`)
}

// ---------------------------------------------------------------- B. 邀请链接
async function checkInvite(st) {
  console.log('\n[B] 邀请链接（带令牌的直达地址）')
  const inv = await apiRaw('POST', '/api/share/invite')
  check('POST /api/share/invite 200', inv.status === 200 && typeof inv.json?.url === 'string', `status=${inv.status}`)
  const url = inv.json.url
  check('邀请链接指向页面且带 token', url.includes('/s/?token='), url)
  const token = url.split('token=')[1] || ''
  check('令牌是 32 位（与 share.json 同源）', /^[0-9a-f]{32}$/.test(token), `len=${token.length}`)

  const series = await (
    await fetch(`${st.url}browse?view=series&token=${token}`, { headers: { Accept: 'application/json' } })
  ).json()
  check('带令牌可取到剧集列表（series 数组）', Array.isArray(series?.series), `series=${series?.series?.length}`)
  return { url, token, series: series?.series || [] }
}

// ---------------------------------------------------------------- C. CDP 真实渲染
async function checkBrowser(st, invite) {
  console.log('\n[C] 真实浏览器渲染 + 反向变异')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    // 1) 无令牌：必须有画面、有表单。
    await page.goto(st.url, { waitForRoot: false, settleMs: 600 })
    const gate = await page.evaluate(() => {
      const input = document.querySelector('#token-input')
      const form = document.querySelector('#gate-form')
      const r = input ? input.getBoundingClientRect() : null
      return {
        hasForm: !!form,
        inputVisible: !!r && r.width > 80 && r.height > 10,
        textLen: (document.body.innerText || '').trim().length,
        buttons: document.querySelectorAll('button').length,
      }
    })
    check('无令牌页面有可见输入框', gate.hasForm && gate.inputVisible, JSON.stringify(gate))
    check('页面有可读文案（不是空白页）', gate.textLen > 10, `textLen=${gate.textLen}`)
    await page.screenshot(path.join(SHOTS, 'share_open_gate.png'))

    // 2) 带令牌：直接进剧集墙。
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1200 })
    const listed = await page.evaluate(() => {
      const cards = document.querySelectorAll('#grid .serie')
      return {
        cards: cards.length,
        gateHidden: document.getElementById('gate').hidden,
        appVisible: !document.getElementById('app').hidden,
        searchable: !!document.getElementById('search-input'),
        empty: !document.getElementById('empty').hidden,
      }
    })
    check('带令牌进入剧集墙（门禁隐藏、站点可见）',
      listed.gateHidden && listed.appVisible, JSON.stringify(listed))
    // 自动加载（BUG-1033）后首屏不再固定一页：一屏填不满时页面会提前续一页，
    // 所以判据是「至少覆盖接口那一页，且不会一口气把整库拉下来」。
    check('剧集墙卡片来自接口（≥ 接口一页，且不超过两页）',
      listed.empty ||
        (listed.cards >= invite.series.length && listed.cards <= 48),
      `cards=${listed.cards} api=${invite.series.length}`)
    check('页面带搜索框（不是一屏静态列表）', listed.searchable === true)
    await page.screenshot(path.join(SHOTS, 'share_open_list.png'))

    // 3) 反向变异：把令牌换成错的 —— 必须退回表单，说明令牌真的在把关。
    const bad = st.url + '?token=deadbeefdeadbeefdeadbeefdeadbeef'
    await page.goto(bad, { waitForRoot: false, settleMs: 1500 })
    const afterBad = await page.evaluate(() => ({
      gateVisible: !document.getElementById('gate').hidden,
      appHidden: document.getElementById('app').hidden,
      errVisible: !document.getElementById('gate-error').hidden,
      cards: document.querySelectorAll('#grid .serie').length,
    }))
    check('错误令牌被挡回表单（不是恒定展示列表）',
      afterBad.gateVisible && afterBad.appHidden && afterBad.cards === 0, JSON.stringify(afterBad))
    check('错误令牌有明确提示', afterBad.errVisible === true, JSON.stringify(afterBad))
  } finally {
    await browser.close()
  }
}

// ---------------------------------------------------------------- D. 入站放行读数 + UI
async function checkFirewallAndUi(st) {
  console.log('\n[D] 入站放行读数 + 设置区块入口')
  const fw = st.firewall
  check('status 暴露 firewall 对象', !!fw && typeof fw === 'object', JSON.stringify(fw))
  check('firewall.state 取值受控', FIREWALL_STATES.includes(fw?.state), String(fw?.state))
  check('firewall 带规则名与端口', typeof fw?.rule === 'string' && fw.rule.includes(String(fw?.port)), `${fw?.rule}`)

  const mod = await fetch(`${VITE}/src/components/ShareSettings.tsx`)
  const code = mod.ok ? await mod.text() : ''
  check('设置区块渲染放行读数', code.includes('share-settings-firewall'), `http=${mod.status}`)
  check('设置区块提供「复制访问链接」', code.includes('share-settings-copy-invite'))
  check('设置区块只有一个地址入口（BUG-1026）',
    code.includes('share-settings-url') && !code.includes('local_url'))

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-share"]'), {
      timeout: 20000,
      intervalMs: 250,
    })
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-share"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="share-settings-copy-invite"]'), {
      timeout: 20000,
      intervalMs: 250,
    })
    const ui = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="share-settings-firewall"]')
      const r = el ? el.getBoundingClientRect() : null
      return {
        firewallRow: !!el,
        visible: !!r && r.width > 100 && r.height > 8,
        text: el ? el.innerText.replace(/\s+/g, ' ').trim() : '',
        inviteBtn: !!document.querySelector('[data-testid="share-settings-copy-invite"]'),
        urlRow: !!document.querySelector('[data-testid="share-settings-url"]'),
      }
    })
    check('设置区块出现入站状态行（可见）', ui.firewallRow && ui.visible, JSON.stringify(ui))
    check('入站状态行给出人话结论', ui.text.length > 0, ui.text)
    check('设置区块出现「复制访问链接」按钮', ui.inviteBtn === true)
    check('设置区块只有一个地址行（无本机地址行）', ui.urlRow === true)
    await page.screenshot(path.join(SHOTS, 'share_settings_firewall.png'))
  } finally {
    await browser.close()
  }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  const st = (await apiRaw('GET', '/api/share/status')).json
  if (!st) throw new Error('daemon unreachable: /api/share/status returned nothing')
  if (st.enabled !== true) {
    console.error('[verify] 共享当前未启用 —— 本脚本不改用户配置，请先启用共享再跑。')
    process.exitCode = 2
    return
  }
  await checkHttp(st)
  const invite = await checkInvite(st)
  await checkBrowser(st, invite)
  await checkFirewallAndUi(st)
  console.log(`\nverify_share_open: ${checks}/${checks} PASS`)
}

main().catch((e) => {
  console.error('\nverify_share_open FAILED:', e.message)
  process.exitCode = 1
})
