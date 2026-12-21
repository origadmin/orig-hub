#!/usr/bin/env node
'use strict'
/**
 * 水印 OCR 超采样判据（2026-12-11 用户 NG：「可用为 0」「OCR 自动判定才是主链」）。
 *
 * 现象（真栈取证 2026-12-10，item 4332 雪碧图 3840x2160 / 10x10 / 每格 384x216）：
 *   水印「野果短剧 yeguodj.com」肉眼每格可见，字高仅约 15px；
 *   插件把每格按原尺寸送 tesseract ⇒ detect 返回 hits=296 但全是噪点，
 *   宿主 `watermark_candidate_admits`(coverage>=0.6) 全滤 ⇒ candidates=0 ⇒
 *   黑名单标识 / 入库筛选拿不到任何候选，整条「水印→入列表→黑名单检查」空转。
 *   受控实验：同一格放大 4 倍后 tesseract 稳定读出 `yeguodj...` 与「野果短剧」。
 *
 * 判据（不随实现代码改写）：
 *   S1 插件裁格后 OCR 前必须做放大超采样（倍率常量 > 1 且用于缩放裁出的格）。
 *   S2 OCR bbox 必须按倍率回缩到原格坐标（否则聚类坐标错、水印被拆散）。
 *   S3 放大倍率有界（1<f<=8）；并发度有界、仍逐格 OCR、响应零 verdict 不变。
 *   L4 真栈识别质量（不用 mock 冒充）：真实 tesseract 对真实雪碧图一格，
 *      原尺寸 level5 词命中不含水印特征串；放大后必须命中特征串 —— 证明
 *      「放大」是识别能力的关键，而不是换个字段造假。
 *
 * 反向证伪（--teeth）：去掉放大 / bbox 不回缩 / 倍率改 1 / 无界倍率 / 写 verdict
 *   对应判据必须变红。
 *
 * Run: node tauri-shell/verify/verify_watermark_ocr_upsample.cjs [--static-only] [--teeth]
 *   [--tile /path/to/tile.png]
 * 前置（L4）：本机 tesseract 在 <LOCALAPPDATA>/OrigHub/bin/tesseract/tesseract.exe，
 *   chi_sim/eng traineddata 在其 tessdata/。样本雪碧图不再放在受管下载根（BUG-1389
 *   夹具隔离），默认读 `verify_shots/fixtures/_wm_probe_*.jpg`（gitignored 本地夹具）；
 *   也可用 --tile 传单格图覆盖，或用 WM_SPRITE_SAMPLE 环境变量指定雪碧图。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const PLUGIN_SRC = path.join(ROOT, 'download-engine', 'crates', 'orig-watermark-detect', 'src', 'main.rs')
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')
const tileArg = process.argv.indexOf('--tile')
const TILE_OVERRIDE = tileArg > 0 ? process.argv[tileArg + 1] : null

let pass = 0
let fail = 0
let skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS ${name}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const skip = (name, why) => { skipped += 1; console.log(`SKIP ${name} — ${why}`) }
const read = (p) => fs.readFileSync(p, 'utf8')
/** 剥掉 // 行注释和 /* *\/ 块注释，避免「零 verdict」这类说明文字误判。 */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

/* ---------- L2/L3 静态契约（判据判「能力」，不是判某个实现名） ---------- */

