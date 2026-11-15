'use strict'

/**
 * verify_share_open.cjs — BUG-1023 共享地址「打开是空白」+ BUG-1024 入站未放行 验收。
 *
 * 起因（用户报障）：
 *   1. 局域网共享「目标地址无法访问」——不是网络不通，是**那个地址根本没有页面**：
 *      未带令牌的 `GET /s/browse` 返回 `401` + `content-length: 0`，浏览器只会显示
 *      「当前无法使用此页面 / HTTP ERROR 401」，没有任何验证窗口。
 *   2. 启用后其他设备仍连不上：端口开在网卡上，但 Windows 防火墙没有该端口的入站
 *      放行规则时，TCP 都握不上手。
 *
 * 四段，缺一不算通过：
 *   A. HTTP 契约：`/s/` 是 HTML 页面（含令牌表单）；浏览器式访问 `/s/browse` 302 到
 *      `/s/`；接口式访问（Accept: application/json）无令牌仍 401 —— 两条路都不许空白。
 *   B. 邀请链接：`POST /api/share/invite` 回 `/s/?token=<32 位>`，并能直接打开条目列表。
 *   C. CDP 真实渲染 + 截图 + **反向变异**：无令牌看到表单；带令牌看到列表；
 *      换错令牌必须退回表单并提示（证明令牌真在把关，不是恒定展示）。
 *   D. 入站放行读数：`status.firewall` 存在且取值受控；设置·共享区块渲染
 *      `share-settings-firewall` 与 `share-settings-copy-invite`。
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
  const lan = st.lan_url
  const local = st.local_url
  check('status 暴露 lan_url / local_url', typeof lan === 'string' && typeof local === 'string', `${lan} | ${local}`)
  check('地址指向页面 /s/，不是 JSON 接口 /s/browse', lan.endsWith('/s/') && !lan.includes('/s/browse'), lan)

  const pageNoToken = await getHtml(lan)
  check('无令牌打开地址 = 200 HTML（不再是空白 401）',
    pageNoToken.status === 200 && pageNoToken.type.includes('text/html'), `status=${pageNoToken.status} type=${pageNoToken.type}`)
  check('页面自带令牌输入框（验证窗口存在）',
    pageNoToken.body.includes('id="gate-form"') && pageNoToken.body.includes('id="token-input"'))

  const browseHtml = await getHtml(`${lan}browse?token=zzz`)
  check('浏览器式 /s/browse → 302 到页面（旧链接不会变成一屏 JSON/空白）',
    browseHtml.status === 302 && browseHtml.location.includes('/s/?token='), `status=${browseHtml.status} loc=${browseHtml.location}`)

  const browseJson = await fetch(`${lan}browse`, { headers: { Accept: 'application/json' } })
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

  const list = await (await fetch(`${st.lan_url}browse?token=${token}`, { headers: { Accept: 'application/json' } })).json()
  check('带令牌可取到条目列表（entries 数组）', Array.isArray(list?.entries), `entries=${list?.entries?.length}`)
  return { url, token, entries: list?.entries || [] }
}

// ---------------------------------------------------------------- C. CDP 真实渲染
async function checkBrowser(st, invite) {
  console.log('\n[C] 真实浏览器渲染 + 反向变异')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    // 1) 无令牌：必须有画面、有表单。
    await page.goto(st.lan_url, { waitForRoot: false, settleMs: 600 })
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

    // 2) 带令牌：直接进列表。
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1200 })
    const listed = await page.evaluate(() => ({
      rows: document.querySelectorAll('#entries li').length,
      gateHidden: document.getElementById('gate').hidden,
      meta: (document.getElementById('meta-count').textContent || '').trim(),
      empty: !document.getElementById('empty').hidden,
    }))
    check('带令牌进入列表（门禁隐藏）', listed.gateHidden && (listed.rows > 0 || listed.empty), JSON.stringify(listed))
    check('列表条数与接口一致', listed.empty || listed.rows === invite.entries.length,
      `rows=${listed.rows} api=${invite.entries.length}`)
    await page.screenshot(path.join(SHOTS, 'share_open_list.png'))

    // 3) 反向变异：把令牌换成错的 —— 必须退回表单，说明令牌真的在把关。
    const bad = st.lan_url + '?token=deadbeefdeadbeefdeadbeefdeadbeef'
    await page.goto(bad, { waitForRoot: false, settleMs: 1500 })
    const afterBad = await page.evaluate(() => ({
      gateVisible: !document.getElementById('gate').hidden,
      listHidden: document.getElementById('list').hidden,
      errVisible: !document.getElementById('gate-error').hidden,
      rows: document.querySelectorAll('#entries li').length,
    }))
    check('错误令牌被挡回表单（不是恒定展示列表）',
      afterBad.gateVisible && afterBad.listHidden && afterBad.rows === 0, JSON.stringify(afterBad))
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
      }
    })
    check('设置区块出现入站状态行（可见）', ui.firewallRow && ui.visible, JSON.stringify(ui))
    check('入站状态行给出人话结论', ui.text.length > 0, ui.text)
    check('设置区块出现「复制访问链接」按钮', ui.inviteBtn === true)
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
