'use strict'
/**
 * BUG-795 / BUG-1048 快速切集验收（真栈 + 零依赖 CDP + 真 A/B 牙齿）。
 *
 * 用户 2026-11-13 原文：「播放视频,几个视频之间快速切换跳转时,会出现视频卡死,然后一直转圈圈.」
 * 用户 2026-11-18 复报（BUG-1048）：「跳转下一段出现读取进度圈……要像正常视频一样流畅。」
 *
 * BUG-795 修的是「切集时拿上一集 ffprobe 结论选源」：结论按 item id 键控，
 * 新集未探到时按「取不到 = 默认可试直投」处理（BUG-866/886/1047）。
 * 但当时同时把结论当成了播放器挂载闸门 `(!needsFormat || fmt !== undefined)`，
 * 每次切段先卸载 <VideoPlayer>、销毁 A/B 双槽缓冲，等 /format 回来再冷启动 ——
 * 这正是 BUG-1048 用户看到的进度圈。BUG-1048 把探测降级为非阻塞后台修正：
 * 播放器恒挂载、格式按 item id 同步缓存、预载 URL 与实际选源对齐。
 *
 * 判据：
 *   A0 真栈剧集 ≥3 集，且详情页/播放器锚点在场（防打到空气恒绿）
 *   A1 warm 窗口第 1 集真的挂出播放器
 *   B1 ★ 快速切集全程播放器不断挂载，且不再出现 seed 集的旧源
 *   B1b ★ 切段窗口内 `viewer-stream-preparing` / `player-buffering` 恒为 0（用户要的「无进度圈」）
 *   B2 ★ 切集仍会作废在途 /format（保留 BUG-795 的防串源牙齿），下一站预载也会探测
 *   B3 ★ 最终播放器 src 属于当前集，两个进度圈都不出现
 *
 * 牙齿 `--teeth`：CDP `Fetch` 在网络层把 vite 服务的 `MediaViewer.tsx` 模块装回
 * 「fmt 未定就不渲染 VideoPlayer」的旧闸门（B1 必红），不是 CSS 假牙。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')
const { resolve: resolveEndpoints } = require('./_lib_endpoints.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug795')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.UI || 'http://127.0.0.1:5180/'
let ENGINE = ''
const SERIES = process.env.BUG795_SERIES || '958'
const TEETH = process.argv.includes('--teeth')
const MODULE_PATH = '/src/components/MediaViewer.tsx'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function getText(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { timeout: 12000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => resolve({ status: res.statusCode, text: buf }))
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')) })
  })
}
async function getJson(pathname) {
  const r = await getText(`${ENGINE}${pathname}`)
  try { return JSON.parse(r.text) } catch { return null }
}
async function clickSel(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await delay(250)
  }
  return false
}
async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}
const videoState = (page) => page.evaluate(() => {
  const v = [...document.querySelectorAll('[data-testid="media-viewer"] video')].find((el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && !el.closest('[inert]')
  })
  if (!v) return null
  return { src: v.currentSrc || v.src || '', t: Number(v.currentTime.toFixed(2)),
    paused: v.paused, ready: v.readyState, error: v.error ? `${v.error.code}` : null }
})
/** BUG-1048：两个进度圈都算「读取进度圈」——角落角标与居中大圈一个都不许出现。 */
const preparing = (page) => page.evaluate(() =>
  document.querySelectorAll('[data-testid="viewer-stream-preparing"],[data-testid="player-buffering"]').length)

/**
 * 把 vite 转译后的 MediaViewer 反变异成「fmt 未定不渲染播放器」的旧闸门
 * （真 A/B，不是 CSS 假牙）。BUG-1048 把闸门删了；装回去后 hang 窗口下
 * fmt 恒 undefined，B1（播放器不卸载）必红。
 */
