'use strict'

/**
 * verify_share_dialog_panel.cjs — BUG-1022 共享确认弹层「面板边界」+ BUG-1016 回环可达 验收。
 *
 * 起因（用户报障）：重置令牌的确认弹层**没有弹窗窗口**，界面上是三块互不相连的
 * 悬浮物（标题/正文卡 + 取消 + 重置令牌），按钮透明悬在页面背景上。
 * 根因：`DialogShell` 的 `footer` 插槽渲染在面板 div 的**兄弟位置**，调用方把
 * 面板 chrome 放在 children 里 ⇒ 动作区落在面板外。该插槽已删除。
 *
 * 三段，缺一不算通过：
 *   A. vite 实际服务的模块码：确认层含面板 testid；DialogShell 已无 footer 插槽。
 *   B. CDP 真实渲染 + 截图 + **反向变异验牙**：面板不透明、标题与两个按钮都在
 *      同一面板矩形内；把取消按钮强行挪出面板后同一测量必须判定为「在外」。
 *   C. HTTP 契约（BUG-1026 单地址）：`status` 只暴露唯一 `url`，`lan_url`/`local_url`
 *      两个键必须**不存在**；启用后该地址的**页面**返回 200（不是空白 401，BUG-1023），
 *      同一地址下的 JSON 接口无令牌仍 401（鉴权网关在工作）；只绑选定网卡，
 *      回环端口不再监听（单一监听 socket）；停用后地址归 null 且端口释放。
 */

const fs = require('fs')
const net = require('net')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const VITE = 'http://127.0.0.1:5180'
const DAEMON = 'http://127.0.0.1:19786'
const PROBE_PORT = 18099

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
  try { json = text ? JSON.parse(text) : null } catch (_e) { /* non-json */ }
  return { status: res.status, text, json }
}

// ---------------------------------------------------------------- A. 模块码
async function checkModules() {
  console.log('\n[A] vite 服务模块码')
  const dialog = await fetch(`${VITE}/src/domains/share/ShareConfirmDialog.tsx`)
  const dCode = dialog.ok ? await dialog.text() : ''
  check('确认层含面板锚点 share-confirm-panel', dCode.includes('share-confirm-panel'), `http=${dialog.status}`)

  const shell = await fetch(`${VITE}/src/components/ui/dialog.tsx`)
  const sCode = shell.ok ? await shell.text() : ''
  check('DialogShell 已删除 footer 插槽（无面板外落点）',
    shell.ok && !sCode.includes('footerClassName') && !/\bfooter\??:/.test(sCode),
    `http=${shell.status}`)
}

// ---------------------------------------------------------------- B. CDP
const MEASURE = () => {
  const overlay = document.querySelector('[data-testid="share-confirm"]')
  const panel = document.querySelector('[data-testid="share-confirm-panel"]')
  const cancel = document.querySelector('[data-testid="share-confirm-cancel"]')
  const accept = document.querySelector('[data-testid="share-confirm-accept"]')
  if (!overlay || !panel || !cancel || !accept) {
    return { missing: true }
  }
  const alpha = (color) => {
    const m = String(color).match(/rgba?\(([^)]+)\)/)
    if (!m) return 1
    const p = m[1].split(',').map((s) => parseFloat(s))
    return p.length === 4 ? p[3] : 1
  }
  const pr = panel.getBoundingClientRect()
  const inside = (r) =>
    r.left >= pr.left - 1 && r.right <= pr.right + 1 &&
    r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1
  const cs = (el) => getComputedStyle(el)
  const cr = cancel.getBoundingClientRect()
  const ar = accept.getBoundingClientRect()
  const title = panel.querySelector('h2')
  const tr = title ? title.getBoundingClientRect() : null
  return {
    missing: false,
    overlayAlpha: alpha(cs(overlay).backgroundColor),
    panel: {
      w: Math.round(pr.width),
      h: Math.round(pr.height),
      bgAlpha: alpha(cs(panel).backgroundColor),
      radius: cs(panel).borderTopLeftRadius,
      borderWidth: parseFloat(cs(panel).borderTopWidth),
      shadow: cs(panel).boxShadow,
    },
    cancel: {
      inside: inside(cr), w: Math.round(cr.width), h: Math.round(cr.height),
      bgAlpha: alpha(cs(cancel).backgroundColor),
      borderWidth: parseFloat(cs(cancel).borderTopWidth),
      color: cs(cancel).color,
    },
    accept: { inside: inside(ar), w: Math.round(ar.width), h: Math.round(ar.height), bgAlpha: alpha(cs(accept).backgroundColor) },
    titleInside: tr ? inside(tr) : false,
  }
}

