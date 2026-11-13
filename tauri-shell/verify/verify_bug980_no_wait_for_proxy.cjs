'use strict'

/**
 * BUG-980 验收：**有字节就立刻播，不等整集烤完**。
 *
 * 现场：`useStreamReadiness` 原本在 `knownReady === false` 时挂「正在优化视频…」遮罩，
 * 每 2s probe，只认 `ready === true` 才挂 `<video>`。但服务端在烤制进行中返回
 * `x-orig-stream: part`（accept-ranges + content-length 的真 mp4），实测 1.5s 就能出画
 * —— 于是「等整集转完」（187s 片约 86s）把一件 1.5 秒能做的事挡在了身后。
 *
 * 判据：
 *   静态 S1  门控不再有 preparing 轮询放行（`knownReady !== true` 直接 ready）
 *   静态 S2  播放器有 part 末尾续播（否则播到已转码末尾就黑）
 *   R1  造一个「无代理」样本（临时挪走代理文件，finally 还原）后点开
 *   R2  2.5s 内 `viewer-stream-preparing` 不在场（不再挂等待遮罩）
 *   R3  10s 内 `<video>` 挂载且 videoWidth>0（真的出画，不是黑着等）
 *   R4  播放 6s 时间轴推进 ≥3s（不是卡住的静帧）
 *   R5  代理文件已还原（夹具自清）
 *
 * 反向变异：把门控改回 `phase='preparing'` + 轮询 ⇒ R2/R3 必红。
 *
 * 用法：node verify_bug980_no_wait_for_proxy.cjs --runtime
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SRC = path.join(__dirname, '..', 'src')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug980')
const RUNTIME = process.argv.includes('--runtime')
/**
 * 可指定剧集：`BUG980_SERIES=<id>`。
 * 自动挑样本时优先选「源是 HEVC」的集 —— 只有它才走 `/stream` 的 part/live 路径；
 * h264 源会走 `/raw` 直投，测不到本条要修的现场。
 */
const FORCE_SERIES = Number(process.env.BUG980_SERIES || 0) || null

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// ───────────────────────── 静态段 ─────────────────────────
console.log('[静态] 门控不再等代理；播放器有末尾续播')
const ready = read(path.join('components', 'media', 'useStreamReadiness.ts'))
const player = read(path.join('components', 'media', 'VideoPlayer.tsx'))

const codeOnly = ready
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
  .join('\n')

check(
  'S1 无代理也直接放行（不再置 preparing 轮询）',
  /setState\(\{\s*id:\s*itemId,\s*phase:\s*'ready',\s*staticReady:\s*false\s*\}\)/.test(codeOnly) &&
    !/phase:\s*'preparing'/.test(codeOnly),
  '门控仍在等 ready',
)

