#!/usr/bin/env node
'use strict'
/**
 * BUG-1250 L4 真栈闭环：检测 → 候选 >0 → 人工裁定 → 筛选收敛。
 *
 * 边界（诚实声明）：本机到 GitHub release CDN 带宽不足以在合理时间下载 50MB
 * tesseract，故本判据用 **mock OCR CLI 输出合法 tesseract TSV** 注入
 * ORIG_TESSERACT_EXE，验证的是「宿主链 + 插件 + 注册 + 落库」闭环，
 * **不验证 OCR 识别质量**。真实 tesseract 由 installer 安装后按同一契约接入。
 *
 * 前置：先 cargo build --release -p orig-watermark-detect -p orig-daemon。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const ROOT = path.resolve(__dirname, '../..')
const TMP = path.join(require('node:os').tmpdir(), 'orig-hub-bug1250-live-' + process.pid)
const PORT = 19896
const TG_PORT = 19897
const BASE = `http://127.0.0.1:${PORT}`

let pass = 0; let fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const j = async (p, opt) => {
  const r = await fetch(BASE + p, opt)
  let b = null; try { b = await r.json() } catch { /* keep status */ }
  return { status: r.status, body: b }
}

/** mock tesseract CLI：兼容 `tesseract <png> stdout --psm 11 -l ... tsv`，输出固定 TSV。 */
function writeMockOcr() {
  const cmd = `@echo off\r\necho level^tpage_num^ttype^ttop^ttheight^ttconf^tttext\r\necho 5^1^1^1^1^12^18^92.5^HUANGHUO.TV\r\nexit /b 0\r\n`
  const p = path.join(TMP, 'mock-tesseract.cmd')
  fs.writeFileSync(p, cmd, 'utf8')
  return p
}

/** 用 install-watermark-plugin.py 的产物格式在隔离数据根写注册表。 */
function writeRegistry() {
  const dir = path.join(TMP, 'data', 'plugins', 'watermark-detect')
  fs.mkdirSync(dir, { recursive: true })
  const manifest = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-watermark-detect/plugin.toml'), 'utf8')
  fs.writeFileSync(path.join(dir, 'plugin.toml'), manifest)
  fs.copyFileSync(
    path.join(ROOT, 'download-engine/target/release/orig-watermark-detect.exe'),
    path.join(dir, 'orig-watermark-detect.exe'))
  fs.writeFileSync(path.join(TMP, 'data', 'plugins', 'plugins.toml'),
    '[[plugins]]\nid = "watermark-detect"\nlabel = "WM"\nversion = "1"\n' +
    'kind = "service"\nprovides = ["watermark-detect"]\n' +
    'entry = "orig-watermark-detect.exe"\nproxy_support = "none"\n' +
    'enabled = true\ninstalled_at = 0\n' +
    `[plugins.service]\nbase_url = "http://127.0.0.1:19831"\ntimeout_ms = 120000\n`)
}

async function waitHealth(timeoutMs = 30000) {
  const s = Date.now()
  while (Date.now() - s < timeoutMs) {
    try {
      const r = await fetch(BASE + '/health')
      if (r.status === 200) return true
    } catch { /* not ready */ }
    await sleep(300)
  }
  return false
}

async function findSpriteItem() {
  // 固定夹具（series 1541 / item 4191，95 帧）：避免全库扫描把判据拖到分钟级。
  for (const id of [4191, 4262, 2352]) {
    const m = await j('/api/media/items/' + id + '/sprite/meta')
    if (m.status === 200 && m.body?.cols) return id
  }
  const list = await j('/api/media/series')
  for (const s of (list.body?.items || []).slice(0, 8)) {
    const d = await j('/api/media/series/' + s.id)
    for (const ep of (d.body?.episodes || [])) {
      if (ep.kind === 'video' && ep.itemId) {
        const m = await j('/api/media/items/' + ep.itemId + '/sprite/meta')
        if (m.status === 200 && m.body?.cols) return ep.itemId
      }
    }
  }
  return null
}

