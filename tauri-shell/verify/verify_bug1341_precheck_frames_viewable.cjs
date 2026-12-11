#!/usr/bin/env node
'use strict'
/**
 * BUG-1341 判据：入库前预检「五帧」在界面上**不可目检**。
 *
 * 用户原话：「入库前预检 生成内容图片无法查看」。
 * 2026-12-10 实测取证（`_probe_bug1341_frames_dom.cjs`，1280×900，dev 5180）：
 *   后端完全正常 —— 5/5 帧为真 JPEG（data:image/jpeg;base64），索引 902~16424 样本，
 *   moov 在尾部的 125MB / 473MB 文件同样 5/5 成功；
 *   DOM 侧五帧各 **64×48 px**、`cursor:auto`、无 `title`、点击无任何反应。
 * ⇒ 缺陷层是**前端展示**，不是抽帧。64×48 无法判断水印（水印是画面上的小字）。
 *
 * 判据（不随代码动）：
 *   F1 帧位恒定五格：无论 ok/unknown，`tg-filter-probe-frame` 恒为 5。
 *   F2 帧不吞不造：后端 `frames[i].status==='ok' && dataUrl` 的每一格，DOM 必须是
 *      `<img src="data:image/jpeg...">`；后端 unknown 的格 DOM 不得有 `<img>`（不伪造画面）。
 *   F3 必须能放大：点击任一可看帧位 ⇒ 出现灯箱，箱内 `<img>` 渲染宽度 ≥ 640px
 *      或 ≥ 视口宽 50%（二者取或），且 ≥ 原帧位宽度的 4 倍。
 *   F4 必须给出可点提示：可看帧位的 computed cursor ∈ {zoom-in, pointer}。
 *   F5 取不到必须说原因：无 `<img>` 的帧位，`title` 或可见文本长度 ≥ 8，
 *      且不得是裸 `?`（BUG-1319 R4「取不到就是 unknown + 具体原因」的界面侧）。
 *
 * 反向证伪（--teeth）：把 onClick / cursor 提示 / title / reason 引用逐个摘掉，
 * 对应判据必须变红 —— 否则这条判据没有牙齿。
 *
 * Run: node tauri-shell/verify/verify_bug1341_precheck_frames_viewable.cjs [--static-only] [--teeth]
 * 前置：dev 5180 + daemon 19786 + orig-tg 19787（真栈判据需要）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgFilterPanel.tsx')
/* BUG-1341 NG 复报：主入口修好了，副入口（TgPanel 里的入库弹窗）仍是 64×48 死图。
   判据必须同时覆盖两个 surface，不能只测修过的那一个。 */
