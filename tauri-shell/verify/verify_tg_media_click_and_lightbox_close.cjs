#!/usr/bin/env node
/**
 * 2026-11-27 用户复报双判据：
 *   ① TG 视频缩略图点开必须进播放器（`media-viewer`），不得落回静态图灯箱；
 *   ② 看图灯箱的关闭按钮贴图片，点图片本身即可关闭。
 *
 * 静态门扫真实源码；`--teeth` 注入旧实现必须判红。真栈门在 dev 5180 上点真缩略图，
 * 量关闭按钮与图片的距离并验证点图关闭；dev 不可达时 SKIP 真栈门。
 *
 * 运行：node verify/verify_tg_media_click_and_lightbox_close.cjs [--teeth]
 * 退出码：0 通过；1 断言失败；2 牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const net = require('net')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components')
const OUT = path.join(__dirname, 'evidence', 'TG-MEDIA-CLOSE')
const FILES = {
  thumb: path.join(SRC, 'tg', 'TgThumb.tsx'),
  lightbox: path.join(SRC, 'media', 'Lightbox.tsx'),
  card: path.join(SRC, 'tg', 'TgMediaCard.tsx'),
}
const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}
function strip(txt) {
  return txt.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1')
}

function scan(texts) {
  const t = {}
  for (const [k, v] of Object.entries(texts)) t[k] = strip(v)
  const errs = []
  const need = (id, ok, msg) => { if (!ok) errs.push(`${id} ${msg}`) }

  need('S1', t.thumb.includes('openViewer({') && t.thumb.includes("kind: 'video'"),
    '缩略图缺视频进播放器的唯一入口 store.openViewer')
  need('S2', t.thumb.includes('openDefault()') && t.thumb.includes('if (!isVideo)'),
    '点缩略图未分流：video 进播放器 / photo 进灯箱')
  need('S3', /<img[\s\S]{0,300}onClick=\{onClose\}/.test(t.lightbox),
    '灯箱图片没有点击关闭监听')
  need('S4', t.lightbox.includes('data-testid="lightbox-stage"') &&
    t.lightbox.includes('absolute -right-3 -top-3'),
    '关闭按钮未贴在图片旁（回到屏幕角锚定）')
  need('S5', t.card.includes('downloaded={view.downloaded}'),
    '唯一模板未把字节状态透传给缩略图（播放器选不准本地/在线流）')
  return errs
}

function tcpOpen() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: 5180 })
    const done = (ok) => { s.destroy(); resolve(ok) }
    s.setTimeout(700)
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
    s.once('timeout', () => done(false))
  })
}

async function liveChecks() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeoutMs: 60000 })
    await sleep(3200)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await sleep(4500)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0, { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 20000 })
    await sleep(1600)

    const clickedVideo = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="tg-thumb"][data-thumb-type="video"]')
      if (!v) return false
      v.click()
      return true
    })
    await sleep(1300)
    const afterVideo = await page.evaluate(() => ({
      viewer: !!document.querySelector('[data-testid="media-viewer"]'),
      lightbox: !!document.querySelector('[data-testid="lightbox"]'),
    }))
    record('L0 真栈存在视频缩略图', clickedVideo, `clicked=${clickedVideo}`)
    record('L1 点视频进播放器', afterVideo.viewer, `viewer=${afterVideo.viewer}`)
    record('L2 点视频不再开静态图灯箱', !afterVideo.lightbox, `lightbox=${afterVideo.lightbox}`)

    await page.evaluate(() => {
      const back = [...document.querySelectorAll('button')]
        .find((b) => (b.textContent || '').includes('返回'))
      back?.click()
    })
    await sleep(900)
    await page.evaluate(() => {
      const p = document.querySelector('[data-testid="tg-thumb"][data-thumb-type="photo"]')
      p?.click()
    })
    await sleep(1000)
    const box = await page.evaluate(() => {
      const img = document.querySelector('[data-testid="lightbox"] img')
      const close = document.querySelector('[data-testid="lightbox-close"]')
      const i = img?.getBoundingClientRect()
      const c = close?.getBoundingClientRect()
      return {
        open: !!document.querySelector('[data-testid="lightbox"]'),
        gap: i && c ? Math.round(Math.hypot(i.right - c.right, i.top - c.top)) : -1,
      }
    })
    record('L3 点图片进灯箱', box.open, `open=${box.open}`)
    record('L4 关闭按钮贴图片（距离 ≤ 60px）', box.gap >= 0 && box.gap <= 60, `gap=${box.gap}`)

    await page.evaluate(() => document.querySelector('[data-testid="lightbox"] img')?.click())
    await sleep(500)
    const closed = await page.evaluate(() => !document.querySelector('[data-testid="lightbox"]'))
    record('L5 点图片关闭灯箱', closed, `closed=${closed}`)
    await page.screenshot(path.join(OUT, 'L_after_close.png'))
  } finally {
    await browser.close()
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const texts = {}
  for (const [k, p] of Object.entries(FILES)) texts[k] = fs.readFileSync(p, 'utf8')
  for (const e of scan(texts)) record(e.split(' ')[0], false, e.slice(3))

  if (process.argv.includes('--teeth')) {
    const TEETH = [
      { name: 'T1 视频点击回落到静态图灯箱', file: 'thumb',
        mutate: (t) => t.replace('openDefault()', 'setOpen(true)') },
      { name: 'T2 图片关闭监听改回 stopPropagation', file: 'lightbox',
        mutate: (t) => t.replace(/(<img[\s\S]{0,300}?)onClick=\{onClose\}/,
          '$1onClick={(e) => e.stopPropagation()}') },
      { name: 'T3 关闭按钮移回屏幕角', file: 'lightbox',
        mutate: (t) => t.replace('data-testid="lightbox-stage"', '') },
    ]
    let bad = 0
    for (const tooth of TEETH) {
      const mutated = { ...texts, [tooth.file]: tooth.mutate(texts[tooth.file]) }
      const red = scan(mutated).length > 0
      console.log(`${red ? '[ok  ]' : '[FAIL]'} ${tooth.name}`)
      if (!red) bad++
    }
    if (bad) {
      console.error(`teeth invalid: ${bad}/${TEETH.length}`)
      process.exit(2)
    }
  }

  if (await tcpOpen()) await liveChecks()
  else console.log('[SKIP] dev 5180 不可达，真栈门跳过（静态门已执行）')

  const failed = results.filter((r) => !r.ok)
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
    at: new Date().toISOString(), results,
  }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`)
  if (failed.length) process.exit(1)
}
main().catch((e) => { console.error(e); process.exit(1) })