;(async () => {
  // 整体硬超时：隔离 daemon / tg 子进程即使挂死也不能让判据无限等待。
  const hardStop = setTimeout(() => {
    daemon?.kill('SIGKILL')
    console.error('HARD TIMEOUT 120s — isolated stack did not settle')
    process.exit(2)
  }, 120000)
  hardStop.unref?.()
  let daemon = null
  fs.rmSync(TMP, { recursive: true, force: true })
  fs.mkdirSync(path.join(TMP, 'data'), { recursive: true })
  const mock = writeMockOcr()
  writeRegistry()

  // 隔离 daemon：复制真实媒体库 db 到临时根（避免污染生产库），用带 sprite 的真条目做真栈。
  // 真源是 <APPDATA>/com.origadmin.orighub/media/media_library.db（不是 tg/store.db）。
  const appdata = process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData/Roaming')
  const prodDb = process.env.ORIG_MEDIA_DB ||
    path.join(appdata, 'com.origadmin.orighub', 'media', 'media_library.db')
  const isoDb = path.join(TMP, 'data', 'media', 'media_library.db')
  fs.mkdirSync(path.dirname(isoDb), { recursive: true })
  if (fs.existsSync(prodDb)) {
    fs.copyFileSync(prodDb, isoDb)
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(prodDb + suffix)) fs.copyFileSync(prodDb + suffix, isoDb + suffix)
    }
  }
  daemon = spawn(
    path.join(ROOT, 'download-engine/target/release/orig-daemon.exe'), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        ORIG_DAEMON_PORT: String(PORT),
        ORIG_TG_PORT: String(TG_PORT),
        ORIG_TG_DATA: path.join(TMP, 'data'),
        ORIG_TG_DB: isoDb,
        ORIG_TG_OFFLINE: '1',
        ORIG_TESSERACT_EXE: mock,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  const logs = []
  daemon.stdout.on('data', (b) => logs.push(b.toString()))
  daemon.stderr.on('data', (b) => logs.push(b.toString()))

  try {
    const ready = await waitHealth()
    ok('L0 isolated daemon ready', ready, ready ? '' : logs.join('').slice(-1200))
    const item = await Promise.race([
      findSpriteItem(),
      sleep(45000).then(() => null),
    ])
    ok('L0 sprite fixture found', !!item, 'item=' + item)
    if (!item) return

    // R0 插件已按 provides 拾取：检测不再 503 engine-unavailable。
    const detected = await j(`/api/media/items/${item}/watermark/detect`, { method: 'POST' })
    ok('R1 detect 不再 503 unavailable',
      detected.status !== 503 || detected.body?.code !== 'watermark-ocr-engine-unavailable',
      `HTTP ${detected.status} ${JSON.stringify(detected.body).slice(0, 300)}`)
    ok('R2 detect 返回 200', detected.status === 200, JSON.stringify(detected.body).slice(0, 300))

    const listed = await j(`/api/media/items/${item}/watermark/candidates`)
    const candidates = listed.body?.candidates || []
    ok('R3 候选 >0（机器只列候选）', candidates.length > 0, `count=${candidates.length}`)
    if (!candidates.length) return
    ok('R4 候选带命中文字（mock 固定 HUANGHUO.TV）',
      candidates.some((c) => /HUANGHUO/.test(c.text || '')),
      JSON.stringify(candidates[0]).slice(0, 300))

    const cid = candidates[0].id
    const decided = await j(`/api/media/items/${item}/watermark/candidates/${cid}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: 2 }),
    })
    ok('R5 人工裁定真写回条目', decided.status === 200 &&
      decided.body?.itemVerdictWritten === true, JSON.stringify(decided.body).slice(0, 300))

    const after = await j(`/api/media/items/${item}`)
    const v = after.body?.watermarkVerdict ?? after.body?.item?.watermarkVerdict ?? 0
    ok('R6 item verdict 收敛到 2', Number(v) === 2, 'verdict=' + v)

    const filtered = await j('/api/media/items?watermarkVerdict=2&limit=500')
    const ids = (filtered.body?.items || []).map((x) => Number(x.id))
    ok('R7 服务端筛选包含该条', ids.includes(Number(item)), `ids=${ids.length}`)

    // 清理候选（夹具自己清干净），裁定后的 verdict 留给隔离库随 TMP 一起删。
    await j(`/api/media/items/${item}/watermark/candidates/${cid}`, { method: 'DELETE' })
  } catch (e) {
    ok('harness', false, String(e?.stack || e).slice(0, 1000))
  } finally {
    clearTimeout(hardStop)
    if (daemon && !daemon.killed) daemon.kill('SIGKILL')
    await sleep(500)
    try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* 子进程可能仍持有句柄 */ }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error(e); process.exitCode = 1 })
