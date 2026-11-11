#!/usr/bin/env node
'use strict'
/**
 * verify_bug907_proxy_support.cjs — 插件按粒度声明代理支持度（BUG-907 拍板第 1 点）。
 *
 * 契约：`PluginManifest.proxy_support: none|optional|required`，缺省 none；
 * UI 按该字段决定 per-plugin 代理项的显隐（ffmpeg=none ⇒ 隐藏，避免误配）。
 *
 * 验收四段，真实运行栈，不甩给用户点测：
 *   A 静态契约（引擎 + 前端）：三态枚举 / serde default / ffmpeg=None /
 *     两处下发 proxySupport / 前端字段 / 两处 `!== 'none'` 门控 / i18n。
 *     反向变异：ffmpeg 改 Optional、去掉前端门控 ⇒ 对应断言必红。
 *   B 引擎产物就绪：release 二进制与 bin/*.pending 的 sha256 一致（新产物已构建、
 *     只是尚未 apply）；HTTP /api/config 显式分状态：
 *       - 已 apply ⇒ 断言 plugins[].proxySupport 全量合法且 ffmpeg=none；
 *       - 未 apply（旧二进制在线）⇒ 显式输出 ENGINE_PENDING，绝不假绿、也绝不
 *         把「取不到」呈现成「没有」。`BUG907_REQUIRE_ENGINE=1` 时该态判 FAIL。
 *   C CDP 真实 UI：用 Page.addScriptToEvaluateOnNewDocument 在文档创建前注入
 *     /api/config 数据夹具（只增字段、保留真响应体），驱动真实 React 渲染：
 *       - 基准：ffmpeg 无代理行、ytdlp 有代理行；
 *       - 反向变异①（ffmpeg=optional）⇒ ffmpeg 代理行必须出现（证明门控由字段驱动，
 *         不是「永远隐藏」的恒绿）；
 *       - 反向变异②（全部 none）⇒ 两处都不出现。
 *     真实截图三张。
 *
 * 退出码：0=已验部分全绿（可含 ENGINE_PENDING 显式标注）；1=断言失败；2=无夹具。
 * 运行：`node verify_bug907_proxy_support.cjs`；引擎 apply 后加
 *       `BUG907_REQUIRE_ENGINE=1` 可强制要求 HTTP 契约生效。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.DAEMON_PORT || 19786
const REQUIRE_ENGINE = process.env.BUG907_REQUIRE_ENGINE === '1'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 5000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

// ---------- A 静态契约 + 反向变异 ----------
function contract(files) {
  const { plugins, routes, daemon, panel, i18n } = files
  return {
    enumTriState: /pub enum ProxySupport[\s\S]{0,220}None,[\s\S]{0,80}Optional,[\s\S]{0,80}Required,/.test(plugins),
    serdeLowercase: /#\[serde\(rename_all = "lowercase"\)\]/.test(plugins),
    fieldDefault: /#\[serde\(default\)\][\s\S]{0,120}pub proxy_support: ProxySupport/.test(plugins),
    helper: /pub fn proxy_supported\(&self\)[\s\S]{0,100}ProxySupport::None/.test(plugins),
    specField: /proxy_support: crate::plugins::ProxySupport/.test(routes),
    ffmpegNone: /id: "ffmpeg",[\s\S]{0,220}proxy_support: crate::plugins::ProxySupport::None/.test(routes),
    twoWireSites: (routes.match(/"proxySupport":/g) || []).length === 2,
    frontendType: /proxySupport\?: 'none' \| 'optional' \| 'required'/.test(daemon),
    // wire 键必须 camelCase，且与引擎下发的 "proxySupport" 同名 ——
    // 反向证伪：曾写成 snake_case `proxy_support`，UI 永远隐藏，CDP 段当场抓到。
    frontendNoSnakeCase: !/proxy_support\s*\?:/.test(daemon) && !/\.proxy_support\b/.test(panel),
    twoGates: (panel.match(/proxySupport && plugin\.proxySupport !== 'none'|proxySupport && p\.proxySupport !== 'none'/g) || []).length === 2,
    i18nKeys: ['plugins.proxySupport', 'plugins.proxyOptional', 'plugins.proxyRequired']
      .every((k) => i18n.includes(`"${k}"`)),
  }
}

async function segmentA() {
  console.log('\n[A] 静态契约 + 反向变异验牙')
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const files = {
    plugins: read('download-engine/crates/orig-daemon/src/plugins.rs'),
    routes: read('download-engine/crates/orig-daemon/src/routes.rs'),
    daemon: read('tauri-shell/src/api/daemon.ts'),
    panel: read('tauri-shell/src/components/SettingsPanel.tsx'),
    i18n: read('tauri-shell/src/i18n/locales/zh-CN.json'),
  }
  const c = contract(files)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  // 反向变异 1：ffmpeg 标成 Optional ⇒ ffmpegNone 必红
  const mut1 = { ...files, routes: files.routes.replace(
    /id: "ffmpeg",([\s\S]{0,220}?)proxy_support: crate::plugins::ProxySupport::None/,
    'id: "ffmpeg",$1proxy_support: crate::plugins::ProxySupport::Optional') }
  check('A:reverse:ffmpeg=optional 使 ffmpegNone 判红',
    mut1.routes !== files.routes && contract(mut1).ffmpegNone === false)

  // 反向变异 2：去掉前端两处门控 ⇒ twoGates 必红
  const mut2 = { ...files, panel: files.panel
    .replace(/plugin\.proxySupport && plugin\.proxySupport !== 'none'/g, 'true')
    .replace(/p\.proxySupport && p\.proxySupport !== 'none'/g, 'true') }
  check('A:reverse:去掉 UI 门控使 twoGates 判红',
    mut2.panel !== files.panel && contract(mut2).twoGates === false)

  // 反向变异 3：删掉一处下发 ⇒ twoWireSites 必红
  const mut3 = { ...files, routes: files.routes.replace('"proxySupport": e.manifest.proxy_support,', '') }
  check('A:reverse:漏一处下发使 twoWireSites 判红',
    mut3.routes !== files.routes && contract(mut3).twoWireSites === false)

  check('A:源码未被验收脚本改写',
    read('download-engine/crates/orig-daemon/src/plugins.rs') === files.plugins &&
    read('tauri-shell/src/components/SettingsPanel.tsx') === files.panel)
}

// ---------- B 引擎产物 + HTTP 显式分状态 ----------
async function segmentB() {
  console.log('\n[B] 引擎产物就绪 + /api/config 真实响应体')
  const built = path.join(ROOT, 'download-engine', 'target', 'release', 'orig-daemon.exe')
  // dev 栈实际加载的是**仓库根** bin/（见 sync-sidecars.sh §五副本），
  // 不是 download-engine/bin/；写错路径会得出「产物没落盘」的假阴性。
  const pending = path.join(ROOT, 'bin', 'orig-daemon.exe.pending')
  check('B:release 产物存在', fs.existsSync(built), built)
  check('B:新产物已落 .pending（no-kill 规则）', fs.existsSync(pending), pending)
  if (fs.existsSync(built) && fs.existsSync(pending)) {
    const a = sha(built), b = sha(pending)
    check('B:.pending 与 release 产物 sha256 一致', a === b, `${a.slice(0, 12)}… / ${b.slice(0, 12)}…`)
  }

  const r = await get(`http://127.0.0.1:${DAEMON}/api/config`)
  check('B: HTTP 200 from config endpoint', r.status === 200, `status=${r.status}`)
  let cfg = null
  try { cfg = JSON.parse(r.body) } catch (_e) { /* 下面显式报 */ }
  check('B:响应体是合法 JSON', !!cfg)
  const plugins = (cfg && cfg.plugins) || []
  check('B:plugins[] 非空（非空壳）', plugins.length > 0, `n=${plugins.length}`)
  const withField = plugins.filter((p) => Object.prototype.hasOwnProperty.call(p, 'proxySupport'))
  evidence('bug907_live_config_plugins.json', { status: r.status, plugins })

  if (withField.length === plugins.length && plugins.length > 0) {
    console.log('  ENGINE: 新二进制已生效')
    check('B:每个插件都带 proxySupport', withField.length === plugins.length,
      `${withField.length}/${plugins.length}`)
    const legal = ['none', 'optional', 'required']
    check('B:每个 proxySupport 都在三态内',
      plugins.every((p) => legal.includes(p.proxySupport)),
      plugins.map((p) => `${p.id}=${p.proxySupport}`).join(', '))
    const ff = plugins.find((p) => p.id === 'ffmpeg')
    check('B:ffmpeg.proxySupport === none', !!ff && ff.proxySupport === 'none',
      ff ? ff.proxySupport : 'missing')
    return { engine: 'READY' }
  }

  console.log('  ENGINE_PENDING: 在线 daemon 仍是旧二进制（BUG-908 根因），' +
    '/api/config 未下发 proxySupport；新产物已构建并落 .pending，待用户停→apply→启。')
  evidence('bug907_engine_pending.json', {
    state: 'ENGINE_PENDING',
    reason: 'live daemon binary predates proxy_support wire field',
    pendingBinary: pending,
    withField: withField.length, total: plugins.length,
  })
  if (REQUIRE_ENGINE) check('B:BUG907_REQUIRE_ENGINE=1 要求契约已生效', false, 'ENGINE_PENDING')
  return { engine: 'PENDING' }
}