check(
  'S2 播放器有 part 末尾续播（否则播到已转码末尾就黑）',
  /BUG-980/.test(player) && /contentSeek\(contentOffsetRef\.current \+ bEnd/.test(player),
  '缺少末尾续播',
)

// ───────────────────────── 运行时段 ─────────────────────────
async function runtime() {
  console.log('\n[运行时] 挪走代理 ⇒ 点开必须立刻出画')

  // 找一个「代理已在盘」的集，临时挪走后就有确定的「无代理」样本
  const sl = await (await fetch(`${DAEMON}/api/media/series?limit=80`)).json()
  const all = sl.series || sl.items || []
  const list = FORCE_SERIES ? all.filter((x) => x.id === FORCE_SERIES) : all
  let sample = null
  for (const s of list) {
    if (!s.id || !s.episodeCount) continue
    let d
    try {
      d = await (await fetch(`${DAEMON}/api/media/series/${s.id}`)).json()
    } catch {
      continue
    }
    for (const e of d.episodes || []) {
      if (!e.hasBytes || e.streamReady !== true) continue
      let p
      try {
        p = await (await fetch(`${DAEMON}/api/media/items/${e.itemId}/stream?probe=1`)).json()
      } catch {
        continue
      }
      if (p && p.ready === true && p.proxyPath && fs.existsSync(p.proxyPath)) {
        // 优先 HEVC（走 /stream，能测到 part 续播路径）
        let codec = ''
        try {
          const f = await (await fetch(`${DAEMON}/api/media/items/${e.itemId}/format`)).json()
          codec = String(f?.format?.codec || '')
        } catch {
          /* 取不到就当未知 */
        }
        if (!sample || codec === 'hevc') sample = { seriesId: s.id, ep: e, proxyPath: p.proxyPath, itemId: e.itemId, codec }
        if (codec === 'hevc') break
      }
    }
    // 只有拿到 HEVC 样本才停：h264 源走 /raw 直投，测不到 part/live 路径
    if (sample && sample.codec === 'hevc') break
  }
  if (!sample) {
    check('R0 取到可造样本的集', false, '没有 ready 且有 proxyPath 的集')
    return
  }
  const bak = `${sample.proxyPath}.bug980-bak`
  console.log(`  sample: series=${sample.seriesId} ep=${sample.ep.id} item=${sample.itemId}`)
  console.log(`  proxy: ${path.basename(sample.proxyPath)}`)

  let moved = false
  let browser
  try {
    fs.renameSync(sample.proxyPath, bak)
    moved = true
    const after = await (await fetch(`${DAEMON}/api/media/items/${sample.itemId}/stream?probe=1`)).json()
    check('R1 样本已无完整代理（造出本缺陷的现场）', after.ready === false, `ready=${after.ready} mode=${after.mode}`)

    fs.mkdirSync(SHOTS, { recursive: true })
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP)
    await delay(1500)
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await delay(500)
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, sample.seriesId)
    await delay(2500)
    await page.evaluate((epId) => {
      document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${epId}"]`)?.click()
    }, sample.ep.id)

    // R2：2.5s 后不得还挂着等待遮罩
    await delay(2500)
    const early = await page.evaluate(() => ({
      hold: !!document.querySelector('[data-testid="viewer-stream-preparing"]'),
      videos: document.querySelectorAll('video').length,
      // BUG-982 把措辞从「正在优化视频…」改成「正在准备播放…」—— 判据按**行为**
      // 收口：两种说法都算占位遮罩，改文案不能让这条断言失去牙口。
      text: /正在优化视频|正在准备播放/.test(document.body.innerText || ''),
    }))
    console.log('  early:', JSON.stringify(early))
    check('R2 2.5s 内不再挂等待面（「正在优化/准备…」）', !early.hold && !early.text, JSON.stringify(early))

    // R3：10s 内出画
    let firstFrame = null
    let last = null
    for (let i = 0; i < 24; i++) {
      await delay(500)
      last = await page.evaluate(() => {
        const vids = Array.from(document.querySelectorAll('video'))
        const v =
          vids.filter((x) => x.videoWidth > 0).sort((a, b) => b.currentTime - a.currentTime)[0] ||
          vids[0]
        if (!v) return null
        return {
          n: vids.length,
          vw: v.videoWidth,
          t: +v.currentTime.toFixed(2),
          paused: v.paused,
          src: v.currentSrc.includes('/stream') ? 'stream' : 'other',
        }
      })
      if (last && last.vw > 0 && last.t > 0) {
        firstFrame = (i + 1) * 500
        break
      }
    }
    console.log(`  firstFrame=${firstFrame}ms last=${JSON.stringify(last)}`)
    check('R3 ≤12s 挂出 video 且出画（videoWidth>0）', !!firstFrame, `firstFrame=${firstFrame}`)

    // R4：时间轴真的在走
    const pickT = () =>
      page.evaluate(() => {
        const vids = Array.from(document.querySelectorAll('video'))
        const v =
          vids.filter((x) => x.videoWidth > 0).sort((a, b) => b.currentTime - a.currentTime)[0] ||
          vids[0]
        return v ? +v.currentTime.toFixed(2) : 0
      })
    const t0 = await pickT()
    await delay(6000)
    const t1 = await pickT()
    check('R4 播放 6s 时间轴推进 ≥3s', t1 - t0 >= 3, `${t0} → ${t1}`)

    await page.screenshot(path.join(SHOTS, '01-play-without-proxy.png'))
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (moved) {
      try {
        fs.renameSync(bak, sample.proxyPath)
      } catch (e) {
        console.log('  !! 还原失败:', e.message)
      }
    }
    check('R5 代理文件已还原（夹具自清）', !fs.existsSync(bak) && fs.existsSync(sample.proxyPath), bak)
  }
}

;(async () => {
  if (RUNTIME) {
    try {
      await runtime()
    } catch (e) {
      fail++
      console.log('  ✗ 运行时异常:', e && e.message)
    }
  }
  console.log(`\n结果: ${pass} PASS / ${fail} FAIL`)
  process.exit(fail === 0 ? 0 : 1)
})()
