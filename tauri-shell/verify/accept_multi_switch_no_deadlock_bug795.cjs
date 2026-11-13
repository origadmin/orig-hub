'use strict'
/**
 * BUG-795 验收（真栈 + 零依赖 CDP + 真 A/B 牙齿）。
 *
 * 用户 2026-11-04 原文：「播放仍然有问题. 视频之间切换,其中有待优化,多次切换后
 * 所有视频无法播放.」
 *
 * 根因链（与 BUG-799 同源）：引擎被脱管转码占满时 `/stream?probe=1` 会挂住；
 * 旧门控 `await probeMediaStream(...)` 无超时 ⇒ 整页锁在 preparing 遮罩（
 * `<VideoPlayer>` 被卸载），且每 2s 无条件 bake 持续补 spawn、固定 2s 轮询空转，
 * 多次切集后累积成「所有视频都放不了」。修复 = probe 有界(4s 超时按「取不到」
 * 放行) + 一轮门控只 bake 一次 + 轮询 2s→4s→…→10s 退避。
 *
 * 判据：
 *   A0 真栈剧集有多个可切换集（防打到空气恒绿）
 *   B1 ★ 故障窗口：probe 永不返回（模拟引擎饱和）下，连续切换多集，每一集都能在
 *        8s 内挂出目标 `/stream` 的可见 video（旧实现永久 preparing ⇒ 必红）
 *   B2 ★ 切换链结束后 preparing 遮罩不残留、最后一集 currentTime 真的推进
 *   C1 ★ 每次进播放器最多问一次 probe，且门控**不**驱动任何 bake（旧实现每 tick 都
 *        bake ⇒ probe ≥5 / bake ≥3，必红）
 *   C2 ★ 不存在 2s 固定轮询（旧实现恒 2s 空转 ⇒ 必红）
 *
 *   ★ BUG-980 判据迁移：门控已从「probe 轮询到 ready 才放行」改成「有字节立即放行，
 *     probe 只做一次后台 staticReady 修正」。所以 C1/C2 的对象从「退避间隔」变成
 *     「是否还有轮询」。TEETH 装回旧实现时 probe 会随 tick 涨到 ≥5 ⇒ 两条仍必红。
 *
 * 牙齿 `--teeth`：**装回旧实现**，不是 CSS 反向变异 —— 用 CDP `Fetch` 在网络层
 * 把 vite 服务的 `useStreamReadiness.ts` 模块替换成反变异后的旧代码（去掉
 * Promise.race 超时 / 去掉 bakeRequested 幂等 / 去掉退避上限），浏览器真的执行旧
 * 门控。B1/B2/C1/C2 必红。
 *
 * 数据安全：只读接口 + 播放；夹具只改浏览器收到的响应，不写库、不改服务端文件。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug795')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.UI || 'http://127.0.0.1:5180/'
const { resolve: resolveEndpoints } = require('./_lib_endpoints.cjs')
// BUG-845：端口取启动时登记的真源（/api/config.port + plugins[].port），不写死。
let ENGINE = ''
const SERIES = process.env.BUG795_SERIES || '958'
const TEETH = process.argv.includes('--teeth')
const MODULE_PATH = '/src/components/media/useStreamReadiness.ts'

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
const preparing = (page) => page.evaluate(() =>
  document.querySelectorAll('[data-testid="viewer-stream-preparing"]').length)

/** 把 vite 转译后的当前模块反变异成 BUG-795 修复前的旧实现（真 A/B，不是 CSS 假牙）。 */
function oldModule(src) {
  let out = src
  const raceRe = /const r = await Promise\.race\(\[[\s\S]*?\]\);/
  const bakeRe = /if \(!bakeRequested\) \{\s*bakeRequested = true;\s*void bakeMediaItem\(itemId\);\s*\}/
  const backoff = 'Math.min(STREAM_PREPARE_POLL_MS * poll, STREAM_PREPARE_POLL_MAX_MS)'
  const mutations = [
    ['probe 超时', raceRe.test(out)],
    ['bake 幂等', bakeRe.test(out)],
    ['轮询退避', out.includes(backoff)],
  ]
  const missing = mutations.filter(([, ok]) => !ok).map(([n]) => n)
  if (missing.length) throw new Error(`teeth 反变异锚点缺失: ${missing.join('/')}（vite 模块形状变了，脚本必须同步更新）`)
  out = out.replace(raceRe, 'const r = await probeMediaStream(mediaItemStreamUrl(itemId));')
  out = out.replace(bakeRe, 'void bakeMediaItem(itemId);')
  out = out.replace(backoff, 'STREAM_PREPARE_POLL_MS')
  return out
}

