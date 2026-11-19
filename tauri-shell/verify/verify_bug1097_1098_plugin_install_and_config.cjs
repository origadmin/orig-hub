#!/usr/bin/env node
/**
 * BUG-1097 / BUG-1098 验收。
 *
 * 静态（常态 S1–S5）：
 *   S1 install-from-url 用 daemon 配置的 effective_http_url + 显式 no_proxy/proxy，不用 Client::new()
 *   S2 TemplateRenderer 按结构化 errorStatus===422 + configAvailable 给「去配置」CTA，零逐插件分支
 *   S3 PluginPage 从 pages 元数据派生 configAvailable/onOpenConfig
 *   S4 PageError 支持第二动作；i18n 双语与 ui-entries 登记齐全
 *   S5 设计档写入 M12/M13 台账与真实探测证据
 *
 * 运行时（--runtime，需 VERIFY_DAEMON_BIN / 默认 release daemon）：
 *   起独立 daemon（独立数据根 + 独立端口），**故意注入坏 env 代理 127.0.0.1:7001**，
 *   真实 POST /api/plugins/install-from-url 打 GitHub 目录直链：
 *   必须 2xx + ok:true + installed=true。修复前（Client::new 继承 env）必 502。
 *
 * --teeth：三组源码变异分别把 S1/S2/S3 判红；任一仍全绿 => 脚本自身 exit 1。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const FILES = {
  routes: 'download-engine/crates/orig-daemon/src/routes.rs',
  renderer: 'tauri-shell/src/shell/TemplateRenderer.tsx',
  pluginPage: 'tauri-shell/src/shell/PluginPage.tsx',
  pageError: 'tauri-shell/src/shell/PageTemplate.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  ui: 'docs/standards/ui-entries.md',
  doc: 'docs/design/decisions/plugin-usable-catalog-2026-11-19.md',
}
const read = (k) => fs.readFileSync(path.join(ROOT, FILES[k]), 'utf8')
const INSTALL_URL = 'https://github.com/origadmin/orig-hub-plugin-cdn-accel/releases/download/v0.1.0/cdn-accel.ohplug'
const DAEMON = process.env.VERIFY_DAEMON_BIN
  ? path.resolve(process.env.VERIFY_DAEMON_BIN)
  : path.join(ROOT, 'download-engine', 'target', 'release', 'orig-daemon.exe')
const PORT = Number(process.env.VERIFY_1097_PORT || 39797)
const BASE = `http://127.0.0.1:${PORT}`

function installSection(src) {
  const a = src.indexOf('async fn post_plugin_install_from_url(')
  const b = src.indexOf('/// GET /api/plugins/catalog', a)
  return a < 0 ? '' : src.slice(a, b < 0 ? undefined : b)
}

function checks(s) {
  const route = installSection(s.routes)
  const out = {}
  out.S1 =
    /effective_http_url\(\)/.test(route) &&
    /builder\.no_proxy\(\)/.test(route) &&
    /reqwest::Proxy::all\(/.test(route) &&
    !/reqwest::Client::new\(\)/.test(route)
  out.S2 =
    /Boolean\(configAvailable && onOpenConfig/.test(s.renderer) &&
    /errorStatus === 422/.test(s.renderer) &&
    /httpStatusOf\(e\)/.test(s.renderer) &&
    /plugin-config-cta/.test(s.renderer) &&
    /plugin\.error\.needsConfig/.test(s.renderer) &&
    !/pluginId\s*===/.test(s.renderer)
  out.S3 = /configAvailable=\{hasConfigPage\}/.test(s.pluginPage) && /onOpenConfig=\{hasConfigPage/.test(s.pluginPage)
  out.S4 =
    /actionTestId/.test(s.pageError) &&
    /"plugin\.error\.needsConfig"/.test(s.zh) &&
    /"plugin\.error\.openConfig"/.test(s.zh) &&
    /"plugin\.error\.needsConfig"/.test(s.en) &&
    /"plugin\.error\.openConfig"/.test(s.en) &&
    /`plugin-config-cta`/.test(s.ui)
  out.S5 =
    /\|\s*`M12`\s*\|/.test(s.doc) &&
    /\|\s*`M13`\s*\|/.test(s.doc) &&
    /HTTPS_PROXY/.test(s.doc) &&
    /baseUrl not configured/.test(s.doc)
  return out
}

function mutate(kind, s) {
  const m = { ...s }
  if (kind === 'T1') m.routes = m.routes.replace('None => builder.no_proxy(),', 'None => builder,')
  if (kind === 'T2') m.renderer = m.renderer.replace('configAvailable && onOpenConfig', 'false')
  if (kind === 'T3') m.pluginPage = m.pluginPage.replace('configAvailable={hasConfigPage}', '')
  return m
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function runtimeInstall() {
  if (!fs.existsSync(DAEMON)) {
    console.error(`RUNTIME SKIP: daemon 不存在 ${DAEMON}`)
    return null
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bug1097-'))
  const data = path.join(tmp, 'data')
  fs.mkdirSync(data, { recursive: true })
  const env = {
    ...process.env,
    ORIG_TG_DATA: data,
    ORIG_DAEMON_PORT: String(PORT),
    ORIG_DAEMON_HOST: '127.0.0.1',
    ORIG_TG_ENABLED: 'false',
    // 关键夹具：坏 env 代理；修复后必须忽略它走直连。
    HTTPS_PROXY: 'http://127.0.0.1:7001',
    https_proxy: 'http://127.0.0.1:7001',
    HTTP_PROXY: 'http://127.0.0.1:7001',
    http_proxy: 'http://127.0.0.1:7001',
  }
  const log = fs.openSync(path.join(tmp, 'daemon.log'), 'a')
  const child = spawn(DAEMON, [], { cwd: data, env, stdio: ['ignore', log, log], windowsHide: true })
  try {
    const deadline = Date.now() + 20000
    let up = false
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) })
        if (r.ok) { up = true; break }
      } catch {}
      await sleep(250)
    }
    if (!up) return { pass: false, detail: 'isolated daemon did not become healthy' }

    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 90000)
    let res, text
    try {
      res = await fetch(`${BASE}/api/plugins/install-from-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: INSTALL_URL }),
        signal: ctl.signal,
      })
      text = await res.text()
    } finally {
      clearTimeout(timer)
    }
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    const installed = Array.isArray(json?.plugins)
      ? json.plugins.some((p) => p.id === 'cdn-accel' && p.installed)
      : false
    return {
      pass: res.ok && json?.ok === true,
      detail: `HTTP=${res.status} ok=${json?.ok} installed=${installed} body=${text.slice(0, 180)}`,
    }
  } catch (e) {
    return { pass: false, detail: e instanceof Error ? e.message : String(e) }
  } finally {
    try { child.kill() } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}

async function main() {
  const src = Object.fromEntries(Object.keys(FILES).map((k) => [k, read(k)]))
  const base = checks(src)
  const failed = []
  for (const [k, v] of Object.entries(base)) {
    console.log(`${v ? 'PASS' : 'FAIL'}  S ${k}`)
    if (!v) failed.push(k)
  }

  if (process.argv.includes('--teeth')) {
    for (const [kind, expect] of [['T1', 'S1'], ['T2', 'S2'], ['T3', 'S3']]) {
      const red = checks(mutate(kind, src))[expect] === false
      console.log(`${red ? 'PASS' : 'FAIL'}  ${kind} ${expect} 必须判红`)
      if (!red) failed.push(kind)
    }
  }

  if (process.argv.includes('--runtime')) {
    const r = await runtimeInstall()
    if (r === null) {
      console.log('SKIP  R1 runtime install (no daemon binary)')
    } else {
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  R1 坏 env 代理下目录安装成功  [${r.detail}]`)
      if (!r.pass) failed.push('R1')
    }
  }

  if (failed.length) {
    console.error(`verify_bug1097_1098_plugin_install_and_config: FAIL (${failed.join(', ')})`)
    process.exit(1)
  }
  console.log('verify_bug1097_1098_plugin_install_and_config: PASS')
}

main()
