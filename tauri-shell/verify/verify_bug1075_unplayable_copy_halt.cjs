#!/usr/bin/env node
'use strict'

/**
 * verify_bug1075_unplayable_copy_halt.cjs —— BUG-1075 验收（静态 + 真栈 CDP + 反向证伪）。
 *
 * 用户 2026-11-19：「点击无法播放的需要转码的副本播放窗口直接卡死崩溃。」
 *
 * 真栈事实（item 488；BUG-1078 纠正样本）：
 *   GET /api/media/items/488/format → available:true, directPlayable:false (h264/mpegts)
 *   GET /api/media/items/488/stream → 410 Gone, x-orig-stream: unavailable
 * 旧样本 item 2374 是 hevc/mov：BUG-1078 已用 headless:false 实测证明它可直投
 * （首帧 0.18s / 1920x1080），不再是「不可播」样本，故改用真实 MPEG-TS 条目。
 * 旧链路：/stream 410 → onError 隐式回退 /raw → /raw 也被浏览器拒绝 → fatal 遮罩，
 * 而 fatal 没有「生成可播放副本」出口；readyState 恒 0 时零帧预算也不启动。
 *
 * 判据：
 *   S1 非 native 不再把 /raw 当隐式回退；
 *   S2 nativePlayable=false 的 error 直接进 haltMissingPlayableCopy；
 *   S3 /stream 的 readyState=0 有 12s 有界兜底；
 *   S4 halted 遮罩露出 player-generate-playable-copy；
 *   S5 双语有 playableCopyRequired；
 *   S6 probe 副本结论门控 /stream；
 *   S7 门控期间两个视频槽都不渲染，杜绝跨集 stale src 偷发 /raw。
 *   R0 真栈 /format=false 且 /stream=410；
 *   R1 点开后不再请求 /raw；
 *   R2 停在 halted[data-reason="stream-unavailable"]，不是 fatal；
 *   R3 生成副本按钮可见；R4 截图留证。
 *
 * Usage: node verify_bug1075_unplayable_copy_halt.cjs [--static-only|--teeth]
 * Exit: 0 全通过 / 2 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const VP = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'VideoPlayer.tsx')
const ZH = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'en-US.json')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1075')
const APP_URL = `http://127.0.0.1:${Number(process.env.APP_PORT || 5180)}/`
const DAEMON = `http://127.0.0.1:${Number(process.env.DAEMON_PORT || 19786)}`
const ITEM_ID = Number(process.env.ITEM_ID || 488)
const SERIES_ID = Number(process.env.SERIES_ID || 116)
const EP_ID = Number(process.env.EP_ID || 458)
const TEETH = process.argv.includes('--teeth')
const STATIC_ONLY = process.argv.includes('--static-only') || TEETH

let checks = 0
const fails = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) fails.push(name)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

function staticChecks(vpSrc, zhSrc, enSrc) {
  const s = stripComments(vpSrc)
  check(
    'S1 非 native 不把 /raw 当隐式回退',
    /const derivedFallback = nativePlayable && compatSrc && compatSrc !== src \? compatSrc : undefined/.test(s) &&
      !/nativePlayable \? compatSrc : src/.test(s),
  )
  check(
    'S2 nativePlayable=false 的 error 进 halted',
    /if \(nativePlayable === false && hasVideoTrack\)/.test(s) &&
      /haltMissingPlayableCopy\(activeSrc\.includes\('\/stream'\)/.test(s),
  )
  check(
    'S3 /stream readyState=0 有有界超时兜底',
    /if \(!activeSrc\.includes\('\/stream'\)\) return/.test(s) &&
      /\}, STREAM_COPY_FRAME_TIMEOUT_MS\)/.test(s),
  )
  check(
    'S4 halted 遮罩露出生成副本按钮',
    /\{halted && !noContent && \(/.test(s) &&
      s.indexOf('data-testid="player-generate-playable-copy"') > s.indexOf('{halted && !noContent && ('),
  )
  check(
    'S5 双语含 playableCopyRequired',
    zhSrc.includes('"player.playableCopyRequired"') && enSrc.includes('"player.playableCopyRequired"'),
  )
  check(
    'S6 /stream 由 probe 副本结论门控（无副本不发媒体请求）',
    // 在线流豁免（!onlineStream）不改变「probe 副本结论门控」语义，只是不再对纯在线流设门。
    /const copyGateActive = (?:!onlineStream && )?playableCopyAvailable !== undefined/.test(s) &&
      /const copyUnavailable = copyGateActive && nativePlayable === false && playableCopyAvailable === false/.test(s) &&
      /const initialSource = copyUnavailable \|\| copyPending \? '' :/.test(s),
  )
  check(
    'S7 门控期间不渲染 stale 视频槽',
    /if \(!slotSrc \|\| copyUnavailable \|\| copyPending\) return null/.test(s),
  )
}

function teeth(vpSrc, zhSrc, enSrc) {
  console.log('[反向证伪] 静态变异')
  const cases = [
    {
      name: 'T1 恢复 /raw 隐式回退 ⇒ S1 必红',
      target: 'S1 非 native 不把 /raw 当隐式回退',
      mutate: (s) => s.replace(
        'const derivedFallback = nativePlayable && compatSrc && compatSrc !== src ? compatSrc : undefined',
        'const derivedFallback = compatSrc && compatSrc !== src ? (nativePlayable ? compatSrc : src) : undefined',
      ),
    },
    {
      name: 'T2 删除 error 停载分流 ⇒ S2 必红',
      target: 'S2 nativePlayable=false 的 error 进 halted',
      mutate: (s) => s.replace('if (nativePlayable === false && hasVideoTrack) {', 'if (false) {'),
    },
    {
      name: 'T3 超时 budget 改成立即 ⇒ S3 必红',
      target: 'S3 /stream readyState=0 有有界超时兜底',
      mutate: (s) => s.replace('}, STREAM_COPY_FRAME_TIMEOUT_MS)', '}, 1)'),
    },
    {
      name: 'T4 删除 halted 生成副本按钮 ⇒ S4 必红',
      target: 'S4 halted 遮罩露出生成副本按钮',
      mutate: (s) => s.replace('data-testid="player-generate-playable-copy"', 'data-testid="player-generate-copy-removed"'),
    },
    {
      name: 'T5 删除 probe 副本门控 ⇒ S6 必红',
      target: 'S6 /stream 由 probe 副本结论门控（无副本不发媒体请求）',
      mutate: (s) => s.replace(
        'const initialSource = copyUnavailable || copyPending ? \'\' : (streamFirst ? compatSrc! : src)',
        'const initialSource = streamFirst ? compatSrc! : src',
      ),
    },
    {
      name: 'T6 恢复渲染 stale 视频槽 ⇒ S7 必红',
      target: 'S7 门控期间不渲染 stale 视频槽',
      mutate: (s) => s.replace('if (!slotSrc || copyUnavailable || copyPending) return null', 'if (!slotSrc) return null'),
    },
  ]
  let red = 0
  for (const c of cases) {
    const snapshot = [...fails]
    const mutated = c.mutate(vpSrc)
    staticChecks(mutated, zhSrc, enSrc)
    const hit = fails.length > snapshot.length && fails.includes(c.target)
    fails.length = snapshot.length
    checks -= 1 // 本次变异诊断不计入常态检查数
    console.log(`  ${hit ? '✓' : '✗'} ${c.name}`)
    if (hit) red += 1
  }
  console.log(`TEETH: ${red === cases.length ? 'OK' : 'FAIL'}（${red}/${cases.length} 判红）`)
  if (red !== cases.length) fails.push('TEETH 未全部判红')
}

async function assertBackendFacts() {
  const fmtRes = await fetch(`${DAEMON}/api/media/items/${ITEM_ID}/format`)
  const fmt = await fmtRes.json()
  check('R0a /format 报告不可直投', fmtRes.status === 200 && fmt.directPlayable === false,
    `status=${fmtRes.status} directPlayable=${fmt.directPlayable} codec=${fmt?.format?.codec}`)
  const streamRes = await fetch(`${DAEMON}/api/media/items/${ITEM_ID}/stream`)
  check('R0b /stream 410 unavailable', streamRes.status === 410 &&
    streamRes.headers.get('x-orig-stream') === 'unavailable',
    `status=${streamRes.status} x-orig-stream=${streamRes.headers.get('x-orig-stream')}`)
}

async function runtime() {
  console.log('[运行时] 真栈 · 不可直投且无副本')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const network = { stream: [], raw: [] }
    page.conn.on('Network.responseReceived', (p) => {
      const u = String(p.response?.url || '')
      const rec = { status: p.response.status, url: u, at: Date.now() }
      if (/\/api\/media\/items\/\d+\/stream/.test(u)) network.stream.push(rec)
      if (/\/api\/media\/items\/\d+\/raw/.test(u)) network.raw.push(rec)
    })

    await page.goto(APP_URL)
    await delay(1200)
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, SERIES_ID)
    await delay(2500)

    // 只看「点击这条不可播副本之后」的取流；进入详情时的封面/格式探测不算。
    network.stream.length = 0
    network.raw.length = 0
    const picked = await page.evaluate((epId) => {
      const row = document.querySelector(`[data-testid="episode-pick"][data-episode-id="${epId}"]`)
      row?.querySelector('[data-testid="episode-row-play"]')?.click()
      return (row?.innerText || '').replace(/\s+/g, ' ').trim()
    }, EP_ID)
    console.log('PICK', picked)

    try {
      await page.waitForFunction(
        () => Boolean(document.querySelector('[data-testid="player-decode-error-halted"]')),
        { timeout: 25000 },
      )
    } catch (e) {
      const debugState = await page.evaluate(() => {
        const v = document.querySelector('video')
        return {
          viewer: Boolean(document.querySelector('[data-testid="media-viewer"]')),
          fatal: Boolean(document.querySelector('[data-testid="player-decode-error"]')),
          halted: Boolean(document.querySelector('[data-testid="player-decode-error-halted"]')),
          src: v?.currentSrc || '',
          readyState: v?.readyState ?? null,
          videoWidth: v?.videoWidth ?? 0,
          playerText: (document.querySelector('[data-testid="media-viewer"]')?.innerText || '')
            .replace(/\s+/g, ' ').trim().slice(0, 400),
        }
      })
      console.log('DEBUG_TIMEOUT', JSON.stringify({ debugState, network }))
      await page.screenshot(path.join(SHOTS, '00-timeout.png'))
      throw e
    }
    const state = await page.evaluate(() => {
      const haltedEl = document.querySelector('[data-testid="player-decode-error-halted"]')
      const btn = document.querySelector('[data-testid="player-generate-playable-copy"]')
      const fatalEl = document.querySelector('[data-testid="player-decode-error"]')
      const v = document.querySelector('video')
      return {
        reason: haltedEl?.getAttribute('data-reason') || null,
        halted: Boolean(haltedEl && getComputedStyle(haltedEl).display !== 'none'),
        fatal: Boolean(fatalEl && getComputedStyle(fatalEl).display !== 'none'),
        generate: Boolean(btn && getComputedStyle(btn).display !== 'none'),
        text: (haltedEl?.innerText || '').replace(/\s+/g, ' ').trim(),
        currentSrc: v?.currentSrc || '',
        readyState: v?.readyState ?? null,
        gate: (() => {
          const el = document.querySelector('[role="application"]')
          return {
            copy: el?.getAttribute('data-copy-gate') || null,
            native: el?.getAttribute('data-native-playable') || null,
            source: el?.getAttribute('data-source-state') || null,
          }
        })(),
        videoCount: document.querySelectorAll('video').length,
      }
    })
    console.log('STATE', JSON.stringify({ ...state, network }))
    const streamMedia = network.stream.filter((r) => !r.url.includes('probe=1'))
    const rawMedia = network.raw
    check('R1 无副本时不发 /stream 媒体请求、不回退 /raw',
      streamMedia.length === 0 && rawMedia.length === 0,
      `streamMedia=${JSON.stringify(streamMedia)} rawMedia=${JSON.stringify(rawMedia)}`)
    check('R2 停在 halted[stream-unavailable]，不是 fatal',
      state.halted && state.reason === 'stream-unavailable' && !state.fatal,
      `halted=${state.halted} reason=${state.reason} fatal=${state.fatal}`)
    check('R3 生成可播放副本按钮可见', state.generate, state.text.slice(0, 120))
    check('R4 门控状态外显 unavailable（跨集不留 stale 源）',
      state.gate.copy === 'false' && state.gate.native === 'false' && state.gate.source === 'unavailable',
      JSON.stringify(state.gate))
    await page.screenshot(path.join(SHOTS, '01-unplayable-copy-halt.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  const vpSrc = fs.readFileSync(VP, 'utf8')
  const zhSrc = fs.readFileSync(ZH, 'utf8')
  const enSrc = fs.readFileSync(EN, 'utf8')
  console.log('[静态] BUG-1075 结构性判据')
  staticChecks(vpSrc, zhSrc, enSrc)
  if (TEETH) teeth(vpSrc, zhSrc, enSrc)
  if (!STATIC_ONLY) {
    await assertBackendFacts()
    await runtime()
  }
  console.log(`\nRESULT: ${fails.length ? `${fails.length} FAIL` : 'ALL PASS'}（${checks} checks）`)
  if (fails.length) {
    console.log('FAILED:', fails.join(' | '))
    process.exit(2)
  }
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : String(e))
  process.exit(2)
})
