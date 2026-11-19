'use strict'

/**
 * BUG-979 验收：**有字节 = 有内容，不再看 streamReady 预烤代理**；界面不得再出现「待优化」这一档。
 * 2026-11-19 后：有字节还要分可直放 / 无法播放两档（BUG-1056），但判据只读后端
 * `directPlayable`，不回退到 `streamReady`。可见状态词「已缓存」同步改成「可直放」。
 *
 * 用户原话（2026-11-13）：「核心是视频到底能不能放? 能放为什么要预烤? 这个逻辑不对啊」
 *
 * 上一版把「H.264 兼容代理是否落盘」(`ep.streamReady === false`) 升格成了用户状态
 * `preparing`（待优化 · 首次播放自动转码）。实测推翻了这个前提：
 *
 * | 场景 | 首帧 | 15s 内时间轴推进 | seek |
 * |---|---|---|---|
 * | 有代理 `x-orig-stream: proxy` | 1.4s | 14.96s | 有效 |
 * | 无代理 `x-orig-stream: live` | 1.7–4.7s | 14.96s | 有效（已转码区间内） |
 *
 * 所以这一档描述的是**实现细节**，不是用户状态；而且它会把正在流畅播放的那一集
 * 也标成「待优化」，与眼前画面直接矛盾。
 *
 * 判据分两层：
 *   静态 S1–S5：状态机里没有这一档（换任何形式复活都算违规）；
 *   运行时 R1–R4：真栈里挑一部「有字节但无代理」的剧，行必须说「可直放」，
 *                 点开必须出画并推进时间轴 —— 这条直接回答「到底能不能放」。
 *
 * 反向变异：把 `if (hasMediaBytes(ep)) return 'playable'` 改回
 * `hasMediaBytes(ep) ? (ep.streamReady === false ? 'preparing' : 'playable')` ⇒ S1/S2/R1 红。
 *
 * 用法：node verify_bug979_playable_without_proxy.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SRC = path.join(__dirname, '..', 'src')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug979')
const RUNTIME = process.argv.includes('--runtime')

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
console.log('[静态] 状态机里不得再有「待优化」这一档')
const playState = read(path.join('components', 'media', 'episodePlayState.tsx'))
const stabilizer = read(path.join('lib', 'episodeStateStabilizer.ts'))
const zh = JSON.parse(read(path.join('i18n', 'locales', 'zh-CN.json')))
const en = JSON.parse(read(path.join('i18n', 'locales', 'en-US.json')))
// 判行为不判注释：BUG-975 教训，历史说明里的旧判断不得让回归门禁假红。
const codeOnly = playState
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
  .join('\n')

check(
  "S1 EpPlayState 联合类型不含 'preparing'",
  !/export type EpPlayState\s*=[\s\S]{0,200}?'preparing'/.test(playState),
  '类型里仍有 preparing',
)

check(
  'S2 有字节按 directPlayable 分可直放/无法播放（不得再读 streamReady）',
  /if \(hasMediaBytes\(ep\)\) return ep\.directPlayable === false \? 'unplayable' : 'playable'/.test(codeOnly) &&
    !/hasMediaBytes[\s\S]{0,120}streamReady/.test(codeOnly),
  '仍有 streamReady 分支或缺失 directPlayable 判定',
)

/**
 * S3 结构判据：**换任何形式渲染这一档都算违规**。
 * 不只看 `state === 'preparing'`，而是「文件里除了注释之外还出现 preparing 这个状态字面量」。
 * 注释里保留历史说明是允许的（BUG-975 的教训：判据要判行为，不判文字）。
 */
