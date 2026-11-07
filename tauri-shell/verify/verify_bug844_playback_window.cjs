'use strict'

/**
 * verify_bug844_playback_window.cjs — 预烤调度的唯一真源在引擎（BUG-844）。
 *
 * 用户裁定（2026-11-07）：「播 1 预 2，最后一个槽预留给性能提速」+「核心逻辑放 Rust」。
 * 旧形态：前端 5 处各自 `bakeMediaItem()`，打开剧集一次发 8 个 `?bake=1`，
 * 引擎只有 FIFO 三槽 ⇒ 跳看目标排到队尾；预算闸拒绝被 `void` 吞成「正在生成缓存」。
 * 新形态：前端一次 `POST /api/media/playback-window` 声明「焦点 + 序列」，
 * 优先级 / 并发度 / 播放中预留槽 / 拒绝状态全由引擎决定。
 *
 * 三段判据，缺一不算通过：
 *   A. HTTP 契约：声明去重、焦点优先级、跳看后重排、逐条拒绝态、状态读口、旧 bake 动词不回归。
 *   B. 真实浏览器：CDP 里 fetch 到达服务端（CORS 已放行 POST + content-type）。
 *   C. UI 接线：真实打开一部剧集详情，只产生 **1 次** playback-window 声明、
 *      **0 次** `?bake=1`。装回旧前端（8 个逐个 bake）C 段必红 ⇒ 断言有牙。
 *
 * 运行前提：dev 栈（orig-daemon :19786 + orig-tg :19787）+ vite(:5180)，
 * 且引擎必须是**含新端点**的版本（改 Rust 后需重新激活）。纯 node，无第三方依赖。
 */

const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = 'http://127.0.0.1:5180/'
const ORIGIN = 'http://127.0.0.1:5180'
// 不存在的条目 ⇒ `start_compat_bake` 立刻回 no_item，绝不碰 ffmpeg 或真实媒体库。
const GHOST_IDS = [99999001, 99999002, 99999003]

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function jsonRequest(path, init = {}) {
  const res = await fetch(`${ENGINE}${path}`, init)
  let body = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  return { status: res.status, headers: res.headers, body }
}

async function declare(focus, items) {
  const r = await jsonRequest('/api/media/playback-window', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ focus, items }),
  })
  check('声明端点返回 200', r.status === 200, `status=${r.status}`)
  return r.body
}

/** 找一条已烤好代理的真实条目：只读 probe，绝不对冷条目触发 bake。 */
async function findReadyItem() {
  const list = await jsonRequest('/api/media/items?limit=40')
  for (const it of (list.body && list.body.items) || []) {
    if (typeof it.id !== 'number') continue
    const p = await jsonRequest(`/api/media/items/${it.id}/stream?probe=1`)
    if (p.status === 200 && p.body && p.body.ready === true) return it.id
  }
  return null
}

async function waitFor(page, sel, timeout) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 300))
  }
  return 0
}

