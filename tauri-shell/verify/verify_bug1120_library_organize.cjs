#!/usr/bin/env node
'use strict'
/**
 * BUG-1120 媒体库整理验收：静态 + 真栈 + CDP + teeth。
 *
 * 真栈：daemon 19786 / vite 5180。造临时剧集与条目 → preview → apply，
 * 断言标题、集序、图片归属、source 剧集消失、条目/字节数不变、冲突如实呈现、
 * planHash 不一致 409、中途失败整体回滚；CDP 走完整 UI 四态并截图。
 *
 * 用法（仓库根）：
 *   node tauri-shell/verify/verify_bug1120_library_organize.cjs
 *   node tauri-shell/verify/verify_bug1120_library_organize.cjs --teeth
 *
 * 注：标题只经「显式 confirmTitle + 非空 targetTitle」写入；夹具创建标题是建档，
 *     不是整理写标题；UI 路径必须勾选「我确认把标题改为 X」才会发 confirmTitle。
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const DAEMON = 'http://127.0.0.1:19786'
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(REPO, 'verify_shots', 'bug1120')
const DB = path.join(
  process.env.APPDATA || '',
  'com.origadmin.orighub',
  'media',
  'media_library.db',
)
fs.mkdirSync(OUT, { recursive: true })

const SRC_ORG = path.join(REPO, 'download-engine/crates/orig-media/src/library_organize.rs')
const SRC_ROUTES = path.join(REPO, 'download-engine/crates/orig-media/src/routes.rs')
const SRC_MEDIA = path.join(REPO, 'download-engine/crates/orig-media/src/media.rs')
const SRC_SCHEMA = path.join(REPO, 'download-engine/crates/orig-media/src/schema.rs')
const SRC_DAEMON = path.join(REPO, 'download-engine/crates/orig-daemon/src/routes.rs')
const SRC_SPEC = path.join(REPO, 'docs/design/specs/media-library-organize-2026-11-20.md')
const SRC_API = path.join(ROOT, 'src/api/media.ts')
const SRC_WIZARD = path.join(ROOT, 'src/components/media/SeriesLibraryOrganizeWizard.tsx')
const SRC_PANEL = path.join(ROOT, 'src/components/MediaLibraryPanel.tsx')
const SRC_ZH = path.join(ROOT, 'src/i18n/locales/zh-CN.json')
const SRC_EN = path.join(ROOT, 'src/i18n/locales/en-US.json')

const read = (p) => fs.readFileSync(p, 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const uniq = () => `bug1120-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const TAG = uniq()

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`)
  } else {
    fail += 1
    console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`)
  }
}

async function req(url, opts = {}) {
  const res = await fetch(url, opts)
  const buffer = Buffer.from(await res.arrayBuffer())
  const text = buffer.toString('utf8')
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* binary/text */
  }
  return { status: res.status, json, text }
}
const jget = (p) => req(`${DAEMON}${p}`)
async function jpost(p, body) {
  return req(`${DAEMON}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
async function jdelete(p) {
  return req(`${DAEMON}${p}`, { method: 'DELETE' })
}

function dbQuery(sql, args = []) {
  const py = `
import sqlite3,sys,json
db=sys.argv[1]; sql=sys.argv[2]; args=json.loads(sys.argv[3])
c=sqlite3.connect(db)
c.execute('PRAGMA busy_timeout=5000')
print(json.dumps(c.execute(sql,args).fetchall(),ensure_ascii=False))
`
  return JSON.parse(
    execFileSync('python', ['-c', py, DB, sql, JSON.stringify(args)], {
      encoding: 'utf8',
    }).trim(),
  )
}
function dbExec(sql, args = []) {
  const py = `
import sqlite3,sys,json
db=sys.argv[1]; sql=sys.argv[2]; args=json.loads(sys.argv[3])
c=sqlite3.connect(db)
c.execute('PRAGMA busy_timeout=5000')
c.execute(sql,args); c.commit()
`
  execFileSync('python', ['-c', py, DB, sql, JSON.stringify(args)], { encoding: 'utf8' })
}

// ── 静态判据（teeth 复用同一批谓词，保证「装回旧实现必红」）──────────────

const P = {
  endpoints: (s) =>
    ['/api/media/library/organize/preview', '/api/media/library/organize/apply',
      '/api/media/library/organize/snapshot/:id'].every((p) => s.includes(p)),
  hashCheck: (s) => /plan\.report\.plan_hash\s*!=\s*plan_hash/.test(s),
  tx: (s) =>
    /BEGIN IMMEDIATE/.test(s) && /"COMMIT"/.test(s) && /"ROLLBACK"/.test(s),
  reuseMerge: (s) => /merge_one_source_in_tx\(req\.target_series_id, sid\)/.test(s)
    && !/fetch\([\s\S]{0,80}\/api\/media\/series\/.*\/merge/.test(s),
  mergePubCrate: (s) => /pub\(crate\) async fn merge_one_source_in_tx/.test(s),
  titleGate: (s) => /if req\.confirm_title\s*\{[\s\S]{0,500}UPDATE media_series SET title/.test(s),
  sortThree: (s) =>
    /"episode" \| "source" \| "manual"/.test(s)
    && /UPDATE media_episode SET season = -1/.test(s)
    && /final_slots\.get\(item_id\)/.test(s),
  cover: (s) => /UPDATE media_series SET cover_item_id = \?1/.test(s)
    && !/UPDATE media_series SET poster_item_id/.test(s),
  snapshot: (s) =>
    /INSERT INTO media_organize_snapshot \(/.test(s)
    && /SELECT payload FROM media_organize_snapshot WHERE/.test(s),
  specContract: (s) => /coverItemId/.test(s) && /media_series\.cover_item_id/.test(s)
    && !/posterItemId/.test(s),
  uiButton: (s) => /data-testid="series-library-organize"/.test(s),
  uiWizard: (s) =>
    /'choose' \| 'preview' \| 'confirm' \| 'done'/.test(s)
    && /libraryOrganizeApply\(buildReq\(report\.planHash\)\)/.test(s)
    && /data-testid="series-library-organize-checked"/.test(s),
}

function staticChecks() {
  const org = read(SRC_ORG)
  const media = read(SRC_MEDIA)
  const schema = read(SRC_SCHEMA)
  const daemon = read(SRC_DAEMON)
  const spec = read(SRC_SPEC)
  const api = read(SRC_API)
  const wizard = read(SRC_WIZARD)
  const panel = read(SRC_PANEL)
  const zh = read(SRC_ZH)
  const en = read(SRC_EN)

  check('S1 三端点注册（preview/apply/snapshot）', P.endpoints(daemon))
  check('S2 apply 校验 planHash（TOCTOU 409）', P.hashCheck(org))
  check('S3 单事务 BEGIN/COMMIT/ROLLBACK', P.tx(org))
  check('S4 复用 merge_one_source_in_tx 且禁止循环单源 HTTP', P.reuseMerge(org) && P.mergePubCrate(media))
  check('S5 标题双条件门控（confirmTitle + 非空）', P.titleGate(org))
  check('S6 排序三态写回槽位 + 负临时槽两段式', P.sortThree(org))
  check('S7 主图写 cover_item_id（非 poster_item_id）', P.cover(org))
  check('S8 before 快照同事务写入 + 只读查询',
    P.snapshot(org) && /CREATE TABLE IF NOT EXISTS media_organize_snapshot/.test(schema))
  check('S9 规格已改用 coverItemId 契约', P.specContract(spec))
  check('S10 前端动作条按钮与剧集墙多选并列', P.uiButton(panel))
  check('S11 向导四态 + planHash 提交 + 显式勾选', P.uiWizard(wizard))
  check('S12 API 三函数与 camelCase 契约',
    /libraryOrganizePreview/.test(api) && /libraryOrganizeApply/.test(api)
    && /libraryOrganizeSnapshot/.test(api) && /coverItemId\?: number \| null/.test(api))
  check('S13 双语 i18n 键齐备',
    /"media\.organize\.action"/.test(zh) && /"media\.organize\.checkedLabel"/.test(zh)
    && /"media\.organize\.action"/.test(en) && /"media\.organize\.checkedLabel"/.test(en))
}

if (process.argv.includes('--teeth')) {
  staticChecks()
  const org = read(SRC_ORG)
  const daemon = read(SRC_DAEMON)
  const media = read(SRC_MEDIA)
  const spec = read(SRC_SPEC)
  const wizard = read(SRC_WIZARD)
  const cases = [
    ['T1 去掉 planHash 校验必判红', org.replace('if plan.report.plan_hash != plan_hash {', 'if false {'), P.hashCheck],
    ['T2 去掉 ROLLBACK 必判红', org.replace('let _ = store.conn.execute("ROLLBACK", ()).await;', ''), P.tx],
    ['T3 改成循环单源 HTTP 必判红',
      org.replace('store.merge_one_source_in_tx(req.target_series_id, sid).await?',
        "fetch(format!(\"/api/media/series/{}/merge\", req.target_series_id)).await?"),
      P.reuseMerge],
    ['T4 合并核心退回私有必判红',
      media.replace('pub(crate) async fn merge_one_source_in_tx', 'async fn merge_one_source_in_tx'),
      P.mergePubCrate],
    ['T5 标题改成无条件写必判红',
      org.replace(/if req\.confirm_title \{/g, 'if true {'), P.titleGate],
    ['T6 去掉负临时槽两段式必判红',
      org.replace('UPDATE media_episode SET season = -1, episode_no = ?1',
        'UPDATE media_episode SET season = 0, episode_no = ?1'),
      P.sortThree],
    ['T7 主图误写 poster_item_id 必判红',
      org.replace('UPDATE media_series SET cover_item_id = ?1', 'UPDATE media_series SET poster_item_id = ?1'),
      P.cover],
    ['T8 快照读写删除必判红',
      org.replace('INSERT INTO media_organize_snapshot', 'INSERT INTO media_organize_snapshot_old')
        .replace('SELECT payload FROM media_organize_snapshot', 'SELECT payload FROM media_organize_snapshot_old'),
      P.snapshot],
    ['T9 端点注册退回旧路径必判红',
      daemon.replace('/api/media/library/organize/preview', '/api/media/organize/preview'),
      P.endpoints],
    ['T10 规格退回 posterItemId 必判红',
      spec.replace(/coverItemId/g, 'posterItemId').replace(/media_series\.cover_item_id/g, 'media_series.poster_item_id'),
      P.specContract],
    ['T11 UI 提交不带 planHash 必判红',
      wizard.replace('libraryOrganizeApply(buildReq(report.planHash))', 'libraryOrganizeApply(buildReq())'),
      P.uiWizard],
  ]
  for (const [name, mutated, predicate] of cases) {
    check(name, Boolean(mutated) && !predicate(mutated))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

// ── 真栈夹具 ─────────────────────────────────────────────────────────────

const created = { series: [], items: [] }

async function createSeries(title) {
  const r = await jpost('/api/media/series', { title, kind: 'series' })
  if (r.status !== 200 || !r.json?.id) throw new Error(`create series failed: ${r.status} ${r.text}`)
  created.series.push(r.json.id)
  return r.json.id
}

async function createItems(specs) {
  const items = specs.map((s, i) => ({
    path: `bug1120-fixture/${TAG}/${s.key}-${i}.${s.kind === 'photo' ? 'jpg' : 'mp4'}`,
    source: 'local',
    ref: `${TAG}-${s.key}`,
    title: `${TAG} ${s.key}`,
    kind: s.kind,
  }))
  const r = await jpost('/api/media/items', { items })
  if (r.status !== 200 || !Array.isArray(r.json?.ids)) {
    throw new Error(`import items failed: ${r.status} ${r.text}`)
  }
  created.items.push(...r.json.ids)
  // 导入即成剧（BUG-304）：把自动归集出的单集拆掉，腾出 UNIQUE(item_id) 槽位，
  // 以便按本验收需要的季/集号重新挂到夹具剧集。内容条目本身不删。
  for (const id of r.json.ids) {
    const detail = await jget(`/api/media/items/${id}`)
    const autoSid = detail.json?.seriesId
    if (!autoSid) continue
    if (!created.series.includes(autoSid)) created.series.push(autoSid)
    const sd = await jget(`/api/media/series/${autoSid}`)
    const ep = (sd.json?.episodes || []).find((x) => x.itemId === id)
    if (ep) await jdelete(`/api/media/episodes/${ep.id}`)
  }
  return r.json.ids
}

async function addEpisode(seriesId, itemId, season, episodeNo) {
  const r = await jpost(`/api/media/series/${seriesId}/episodes`, {
    itemId,
    season,
    episodeNo,
  })
  if (r.status !== 200 && r.status !== 201) {
    throw new Error(`add episode failed: ${r.status} ${r.text}`)
  }
  return r.json?.id
}

async function attachImage(episodeId, itemId) {
  const r = await jpost(`/api/media/episodes/${episodeId}/images`, { itemIds: [itemId] })
  if (r.status !== 200) throw new Error(`attach image failed: ${r.status} ${r.text}`)
}

async function makePair(label) {
  const titleA = `${TAG} ${label} 目标`
  const titleB = `${TAG} ${label} 来源`
  const a = await createSeries(titleA)
  const b = await createSeries(titleB)
  const ids = await createItems([
    { key: `${label}-v1`, kind: 'video' },
    { key: `${label}-v2`, kind: 'video' },
    { key: `${label}-v3`, kind: 'video' },
    { key: `${label}-v4`, kind: 'video' },
    { key: `${label}-v5`, kind: 'video' },
    { key: `${label}-p1`, kind: 'photo' },
    { key: `${label}-p2`, kind: 'photo' },
  ])
  const [v1, v2, v3, v4, v5, p1, p2] = ids
  // 目标：S1E1 / S1E3（故意留空档，便于证明 source 模式重编号）
  const ep1 = await addEpisode(a, v1, 1, 1)
  await addEpisode(a, v2, 1, 3)
  // 来源：S1E1 撞目标 E1（同集号归并）；S2E5 / S2E9 是新增分集
  await addEpisode(b, v3, 1, 1)
  const ep4 = await addEpisode(b, v4, 2, 5)
  await addEpisode(b, v5, 2, 9)
  // 挂图分别跟随目标 V1 / 来源 V4（后者会在 source 模式下从 S2E5 移到 S1E3）
  await attachImage(ep1, p1)
  await attachImage(ep4, p2)
  return { a, b, titleA, titleB, ids, v1, v2, v3, v4, v5, p1, p2, ep1, ep4 }
}

async function visible(page, selector, name) {
  const r = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return { found: false }
    const cs = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    return {
      found: true,
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    }
  }, selector)
  check(
    name,
    r.found && r.display !== 'none' && r.visibility !== 'hidden' && Number(r.opacity) > 0 && r.w > 0 && r.h > 0,
    JSON.stringify(r),
  )
  return r
}

;(async () => {
  const evidence = { startedAt: new Date().toISOString(), tag: TAG }
  let browser
  let triggerCreated = false
  try {
    if (!fs.existsSync(DB)) throw new Error(`media db missing: ${DB}`)
    staticChecks()

    const health = await jget('/api/config')
    check('R0 daemon 19786 就绪', health.status === 200, `status=${health.status}`)
    if (health.status !== 200) throw new Error('daemon not ready')

    // ── 主夹具：A(目标) + B(来源)，confirmTitle=false ──
    const main = await makePair('main')
    evidence.main = main
    const itemCountBefore = dbQuery("SELECT COUNT(*) FROM media_item WHERE ref LIKE 'bug1120-%'")[0][0]
    const blobBefore = dbQuery('SELECT COUNT(*), COALESCE(SUM(size),0) FROM media_blob')[0]
    const snapshotBefore = dbQuery('SELECT COUNT(*) FROM media_organize_snapshot')[0][0]
    evidence.countsBefore = { itemCountBefore, blobBefore, snapshotBefore }

    const baseReq = {
      seriesIds: [main.a, main.b],
      targetSeriesId: main.a,
      targetTitle: main.titleA,
      confirmTitle: false,
      sortMode: 'source',
      order: [],
    }
    const pv = await jpost('/api/media/library/organize/preview', baseReq)
    evidence.preview = { status: pv.status, body: pv.json }
    check('R1 preview 200 且返回 planHash', pv.status === 200 && /^[0-9a-f]{64}$/.test(pv.json?.planHash || ''),
      `${pv.status} hash=${String(pv.json?.planHash).slice(0, 12)}`)
    if (pv.status !== 200) throw new Error('preview failed')
    check('R2 preview 只读：库未变',
      dbQuery('SELECT id FROM media_series WHERE id = ?', [main.b]).length === 1
      && dbQuery('SELECT season,episode_no FROM media_episode WHERE series_id = ?', [main.a]).length === 2)
    check('R3 冲突如实呈现（同集号归并）',
      pv.json.conflicts.some((c) => c.kind === 'same-episode-no')
      && pv.json.conflicts.some((c) => c.itemIds.includes(main.v3)),
      JSON.stringify(pv.json.conflicts.map((c) => c.kind)))
    check('R4 before/after 条目数与标题入预览',
      pv.json.summary.episodeCountBefore === 5 && pv.json.summary.episodeCountAfter === 4
      && pv.json.summary.titleBefore === main.titleA && pv.json.target.titleAfter === main.titleA,
      JSON.stringify(pv.json.summary))
    check('R5 挂图映射跟随原分集',
      pv.json.images.length === 2 && pv.json.images.some((im) => im.itemId === main.p2 && im.moved === true),
      JSON.stringify(pv.json.images))

    // 422：manual order 未覆盖全部条目
    const badManual = await jpost('/api/media/library/organize/preview', {
      ...baseReq, sortMode: 'manual', order: [{ itemId: main.v1, season: 1, episodeNo: 1 }],
    })
    check('R6 manual order 未覆盖全部 ⇒ 422', badManual.status === 422, `status=${badManual.status}`)
    // 422：confirmTitle=true 但标题为空
    const badTitle = await jpost('/api/media/library/organize/preview', {
      ...baseReq, confirmTitle: true, targetTitle: '   ',
    })
    check('R7 标题双条件：确认但空标题 ⇒ 422', badTitle.status === 422, `status=${badTitle.status}`)

    // 409：planHash 不一致
    const wrongHash = await jpost('/api/media/library/organize/apply', {
      ...baseReq, planHash: '0'.repeat(64),
    })
    evidence.wrongHash = { status: wrongHash.status, body: wrongHash.json }
    check('R8 apply planHash 不一致 ⇒ 409', wrongHash.status === 409, `status=${wrongHash.status}`)
    check('R9 409 后零副作用',
      dbQuery('SELECT id FROM media_series WHERE id = ?', [main.b]).length === 1
      && dbQuery('SELECT COUNT(*) FROM media_organize_snapshot')[0][0] === snapshotBefore)

    // 真 apply：confirmTitle=false ⇒ 标题不改；source 模式重编号
    const ap = await jpost('/api/media/library/organize/apply', {
      ...baseReq, planHash: pv.json.planHash,
    })
    evidence.apply = { status: ap.status, body: ap.json }
    check('R10 apply 200 且回传 snapshotId / mergedAdded / mergedSkipped',
      ap.status === 200 && /^org-/.test(ap.json?.snapshotId || '')
      && typeof ap.json.mergedAdded === 'number' && typeof ap.json.mergedSkipped === 'number',
      `status=${ap.status} snapshot=${ap.json?.snapshotId}`)

    const titleAfter = dbQuery('SELECT title FROM media_series WHERE id = ?', [main.a])
    check('R11 默认不改标题', titleAfter[0]?.[0] === main.titleA, JSON.stringify(titleAfter))
    check('R12 source 剧集消失', dbQuery('SELECT id FROM media_series WHERE id = ?', [main.b]).length === 0)
    const epsAfter = dbQuery('SELECT item_id,season,episode_no FROM media_episode WHERE series_id = ? ORDER BY season,episode_no', [main.a])
    evidence.epsAfter = epsAfter
    check('R13 source 模式重编号写回槽位 S1E1..S1E4',
      epsAfter.length === 4 && epsAfter.every((row, i) => row[1] === 1 && row[2] === i + 1)
      && epsAfter.find((r) => r[0] === main.v4)?.[2] === 3,
      JSON.stringify(epsAfter))
    const imagesAfter = dbQuery(
      'SELECT im.item_id, e.item_id, e.series_id, e.season, e.episode_no FROM media_episode_image im LEFT JOIN media_episode e ON e.id=im.episode_id WHERE im.item_id IN (?, ?)',
      [main.p1, main.p2],
    )
    evidence.imagesAfter = imagesAfter
    check('R14 挂图跟随原分集（P1→V1、P2→V4）',
      imagesAfter.some((r) => r[0] === main.p1 && r[1] === main.v1 && r[2] === main.a)
      && imagesAfter.some((r) => r[0] === main.p2 && r[1] === main.v4 && r[2] === main.a && r[4] === 3),
      JSON.stringify(imagesAfter))
    check('R15 同集号归并：V3 进备用源而非新集',
      dbQuery('SELECT episode_id FROM media_episode_source WHERE item_id = ?', [main.v3]).length === 1
      && !epsAfter.some((r) => r[0] === main.v3))
    const coverAfter = dbQuery('SELECT cover_item_id FROM media_series WHERE id = ?', [main.a])[0]?.[0]
    check('R16 未传 coverItemId 时主图保持原值', coverAfter === null || coverAfter === undefined,
      `cover=${coverAfter}`)
    check('R17 条目与字节数不变',
      dbQuery("SELECT COUNT(*) FROM media_item WHERE ref LIKE 'bug1120-%'")[0][0] === itemCountBefore
      && JSON.stringify(dbQuery('SELECT COUNT(*), COALESCE(SUM(size),0) FROM media_blob')[0]) === JSON.stringify(blobBefore),
      `items=${itemCountBefore} blob=${JSON.stringify(blobBefore)}`)
    const snap = await jget(`/api/media/library/organize/snapshot/${encodeURIComponent(ap.json.snapshotId)}`)
    evidence.snapshot = { status: snap.status, body: snap.json }
    check('R18 before 快照只读可回读', snap.status === 200 && snap.json?.before?.title === main.titleA
      && Array.isArray(snap.json?.before?.episodes), `status=${snap.status}`)

    // ── 标题/回滚夹具：C(目标) + D(来源) ──
    const titlePair = await makePair('title')
    evidence.titlePair = titlePair
    const explicitTitle = `${TAG} 显式确认标题`
    const titleReq = {
      seriesIds: [titlePair.a, titlePair.b],
      targetSeriesId: titlePair.a,
      targetTitle: explicitTitle,
      confirmTitle: true,
      sortMode: 'episode',
      order: [],
      // 主图显式选择：must be 参与条目 id → 写 media_series.cover_item_id
      coverItemId: titlePair.v4,
    }
    const tpv = await jpost('/api/media/library/organize/preview', titleReq)
    check('R19 显式标题预览回述 after 标题', tpv.status === 200 && tpv.json.target.titleAfter === explicitTitle,
      `after=${tpv.json?.target?.titleAfter}`)

    // 中途失败注入：SQLite trigger 在标题 UPDATE 时 ABORT（planHash 不含 trigger，故不会被 409 拦）。
    const triggerName = `bug1120_abort_${TAG.replace(/[^a-z0-9]/gi, '_')}`
    dbExec(`CREATE TRIGGER ${triggerName} BEFORE UPDATE OF title ON media_series
            WHEN NEW.id = ${titlePair.a} BEGIN SELECT RAISE(ABORT, 'bug1120 injected failure'); END`)
    triggerCreated = true
    const snapBeforeRollback = dbQuery('SELECT COUNT(*) FROM media_organize_snapshot')[0][0]
    const rolled = await jpost('/api/media/library/organize/apply', {
      ...titleReq, planHash: tpv.json.planHash,
    })
    evidence.rollback = { status: rolled.status, body: rolled.json }
    check('R20 中途失败返回非 2xx', rolled.status >= 400, `status=${rolled.status}`)
    check('R21 整体回滚：标题未写 / source 仍在 / 快照未留 / 槽位未变',
      dbQuery('SELECT title FROM media_series WHERE id = ?', [titlePair.a])[0]?.[0] === titlePair.titleA
      && dbQuery('SELECT id FROM media_series WHERE id = ?', [titlePair.b]).length === 1
      && dbQuery('SELECT COUNT(*) FROM media_organize_snapshot')[0][0] === snapBeforeRollback
      && dbQuery('SELECT COUNT(*) FROM media_episode WHERE series_id = ?', [titlePair.a])[0][0] === 2,
      `title=${dbQuery('SELECT title FROM media_series WHERE id = ?', [titlePair.a])[0]?.[0]}`)
    dbExec(`DROP TRIGGER ${triggerName}`)
    triggerCreated = false

    // 正常显式标题 apply
    const tap = await jpost('/api/media/library/organize/apply', {
      ...titleReq, planHash: tpv.json.planHash,
    })
    evidence.titleApply = { status: tap.status, body: tap.json }
    check('R22 confirmTitle=true 且非空 ⇒ 标题真被写入',
      tap.status === 200
      && dbQuery('SELECT title FROM media_series WHERE id = ?', [titlePair.a])[0]?.[0] === explicitTitle,
      `status=${tap.status} title=${dbQuery('SELECT title FROM media_series WHERE id = ?', [titlePair.a])[0]?.[0]}`)
    const explicitCover = dbQuery('SELECT cover_item_id FROM media_series WHERE id = ?', [titlePair.a])[0]?.[0]
    check('R22b coverItemId 写 media_series.cover_item_id（参与条目）',
      explicitCover === titlePair.v4, `cover=${explicitCover} expected=${titlePair.v4}`)

    // ── manual 三态 happy path：order 覆盖全部条目，且交换槽位要过负临时槽 ──
    const manualPair = await makePair('manual')
    evidence.manualPair = manualPair
    const manualReq = {
      seriesIds: [manualPair.a, manualPair.b],
      targetSeriesId: manualPair.a,
      targetTitle: manualPair.titleA,
      confirmTitle: false,
      sortMode: 'manual',
      order: [
        { itemId: manualPair.v1, season: 1, episodeNo: 2 },
        { itemId: manualPair.v2, season: 1, episodeNo: 1 },
        { itemId: manualPair.v3, season: 1, episodeNo: 3 },
        { itemId: manualPair.v4, season: 2, episodeNo: 1 },
        { itemId: manualPair.v5, season: 2, episodeNo: 2 },
      ],
    }
    const mpv = await jpost('/api/media/library/organize/preview', manualReq)
    const map = await jpost('/api/media/library/organize/apply', {
      ...manualReq, planHash: mpv.json?.planHash,
    })
    evidence.manualApply = { preview: mpv.status, apply: map.status, body: map.json }
    const manualSlots = dbQuery(
      'SELECT item_id,season,episode_no FROM media_episode WHERE series_id = ? ORDER BY item_id',
      [manualPair.a],
    )
    evidence.manualSlots = manualSlots
    const expectedManual = new Map([
      [manualPair.v1, [1, 2]], [manualPair.v2, [1, 1]],
      [manualPair.v4, [2, 1]], [manualPair.v5, [2, 2]],
    ])
    check('R22c manual 排序写回槽位且交换槽不撞唯一键',
      mpv.status === 200 && map.status === 200 && manualSlots.length === 4
      && manualSlots.every((r) => {
        const want = expectedManual.get(r[0])
        return want && want[0] === r[1] && want[1] === r[2]
      }),
      JSON.stringify(manualSlots))

    // ── CDP：UI 四态 + 显式标题复述 + 跨视图可见性 ──
    const uiPair = await makePair('ui')
    evidence.uiPair = uiPair
    const uiTitle = `${TAG} UI 确认标题`
    browser = await cdp.launch({ headless: false })
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-series"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-search-input"]'), {
      timeout: 30000, intervalMs: 200,
    })
    await page.evaluate((value) => {
      const el = document.querySelector('[data-testid="media-search-input"]')
      if (!el) throw new Error('missing search input')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, TAG)
    await page.waitForFunction(
      (needle) => [...document.querySelectorAll('[data-testid="series-card-root"]')]
        .some((el) => String(el.textContent || '').includes(needle)),
      { timeout: 30000, intervalMs: 300, args: [TAG] },
    )
    for (const id of [uiPair.a, uiPair.b]) {
      const sel = `[data-testid="series-card-select"][data-series-id="${id}"]`
      await page.waitForFunction((s) => !!document.querySelector(s), { timeout: 15000, args: [sel] })
      await page.click(sel)
    }
    await visible(page, '[data-testid="series-selection-bar"]', 'R23 剧集墙多选动作条可见（getComputedStyle）')
    await visible(page, '[data-testid="series-library-organize"]', 'R24 整理按钮与合并按钮并列可见')
    await page.click('[data-testid="series-library-organize"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="series-library-organize-dialog"]'),
      { timeout: 15000 },
    )
    const stepChoose = await page.evaluate(
      () => document.querySelector('[data-testid="series-library-organize-step"]')?.textContent,
    )
    check('R25 向导进入 choose 态', stepChoose === 'choose', `step=${stepChoose}`)
    await visible(page, `[data-testid="series-library-organize-target-option"][data-series-id="${uiPair.a}"]`,
      'R26 目标显式选择控件可见')

    // 显式选目标（ radio input 在 label 内）
    await page.click(`[data-testid="series-library-organize-target-option"][data-series-id="${uiPair.a}"] input[type=radio]`)
    await page.evaluate((val) => {
      const el = document.querySelector('[data-testid="series-library-organize-title-input"]')
      if (!el) throw new Error('missing title input')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, uiTitle)
    await page.click('[data-testid="series-library-organize-confirm-title"]')
    await page.screenshot(path.join(OUT, '01-choose.png'))

    await page.click('[data-testid="series-library-organize-preview"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="series-library-organize-step"]')?.textContent === 'preview',
      { timeout: 30000, intervalMs: 200 },
    )
    await visible(page, '[data-testid="series-library-organize-episodes"]', 'R27 preview 分集 before/after 表可见')
    await visible(page, '[data-testid="series-library-organize-conflicts"]', 'R28 preview 冲突表可见')
    await visible(page, '[data-testid="series-library-organize-images"]', 'R29 preview 图片映射可见')
    const restate = await page.evaluate(
      () => document.querySelector('[data-testid="series-library-organize-title-restatement"]')?.textContent || '',
    )
    check('R30 标题变更以「我确认把标题改为 X」逐字复述', restate.includes(uiTitle), restate.slice(0, 120))
    await page.screenshot(path.join(OUT, '02-preview.png'))

    await page.click('[data-testid="series-library-organize-to-confirm"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="series-library-organize-step"]')?.textContent === 'confirm',
      { timeout: 15000 },
    )
    const submitBeforeCheck = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="series-library-organize-submit"]')
      return b ? b.disabled : null
    })
    check('R31 未勾选「我已核对预览」时提交禁用', submitBeforeCheck === true, `disabled=${submitBeforeCheck}`)
    await page.screenshot(path.join(OUT, '03-confirm.png'))
    await page.click('[data-testid="series-library-organize-checked"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="series-library-organize-submit"]')?.disabled === false,
      { timeout: 10000, intervalMs: 100 },
    )
    await page.click('[data-testid="series-library-organize-submit"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="series-library-organize-step"]')?.textContent === 'done'
        || !!document.querySelector('[data-testid="series-library-organize-error"]'),
      { timeout: 30000, intervalMs: 200 },
    )
    const uiAfterSubmit = await page.evaluate(() => ({
      step: document.querySelector('[data-testid="series-library-organize-step"]')?.textContent,
      error: document.querySelector('[data-testid="series-library-organize-error"]')?.textContent || '',
    }))
    evidence.uiAfterSubmit = uiAfterSubmit
    check('R32 apply 成功进入 done 态（失败须显示错误）',
      uiAfterSubmit.step === 'done', JSON.stringify(uiAfterSubmit))
    if (uiAfterSubmit.step === 'done') {
      await visible(page, '[data-testid="series-library-organize-result"]', 'R32b done 态结果可见')
      await page.screenshot(path.join(OUT, '04-done.png'))
    } else {
      await page.screenshot(path.join(OUT, '04-error.png'))
    }

    // 跨视图：详情 / 列表 / 搜索都读到新标题（apply 后已失效缓存并重读）
    const uiDetail = await jget(`/api/media/series/${uiPair.a}`)
    evidence.uiDetail = { status: uiDetail.status, title: uiDetail.json?.title }
    check('R33 详情读到显式标题', uiDetail.status === 200 && uiDetail.json?.title === uiTitle,
      `title=${uiDetail.json?.title}`)
    const uiList = await jget(`/api/media/series?q=${encodeURIComponent(TAG)}`)
    evidence.uiList = { status: uiList.status, count: (uiList.json?.series || uiList.json?.items || []).length }
    check('R34 列表/搜索读到同一标题', uiList.status === 200
      && JSON.stringify(uiList.json).includes(uiTitle))
    check('R35 UI 路径 source 剧集消失',
      dbQuery('SELECT id FROM media_series WHERE id = ?', [uiPair.b]).length === 0)
    // 夹具条目用不存在的本地路径，封面请求拿到 403 是**预期噪声**，不是应用脚本错误；
    // 其余 console/page 错误（含真实 4xx/5xx 之外的异常）仍必须为零。
    const allErrors = [...page.consoleErrors(), ...page.pageErrors()]
    const fixtureNoise = allErrors.filter((x) =>
      /\/api\/media\/items\/\d+\/raw/.test(String(x)) && /403|404|Forbidden|Not Found/.test(String(x)))
    const errors = allErrors.filter((x) =>
      !fixtureNoise.includes(x) && !String(x).includes('/favicon.ico'))
    evidence.consoleErrors = errors
    evidence.fixtureNoiseCount = fixtureNoise.length
    check('R36 无页面脚本错误（排除夹具假路径 403）', errors.length === 0, JSON.stringify(errors).slice(0, 300))
  } catch (e) {
    evidence.fatal = e && e.stack ? e.stack : String(e)
    console.error('FATAL', evidence.fatal)
    fail += 1
  } finally {
    if (triggerCreated) {
      try {
        dbExec(`DROP TRIGGER IF EXISTS bug1120_abort_${TAG.replace(/[^a-z0-9]/gi, '_')}`)
      } catch {
        /* best effort */
      }
    }
    if (browser) await browser.close().catch(() => {})
    // 清夹具（best effort；不删任何用户的条目）
    for (const id of created.series) await jdelete(`/api/media/series/${id}`).catch(() => {})
    for (const id of created.items) await jdelete(`/api/media/items/${id}`).catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1120 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})()
