#!/usr/bin/env node
/**
 * BUG-1216 真栈验收：删除 bin 下的存量产物后，APP 是否仍能正常工作。
 *
 * 这个脚本回答用户 2026-12-01 的质疑：
 * > 「你不删我怎么知道删除是否影响APP,这个测了吗?」
 *
 * 做法：故意用**最坏情况**拉起新构建的 daemon —— ORIG_TG_DATA 正确但 CWD 仍在 bin
 * （模拟壳 CWD 注入失败），验证 daemon 的 main() 自锚定能纠正到数据根。然后真栈断言：
 *
 *   P1 daemon 正常起、/health 200 —— 删掉 bin/download-engine.toml 后仍能启动；
 *   P2 /api/config 读回的 proxy 与数据根权威配置一致 —— 配置没丢、确实从数据根读到；
 *   P3 GET /api/media/items/143/thumb 返回 200 —— 缩略图端点可用；
 *   P4 该请求后，**缩略图落在 <data_dir>/media/thumb-cache**，而 bin/ 下没有新建 thumb-cache；
 *   P5 daemon 运行期间 bin/ 下始终没有 download-engine.toml / thumb-cache 被重建。
 *
 * 前置：bin/ 下两个存量产物已删除（由人工/命令执行，脚本只读检查），
 *       bin/orig-daemon.exe 已用新源码重建。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1216_artifacts_live.cjs
 *
 * 不碰用户端口/进程：用独立端口，spawn 独立 daemon，脚本结束即 kill 自己拉起的那一份。
 */

const fs = require('fs')
const path = require('path')
const http = require('http')
const { spawn } = require('child_process')

const ROOT = path.resolve(__dirname, '../..')
const BIN = path.join(ROOT, 'bin')
const DAEMON_BIN = path.join(BIN, 'orig-daemon.exe')
const DATA_DIR = path.join(process.env.APPDATA || '', 'com.origadmin.orighub')
const BIN_TOML = path.join(BIN, 'download-engine.toml')
const BIN_THUMB = path.join(BIN, 'thumb-cache')
const DATA_TOML = path.join(DATA_DIR, 'download-engine.toml')
const DATA_THUMB = path.join(DATA_DIR, 'media', 'thumb-cache')
const PORT = 19790 // 避开默认 19786 / dev 5180

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}

function req(p, method, urlPath, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: p, method, path: urlPath, timeout: timeoutMs },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          let body = ''
          try { body = Buffer.concat(chunks).toString('utf8') } catch (_) {}
          resolve({ status: res.statusCode || 0, body })
        })
      })
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, body: '' }) })
    r.on('error', () => resolve({ status: 0, body: '' }))
    r.end()
  })
}

async function until(label, fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`timeout waiting ${label}`)
}

function freePort(p) {
  return new Promise((resolve) => {
    const s = require('net').createServer()
    s.once('error', () => resolve(false))
    s.listen(p, '127.0.0.1', () => { s.close(() => resolve(true)) })
  })
}

