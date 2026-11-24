#!/usr/bin/env node
'use strict'
/**
 * BUG-1163：bin 交付后遗留沙箱 orig-tg 占用 19787 → 主栈 TG 子进程未起 →
 * 媒体库报「来源服务未连接（TG）」，用户判定为功能回退。
 *
 * 本脚本固化三件事实，缺一即红：
 *   A 静态：前端离线提示链路仍在（不是靠删提示假修），端口从配置解析不硬编码。
 *   B HTTP 真栈：19787 的 TG 真可用（available=true、Authorized、非 offline-debug），
 *              且监听进程不是沙箱遗留（根因消除，而非掩盖）。
 *   C CDP 真机：进媒体库后通知中心无 tg-offline、页面无「来源服务未连接」文本，截图落盘。
 *   D 反向变异 teeth：注入假 tg-offline 通知，C 的判据必须判红；喂 offline 响应给
 *      B 的判据必须判红 —— 证明断言不是恒绿。
 *
 * 只读，不写用户数据；不改端口/进程。
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.BUG1163_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG1163_DAEMON || 'http://127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const skipped = (name, why) => { skip += 1; console.log(`SKIP ${name}  ${why}`) }
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const FILES = {
  panel: 'src/components/MediaLibraryPanel.tsx',
  sources: 'src/lib/mediaSources.ts',
  zh: 'src/i18n/locales/zh-CN.json',
}

/** B 判据抽成纯函数，供正向与反向变异共用同一份真源 */
function tgOnline(session, diag) {
  return Boolean(
    session && session.available === true &&
    diag && diag.available === true &&
    !/offline debug mode/i.test(String(session.reason || '')),
  )
}

async function getJson(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) })
    return { status: r.status, data: await r.json() }
  } catch (e) { return { status: 0, data: null, error: String(e) } }
}

function staticGate() {
  const panel = read(FILES.panel)
  const sources = read(FILES.sources)
  const zh = read(FILES.zh)
  ok('A1 离线提示仍有唯一渲染点（没被删提示假修）',
    /media\.sourceOfflineHint/.test(panel) && /id:\s*'tg-offline'/.test(panel))
  ok('A2 离线提示文案仍在（zh）', /"media\.sourceOfflineHint"/.test(zh))
  ok('A3 可用性真源仍是 /api/tg/diag 的 available（不是 /health 进程存活）',
    /tgDiag\(\)/.test(sources) && /d\.available/.test(sources))
  ok('A4 重连走 force 真探（不命中旧缓存）',
    /probeRecacheBackends\(true\)/.test(panel))
}

async function httpGate() {
  if (STATIC_ONLY) { skipped('B HTTP 真栈门', '--static-only'); return null }
  const cfg = await getJson(DAEMON + '/api/config')
  const tgPort = (cfg.data?.plugins || []).find((p) => p.id === 'tg')?.port
  ok('B1 端口从配置解析（未硬编码 19787）', Number.isInteger(tgPort), 'port=' + tgPort)
  if (!tgPort) return null

  const session = await getJson(`http://127.0.0.1:${tgPort}/api/tg/session`)
  const diag = await getJson(`http://127.0.0.1:${tgPort}/api/tg/diag`)
  ok('B2 TG session 可读', session.status === 200, 'status=' + session.status)
  ok('B3 TG diag 可读', diag.status === 200, 'status=' + diag.status)
  ok('B4 主栈 TG 真在线（Authorized + available，非 offline-debug）',
    tgOnline(session.data, diag.data),
    `session.available=${session.data?.available} reason=${session.data?.reason} diag.available=${diag.data?.available}`)

  // 监听者必须不是沙箱遗留（根因消除）。用只读端口→进程查询，不杀进程。
  let owner = ''
  try {
    owner = execFileSync('powershell', ['-NoProfile', '-Command',
      `$c=Get-NetTCPConnection -LocalPort ${tgPort} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; ` +
      `if($c){(Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue).ExecutablePath}`],
      { encoding: 'utf8', timeout: 15000 }).trim()
  } catch (_) { owner = '' }
  ok('B5 主端口监听者不是沙箱遗留进程', owner.length > 0 && !/orig-hub-sandbox/i.test(owner), owner || 'NO_OWNER')
  return { session: session.data, diag: diag.data, tgPort }
}

/** C 的判定抽成纯函数，反向变异复用（注入假通知后必须判红） */
function uiClean(notifications, bodyText) {
  const offline = notifications.filter((n) => n.id === 'tg-offline')
  return offline.length === 0 && !bodyText.includes('来源服务未连接')
}

async function cdpGate(http) {
  if (STATIC_ONLY) { skipped('C 真机门', '--static-only'); return }
  if (!http) { skipped('C 真机门', 'B 门未拿到端口'); return }
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1440, height: 960 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    await new Promise((r) => setTimeout(r, 1200))
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise((r) => setTimeout(r, 2600))
    const probe = async () => p.evaluate(async () => {
      const mod = await import('/src/store/useStore.ts')
      return {
        notifications: mod.useStore.getState().notifications.map((n) => ({ id: n.id, message: n.message })),
        body: document.body.innerText || '',
      }
    })
    const state = await probe()
    ok('C1 媒体库无 tg-offline 通知（真源=store.notifications）',
      !state.notifications.some((n) => n.id === 'tg-offline'),
      JSON.stringify(state.notifications.map((n) => n.id)))
    ok('C2 页面无「来源服务未连接」文本', !state.body.includes('来源服务未连接'))
    ok('C3 正向断言在真实页面成立（非恒绿前置）', uiClean(state.notifications, state.body))
    await p.screenshot(path.join(SHOTS, 'bug1163-tg-source-online.png'))

    // D：反向变异——注入假 tg-offline 通知，C 判据必须判红。
    await p.evaluate(async () => {
      const mod = await import('/src/store/useStore.ts')
      mod.useStore.getState().pushNotification({
        id: 'tg-offline', kind: 'warn', message: '来源服务未连接（TG）：测试注入', ttl: 0,
      })
    })
    await new Promise((r) => setTimeout(r, 400))
    const broken = await probe()
    ok('D1 注入假离线通知后 C 判据判红（断言有牙）',
      !uiClean(broken.notifications, broken.body),
      'tg-offline count=' + broken.notifications.filter((n) => n.id === 'tg-offline').length)
  } finally { await b.close() }
}

function teeth() {
  // D2：把 offline-debug 的 session 喂给 B 判据必须判红。
  const offlineSession = { available: false, reason: 'offline debug mode: MTProto connect skipped' }
  const onlineDiag = { available: true }
  ok('D2 offline-debug 响应喂给 B 判据判红（断言有牙）',
    !tgOnline(offlineSession, onlineDiag))
}

;(async () => {
  staticGate()
  const http = await httpGate()
  await cdpGate(http)
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skip} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
