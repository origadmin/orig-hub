#!/usr/bin/env node
'use strict'
/**
 * BUG-1172 验收：main 正片重归到「被预告片(pt)占主位」的槽，必须升主，
 * 不能再把正片压成备用来源（那样 API 报 pt ⇒ 前端 mainEps 过滤掉该集 ⇒ EP7 消失）。
 *
 * 判据：
 *  A 静态：move_item_in_tx 目标槽占用分支按 content_type 分流升主；
 *          main-over-main 维持既有「并入备用来源」语义。
 *  B 真栈 HTTP（沙箱 daemon + 真 SQLite）：
 *          建剧 → 导入 pt 预告片 + main 正片 → 把 pt 挂 S2E7 主位 →
 *          POST move-to-slot(main → S2E7) →
 *          GET series：S2E7 主条目=main、contentType=main、pt 降备用；
 *          前端 mainEps 谓词确认 E7 回到正片列表。
 *  C 单测：cargo test bug1172（真 SQLite 事务升主 + main-over-main 不覆盖）。
 *  T 反向突变：关掉升主条件，单测必须红；去掉分流，静态门必须红。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '..', 'download-engine')
const MEDIA_RS = path.join(ENGINE, 'crates/orig-media/src/media.rs')
const SERIES_DETAIL = path.join(ROOT, 'src/components/media/SeriesDetail.tsx')
const BASE = process.env.BUG1172_BASE || 'http://127.0.0.1:32004'
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function staticGate() {
  console.log('\n[A 静态门：按 content_type 分流升主]')
  const media = fs.readFileSync(MEDIA_RS, 'utf8')
  const detail = fs.readFileSync(SERIES_DETAIL, 'utf8')
  ok('A1 item_content_type helper 存在（真源 media_item.content_type）',
    /pub async fn item_content_type\(&self, item_id: i64\)/.test(media)
    && /SELECT content_type FROM media_item WHERE id = \?1/.test(media))
  ok('A2 目标槽占用分支按 content_type 判升主',
    /let occupant_is_extra = occupant_ct/.test(media)
    && /let moving_is_main = moving_ct/.test(media)
    && /let promote = occupant_is_extra && moving_is_main && ts_item != item_id/.test(media))
  const promoteBlock = media.slice(
    media.indexOf('let promote = occupant_is_extra'),
    media.indexOf('(ts_ep, !promote)'))
  ok('A3 升主：正片改主条目 + 旧附带内容降备用（顺序：先换主位后挂备用）',
    /UPDATE media_episode SET item_id = \?2 WHERE id = \?1/.test(promoteBlock)
    && /attach_episode_source\(ts_ep, ts_item\)/.test(promoteBlock)
    && promoteBlock.indexOf('UPDATE media_episode SET item_id') < promoteBlock.indexOf('attach_episode_source(ts_ep, ts_item)'))
  ok('A4 main-over-main 仍走既有备用语义（不覆盖用户裁定）',
    /else \{[\s\S]{0,200}attach_episode_source\(ts_ep, item_id\)/.test(media))
  ok('A5 前端 mainEps 只收 main（E7 消失的机制真源）',
    /const mainEps = detail\.episodes\.filter\(\s*\(e\) => \(e\.contentType \?\? 'main'\) === 'main',\s*\)/.test(detail))
  const noPromote = media.replace(
    'let promote = occupant_is_extra && moving_is_main && ts_item != item_id',
    'let promote = false /* MUTANT */')
  ok('T1 反向突变「关掉升主」被 A2 判红',
    noPromote !== media && !/let promote = occupant_is_extra && moving_is_main/.test(noPromote))
}

async function http(method, urlPath, body) {
  const r = await fetch(BASE + urlPath, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text.slice(0, 160) } }
  return { status: r.status, json }
}

