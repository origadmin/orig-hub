'use strict'

/**
 * BUG-982 验收：分集行那颗按钮的职责是「视频信息」，不是「转码」。
 *
 * 用户原话（2026-11-14）：「A 一些不对,这里还有视频信息显示的作用,不仅仅是播放问题.」
 *
 * 上一版提案想把入口按「能不能直解」隐藏（只服务播放问题），被这句话推翻：
 * 这颗入口同时是**看这一集是什么**的唯一地方 —— 容器、编码、音频、位深。
 * 而它当时叫「转码（默认预设直接入队）」，做的事是 `createTranscodeJob` 另存
 * 新条目（`transcode.rs:729` 回填 `new_item_id`），**原条目播放路径不变**：
 * 点完它，播不出来的那集还是播不出来。名与实相反。
 *
 * 判据分两层：
 *   静态 S1–S8：入口/弹窗的语义、信息项齐全、死文案清理；
 *   运行时 R1–R7：真栈开弹窗，标题=视频信息，容器/编码/音频/位深都有值，
 *                「本机解码」给出结论，入口对**所有**有字节的集可见。
 *
 * 反向变异：把 `videoInfoRows` 里的 audio/bitdepth 行删掉、把标题键换回
 * 「视频处理」 ⇒ S1/S3 红；把入口按 `isBrowserNativePlayable` 隐藏 ⇒ R7 红。
 *
 * 用法：node verify_bug982_video_info_dialog.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SRC = path.join(__dirname, '..', 'src')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug982')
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
console.log('[静态] 入口 = 视频信息，处理是次级动作')

const series = read(path.join('components', 'media', 'SeriesDetail.tsx'))
const mediaTs = read(path.join('api', 'media.ts'))
const zh = JSON.parse(read(path.join('i18n', 'locales', 'zh-CN.json')))
const en = JSON.parse(read(path.join('i18n', 'locales', 'en-US.json')))
const engineRoutes = fs.readFileSync(
  path.join(__dirname, '..', '..', 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs'),
  'utf8',
)

/** 去掉注释后的代码体：注释里写历史原因允许，行为里留着才算违规 */
const codeOnly = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
    .join('\n')

check(
  'S1 弹窗标题是「视频信息」，不再是「视频处理」',
  zh['media.episode.transcodeDialogTitle'] === '视频信息' &&
    en['media.episode.transcodeDialogTitle'] === 'Video info',
  `zh=${zh['media.episode.transcodeDialogTitle']} en=${en['media.episode.transcodeDialogTitle']}`,
)

check(
  'S2 入口 title 不再自称「转码」',
  !/转码|Convert/.test(zh['media.episode.transcodeDirect'] ?? '') &&
    !/转码|Convert/.test(en['media.episode.transcodeDirect'] ?? ''),
  zh['media.episode.transcodeDirect'],
)

const infoKeys = ['Container', 'VideoCodec', 'Audio', 'BitDepth']
check(
  'S3 信息项含容器/视频编码/音频/位深四项',
  infoKeys.every((k) => zh[`media.episode.videoInfo${k}`] && en[`media.episode.videoInfo${k}`]),
  infoKeys.filter((k) => !zh[`media.episode.videoInfo${k}`]).join(',') || 'ok',
)

check(
  'S4 信息行真的渲染了这四项（testid 由 key 生成）',
  infoKeys
    .map((k) => k.toLowerCase())
    .every((k) => series.includes(`key: '${k === 'videocodec' ? 'codec' : k}'`)),
  '缺少行定义',
)

check(
  'S5 处理按钮改称「生成兼容副本」，不再叫「转码」',
  zh['media.episode.transcodePreset'] === '生成兼容副本' &&
    !/转码/.test(zh['media.episode.transcodePreset']),
  zh['media.episode.transcodePreset'],
)

