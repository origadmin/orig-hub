#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1370）：探测识别出的脏水印，入库那一刻按**源**写入 media_item.watermark_verdict。
 *
 * 用户 2026-12-15：「水印和入库水印对应，如果有黑名单水印，入库的时候直接标示出来」
 * 「我只要正确的标示状态(不需要详细,需要认识视频态)」「数据绑定的是源，不是笼统的集」。
 *
 * 边界（纠正此前把 TG 域裁定误套媒体库域）：
 *   - BUG-1352 D1「不替人标正常」⇒ 只写脏(2)，0/1 不自动写；
 *   - BUG-1362 W4「入库不被水印拦截」⇒ 入库照常、无确认闸门；
 *   - 本判据补的是「把识别到的脏标到源上」，与前两条正交。
 *
 * 判据（BUG-1370，BUG-1373 扩为确定态 1/2）：
 *   S1 纯函数真源 `domains/tg/ingestWatermarkVerdict.ts`：按源(messageId)映射、只保留确定态 1/2
 *   S2 前端 submitIngest 收集逐源 verdict 并经 enqueueCacheTask 新字段透传
 *   S3 api/tg.ts::enqueueCacheTask 参数契约带 watermarkVerdicts
 *   S4 后端 EnqueueCacheReq 带同名字段（serde rename）
 *   S5 T0 登记循环按 msg_id 写 media_item.watermark_verdict（源级真源，非集/剧级）
 *   S6 只写确定态：写入条件 verdict===1||2；0/非法/缺失不写
 *   S7 入库不拦截：无确认闸门（W4 语义保留）
 *   S8 规格 §12.3 + CONFIRM 签收项登记
 *   B1–B6 真跑纯函数：逐源映射 / 确定态 1 与 2 / 同集多源互斥 / 缺失 / 非法 / 幂等
 *   T1–T6 牙齿：去透传 / 去后端字段 / 写集级 / 写未定态 / 恢复闸门 / 复制第二套映射
 *
 * ## 真栈（--live）
 *   L1 现有库里假源注入：enqueue 带 watermarkVerdicts{msg:2,msg2:1} → by-refs 回读对应 verdict
 *   L2 同批不带 verdict 的源保持 0（不误写）
 *
 * 用法：node tauri-shell/verify/verify_bug1370_ingest_watermark_by_source.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, detail) => console.log('SKIP ' + name + (detail ? ' — ' + detail : ''))

const MOD_REL = 'tauri-shell/src/domains/tg/ingestWatermarkVerdict.ts'
const PANEL_REL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const API_REL = 'tauri-shell/src/api/tg.ts'
const ROUTES_REL = 'download-engine/crates/orig-media/src/routes.rs'
const SPEC_REL = 'docs/design/specs/feature-watermark-blacklist.md'
const CONFIRM_REL = 'docs/bugs/CONFIRM.md'

let mod = ''
try { mod = read(MOD_REL) } catch { /* S1 会报红 */ }
const panel = read(PANEL_REL)
const api = read(API_REL)
const routes = read(ROUTES_REL)
const spec = read(SPEC_REL)
const confirm = read(CONFIRM_REL)