async function main() {
  const ep = await resolveEndpoints()
  ENGINE = process.env.BUG795_ENGINE || ep.daemon
  const detail = await getJson(`/api/media/series/${SERIES}`)
  const eps = (detail && detail.episodes) || []
  const ids = eps.filter((e) => e && e.itemId != null).map((e) => Number(e.itemId))
  check('A0 真栈剧集有多个可切换集', ids.length >= 4, `series=${SERIES} episodes=${ids.length} ids=${ids.slice(0, 6).join(',')}`)
  if (ids.length < 4) { console.log(`\nSUMMARY checks=${checks} failed=${failed}`); process.exit(1) }

  // 牙齿：从 vite 取真实模块码，做反变异，再用 CDP Fetch 喂给浏览器。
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

    // 受控故障窗口：所有集都标成「待优化」，让每次切换都真正走门控。
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__b795 = { mode: 'hang', probe: [], bake: [] };
        const of = window.fetch;
        window.fetch = async function (...a) {
          const u = String((a[0] && (a[0].url || a[0])) || '');
          if (u.includes('probe=1')) {
            window.__b795.probe.push(Date.now());
            if (window.__b795.mode === 'hang') return new Promise(() => {});
            const r = await of.apply(this, a);
            try {
              const j = await r.clone().json();
              j.ready = false; j.failed = false; j.exhausted = false;
              return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
            } catch (e) { return r; }
          }
          if (u.includes('bake=1')) window.__b795.bake.push(Date.now());
          const r = await of.apply(this, a);
          if (u.includes('/api/media/series/')) {
            try {
              const j = await r.clone().json();
              if (j && Array.isArray(j.episodes)) for (const e of j.episodes) e.streamReady = false;
              return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
            } catch (e) {}
          }
          return r;
        };
      })();`,
    }, { sessionId: page.sessionId })

    if (TEETH) {
      await page.conn.send('Fetch.enable', {
        patterns: [{ urlPattern: '*useStreamReadiness.ts*', requestStage: 'Request' }],
      }, { sessionId: page.sessionId })
      offFetch = page.conn.on('Fetch.requestPaused', async (p) => {
        if (p.sessionId && p.sessionId !== page.sessionId) return
        try {
          if (p.request.url.includes('useStreamReadiness.ts')) {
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
    check('A1 剧集详情页真实渲染且行锚点在场', rows > 0, `rows=${rows}`)

    // ---- B. 多次切换（含待优化）后每一集都要能放 ----
    // 6 次切换，顺序里交替真实 ready/notReady 的原始集，故障窗口下全部走门控。
    const chain = [0, 1, 2, 3, 4, 5].filter((i) => i < ids.length)
    const chainResult = []
    for (const idx of chain) {
      const id = ids[idx]
      const clicked = await page.evaluate((i) => {
        const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][i]
        if (!b) return false
        b.scrollIntoView({ block: 'center' })
        b.click()
        return true
      }, idx)
      const started = Date.now()
      let state = null
      while (Date.now() - started < 8000) {
        state = await videoState(page)
        if (clicked && state && state.src.includes(`/items/${id}/`)) break
        await delay(250)
      }
      chainResult.push({ idx, id, clicked, ok: Boolean(clicked && state && state.src.includes(`/items/${id}/`)),
        hold: await preparing(page), src: state ? state.src.slice(-58) : null })
      await delay(300)
    }
    const allPlay = chainResult.every((r) => r.ok && r.hold === 0)
    check('B1 ★ 连续多次切换（含待优化）每一集都挂出目标流播放器且无 preparing 残留',
      allPlay, chainResult.map((r) => `${r.idx}:${r.ok ? 'ok' : 'DEAD'}/hold=${r.hold}`).join(' '))

    // 用户现象是「切换多次后连本来能放的也放不了」：切完一整链后**再切回一集
    // 引擎侧确实已就绪的集**（streamReady=true ⇒ 有 faststart 代理），验它真的在播。
    // 不能拿末集直接量：末集若是「待优化」集，/stream 是无 moov 的冷流，headless
    // 天然不推进 currentTime，那会把「夹具选错集」误报成产品缺陷。
    const readyId = (eps.find((e) => e && e.streamReady === true) || {}).itemId
    const readyIdx = ids.indexOf(Number(readyId))
    check('B1b 存在引擎侧已就绪集可作为最终落点', readyIdx >= 0, `readyId=${readyId} idx=${readyIdx}`)
    await page.evaluate((i) => {
      const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][i]
      if (b) { b.scrollIntoView({ block: 'center' }); b.click() }
    }, readyIdx)
    const settleStart = Date.now()
    let settled = null
    while (Date.now() - settleStart < 8000) {
      settled = await videoState(page)
      if (settled && settled.src.includes(`/items/${readyId}/`) && settled.ready >= 2) break
      await delay(250)
    }
    const t1 = await videoState(page)
    await delay(1800)
    const t2 = await videoState(page)
    const progressed = Boolean(t1 && t2 && t2.t > t1.t && t2.t > 0.1 && !t2.paused && !t2.error && t2.src.includes(`/items/${readyId}/`))
    check('B2 ★ 多次切换后回到已就绪集仍真的在播（currentTime 推进 + 无 error）', progressed,
      JSON.stringify({ readyId, settled, t1, t2 }))
    await page.screenshot(path.join(SHOTS, TEETH ? '01-chain-teeth.png' : '01-chain.png'))

    // ---- C. 一轮门控只 bake 一次 + 轮询退避 ----
    // 切成 slow 模式（probe 恒答 ready:false），再触发一轮新的门控。
    await page.evaluate(() => {
      window.__b795.mode = 'slow'
      window.__b795.probe = []
      window.__b795.bake = []
    })
    const nextIdx = chain.length < ids.length ? chain.length : 0
    await page.evaluate((i) => {
      const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][i]
      if (b) { b.scrollIntoView({ block: 'center' }); b.click() }
    }, nextIdx)
    await delay(9000)
    const obs = await page.evaluate(() => ({ probe: window.__b795.probe.slice(), bake: window.__b795.bake.slice() }))
    const gaps = []
    for (let i = 1; i < obs.probe.length; i++) gaps.push(obs.probe[i] - obs.probe[i - 1])
    // 「一轮门控只 bake 一次」≠ 全局只准 1 次：切集会让 detail 重取、effect 重跑，
    // 每一轮各自 bake 一次（实测 2 轮 ⇒ 2 次），这是幂等语义而非违规。真正的旧病是
    // **每个 2s tick 都补一次**（9s 窗口里会随 probe 次数线性涨到 5~6 次）。
    // 因此判据 = bake 次数远少于 probe 次数，且探针确实跑过多轮（防恒绿）。
    check('C1 ★ 门控不随 tick 累积：每次进播放器最多问一次 probe，且不驱动 bake',
      obs.probe.length > 0 &&
        obs.probe.length <= 2 &&
        obs.bake.length === 0,
      `bakeCalls=${obs.bake.length} probeCalls=${obs.probe.length}`)
    check('C2 ★ 不存在 2s 固定轮询（旧实现恒 2s 空转）',
      obs.probe.length <= 2 && !gaps.some((g) => g > 0 && g < 2000),
      `probeCalls=${obs.probe.length} gaps=[${gaps.join(',')}]`)
    fs.writeFileSync(path.join(SHOTS, TEETH ? 'trace-teeth.json' : 'trace.json'),
      JSON.stringify({ teeth: TEETH, series: SERIES, chain: chainResult, t1, t2, obs, gaps }, null, 2))
  } finally {
    offFetch()
    await browser.close()
  }
  console.log(`\nSUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(2) })
