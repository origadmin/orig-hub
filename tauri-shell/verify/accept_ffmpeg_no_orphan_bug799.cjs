'use strict'
/**
 * BUG-799 验收（真实栈 + 真实客户端断开 + 进程树取证）。
 *
 * 用户现象：「明明没有任何播放了(之前播放过视频),后台依然大量ffmpeg线程,
 * 且无法杀死,杀死后自动再启动」。
 *
 * 根因链（routes.rs:8954/8972 + useStreamReadiness.ts）：
 *   ① 客户端断开后，变速(speed_hundredths 有值) + persist 的转码流**故意继续把整片转完**
 *      ⇒ 无消费者仍长期占用 ffmpeg（命令行 `-f mp4 pipe:1`，带 setpts/atempo）；
 *   ② 外部 kill 该进程 ⇒ engine 记为 transcode failure ⇒ transcode_repair_tick
 *      按退避阶梯重新 spawn ⇒ 「杀掉后自动再启动」；
 *   ③ 前端门控每 2s 无条件 bakeMediaItem ⇒ 持续补新 spawn；probe 无超时 ⇒
 *      引擎忙时整页锁在 preparing（BUG-795「所有视频无法播放」）。
 *
 * 判据：
 *   A0 真栈 orig-tg 可取到真实视频 itemId（防打到空气恒绿）
 *   A1 ★ 发起一次变速流并**真的断开客户端**后，新增的 live ffmpeg 在 10s 内归零
 *   A2 ★ 再观察 10s 不回升（证明 repair tick 没有把它补回来）
 *   牙齿 `--teeth`：不主动断开（等价旧实现的「断开也继续转」）⇒ A1 必红。
 *
 * 证据：verify_shots/bug799/ffmpeg-trace.json（进程树、命令行、时间点）。
 * 数据安全：只读 UI/进程，不写库、不改服务端、不杀用户的 ffmpeg（本脚本不 kill 任何进程）。
 */
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug799')
fs.mkdirSync(SHOTS, { recursive: true })
const { resolve: resolveEndpoints } = require('./_lib_endpoints.cjs')
// BUG-845：本脚本请求的是 /api/media/* —— 自 BUG-805 起托管在 **daemon**（不是 orig-tg）。
// 变量名 TG 是历史误称；端口取启动时登记的 /api/config.port，绝不写死规范端口。
let MEDIA_PORT = 0
const TEETH = process.argv.includes('--teeth')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

function ffmpeg() {
  let out = ''
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_Process -Filter "name=\'ffmpeg.exe\'" | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }'],
      { encoding: 'utf8', timeout: 20000 })
  } catch (e) {
    out = String(e.stdout || '')
  }
  return out.split(/\r?\n/).filter(Boolean).map((line) => {
    const i = line.indexOf('|')
    return { pid: line.slice(0, i), cmd: line.slice(i + 1) }
  })
}
/** 只看 live 推流（pipe:1）—— bake 落盘流不在本缺陷范围。 */
const live = (list) => list.filter((p) => /pipe:1/.test(p.cmd))

function getJson(urlPath, timeout = 8000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: MEDIA_PORT, path: urlPath, timeout }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { body += c })
      res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(body) }) } catch { resolve({ status: res.statusCode, data: null }) } })
    })
    req.on('error', () => resolve({ status: 0, data: null }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, data: null }) })
  })
}

/** 从真栈 series 列表 → 详情，取一个真实视频 itemId。 */
async function videoItemId() {
  if (process.env.BUG799_ITEM_ID) return Number(process.env.BUG799_ITEM_ID)
  const list = await getJson('/api/media/series')
  const arr = Array.isArray(list.data) ? list.data : (list.data?.series || list.data?.items || [])
  for (const s of arr.slice(0, 12)) {
    const id = s?.id ?? s?.seriesId
    if (id == null) continue
    const d = await getJson(`/api/media/series/${id}`)
    const eps = d.data?.episodes || []
    const hit = eps.find((e) => e?.itemId != null && e?.kind !== 'image')
    if (hit) return Number(hit.itemId)
  }
  return null
}

/** 发一次变速流，读一小段后断开客户端（teeth 模式保持连接）。 */
function streamAndMaybeDisconnect(itemId, keepOpen) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: MEDIA_PORT,
      path: `/api/media/items/${itemId}/stream?speed=2`, timeout: 15000 }, (res) => {
      let bytes = 0
      res.on('data', (c) => {
        bytes += c.length
        if (bytes > 64 * 1024 && !keepOpen) {
          // 真断开：销毁 socket，等价浏览器关闭播放页 / 切集。
          req.destroy()
          resolve({ status: res.statusCode, bytes, disconnected: true })
        }
      })
      res.on('end', () => resolve({ status: res.statusCode, bytes, disconnected: false }))
      res.on('error', () => resolve({ status: res.statusCode, bytes, disconnected: true }))
    })
    req.on('error', () => resolve({ status: 0, bytes: 0, disconnected: true }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, bytes: 0, disconnected: true }) })
    if (keepOpen) setTimeout(() => resolve({ status: 0, bytes: 0, disconnected: false, held: true }), 3500)
    // 保持连接时把 req 挂出去，供 finally 清理，避免脚本自己制造孤儿。
    streamAndMaybeDisconnect._req = req
  })
}

async function main() {
  const ep = await resolveEndpoints()
  MEDIA_PORT = Number(process.env.BUG799_PORT || process.env.TG_PORT || ep.daemonPort)
  const trace = { at: new Date().toISOString(), teeth: TEETH, samples: [] }
  const base = ffmpeg()
  trace.samples.push({ label: 'baseline', live: live(base).length, all: base.length })
  const itemId = await videoItemId()
  check('A0 真栈取到真实视频 itemId', itemId != null, `itemId=${itemId}`)
  if (itemId == null) {
    fs.writeFileSync(path.join(SHOTS, 'ffmpeg-trace.json'), JSON.stringify(trace, null, 2))
    console.log(`\nSUMMARY checks=${checks} failed=${failed}`)
    process.exit(1)
  }
  const r = await streamAndMaybeDisconnect(itemId, TEETH)
  trace.samples.push({ label: 'after-request', ...r })
  await delay(10000)
  const after = ffmpeg()
  trace.samples.push({ label: 'after-10s', live: live(after).length, pids: live(after).map((p) => p.pid), cmds: live(after).map((p) => p.cmd.slice(0, 220)) })
  check('A1 ★ 客户端断开后 live ffmpeg 归零（无脱管长跑）',
    live(after).length === 0, `base=${live(base).length} after=${live(after).length} req=${JSON.stringify(r)}`)
  await delay(10000)
  const later = ffmpeg()
  trace.samples.push({ label: 'after-20s', live: live(later).length, pids: live(later).map((p) => p.pid) })
  check('A2 ★ 再观察 10s 不回升（repair tick 未补 spawn）',
    live(later).length === 0, `after20s=${live(later).length}`)
  // 清理 teeth 模式刻意保持的连接，脚本绝不留下自己制造的孤儿。
  try { if (streamAndMaybeDisconnect._req) streamAndMaybeDisconnect._req.destroy() } catch {}
  fs.writeFileSync(path.join(SHOTS, 'ffmpeg-trace.json'), JSON.stringify(trace, null, 2))
  console.log(`\nSUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(2) })
