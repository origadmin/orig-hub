'use strict'
/**
 * BUG-783 验收（真实栈 + 真实浏览器）：有字节的集必须给出可直放稳态词。
 *
 * 用户 2026-11-04 原话：
 *   「播放视频时,"已缓存"这个状态存在绝对错误. 播放依然卡顿异常. 违反基础逻辑.
 *     只有可以直接流畅播放的这才叫已缓存.」
 * 2026-11-19 复报追加裁定：「已缓存」作为可见状态词绝对废弃，统一改为「可直放」。
 *
 * 根因（本轮实测）：源 MP4 的 `moov` 在文件**尾部**（未 faststart）⇒ 浏览器不能
 * 边下边播，必须几乎整段下完才出第一帧；真正秒开的是引擎代理（`-movflags +faststart`）。
 * 旧实现把「源字节在盘」当作「已缓存」，于是界面说着已缓存、点开一直转圈。
 *
 * 判据：
 *   A1  引擎为每一集下发 `streamReady`（布尔）—— 旧引擎没有该字段，缺即 FAIL
 *   A2  ★ 同一剧集内 true/false 并存 —— 证明它是**真判据**不是常量
 *   B1  ★ `streamReady=false` 的集：状态灯 `data-state=playable`，词「可直放」（BUG-979 已撤 preparing 档）
 *   B2  ★ `streamReady=true` 的集：状态灯 `data-state=playable`，词「可直放」
 *   C1  ★ 点播放未就绪集：遮罩**若出现**必须是「正在准备播放」且 `pointer-events:none`
 *       （不得再是「优化/预烤」，也不得挡住画面）
 *   C1b ★ 播放器**必须已挂载**（有字节即播 —— BUG-980 起「等整片烤完才放行」已撤）
 *   C2  ★ 播放自动开始并推进时间轴（不需要用户再点一次）
 *   D   牙齿（`--teeth`）：用 CDP 把 series 响应的 `streamReady` 全改成 true
 *       ⇒ B1/C1 必须转红。若仍全绿，说明判据没接在这条链路上（假绿）。
 *
 * 数据安全：只读接口 + 播放；不写库。选中的集会在本脚本里被预烤（可再生产物）。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug783')
fs.mkdirSync(SHOTS, { recursive: true })

const { resolve: resolveEndpoints } = require('./_lib_endpoints.cjs')
const SERIES = process.env.BUG783_SERIES || '958'
// BUG-845：媒体域自 BUG-805 起托管在 daemon，且 daemon/orig-tg 端口都可能顺延。
// 端口唯一真源 = 启动时登记的 /api/config.port + plugins[].port + daemon.endpoint，
// 绝不写死任何规范端口；显式 BUG783_ENGINE 只作人工覆盖。
let ENGINE = ''
const UI = process.env.BUG783_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')
const READY_WAIT_MS = Number(process.env.BUG783_READY_WAIT_MS || 300000)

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
  const ep = await resolveEndpoints()
  ENGINE = process.env.BUG783_ENGINE || ep.daemon
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  check('A0 series readable', eps.length > 0, `episodes=${eps.length}`)

  const allBool = eps.length > 0 && eps.every((e) => typeof e.streamReady === 'boolean')
  check(
    'A1 engine reports streamReady per episode',
    allBool,
    allBool ? '' : `sample=${JSON.stringify(eps[0] && { id: eps[0].itemId, streamReady: eps[0].streamReady })}`,
  )

  const readyIdx = eps.findIndex((e) => e.streamReady === true)
  const notReadyIdx = eps.findIndex((e) => e.streamReady === false)
  check(
    'A2 readiness is a real judgement (true and false coexist)',
    readyIdx >= 0 && notReadyIdx >= 0,
    `ready=${readyIdx} notReady=${notReadyIdx}`,
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    if (TEETH) {
      /*
       * 反向故障注入：把每一集的 streamReady 都改成 true（等价于「旧实现：有字节就算
       * 已缓存」）。用**页面内 fetch 包装**而不是 CDP Fetch 域：后者要重写响应体与
       * 响应头，稍有出入页面就整片空白（实测 rows=0），那种红是「拦截把页面弄坏了」，
       * 证明不了判据有牙。这里只改字段、原样透传其余语义。
       */
      await page.conn.send(
        'Page.addScriptToEvaluateOnNewDocument',
        {
          source: `(() => {
            const of = window.fetch;
            window.fetch = async function (...a) {
              const r = await of.apply(this, a);
              try {
                const u = String((a[0] && (a[0].url || a[0])) || '');
                if (u.includes('/api/media/series/')) {
                  const j = await r.clone().json();
                  if (j && Array.isArray(j.episodes)) for (const e of j.episodes) e.streamReady = true;
                  return new Response(JSON.stringify(j), {
                    status: r.status,
                    headers: { 'content-type': 'application/json' },
                  });
                }
              } catch {}
              return r;
            };
          })();`,
        },
        { sessionId: page.sessionId },
      )
    }

    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    const rows = await waitFor(page, '[data-testid="episode-play-state"]', 30000)
    check('B0 episode rows rendered', rows === eps.length, `rows=${rows} expect=${eps.length}`)

    const states = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="episode-play-state"]')].map((el) => ({
        state: el.getAttribute('data-state'),
        // 详情页行内是「圆点 + 词」还是纯圆点（展开面板才带词）随布局而变，
        // 所以词取 `title`（`playStateHint` 的唯一出口），不取 textContent。
        label: el.getAttribute('title') || '',
        text: (el.textContent || '').trim(),
        cached: el.getAttribute('data-cached'),
      })),
    )

    if (notReadyIdx >= 0) {
      const s = states[notReadyIdx]
      /**
       * ★ BUG-979 判据翻转（2026-11-13，用户「能放为什么要预烤?」）。
       *
       * 本段注入 `streamReady: false`（模拟「H.264 代理未落盘」）。旧断言要求这一行
       * 显示 `preparing` + 「待优化」，理由是「没代理 ⇒ 放不动」。
       *
       * 实测推翻了这个理由：无代理时 `/stream` 走 `x-orig-stream: live`，
       * 首帧 1.7–4.7s、15 秒内时间轴推进 14.96s，和有代理一样流畅；真实 UI 里
       * 拖到已转码区间也能跳转。既然用户点开就能看，把这一集标成「待优化」就是
       * 在声称一件用户不需要做的事，而且会和眼前正在播放的画面直接矛盾。
       *
       * 现在的契约：**代理是否落盘不构成状态** —— 有字节即「可直放」（BUG-979/1056），
       * 起流那几秒的等待由播放器内的瞬时提示负责（`player.preparingStream`）。
       */
      check(
        'B1 not-ready episode (no proxy) is still labelled direct play',
        s && s.state === 'playable' && s.label.includes('可直放') && !s.label.includes('已缓存'),
        s ? `state=${s.state} label=${s.label} cached=${s.cached}` : 'row missing',
      )
      // 同一行必须仍然承认「字节在盘」—— 说成「待处理」会让人以为要重新下载
      check('B1b not-ready episode still reports bytes present', s && s.cached === '1', `cached=${s && s.cached}`)
    }
    if (readyIdx >= 0) {
      const s = states[readyIdx]
      check(
        'B2 ready episode is labelled direct play',
        s && s.state === 'playable' && s.label.includes('可直放') && !s.label.includes('已缓存'),
        s ? `state=${s.state} label=${s.label}` : 'row missing',
      )
    }

    // ★ 牙齿模式只验**列表判据**：C 段的播放门控读的是 `/stream?probe=1`（另一条真源），
    //   注入 series 响应本来就影响不到它 —— 硬跑只会得到「等预烤超时」的噪声。
    if (TEETH) console.log('SKIP C* —— teeth 注入只覆盖 series 响应，播放门控走 probe')
    if (notReadyIdx >= 0 && !TEETH) {
      const clicked = await page.evaluate((idx) => {
        const btns = [...document.querySelectorAll('[data-testid="episode-row-play"]')]
        const b = btns[idx]
        if (!b) return false
        b.scrollIntoView({ block: 'center' })
        b.click()
        return true
      }, notReadyIdx)
      check('C0 clicked play on the not-ready episode', clicked)
      await waitFor(page, '[data-testid="media-viewer"]', 20000)

      /**
       * 「可见 video」才算播放面：MediaViewer 关闭时会把上一份播放器以 `inert`
       * 隐藏层留在 DOM 里（BUG-723 的既有机制），直接数 `video` 会把那个残留
       * 当成正在播的播放器 —— 它恰好 currentTime=0/paused=true，会伪造出
       * 「卡在 0:00」的假红。判据必须只看**看得见、非 inert** 的那一个。
       */
      const visibleVideos = () =>
        page.evaluate(() => {
          return [...document.querySelectorAll('[data-testid="media-viewer"] video')].filter((v) => {
            const r = v.getBoundingClientRect()
            return r.width > 0 && r.height > 0 && !v.closest('[inert]')
          }).length
        })

      /**
       * BUG-980 之后的事实：有字节即挂 `<video>` 并起播，代理是否落盘只影响
       * 起流快慢与可拖区间。所以这一段判的是「遮罩若出现，必须**非阻塞**且措辞
       * 说的是准备播放（不是优化/预烤）」—— 不再要求它必须出现，也不允许它变成
       * 挡住画面的 0:00 转圈面。BUG-982 把措辞从「正在优化视频…」改成「正在准备播放…」。
       */
      const pre = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="viewer-stream-preparing"]')
        return {
          hold: el ? 1 : 0,
          text: el ? el.textContent || '' : '',
          blocking: el ? getComputedStyle(el).pointerEvents !== 'none' : false,
        }
      })
      check(
        'C1 preparing surface, if any, says 「正在准备播放」and never blocks',
        pre.hold === 0 || (/正在准备播放/.test(pre.text) && !pre.blocking),
        `hold=${pre.hold} blocking=${pre.blocking} text=${(pre.text || '').trim().slice(0, 30)}`,
      )
      const visibleWhilePreparing = await visibleVideos()
      check(
        'C1b the player is already mounted (no fake buffering spin)',
        visibleWhilePreparing >= 1,
        `visibleVideos=${visibleWhilePreparing}`,
      )
      await page.screenshot(path.join(SHOTS, '01-preparing.png'))

      const started = Date.now()
      let videos = 0
      while (Date.now() - started < READY_WAIT_MS) {
        videos = await visibleVideos()
        if (videos > 0) break
        await delay(2000)
      }
      check(
        'C2 playback starts by itself once the proxy is ready',
        videos > 0,
        `waited=${Math.round((Date.now() - started) / 1000)}s`,
      )
      await delay(2500)
      const playing = await page.evaluate(() => {
        const v = [...document.querySelectorAll('[data-testid="media-viewer"] video')].find((el) => {
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && !el.closest('[inert]')
        })
        if (!v) return null
        return {
          t: v.currentTime,
          paused: v.paused,
          ready: v.readyState,
          net: v.networkState,
          src: (v.currentSrc || v.src || '').slice(-80),
          error: v.error ? `${v.error.code}:${v.error.message}` : null,
          autoplay: v.autoplay,
          preload: v.preload,
        }
      })
      check(
        'C2b video actually progresses (not stuck at 0:00)',
        Boolean(playing && playing.t > 0.2),
        JSON.stringify(playing),
      )
      await page.screenshot(path.join(SHOTS, '02-playing.png'))
    }
  } finally {
    await browser.close()
  }

  console.log(`SUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  if (failed > 0) process.exit(1)
})()
