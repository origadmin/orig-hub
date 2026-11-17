'use strict'
/**
 * BUG-1045 B + BUG-1046 验收（daemon 去 UI + WEB 前端独立静态站点 + 只读无下载）。
 *
 * 三层判据：
 *  S 静态契约：daemon 无 include_str!/share_page.html；nginx.conf 同源反代 /s 与 /api；
 *             guest.html 多入口 + guest.tsx 存在；vite 配置 rollupOptions.input 含 guest；
 *             只读面只有 browse/raw 两个 API、8 位令牌、UI 零下载入口（BUG-1046）。
 *  H 真栈 HTTP：只读面三个 API 在、令牌契约不变、带令牌访问旧 zip 路径必须 404。
 *  C CDP 渲染：起一个同源反代（模拟 nginx：静态 dist + /s/* 反代只读面），CDP 打开
 *             guest.html 真实渲染，断言分类/计数/追加/就地浮层；反向证伪：无 token ⇒ 令牌框，
 *             错误格式 ⇒ 就地错误，页面零下载锚点。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1045_DAEMON || 'http://127.0.0.1:19786'
const DIST = path.join(ROOT, 'tauri-shell', 'dist')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1045')
fs.mkdirSync(SHOTS, { recursive: true })

let pass = 0, fail = 0
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? ' ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const onlyTwoApis = (s) => ['/s/browse', '/s/items/:id/raw'].every((a) => s.includes(a)) && !/\.route\("\/s\/series\/:id\/zip"/.test(s)
const noDownloads = (g) => !['guest-series-zip', 'guest-item-download', 'guest-viewer-download', 'zipUrl'].some((s) => g.includes(s))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' }

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let b = ''; res.on('data', (c) => b += c); res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(b) }) } catch (e) { resolve({ status: res.statusCode, raw: b }) }
      })
    })
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('timeout')))
  })
}

function staticGates() {
  const share = read('download-engine/crates/orig-daemon/src/share.rs')
  ok('S1 daemon 无 HTML 内嵌常量', !share.includes('include_str!("share_page' + '.html")'))
  ok('S2 daemon 无 /s HTML 路由', !share.includes('.route("/s",') && !share.includes('.route("/s/",'))
  ok('S3 只读两 API 在、zip 已删', onlyTwoApis(share))
  ok('S3b zip_stream 模块已删', !fs.existsSync(path.join(ROOT, 'download-engine/crates/orig-daemon/src/zip_stream.rs')))
  ok('S3c 8 字符令牌生成 + 掩码只露末 2 位', /const ALPHABET: &\[u8; 62\]/.test(share) && share.includes('take(2)') && !share.includes('take(4)'))
  ok('S4 share_auth 仍包外层', share.includes('middleware::from_fn_with_state') && share.includes('share_auth'))
  ok('S5 share_page.html 已删', !fs.existsSync(path.join(ROOT, 'download-engine/crates/orig-daemon/src/share_page.html')))
  const nginx = read('tauri-shell/nginx.conf')
  ok('S6 nginx /s/ → guest.html', /location = \/s\/\s*\{[^}]*guest\.html/s.test(nginx))
  ok('S7 nginx /s/browse 反代只读面', /location \/s\/browse\s*\{[^}]*proxy_pass/s.test(nginx))
  ok('S8 nginx /api 反代主 daemon', /location \/api\/\s*\{[^}]*proxy_pass/s.test(nginx))
  ok('S9 guest.html 多入口', /guest:\s*resolve\([^)]*guest\.html/.test(read('tauri-shell/vite.config.ts')))
  const g = read('tauri-shell/src/guest.tsx')
  ok('S10 guest.tsx 读 token + 拉 browse + 追加', g.includes('captureToken') && g.includes('browse(') && g.includes('guest-sentinel') && g.includes('reqSeq'))
  ok('S10b 页面零下载锚点（BUG-1046）', noDownloads(g))
  ok('S10c 令牌门原版形态 + 8 位限制', g.includes('guest-token-error') && g.includes('maxLength={8}') && g.includes('请输入访问令牌') && g.includes('只读浏览'))
  ok('S10d nginx 无 zip 反代', !read('tauri-shell/nginx.conf').includes('/zip$'))
  ok('S11 dist 含 guest.html', fs.existsSync(path.join(DIST, 'guest.html')))
}

async function httpGates() {
  try {
    const st = await httpJson(`${DAEMON}/api/share/status`)
    ok('H1 share status 可读', st.status === 200 && st.body && typeof st.body.enabled === 'boolean', `enabled=${st.body && st.body.enabled}`)
    const listener = st.body && st.body.listener
    if (!listener) { ok('H2 只读面在监听', false, 'no listener'); return null }
    const base = `http://${listener.ip}:${listener.port}`
    const tk = await httpJson(`${DAEMON}/api/share/token`)
    ok('H2 令牌可读', tk.status === 200 && !!tk.body.token)
    ok('H2b 令牌是 8 位字母数字（BUG-1046）', /^[A-Za-z0-9]{8}$/.test(tk.body.token || ''), `len=${(tk.body.token || '').length}`)
    const browse = await httpJson(`${base}/s/browse?view=series&page=1&page_size=2&token=${encodeURIComponent(tk.body.token)}`)
    ok('H3 /s/browse 分页', browse.status === 200 && browse.body && Array.isArray(browse.body.series) && browse.body.counts, `total=${browse.body && browse.body.total}`)
    const noauth = await httpJson(`${base}/s/browse?view=series`)
    ok('H4 无令牌 401（契约不变）', noauth.status === 401)
    // H5：daemon UI-free 运行态证据 —— 带令牌访问旧 HTML 路由必须 404（无令牌先 401 是
    // share_auth 外层设计，不泄露路由存在性；带令牌才到 router 层证明 HTML 路由已删）。
    const oldPage = await httpJson(`${base}/s/?token=${encodeURIComponent(tk.body.token)}`)
    ok('H5 带令牌 /s/ 返回 404（HTML 路由已删）', oldPage.status === 404, `status=${oldPage.status}`)
    // BUG-1046：带令牌访问旧 zip 路径必须 404 —— 下载端点真的从 router 移除。
    const zip = await httpJson(`${base}/s/series/1/zip?token=${encodeURIComponent(tk.body.token)}`)
    ok('H6 带令牌 /s/series/:id/zip 返回 404（下载端点已删）', zip.status === 404, `status=${zip.status}`)
    return { base, token: tk.body.token }
  } catch (e) {
    ok('H1-H4 真栈 HTTP', false, String(e.message || e))
    return null
  }
}

/** 起同源反代：静态 dist + /s/* 反代只读面（模拟 nginx，规避 CORS）。 */
function startSameOriginProxy(readonlyBase) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost')
    if (u.pathname.startsWith('/s/')) {
      const target = new URL(readonlyBase)
      const opts = {
        hostname: target.hostname, port: target.port,
        path: req.url, method: req.method,
        headers: { ...req.headers, host: target.host },
      }
      const p = http.request(opts, (up) => {
        res.writeHead(up.statusCode, up.headers)
        up.pipe(res)
      })
      p.on('error', (e) => { res.writeHead(502); res.end(String(e.message)) })
      req.pipe(p)
      return
    }
    let file = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\//, '')
    if (!file.includes('.')) file = 'index.html'
    const fp = path.join(DIST, file)
    if (!fp.startsWith(DIST) || !fs.existsSync(fp)) { res.writeHead(404); res.end('not found'); return }
    const ext = path.extname(fp)
    res.writeHead(200, { 'Content-Type': (MIME[ext] || 'application/octet-stream') + (ext === '.html' ? '; charset=utf-8' : '') })
    fs.createReadStream(fp).pipe(res)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })))
}

