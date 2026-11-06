#!/usr/bin/env node
/**
 * BUG-863 验收：频道内按标签筛选必须是**本地查询**，不得为一次筛选付 Telegram 往返。
 *
 * 真因（2026-11-07 活栈实测，纠正原档里的「caption LIKE 全表扫」猜测）：
 *   本地扫描整频道 11.5k 行只要 65ms（`LIKE '%#tag%'` 粗筛 12ms），慢的不是 SQL；
 *   慢的是 `monitor_messages` 把标签筛选当成**浏览语义**——过滤结果几乎不可能凑满
 *   一页 ⇒ 落进「本地不足一页就向 Telegram 回补」分支：
 *     · 有命中的真实标签：4.14s（30 条里只命中 11 条 < limit）
 *     · 不存在的标签：1.15–1.22s（凑 0 条，照样回补 30 条并写库），且 hasMore 报 true
 *
 * 断言：
 *   ① 基线（不带 tag）依旧秒开，且拿得到数据 —— 保证后面的对比不是拿空频道在比。
 *   ② 真实标签：有命中、耗时 < 600ms、且**每条都真的带这个标签**（精确边界，`#A` 不命中 `#AB`）。
 *   ③ 不存在的标签：0 命中、耗时 < 600ms、`hasMore === false`。
 *      旧实现在这条上是 1.15s+ 且 hasMore=true，两条断言都会败。
 *   ④ `hasMore` 不许撒谎：说 true ⇒ 带 beforeId 翻页必须拿到 ≥1 条；说 false ⇒ 必须 0 条。
 *
 * 牙（反向可证伪）：把 `monitor_messages` 的 tag 分支删掉（退回浏览语义 + 网络回补），
 * 断言 ③ 的两项、以及 ② 的耗时项都会败——2026-11-07 在旧二进制上实测 4.14s / 1.22s。
 */
'use strict'

const http = require('http')

// 端口不硬编码：优先 /api/config 的 tg_port（本机可能顺延），退回 19787。
const FALLBACK_PORT = 19787
const HOST = '127.0.0.1'

// 预算来历：本地分块扫描实测整频道 11.5k 行 ≈ 65ms，HTTP 往返 < 10ms。
// 取 400ms 留 6 倍余量；旧实现最省的一次是 622ms（小频道 375 行，回补 30 条），
// 大频道 1375ms，最坏 10.6s —— 阈值落在两者之间，才不会两头都判不出。
const LOCAL_BUDGET_MS = 400
const BASELINE_BUDGET_MS = 800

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

function get(port, path) {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint()
    const req = http.get({ host: HOST, port, path, timeout: 60000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try {
          json = JSON.parse(text)
        } catch (e) {
          return reject(new Error(`${path} -> non-JSON (${res.statusCode}): ${text.slice(0, 200)}`))
        }
        resolve({ status: res.statusCode, json, ms })
      })
    })
    req.on('timeout', () => {
      req.destroy(new Error(`${path} timed out`))
    })
    req.on('error', reject)
  })
}

/** 从 caption 里取标签名（服务端口径：`#` 起头，到空白或标点为止）。 */
function tagsOf(caption) {
  if (!caption) return []
  const out = []
  const re = /#([^\s#,，。;；:：()（）[\]【】]+)/g
  let m
  while ((m = re.exec(caption)) !== null) out.push(m[1])
  return out
}

function hasTagToken(caption, tag) {
  return tagsOf(caption).some((t) => t.toLowerCase() === tag.toLowerCase())
}

async function resolvePort() {
  try {
    const r = await get(FALLBACK_PORT, '/api/config')
    if (r.json && typeof r.json.tg_port === 'number' && r.json.tg_port > 0) return r.json.tg_port
    if (r.json && typeof r.json.tgPort === 'number' && r.json.tgPort > 0) return r.json.tgPort
  } catch (e) {
    /* 走兜底端口 */
  }
  return FALLBACK_PORT
}