function staticChecks(src) {
  return {
    // S1：裁格之后、OCR 之前必须有「放大」这一步；倍率常量 > 1 且真的作用到 resize。
    upsample: /fn\s+upsample_scale\s*\(/.test(src)
      && /ORIG_WATERMARK_OCR_UPSCALE/.test(src)
      && /resize|resize_exact/.test(src)
      && /let\s+upsample|upsample\s*=|scale\s*\*/.test(src),
    // S2：bbox 回缩是独立纯函数，且在 parse_tsv 里对 left/top/width/height 调用。
    bboxBack: /fn\s+unscale_bbox\s*\(/.test(src)
      && /unscale_bbox\s*\(\s*\w+\s*,\s*upsample|unscale_bbox\s*\([^)]*scale/.test(src)
      && /unscale_bbox/.test(src.slice(src.indexOf('fn parse_tsv'))),
    // S3：倍率有界（clamp 1..=8）、并发有界、零 verdict。
    boundedScale: /fn\s+upsample_scale[\s\S]{0,400}?\.clamp\(1, 8\)/.test(src),
    boundedConcurrency: /const\s+OCR_CONCURRENCY:\s*usize\s*=\s*\d+/.test(src)
      && /Semaphore::new\(OCR_CONCURRENCY\)/.test(src),
    // verdict 只在结构字段声明 / 赋值 / 序列化字段才算「写 verdict」；
    // 注释里「零 verdict」和测试断言字符串 `contains("verdict")` 不算。
    noVerdict: !/\bverdict\s*:/.test(stripComments(src))
      && !/\.verdict\s*=/.test(stripComments(src))
      && !/serde\(rename[^)]*"verdict"/.test(stripComments(src)),
    stillTiled: /crop_tile_from\s*\(/.test(src) && /--psm/.test(src),
  }
}

function runStatic() {
  const src = read(PLUGIN_SRC)
  const c = staticChecks(src)
  ok('S1 裁格后 OCR 前做放大超采样', c.upsample)
  ok('S2 OCR bbox 按倍率回缩到原格坐标', c.bboxBack)
  ok('S3a 放大倍率有界(1..8)', c.boundedScale)
  ok('S3b 并发度有界、仍逐格 OCR', c.boundedConcurrency && c.stillTiled)
  ok('S3c 响应零 verdict（WM6/WM9 不变）', c.noVerdict)

  if (TEETH) {
    const mutations = [
      ['删掉放大缩放调用', (s) => s.replace(/resize_exact\([^)]*\)/g, ''), 'upsample'],
      ['倍率固定为 1（等于没放大）', (s) => s.replace(/\.clamp\(1, 8\)/g, '.clamp(1, 1)'), 'boundedScale'],
      ['bbox 不回缩（直接用 OCR 坐标）', (s) => s.replace(/unscale_bbox\s*\([^)]*\)/g, 'num(i_left) + dx'), 'bboxBack'],
      ['去掉并发 semaphore', (s) => s.replace(/Semaphore::new\(OCR_CONCURRENCY\)/, 'Semaphore::new(1)'), 'boundedConcurrency'],
    ]
    for (const [name, mutate, key] of mutations) {
      const mutated = mutate(src)
      const changed = mutated !== src
      const c2 = staticChecks(mutated)
      ok(`L3 ${name} ⇒ 判据必须变红`, changed && c2[key] === false, changed ? `判据仍为 ${c2[key]}` : '变异未生效')
    }
  }
}

/* ---------- L4 真栈识别质量（用真实 tesseract，不用 mock 冒充） ---------- */

function tesseractPaths() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const root = path.join(base, 'OrigHub', 'bin', 'tesseract')
  const primary = path.join(root, 'tesseract.exe')
  const nested = path.join(root, 'tesseract.exe')
  return {
    exe: fs.existsSync(primary) ? primary : nested,
    tessdata: path.join(root, 'tessdata'),
  }
}

/** 对一张 PNG 跑 tesseract tsv，返回 level5 词数组。 */
function ocrWords(exe, tessdata, png, psm) {
  const r = spawnSync(exe, [png, 'stdout', '--psm', String(psm), '-l', 'chi_sim+eng', 'tsv'], {
    env: { ...process.env, TESSDATA_PREFIX: tessdata },
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (r.error || r.status !== 0) return { words: [], error: (r.error && r.error.message) || r.stderr || `exit ${r.status}` }
  const words = r.stdout.split(/\r?\n/).slice(1)
    .map((l) => l.split('\t'))
    .filter((c) => c[0] === '5' && (c[11] || '').trim())
    .map((c) => c[11].trim())
  return { words, error: null }
}

function ffmpegExe() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(base, 'OrigHub', 'bin', 'ffmpeg.exe')
}

async function runLive() {
  const { exe, tessdata } = tesseractPaths()
  if (!fs.existsSync(exe) || !fs.existsSync(path.join(tessdata, 'chi_sim.traineddata'))) {
    skip('L4 真栈识别质量', 'tesseract/chi_sim 未安装')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-upscale-'))
  let tilePath = TILE_OVERRIDE
  try {
    if (!tilePath) {
      // 从真实雪碧图裁出第 100 格（左下角带「野果短剧 yeguodj.com」）。
      // 样本路径走环境变量，避免把机器绝对路径写进仓库。
      const fixtureDir = path.join(ROOT, 'verify_shots', 'fixtures')
      const fixtureName = (() => {
        try {
          return fs.readdirSync(fixtureDir).find((n) => /^_wm_probe_.*\.jpg$/i.test(n)) || ''
        } catch {
          return ''
        }
      })()
      const sprite = process.env.WM_SPRITE_SAMPLE || (fixtureName ? path.join(fixtureDir, fixtureName) : '')
      if (!sprite || !fs.existsSync(sprite)) {
        skip('L4 真栈识别质量', '缺样本雪碧图（verify_shots/fixtures/_wm_probe_*.jpg 或 WM_SPRITE_SAMPLE）')
        return
      }
      const crop = path.join(tmp, 'tile.png')
      const r = spawnSync(ffmpegExe(), ['-y', '-loglevel', 'error', '-i', sprite, '-vf', 'crop=384:216:0:1944', crop], { encoding: 'utf8', timeout: 30000 })
      if (r.status !== 0 || !fs.existsSync(crop)) {
        skip('L4 真栈识别质量', `裁格失败: ${r.stderr || r.error}`)
        return
      }
      tilePath = crop
    }
    const up4 = path.join(tmp, 'tile-4x.png')
    const r2 = spawnSync(ffmpegExe(), ['-y', '-loglevel', 'error', '-i', tilePath, '-vf', 'scale=iw*4:ih*4:flags=lanczos', up4], { encoding: 'utf8', timeout: 30000 })
    if (r2.status !== 0) {
      skip('L4 真栈识别质量', `放大失败: ${r2.stderr || r2.error}`)
      return
    }

    const raw = ocrWords(exe, tessdata, tilePath, 6)
    const big = ocrWords(exe, tessdata, up4, 6)
    const FEATURE = /yeguod|野.*短.*剧|野果/i
    const rawHit = raw.words.some((w) => FEATURE.test(w))
    const bigHit = big.words.some((w) => FEATURE.test(w))
    ok('L4a 原尺寸读不出水印特征串（低分辨率是根因）', !rawHit, raw.words.slice(0, 8).join('|') || '(无词)')
    ok('L4b 放大 4 倍后读出水印特征串（放大是识别能力关键）', bigHit, big.words.slice(0, 12).join('|') || (big.error || '(无词)'))
    ok('L4c 放大后命中数增加（不是换字段造假）', big.words.length > raw.words.length, `raw=${raw.words.length} big=${big.words.length}`)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}

;(async () => {
  runStatic()
  if (!STATIC_ONLY) {
    try { await runLive() }
    catch (e) { ok('L4 真栈可执行', false, e.message) }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail} skip=${skipped}`)
  process.exit(fail === 0 ? 0 : 1)
})()