;(async () => {
  let browser
  try {
    // ── A. HTTP 契约 ──────────────────────────────────────────────
    const before = await jsonRequest('/api/media/playback-window')
    check('A1 GET 状态读口存在', before.status === 200, `status=${before.status}`)
    check(
      'A1 读口字段齐备',
      before.body &&
        typeof before.body.generation === 'number' &&
        typeof before.body.limit === 'number' &&
        typeof before.body.capacity === 'number' &&
        Array.isArray(before.body.waiting),
      JSON.stringify(before.body),
    )

    const d1 = await declare(GHOST_IDS[1], [GHOST_IDS[0], GHOST_IDS[1], GHOST_IDS[2], GHOST_IDS[0], 0, -7])
    check('A2 代号递增', d1.generation > before.body.generation, `${before.body.generation} → ${d1.generation}`)
    check('A2 非法/重复 id 被去重', d1.items.length === 3, `items=${d1.items.length}`)
    check(
      'A2 焦点/相邻/窗口优先级',
      d1.items[0].priority === 1 && d1.items[1].priority === 0 && d1.items[2].priority === 1,
      d1.items.map((x) => `${x.id}:${x.priority}`).join(','),
    )
    check('A2 拒绝态不被吞掉', d1.refused === 3 && d1.items.every((x) => x.status === 'no_item'), `refused=${d1.refused}`)

    // 跳看：只换焦点，同一批 id 的优先级必须当场重排（队列无需重发请求）。
    const d2 = await declare(GHOST_IDS[2], [GHOST_IDS[0], GHOST_IDS[1], GHOST_IDS[2]])
    // 起烤窗口 = 焦点前一集 + 后继 ⇒ 跳到末集时只烤 [前一集, 该集]，且该集排 0。
    check(
      'A3 跳看焦点立即重排优先级',
      d2.items.length === 2 && d2.items[0].priority === 1 && d2.items[1].priority === 0,
      d2.items.map((x) => `${x.id}:${x.priority}`).join(','),
    )
    const after = await jsonRequest('/api/media/playback-window')
    check('A3 读口焦点已更新', after.body.focus === GHOST_IDS[2], `focus=${after.body.focus}`)
    check('A3 读口序列长度 = 3', after.body.sequence.length === 3, `len=${after.body.sequence.length}`)

    // 旧动词（重建缓存 / 单项补烤 / 自愈）必须继续可用。用「代理已就绪」的真实条目，
    // `start_compat_bake` 会立刻早退，绝不会 spawn ffmpeg。
    const readyItemId = await findReadyItem()
    if (readyItemId != null) {
      const legacy = await jsonRequest(`/api/media/items/${readyItemId}/stream?bake=1`)
      check(
        'A4 ?bake=1 单条入口未回归（已就绪早退）',
        legacy.status === 200 && legacy.body.status === 'ready',
        `id=${readyItemId} ${JSON.stringify(legacy.body)}`,
      )
    } else {
      const ghost = await jsonRequest(`/api/media/items/${GHOST_IDS[0]}/stream?bake=1`)
      check(
        'A4 ?bake=1 路由仍在且不吞 404',
        ghost.status === 404 && /media item not found/.test(ghost.body?.error || ''),
        JSON.stringify(ghost.body),
      )
    }

    // 探针必须把「有没有被拒绝」如实下发（空实现只回 ready/mode ⇒ 必红）。
    const probeId = readyItemId != null ? readyItemId : 2067
    const probe = await jsonRequest(`/api/media/items/${probeId}/stream?probe=1`)
    check('A5 真实探针可用', probe.status === 200, `id=${probeId} status=${probe.status}`)
    check(
      'A5 probe 回带 bakeStatus / bakePriority',
      Object.prototype.hasOwnProperty.call(probe.body, 'bakeStatus') &&
        Object.prototype.hasOwnProperty.call(probe.body, 'bakePriority') &&
        typeof probe.body.bakePriority === 'number',
      JSON.stringify({ bakeStatus: probe.body.bakeStatus, bakePriority: probe.body.bakePriority }),
    )

    // A6：真实取流打点 ⇒ 引擎自己知道「正在播放」，把 3 槽压到 2 槽留 1 路给前台。
    // 只读 1 字节的已烤代理，命中静态直投分支，绝不 spawn ffmpeg。
    if (readyItemId != null) {
      const playHit = await fetch(`${ENGINE}/api/media/items/${readyItemId}/stream`, {
        headers: { Range: 'bytes=0-0' },
      })
      check('A6 真实取流命中静态代理', playHit.status === 206 || playHit.status === 200, `status=${playHit.status}`)
      const afterPlay = await jsonRequest('/api/media/playback-window')
      const expected = Math.max(1, afterPlay.body.limit - 1)
      check(
        'A6 播放中自动预留 1 槽',
        afterPlay.body.playing === true && afterPlay.body.capacity === expected,
        JSON.stringify({ playing: afterPlay.body.playing, limit: afterPlay.body.limit, capacity: afterPlay.body.capacity }),
      )
    } else {
      console.log('  · A6 跳过（本机资料库没有已烤代理条目，无法安全触发只读取流）')
    }

    // ── B. CORS 预检 + 真实浏览器上下文 ───────────────────────────
    const pre = await fetch(`${ENGINE}/api/media/playback-window`, {
      method: 'OPTIONS',
      headers: {
        Origin: ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    })
    const allowMethods = (pre.headers.get('access-control-allow-methods') || '').toUpperCase()
    const allowHeaders = (pre.headers.get('access-control-allow-headers') || '').toLowerCase()
    check('B1 POST 预检放行', pre.status === 200 && allowMethods.includes('POST'), `${pre.status} ${allowMethods}`)
    check('B1 content-type 预检放行', allowHeaders.includes('content-type'), allowHeaders)
    const denied = await fetch(`${ENGINE}/api/media/playback-window`, {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'PROPFIND' },
    })
    const denyMethods = (denied.headers.get('access-control-allow-methods') || '').toUpperCase()
    check('B1 反向证伪：未登记方法仍被拒', !denyMethods.includes('PROPFIND'), denyMethods || '(no allow-methods)')

    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP, { timeout: 60000 })
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('B2 app 已挂载', navs > 0, `nav=${navs}`)

    const browserPost = await page.evaluate(async (base, origin, payload) => {
      try {
        const res = await fetch(`${base}/api/media/playback-window`, {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        return { reached: true, status: res.status, body: await res.json() }
      } catch (e) {
        return { reached: false, message: String(e) }
      }
    }, ENGINE, ORIGIN, { focus: GHOST_IDS[0], items: GHOST_IDS })
    check('B2 页面内跨源 POST 真的到达服务端', browserPost.reached, JSON.stringify(browserPost))
    check('B2 页面内 POST 返回 200', browserPost.status === 200, `status=${browserPost.status}`)

    // ── C. UI 接线：一次声明，零个逐个 bake ───────────────────────
    const series = await jsonRequest('/api/media/series')
    const candidates = (series.body && (series.body.items || series.body.series)) || []
    const fixture = candidates.find((s) => (s.episodeCount || s.episodes || 0) >= 2) || candidates[0]
    check('C1 有可打开的剧集夹具', !!fixture && fixture.id != null, fixture ? `id=${fixture.id}` : 'none')

    await page.evaluate(() => {
      window.__bug844Calls = { declared: 0, bakes: 0 }
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        if (url.includes('/api/media/playback-window') && (init?.method || 'GET').toUpperCase() === 'POST') {
          window.__bug844Calls.declared += 1
        }
        if (url.includes('/api/media/items/') && url.includes('bake=1')) window.__bug844Calls.bakes += 1
        return orig(input, init)
      }
    })
    const opened = await page.evaluate((sid) => {
      const hook = window.__origPanel
      if (!hook || typeof hook.openSeries !== 'function') return 'no-hook'
      hook.openSeries(sid)
      return 'ok'
    }, fixture.id)
    check('C2 按 id 打开剧集详情', opened === 'ok', String(opened))
    const picker = await waitFor(page, '[data-testid="episode-picker"]', 20000)
    check('C2 详情已渲染', picker > 0, `picker=${picker}`)
    await new Promise((r) => setTimeout(r, 1500))
    const calls = await page.evaluate(() => window.__bug844Calls)
    check('C3 打开详情只发 1 次窗口声明', calls.declared === 1, JSON.stringify(calls))
    check('C3 不再逐个发 ?bake=1', calls.bakes === 0, JSON.stringify(calls))
    const errs = (page.pageErrors() || []).filter((e) => !/favicon/i.test(String(e)))
    check('C4 页面无未捕获错误', errs.length === 0, errs.slice(0, 2).join(' | ') || 'none')
  } finally {
    if (browser) await browser.close()
  }

  console.log(`\n[verify] PASS — BUG-844 播放窗口 ${checks}/${checks}`)
})().catch((e) => {
  console.error('\n[verify] FAIL — ' + (e && e.message ? e.message : e))
  process.exit(1)
})