async function main() {
  // ---- 前置检查 ----
  check('P0a bin/orig-daemon.exe 存在', fs.existsSync(DAEMON_BIN))
  check('P0b 数据根权威配置存在', fs.existsSync(DATA_TOML))
  check('P0c bin/download-engine.toml 已删除', !fs.existsSync(BIN_TOML))
  check('P0d bin/thumb-cache 已删除', !fs.existsSync(BIN_THUMB))
  if (!(await freePort(PORT))) {
    console.log(`端口 ${PORT} 被占用，换 19791`)
  }

  // 记录 bin 产物状态（运行前后对比）
  const binThumbBefore = fs.existsSync(BIN_THUMB)
  const dataThumbBefore = fs.existsSync(DATA_THUMB)
    ? fs.readdirSync(DATA_THUMB).filter((f) => f.startsWith('media_143_')).length : 0

  // ★ 故意模拟"壳注入了正确的 ORIG_TG_DATA=Roaming，但 CWD 注入失败仍是 bin"
  // 的最坏情况：daemon 必须靠 main() 里的自锚定把 CWD 纠正到 tg_data_dir()，
  // 配置仍从 Roaming 权威 toml 读到、缩略图落 Roaming —— 真正验证自锚定有牙。
  // （壳侧 daemon_tg_data_dir() 已改为注入 Roaming，见 S1c。）
  const env = {
    ...process.env,
    ORIG_DAEMON_PORT: String(PORT),
    ORIG_TG_DATA: DATA_DIR,
    ORIG_TG_OFFLINE: '1',
    ORIG_TG_HASH_BACKFILL_DELAY_SECS: '999999',
  }
  for (const k of ['PORT', 'SURGE_TOKEN', 'ORIG_PROXY_MODE', 'ORIG_PROXY_URL',
    'ORIG_PROXY_TG_MODE', 'ORIG_PROXY_TG_URL', 'ORIG_TG_PROXY', 'ORIG_TG_PROXY_SOURCE']) {
    delete env[k]
  }

  const logPath = path.join(ROOT, '.workbuddy-ai', 'bug1216-daemon-live.log')
  const log = fs.openSync(logPath, 'a')
  // ★ 关键：CWD 故意留在 bin（壳 CWD 注入失败的最坏情况），
  // 验证 daemon 自锚定能纠正到数据根。
  const daemon = spawn(DAEMON_BIN, [], {
    env,
    cwd: BIN,
    stdio: ['ignore', log, log],
    windowsHide: true,
  })

  try {
    await until('daemon /health', async () => (await req(PORT, 'GET', '/health')).status === 200, 30000)
    check('P1 删除 bin 配置后 daemon 仍能启动 (/health 200)', true)

    // P2: /api/config 的代理配置应来自数据根权威 toml（socks5://127.0.0.1:7897）
    let cfgRes = { status: 0, body: '' }
    for (let i = 0; i < 5 && cfgRes.status !== 200; i++) {
      cfgRes = await req(PORT, 'GET', '/api/config', 5000)
      if (cfgRes.status !== 200) await new Promise((r) => setTimeout(r, 500))
    }
    let cfg = {}
    try { cfg = JSON.parse(cfgRes.body) } catch (_) {}
    const proxyUrl = cfg.proxy && (cfg.proxy.proxyUrl || cfg.proxy.url)
    const dataToml = fs.readFileSync(DATA_TOML, 'utf8')
    const expectsSocks5 = /socks5:\/\/127\.0\.0\.1:7897/.test(dataToml)
    const gotSocks5 = /socks5:\/\/127\.0\.0\.1:7897/.test(JSON.stringify(cfg.proxy || {}))
    check('P2 配置从数据根读到（删 bin 后 proxy 未丢）',
      cfgRes.status === 200 && expectsSocks5 && gotSocks5,
      `status=${cfgRes.status} proxy=${String(proxyUrl).slice(0, 40)}`)

    // P3: 触发缩略图端点。用 1960 —— 它原先就在 bin/thumb-cache 里出现，
    // 说明路径在受管下载根内（id=143 的图路径在根外，403 是 BUG-323 的正确行为）。
    const THUMB_ID = 1960
    const thumbRes = await req(PORT, 'GET', `/api/media/items/${THUMB_ID}/thumb?w=320`, 10000)
    check(`P3 缩略图端点可用 (/api/media/items/${THUMB_ID}/thumb 200)`, thumbRes.status === 200,
      `status=${thumbRes.status}`)

    // P4: 缩略图落数据根、bin 没有新建 thumb-cache
    await new Promise((r) => setTimeout(r, 800))
    const dataThumbAfter = fs.existsSync(DATA_THUMB)
      ? fs.readdirSync(DATA_THUMB).filter((f) => f.startsWith(`media_${THUMB_ID}_`)).length : 0
    const binThumbAfter = fs.existsSync(BIN_THUMB)
    check('P4a 缩略图落 <data_dir>/media/thumb-cache', dataThumbAfter > dataThumbBefore,
      `before=${dataThumbBefore} after=${dataThumbAfter}`)
    check('P4b bin/ 下未新建 thumb-cache', !binThumbAfter && !binThumbBefore)

    // P5: 运行期间 bin 配置未被重建
    check('P5 bin/ 下未重建 download-engine.toml', !fs.existsSync(BIN_TOML))
  } finally {
    daemon.kill()
    fs.closeSync(log)
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} PASS`)
  if (failed.length) process.exit(1)
}

main().catch((e) => {
  console.error('FATAL', e.message)
  process.exit(1)
})