async function main() {
  const port = await resolvePort()
  console.log(`# orig-tg port = ${port}`)

  const chans = await get(port, '/api/tg/monitor/channels')
  const list = Array.isArray(chans.json) ? chans.json : chans.json.items || []
  const ids = list.map((c) => c.channelId ?? c.channel_id ?? c.id).filter((v) => typeof v === 'number')
  check('监控频道列表可用', ids.length > 0, `channels=${ids.length}`)
  if (!ids.length) return

  // ① 基线：挑第一个「不带 tag 就有数据、且能从中取出标签」的频道。
  let picked = null
  for (const id of ids) {
    const r = await get(port, `/api/tg/monitor/messages?channelId=${id}&limit=30`)
    const items = r.json.items || []
    const tag = items.map((m) => tagsOf(m.caption)).find((ts) => ts.length > 0)
    if (items.length > 0 && tag) {
      picked = { id, items, tag: tag[0], baselineMs: r.ms }
      break
    }
  }
  check('基线：不带 tag 有数据且可取到标签', !!picked, picked ? `channel=${picked.id} tag=${picked.tag} ${picked.baselineMs.toFixed(0)}ms` : 'no channel with tags')
  if (!picked) return
  check('基线耗时在预算内', picked.baselineMs < BASELINE_BUDGET_MS, `${picked.baselineMs.toFixed(0)}ms < ${BASELINE_BUDGET_MS}ms`)

  // ② 真实标签：耗时 + 精确性
  const hot = await get(
    port,
    `/api/tg/monitor/messages?channelId=${picked.id}&limit=30&tag=${encodeURIComponent(picked.tag)}`,
  )
  const hotItems = hot.json.items || []
  check('真实标签过滤有命中', hotItems.length > 0, `items=${hotItems.length}`)
  check('真实标签过滤耗时落在本地预算内', hot.ms < LOCAL_BUDGET_MS, `${hot.ms.toFixed(0)}ms < ${LOCAL_BUDGET_MS}ms`)
  const allTagged = hotItems.every((m) => hasTagToken(m.caption, picked.tag))
  check('真实标签过滤结果全部真带该标签', allTagged, allTagged ? `checked=${hotItems.length}` : JSON.stringify(hotItems.find((m) => !hasTagToken(m.caption, picked.tag))?.caption?.slice(0, 60)))

  // ③ 不存在的标签：必须 0 命中、秒答、hasMore=false
  const noTag = `zzz_bug863_no_such_tag_${Date.now()}`
  const misses = []
  for (let i = 0; i < 3; i += 1) {
    const r = await get(
      port,
      `/api/tg/monitor/messages?channelId=${picked.id}&limit=30&tag=${encodeURIComponent(noTag)}`,
    )
    misses.push({ ms: r.ms, items: (r.json.items || []).length, hasMore: r.json.hasMore })
  }
  const worstMiss = Math.max(...misses.map((m) => m.ms))
  check(
    '不存在的标签：0 命中',
    misses.every((m) => m.items === 0),
    JSON.stringify(misses.map((m) => m.items)),
  )
  check(
    '不存在的标签：不触发网络回补（每次都在本地预算内）',
    worstMiss < LOCAL_BUDGET_MS,
    `worst=${worstMiss.toFixed(0)}ms < ${LOCAL_BUDGET_MS}ms  samples=${misses.map((m) => m.ms.toFixed(0)).join('/')}`,
  )
  check(
    '不存在的标签：hasMore=false（已扫到本地尽头）',
    misses.every((m) => m.hasMore === false),
    JSON.stringify(misses.map((m) => m.hasMore)),
  )

  // ④ hasMore 不许撒谎
  if (hotItems.length > 0) {
    const lastId = hotItems[hotItems.length - 1].message_id ?? hotItems[hotItems.length - 1].messageId
    const next = await get(
      port,
      `/api/tg/monitor/messages?channelId=${picked.id}&limit=30&beforeId=${lastId}&tag=${encodeURIComponent(picked.tag)}`,
    )
    const nextItems = next.json.items || []
    const claimsMore = hot.json.hasMore === true
    const consistent = claimsMore ? nextItems.length > 0 : nextItems.length === 0
    check(
      'hasMore 与翻页结果一致',
      consistent,
      `hasMore=${hot.json.hasMore} nextItems=${nextItems.length} (beforeId=${lastId})`,
    )
  } else {
    check('hasMore 与翻页结果一致', false, 'skipped: 真实标签无命中')
  }

  console.log(`\n# RESULT ${failed === 0 ? 'PASS' : 'FAIL'} (${passed} passed, ${failed} failed)`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((e) => {
  console.error(`FAIL 脚本异常: ${e.message}`)
  process.exitCode = 1
})
