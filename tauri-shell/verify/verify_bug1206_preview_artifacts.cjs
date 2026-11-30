#!/usr/bin/env node
'use strict'
/**
 * BUG-1206 验收：浏览图面板的两种产物事实不得被单一 status 吞掉。
 *
 * A 静态门：后端返回 has_sprite / has_poster，前端按事实渲染，生成仍逐条 + abort。
 * T 反向突变：把行渲染改回 status === 'ready'，A5 必须判红。
 * G 真机门：打开剧集「生成浏览图」面板，逐行核对「有雪碧图必显示 jpg、
 *   有 poster 必显示浏览图」，截图落 verify_shots/bug1206-preview-artifacts/。
 *
 * 用法：node tauri-shell/verify/verify_bug1206_preview_artifacts.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const UI = process.env.BUG1206_UI || 'http://127.0.0.1:5180/'
const SHOTS = path.join(REPO, 'verify_shots', 'bug1206-preview-artifacts')
const FILES = {
  routes: path.join(REPO, 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs'),
  detail: path.join(ROOT, 'src', 'components', 'media', 'SeriesDetail.tsx'),
  api: path.join(ROOT, 'src', 'api', 'media.ts'),
}
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const read = (k) => fs.readFileSync(FILES[k], 'utf8')
const SPRITE_RENDER_FACT = "{result?.hasSprite || status === 'ready' ? ("
const spriteFactGate = (s) => s.includes(SPRITE_RENDER_FACT)

function staticGate() {
  console.log('\n[A 静态门]')
  const routes = read('routes')
  const detail = read('detail')
  const api = read('api')

  ok('A1 只读状态区分 sprite_only',
    /fn sprite_status_of[\s\S]*?\(true, false\) => "sprite_only"/.test(routes))
  ok('A2 生成结果回传 has_sprite / has_poster',
    /struct SpriteGenerateResult[\s\S]*?has_sprite: bool[\s\S]*?has_poster: bool/.test(routes))
  ok('A3 状态端点回传 has_sprite',
    /struct SpriteStatusItem[\s\S]*?has_sprite: bool/.test(routes))
  ok('A4 前端类型与后端字段同形',
    /'sprite_only'/.test(api)
    && /has_sprite: boolean/.test(api)
    && /has_poster: boolean/.test(api)
    && /hasSprite: row\.has_sprite/.test(detail))
  ok('A5 雪碧图按事实显示，不按 status 显示', spriteFactGate(detail))
  ok('A6 浏览图按 poster 事实显示，不额外门 status',
    detail.includes('{result?.poster ? (')
    && !detail.includes("{status === 'ready' && result?.poster ? ("))
  ok('A7 换图器按雪碧图事实启用',
    /previewUsableItems[\s\S]{0,400}?data-testid="preview-frames-open-picker"/.test(detail))
  ok('A8 逐条生成 + 关闭取消后续未提交条目',
    /generateSprites\(\[id\], ctrl\.signal\)/.test(detail) && /previewAbortRef\.current\?\.abort\(\)/.test(detail))
}

function teeth() {
  console.log('\n[T 反向突变门]')
  const detail = read('detail')
  const broken = detail.split("{result?.hasSprite || status === 'ready' ? (")
    .join("{status === 'ready' ? (")
  ok('T1 把雪碧图显示改回 status 门必须被 A5 判红',
    broken !== detail && !spriteFactGate(broken))
}

async function uiGate() {
  console.log('\n[G 真机门 · 面板逐行产物事实]')
  let browser
  try {
    fs.mkdirSync(SHOTS, { recursive: true })
    browser = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1440, height: 900 } })
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 800))
    await page.evaluate(() => document.querySelector('[data-testid="series-card"]')?.click())
    await new Promise((r) => setTimeout(r, 800))
    await page.evaluate(() => document.querySelector('[data-testid="series-preview-frames"]')?.click())
    await new Promise((r) => setTimeout(r, 2000))

    const state = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="preview-frames-row"]')
        ? document.querySelector('[data-testid="preview-frames-row"]').closest('[role="dialog"]')
          || document.querySelector('[data-testid="preview-frames-row"]').parentElement?.parentElement
        : null
      const rows = [...document.querySelectorAll('[data-testid="preview-frames-row"]')]
      const empty = document.querySelector('[data-testid="preview-frames-empty"]')
      return {
        panel: Boolean(panel),
        rows: rows.map((r) => ({
          sprite: r.getAttribute('data-sprite-ready') === '1',
          poster: r.getAttribute('data-poster-ready') === '1',
          jpg: Boolean(r.querySelector('[data-testid="preview-frames-jpg"]')),
          image: Boolean(r.querySelector('[data-testid="preview-frames-poster"]')),
        })),
        empty: Boolean(empty),
      }
    })

    ok('G0 面板可达（有行或明确的空态）', state.rows.length > 0 || state.empty,
      `rows=${state.rows.length} empty=${state.empty}`)
    const spriteBroken = state.rows.filter((r) => r.sprite && !r.jpg)
    const posterBroken = state.rows.filter((r) => r.poster && !r.image)
    ok('G1 有雪碧图的行一定显示换图 jpg', spriteBroken.length === 0,
      `violations=${spriteBroken.length}/${state.rows.length}`)
    ok('G2 有浏览图的行一定显示卡片图', posterBroken.length === 0,
      `violations=${posterBroken.length}/${state.rows.length}`)
    const shot = path.join(SHOTS, 'preview-artifacts.png')
    await page.screenshot(shot)
    console.log('  截图:', shot)
  } catch (e) {
    ok('G 真机可达', false, String(e))
  } finally {
    if (browser) await browser.close()
  }
}

staticGate()
uiGate().then(() => {
  teeth()
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} ===`)
  if (fail) process.exitCode = 1
})
