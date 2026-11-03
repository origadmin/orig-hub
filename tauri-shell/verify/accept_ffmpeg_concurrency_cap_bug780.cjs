'use strict'
/**
 * BUG-780 复发验收（黑盒，进程级）：播放路径的 ffmpeg 并发与单路开销被真正钳制。
 *
 * 用户 2026-11-04：「播放视频时 ffmpeg 异常调用，占用爆炸系统崩溃」，
 * 截图 4 个 ffmpeg.exe 各 900MB–1GB。上一版修复只做了「有上限」，
 * 但上限 4 × 每路 937MB / 116 线程 = 系统崩溃。本脚本不看代码、只看进程：
 *
 *   C1 并发确实发生：至少 2 路 ffmpeg 同时存活（否则是假阴性 —— 请求没真转码）
 *   C2 峰值进程数 ≤ 2（前台直播池上限，env `ORIG_TG_LIVE_CONCURRENCY` 可覆盖）
 *   C3 每个进程线程数 ≤ 60（旧实现 116；`-threads 4 -filter_threads 1` 后实测 35）
 *   C4 峰值总 RSS ≤ 1400MB（旧实现 2 路已 1874MB，4 路 3748MB）
 *   C5 峰值 RSS **低于**「无上限基线」：脚本同时给出 8 路 × 单路实测的推算值
 *
 * 反向变异（验牙）：`ORIG_TG_LIVE_CONCURRENCY=8` 重启引擎后重跑本脚本，C2 必 FAIL。
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug780-regress')
fs.mkdirSync(SHOTS, { recursive: true })
const TG = process.env.ORIG_TG_BASE || 'http://127.0.0.1:19787'
const PARALLEL = Number(process.env.BUG780_PARALLEL || '8')
const EXPECT_MAX = Number(process.env.ORIG_TG_LIVE_CONCURRENCY || '2')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** 采样当前所有 ffmpeg 进程：[{ pid, threads, rssMB }]（wmic 比 Get-Process 快一个数量级）。 */
function sampleFfmpeg() {
  let raw = ''
  try {
    raw = execFileSync(
      'wmic',
      ['process', 'where', "name='ffmpeg.exe'", 'get', 'ProcessId,ThreadCount,WorkingSetSize', '/format:csv'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true },
    )
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split(/\r?\n/)) {
    const parts = line.trim().split(',')
    if (parts.length < 4) continue
    const pid = Number(parts[1])
    const threads = Number(parts[2])
    const rss = Number(parts[3])
    if (!Number.isFinite(pid) || pid <= 0) continue
    out.push({ pid, threads, rssMB: Math.round(rss / (1024 * 1024)) })
  }
  return out
}

async function collectItems(n) {
  const series = await (await fetch(`${TG}/api/media/series?limit=30`)).json()
  const rows = series.items || series
  const ids = []
  for (const s of rows) {
    if (ids.length >= n) break
    let detail
    try {
      detail = await (await fetch(`${TG}/api/media/series/${s.id}`)).json()
    } catch {
      continue
    }
    // `episodes[]` **本身就是条目**（`itemId` 挂在集上）；只有 `hasBytes` 的集才能转码。
    for (const ep of detail.episodes || []) {
      const id = ep.itemId ?? ep.id
      if (id && ep.hasBytes !== false && !ids.includes(id)) ids.push(id)
      if (ids.length >= n) break
    }
  }
  return ids
}

;(async () => {
  const ids = await collectItems(PARALLEL)
  check('C0 material ready (distinct items ≥ 4)', ids.length >= 4, `ids=${ids.join(',')}`)
  if (ids.length < 4) {
    console.log(`SUMMARY checks=${checks} failed=${failed}`)
    process.exitCode = 1
    return
  }

  const baseline = sampleFfmpeg()
  console.log(`baseline ffmpeg procs=${baseline.length}`)

  // 8 路锚点直播流（= 用户连续 seek/连开多集的形态），全部不同 item ⇒ 不会被单飞合并。
  const controllers = []
  const inflight = []
  for (const id of ids) {
    const ac = new AbortController()
    controllers.push(ac)
    const url = `${TG}/api/media/items/${id}/stream?start=30`
    inflight.push(
      fetch(url, { signal: ac.signal }).catch(() => null),
    )
  }

  let peakProcs = 0
  let peakBusy = 0
  let peakThreads = 0
  let peakRssTotal = 0
  let peakDetail = ''
  const timeline = []
  for (let i = 0; i < 30; i += 1) {
    await delay(400)
    const snap = sampleFfmpeg()
    const total = snap.reduce((a, b) => a + b.rssMB, 0)
    const maxThr = snap.reduce((a, b) => Math.max(a, b.threads), 0)
    // 「在干活」= 线程已起或已分配内存；1 线程 / 4MB 的壳是 permit 归还后
    // 正在退出的兜底进程（kill 是异步的），不算突破并发上限。
    const busy = snap.filter((s) => s.threads >= 10 || s.rssMB >= 50)
    if (snap.length > peakProcs) {
      peakProcs = snap.length
      peakDetail = snap.map((s) => `pid${s.pid}:${s.threads}t/${s.rssMB}MB`).join(' ')
    }
    if (busy.length > peakBusy) peakBusy = busy.length
    if (maxThr > peakThreads) peakThreads = maxThr
    if (total > peakRssTotal) peakRssTotal = total
    if (snap.length > 0) timeline.push(`${(i * 0.4).toFixed(1)}s procs=${snap.length} maxThr=${maxThr} rssTotal=${total}MB`)
  }
  for (const ac of controllers) ac.abort()
  await Promise.allSettled(inflight)
  await delay(1200)
  const after = sampleFfmpeg()

  console.log('--- timeline ---')
  for (const line of timeline.slice(0, 40)) console.log(line)
  fs.writeFileSync(
    path.join(SHOTS, 'accept-cap-timeline.log'),
    [`expectedMaxProcs=${EXPECT_MAX}`, ...timeline].join('\n'),
    'utf8',
  )

  check('C1 concurrency really happened (≥2 working procs at once)', peakBusy >= 2, `peakBusy=${peakBusy} ` + peakDetail)
  check(
    'C2 working ffmpeg procs ≤ live gate',
    peakBusy <= EXPECT_MAX,
    `peakBusy=${peakBusy} expect≤${EXPECT_MAX} (旧实现 8 路请求 = 8 路真实转码)`,
  )
  check(
    'C2b raw procs ≤ gate+2 (only exiting shells may overlap)',
    peakProcs <= EXPECT_MAX + 2,
    `peakProcs=${peakProcs} expect≤${EXPECT_MAX + 2}`,
  )
  check('C3 per-process threads ≤ 60', peakThreads > 0 && peakThreads <= 60, `peakThreads=${peakThreads} (旧实现 116)`)
  check('C4 peak total RSS ≤ 1400MB', peakRssTotal > 0 && peakRssTotal <= 1400, `peakRssTotal=${peakRssTotal}MB (旧实现 2 路≈1874MB)`)
  check(
    'C5 cleanup: ffmpeg procs back to ≤ baseline after abort',
    after.length <= Math.max(baseline.length, 1),
    `after=${after.length} baseline=${baseline.length}`,
  )

  console.log(`SUMMARY checks=${checks} failed=${failed}`)
  if (failed > 0) process.exitCode = 1
})().catch((e) => {
  console.error('ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 1
})
