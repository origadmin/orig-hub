#!/usr/bin/env node
/**
 * BUG-657A 验收：多段跳过（不播区间）在播放器端的真实执行。
 *
 * 设计契约：skip_segments 存的是「不播区间（gaps）」，playedSegments = 全集 − gaps；
 * 播放器从首个可播区间起点起播、播到区间终点跳下一区间起点、进度条把 gaps 画成暗带、
 * 任意 seek / ±10s 落入 gap 即被钳到最近可播起点。本脚本用 CDP 真实驱动播放器验证。
 *
 * 验收矩阵（A.7）：
 *   A1 起播落在首个可播区间起点（head gap {0,30} ⇒ 内容位置 ≈ 30，非 0）；
 *   A2 播到区间终点自动跳下一区间起点（gap [120,180] 被跨过，contentTime 不落入缺口）；
 *   A3 进度条暗带数量 = 跳过区间数、位置正确（data-start/data-end 与写入一致）；
 *   A4 直接 seek 落入缺口（如 150）被钳到下一可播起点（≈180）——±10s 同此守卫；
 *   A5 冷缓存（未烤）仍从首个可播区间锚定起转（content-at-start ≈ 30 + 服务端锚定日志）；
 *   A6 端到端闭环：PATCH 写入的 skipSegments 经 GET 读回一致、且播放钳制与之吻合。
 *
 * 夹具：warm 集写 [{0,30},{120,180}]（head gap + 中段 gap，duration 需 ≥ 240s）；
 *       cold 集写 [{0,30}]（仅 head gap，验证冷流锚定从 30s 起转）。finally 全部恢复 null。
 *
 * 预检（快速失败）：若运行中的后端仍是 657A 之前的二进制（剧集对象序列化
 * skipStartSec/skipEndSec 而不含 skipSegments），PATCH {skipSegments} 会被忽略，
 * 本脚本会在此明确报错，提示需先 rebuild + resync orig-tg sidecar。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 全部断言通过；1 = 任一失败
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'bug657a')
const HEAD_GAP = { start: 0, end: 30 }
const MID_GAP = { start: 120, end: 180 }
const WARM_SEGMENTS = [HEAD_GAP, MID_GAP]
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

async function seriesDetail(TG, id) {
  const d = await (await fetch(`${TG}/api/media/series/${id}`)).json()
  return d.series ? d : d.detail || d
}

// 657A 契约：PATCH 整列替换；null = 清空。
async function patchSegments(TG, episodeId, segments) {
  const r = await fetch(`${TG}/api/media/episodes/${episodeId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skipSegments: segments }),
  })
  if (!r.ok) throw new Error(`PATCH skipSegments ep ${episodeId} -> ${r.status}`)
  return r.json()
}

async function readSegments(TG, seriesId, episodeId) {
  const d = await seriesDetail(TG, seriesId)
  const e = (d.episodes || []).find((x) => x.id === episodeId)
  return e ? e.skipSegments ?? null : undefined
}

function contentOf() {
  const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
  if (!v) return null
  const speed = Number(v.getAttribute('data-content-speed') || 1) || 1
  const offset = Number(v.getAttribute('data-content-offset') || 0) || 0
  return Math.round((v.currentTime * speed + offset) * 10) / 10
}

function bandsOf() {
  return [...document.querySelectorAll('[data-testid="player-skip-band"]')].map((el) => ({
    start: Number(el.getAttribute('data-start')),
    end: Number(el.getAttribute('data-end')),
  }))
}

// 不播区间按值比较（后端 serde 序列化键序为 {end,start}，前端为 {start,end}，
// JSON.stringify 键序敏感会误判不等 —— 按 start 升序归一后再比）。
function segEq(a, b) {
  if (!a || !b || a.length !== b.length) return false
  const ca = [...a].sort((x, y) => x.start - y.start)
  const cb = [...b].sort((x, y) => x.start - y.start)
  return ca.every((s, i) => s.start === cb[i].start && s.end === cb[i].end)
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  // ── 选样本：warm = 已烤、duration≥240、有字节；cold = 未烤、有字节 ──
  const sres = await (await fetch(`${TG}/api/media/series?limit=200`)).json()
  const seriesIds = (sres.items || sres || []).map((s) => s.id).filter(Boolean)
  let warm = null
  let cold = null
  for (const sid of seriesIds) {
    let det
    try {
      det = await seriesDetail(TG, sid)
    } catch {
      continue
    }
    for (const e of det.episodes || []) {
      if (e.kind === 'photo' || !e.itemId || !(e.sources || []).some((s) => s.hasBytes)) continue
      if (e.duration == null || e.duration < 240) continue
      let ready = false
      try {
        const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
        ready = !!(p && p.ready)
      } catch {
        ready = false
      }
      if (ready && !warm) warm = { seriesId: sid, ep: e }
      if (!ready && !cold) cold = { seriesId: sid, ep: e }
      if (warm && cold) break
    }
    if (warm && cold) break
  }
  if (!warm) throw new Error('没有「已烤且 duration≥240s」的剧集，无法做 657A 播放器验收')
  console.log(
    `[657a] warm series=${warm.seriesId} ep=${warm.ep.id} item=${warm.ep.itemId} dur=${warm.ep.duration}` +
      (cold ? ` | cold series=${cold.seriesId} ep=${cold.ep.id} item=${cold.ep.itemId}` : ' | (无 cold 集，跳过 A5)'),
  )

  // ── 预检：运行中的后端是否已是 657A 契约 ──
  const warmDet = await seriesDetail(TG, warm.seriesId)
  const probeEp = (warmDet.episodes || [])[0]
  const contractOk = probeEp && 'skipSegments' in probeEp
  if (!contractOk) {
    check(
      '预检：运行后端已是 BUG-657A 契约（ep 含 skipSegments 字段）',
      false,
      `运行中的后端是 657A 之前的二进制：ep 仍序列化 skipStartSec/skipEndSec，PATCH {skipSegments} 会被忽略。需先 rebuild + resync orig-tg sidecar（dev_services --stop → cargo build --release → sync-sidecars → --start）`,
    )
    console.log(`\n合计 ${checks.length} 项，PASS 0，FAIL ${checks.length}`)
    process.exit(1)
  }

  let cleanups = []
  const restoreAll = async () => {
    for (const c of cleanups) {
      await patchSegments(TG, c.id, null).catch(() => {})
    }
    cleanups = []
  }

  const browser = await cdp.launch()
  let step = 'init'
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )

    // ── 夹具：warm 集写多段，cold 集写 head gap ──
    await patchSegments(TG, warm.ep.id, WARM_SEGMENTS)
    cleanups.push({ id: warm.ep.id })
    if (cold) {
      await patchSegments(TG, cold.ep.id, [HEAD_GAP])
      cleanups.push({ id: cold.ep.id })
    }
    const wroteBack = await readSegments(TG, warm.seriesId, warm.ep.id)
    check(
      'A6a PATCH 多段写穿（GET 读回一致）',
      segEq(wroteBack, WARM_SEGMENTS),
      `读回=${JSON.stringify(wroteBack)} 期望=${JSON.stringify(WARM_SEGMENTS)}`,
    )

    // ── 打开 warm 集 ──
    step = 'open-warm'
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await page.evaluate(
      (x) => document.querySelector(`[data-testid="series-card"][data-series-id="${x}"]`)?.click(),
      warm.seriesId,
    )
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-focus-title"]'), {
      timeout: 30000,
    })
    await delay(800)
    await page.evaluate(
      (rowId) => document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${rowId}"]`)?.click(),
      warm.ep.id,
    )
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 0.5
      },
      { timeout: 30000 },
    )

    // A1：起播内容位置 ≈ head gap 末端（30），非 0
    step = 'a1'
    let a1c = null
    for (let i = 0; i < 12; i += 1) {
      a1c = await page.evaluate(contentOf)
      if (a1c != null && a1c > 1) break
      await delay(250)
    }
    const a1 = a1c != null && Math.abs(a1c - HEAD_GAP.end) <= 4
    check('A1 起播落在首个可播区间起点（≈30，非 0）', a1, `content-at-start=${a1c} 期望≈${HEAD_GAP.end}`)
    await page.screenshot(path.join(OUT_DIR, 'bug657a-a1-start.png'))

    // A3：暗带数量与位置
    step = 'a3'
    await delay(400)
    const bands = await page.evaluate(bandsOf)
    const a3count = bands.length === WARM_SEGMENTS.length
    const a3pos =
      bands.length === 2 &&
      bands[0].start === HEAD_GAP.start &&
      bands[0].end === HEAD_GAP.end &&
      bands[1].start === MID_GAP.start &&
      bands[1].end === MID_GAP.end
    check(
      'A3 暗带数量 = 跳过区间数（2）',
      a3count,
      `bands=${JSON.stringify(bands)}`,
    )
    check('A3 暗带位置正确（{0,30} / {120,180}）', a3pos, `bands=${JSON.stringify(bands)}`)
    await page.screenshot(path.join(OUT_DIR, 'bug657a-a3-bands.png'))

    // A2：播到首段终点（120）自动跳下一区间起点（180）
    step = 'a2'
    await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (v) v.currentTime = 119
    })
    let a2ok = false
    let a2samples = []
    for (let i = 0; i < 40; i += 1) {
      const c = await page.evaluate(contentOf)
      if (c != null) a2samples.push(c)
      // 跨过缺口后内容位置应 ≥ 180；且全程不得停在 (120,180)
      if (c != null && c >= 178) {
        a2ok = true
        break
      }
      await delay(250)
    }
    const restedInGap = a2samples.some((c) => c > MID_GAP.start + 0.5 && c < MID_GAP.end - 0.5)
    const a2 = a2ok && !restedInGap
    check(
      'A2 播到区间终点跳下一区间起点（gap [120,180] 被跨过）',
      a2,
      `末段采样=${JSON.stringify(a2samples.slice(-6))} 缺口内驻留=${restedInGap}`,
    )
    await page.screenshot(path.join(OUT_DIR, 'bug657a-a2-jumped.png'))

    // A4：直接 seek 落入缺口（150）被钳到下一可播起点（180）
    step = 'a4'
    await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (v) v.currentTime = 150
    })
    let a4c = null
    const a4samples = []
    for (let i = 0; i < 24; i += 1) {
      const c = await page.evaluate(contentOf)
      if (c != null) {
        a4c = c
        a4samples.push(c)
        if (c >= MID_GAP.end - 2) break
      }
      await delay(200)
    }
    // 钳制正确 = 终值到达下一可播起点（≈180），且未「驻留」缺口。
    // seek 落点 150 的瞬间一帧属 seek 落点本身（非播放驻留），不计为失败。
    const a4rested =
      a4samples.length >= 1 &&
      a4samples[a4samples.length - 1] > MID_GAP.start + 0.5 &&
      a4samples[a4samples.length - 1] < MID_GAP.end - 0.5
    const a4 = a4c != null && !a4rested && a4c >= MID_GAP.end - 2
    check(
      'A4 seek 落入缺口被钳到下一可播起点（≈180，不入缺口）',
      a4,
      `content=${a4c} 末段驻留缺口=${a4rested}`,
    )
    await page.screenshot(path.join(OUT_DIR, 'bug657a-a4-clamped.png'))

    // A6b：播放钳制与写入一致（已通过 A1/A2/A3 间接证明；此处再显式断言读回未漂移）
    const finalRead = await readSegments(TG, warm.seriesId, warm.ep.id)
    check(
      'A6b 写入后读回未漂移（端到端闭环）',
      segEq(finalRead, WARM_SEGMENTS),
      `读回=${JSON.stringify(finalRead)}`,
    )

    // A5：冷集 head gap 锚定（content-at-start ≈ 30 + 服务端锚定日志）
    if (cold) {
      step = 'a5'
      await page.evaluate(
        (x) => document.querySelector(`[data-testid="series-card"][data-series-id="${x}"]`)?.click(),
        cold.seriesId,
      )
      await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-focus-title"]'), {
        timeout: 30000,
      })
      await delay(600)
      await page.evaluate(
        (rowId) => document.querySelector(`[data-testid="episode-list-item-${rowId}"]`)?.click(),
        cold.ep.itemId,
      ).catch(() => {})
      await page.evaluate(
        (rowId) => document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${rowId}"]`)?.click(),
        cold.ep.id,
      )
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
        { timeout: 30000 },
      )
      let a5c = null
      for (let i = 0; i < 80; i += 1) {
        const c = await page.evaluate(contentOf)
        if (c != null && c > 1) {
          a5c = c
          break
        }
        await delay(500)
      }
      const a5 = a5c != null && Math.abs(a5c - HEAD_GAP.end) <= 4
      check('A5 冷集从首个可播区间锚定起转（content ≈ 30）', a5, `content-at-start=${a5c}`)
      await page.screenshot(path.join(OUT_DIR, 'bug657a-a5-cold-start.png'))

      // 服务端锚定日志（wire 级，BUG-658 同口径）
      let a5log = false
      try {
        const logPath = path.join(
          process.env.APPDATA || '',
          'com.origadmin.orighub',
          'logs',
          'orig-tg.log',
        )
        const lines = fs.readFileSync(logPath, 'utf8').split('\n')
        const needle = `item ${cold.ep.itemId}: anchored live stream from ${HEAD_GAP.end}.000s`
        const now = Date.now()
        a5log = lines.some((raw) => {
          const l = raw.replace(/\x1b\[[0-9;]*m/g, '')
          if (!l.includes(needle)) return false
          const m = l.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/)
          if (!m) return false
          return now - Date.parse(`${m[1]}Z`) < 10 * 60 * 1000
        })
      } catch {
        a5log = false
      }
      check(
        `A5b 服务端锚定日志（item=${cold.ep.itemId}, t=${HEAD_GAP.end}s, <10min）`,
        a5log,
        a5log ? 'found' : 'not found',
      )
    }

    await restoreAll()
  } finally {
    await restoreAll().catch(() => {})
    await browser.close().catch(() => {})
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e, `(step=${typeof step !== 'undefined' ? step : '?'})`)
  process.exit(1)
})
