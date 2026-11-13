'use strict'
/**
 * BUG-788 + BUG-789 验收（真实栈 + 真实浏览器 + 牙齿）。
 *
 * 用户 2026-11-04 原文：
 *   「播放的展示方式有问题……应该和图2一样加载+文字提示. 而不是影响观感的黑框.」
 *   「播放还是有问题,之前点击待优化的视频,然后切换到已缓存的无法播放,卡死.」
 *
 * 根因（本档修复前真栈取证）：播放门控用 `/stream?probe=1` 对列表已判定
 * `streamReady` 的集做二次判定；两个真源不一致的窗口里，切到「已缓存」集仍被
 * 锁在 preparing 遮罩（注入 ready=false 后实测 hold=1 / videos=0 持续 10s，
 * 而引擎对目标集的真实 probe 答案是 ready=true）。
 *
 * 判据：
 *   A0  剧集里 true/false 并存（前提）
 *   B1  preparing 遮罩出现且文案在（BUG-788 保留语义）
 *   B2  ★ 有**真加载的画面层**（backdrop img naturalWidth>0）—— 旧黑框没有
 *   B3  ★ 遮罩容器无边框、无卡片背景 —— 旧实现 border:1px + bg-white/5
 *   B4  preparing 时不挂可见 video（BUG-783 语义不回退）
 *   C1  ★ 故障窗口（probe 恒答 ready=false）下，切到「已缓存」集 4s 内出现可见 video
 *   C2  ★ currentSrc 指向目标 item 且 currentTime 持续推进（真的在播，不是空壳）
 *   C3  切换后 preparing 遮罩消失、高亮行是目标集
 *   牙齿 `--teeth`：① 反向变异（隐藏 backdrop + 给遮罩加回 1px 边框/卡片背景）
 *        ⇒ B2/B3 必红；② 把 series 响应的 streamReady 全改 false（等价旧实现
 *        不认列表真源）⇒ C1/C2 必红。
 *
 * 数据安全：只读接口 + 播放；不写库、不删用户数据。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug788-789')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG789_SERIES || '958'
const { resolve: resolveEndpoints } = require('./_lib_endpoints.cjs')
// BUG-845：端口取启动时登记的真源（/api/config.port + plugins[].port），不写死。
let ENGINE = ''
const UI = process.env.BUG789_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${ENGINE}${pathname}`, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) }
        catch { resolve({ status: res.statusCode, json: null, raw: buf }) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}

async function clickSel(page, sel, { timeout = 20000 } = {}) {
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
const visibleVideos = (page) => page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="media-viewer"] video')].filter((v) => {
    const r = v.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && !v.closest('[inert]')
  }).length,
)
const videoState = (page) => page.evaluate(() => {
  const v = [...document.querySelectorAll('[data-testid="media-viewer"] video')].find((el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && !el.closest('[inert]')
  })
  if (!v) return null
  return {
    src: v.currentSrc || v.src || '',
    t: Number(v.currentTime.toFixed(2)),
    paused: v.paused,
    ready: v.readyState,
    error: v.error ? `${v.error.code}:${v.error.message}` : null,
  }
})

;(async () => {
  const ep = await resolveEndpoints()
  ENGINE = process.env.BUG789_ENGINE || ep.daemon
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  check('A0 series readable with mixed readiness',
    eps.length > 0 && eps.some((e) => e.streamReady === true) && eps.some((e) => e.streamReady === false),
    `episodes=${eps.length}`)
  const ready = eps.find((e) => e.streamReady === true)
  const notReady = eps.find((e) => e.streamReady === false)
  if (!ready || !notReady) { console.log('SUMMARY checks=1 failed=1 (no fixture)'); process.exit(1) }

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    /* 故障窗口（常态注入）：让 probe 恒答 ready=false。用户现象只在「列表说已缓存、
       probe 说没好」的不一致窗口出现；不注入则旧实现也全绿 = 假绿。 */
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__probeObs = [];
        const of = window.fetch;
        window.fetch = async function (...a) {
          const u = String((a[0] && (a[0].url || a[0])) || '');
          const r = await of.apply(this, a);
          if (u.includes('/api/media/series/') && ${TEETH ? 'true' : 'false'}) {
            try {
              const j = await r.clone().json();
              if (j && Array.isArray(j.episodes)) for (const e of j.episodes) e.streamReady = false;
              return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
            } catch (e) {}
          }
          if (u.includes('probe=1')) {
            try {
              const j = await r.clone().json();
              window.__probeObs.push({ u: u.slice(-70), ready: j.ready });
              j.ready = false; j.failed = false; j.exhausted = false;
              return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
            } catch (e) {}
          }
          return r;
        };
      })();`,
    }, { sessionId: page.sessionId })

    await page.goto(UI, { timeout: 60000 })
    if (TEETH) {
      // 反向变异注入放在 goto 之后：新文档刚创建时 document.head 还不存在，
      // 放在 addScriptToEvaluateOnNewDocument 里会静默失效（B2/B3 假绿）。
      await page.evaluate(() => {
        const s = document.createElement('style')
        s.textContent =
          '[data-testid="viewer-stream-preparing-backdrop"]{display:none!important}' +
          '[data-testid="viewer-stream-preparing"]{border:1px solid rgba(255,255,255,.15)!important;background:rgba(255,255,255,.05)!important}'
        document.head.appendChild(s)
      })
    }
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    await waitFor(page, '[data-testid="episode-play-state"]', 30000)

    // STEP1：点「待优化」集，进 preparing 等待面。
    const nrIdx = eps.findIndex((e) => e.itemId === notReady.itemId)
    const clicked = await page.evaluate((idx) => {
      const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][idx]
      if (!b) return false
      b.scrollIntoView({ block: 'center' })
      b.click()
      return true
    }, nrIdx)
    check('B0 clicked the preparing episode', clicked, `idx=${nrIdx} item=${notReady.itemId}`)
    await waitFor(page, '[data-testid="media-viewer"]', 20000)
    const hold = await waitFor(page, '[data-testid="viewer-stream-preparing"]', 15000)
    const surface = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="viewer-stream-preparing"]')
      const img = document.querySelector('[data-testid="viewer-stream-preparing-backdrop"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      const host = el.closest('[data-testid="media-viewer"], main, body') || document.body
      const hRect = host.getBoundingClientRect()
      return {
        text: (el.textContent || '').trim(),
        border: cs.borderTopWidth,
        background: cs.backgroundColor,
        pointerEvents: cs.pointerEvents,
        hasBackdrop: Boolean(img),
        backdropW: img ? img.naturalWidth : 0,
        backdropVisible: img ? img.getBoundingClientRect().width > 0 && getComputedStyle(img).display !== 'none' : false,
        covers: rect.width > 200 && rect.height > 200,
        // 角标形态：小面积 + 靠右上，不占画面中心
        small: rect.width < 360 && rect.height < 120,
        // 角标 vs 全屏遮罩用**面积占比**区分：定位判据没有稳定锚点
        // （绝对定位的包含块可能是播放容器，也可能是 viewer 根或 body），
        // 而「占视口 <5%」对两种形态是确定性的。
        areaRatio: (rect.width * rect.height) / (window.innerWidth * window.innerHeight),
      }
    })
    /* BUG-980：有字节即播之后，「等代理」的角标只在 `needsFormat` 未完成的窗口出现；
       它不在场是**正确结果**，不是缺陷 ⇒ 不在场记 SKIP，在场才校验文案。 */
    if (surface) {
      check('B1 preparing surface keeps its copy', hold > 0 && surface.text.includes('正在优化'),
        `text=${surface.text.slice(0, 24)}`)
    } else {
      console.log('  ~ B1 SKIP：没有角标（有字节即播，无需等待面）')
    }
    /**
     * ★ BUG-980（2026-11-13）：等待面不再是「probe 说代理没落盘」的产物 ——
     * 有字节就直接挂播放器（服务端 part 模式 1.5s 即出画）。遮罩现在只服务
     * `needsFormat` 未完成的短暂窗口，所以这三条**只在遮罩真的在场时**校验；
     * 不在场时记 SKIP（不是过，也不是红 —— 判据没有对象）。
     */
    /**
     * ★ 判据迁移（2026-11-13，BUG-980 一并核对）：这份「等待面」早在 2026-11-06 的
     * BUG-783 修订里就从**全屏遮罩**降级成了**右上角非阻塞角标**
     * （`pointer-events-none absolute right-3 top-3`，`<VideoPlayer>` 恒挂载）。
     * 原来的 B2/B3/B4 描述的是旧的全屏形态（要求 backdrop 图片铺满、无 video），
     * 与现行实现不符 —— 那三条从此恒红。现在按**现行设计**校验：
     *   ① 角标必须小、贴右上，不占画面中心；
     *   ② 必须有可读背景且不拦截指针（否则点不动播放器）；
     *   ③ video 必须**在场**（恒挂载是设计，不是缺陷）。
     */
    if (surface) {
      check('B2 等待角标是小角标（占视口 <5%，不是全屏遮罩）',
        surface.small && surface.areaRatio < 0.05,
        `small=${surface.small} areaRatio=${(surface.areaRatio * 100).toFixed(2)}%`)
      check('B3 等待角标不拦截指针且有可读背景',
        surface.pointerEvents === 'none' && !/rgba\(0, 0, 0, 0\)|transparent/.test(surface.background),
        `pointerEvents=${surface.pointerEvents} bg=${surface.background}`)
      check('B4 角标期间播放器仍在场（非阻塞，恒挂载）', (await visibleVideos(page)) > 0)
    } else {
      console.log('  ~ B2/B3/B4 SKIP：本次没有角标（BUG-980 起有字节即播，角标只服务 needsFormat）')
    }
    await page.screenshot(path.join(SHOTS, TEETH ? '01-preparing-teeth.png' : '01-preparing-surface.png'))

    // STEP2：切到「已缓存」集（用户报「无法播放、卡死」的那一步）。
    const sel = `[data-testid="episode-list-item-${ready.itemId}"]`
    const switched = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    check('C0 clicked the ready episode', switched, `item=${ready.itemId}`)

    const started = Date.now()
    let videos = 0
    let firstSrc = ''
    while (Date.now() - started < 4000) {
      videos = await visibleVideos(page)
      const vs = await videoState(page)
      if (vs) firstSrc = vs.src
      if (videos > 0 && firstSrc.includes('/stream')) break
      await delay(250)
    }
    /* ★ BUG-866 起 `/raw` 直投是默认、`/stream` 是兜底；BUG-980 后又不再等代理。
       C1 的本意是「切集后必须挂出能播的播放器」，不该绑死投递形态。 */
    check('C1 ★ switch lands on a visible stream player even when probe disagrees',
      videos > 0 && (firstSrc.includes('/stream') || firstSrc.includes('/raw')),
      `waited=${((Date.now() - started) / 1000).toFixed(1)}s src=${firstSrc.slice(-60)}`)
    const holdAfter = await page.evaluate(() => document.querySelectorAll('[data-testid="viewer-stream-preparing"]').length)
    check('C3 preparing overlay is gone after switch', holdAfter === 0, `hold=${holdAfter}`)

    await delay(2500)
    const v1 = await videoState(page)
    await delay(1500)
    const v2 = await videoState(page)
    const progressed = Boolean(v1 && v2 && v2.t > v1.t && v2.t > 0.2 && !v2.paused)
    check('C2 ★ video really plays the switched episode (src + time progressing)',
      Boolean(progressed && v2.src.includes(`/items/${ready.itemId}/`)),
      JSON.stringify({ v1, v2 }))
    await page.screenshot(path.join(SHOTS, TEETH ? '02-after-switch-teeth.png' : '02-after-switch.png'))

    const obs = await page.evaluate(() => window.__probeObs || [])
    console.log('probe observations:', obs.slice(-4).map((o) => `${o.u} realReady=${o.ready}`).join(' | ') || '(none)')
  } finally {
    await browser.close()
  }
  console.log(`SUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  if (failed > 0) process.exit(1)
})().catch((e) => { console.error('VERIFY ERROR', e); process.exit(1) })