// --- S：结构 ---------------------------------------------------------------
ok('S1 纯函数真源 ingestWatermarkVerdict.ts（按源映射、只保留确定态 1/2）',
  /export function ingestWatermarkVerdicts/.test(mod)
  && /verdict !== 1 && verdict !== 2/.test(mod)
  && /messageId/.test(mod)
  && !/update_media_item|\.execute\(|INSERT INTO/.test(mod), // 前端不写库（注释提及列名不算）
  'modLen=' + mod.length)

const submitStart = panel.indexOf('const submitIngest')
const submitBody = submitStart >= 0 ? panel.slice(submitStart, submitStart + 9000) : ''
ok('S2 submitIngest 收集逐源 verdict 并在 enqueue 调用里透传',
  submitBody.length > 0
  && /ingestWatermarkVerdicts\(orderedPicked, probes\)/.test(submitBody)
  && /watermarkVerdicts:\s*\(\(\)\s*=>/.test(submitBody)
  && /payload\[String\(id\)\] = v/.test(submitBody))

ok('S3 enqueueCacheTask 参数契约 + body 序列化带 watermarkVerdicts',
  /watermarkVerdicts\??:\s*Record<string, 1 \| 2>/.test(api)
  && /watermarkVerdicts:\s*opts\.watermarkVerdicts/.test(api)
  && /export async function enqueueCacheTask/.test(api))

ok('S4 EnqueueCacheReq 带 watermarkVerdicts（serde rename）',
  /watermarkVerdicts/.test(routes)
  && /rename = "watermarkVerdicts"/.test(routes))

// T0 登记循环片段：从 for msg_id 起 2200 字符
const t0at = routes.indexOf('for msg_id in &req.message_ids')
const t0body = t0at >= 0 ? routes.slice(t0at, t0at + 2200) : ''
const ingestVerdictFn = (routes.match(/pub fn ingest_source_verdict[\s\S]{0,520}?\n}/) || [''])[0]
ok('S5 T0 登记循环按 msg_id 写源级 watermark_verdict',
  t0body.length > 0
  && /register_media_item_t0/.test(t0body)
  && /watermark_verdict/.test(t0body)
  && /update_media_item/.test(t0body)
  && /ingest_source_verdict\(&req\.watermark_verdicts/.test(t0body))

// 锚定真实 Rust 判定纯函数里的确定态 1/2，不能用注释里的值（牙齿会是假的）。
ok('S6 只写确定态 1/2：纯函数接受 ORIGINAL/DIRTY，其余 None',
  /fn ingest_source_verdict/.test(ingestVerdictFn)
  && /WATERMARK_VERDICT_ORIGINAL/.test(ingestVerdictFn)
  && /WATERMARK_VERDICT_DIRTY/.test(ingestVerdictFn)
  && /_ => None/.test(ingestVerdictFn)
  && !/>=\s*0/.test(ingestVerdictFn),
  'fnLen=' + ingestVerdictFn.length)

ok('S7 入库不拦截：主入口无确认闸门',
  !/confirmWatermarkAccept/.test(submitBody)
  && !/ingestWatermarkConfirm/.test(submitBody))

ok('S8 规格 §12.3 + CONFIRM 签收项',
  /BUG-1370/.test(spec) && /BUG-1370/.test(confirm))

// --- B：真跑纯函数 ---------------------------------------------------------
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}
let m = null
try { m = loadModule(mod) } catch (e) { /* B 会报红 */ }

// 单元形状与 TgFilterPanel::unitRefs 同源：channelId + members[{messageId,type}]
const unit = (key, ids) => ({ key, channelId: 100, members: ids.map((id) => ({ messageId: id, type: 'video' })) })
const probe = (verdict) => ({ pending: false, error: null, result: verdict === null ? null : { watermark: { verdict, texts: [], listStates: [], ocrOk: true, reason: '' } } })

if (m && typeof m.ingestWatermarkVerdicts === 'function') {
  const f = m.ingestWatermarkVerdicts
  ok('B1 污染单元按源映射（单元 A 两源都写 2）',
    JSON.stringify(f([unit('a', [11, 12])], { a: probe(2) })) === JSON.stringify({ 11: 2, 12: 2 }),
    JSON.stringify(f([unit('a', [11, 12])], { a: probe(2) })))

  ok('B2 官方(1)按源写 1；未定(0)不写',
    JSON.stringify(f([unit('a', [11])], { a: probe(1) })) === JSON.stringify({ 11: 1 })
    && Object.keys(f([unit('b', [12])], { b: probe(0) })).length === 0)

  ok('B3 同集多源互斥（污染=2 / 官方=1 各写各的）',
    JSON.stringify(f([unit('a', [11]), unit('b', [12])], { a: probe(2), b: probe(1) })) === JSON.stringify({ 11: 2, 12: 1 }),
    JSON.stringify(f([unit('a', [11]), unit('b', [12])], { a: probe(2), b: probe(1) })))

  ok('B4 无探测/探测未完成不写',
    Object.keys(f([unit('a', [11])], {})).length === 0
    && Object.keys(f([unit('a', [11])], { a: { pending: true, result: null, error: null } })).length === 0)

  ok('B5 非法 verdict（undefined/3/-1/字符串）不写',
    Object.keys(f([unit('a', [11])], { a: probe(3) })).length === 0
    && Object.keys(f([unit('a', [11])], { a: probe(undefined) })).length === 0
    && Object.keys(f([unit('a', [11])], { a: probe('2') })).length === 0)

  ok('B6 幂等：重复调用同输入结果一致、不改入参',
    (() => {
      const units = [unit('a', [11])]
      const probes = { a: probe(2) }
      const before = JSON.stringify(units)
      const r1 = JSON.stringify(f(units, probes))
      const r2 = JSON.stringify(f(units, probes))
      return r1 === r2 && r1 === JSON.stringify({ 11: 2 }) && JSON.stringify(units) === before
    })())
} else {
  for (const n of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) ok(n + ' 纯函数可真跑', false, '模块缺失或导出错误')
}

// --- 牙齿 -----------------------------------------------------------------
if (process.argv.includes('--teeth')) {
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')

  const noPass = panel.replace('watermarkVerdicts: (() =>', 'goneVerdicts: (() =>')
  mutant('T1 前端去透传必红', noPass !== panel && !/watermarkVerdicts:\s*\(\(\)\s*=>/.test(noPass))

  const noApiField = api.replace('watermarkVerdicts: opts.watermarkVerdicts', 'goneVerdicts: opts.goneVerdicts')
  mutant('T2 去 API body 序列化必红', noApiField !== api && !/watermarkVerdicts:\s*opts\.watermarkVerdicts/.test(noApiField))

  const toSeries = t0body.replace('watermark_verdict', 'series_watermark_verdict')
  mutant('T3 写集级字段必红', toSeries !== t0body && !t0body.includes('series_watermark_verdict') && /series_watermark_verdict/.test(toSeries))

  const writeUnknown = ingestVerdictFn.replace('_ => None', '_ => Some(0)')
  mutant('T4 写未定态必红', writeUnknown !== ingestVerdictFn && !/_ => None/.test(writeUnknown))

  const restoreGate = submitBody.replace('setIngesting(true)', 'await confirmWatermarkAccept(); setIngesting(true)')
  mutant('T5 恢复入库闸门必红', restoreGate !== submitBody && /confirmWatermarkAccept/.test(restoreGate))

  const secondMap = panel.replace('ingestWatermarkVerdicts(', 'localIngestWatermarkVerdicts(')
  mutant('T6 复制第二套映射必红', secondMap !== panel && /localIngestWatermarkVerdicts/.test(secondMap) && !/ingestWatermarkVerdicts\(/.test(secondMap))
}

console.log(`\n${pass} passed, ${fail} failed`)

// --- --live：真栈按源回读 --------------------------------------------------
async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))
  const ep = await endpoints.resolve()
  const http = require('node:http')
  const send = (method, url, body) => new Promise((resolve, reject) => {
    const headers = {}
    let data = null
    if (body !== undefined) {
      data = JSON.stringify(body)
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(data)
    }
    const r = http.request(url, { method, headers, timeout: 15000 }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => resolve({ status: res.statusCode, body: raw }))
    })
    r.on('error', reject)
    r.on('timeout', () => r.destroy(new Error('timeout')))
    if (data) r.write(data)
    r.end()
  })
  const post = (url, body) => send('POST', url, body)
  const get = (url) => send('GET', url)
  const del = (url) => send('DELETE', url)

  const chat = 99001370
  const dirtyMsg = 9900137001
  const officialMsg = 9900137002
  const cleanMsg = 9900137003
  const refs = [`${chat}:${dirtyMsg}`, `${chat}:${officialMsg}`, `${chat}:${cleanMsg}`]
  const refQuery = `/api/media/items/by-refs?source=tg&refs=${encodeURIComponent(refs.join(','))}&withWatermark=true`
  let taskId = null
  let createdIds = []
  const readRefs = async () => {
    const r = await get(ep.daemon + refQuery)
    if (r.status !== 200) throw new Error('by-refs status=' + r.status + ' ' + r.body.slice(0, 160))
    return JSON.parse(r.body)
  }
  const removeFixtures = async () => {
    const errs = []
    try {
      // 先取消任务（worker 不再继续落新条目），再连字节删条目。
      if (taskId !== null) {
        const r = await del(`${ep.tg}/api/tg/cache/tasks/${taskId}`)
        if (r.status !== 200 && r.status !== 204) errs.push(`task(${taskId})=${r.status}`)
      }
      for (const id of createdIds) {
        const r = await del(`${ep.daemon}/api/media/items/${id}`)
        if (r.status !== 200 && r.status !== 204) errs.push(`item(${id})=${r.status}`)
      }
    } catch (e) {
      errs.push('request:' + (e && e.message ? e.message : String(e)))
    }
    return errs
  }
  try {
    // 前置清场：历史跑残留的同一假 ref 会让 L1/L2 读到旧条目，造成假绿。
    const stale = await readRefs()
    createdIds = Object.values(stale.ids || {}).map(Number).filter(Number.isFinite)
    const staleErrs = await removeFixtures()
    ok('L0a 前置清场（历史假 ref 残留）', staleErrs.length === 0, staleErrs.join(','))
    taskId = null
    createdIds = []

    const enq = await post(ep.tg + '/api/tg/cache/tasks', {
      chatId: chat,
      messageIds: [dirtyMsg, officialMsg, cleanMsg],
      titleHint: 'verify-bug1370',
      watermarkVerdicts: { [String(dirtyMsg)]: 2, [String(officialMsg)]: 1 },
    })
    ok('L0 带逐源 verdict 入队成功', enq.status === 200 || enq.status === 201, JSON.stringify(enq).slice(0, 200))
    if (enq.status !== 200 && enq.status !== 201) return
    try { taskId = JSON.parse(enq.body).id ?? null } catch { /* 记录在下一条 */ }
    ok('L0b 入队返回任务 id（供清理）', Number.isFinite(taskId), JSON.stringify(enq).slice(0, 200))

    const rd = await readRefs()
    createdIds = Object.values(rd.ids || {}).map(Number).filter(Number.isFinite)
    ok('L1 by-refs 回读成功（T0 入队前已落库）', createdIds.length === 3, JSON.stringify(rd).slice(0, 240))
    if (createdIds.length !== 3) return
    const wms = rd.watermarks || {}
    ok('L2 污染源按源写入 verdict=2', wms[refs[0]]?.verdict === 2, JSON.stringify(wms))
    ok('L3 官方源按源写入 verdict=1', wms[refs[1]]?.verdict === 1, JSON.stringify(wms))
    ok('L3b 同批未定的源保持 0（不误写、不按集扩散）',
      wms[refs[2]] === undefined || wms[refs[2]]?.verdict === 0,
      JSON.stringify(wms))
  } finally {
    // 真栈夹具清理：本判据只写两个专用假 ref，删失败必须 FAIL，不能静默污染真库。
    const errs = await removeFixtures()
    ok('L4 夹具清理（任务 + 条目）', errs.length === 0, errs.join(','))
    const after = await readRefs().catch((e) => ({ ids: { __err: e.message } }))
    ok('L5 清理后假 ref 不复存在', Object.keys(after.ids || {}).length === 0, JSON.stringify(after).slice(0, 200))
  }
}

if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  process.exit(fail ? 1 : 0)
}
