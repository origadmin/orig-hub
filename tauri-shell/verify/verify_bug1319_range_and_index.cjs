#!/usr/bin/env node
/**
 * BUG-1319 判据：TG 区间读短 + 入库前预检拿不到 moov / 抽不出帧。
 *
 * 现象（2026-12-09 实测，264MB / 258s 视频）：
 *  - 请求尾部 1MB 只回 701665 字节，差值 346911 恰好等于 skip_lead；
 *  - 因此 moov 永远读不到，ffprobe 返回 format=null；
 *  - 五帧抽样全部 unknown，用户点「入库前预检」拿不到任何画质/水印信息。
 *
 * 判据分两层，缺一不可：
 *  L2 结构：worker 总量必须含 skip_lead；必须有 MP4 索引解析与关键帧取帧。
 *  L3 反向：把任一处改回旧写法，判据必须 FAIL（不是只匹配新代码串）。
 *  L4 真栈：真 TG 上按区间读满、预检返回 5 帧真 JPEG。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1319_range_and_index.cjs            # 静态+反向
 *   BUG1319_CHAT=-100... BUG1319_MSG=38436 node ... --live                # 加真栈
 */
'use strict'

const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..', '..')
const GRAMMERS = path.join(ROOT, 'download-engine/crates/orig-tg/src/grammers.rs')
const ROUTES = path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs')
const MP4INDEX = path.join(ROOT, 'download-engine/crates/orig-media/src/mp4index.rs')
const LIB = path.join(ROOT, 'download-engine/crates/orig-media/src/lib.rs')

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

function staticChecks(g, r, m, l) {
  const out = []
  // 1) 区间读满：worker 总量必须按 take + skip_lead 分配
  out.push({
    name: 'C1 worker 总量含 skip_lead',
    ok: /fetch_total\s*=\s*take\.map\(\|t\|\s*t\.saturating_add\(skip_lead\)\)/.test(g) &&
      /let seg = match fetch_total/.test(g) &&
      /let cap: u64 = match fetch_total/.test(g),
  })
  // 2) 不允许再按裸 take 分配
  out.push({
    name: 'C2 不再按裸 take 分配 worker',
    ok: !/let seg = match take \{/.test(g) && !/let cap: u64 = match take \{/.test(g),
  })
  // 3) 索引模块存在且注册
  out.push({
    name: 'C3 mp4index 模块已注册',
    ok: /pub mod mp4index;/.test(l) && /pub fn parse_video_index/.test(m) &&
      /pub fn keyframe_at_or_before/.test(m),
  })
  // 4) 预检按关键帧取帧，而不是裸字节切片
  out.push({
    name: 'C4 预检按关键帧索引取帧',
    ok: /keyframe_at_or_before\(target_ms\)/.test(r) &&
      /build_sparse_probe\(\s*total,\s*&\[\(0, &head\), \(\*moov_off, moov_bytes\), \(kf\.offset, &bytes\)\]/.test(r),
  })
  // 5) 解码判据是「有像素」，不是退出码（稀疏文件必然非 0 退出）
  out.push({
    name: 'C5 抽帧不因非 0 退出判失败',
    ok: /if out\.stdout\.is_empty\(\) \{\s*return None;/.test(r),
  })
  // 6) 失败结果不进缓存（否则重试永远 unknown）
  out.push({
    name: 'C6 失败结果不写缓存',
    ok: /if value\["status"\] == json!\("ok"\) \{/.test(r),
  })
  // 7) moov 定位要有内容校验（mvhd），不能只凭四字符签名
  out.push({
    name: 'C7 moov 定位带 mvhd 校验',
    ok: /b\.windows\(4\)\.any\(\|w\| w == b"mvhd"\)/.test(r),
  })
  return out
}

async function liveRange(port, chat, msg) {
  // 真栈：尾部 256KB 必须读满
  const want = 262144
  const bytes = await httpRange(port, `/api/tg/file/${chat}/${msg}`, `bytes=-${want}`)
  check('R1 尾部区间读满 256KB', bytes.length === want, `got=${bytes.length} want=${want}`)
  // 头部 1MB 必须读满
  const head = await httpRange(port, `/api/tg/file/${chat}/${msg}`, 'bytes=0-1048575')
  check('R2 头部区间读满 1MB', head.length === 1048576, `got=${head.length}`)
}

async function liveProbe(port, chat, msg) {
  const body = JSON.stringify({ chatId: Number(chat), messageId: Number(msg) })
  const res = await httpJson(port, '/api/tg/monitor/probe', body)
  const fmt = res.format
  check('R3 预检给出真实格式', !!fmt && !!fmt.codec && !!fmt.width && !!fmt.bitrate,
    fmt ? `${fmt.codec} ${fmt.width}x${fmt.height} ${fmt.bitrate}` : 'format=null')
  const frames = res.frames || []
  const okFrames = frames.filter((f) => f.status === 'ok' && (f.dataUrl || '').startsWith('data:image/jpeg;base64,'))
  check('R4 五帧全部产出真 JPEG', frames.length === 5 && okFrames.length === 5,
    `ok=${okFrames.length}/${frames.length}`)
  const sizes = okFrames.map((f) => (f.dataUrl || '').length)
  check('R5 帧非空（每帧 >8KB base64）', sizes.every((n) => n > 8000), sizes.join(','))
}

function httpJson(port, p, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: p, method: body ? 'POST' : 'GET', timeout: 240000,
        headers: body ? { 'Content-Type': 'application/json' } : {} },
      (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => {
          try { resolve(JSON.parse(b)) } catch (e) { reject(new Error(`bad json: ${b.slice(0, 200)}`)) }
        })
      },
    )
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    if (body) req.write(body)
    req.end()
  })
}