// ---------- C CDP 真实 UI（三种注入，含反向变异） ----------
const HOOK = (mapJson) => `(() => {
  const MAP = ${mapJson};
  window.__bug907Hits = 0;
  window.__bug907Patched = 0;
  const orig = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const res = await orig(input, init);
    if (url.indexOf('/api/config') >= 0) {
      window.__bug907Hits++;
      if (!res.ok) return res;
      try {
        const data = await res.clone().json();
        if (data && Array.isArray(data.plugins)) {
          data.plugins = data.plugins.map(p => Object.assign({}, p, {
            proxySupport: MAP[p.id] !== undefined ? MAP[p.id] : 'none'
          }));
          window.__bug907Patched++;
          return new Response(JSON.stringify(data), {
            status: 200, headers: { 'content-type': 'application/json' }
          });
        }
      } catch (e) { /* 保留原响应，不伪装 */ }
    }
    return res;
  };
})()`

async function openPlugins(page, map, tag) {
  await page.conn.send('Page.addScriptToEvaluateOnNewDocument',
    { source: HOOK(JSON.stringify(map)) }, { sessionId: page.sessionId })
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!document.querySelector('#root')?.children.length,
    { timeout: 30000, intervalMs: 250 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-settings"]'),
    { timeout: 30000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]').click())
  await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-plugins"]'),
    { timeout: 20000, intervalMs: 200 })
  await page.evaluate(() => document.querySelector('[data-testid="settings-tab-plugins"]').click())
  await page.waitForFunction(() => !!document.querySelector('[data-testid="plugins-binary-ffmpeg"]'),
    { timeout: 20000, intervalMs: 200 })
  const dom = await page.evaluate(() => {
    // 把 binary 插件卡滚进视口：截图必须让显隐差异**肉眼可见**，
    // 否则「DOM 断言绿 + 截图看不到卡片」等于没有视觉证据。
    const card = document.querySelector('[data-testid="plugins-binary-ffmpeg"]')
    if (card) card.scrollIntoView({ block: 'center' })
    return {
      ffmpegProxy: !!document.querySelector('[data-testid="plugins-binary-ffmpeg-proxy"]'),
      ytdlpProxy: !!document.querySelector('[data-testid="plugins-binary-ytdlp-proxy"]'),
      ffmpegCard: !!document.querySelector('[data-testid="plugins-binary-ffmpeg"]'),
      ytdlpCard: !!document.querySelector('[data-testid="plugins-binary-ytdlp"]'),
      hits: window.__bug907Hits || 0,
      patched: window.__bug907Patched || 0,
    }
  })
  check(`C:${tag} hook 命中 /api/config`, dom.hits > 0, `hits=${dom.hits}`)
  check(`C:${tag} hook 已注入 proxySupport`, dom.patched > 0, `patched=${dom.patched}`)
  // 等滚动/重排落定再截（真实渲染，不是靠 DOM 断言自证）
  await new Promise((r) => setTimeout(r, 400))
  const shot = path.join(SHOTS, `bug907_${tag}.png`)
  await page.screenshot(shot)
  console.log(`  screenshot -> ${shot}`)
  return dom
}

