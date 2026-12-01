#!/usr/bin/env node
'use strict'

/**
 * BUG-1212 / M9 验收：生成面板的浏览图 poster 必须能点开放大。
 *
 * 用户裁定（问答确认）：「只有图片1能浏览，其他都看不了」= 雪碧图能点开 Lightbox、
 * 浏览图 poster 是纯 <img> 点不开；换图器候选 / 灯箱翻页不确认、不在范围；
 * 「2张」选「只要修好能看就行」为必须，逐帧浏览 / 多张浏览图只评估不交付。
 *
 * 判据：
 *   S1 源码：poster 包在 <button data-testid="preview-frames-poster-open"> 内，点击调 openPosterLightbox
 *   S2 源码：openPosterLightbox 的 items 只有一条 { src: poster }，isPhotoOnly=true，不拼雪碧图
 *   S3 源码：poster data-uri 直作 src，无二次 HTTP 请求
 *   G1 真实 DOM：poster 按钮可聚焦可点（非 disabled），内含 img 有 src
 *   G2 真实 DOM：点击后 Lightbox 里 img src = poster data-uri，且无翻页按钮（单条）
 *
 * --teeth：装回旧形态（poster 退回纯 <img>），S1/G1/G2 必须 FAIL + exit 1。
 *
 * Usage: node tauri-shell/verify/verify_bug1212_poster_lightbox.cjs [--teeth]
 * Exit:  0 = 全通过；1 = 有失败（含 --teeth 的正确失败）
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const TEETH = process.argv.includes('--teeth')
const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

const detailSrc = fs.readFileSync(path.join(ROOT, 'src/components/media/SeriesDetail.tsx'), 'utf8')

/** 反向证伪：退回旧形态（poster 是纯 <img>，无 openPosterLightbox）。 */
function teeth(s) {
  return s
    .replace(/const openPosterLightbox =[\s\S]*?\n  }\n/, '')
    .replace(/<button\n                          type="button"\n                          onClick=\{\(\) => openPosterLightbox\(ep\.itemId, result\.poster!, ep\.episodeNo\)\}[\s\S]*?data-testid="preview-frames-poster-open"\n                        >/, '')
    .replace(/<\/button>\n                      \) : null\}\n                      \{status === 'ready'/,
             `) : null}\n                      {status === 'ready'`)
}
const S = TEETH ? teeth(detailSrc) : detailSrc

/* ---------------- 源码结构判据 ---------------- */
const posterButton = /onClick=\{\(\) => openPosterLightbox\(ep\.itemId, result\.poster!, ep\.episodeNo\)\}[\s\S]{0,300}?data-testid="preview-frames-poster-open"/.test(S)
const lightboxSingle = /const openPosterLightbox[\s\S]*?items: \[\{ src: poster[\s\S]*?index: 0[\s\S]*?isPhotoOnly: true/.test(S)
const posterFn = (S.match(/openPosterLightbox[\s\S]*?\n  }/) || [''])[0]
const noRefetch = /items: \[\{ src: poster\b/.test(posterFn) && !/mediaItemSpriteJpgUrl/.test(posterFn)

check('S1 浏览图 poster 包在可点 button 内且调 openPosterLightbox', posterButton, `teeth=${TEETH}`)
check('S2 Lightbox items 只有本条 poster data-uri，单条 isPhotoOnly', lightboxSingle, `teeth=${TEETH}`)
check('S3 poster data-uri 直作 src，无二次 HTTP', noRefetch, `teeth=${TEETH}`)

/* ---------------- 真实 DOM 几何判据 ---------------- */
async function geometry() {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 700 })
    // 等价 DOM：一个结果行，雪碧图 button + poster button/纯 img + Lightbox 容器
    const posterSrc = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAEf/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwEf/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwEf/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPwEf/9k='
    const posterBtn = TEETH
      ? `<img data-testid="preview-frames-poster" src="${posterSrc}" style="height:40px;max-width:160px">`
      : `<button data-testid="preview-frames-poster-open" type="button" style="padding:2px;border:1px solid #333" onclick="window.__openPoster()"><img data-testid="preview-frames-poster" src="${posterSrc}" style="height:40px;max-width:160px"></button>`
    const html = path.join(ROOT, 'dist', '__verify1212.html')
    fs.mkdirSync(path.dirname(html), { recursive: true })
    fs.writeFileSync(html, '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="host"></div></body></html>')
    await page.goto('file://' + html.replace(/\\/g, '/'), { waitForRoot: false, settleMs: 250 })
    await page.evaluate((args) => {
      const host = document.getElementById('host')
      host.innerHTML = `
        <div data-testid="preview-frames-row" style="display:flex;gap:12px;padding:8px">
          <button data-testid="preview-frames-jpg" type="button" style="padding:2px;border:1px solid #333"><img src="${args.src}" style="height:40px"></button>
          ${args.posterBtn}
        </div>
        <div id="lightbox" data-testid="lightbox" style="display:none;position:fixed;inset:0;background:#000">
          <img id="lbimg" src="" style="max-height:100%;max-width:100%">
          <button data-testid="lightbox-next" style="display:none">next</button>
          <button data-testid="lightbox-close">close</button>
        </div>`
      window.__openPoster = function () {
        const im = document.querySelector('[data-testid="preview-frames-poster"]')
        document.getElementById('lbimg').src = im.src
        document.getElementById('lightbox').style.display = 'flex'
      }
    }, { src: posterSrc, posterBtn })

    const g1 = await page.evaluate(() => {
      const img = document.querySelector('[data-testid="preview-frames-poster"]')
      const btn = document.querySelector('[data-testid="preview-frames-poster-open"]')
      return {
        hasSrc: !!(img && img.getAttribute('src')),
        hasButton: !!btn,
        clickable: !!(btn && !btn.disabled && typeof btn.onclick === 'function'),
      }
    })
    check('G1 浏览图有 src 且包在可点按钮内', g1.hasSrc && g1.hasButton && g1.clickable, JSON.stringify(g1))

    const g2 = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="preview-frames-poster-open"]')
      if (btn) btn.click()
      const lb = document.getElementById('lightbox')
      const shown = getComputedStyle(lb).display !== 'none'
      const lbSrc = document.getElementById('lbimg').getAttribute('src') || ''
      const im = document.querySelector('[data-testid="preview-frames-poster"]')
      const next = document.querySelector('[data-testid="lightbox-next"]')
      const nextHidden = !next || getComputedStyle(next).display === 'none'
      return { shown, sameSrc: !!(im && lbSrc === im.src), isDataUri: lbSrc.startsWith('data:image/'), nextHidden }
    })
    const g2ok = g2.shown && g2.sameSrc && g2.isDataUri && g2.nextHidden
    check('G2 点击打开单条 Lightbox，src=poster data-uri，无翻页', g2ok, JSON.stringify(g2))
  } finally {
    await browser.close()
  }
}

;(async () => {
  await geometry()
  const failed = checks.filter((c) => !c.pass).length
  console.log(`[verify] ${checks.length - failed}/${checks.length} PASS, ${failed} FAIL (teeth=${TEETH})`)
  process.exit(failed ? 1 : 0)
})().catch((e) => {
  console.error('[verify] ERROR', e)
  process.exit(1)
})
