'use strict'
/**
 * BUG-784 验收（真实引擎 + 真实产物）：竖版视频的位置帧雪碧图不再被拉成 16:9。
 *
 * 判据（可跨机器复跑）：
 *   C1  manifest 200 且 ready
 *   C2  ★ 单格长边 = 160 且 单格宽高比 ≈ 源宽高比（旧实现恒 16:9 ⇒ 竖版必 FAIL）
 *   C3  sprite.jpg 200 且 >10KB
 *   C4  ★ 第一格内容包围盒占满格子（>92% 宽 / >92% 高）—— 画面不被压窄、不留无用黑边
 *   C5  ★ 内容宽高比 ≈ 源宽高比（±0.10）—— 没有横向拉伸
 *   C6  ★ 牙齿：tile 长边=160 时若仍是常量 16:9，C2 必 FAIL（旧实现即此）
 *
 * 为什么用像素而不是「命令字符串里有没有 pad」：字符串断言证明不了产物正确，
 * 只能证明代码写了什么。这里直接量**用户看到的图**。
 *
 * 用法：node verify/accept_sprite_portrait_aspect_bug784.cjs [itemId]
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug784')
fs.mkdirSync(SHOTS, { recursive: true })

const ENGINE = process.env.ORIG_TG_BASE || 'http://127.0.0.1:19787'
const ITEM = Number(process.argv[2] || process.env.BUG784_ITEM || 1425)
const FFMPEG =
  process.env.FFMPEG ||
  path.join(process.env.LOCALAPPDATA || '', 'OrigHub', 'bin', 'ffmpeg.exe')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

async function getJson(url) {
  const r = await fetch(url)
  return { status: r.status, body: await r.json().catch(() => null) }
}

/** 用 ffmpeg 把某一格解成 rgb24 原始帧（不依赖任何图像库）。 */
function tilePixels(file, tileW, tileH, col = 0, row = 0) {
  const out = execFileSync(
    FFMPEG,
    [
      '-v', 'error',
      '-i', file,
      '-vf', `crop=${tileW}:${tileH}:${col * tileW}:${row * tileH}`,
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  return out
}

function bbox(raw, W, H, threshold = 24) {
  const at = (x, y) => {
    const i = (y * W + x) * 3
    return raw[i] + raw[i + 1] + raw[i + 2]
  }
  let minX = W
  let maxX = -1
  let minY = H
  let maxY = -1
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (at(x, y) > threshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1, at }
}

;(async () => {
  try {
    const fmt = await getJson(`${ENGINE}/api/media/items/${ITEM}/format`)
    const srcW = fmt.body?.format?.width
    const srcH = fmt.body?.format?.height
    check('C0 source width/height available', !!(srcW && srcH), `w=${srcW} h=${srcH} srcAspect=${(srcW / srcH).toFixed(3)}`)

    const man = await getJson(`${ENGINE}/api/media/items/${ITEM}/sprite`)
    check('C1 manifest ready', man.status === 200 && man.body?.ready === true, `status=${man.status}`)
    const m = man.body || {}
    const tileAspect = m.tile_w / m.tile_h
    const srcAspectEarly = srcW / srcH
    check(
      'C2 tile long side 160 & aspect follows source',
      Math.max(m.tile_w, m.tile_h) === 160 && Math.abs(tileAspect - srcAspectEarly) < 0.06,
      `tile=${m.tile_w}x${m.tile_h} tileAspect=${tileAspect.toFixed(3)} srcAspect=${srcAspectEarly.toFixed(3)}`,
    )

    const imgRes = await fetch(`${ENGINE}${m.image}`)
    const buf = Buffer.from(await imgRes.arrayBuffer())
    const file = path.join(SHOTS, `sprite-item${ITEM}.jpg`)
    fs.writeFileSync(file, buf)
    check('C3 sprite.jpg 200 >10KB', imgRes.status === 200 && buf.length > 10_000, `status=${imgRes.status} bytes=${buf.length}`)

    const raw = tilePixels(file, m.tile_w, m.tile_h)
    check('C3b tile decodes to full frame', raw.length === m.tile_w * m.tile_h * 3, `bytes=${raw.length}`)
    const b = bbox(raw, m.tile_w, m.tile_h)
    check('C4 content bbox found', !!b, b ? `bbox=${b.w}x${b.h}` : 'null')
    const srcAspect = srcW / srcH
    check(
      'C4b content fills tile (fitted, no wasted bars)',
      !!b && b.w / m.tile_w > 0.92 && b.h / m.tile_h > 0.92,
      b ? `content=${b.w}x${b.h} tile=${m.tile_w}x${m.tile_h}` : 'null',
    )
    const cropAspect = b ? b.w / b.h : 0
    check(
      'C5 content aspect ≈ source aspect (no horizontal stretch)',
      !!b && Math.abs(cropAspect - srcAspect) < 0.1,
      `crop=${cropAspect.toFixed(3)} src=${srcAspect.toFixed(3)}`,
    )
    check(
      'C6 teeth: tile aspect must differ from 16:9 constant for a portrait source',
      Math.abs(tileAspect - 16 / 9) > 0.5,
      `tileAspect=${tileAspect.toFixed(3)} vs 1.778`,
    )

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  }
})()