async function segmentC(browser) {
  console.log('\n[C] CDP 真实渲染：字段驱动显隐 + 反向变异')
  const base = { ffmpeg: 'none', ytdlp: 'optional', tg: 'optional' }

  const p1 = await browser.newPage()
  const d1 = await openPlugins(p1, base, 'baseline')
  check('C:插件卡真实渲染（非空壳）', d1.ffmpegCard && d1.ytdlpCard)
  check('C:基准 ffmpeg(none) 无代理项', d1.ffmpegProxy === false, JSON.stringify(d1))
  check('C:基准 ytdlp(optional) 有代理项', d1.ytdlpProxy === true, JSON.stringify(d1))
  await p1.dispose()

  const p2 = await browser.newPage()
  const d2 = await openPlugins(p2, { ...base, ffmpeg: 'optional' }, 'mutation_ffmpeg_optional')
  check('C:反向变异 ffmpeg=optional ⇒ ffmpeg 代理项出现（门控真由字段驱动）',
    d2.ffmpegProxy === true, JSON.stringify(d2))
  check('C:反向变异不改变 ytdlp 显示', d2.ytdlpProxy === true)
  await p2.dispose()

  const p3 = await browser.newPage()
  const d3 = await openPlugins(p3, { ffmpeg: 'none', ytdlp: 'none', tg: 'none' }, 'mutation_all_none')
  check('C:反向变异全 none ⇒ 两处代理项均消失',
    d3.ffmpegProxy === false && d3.ytdlpProxy === false, JSON.stringify(d3))
  await p3.dispose()

  evidence('bug907_ui_dominance.json', { baseline: d1, ffmpegOptional: d2, allNone: d3 })
}

async function main() {
  const t0 = Date.now()
  let engine = 'UNKNOWN'
  try {
    await segmentA()
    const b = await segmentB()
    engine = b.engine
    const browser = await cdp.launch()
    try { await segmentC(browser) } finally { await browser.close() }
    const verdict = engine === 'READY' ? 'PASS' : 'PASS_PENDING_ENGINE'
    console.log(`\nVERDICT: ${verdict}  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug907_verdict.json', { verdict, engine, checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug907_verdict.json', { verdict: 'FAIL', engine, error: e.message, checks, rows })
    process.exitCode = 1
  }
}
main()