check(
  'S6 弹窗说明讲清「另存副本、原件不动、播放不依赖它」',
  /副本/.test(zh['media.episode.transcodeCopyHint'] ?? '') &&
    /原件/.test(zh['media.episode.transcodeCopyHint'] ?? '') &&
    /播放/.test(zh['media.episode.transcodeCopyHint'] ?? ''),
  zh['media.episode.transcodeCopyHint'],
)

/**
 * 弹窗信息行的代码体（`const videoInfoRows = (() => { … })()`）。
 * 只看这一段：`streamReady` 在文件别处（行内角标）出现是另一件事，不该被这条判据误伤。
 */
const infoBlock = (() => {
  const a = series.indexOf('const videoInfoRows')
  const b = series.indexOf('})()', a)
  return a < 0 || b < 0 ? '' : codeOnly(series.slice(a, b))
})()

check(
  'S7 「缓存」行判据不再读 streamReady（代理落盘不是用户状态）',
  infoBlock.length > 0 && !/streamReady/.test(infoBlock),
  infoBlock.length === 0 ? '未找到 videoInfoRows 代码体' : '弹窗信息区仍在用 streamReady',
)

check(
  'S8 死文案清理：bakeRefused 双语均无、「准备播放」不再说「优化」',
  !('media.series.bakeRefused' in zh) &&
    !('media.series.bakeRefused' in en) &&
    !/优化/.test(zh['player.preparingStream'] ?? '') &&
    !/Preparing video/i.test(en['player.preparingStream'] ?? ''),
  `bakeRefused zh=${'media.series.bakeRefused' in zh} preparing=${zh['player.preparingStream']}`,
)

check(
  'S9 引擎抽出音频编码与位深（含 schema 版本，旧缓存会重探）',
  /"audioCodec"/.test(engineRoutes) &&
    /"bitDepth"/.test(engineRoutes) &&
    /const FORMAT_SCHEMA: i64 = \d+/.test(engineRoutes) &&
    /schema >= FORMAT_SCHEMA/.test(engineRoutes),
  '引擎侧字段或版本判据缺失',
)

check(
  'S10 前端类型同步（audioCodec / bitDepth / schema）',
  /audioCodec\?:/.test(mediaTs) && /bitDepth\?:/.test(mediaTs) && /schema\?:/.test(mediaTs),
  'ItemFormat 未同步',
)

/**
 * S11：音频编码会改变**措辞**，但不得改变**播放选路**。
 *
 * mp4 装 AC3 时视频是 H.264、容器是 mp4 ⇒ `isBrowserNativePlayable` 说可直放，
 * 而多数 Chromium 内核解不了这条音轨。本轮只在信息区如实说明；把它并进
 * `isBrowserNativePlayable` 会改变 raw/stream 走向，需要真样本实测（本机 40/40 全 aac）。
 * 这条断言就是防止「顺手把路径也改了」—— 路径变必须有实测与单独验收。
 */
check(
  'S11 音频只影响措辞（playbackAudioOnly），不改 isBrowserNativePlayable 的选路',
  /AUDIO_NOT_DECODABLE/.test(series) &&
    /playbackAudioOnly/.test(series) &&
    !/audioCodec/.test(
      mediaTs.slice(
        mediaTs.indexOf('export function isBrowserNativePlayable'),
        mediaTs.indexOf('export function isBrowserNativePlayable') + 600,
      ),
    ),
  '音频判据渗进了 isBrowserNativePlayable',
)