function httpRange(port, p, range) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: p, method: 'GET', timeout: 120000, headers: { Range: range } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
      },
    )
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.end()
  })
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const g = fs.readFileSync(GRAMMERS, 'utf8')
  const r = fs.readFileSync(ROUTES, 'utf8')
  const m = fs.readFileSync(MP4INDEX, 'utf8')
  const l = fs.readFileSync(LIB, 'utf8')

  const base = staticChecks(g, r, m, l)
  for (const c of base) check(c.name, c.ok)

  if (args.has('--teeth')) {
    // 反向证伪：把每处关键写法改回旧样子，判据必须变红
    const mutations = [
      ['C1', g.replace(/fetch_total\s*=\s*take\.map\(\|t\|\s*t\.saturating_add\(skip_lead\)\)/, 'fetch_total = take')],
      ['C3', l.replace('pub mod mp4index;', '')],
      ['C4', r.replace(/keyframe_at_or_before\(target_ms\)/, 'samples_first()')],
      ['C5', r.replace(/if out\.stdout\.is_empty\(\) \{\s*return None;/, 'if !out.status.success() { return None; } if out.stdout.is_empty() {')],
      ['C6', r.replace(/if value\["status"\] == json!\("ok"\) \{/, 'if true {')],
      ['C7', r.replace(/b\.windows\(4\)\.any\(\|w\| w == b"mvhd"\)/, 'true')],
    ]
    for (const [id, mutated] of mutations) {
      const sub = staticChecks(
        id === 'C1' ? mutated : g,
        id === 'C4' || id === 'C5' || id === 'C6' || id === 'C7' ? mutated : r,
        m,
        id === 'C3' ? mutated : l,
      )
      const target = sub.find((c) => c.name.startsWith(id))
      check(`T-${id} 改回旧写法必须 FAIL`, target && target.ok === false, target ? target.name : 'missing')
    }
  }

  if (args.has('--live')) {
    const port = Number(process.env.BUG1319_PORT || 19787)
    const chat = process.env.BUG1319_CHAT
    const msg = process.env.BUG1319_MSG
    if (!chat || !msg) {
      check('R0 真栈参数齐备', false, '需要 BUG1319_CHAT / BUG1319_MSG')
    } else {
      await liveRange(port, chat, msg)
      await liveProbe(port, chat, msg)
    }
  }

  const failed = results.filter((x) => !x.ok)
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} PASS`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e)
  process.exit(1)
})