async function openConfirm(page) {
  await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="settings-tab-share"]'),
    { timeout: 20000, intervalMs: 250 },
  )
  await page.evaluate(() => document.querySelector('[data-testid="settings-tab-share"]')?.click())
  // 按钮存在 ≠ 可用：`disabled={busy || !status}`，状态未读回时点了也是空操作。
  await page.waitForFunction(
    () => {
      const b = document.querySelector('[data-testid="share-settings-rotate"]')
      return !!b && !b.disabled
    },
    { timeout: 20000, intervalMs: 200 },
  )
  // 允许一次重试：首次点击可能落在 React 提交前的窗口里。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.evaluate(() => document.querySelector('[data-testid="share-settings-rotate"]')?.click())
    const opened = await page
      .waitForFunction(
        () => !!document.querySelector('[data-testid="share-confirm-panel"]'),
        { timeout: 5000, intervalMs: 200 },
      )
      .then(() => true)
      .catch(() => false)
    if (opened) return
  }
  throw new Error('ASSERT_FAILED: 确认弹层未能打开')
}

async function checkDialog(browser) {
  console.log('\n[B] CDP 真实渲染 + 截图 + 反向变异')
  const page = await browser.newPage()
  await openConfirm(page)

  const m = await page.evaluate(MEASURE)
  check('弹层节点齐全（overlay / 面板 / 两个按钮）', m.missing === false, JSON.stringify(m).slice(0, 120))
  check('遮罩有遮罩效果（alpha ≥ 0.4）', m.overlayAlpha >= 0.4, `alpha=${m.overlayAlpha}`)
  check('弹窗有窗口：面板背景不透明（alpha ≥ 0.95）', m.panel.bgAlpha >= 0.95, `bgAlpha=${m.panel.bgAlpha}`)
  check('弹窗有窗口：面板有边框与圆角', m.panel.borderWidth >= 1 && parseFloat(m.panel.radius) >= 6,
    `border=${m.panel.borderWidth} radius=${m.panel.radius}`)
  check('面板尺寸像个弹窗（宽 ≥ 260，高 ≥ 120）', m.panel.w >= 260 && m.panel.h >= 120,
    `${m.panel.w}x${m.panel.h}`)
  check('标题在面板内', m.titleInside === true)
  check('取消按钮在面板内（不是悬空个体）', m.cancel.inside === true, JSON.stringify(m.cancel))
  check('确认按钮在面板内（不是悬空个体）', m.accept.inside === true, JSON.stringify(m.accept))
  check('取消按钮可见：有边框', m.cancel.borderWidth >= 1, `border=${m.cancel.borderWidth} color=${m.cancel.color}`)
  check('确认按钮可见：有实心底色', m.accept.bgAlpha >= 0.9, `bgAlpha=${m.accept.bgAlpha}`)
  const dy = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="share-confirm-cancel"]').getBoundingClientRect()
    const a = document.querySelector('[data-testid="share-confirm-accept"]').getBoundingClientRect()
    return Math.round(Math.abs((c.top + c.height / 2) - (a.top + a.height / 2)))
  })
  check('两个按钮同排（垂直中心差 ≤ 4px）', dy <= 4, `dy=${dy}`)

  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'share_confirm_panel.png')
  await page.screenshot(shot)
  check('真实截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000, shot)

  // 反向变异：把取消按钮强行挪到遮罩下（= 面板外），同一测量必须判「在外」。
  // 若测量恒真，这里会静默通过 —— 那说明断言没有牙。
  await page.evaluate(() => {
    const overlay = document.querySelector('[data-testid="share-confirm"]')
    const cancel = document.querySelector('[data-testid="share-confirm-cancel"]')
    if (overlay && cancel) overlay.appendChild(cancel)
  })
  const mutated = await page.evaluate(MEASURE)
  check('变异后取消按钮被判为「面板外」（断言有牙）', mutated.cancel.inside === false)
}

// ---------------------------------------------------------------- C. HTTP 契约
/**
 * 监听判据用**新 TCP 连接**，不用 fetch：fetch（undici）会复用连接池里的旧
 * socket，「端口已关闭」也会被旧连接答上来 —— BUG-1022 首轮就是被这个假绿蒙住，
 * 反而把真关掉的端口判成还在监听。
 */
function tcpOpen(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(v)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.once('timeout', () => done(false))
  })
}

async function waitClosed(host, port, budgetMs = 4000) {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (!(await tcpOpen(host, port, 800))) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

async function httpStatus(url) {
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 3000)
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'manual',
      headers: { connection: 'close' },
    })
    clearTimeout(timer)
    return res.status
  } catch (_e) {
    return 0
  }
}