const SRC_SECONDARY = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(ROOT, 'verify_shots', 'bug1341-precheck-frames')
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0
let fail = 0
let skipped = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log(`PASS ${name}`)
  } else {
    fail += 1
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const skip = (name, why) => {
  skipped += 1
  console.log(`SKIP ${name} — ${why}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------- L2 静态契约：帧位必须自带放大入口与原因出口 ---------- */

/** 取出帧位那段 JSX（以 testid 为锚，向后取一个足够覆盖该格子的窗口）。 */
function frameTileBlock(src, testid) {
  const anchor = src.indexOf(`data-testid="${testid}"`)
  if (anchor < 0) return ''
  const from = Math.max(0, anchor - 900)
  const to = Math.min(src.length, anchor + 1400)
  return src.slice(from, to)
}

function frameTileContract(src, testid) {
  const b = frameTileBlock(src, testid)
  return {
    present: b.length > 0,
    zoomEntry: /onClick\s*=/.test(b),
    cursorAffordance: /cursor-(zoom-in|pointer)/.test(b),
    titleCarriesReason: /title\s*=/.test(b),
    /* 必须是**帧级** reason（`f?.reason`）。`res?.reason` 是整次预检的总原因，
       unknown 的单帧写「该帧为什么没有」只能靠帧级字段；总原因不能冒充单帧原因。 */
    reasonReferenced: /f\?\.reason|f\.reason/.test(b),
  }
}

/* ---------- 主流程 ---------- */

async function main() {
  const src = fs.readFileSync(SRC, 'utf8')
  const srcSecondary = fs.readFileSync(SRC_SECONDARY, 'utf8')
  const surfaces = [
    { name: '主入口', src, testid: 'tg-filter-probe-frame' },
    { name: '副入口', src: srcSecondary, testid: 'tg-filter-cache-probe-frame' },
  ]

  for (const surface of surfaces) {
    const c = frameTileContract(surface.src, surface.testid)
    ok(`L2a ${surface.name} 帧位代码块存在（锚点未漂移）`, c.present)
    ok(`L2b ${surface.name} 帧位有放大入口（onClick）`, c.zoomEntry)
    ok(`L2c ${surface.name} 帧位有可点提示（cursor-zoom-in|pointer）`, c.cursorAffordance)
    ok(`L2d ${surface.name} 帧位 title 承载原因/提示`, c.titleCarriesReason)
    ok(`L2e ${surface.name} 帧位引用后端 reason（取不到要说原因）`, c.reasonReferenced)
  }

  if (TEETH) {
    /* 反向证伪：只在该帧位代码块内做替换（全文件替换会误伤别处同名属性，
       导致「变异生效了但改的不是被测点」这种假绿）。两个 surface 各自变异。 */
    for (const surface of surfaces) {
      const anchor = surface.src.indexOf(`data-testid="${surface.testid}"`)
      const from = Math.max(0, anchor - 900)
      const to = Math.min(surface.src.length, anchor + 1400)
      const block = surface.src.slice(from, to)
      const mutate = (fn) => {
        const mutatedBlock = fn(block)
        return surface.src.slice(0, from) + mutatedBlock + surface.src.slice(to)
      }
      const mutations = [
        ['M1 摘掉 onClick', mutate((b) => b.replace(/onClick=/g, 'data-noop=')), 'zoomEntry'],
        ['M2 摘掉 cursor 提示', mutate((b) => b.replace(/cursor-zoom-in/g, 'cursor-auto')), 'cursorAffordance'],
        ['M3 摘掉 title', mutate((b) => b.replace(/title=/g, 'data-tip=')), 'titleCarriesReason'],
        ['M4 把帧级 reason 换成总原因', mutate((b) => b.replace(/f\?\.reason/g, 'probe.result?.reason')), 'reasonReferenced'],
      ]
      for (const [name, mutated, key] of mutations) {
        const changed = mutated !== surface.src
        const got = frameTileContract(mutated, surface.testid)[key]
        ok(`L3 ${surface.name} ${name} ⇒ 判据必须变红`, changed && got === false, changed ? `判据仍为 ${got}` : '变异未生效（锚点漂移）')
      }
    }
  }

  if (STATIC_ONLY) return finish()

  /* ---------- L5 真浏览器 DOM ---------- */
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const live = {}
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)

    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-tg"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )

    // 挑一条有命中的规则
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      const scored = rows
        .map((r) => {
          const cEl = r.querySelector('[data-testid="tg-filter-hits-count"]')
          const n = Number((cEl ? cEl.innerText : '').replace(/[^\d]/g, '')) || 0
          return { r, n }
        })
        .sort((a, b) => b.n - a.n)
      for (const s of scored) {
        if (s.n <= 0) continue
        const btn = s.r.querySelector('button')
        if (btn) btn.click()
        await new Promise((r) => setTimeout(r, 1500))
        const hits = document.querySelectorAll(
          '[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]',
        ).length
        if (hits > 0) return { label: (s.r.innerText || '').slice(0, 40), hits }
      }
      return null
    })
    if (!picked) {
      skip('L5 真栈五帧判据', '没有可用命中规则（夹具缺失）')
      return finish()
    }

    // 展开到探测卡
    const expanded = await page.evaluate(async () => {
      const hits = [
        ...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]'),
      ]
      for (let i = 0; i < hits.length; i += 1) {
        const body = hits[i].querySelector('button, [role="button"]') || hits[i]
        body.click()
        await new Promise((r) => setTimeout(r, 150))
        if (document.querySelector('[data-testid="tg-filter-probe-button"]')) return i
        body.click()
        await new Promise((r) => setTimeout(r, 60))
      }
      return -1
    })
    if (expanded < 0) {
      skip('L5 真栈五帧判据', '没有命中单元能展开出探测卡')
      return finish()
    }

    // 钩住 fetch，拿 UI 真正消费的那份预检响应（判据与产品同源，不另发一次请求冒充）
    await page.evaluate(() => {
      window.__probeResp = null
      const orig = window.fetch
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const p = orig.call(this, input, init)
        if (url.includes('/api/tg/monitor/probe')) {
          p.then((r) => r.clone().json().then((j) => { window.__probeResp = j }).catch(() => {}))
        }
        return p
      }
    })

    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-button"]')
      if (b) b.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-probe-result"]'),
      { timeout: 120000 },
    )
    await sleep(800)
    // BL10：探测结果默认折叠成一行（用户裁定卡片不许被五帧撑高）。
    // 五帧判据不变，只是先点一次展开入口再看真实 DOM —— 判的是展开后的 1:1 渲染。
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-toggle"]')
      if (b && b.getAttribute('data-expanded') !== 'true') b.click()
    })
    await sleep(500)

    const dom = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('[data-testid="tg-filter-probe-frame"]')]
      return {
        count: tiles.length,
        tiles: tiles.map((el) => {
          const r = el.getBoundingClientRect()
          const img = el.querySelector('img')
          return {
            pct: el.getAttribute('data-pct'),
            status: el.getAttribute('data-status'),
            w: Math.round(r.width),
            h: Math.round(r.height),
            hasImg: !!img,
            srcHead: img ? String(img.getAttribute('src')).slice(0, 24) : null,
            cursor: getComputedStyle(el).cursor,
            title: el.getAttribute('title') || '',
            text: (el.innerText || '').trim(),
          }
        }),
      }
    })
    const api = await page.evaluate(() => window.__probeResp)
    live.dom = dom
    live.apiFrames = api ? api.frames : null

    ok('L5a 帧位恒为五格', dom.count === 5, `count=${dom.count}`)

    if (!api || !Array.isArray(api.frames)) {
      skip('L5b 帧 1:1 渲染（不吞不造）', '未捕获到预检响应')
    } else {
      const expect = api.frames.map((f) => f.status === 'ok' && !!f.dataUrl)
      const got = dom.tiles.map((t) => t.hasImg && String(t.srcHead).startsWith('data:image/jpeg'))
      const mismatch = expect
        .map((e, i) => (e === got[i] ? null : `#${i} 期望${e} 实际${got[i]}`))
        .filter(Boolean)
      ok(
        'L5b 帧 1:1 渲染（ok 帧出图 / unknown 帧不伪造）',
        expect.length === dom.tiles.length && mismatch.length === 0,
        mismatch.join('; '),
      )

      const viewable = dom.tiles.filter((t) => t.hasImg)
      if (viewable.length === 0) {
        skip('L5c 可放大', '本样本五帧全 unknown（后端未产出，属 BUG-1340 范围）')
      } else {
        const cursorBad = viewable.filter((t) => !['zoom-in', 'pointer'].includes(t.cursor))
        ok('L5c 可看帧位有可点提示', cursorBad.length === 0, cursorBad.map((t) => `${t.pct}%:${t.cursor}`).join(','))

        const clicked = await page.evaluate(async () => {
          const tile = [...document.querySelectorAll('[data-testid="tg-filter-probe-frame"]')].find(
            (el) => el.querySelector('img'),
          )
          if (!tile) return { clicked: false }
          const before = tile.getBoundingClientRect()
          tile.click()
          await new Promise((r) => setTimeout(r, 700))
          const lb = document.querySelector('[data-testid="lightbox"]')
          const stage = document.querySelector('[data-testid="lightbox-stage"]')
          const img = stage ? stage.querySelector('img') : null
          const r = img ? img.getBoundingClientRect() : null
          return {
            clicked: true,
            lightbox: !!lb,
            w: r ? Math.round(r.width) : null,
            h: r ? Math.round(r.height) : null,
            tileW: Math.round(before.width),
            vw: window.innerWidth,
            vh: window.innerHeight,
          }
        })
        live.zoom = clicked
        /* 「可目检」= 图片被**视口**限制，而不是被版式缩成小图。
           不能按宽度定阈值：实测样本是 1080×1920 竖屏片，灯箱里 480×854 ——
           宽度小于 640 是因为高度先触顶，那恰恰是正确的满屏行为。
           故取「任一方向 ≥ 视口 50%」。 */
        const fill = clicked.lightbox && clicked.w != null && clicked.h != null
          ? Math.max(clicked.w / clicked.vw, clicked.h / (clicked.vh || 900))
          : 0
        const bigEnough = fill >= 0.5
        ok(
          'L5d 点击帧位开出灯箱且可目检（任一方向 ≥ 视口 50%）',
          bigEnough,
          `${JSON.stringify(clicked)} fill=${fill.toFixed(2)}`,
        )
        ok(
          'L5e 放大后至少为原帧位 4 倍宽',
          clicked.lightbox && clicked.w != null && clicked.w >= clicked.tileW * 4,
          `w=${clicked.w} tileW=${clicked.tileW}`,
        )
      }
    }

    const unknownTiles = dom.tiles.filter((t) => !t.hasImg)
    if (unknownTiles.length === 0) {
      skip('L5f unknown 帧必须说原因', '本样本无 unknown 帧（静态判据 L2e 已覆盖出口）')
    } else {
      const bad = unknownTiles.filter((t) => {
        const readable = Math.max(t.title.length, t.text.length)
        return readable < 8 || t.text === '?'
      })
      ok('L5f unknown 帧必须给出可读原因（非裸 ?）', bad.length === 0, JSON.stringify(bad))
    }

    await page.screenshot(path.join(OUT, 'frames.png'))
  } finally {
    await browser.close()
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(live, null, 2))
  }

  finish()
}

function finish() {
  console.log(`\nRESULT pass=${pass} fail=${fail} skip=${skipped}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('VERIFY ERROR:', e.message)
  process.exit(1)
})