function oldModule(src) {
  const anchor = 'jsxDEV(\n                VideoPlayer,\n                {\n                  src: cur.src,'
  if (!src.includes(anchor)) {
    throw new Error('teeth 反变异锚点缺失: VideoPlayer props（vite 模块形状变了，脚本必须同步更新）')
  }
  return src.replace(anchor,
    "jsxDEV(\n                fmt === void 0 ? 'div' : VideoPlayer,\n                {\n                  src: cur.src,")
}

async function main() {
  const ep = await resolveEndpoints()
  ENGINE = process.env.BUG795_ENGINE || ep.daemon
  const detail = await getJson(`/api/media/series/${SERIES}`)
  const eps = (detail && detail.episodes) || []
  const ids = eps.filter((e) => e && e.itemId != null).map((e) => Number(e.itemId))
  check('A0 真栈剧集有多个可切换集', ids.length >= 3, `series=${SERIES} episodes=${ids.length} ids=${ids.slice(0, 5).join(',')}`)
  if (ids.length < 3) { console.log(`\nSUMMARY checks=${checks} failed=${failed}`); process.exit(1) }

  let oldSrc = null
  if (TEETH) {
    const mod = await getText(new URL(MODULE_PATH, UI).toString())
    if (mod.status !== 200) throw new Error(`vite 模块不可读: HTTP ${mod.status}`)
    oldSrc = oldModule(mod.text)
  }

  const browser = await cdp.launch()
  let offFetch = () => {}
  try {
    const page = await browser.newPage()

    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__fmt = { mode: 'warm', calls: [], hangs: 0, aborts: 0 };
        const of = window.fetch;
        window.fetch = async function (...a) {
          const u = String((a[0] && (a[0].url || a[0])) || '');
          const m = u.match(/\\/api\\/media\\/items\\/(\\d+)\\/format(?:\\?|$)/);
          if (m) {
            const id = Number(m[1]);
            window.__fmt.calls.push({ id, at: Date.now(), mode: window.__fmt.mode });
            if (window.__fmt.mode === 'warm') {
              return new Response(JSON.stringify({ available: false }), {
                status: 200, headers: { 'content-type': 'application/json' } });
            }
            window.__fmt.hangs += 1;
            // 永不自行 resolve；只有外部 abort（超时 / 切集）才 reject，
            // 与新实现 AbortController 真取消的语义对齐。
            return new Promise((_, reject) => {
              const sig = a[1] && a[1].signal;
              const onAbort = () => {
                window.__fmt.aborts += 1;
                reject(new DOMException('Aborted', 'AbortError'));
              };
              if (!sig) return;
              if (sig.aborted) return onAbort();
              sig.addEventListener('abort', onAbort, { once: true });
            });
          }
          return of.apply(this, a);
        };
      })();`,
    }, { sessionId: page.sessionId })

    if (TEETH) {
      await page.conn.send('Fetch.enable', {
        patterns: [{ urlPattern: '*MediaViewer.tsx*', requestStage: 'Request' }],
      }, { sessionId: page.sessionId })
      offFetch = page.conn.on('Fetch.requestPaused', async (p) => {
        if (p.sessionId && p.sessionId !== page.sessionId) return
        try {
          if (p.request.url.includes('MediaViewer.tsx')) {
            await page.conn.send('Fetch.fulfillRequest', {
              requestId: p.requestId, responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'text/javascript; charset=utf-8' },
                { name: 'Cache-Control', value: 'no-store' },
              ],
              body: Buffer.from(oldSrc, 'utf8').toString('base64'),
            }, { sessionId: page.sessionId })
          } else {
            await page.conn.send('Fetch.continueRequest', { requestId: p.requestId }, { sessionId: page.sessionId })
          }
        } catch (e) { /* 页面已关闭时静默收尾 */ }
      })
    }

    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(800)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    const rows = await waitFor(page, '[data-testid="episode-row-play"]', 30000)
    check('A0b 剧集详情页真实渲染且行锚点在场', rows >= 3, `rows=${rows}`)

    // ---- warm：第 1 集必须真的挂出播放器，并留下一个「已定」的 ffprobe 结论 ----
    const seedId = ids[0]
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-row-play"]')
      if (b) { b.scrollIntoView({ block: 'center' }); b.click() }
    })
    const seedStart = Date.now()
    let seed = null
    while (Date.now() - seedStart < 12000) {
      seed = await videoState(page)
      if (seed && seed.src.includes(`/items/${seedId}/`)) break
      await delay(250)
    }
    check('A1 warm 窗口第 1 集真的挂出播放器（残留值的起点）',
      Boolean(seed && seed.src.includes(`/items/${seedId}/`)),
      JSON.stringify({ seedId, seed: seed ? seed.src.slice(-64) : null }))

    // ---- hang：快速连续切集，检查跨集复用与有界等待 ----
    await page.evaluate(() => { window.__fmt.mode = 'hang'; window.__fmt.calls = []; window.__fmt.hangs = 0; window.__fmt.aborts = 0 })
    const chain = [1, 2, 3].filter((i) => i < ids.length)
    for (const idx of chain) {
      await page.evaluate((i) => {
        const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][i]
        if (b) { b.scrollIntoView({ block: 'center' }); b.click() }
      }, idx)
      await delay(220)
    }
    const finalId = ids[chain[chain.length - 1]]

    // BUG-1048：固定采样次数，避免真栈忙时 CDP 往返把 3s 窗口吃成 1 个样本。
    const early = []
    for (let i = 0; i < 6; i++) {
      early.push({ at: i * 400, v: await videoState(page), hold: await preparing(page) })
      await delay(400)
    }
    const earlyClean = early.length >= 3
      && early.every((s) => s.v !== null)
      && early.every((s) => !s.v.src.includes(`/items/${seedId}/`))
    check('B1 ★ 快速切集全程播放器不卸载、不回退 seed 集旧源', earlyClean,
      early.map((s) => `${s.at}ms:${s.v ? s.v.src.match(/items\/(\d+)/)?.[1] ?? '?' : 'none'}/hold=${s.hold}`).join(' '))
    check('B1b ★ 切段窗口内两个进度圈恒为 0（BUG-1048 流畅性）',
      early.every((s) => s.hold === 0), `holds=[${early.map((s) => s.hold).join(',')}]`)

    const obs = await page.evaluate(() => ({
      calls: window.__fmt.calls.slice(), hangs: window.__fmt.hangs, aborts: window.__fmt.aborts,
    }))
    check('B2 ★ 切集真的发出多条 /format 且作废了在途请求',
      obs.hangs >= 2 && obs.aborts >= 1,
      `calls=${obs.calls.map((c) => c.id).join(',')} hangs=${obs.hangs} aborts=${obs.aborts}`)

    // ---- 4s 有界等待之后必须放行，不得无限转圈 ----
    const boundStart = Date.now()
    let settled = null
    while (Date.now() - boundStart < 8000) {
      settled = await videoState(page)
      if (settled && settled.src.includes(`/items/${finalId}/`)) break
      await delay(250)
    }
    const holdAfter = await preparing(page)
    check('B3 ★ 播放器 src 属于当前集、两个进度圈都不出现',
      Boolean(settled && settled.src.includes(`/items/${finalId}/`) && holdAfter === 0),
      JSON.stringify({ finalId, src: settled ? settled.src.slice(-64) : null, holdAfter }))
    check('B3b 当前集的 /format 探测确实发生过（防恒绿）',
      obs.calls.some((c) => c.id === finalId), `ids=[${obs.calls.map((c) => c.id).join(',')}]`)

    await page.screenshot(path.join(SHOTS, TEETH ? '02-fast-switch-teeth.png' : '02-fast-switch.png'))
    fs.writeFileSync(path.join(SHOTS, TEETH ? 'trace-fast-teeth.json' : 'trace-fast.json'),
      JSON.stringify({ teeth: TEETH, series: SERIES, seedId, finalId, early, obs, settled }, null, 2))
  } finally {
    offFetch()
    await browser.close()
  }
  console.log(`\nSUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(2) })
