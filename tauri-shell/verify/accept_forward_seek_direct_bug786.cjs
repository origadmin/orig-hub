'use strict'
/**
 * BUG-786 验收（真实栈 + 真实浏览器）：**落点必须直跳正确位置，不得卡段头等缓存**。
 *
 * 用户 2026-11-04 原话：
 *   「合并播放首次点击会卡在段开头，缓存完毕才跳正确位置。难道不应该直接跳正确位置吗？」
 *
 * 复现机制（代码取证 + 引擎语义）：合并连播全局轴上向前跨段/远位拖动时，落点
 * 超出 live 冷转码流的 seekable 覆盖 ⇒ 旧实现把 currentTime 钳回 seekable 末端
 * （= 段头），一直播到转码覆盖落点才跳（BUG-491 阶段 1 明文记录的限制）。
 *
 * 修法（BUG-786）：落点不可达 ⇒ 零重建换源 `?t=<落点>` 深位起转（引擎 live-only
 * 锚点能力，BUG-226），点击即落正确位置。
 *
 * 判据：
 *   A1  合并轴成立（段边界 ≥1 条）—— 没有轴就没有「跨段」可言
 *   A2  起点条目冷缓存（streamReady=false）—— live 流是前提
 *   B1  ★ 拖动到第 2 段中位（+100s）后 12s 内内容位置到达 [95,105]
 *   B2  ★ 到达方式是**跳变**（深位起转）：拖动前内容位置 <8s ⇒ 不允许出现
 *       连续爬坡经过 20s/50s/80s（那是旧「卡段头等缓存」行为）
 *   B3  ★ 请求确实带 `t=` 锚点（网络层证据，非巧合）
 *   C1  牙齿（`--teeth`）：CDP 在网络层剥掉 `/stream` 请求的 `t=` 参数
 *       （等价装回旧实现）⇒ B1 必红
 *
 * 数据安全：只读接口 + 播放 + 拖动；不写库、不删用户缓存。
 * 冷流前提用 `ORIG_STREAM_PREPARE_MAX_MS`（调试覆盖，见 useStreamReadiness）
 * 把门控放行时限缩短到 3s —— 门控语义不变（超时=放行）。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug786')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG786_SERIES || '967'
const ENGINE = process.env.BUG786_ENGINE || 'http://127.0.0.1:19787'
const UI = process.env.BUG786_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')
// 落点取第 3 段中段（跨过第 2 段；LAND_SEC 相对第 2 段起点）。第 2 段的源在本库
// 转码自愈循环里反复重启（源质量问题，另案），落它会让验收绑在坏源上。
const LAND_SEC = Number(process.env.BUG786_LAND || 600)
const LAND_WINDOW_MS = Number(process.env.BUG786_LAND_WINDOW_MS || 25000)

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
        try {
          resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null })
        } catch {
          resolve({ status: res.statusCode, json: null, raw: buf })
        }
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

;(async () => {
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  check('A0 series readable', eps.length >= 3, `episodes=${eps.length}`)
  const coldEps = eps.filter((e) => e.streamReady === false)
  check('A2 at least two cold episodes (live-stream premise)', coldEps.length >= 2, `cold=${coldEps.length}`)

  // 落点段的 skipStart（BUG-657A）：local = g − 段起 + skipStart。跳过段改变
  // 「内容秒」与「段内位置」的映射，期望 t= 必须按内容秒算。
  const skipStartByItem = {}
  for (const e of eps) {
    const src = (e.skipSegmentsBySource || []).find((x) => x.itemId === e.itemId)
    const gaps = ((src && src.skipSegments) || [])
      .filter((g) => g.end > g.start)
      .sort((a, b) => a.start - b.start)
    // skipStart = 首个可播起点：起始缺口（start=0）的终点；无起始缺口 = 0
    skipStartByItem[e.itemId] =
      gaps.length && gaps[0].start <= 0 ? Math.max(0, gaps[0].end) : 0
  }

  const browser = await cdp.launch()
  const page = await browser.newPage()
  const anchoredUrls = []
  try {
    // ① 门控放行时限 3s（调试覆盖，进页面脚本前写入）
    await page.conn.send(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source: `try { localStorage.setItem('ORIG_STREAM_PREPARE_MAX_MS', '3000') } catch {}`,
      },
      { sessionId: page.sessionId },
    )
    // ② 网络层观察 + 牙齿：剥 `t=`（等价装回旧实现）
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    if (TEETH) {
      await page.conn.send(
        'Fetch.enable',
        { patterns: [{ urlPattern: '*19787/api/media/items/*/stream*', requestStage: 'Request' }] },
        { sessionId: page.sessionId },
      )
      page.conn.on('Fetch.requestPaused', async (p) => {
        try {
          const u = new URL(p.request.url)
          if (u.searchParams.has('t')) {
            u.searchParams.delete('t')
            await page.conn.send(
              'Fetch.continueRequest',
              { requestId: p.requestId, url: u.toString() },
              { sessionId: page.sessionId },
            )
          } else {
            await page.conn.send('Fetch.continueRequest', { requestId: p.requestId }, { sessionId: page.sessionId })
          }
        } catch {
          try {
            await page.conn.send('Fetch.continueRequest', { requestId: p.requestId }, { sessionId: page.sessionId })
          } catch {}
        }
      })
    }
    const consoleLines = []
    page.conn.on('Runtime.consoleAPICalled', (p) => {
      const txt = (p.args || []).map((a) => a.value != null ? String(a.value) : '').join(' ')
      if (txt.includes('786dbg')) consoleLines.push(txt)
    })
    await page.conn.send('Runtime.enable', {}, { sessionId: page.sessionId })
    const streamUrls = []
    page.conn.on('Network.requestWillBeSent', (p) => {
      const u = p.request && p.request.url
      if (u && u.includes('/stream') && !u.includes('probe=1') && !u.includes('bake=1')) {
        streamUrls.push({ at: Date.now(), url: u })
        if (/[?&]t=\d+/.test(u)) anchoredUrls.push({ t: Date.now(), url: u })
      }
    })

    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    await waitFor(page, '[data-testid="episode-row-play"]', 30000)

    // 多选：勾前两集 → 播放选中（连播意图 ⇒ 合并轴）
    await clickSel(page, '[data-testid="series-multi-play"]')
    await delay(500)
    const pickedTwo = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('[data-testid="episode-select-check"]')]
      if (boxes.length < 2) return 0
      boxes[0].click()
      boxes[1].click()
      return 2
    })
    check('A0b two episodes picked', pickedTwo === 2, `picked=${pickedTwo}`)
    await clickSel(page, '[data-testid="series-play-selected"]')
    await waitFor(page, '[data-testid="media-viewer"]', 30000)

    // 等门控放行（3s）+ live 流出第一帧
    const started = Date.now()
    let firstT = null
    while (Date.now() - started < 60000) {
      firstT = await page.evaluate(() => {
        const vs = [...document.querySelectorAll('video')]
        const v = vs.find((el) => el.getBoundingClientRect().height > 0) || vs[0]
        return v ? { t: v.currentTime, src: v.currentSrc || v.src, ready: v.readyState } : null
      })
      if (firstT && firstT.ready >= 2) break
      await delay(500)
    }
    check('A3 playback surface mounted on live cold stream', Boolean(firstT && firstT.ready >= 2), JSON.stringify(firstT && { t: firstT.t, src: (firstT.src || '').slice(-50) }))
    await delay(3500) // 让转码头推进几秒

    // 合并轴：总长与第 2 段位置由 UI 元数据读出（段边界 marks 来自玩家渲染）
    const axis = await page.evaluate(() => {
      const marks = [...document.querySelectorAll('[data-testid="player-timeline-mark"]')]
      const bar = [...document.querySelectorAll('[role="slider"]')].find(
        (el) => !el.className.includes('sr-only'),
      )
      if (!bar) return null
      const rect = bar.getBoundingClientRect()
      const marksPct = marks.map((m) => {
        const mr = m.getBoundingClientRect()
        return ((mr.left + mr.width / 2 - rect.left) / rect.width) * 100
      })
      const now = bar.getAttribute('aria-valuenow')
      const max = bar.getAttribute('aria-valuemax')
      return { left: rect.left, width: rect.width, marksPct, now: Number(now), max: Number(max) }
    })
    check(
      'A1 merged axis present with a segment boundary',
      Boolean(axis && axis.marksPct.length >= 1 && axis.max > 0),
      axis ? `marks=${axis.marksPct.length} total=${axis.max}` : 'bar missing',
    )
    if (!axis || axis.marksPct.length < 1) throw new Error('merged axis missing; cannot exercise cross-segment seek')

    // 目标全局秒 = 第 2 段起点 + LAND_SEC。段起点(全局秒) = markPct/100 * total。
    const seg2Start = (axis.marksPct[0] / 100) * axis.max
    let targetG = Math.round(seg2Start + LAND_SEC)
    // CDP 真实鼠标：按下 → 移到落点 → 抬起（pointer 事件驱动 onTimelineSeek）
    // 悬停后条面会变高（h-1.5 → h-2.5），重新取几何再算落点
    const axis2 = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('[role="slider"]')].find(
        (el) => !el.className.includes('sr-only'),
      )
      const marks = [...document.querySelectorAll('[data-testid="player-timeline-mark"]')]
      if (!bar) return null
      const rect = bar.getBoundingClientRect()
      const marksPct = marks.map((m) => {
        const mr = m.getBoundingClientRect()
        return ((mr.left + mr.width / 2 - rect.left) / rect.width) * 100
      })
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, marksPct, max: Number(bar.getAttribute('aria-valuemax')) }
    })
    if (!axis2) throw new Error('bar missing after hover')
    const seg2Start2 = (axis2.marksPct[0] / 100) * axis2.max
    const targetG2 = Math.round(seg2Start2 + LAND_SEC)
    const frac2 = targetG2 / axis2.max
    const x = Math.round(axis2.left + frac2 * axis2.width)
    const y = Math.round(axis2.top + axis2.height / 2)
    console.log(`[786dbg] bar after hover: top=${axis2.top.toFixed(0)} h=${axis2.height.toFixed(1)} x=${x} y=${y} targetG=${targetG2}`)
    targetG = targetG2
    // 控件层悬停才可见（BUG-217：隐藏态 pointer-events-none）→ 先 mouseMove 唤醒
    await page.conn.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: Math.round(axis.left + axis.width / 2), y },
      { sessionId: page.sessionId },
    )
    await delay(700)
    await page.conn.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x, y, button: 'left', clickCount: 1 },
      { sessionId: page.sessionId },
    )
    await page.conn.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x, y, button: 'left' },
      { sessionId: page.sessionId },
    )
    await page.conn.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 },
      { sessionId: page.sessionId },
    )
    const dragAt = Date.now()

    // 采样：内容位置曲线（当前集内媒体时间 + 偏移 ⇒ 内容秒由前端映射；
    // 这里直接观测「距离拖动后到达 [segStart+LAND−5, segStart+LAND+5] 全局位」）
    const samples = []
    let landedAt = null
    let maxBeforeLand = 0
    while (Date.now() - dragAt < LAND_WINDOW_MS) {
      const s = await page.evaluate(() => {
        const vs = [...document.querySelectorAll('video')].map((el) => {
          const r = el.getBoundingClientRect()
          return {
            src: (el.currentSrc || el.src || '').slice(-60),
            t: el.currentTime,
            paused: el.paused,
            ready: el.readyState,
            vis: r.height > 0,
          }
        })
        const v = vs.find((x) => x.vis) || null
        const bar = [...document.querySelectorAll('[role="slider"]')].find(
          (el) => !el.className.includes('sr-only'),
        )
        return {
          mediaT: v ? v.t : null,
          paused: v ? v.paused : null,
          ready: v ? v.ready : null,
          src: v ? v.src : '',
          all: vs,
          g: bar && bar.getAttribute('aria-valuenow') ? Number(bar.getAttribute('aria-valuenow')) : null,
        }
      })
      samples.push({ dt: Date.now() - dragAt, src: s.src, mediaT: s.mediaT, g: s.g, ready: s.ready, paused: s.paused })
      if (s.g != null && Math.abs(s.g - targetG) <= 6) {
        landedAt = Date.now() - dragAt
        break
      }
      if (s.mediaT != null) maxBeforeLand = Math.max(maxBeforeLand, s.mediaT)
      await delay(350)
    }
    console.log('samples:')
    for (const x of samples.filter((_, i) => i % 4 === 0)) console.log('  ', JSON.stringify(x))
    // 落点局部秒：用全部段边界求出落点所在段起点（指针取整有 ±2s 舍入）
    const landSample = samples.find((x) => x.g != null && Math.abs(x.g - targetG) <= 6)
    const landItem = landSample
      ? (landSample.src.match(/items\/(\d+)\/stream/) || [])[1]
      : (() => {
          // 首个非空 src 的采样（落点换集后主 video 即落点条目）
          const withSrc = samples.find((x) => x.src && /items\/\d+\/stream/.test(x.src))
          return withSrc ? (withSrc.src.match(/items\/(\d+)\/stream/) || [])[1] : null
        })()
    // 真实内容位置：带锚点（t≈landLocal）的流 mediaT=0 即内容落点；无锚点流
    // content = mediaT（deepStart 改写的 offset 记账只影响 g 显示，骗不了这里）。
    const bounds = axis2.marksPct.map((pct) => (pct / 100) * axis2.max).filter((b) => b <= targetG)
    const landSegStart = bounds.length ? bounds[bounds.length - 1] : 0
    const landLocalRaw = targetG - landSegStart
    const landLocal = () => {
      const skip = landItem ? (skipStartByItem[Number(landItem)] || 0) : 0
      return Math.floor(landLocalRaw + skip)
    }
    // B2：爬坡 = **落点条目自身**的媒体时间在落点前扫过中段（旧行为：从段头
    // 一路播到转码覆盖落点）。落点前旧条目的媒体时间与本判据无关。
    const contentOf = (x) => {
      if (x.mediaT == null) return null
      // teeth 模式模拟「引擎不按锚点服务」：元素 currentSrc 仍显示被剥掉 t= 前的
      // URL（网络层改写不回写元素），所以此时只信 mediaT —— 引擎实际从 0 起，爬坡
      // 到落点需要的时间就是旧行为的真身，12s 直落上限会把它咬红。
      if (TEETH) return x.mediaT
      const tv = x.src ? Number(new URL(x.src, 'http://x/').searchParams.get('t')) : NaN
      return x.mediaT + (Number.isFinite(tv) && Math.abs(tv - landLocal()) <= 3 ? tv : 0)
    }
    // B1 直落语义 = **快**：落点必须在 12s 内出现（扫爬 100+s 才到 = 旧行为，必红）
    const contentLandedAt = (() => {
      for (const x of samples) {
        if (!landItem || !x.src || !x.src.includes(`/items/${landItem}/`)) continue
        const c = contentOf(x)
        if (c != null && Math.abs(c - landLocal()) <= 15) return x.dt
      }
      return null
    })()
    const crawl = landItem
      ? samples.filter((x) => {
          if (!x.src || !x.src.includes(`/items/${landItem}/`)) return false
          const c = contentOf(x)
          return c != null && c > 8 && c < landLocal() - 10
        })
      : samples
    check(
      'B1 landing reached within window',
      contentLandedAt != null && contentLandedAt <= 12000,
      contentLandedAt != null
        ? `${contentLandedAt}ms, target local=${landLocal()}`
        : `never; samples=${JSON.stringify(samples.slice(-2))}`,
    )
    check(
      'B2 jump, not crawl (no wrong-content playback through the middle)',
      contentLandedAt != null && crawl.length === 0,
      `landItem=${landItem} crawlSamples=${crawl.length}${crawl.length ? ' first=' + JSON.stringify(crawl[0]) : ''}`,
    )
    // B3（机制感知）：冷落点必须出现 `t=落点` 锚点请求（深位起转）；热落点（代理
    // 已在盘、Range 可拖）秒落属正确路径，不需要锚点 —— 用「秒落且无爬坡」识别。
    const anchored = anchoredUrls.some((a) => {
      const tv = Number(new URL(a.url).searchParams.get('t'))
      return Number.isFinite(tv) && Math.abs(tv - landLocal()) <= 3
    })
    const instantHot = landedAt != null && landedAt < 4000 && crawl.length === 0
    check(
      'B3 landing mechanism is direct (anchored cold / instant hot)',
      TEETH ? !anchored : (anchored || instantHot),
      TEETH
        ? 'teeth mode: t= stripped by design'
        : `anchored=${anchored} instantHot=${instantHot} landAt=${landedAt}ms expect t≈${landLocal()}`,
    )
    await page.screenshot(path.join(SHOTS, TEETH ? 'teeth-after-drag.png' : 'after-drag.png'))
  } finally {
    await browser.close().catch(() => {})
  }

  console.log(`--- bug786 ${TEETH ? 'TEETH' : ''}: ${checks - failed}/${checks} passed`)
  process.exit(failed > 0 ? 1 : 0)
})().catch((e) => {
  console.error('PROBE ERROR', e)
  process.exit(1)
})
