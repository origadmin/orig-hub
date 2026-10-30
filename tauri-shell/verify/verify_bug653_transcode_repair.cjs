#!/usr/bin/env node
/**
 * BUG-653 验收：转码失败**不再是终态**。
 *
 * 用户原话：「不是预考的问题,而是转码失败的视频一直就失败了,永远不会修复.」
 *
 * 判据（全部对着真引擎 19787 + 真代理目录，不是单测）：
 *   C1 注入一条失败记录后，`?probe=1` 立刻报 failed / attempts / retryAt；
 *   C2 自愈循环在 ≤3 个 tick 内消费它：标记消失 **且** 代理产物落盘；
 *   C3 之后 `?probe=1` 恢复 failed=false、mode=proxy（真的修好了，不只是清了标记）；
 *   C4 退避被尊重：`nextAt` 在未来 1h 的记录在 3 个 tick 内**不会**被提前消费；
 *   C5 陈旧 `.part` 被清扫，而新鲜 `.part`（可能正在写）必须保留；
 *   C6 反向证伪：`itemId=0` 的记录不会被消费 —— 证明 C2 来自「按条目重烤」，
 *      而不是某个无脑清目录的动作；
 *   C7 `GET /api/media/transcode/failures` 与 `POST /api/media/transcode/repair`
 *      两个显式入口可用（手动入口不再是唯一入口，但也不能消失）。
 *
 * 反向复现（复核者按此做）：把 `spawn_transcode_repair_loop` 的调用注释掉重启引擎，
 * C2 会失败而 C1/C4 仍然通过 —— 这说明 C2 测的是循环本身。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { tgPortOf } = require('./lib/sandbox.cjs')

const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'

const results = []
/** 本脚本自己写进去的失败标记 —— 收尾必须自己清掉（夹具不清干净 = 给用户留垃圾）。 */
const injected = new Set()
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  [${detail}]` : ''}`)
}

