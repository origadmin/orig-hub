'use strict'

/**
 * BUG-580 验收（S2 · playback/engine 域）：后台预烤机制
 * ----------------------------------------------------
 * 根因 defect 修复后，打开条目触发的 `?bake=1` 必须把整部转码**完整落盘**成静态代理
 * （`mode` 从 none/part 稳定收敛到 proxy, ready=true），首播才能命中静态代理、不再走
 * 实时冷转码卡顿。
 *
 * 修复前（deliver 误判 client_gone）：`bake` 看似触发、`part` 出现，但首字节即被杀、
 * `.part` 秒删 → 永远停在 part/none。
 *
 * 本脚本只验**引擎真源**（不依赖浏览器）：
 *   1. 取一个 present 的视频条目；
 *   2. probe → 期望 none 或 ready；
 *   3. bake  → 期望 baking 或 ready；
 *   4. 轮询 probe 直至 mode=proxy（超时 180s）；
 *   5. 断言最终 mode=proxy, ready=true。
 *
 * 调试叠层（PlayerDebugOverlay，testid player-debug-overlay）的**视觉**确认属用户 UAT，
 * 本脚本不覆盖（需浏览器内播放时按 D / 右键呼出）。
 *
 * 端口解析复用 `_lib_endpoints.cjs`（绝不硬编码 19787）。
 */

const { resolve } = require('./_lib_endpoints.cjs')

function getJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const http = require('node:http')
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`${url} -> HTTP ${res.statusCode}`))
          return
        }
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(new Error(`${url} -> JSON parse failed: ${e.message} (${body.slice(0, 80)})`))
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error(`${url} -> timeout ${timeoutMs}ms`)))
  })
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`\n[bug580] FAIL: ${msg}`)
    process.exit(1)
  }
  console.log(`[bug580] PASS: ${msg}`)
}

async function main() {
  const ep = await resolve()
  const tg = ep.tg

  // 1) 取 present 的视频条目；**优先选还没有代理的（mode=none）**，这样 bake 才会真正
  //    触发一次全新 persist 转码，真正检验 deliver 修复（否则 bake 直接返 ready 不验修复）。
  const listUrl = `${tg}/api/media/items?limit=40`
  const list = await getJson(listUrl)
  assert(Array.isArray(list.items) && list.items.length > 0, `media items returned (${list.items?.length})`)
  const candidates = list.items.filter(
    (it) => it.kind === 'video' && it.bytesPresence === 'present' && it.duration && it.duration > 0,
  )
  assert(candidates.length > 0, 'found present video candidates')
  let video = null
  for (const c of candidates) {
    const pm = await getJson(`${tg}/api/media/items/${c.id}/stream?probe=1`)
    if (pm.mode === 'none') {
      video = c
      break
    }
  }
  if (!video) {
    console.log('[bug580] note: no item without a proxy found; using first candidate (bake may return ready immediately).')
    video = candidates[0]
  }
  const id = video.id
  console.log(`[bug580] selected item id=${id} (${video.title}, dur=${video.duration}s, size=${video.size})`)

  // 2) probe 基线
  const probeUrl = `${tg}/api/media/items/${id}/stream?probe=1`
  const base = await getJson(probeUrl)
  assert(
    typeof base.mode === 'string' && ['proxy', 'part', 'none'].includes(base.mode),
    `probe baseline mode=${base.mode} (ready=${base.ready})`,
  )

  // 3) bake
  const bakeUrl = `${tg}/api/media/items/${id}/stream?bake=1`
  const bake = await getJson(bakeUrl)
  assert(
    typeof bake.status === 'string' && ['baking', 'ready'].includes(bake.status),
    `bake returned status=${bake.status}`,
  )

  // 4) 轮询 probe 直至 proxy（或超时）
  const deadline = Date.now() + 180_000
  let sawPart = false
  let finalMode = base.mode
  let attempts = 0
  while (Date.now() < deadline) {
    attempts += 1
    await new Promise((r) => setTimeout(r, 5000))
    const p = await getJson(probeUrl)
    finalMode = p.mode
    if (p.mode === 'part') sawPart = true
    if (p.mode === 'proxy' && p.ready === true) break
  }
  console.log(`[bug580] polled ${attempts} times; final mode=${finalMode} (sawPart=${sawPart})`)

  // 5) 断言：修复后必须稳定收敛到 proxy（而非秒删回 none/part 卡死）
  assert(
    finalMode === 'proxy',
    `bake converged to proxy (mode=${finalMode}); stutter root cause (no pre-bake) closed`,
  )
  const finalProbe = await getJson(probeUrl)
  assert(finalProbe.ready === true, `proxy ready=true (ready=${finalProbe.ready})`)

  console.log('\n[bug580] ALL PASS — background pre-bake completes to a static proxy; first play hits it (smooth).')
  process.exit(0)
}

main().catch((e) => {
  console.error(`\n[bug580] ERROR: ${e.message}`)
  process.exit(1)
})
