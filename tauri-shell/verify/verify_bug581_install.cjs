#!/usr/bin/env cjs
/**
 * BUG-581 验收：ffmpeg / yt-dlp 受管安装（点击安装 → 自动下载 → 落位）。
 *
 * 跨机器语义：对每个组件先读安装态与解析结果——
 * - 已解析命中（ffmpeg.resolved / yt-dlp 二进制在受管 bin）：断言后直接通过；
 * - 未命中：真实 POST 安装并轮询到终态（done），再断言解析命中。
 * 断言计数：本脚本 9 个 check 调用点（3 固定 + 每个待装组件各 3）。
 */
const endpoints = require('./_lib_endpoints.cjs')

let failures = 0
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`PASS ${name}`)
  } else {
    failures++
    console.log(`FAIL ${name} ${detail}`)
  }
}

async function getJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} -> ${res.status}`)
  return res.json()
}

async function main() {
  const ep = await endpoints.resolve()
  const tg = ep.tg
  const daemon = ep.daemon
  check('endpoints resolved', Boolean(tg), `tg=${tg}`)

  // 1) 安装态端点契约
  const st0 = await getJson(`${tg}/api/tools/ffmpeg/install`)
  check(
    'install state shape',
    ['idle', 'downloading', 'extracting', 'verifying', 'done', 'error'].includes(st0.status),
    JSON.stringify(st0),
  )

  // 2) 当前解析状态（installed 即命中，直接通过）
  const tools = await getJson(`${tg}/api/tools`)
  const ffResolved = Boolean(tools.ffmpeg?.resolved?.path)
  check(
    'ffmpeg resolved (installed or after install)',
    ffResolved,
    JSON.stringify(tools.ffmpeg?.resolved ?? null),
  )

  // 3) yt-dlp：受管 bin 落位判定走 /api/config 的 plugins 注册表
  //    （plugins 里 kind=binary 的 installed 由 daemon 探测）。取不到 config 时
  //    降级用 /api/tools 的 ytdlp.path。
  let ytdlpInstalled = null
  try {
    const cfg = await getJson(`${daemon}/api/config`)
    const p = (cfg.plugins ?? []).find((x) => x.id === 'ytdlp')
    ytdlpInstalled = p ? Boolean(p.installed) : null
  } catch {
    /* daemon 不可达时降级 */
  }
  if (ytdlpInstalled === null) {
    const yt = await getJson(`${tg}/api/tools`)
    ytdlpInstalled = Boolean(yt.ytdlp?.path)
  }

  // 4) 未命中的组件：真实触发安装并轮询到终态（最多 6 分钟）
  const needInstall = []
  if (!ffResolved) needInstall.push('ffmpeg')
  if (!ytdlpInstalled) needInstall.push('ytdlp')

  for (const id of needInstall) {
    const started = await fetch(`${tg}/api/tools/${id}/install`, { method: 'POST' })
    const s0 = await started.json()
    check(`${id} install accepted`, ['downloading', 'verifying', 'done'].includes(s0.status), JSON.stringify(s0))
    const deadline = Date.now() + 360_000
    let last = s0
    while (Date.now() < deadline) {
      last = await getJson(`${tg}/api/tools/${id}/install`)
      if (last.status === 'done' || last.status === 'error') break
      await new Promise((r) => setTimeout(r, 3000))
    }
    check(`${id} install reaches done`, last.status === 'done', JSON.stringify(last))
  }

  // 5) 终态复核：解析/注册表翻转
  if (needInstall.includes('ffmpeg')) {
    const t2 = await getJson(`${tg}/api/tools`)
    check('ffmpeg resolved after install', Boolean(t2.ffmpeg?.resolved?.path), JSON.stringify(t2.ffmpeg?.resolved ?? null))
  }
  if (needInstall.includes('ytdlp')) {
    const t2 = await getJson(`${tg}/api/tools`)
    const cfg2 = await getJson(`${daemon}/api/config`).catch(() => null)
    const p2 = cfg2 ? (cfg2.plugins ?? []).find((x) => x.id === 'ytdlp') : null
    const ok = Boolean(p2?.installed) || Boolean(t2.ytdlp?.path)
    check('ytdlp installed after install', ok, `plugins=${JSON.stringify(p2 ?? null)} tools=${JSON.stringify(t2.ytdlp ?? null)}`)
  }

  console.log(failures === 0 ? 'bug581 verify: ALL PASS' : `bug581 verify: ${failures} FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('bug581 verify: ERROR', e)
  process.exit(1)
})
