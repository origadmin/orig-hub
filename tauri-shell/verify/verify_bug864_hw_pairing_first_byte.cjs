#!/usr/bin/env node
/**
 * BUG-864 验收：硬解/硬编不得跨厂商栈，且冷条目首帧必须落在百毫秒级。
 *
 * 为什么这两个断言必须一起跑：
 *   - 只看 `/api/tools` 字段：改完配置可能「两项都关」了，但播放链路仍慢（别的原因）。
 *   - 只看首字节：慢也可能是别的原因，无法区分「跨栈拷贝」。
 * 两个一起才闭环：字段证明配置不再跨栈；首字节证明配置真的落到播放路径上。
 *
 * 用的都是真实运行栈（19786 daemon / 19787 orig-tg）。没有 mock。
 *
 * 牙（反向可证伪，2026-11-07 实测）：
 *   - 装回「各自独立求值」的旧实现 ⇒ 断言 ① 败（本机会是 cuda + h264_qsv）。
 *   - 旧配置下同一源首字节 4266 ms（直跑 ffmpeg）/ 7742 ms（daemon 链路）⇒ 断言 ② 败。
 *   - 断言 ② 只对 `x-orig-stream: live` 生效：已烘焙条目走静态投递，测不出转码路径，
 *     脚本会自动挑下一条，而不是把「没有冷条目」当成通过。
 */
'use strict'

const http = require('http')

const DAEMON = { host: '127.0.0.1', port: 19786 }
const TOOLS = { host: '127.0.0.1', port: 19787 }

// 2000 ms 的来历（活栈实测）：
//   · 槽未被占：daemon 首块 116–297 ms（直跑同源同参数 227 ms）；
//   · 槽被两个后台烘焙占满（本机只有 2 槽）：前台在 FRONT_SLOT_BUDGET=800 ms 后降级
//     live-only，实测首个 body 字节 1227 ms。
// 取 2000 ms 覆盖两种情况；修复前同场景是「25 s 零字节」或「跨栈 4–10 s」。
const FIRST_BYTE_BUDGET_MS = 2000
// 只判「真的在推进」，不判绝对吞吐：
// 测量时后台可能正在烘焙（本机 2 槽），CPU 被抢时 3 s 出 34 KB 是正常的编码速度；
// 而「只有 28 B 的 fMP4 init segment、4 s 内一个字节不多」（bug 现场）必须被抓到。
const MIN_BYTES_IN_3S = 8 * 1024
const MAX_PROBES = 6

let passed = 0
let failed = 0

