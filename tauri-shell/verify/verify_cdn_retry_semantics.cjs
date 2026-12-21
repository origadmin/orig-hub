#!/usr/bin/env node
'use strict'
/**
 * CDN 解析 / 重试语义判据（2026-12-10 用户 NG 复报）。
 *
 * 现象：带 accel=true 的 GitHub 任务最终 URL 落到 release-assets 直连；
 * 重试 / 重新下载复用已改写 URL，CDN 选择不再被重新表达。
 * 根因：yt-dlp 先把 GitHub release 换成带签名的 release-assets URL，
 * resolver 在解析后的 URL 上派生候选（CDN 代理不了长签名 URL）；
 * EngineTaskRecord 又不存原始 URL / accel 选择，requeue 只能复用旧 url。
 *
 * 判据（不随实现代码改写）：
 *   S1 任务记录保留 source_url / direct_url / accel / accel_sources，老库补列。
 *   S2 新建时先拿用户原始 URL 派生 CDN 候选，再尝试 yt-dlp 后的直链。
 *   S3 retry/requeue 用 source_url 重新解析，失败回 direct_url，不是旧 CDN URL。
 *   S4 resolve_task_url 仍走通用 capabilities("resolver")，探测失败回 base。
 *   L4 真栈：accel 任务 URL 带且只带一层 CDN 前缀；redownload 后仍是同一语义。
 *
 * Run: node tauri-shell/verify/verify_cdn_retry_semantics.cjs [--static-only] [--teeth]
 * 前置（真栈）：release daemon 127.0.0.1:19786 已加载新 bin；不碰系统代理。
 */
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const ROUTES = path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs')
const STORE = path.join(ROOT, 'download-engine/crates/orig-daemon/src/task_store.rs')
const STATE = path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs')
const PLUGINS = path.join(ROOT, 'download-engine/crates/orig-daemon/src/plugins.rs')
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS ${name}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function checks(routes, store, state, plugins) {
  return {
    storeFields: /pub source_url: Option<String>/.test(store)
      && /pub direct_url: Option<String>/.test(store)
      && /pub accel: Option<bool>/.test(store)
      && /pub accel_sources: Option<String>/.test(store),
    migration: ['content_hash', 'source_url', 'direct_url', 'accel', 'accel_sources']
      .every((c) => store.includes(`("${c}"`)),
    liveFields: /pub source_url: Option<String>/.test(state)
      && /pub direct_url: Option<String>/.test(state),
    retryUsesSource: /retry_url_candidates[\s\S]{0,500}rec\.source_url/.test(routes)
      && /rec\.direct_url\.as_deref\(\)\.unwrap_or\(&rec\.url\)/.test(routes),
    retryResolves: /resolve_task_url\([\s\S]{0,400}&source,/.test(routes)
      && /persisted\.url = execution_url/.test(routes)
      && /probe_url\(st, &execution_url/.test(routes),
    addPrefersOriginal: /resolve_task_url\([\s\S]{0,200}&req\.url,/.test(routes)
      && /download_url == req\.url && source_url != req\.url/.test(routes)
      && (routes.match(/source_url: Some\(req\.url\.clone\(\)\)/g) || []).length >= 2
      && /direct_url: Some\(source_url\.clone\(\)\)/.test(routes),
    genericCapability: /registry\.capabilities\("resolver"\)/.test(routes)
      && !/if\s+cap\s*==\s*"resolver"/.test(plugins),
    failOpen: /resolve_url\(st, base, &effective\)[\s\S]{0,160}unwrap_or_else\(\|\| base\.to_string\(\)\)/.test(routes),
    accelPersisted: /accel_sources_json\(req\.accel_sources\.as_deref\(\)\)/.test(routes),
  }
}

function staticChecks() {
  const files = { routes: read(ROUTES), store: read(STORE), state: read(STATE), plugins: read(PLUGINS) }
  const c = checks(files.routes, files.store, files.state, files.plugins)
  ok('S1 任务记录保留 CDN 语义四字段', c.storeFields)
  ok('S1b 老库补列覆盖四字段', c.migration)
  ok('S1c 内存活体同样携带字段（终态写库不丢）', c.liveFields)
  ok('S2 新建时先按用户原始 URL 派生候选', c.addPrefersOriginal)
  ok('S3 重试从 source_url 重新解析并落回执行 URL', c.retryUsesSource && c.retryResolves)
  ok('S3b accel_source 选择进入任务记录', c.accelPersisted)
  ok('S4 能力消费通用、无插件名分支', c.genericCapability)
  ok('S4b 探测失败回 base 原串（BUG-806 牙齿）', c.failOpen)

  if (TEETH) {
    const mutations = [
      ['删掉 source_url 字段', (f) => ({ ...f, store: f.store.replace('pub source_url: Option<String>,', 'pub source_url_removed: Option<String>,') }), 'storeFields'],
      ['重试回退改成旧 url', (f) => ({ ...f, routes: f.routes.replace('rec.direct_url.as_deref().unwrap_or(&rec.url)', 'Some(&rec.url)') }), 'retryUsesSource'],
      ['新建改成从解析后直链派生', (f) => ({ ...f, routes: f.routes.replace('&req.url,\n            req.accel,', '&source_url,\n            req.accel,') }), 'addPrefersOriginal'],
      ['resolver 失败不再回 base', (f) => ({ ...f, routes: f.routes.replace('unwrap_or_else(|| base.to_string())', 'unwrap_or_else(|| String::new())') }), 'failOpen'],
      ['dt 不再携带 source_url', (f) => ({ ...f, routes: f.routes.replaceAll('source_url: Some(req.url.clone()),', 'source_url: None,') }), 'addPrefersOriginal'],
    ]
    for (const [name, mutate, key] of mutations) {
      const mutated = mutate(files)
      const changed = mutated.routes !== files.routes || mutated.store !== files.store
      const got = checks(mutated.routes, mutated.store, mutated.state, mutated.plugins)[key]
      ok(`L3 ${name} ⇒ 判据必须变红`, changed && got === false, changed ? `判据仍为 ${got}` : '变异未生效')
    }
  }
}

function request(method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const req = http.request({
      host: '127.0.0.1',
      port: 19786,
      path: route,
      method,
      headers: payload
        ? { 'content-type': 'application/json', 'content-length': payload.length }
        : undefined,
    }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(text) }) }
        catch { resolve({ status: res.statusCode, body: text }) }
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function liveChecks() {
  const stamp = Date.now()
  // BUG-1389：夹具输出必须落系统临时目录，绝不写进受管下载根（download_dir）。
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-cdn-retry-'))
  const url = `https://raw.githubusercontent.com/rust-lang/rust/1.90.0/README.md?cdnprobe=${stamp}`
  const created = await request('POST', '/api/downloads', {
    url,
    filename: `cdn-retry-${stamp}.txt`,
    output_path: tmpDir,
    accel: true,
    accel_sources: ['https://ghfast.top'],
  })
  ok('L4a 受控任务创建成功', created.status === 201 && !!created.body.id, JSON.stringify(created).slice(0, 200))
  if (!created.body.id) return
  const id = created.body.id
  try {
    let row = null
    const deadline = Date.now() + 90000
    // 阶段 A 占位行 url 是用户原始串；阶段 B 探测成功后才 upsert 成 CDN 执行 URL。
    // 判据只判 CDN 语义：等 url 定稿为 ghfast.top 前缀即可，不依赖外网下载是否
    // 成功（沙箱/权限下写盘可能 os error 5，那是环境问题，与 CDN 派生无关）。
    while (Date.now() < deadline) {
      const got = await request('GET', `/api/downloads/${encodeURIComponent(id)}`)
      if (got.status === 200) row = got.body
      const u = typeof row?.url === 'string' ? row.url : ''
      if (u.includes('ghfast.top')) break
      await sleep(1000)
    }
    const cdnUrl = typeof row?.url === 'string' ? row.url : ''
    ok('L4b 新建 URL 命中且只命中一层 CDN 前缀',
      cdnUrl.startsWith('https://ghfast.top/https://') && !cdnUrl.includes('ghfast.top/https://ghfast.top'),
      `${row?.status} ${cdnUrl}`)

    // redownload 要求无活体句柄且处于终态。先 cancel 释放活体，并轮询等到
    // 任务真正落到终态（活体句柄被 task.run 退出时移除）——cancel 是异步的，
    // 立刻 redownload 仍会撞 409「task is live」，这是判据时序，不是产品缺陷。
    await request('POST', `/api/downloads/${encodeURIComponent(id)}`, { action: 'cancel' })
    const CANCEL_TERMINAL = ['error', 'completed', 'cancelled', 'interrupted']
    const cancelDeadline = Date.now() + 30000
    while (Date.now() < cancelDeadline) {
      const got = await request('GET', `/api/downloads/${encodeURIComponent(id)}`)
      if (got.status === 200 && CANCEL_TERMINAL.includes(got.body?.status)) break
      await sleep(500)
    }
    const again = await request('POST', `/api/downloads/${encodeURIComponent(id)}/redownload`)
    ok('L4c 重新下载端点接受终态任务', again.status === 200, JSON.stringify(again).slice(0, 200))
    if (again.status === 200) {
      let row2 = null
      const deadline2 = Date.now() + 60000
      while (Date.now() < deadline2) {
        const got = await request('GET', `/api/downloads/${encodeURIComponent(id)}`)
        if (got.status === 200) row2 = got.body
        const u2 = typeof row2?.url === 'string' ? row2.url : ''
        if (u2.includes('ghfast.top')) break
        await sleep(800)
      }
      const url2 = typeof row2?.url === 'string' ? row2.url : ''
      ok('L4d 重下仍从原始 URL 重新派生 CDN（无镜像套镜像）',
        url2.startsWith('https://ghfast.top/https://') && !url2.includes('ghfast.top/https://ghfast.top'),
        `${row2?.status} ${url2}`)
    }
  } finally {
    await request('DELETE', `/api/downloads/${encodeURIComponent(id)}`).catch(() => {})
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}

;(async () => {
  staticChecks()
  if (!STATIC_ONLY) {
    try { await liveChecks() }
    catch (e) { ok('L4 真栈判据可执行', false, e.message) }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
})()
