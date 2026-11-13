#!/usr/bin/env node
'use strict'

/**
 * verify_bug977_cache_state_truth.cjs —— BUG-977 验收（含反向证伪）。
 *
 * 用户 2026-11-13 21:34：「逻辑完全不对. 缓存了没法播放.」
 *
 * 判据（两条，都是**事实级**而不是文案级）：
 *   A. 界面不得由「任务记录说 done」推断「现在没有内容」——
 *      `episodeCacheStatus()` 对 `done` 只能说「没有任务态」，字节事实另由 `hasMediaBytes` 回答。
 *   B. 「处理中」只能由**在途任务**驱动。后端 `caching` 的含义是「有字节、H.264 代理未落盘」，
 *      它常常是没人推进的静止态 ⇒ 必须渲染成「待优化」，否则用户永远等一件没人在做的事。
 *
 * 反向证伪（每条断言都验过牙）：
 *   · 把 `case 'done'` 改回 `done-no-bytes` ⇒ S1/S2 红；
 *   · 把 `if (taskActive)` 改回 `if (st === 'queued' || st === 'caching')` ⇒ R3 红（现场 2/4 集）。
 *
 * Usage: APP_PORT(5180) DAEMON_PORT(19786) SERIES_ID(1021) node verify_bug977_cache_state_truth.cjs [--runtime]
 * Exit:  0 全通过 / 2 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug977')
const APP_URL = `http://127.0.0.1:${Number(process.env.APP_PORT || 5180)}/`
const DAEMON = `http://127.0.0.1:${Number(process.env.DAEMON_PORT || 19786)}`
const SERIES_ID = Number(process.env.SERIES_ID || 1021)
const RUNTIME = process.argv.includes('--runtime')

let checks = 0
const fails = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) fails.push(name)
}
const read = (p) => fs.readFileSync(p, 'utf8')
/**
 * 断言必须只看**代码**：注释里会引用被推翻的旧实现（那是契约说明，不是实现）。
 * 不剥离注释的静态判据会把「注释解释了旧写法」判成「旧写法还在」，属假红。
 */
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^'"\n]*$/gm, '')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// ───────────────────────────── 静态段 ─────────────────────────────
console.log('[静态] 判据实现')
const mediaSources = stripComments(read(path.join(SRC, 'lib', 'mediaSources.ts')))
const playState = stripComments(read(path.join(SRC, 'components', 'media', 'episodePlayState.tsx')))
const seriesDetail = stripComments(read(path.join(SRC, 'components', 'media', 'SeriesDetail.tsx')))
const zh = read(path.join(SRC, 'i18n', 'locales', 'zh-CN.json'))
const en = read(path.join(SRC, 'i18n', 'locales', 'en-US.json'))

check(
  'S1 任务态枚举里不再有 done-no-bytes',
  !/done-no-bytes/.test(mediaSources),
  'mediaSources.ts',
)
check(
  "S2 done 归 no-task（不再造「完成但无内容」）",
  /case 'done':[\s\S]{0,300}?return\s*\{\s*kind:\s*'no-task'\s*\}/.test(mediaSources) &&
    !/case 'done':[\s\S]{0,160}?done-no-bytes/.test(mediaSources),
  'episodeCacheStatus',
)
check(
  'S3 processing 由在途任务驱动（taskActive），不再吃后端 caching',
  /const taskActive\s*=[\s\S]{0,160}?if \(taskActive\) return 'processing'/.test(playState) &&
    !/if \(st === 'queued' \|\| st === 'caching'\) return 'processing'/.test(playState),
  'episodePlayState',
)
check(
  'S4 选集行不再渲染该状态',
  !/done-no-bytes/.test(seriesDetail) && !/cacheDoneNoBytes/.test(seriesDetail),
  'SeriesDetail.tsx',
)
check(
  'S5 双语包已删除该文案键',
  !/"media\.episode\.cacheDoneNoBytes"/.test(zh) && !/"media\.episode\.cacheDoneNoBytes"/.test(en),
  'zh-CN / en-US',
)