async function checkHttp() {
  console.log('')
  console.log('[C] HTTP 契约（单地址 + 只绑选定网卡）')
  const st = await apiRaw('GET', '/api/share/status')
  check('GET /api/share/status 200', st.status === 200, `status=${st.status}`)
  check('status 暴露唯一 url 字段（键存在，未启用为 null）',
    st.json && Object.prototype.hasOwnProperty.call(st.json, 'url'),
    JSON.stringify(Object.keys(st.json || {})))
  check('双地址 legacy 键已彻底消失（lan_url / local_url）',
    st.json && !Object.prototype.hasOwnProperty.call(st.json, 'lan_url')
      && !Object.prototype.hasOwnProperty.call(st.json, 'local_url'),
    JSON.stringify(Object.keys(st.json || {})))

  // 目标配置：已启用就沿用用户自己的 ip/port，未启用则临时用主网卡 + 探针端口。
  let ip = st.json?.listener?.ip
  let port = st.json?.listener?.port
  const wasEnabled = st.json?.enabled === true
  if (!wasEnabled) {
    const ifaces = await apiRaw('GET', '/api/interfaces')
    ip = ifaces.json?.primary?.ip
    port = PROBE_PORT
    check('取到主网卡 IPv4', typeof ip === 'string' && ip.length > 0, String(ip))
  }
  const isLoopback = ip === '127.0.0.1' || ip === '::1'

  try {
    const on = await apiRaw('PUT', '/api/share/config', {
      enabled: true, bind_interface: ip, port,
    })
    check('启用成功（200）', on.status === 200 && on.json?.enabled === true,
      `status=${on.status} body=${on.text.slice(0, 200)}`)
    check('启用后唯一 url 指向选定网卡 IP',
      typeof on.json?.url === 'string' && on.json.url.includes(ip), String(on.json?.url))
    check('启用后 url 不再含 127.0.0.1（没有第二个回环地址）',
      typeof on.json?.url === 'string' && !on.json.url.includes('127.0.0.1'), String(on.json?.url))

    // 双重判据：页面可达（200 HTML）+ 鉴权网关在工作（JSON 接口 401）
    //             + TCP 新连接（socket 真在监听）。
    // 注意：`/s/` 是**公开的访客页面**（登录页必须公开），所以对它只能断言「有画面」；
    // 「令牌在把关」由 `/s/browse` 的 401 证明（BUG-1023 把地址从接口改成了页面）。
    check('启用后页面 200（不是空白 401）', (await httpStatus(on.json.url)) === 200)
    check('启用后 JSON 接口 401（鉴权网关在工作）',
      (await httpStatus(on.json.url + 'browse')) === 401)
    check('启用后选定网卡 TCP 可连', await tcpOpen(ip, port))
    // 单一监听 socket：绑的是具体网卡 IP，回环上不该再有一个门。
    if (!isLoopback) {
      check('启用后回环端口无监听（只绑了选定网卡，没多开一门）',
        !(await tcpOpen('127.0.0.1', port)))
    }

    const off = await apiRaw('PUT', '/api/share/config', {
      enabled: false, bind_interface: ip, port,
    })
    check('停用成功', off.status === 200 && off.json?.enabled === false, `status=${off.status}`)
    check('停用后 url 归 null', off.json?.url === null, String(off.json?.url))
    check('停用后选定网卡不再监听', await waitClosed(ip, port))
    check('停用后回环仍无监听', !(await tcpOpen('127.0.0.1', port)))
  } finally {
    // 无论断言成败都复原到「进入脚本时的状态」，绝不把用户的共享留在半开半关。
    if (wasEnabled) {
      const back = await apiRaw('PUT', '/api/share/config', {
        enabled: true, bind_interface: ip, port,
      })
      check('复原启用成功', back.status === 200 && back.json?.enabled === true, `status=${back.status}`)
    } else {
      const back = await apiRaw('PUT', '/api/share/config', {
        enabled: false, bind_interface: ip, port,
      })
      check('复原为停用', back.status === 200 && back.json?.enabled === false, `status=${back.status}`)
    }
  }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  await checkModules()
  const browser = await cdp.launch({ headless: true })
  try {
    await checkDialog(browser)
  } finally {
    await browser.close()
  }
  await checkHttp()
  fs.writeFileSync(
    path.join(SHOTS, 'share_dialog_panel_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
  )
  console.log(`\n[verify] PASS — 面板边界 + 单地址可达 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