function check(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`)
  }
}

function getJson({ host, port }, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path, timeout: 20000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        try {
          resolve({ status: res.statusCode, json: JSON.parse(text), text })
        } catch (e) {
          reject(new Error(`${path} -> non-JSON (${res.statusCode}): ${text.slice(0, 200)}`))
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`${path} timeout`)))
    req.on('error', reject)
  })
}

/** 请求 /stream，返回响应头、首个 body 字节时刻、以及 3s 内收到的字节数。 */
function probeStream(itemId, windowMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let tHeaders = null
    let tFirst = null
    let bytes = 0
    let mode = null
    const req = http.get(
      { host: DAEMON.host, port: DAEMON.port, path: `/api/media/items/${itemId}/stream`, timeout: 30000 },
      (res) => {
        tHeaders = Date.now() - started
        mode = res.headers['x-orig-stream'] || '?'
        res.on('data', (chunk) => {
          if (tFirst === null) tFirst = Date.now() - started
          bytes += chunk.length
          if (Date.now() - started > windowMs) req.destroy()
        })
        res.on('end', () =>
          resolve({ itemId, status: res.statusCode, mode, tHeaders, tFirst, bytes }),
        )
        res.on('error', () =>
          resolve({ itemId, status: res.statusCode, mode, tHeaders, tFirst, bytes }),
        )
      },
    )
    req.on('timeout', () => req.destroy(new Error(`stream ${itemId} timeout`)))
    req.on('error', (e) => {
      // 主动 destroy 读够窗口的情形：按已完成数据处理
      if (tFirst !== null) {
        resolve({ itemId, status: 200, mode, tHeaders, tFirst, bytes })
      } else {
        reject(e)
      }
    })
  })
}

const VENDOR = {
  cuda: 'nvidia',
  h264_nvenc: 'nvidia',
  qsv: 'intel',
  h264_qsv: 'intel',
  amf: 'amd',
  h264_amf: 'amd',
  h264_mf: 'windows',
  d3d11va: 'windows',
  dxva2: 'windows',
  d3d12va: 'windows',
  vaapi: 'linux',
}

async function main() {
  // ① 配置面：不得同时进行跨厂商栈的硬解 + 硬编
  const tools = await getJson(TOOLS, '/api/tools')
  const ff = tools.json.ffmpeg || {}
  const probe = ff.probe || {}
  const accel = probe.active_hwaccel || null
  const encoder = probe.active_hw_encoder || null
  const effective = probe.effective || ''
  console.log(
    `tools: hwaccel=${accel} encoder=${encoder} hwencode=${ff.hwencode} effective="${effective}"`,
  )

  let crossStack = false
  if (accel && encoder) {
    const a = VENDOR[accel]
    const e = VENDOR[encoder]
    crossStack = Boolean(a && e && a !== e)
  }
  check(
    '① 不出现跨厂商栈的 硬解+硬编 组合',
    !crossStack,
    `accel=${accel} (${VENDOR[accel] || '?'}) encoder=${encoder} (${VENDOR[encoder] || '?'})`,
  )

  // ①b：本机（nvenc 驱动不足 + qsv 跨栈）应落到软件栈，且原因必须直出 ——
  // 「取不到」不能被说成「没有」。
  const errors = probe.probe_errors || []
  const hasCrossReason = errors.some((e) => String(e).includes('跨厂商栈'))
  check(
    '①b 跨栈裁决原因在 /api/tools 直出（不是静默降级）',
    !crossStack ? hasCrossReason || accel !== null : true,
    `probe_errors=${errors.length} 命中跨栈说明=${hasCrossReason}`,
  )

  // ② 播放面：找一个真冷（无代理）条目，测首帧
  const list = await getJson(DAEMON, '/api/media/items?page=1&page_size=60')
  const items = (list.json.items || []).filter(
    (i) => i.kind === 'video' && i.filePath && i.cacheStatus === 'cached',
  )
  console.log(`candidates: ${items.length} 条本地已缓存视频`)

  let measured = null
  const trials = []
  for (const it of items.slice(0, MAX_PROBES)) {
    const r = await probeStream(it.id)
    trials.push(r)
    console.log(
      `  probe item ${it.id}: status=${r.status} mode=${r.mode} ` +
        `first=${r.tFirst === null ? 'none' : `${r.tFirst}ms`} bytes=${r.bytes}`,
    )
    if (r.mode === 'live' && r.tFirst !== null) {
      measured = r
      break
    }
  }

  check(
    '② 找到可测的冷条目（不是「没找到就算过」）',
    measured !== null,
    trials.map((t) => `${t.itemId}:${t.mode}`).join(' '),
  )

  if (measured) {
    check(
      `② 冷条目首帧 < ${FIRST_BYTE_BUDGET_MS}ms`,
      measured.tFirst < FIRST_BYTE_BUDGET_MS,
      `item=${measured.itemId} first=${measured.tFirst}ms`,
    )
    check(
      `③ 3s 内持续出数据 > ${MIN_BYTES_IN_3S} 字节（不是只有 init segment）`,
      measured.bytes > MIN_BYTES_IN_3S,
      `item=${measured.itemId} bytes=${measured.bytes}`,
    )
  }

  console.log(`\nRESULT ${passed}/${passed + failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(`FATAL ${e && e.message}`)
  process.exit(1)
})