// ───────────────────────────── 运行时段 ─────────────────────────────
async function runtime() {
  console.log('[运行时] 真栈 · 剧集详情状态灯')
  fs.mkdirSync(SHOTS, { recursive: true })
  const detail = await (await fetch(`${DAEMON}/api/media/series/${SERIES_ID}`)).json()
  const eps = detail.episodes || []
  const byId = new Map(eps.map((e) => [String(e.id), e]))

  // 需要「无代理且无在途烤制」的事实：probe 的回答比任何推测都硬
  const probe = new Map()
  for (const e of eps) {
    try {
      const r = await (await fetch(`${DAEMON}/api/media/items/${e.itemId}/stream?probe=1`)).json()
      probe.set(String(e.id), r)
    } catch {
      probe.set(String(e.id), null)
    }
  }

  // R3 需要**静止态样本**（有字节 / 无代理 / 无在途烤制）。现场不一定恰好有 ——
  // 依赖现场数据会让判据随数据漂移（今天 all-pass、明天 no sample）。这里自己造样本：
  // 把某一集的代理文件临时挪走（`.stash`），跑完在 finally 原样挪回。
  // 代理是**派生缓存**（可重建，见 routes.rs 代理目录注释），挪移与还原都不产生业务副作用。
  const stash = []
  for (const e of eps) {
    if (e.hasBytes !== true) continue
    const p = probe.get(String(e.id))
    if (!p || !p.proxyPath) continue
    const stashed = `${p.proxyPath}.stash`
    try {
      fs.renameSync(p.proxyPath, stashed)
      stash.push({ from: p.proxyPath, to: stashed })
      probe.set(String(e.id), { ...p, ready: false, proxyPath: null })
      console.log('STASH', p.proxyPath)
      break
    } catch (err) {
      console.log('STASH_FAILED', String(err && err.message).slice(0, 120))
    }
  }

  let rows = []
  let browser = null
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL)
    await delay(1500)
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await delay(600)
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, SERIES_ID)
    await delay(3000)

    rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="episode-pick"]')).map((row) => {
        const dot = row.querySelector('[data-testid="episode-play-state"]')
        return {
          episodeId: row.getAttribute('data-episode-id'),
          text: (row.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
          state: dot?.getAttribute('data-state') ?? null,
          cached: dot?.getAttribute('data-cached') ?? null,
          cacheStatus: dot?.getAttribute('data-cache-status') ?? null,
          color: dot ? getComputedStyle(dot).color : null,
          noBytesText: row.querySelector('[data-testid="episode-nobytes"]')?.textContent ?? null,
        }
      }),
    )
    await page.screenshot(path.join(SHOTS, '01-series-states.png'))
  } finally {
    if (browser) await browser.close()
    for (const s of stash) {
      try {
        fs.renameSync(s.to, s.from)
        console.log('RESTORE', s.from)
      } catch (err) {
        console.log('RESTORE_FAILED', String(err && err.message).slice(0, 120))
      }
    }
  }

  console.log('ROWS', JSON.stringify(rows, null, 1))

  // R1 每行都有状态灯
  check('R1 每行都渲染状态灯', rows.length > 0 && rows.every((r) => r.state), `${rows.length} 行`)

  // R2 常驻行零错误内容（BUG-975 铁律）
  const bad = rows.filter((r) => /缓存完成但无内容|Cached but empty/.test(r.text + (r.noBytesText || '')))
  check('R2 行内无「缓存完成但无内容」', bad.length === 0, bad.map((b) => b.text).join(' | ') || 'none')

  // R3 有字节 + 代理未落盘 + 无在途烤制 ⇒ 就是「已缓存」。
  //
  // ★ BUG-979 判据迁移（2026-11-13）：这里原本要求渲染成 `preparing`（待优化），
  //   前提是「无代理 ⇒ 放不动」。实测推翻：无代理走 `x-orig-stream: live`，
  //   首帧 1.7–4.7s、15 秒内时间轴推进 14.96s，与有代理一样流畅。
  //   既然用户点开就能看，`preparing` 就是界面在声称一件用户不用做的事
  //   （用户原话「能放为什么要预烤?」），该档已删除。
  const stagnant = rows.filter((r) => {
    const ep = byId.get(r.episodeId)
    const p = probe.get(r.episodeId)
    return !!ep && ep.hasBytes === true && p && p.ready === false && (p.bakeStatus ?? null) === null
  })
  check(
    'R3 静止态（有字节/无代理/无任务）渲染为 playable',
    stagnant.length > 0 && stagnant.every((r) => r.state === 'playable'),
    stagnant.map((s) => `ep${s.episodeId}:${s.state}`).join(', ') || 'no stagnant row',
  )

  // R4 无字节的行不得声称已缓存
  const noBytes = rows.filter((r) => {
    const ep = byId.get(r.episodeId)
    return !!ep && ep.hasBytes !== true
  })
  check(
    'R4 无字节行不冒充 playable',
    noBytes.every((r) => r.state !== 'playable'),
    noBytes.map((r) => `ep${r.episodeId}:${r.state}`).join(', ') || 'none',
  )

  // R5 `preparing` 档必须彻底退场（换任何形式渲染都算违规）
  const ghost = rows.filter((r) => r.state === 'preparing')
  check(
    'R5 不再出现 preparing（待优化）',
    ghost.length === 0,
    ghost.map((r) => `ep${r.episodeId}`).join(', ') || 'none',
  )
}

;(async () => {
  if (RUNTIME) await runtime()
  console.log(RUNTIME ? `\nRESULT: ${fails.length ? `${fails.length} FAIL` : 'ALL PASS'}` : `\nRESULT(静态): ${fails.length ? `${fails.length} FAIL` : 'ALL PASS'}`)
  if (fails.length) {
    console.log('FAILED:', fails.join(' | '))
    process.exit(2)
  }
})().catch((e) => {
  console.error('FATAL', e && e.message)
  process.exit(2)
})