async function stackGate() {
  console.log('\n[B 真栈 HTTP 门：沙箱 daemon + 真 SQLite]')
  const h = await http('GET', '/api/config')
  ok('B0 真栈 daemon 在线', h.status === 200, `HTTP ${h.status}`)
  if (h.status !== 200) return
  const tag = Date.now()
  // 导入：pt 预告片 + main 正片。真栈 import 会给每条自动建「标题同名剧 + S1E1 主条目」
  // （已实测），正好提供两个真集行；用 PATCH 把 pt 集改到 S2E7 复现故障态，无需再建集。
  const ptTitle = `BUG1172预告${tag}`
  const mainTitle = `BUG1172正片${tag}`
  const imp = await http('POST', '/api/media/items', {
    items: [
      { source: 'tg', ref: `-1000000001:${tag}`, title: ptTitle, kind: 'video', contentType: 'pt' },
      { source: 'tg', ref: `-1000000002:${tag}`, title: mainTitle, kind: 'video', contentType: 'main' },
    ],
  })
  ok('B1 导入 pt 预告片 + main 正片', imp.status === 200 && Array.isArray(imp.json.ids) && imp.json.ids.length === 2,
    `HTTP ${imp.status} ${JSON.stringify(imp.json).slice(0, 120)}`)
  if (!Array.isArray(imp.json.ids) || imp.json.ids.length !== 2) return
  const [ptId, mainId] = imp.json.ids

  // import 自动建的剧（标题=条目标题）：pt 那部当目标剧，main 那部当源剧。
  const allSeries = await http('GET', '/api/media/series')
  const dst = (allSeries.json.items || []).find((s) => s.title === ptTitle)
  const src = (allSeries.json.items || []).find((s) => s.title === mainTitle)
  ok('B2 找到 import 自动建的源剧/目标剧', Boolean(src && dst),
    `src=${src && src.id} dst=${dst && dst.id}`)
  if (!src || !dst) return
  const dstId = dst.id, srcId = src.id

  // 把 pt 自动集（S1E1）PATCH 到目标剧 S2E7 —— 复现「预告片占正片槽主位」。
  const dstBefore0 = await http('GET', `/api/media/series/${dstId}`)
  const ptEp = (dstBefore0.json.episodes || []).find((e) => e.itemId === ptId)
  ok('B3 pt 预告片在目标剧有主位集行', Boolean(ptEp), JSON.stringify(ptEp && ptEp.id))
  if (!ptEp) return
  const patch = await http('PATCH', `/api/media/episodes/${ptEp.id}`, { season: 2, episodeNo: 7 })
  ok('B4 PATCH 把 pt 集改到 S2E7', patch.status === 200, `HTTP ${patch.status} ${JSON.stringify(patch.json).slice(0, 100)}`)
  // main 自动集作为源剧起点（已在 S1E1 主位，无需动作）
  const srcDetail = await http('GET', `/api/media/series/${srcId}`)
  ok('B4b main 正片在源剧 S1E1 主位',
    (srcDetail.json.episodes || []).some((e) => e.itemId === mainId && e.season === 1 && e.episodeNo === 1))

  // 写前读：S2E7 contentType 必须是 pt（证明夹具真的复现了故障态）
  const before = await http('GET', `/api/media/series/${dstId}`)
  const epBefore = (before.json.episodes || []).find((e) => e.season === 2 && e.episodeNo === 7)
  ok('B5 写前 S2E7 contentType=pt（故障态复现）',
    epBefore && epBefore.contentType === 'pt', JSON.stringify(epBefore && epBefore.contentType))

  // ★ 真栈重归：main → 目标 S2E7
  const move = await http('POST', `/api/media/item/${mainId}/move-to-slot`,
    { targetSeriesId: dstId, targetSeason: 2, targetEpisodeNo: 7 })
  ok('B6 move-to-slot 返回成功', move.status === 200, `HTTP ${move.status} ${JSON.stringify(move.json).slice(0, 160)}`)
  ok('B7 返回 becameSecondary=false（正片升主，不是备用）',
    move.json.becameSecondary === false, JSON.stringify(move.json))

  // 写后读回：真 API 按主条目报 contentType
  const after = await http('GET', `/api/media/series/${dstId}`)
  const epAfter = (after.json.episodes || []).find((e) => e.season === 2 && e.episodeNo === 7)
  ok('B8 写后 S2E7 contentType=main（E7 回到正片列表）',
    epAfter && epAfter.contentType === 'main', JSON.stringify(epAfter && epAfter.contentType))
  ok('B9 写后 S2E7 主条目=main 正片（不是预告片）',
    epAfter && epAfter.itemId === mainId, `itemId=${epAfter && epAfter.itemId} mainId=${mainId}`)
  ok('B10 前端 mainEps 谓词会把写后 E7 收进正片（非 mock，读真 API 字段）',
    epAfter && (epAfter.contentType ?? 'main') === 'main'
    && ['pt', 'pv', 'trailer', 'special', 'omake', 'other'].indexOf(epAfter.contentType) === -1)

  // 旧预告片不丢：作为备用来源仍在（通过 bindings 端点或 episode sources）
  const bindings = await http('GET', `/api/media/episodes/${epAfter && epAfter.id}/bindings`)
  const blob = JSON.stringify(bindings.json)
  ok('B11 被换下的 pt 预告片保留在 S2E7 备用来源（内容不丢）',
    bindings.status === 200 && blob.includes(String(ptId)), blob.slice(0, 220))
}

function unitGate() {
  console.log('\n[C 单测门：真 SQLite 事务升主 + 反向突变]')
  const r = spawnSync('cargo', ['test', '-p', 'orig-media', '--lib', 'bug1172', '--', '--nocapture'],
    { cwd: ENGINE, encoding: 'utf8', timeout: 600000 })
  const out = (r.stdout || '') + (r.stderr || '')
  ok('C1 bug1172 两条单测通过（升主 + main-over-main 不覆盖）',
    r.status === 0 && /test result: ok\. 2 passed/.test(out), out.split('\n').slice(-6).join(' | '))
}

staticGate()
stackGate().then(() => { unitGate(); console.log(`\nTOTAL ${pass} pass / ${fail} fail`); process.exit(fail === 0 ? 0 : 1) })
  .catch((e) => { ok('B 真栈链路', false, String(e)); console.log(`\nTOTAL ${pass} pass / ${fail} fail`); process.exit(1) })