async function cdpGates(share) {
  if (!share) { ok('C 跳过（无真栈）', false); return }
  const proxy = await startSameOriginProxy(share.base)
  const UI = `http://127.0.0.1:${proxy.port}/guest.html`
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('orighub-share-token', ${JSON.stringify(share.token)});`,
    }, { sessionId: page.sessionId })
    await page.goto(UI, { timeout: 60000, waitForRoot: false, settleMs: 3000 })

    const rendered = await page.evaluate(() => ({
      tokenInput: !!document.querySelector('[data-testid="guest-token-input"]'),
      cats: document.querySelectorAll('[data-testid^="guest-cat-"]').length,
      cards: document.querySelectorAll('[data-testid="guest-series-card"]').length,
      loadState: (document.querySelector('[data-testid="guest-load-state"]') || {}).textContent || '',
      err: (document.querySelector('[data-testid="guest-error"]') || {}).textContent || '',
      downloads: document.querySelectorAll('[data-testid$="-download"], [data-testid="guest-series-zip"]').length,
    }))
    ok('C1 无令牌输入框（已注入）', !rendered.tokenInput)
    ok('C2 五个分类渲染', rendered.cats === 5, `cats=${rendered.cats}`)
    ok('C3 列表有卡片（真解码前的结构）', rendered.cards > 0, `cards=${rendered.cards} err=${rendered.err}`)
    ok('C4 读数已加载/共', /已加载\s*\d+\s*\/\s*共\s*\d+/.test(rendered.loadState), rendered.loadState.slice(0, 40))
    ok('C4b 页面零下载锚点（BUG-1046）', rendered.downloads === 0, `downloads=${rendered.downloads}`)
    const shotPath = path.join(SHOTS, 'guest_series.png')
    await page.screenshot(shotPath, { fullPage: true })
    ok('C6 截图落盘', fs.existsSync(shotPath) && fs.statSync(shotPath).size > 1000, `bytes=${fs.existsSync(shotPath) ? fs.statSync(shotPath).size : 0}`)

    const fresh = await browser.newPage()
    await fresh.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.removeItem('orighub-share-token'); } catch (e) {}`,
    }, { sessionId: fresh.sessionId })
    await fresh.goto(UI, { timeout: 60000, waitForRoot: false, settleMs: 1200 })
    const gate = await fresh.evaluate(() => {
      const q = (t) => document.querySelector(`[data-testid="${t}"]`)
      const input = q('guest-token-input')
      return {
        hasInput: !!input,
        hasSubmit: !!q('guest-token-submit'),
        hasErrorSlot: !!q('guest-token-error'),
        maxLength: input ? input.maxLength : -1,
        text: document.body.innerText || '',
      }
    })
    ok('C5 反向：无 token ⇒ 令牌输入框', gate.hasInput && gate.hasSubmit)
    ok('C5b 令牌门原版形态（8 位 / 说明 / 只读声明）', gate.maxLength === 8 && /请输入访问令牌/.test(gate.text) && /只读浏览/.test(gate.text), `maxLength=${gate.maxLength}`)
    const loginShot = path.join(SHOTS, 'guest_login.png')
    await fresh.screenshot(loginShot, { fullPage: true })
    ok('C5c 登录页截图落盘', fs.existsSync(loginShot) && fs.statSync(loginShot).size > 1000)
    // 格式错误就地拦截（不发请求）；用 React 受控输入的原生 setter 触发 onChange。
    await fresh.evaluate(() => {
      const el = document.querySelector('[data-testid="guest-token-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, 'abc')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('[data-testid="guest-token-submit"]').click()
    })
    await sleep(500)
    const bad = await fresh.evaluate(() => (document.querySelector('[data-testid="guest-token-error"]') || {}).textContent || '')
    ok('C5d 非 8 位令牌就地报错', /8 位/.test(bad), bad.slice(0, 60))
  } finally {
    try { await browser.close() } catch (e) { /* best effort */ }
    try { proxy.server.close() } catch (e) { /* best effort */ }
  }
}

/** 反向证伪：把旧实现片段拼回源码字符串，判据必须翻红（纯内存，不触碰 mtime）。 */
function teeth() {
  const share = read('download-engine/crates/orig-daemon/src/share.rs')
  const guest = read('tauri-shell/src/guest.tsx')
  ok('T1 装回 zip 路由片段 ⇒ S3 必红', !onlyTwoApis(share + '\n.route("/s/series/:id/zip", get(share_series_zip))'))
  ok('T2 装回下载锚点片段 ⇒ S10b 必红', !noDownloads(guest + '\n<a data-testid="guest-item-download">下载</a>'))
  ok('T3 装回 32 位令牌生成 ⇒ S3c 必红', !/const ALPHABET: &\[u8; 62\]/.test(share.replace('const ALPHABET: &[u8; 62]', 'const ALPHABET: &[u8; 16]')))
}

;(async () => {
  staticGates()
  if (process.argv.includes('--teeth')) teeth()
  const share = await httpGates()
  try { await cdpGates(share) } catch (e) { ok('CDP 段', false, String(e.message || e)) }
  console.log(`\nBUG-1045: ${pass} passed / ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