// ───────────────────────── 运行时段 ─────────────────────────
async function runtime() {
  console.log('\n[运行时] 真栈：开弹窗看这一集是什么')

  const list = await (await fetch(`${DAEMON}/api/media/series?limit=80`)).json()
  const rows = list.series || list.items || []
  let sample = null
  for (const s of rows) {
    if (!s.id || s.episodeCount === 0) continue
    let d
    try {
      d = await (await fetch(`${DAEMON}/api/media/series/${s.id}`)).json()
    } catch {
      continue
    }
    const eps = (d.episodes || []).filter((e) => e.hasBytes)
    if (eps.length > 0) {
      sample = { seriesId: s.id, title: d.title || s.title, eps, ep: eps[0] }
      break
    }
  }
  if (!sample) {
    check('R0 取到有字节的集', false, 'no sample')
    return
  }
  console.log(
    `  sample: series=${sample.seriesId} «${sample.title}» eps=${sample.eps.length} item=${sample.ep.itemId}`,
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

  // R1 入口对**所有**有字节的集可见（不按可播性隐藏）
  const entryCount = await page.evaluate(
    () => document.querySelectorAll('[data-testid="episode-row-transcode"]').length,
  )
  console.log(`  entries=${entryCount} withBytes=${sample.eps.length}`)
  check(
    'R1 每个有字节的集都有「视频信息」入口',
    entryCount === sample.eps.length,
    `entries=${entryCount} expected=${sample.eps.length}`,
  )

  // R2 点开第一集
  await page.evaluate((epId) => {
    document
      .querySelector(`[data-testid="episode-row-transcode"][data-episode-id="${epId}"]`)
      ?.click()
  }, sample.ep.id)
  await delay(800)

  const dialog = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="episode-video-info"]')
    if (!root) return null
    const pick = (key) => {
      const el = document.querySelector(`[data-testid="episode-video-info-${key}"]`)
      if (!el) return null
      const spans = el.querySelectorAll('span')
      return {
        label: (spans[0]?.textContent || '').trim(),
        value: (spans[1]?.textContent || '').trim(),
      }
    }
    return {
      heading: (document.querySelector('[data-testid="episode-video-info"]')
        ? document.querySelector('[data-testid="episode-transcode-dialog"] h2')?.textContent ||
          ''
        : ''
      ).trim(),
      container: pick('container'),
      codec: pick('codec'),
      audio: pick('audio'),
      bitdepth: pick('bitdepth'),
      playback: pick('playback'),
      handling: (
        document.querySelector('[data-testid="episode-video-info-handling"]')?.textContent || ''
      ).trim(),
      btn: (
        document.querySelector('[data-testid="episode-transcode-run"]')?.textContent || ''
      ).trim(),
    }
  })
  console.log('  dialog:', JSON.stringify(dialog))
  if (!dialog) {
    check('R2 弹窗打开且信息区存在', false, 'no dialog')
    await page.screenshot(path.join(SHOTS, 'no-dialog.png'))
    await browser.close?.()
    return
  }

  check('R2 弹窗标题 = 视频信息', dialog.heading === '视频信息', dialog.heading)

  const filled = ['container', 'codec', 'audio', 'bitdepth'].every(
    (k) => dialog[k] && dialog[k].value && dialog[k].value !== '—',
  )
  check(
    'R3 容器/视频编码/音频/位深都有真实值',
    filled,
    JSON.stringify({
      container: dialog.container,
      codec: dialog.codec,
      audio: dialog.audio,
      bitdepth: dialog.bitdepth,
    }),
  )
  check(
    'R4 位深是数字（8/10/12…）',
    /^\d+-bit$/.test(dialog.bitdepth?.value || ''),
    dialog.bitdepth?.value,
  )
  check(
    'R5 「本机解码」给出结论而不是空话',
    /可直接播放|无法直接解码/.test(dialog.playback?.value || ''),
    dialog.playback?.value,
  )
  check(
    'R6 处理说明含「副本」且按钮不叫「转码」',
    /副本/.test(dialog.handling) && !/^转码$/.test(dialog.btn),
    `handling=${dialog.handling.slice(0, 30)} btn=${dialog.btn}`,
  )

  await page.screenshot(path.join(SHOTS, 'video-info-dialog.png'))
  await browser.close?.()
}

;(async () => {
  if (RUNTIME) {
    await runtime()
  } else {
    console.log('\n[提示] 加 --runtime 跑真栈断言')
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('脚本异常:', e)
  process.exit(2)
})