check("S3 代码体内无 'preparing' 字面量", !/['"]preparing['"]/.test(codeOnly), '代码里仍有 preparing')

check(
  'S4 双语包无 statePreparing 键',
  !('media.episode.statePreparing' in zh) && !('media.episode.statePreparing' in en),
  `zh=${'media.episode.statePreparing' in zh} en=${'media.episode.statePreparing' in en}`,
)

check(
  'S5 稳定器只把在途任务当瞬态降级',
  /raw === 'processing'/.test(stabilizer) && !/raw === 'preparing'/.test(stabilizer),
  '稳定器仍在处理 preparing',
)

// ───────────────────────── 运行时段 ─────────────────────────
async function runtime() {
  console.log('\n[运行时] 真栈：有字节 → 可直放 → 点开能放')

  // 挑一部「有字节但无代理」的剧：这是本缺陷的原始现场
  const seriesList = await (await fetch(`${DAEMON}/api/media/series?limit=80`)).json()
  const list = seriesList.series || seriesList.items || []
  let sample = null
  for (const s of list) {
    if (!s.id || s.episodeCount === 0) continue
    let d
    try {
      d = await (await fetch(`${DAEMON}/api/media/series/${s.id}`)).json()
    } catch {
      continue
    }
    const eps = d.episodes || []
    const hit = eps.find((e) => e.hasBytes && e.streamReady === false)
    if (hit) {
      sample = { seriesId: s.id, title: d.title || s.title, ep: hit }
      break
    }
  }
  if (!sample) {
    console.log('  ⚠ 现场没有「有字节 + 无代理」的集，运行时判据无法取样（判 SKIP 不算过）')
    check('R0 取到无代理样本', false, 'no sample')
    return
  }
  console.log(
    `  sample: series=${sample.seriesId} «${sample.title}» ep=${sample.ep.id} item=${sample.ep.itemId} dur=${sample.ep.duration}}`,
  )

  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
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

  // R1 该集的行必须是「可直放」
  const row = await page.evaluate((epId) => {
    const dot = document.querySelector(
      `[data-testid="episode-play-state"][data-episode-id="${epId}"]`,
    )
    const el =
      dot ||
      Array.from(document.querySelectorAll('[data-testid="episode-play-state"]')).find((x) =>
        (x.getAttribute('title') || '').length > 0,
      )
    return el
      ? {
          state: el.getAttribute('data-state'),
          cached: el.getAttribute('data-cached'),
          title: el.getAttribute('title') || '',
          text: (el.textContent || '').trim(),
        }
      : null
  }, sample.ep.id)
  console.log('  row:', JSON.stringify(row))
  check(
    'R1 无代理的集标记为可直放（不是待优化）',
    !!row && row.state === 'playable' && row.cached === '1' && /可直放/.test(row.title),
    JSON.stringify(row),
  )
  /**
   * R2 判据比 R1 更宽一格：**凡是「还不能用」的说法都不许挂在有字节的行上**。
   * 只盯「待优化」三个字不够 —— 反向变异时这一行会改用「缓存失败」照样误导用户
   * （字节明明在盘）。所以按语义列一串否定词，任何形式复活都算违规。
   */
  check(
    'R2 有字节的行不带任何「还不能用」的说法',
    !!row && !/待优化|缓存失败|转码失败|处理中|未就绪/.test(row.text + row.title),
    row ? `state=${row.state} title=${row.title}` : 'no row',
  )

  // R3 点开播放：必须出画
  await page.evaluate((epId) => {
    document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${epId}"]`)?.click()
  }, sample.ep.id)

  const t0 = Date.now()
  let firstFrame = null
  let last = null
  for (let i = 0; i < 60; i++) {
    await delay(500)
    /**
     * ★ 播放器是「双缓冲」：时间轴 / 换档会同时挂两个 `<video>`。
     * `querySelector('video')` 取到的可能是后台预载那个（currentTime 恒 0、paused），
     * 从而把「正在播」误判成「放不了」。取**真正在走**的那一个。
     */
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
        src: v.currentSrc.includes('/stream')
          ? 'stream'
          : v.currentSrc.includes('/raw')
            ? 'raw'
            : 'other',
        paused: v.paused,
        err: v.error ? v.error.code : null,
      }
    })
    if (last && last.vw > 0 && last.t > 0) {
      firstFrame = Date.now() - t0
      break
    }
  }
  console.log(`  firstFrame=${firstFrame}ms last=${JSON.stringify(last)}`)
  check('R3 无代理的集能出画（videoWidth>0）', !!firstFrame && firstFrame < 20000, `firstFrame=${firstFrame}`)

  // R4 时间轴必须真的在走（能出画但卡死不算能放）
  const pickT = () =>
    page.evaluate(() => {
      const vids = Array.from(document.querySelectorAll('video'))
      const v =
        vids.filter((x) => x.videoWidth > 0).sort((a, b) => b.currentTime - a.currentTime)[0] ||
        vids[0]
      return v ? +v.currentTime.toFixed(2) : 0
    })
  const before = await pickT()
  await delay(6000)
  const after = await pickT()
  check('R4 播放 6 秒时间轴推进 ≥3s（不是卡住的静帧）', after - before >= 3, `${before} → ${after}`)

  await page.screenshot(path.join(SHOTS, '01-playable-without-proxy.png'))
  await browser.close()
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