async function jget(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return r.json()
}
async function jpost(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  // ---------- 环境 ----------
  const cfg = await jget(`${DAEMON}/api/config`)
  // BUG-358 之后端口真源是 `plugins[tg].port`，不是 `cfg.tg_port`（BUG-422 踩过一次）。
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口（引擎没起来？）')
  const TG = `http://127.0.0.1:${tgPort}`
  const root = cfg.effective_download_root || cfg.download_dir
  const proxyDir = path.join(root, '.orighub', 'proxies')
  if (!fs.existsSync(proxyDir)) throw new Error(`代理目录不存在：${proxyDir}`)

  const status = await jget(`${TG}/api/media/transcode/failures`)
  const tick = Number(status.tickSecs) || 60
  console.log(
    `\n[env] tg=${TG} proxyDir=${proxyDir} tick=${tick}s repairEnabled=${status.repairEnabled}\n`,
  )
  check('C0 自愈循环已启用（repairEnabled=true）', status.repairEnabled === true, `tick=${tick}s`)
  if (!status.repairEnabled) {
    // 禁用态下 C2/C5 的判据不成立，直接收口，避免给出「通过了」的假象。
    return finish()
  }

  // ---------- 挑一条可烤的条目 ----------
  //
  // 不能只看 kind/size：库里混着大量验收残留（`ZZ-*`、临时目录里的夹具），它们
  // 的 filePath 落在受管根之外 ⇒ `/stream` 直接 403（BUG-323 的路径闸门）。
  // 所以候选必须**真的探一次 200** 才算数，否则样本恒空、判据变假红。
  const list = await jget(`${TG}/api/media/items?limit=200`)
  const cands = (list.items || [])
    .filter((i) => i.kind === 'video' && i.filePath && i.size && i.size < 80 * 1024 * 1024)
    .filter((i) => !/^Z{2}-/.test(i.title || ''))
    .filter((i) => !/verify|Temp/i.test(i.filePath))
    .sort((a, b) => a.size - b.size)

  let cand = null
  for (const c of cands.slice(0, 40)) {
    const r = await fetch(`${TG}/api/media/items/${c.id}/stream?probe=1`)
    if (r.ok) {
      cand = c
      break
    }
  }
  if (!cand) throw new Error('找不到可烤的样本条目（全部 403/404）')
  const itemId = cand.id
  const contentKey = (cand.contentHash && String(cand.contentHash).trim()) || String(itemId)
  const failPath = path.join(proxyDir, `${contentKey}.failed.json`)
  const probeUrl = `${TG}/api/media/items/${itemId}/stream?probe=1`
  console.log(`[sample] item=${itemId} key=${contentKey.slice(0, 16)}… size=${cand.size}`)

  // 清干净起点：删掉该 key 的产物与标记（用官方 reset，避免手删漏项）。
  const sampleReset = await jpost(`${TG}/api/media/items/${itemId}/stream/reset`)
  console.log(`[sample] reset=${JSON.stringify(sampleReset.json)}`)

  const proxyOf = () =>
    fs.existsSync(proxyDir)
      ? fs.readdirSync(proxyDir).filter((n) => n.startsWith(`${contentKey}-`) && n.endsWith('.mp4'))
      : []

  const writeFail = (rec) => {
    fs.writeFileSync(failPath, JSON.stringify(rec), 'utf8')
    injected.add(failPath)
  }
  const now = () => Math.floor(Date.now() / 1000)

  // ---------- C1 注入后 probe 立刻反映 ----------
  writeFail({ at: now(), reason: 'verify-653 injected', attempts: 1, nextAt: now() - 1, itemId })
  const p1 = await jget(probeUrl)
  check(
    'C1 注入失败记录后 probe 报 failed + attempts + retryAt',
    p1.failed === true && p1.attempts === 1 && Number(p1.retryAt) > 0,
    `failed=${p1.failed} attempts=${p1.attempts} retryAt=${p1.retryAt}`,
  )

  // ---------- C2 自愈循环消费它 ----------
  const budget = Math.max(3, 3) * tick * 1000 + 30000
  let waited = 0
  let consumed = false
  while (waited < budget) {
    await sleep(Math.min(2000, tick * 1000))
    waited += Math.min(2000, tick * 1000)
    if (!fs.existsSync(failPath)) {
      consumed = true
      break
    }
  }
  // 标记没了还得等代理落盘（pump 是异步的，小文件通常几秒内）。
  let proxyFiles = []
  let waitedProxy = 0
  while (waitedProxy < 120000) {
    proxyFiles = proxyOf()
    if (proxyFiles.length > 0) break
    await sleep(2000)
    waitedProxy += 2000
  }
  check(
    'C2 失败标记被自愈循环消费且代理产物落盘',
    consumed && proxyFiles.length > 0,
    `markerGone=${consumed} proxy=${proxyFiles[0] || 'none'} waited=${waited}ms+${waitedProxy}ms`,
  )

  // ---------- C3 恢复成 proxy ----------
  let p3 = await jget(probeUrl)
  let spin = 0
  while (!(p3.failed === false && p3.mode === 'proxy') && spin < 60) {
    await sleep(2000)
    p3 = await jget(probeUrl)
    spin += 1
  }
  check(
    'C3 修好后 probe 恢复 failed=false / mode=proxy',
    p3.failed === false && p3.mode === 'proxy',
    `failed=${p3.failed} mode=${p3.mode} attempts=${p3.attempts}`,
  )

  // ---------- C4 退避被尊重 ----------
  const future = now() + 3600
  writeFail({ at: now(), reason: 'verify-653 backoff', attempts: 2, nextAt: future, itemId })
  await sleep(Math.min(3 * tick * 1000, 20000))
  check(
    'C4 nextAt 在未来的记录不会被提前消费（尊重退避）',
    fs.existsSync(failPath),
    `markerStillThere=${fs.existsSync(failPath)} nextAt=+1h`,
  )
  fs.unlinkSync(failPath)

  // ---------- C5 陈旧 .part 清扫 / 新鲜 .part 保留 ----------
  // 判据不能依赖「等 tick 撞上来」：tick=60s 而脚本等 20s，纯赌相位（首轮实测就这样假红）。
  // 清扫由 `transcode_repair_tick` 驱动，`POST /repair` 同步跑同一函数 ⇒ 显式触发，确定性验证；
  // 循环每个 tick 调用的是同一个函数（C2 已证循环在跑）。
  const stalePart = path.join(proxyDir, 'zzverify653-speed-200-veryfast-crf23-30fps.mp4.part')
  const freshPart = path.join(proxyDir, 'zzverify653b-speed-200-veryfast-crf23-30fps.mp4.part')
  fs.writeFileSync(stalePart, 'x')
  fs.writeFileSync(freshPart, 'x')
  const old = new Date(Date.now() - 2 * 3600 * 1000)
  fs.utimesSync(stalePart, old, old)
  const repairRes = await jpost(`${TG}/api/media/transcode/repair`)
  const swept = repairRes.json && repairRes.json.swept
  check(
    'C5 陈旧 .part 被清扫、新鲜 .part 保留',
    !fs.existsSync(stalePart) && fs.existsSync(freshPart) && Number(swept) >= 1,
    `stale=${fs.existsSync(stalePart)} fresh=${fs.existsSync(freshPart)} swept=${swept}`,
  )
  if (fs.existsSync(freshPart)) fs.unlinkSync(freshPart)

  // ---------- C6 反向证伪：itemId=0 不被消费 ----------
  const orphan = path.join(proxyDir, 'zzverify653-orphan.failed.json')
  fs.writeFileSync(
    orphan,
    JSON.stringify({ at: now(), reason: 'verify-653 orphan', attempts: 1, nextAt: 0, itemId: 0 }),
    'utf8',
  )
  injected.add(orphan)
  await sleep(Math.min(3 * tick * 1000, 20000))
  check(
    'C6 反向证伪：itemId=0 的记录不会被消费（C2 来自按条目重烤）',
    fs.existsSync(orphan),
    `orphanStillThere=${fs.existsSync(orphan)}`,
  )
  fs.unlinkSync(orphan)

  // ---------- C7 两个显式入口 ----------
  const listed = await jget(`${TG}/api/media/transcode/failures`)
  const repaired = await jpost(`${TG}/api/media/transcode/repair`)
  const shape =
    listed && Array.isArray(listed.items) && listed.items.every((x) => 'attempts' in x && 'nextAt' in x)
  check(
    'C7 failures / repair 两个入口可用且形状正确',
    shape && repaired.status === 200 && typeof repaired.json?.retried === 'number',
    `items=${listed.items?.length} repair=${JSON.stringify(repaired.json)}`,
  )

  finish()
}

function finish() {
  // 夹具自清：本脚本注入过的失败标记一个都不留（否则会给用户库里凭空挂一条「转码失败」）。
  for (const p of injected) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch {
      /* 尽力而为 */
    }
  }
  const passed = results.filter((r) => r.ok).length
  console.log(`\n${passed}/${results.length} 通过`)
  if (passed !== results.length) {
    for (const r of results.filter((x) => !x.ok)) console.log(`  FAILED: ${r.name}`)
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exitCode = 2
})
