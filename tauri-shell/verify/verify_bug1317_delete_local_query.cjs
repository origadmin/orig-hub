#!/usr/bin/env node
'use strict'
/**
 * BUG-1317 判据：DELETE /api/media/episodes/:id/sources/:item_id?deleteLocal=1
 *
 * 旧实现把 query 直接反序列化成 bool ⇒ axum 只收 true/false ⇒ deleteLocal=1 在 handler 前 400，
 * 用户的「删除本地内容」从未执行。新实现把 query 当字符串解析，1/0/true/false 都接受，
 * 非法值（含空）在 handler 内回 422。
 *
 * L1 纯函数自测：parseDeleteLocal 四种合法写法 + 缺省 + 非法值；装回裸 bool 必红。
 * L2 静态源码：DetachSourceReq.delete_local 为字符串 + default；handler 调 parse_delete_local；
 *             非法值分支 422；BUG-1087 的 refs 422 仍在；前端仍发 deleteLocal=1。
 * L3 反向变异：把字符串字段换回 bool、把 parse 调用删掉、把 422 换成 400，静态判据必红。
 * L4 真 daemon：隔离 daemon（19786 之外），?deleteLocal=1 必须 422（进了业务分支），不是 400。
 *
 * Run: node tauri-shell/verify/verify_bug1317_delete_local_query.cjs [--self-test] [--teeth] [--static-only]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const SELF = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const STATIC_ONLY = process.argv.includes('--static-only')
const DAEMON = process.env.BUG1317_DAEMON || 'http://127.0.0.1:19886'
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------- L1 纯契约核 ---------- */
// JS 镜像 Rust 侧 parse_delete_local 的 wire 契约。
function parseDeleteLocal(raw) {
  if (raw == null) return false // 参数缺省 = false
  const s = String(raw).trim().toLowerCase()
  if (s === '1' || s === 'true') return true
  if (s === '0' || s === 'false') return false
  throw new Error('INVALID') // 空串和非法值都是 422
}

function selfTest() {
  ok('ST1 1/true 都开删除', parseDeleteLocal('1') === true && parseDeleteLocal('true') === true)
  ok('ST2 0/false/缺省都关', parseDeleteLocal('0') === false && parseDeleteLocal('false') === false && parseDeleteLocal(null) === false)
  ok('ST3 大小写/空白容忍', parseDeleteLocal(' TRUE ') === true && parseDeleteLocal(' 1 ') === true)
  ok('ST4 非法值与空串必红', (() => {
    try { parseDeleteLocal('2'); return false } catch (_) { /* expected */ }
    try { parseDeleteLocal(''); return false } catch (_) { return true }
  })())
  // 反向：裸 bool 只收 true/false，1 会抛（旧实现的 400 根因）。
  const legacy = (raw) => { if (raw === 'true') return true; if (raw === 'false' || raw == null) return false; throw new Error('400') }
  ok('ST5 装回裸 bool 收 1 必红', (() => { try { legacy('1'); return false } catch { return true } })())
}

/* ---------- L2/L3 静态与牙齿 ---------- */
function staticContract(src, api) {
  const struct = src.match(/pub struct DetachSourceReq\s*\{[\s\S]*?\n\}/)
  const body = struct ? struct[0] : ''
  const stringField = /pub\s+delete_local\s*:\s*Option\s*<\s*String\s*>/.test(body)
  const defaulted = /#\[serde\(\s*default/.test(body)
  const renamed = /rename\s*=\s*"deleteLocal"/.test(body)
  const hasParse = /fn\s+parse_delete_local\s*\(/.test(src)
  const handler = src.match(/pub async fn detach_episode_source[\s\S]*?\n\}/)
  const hb = handler ? handler[0] : ''
  const usesParse = /parse_delete_local\s*\(\s*&\s*req\.delete_local/.test(hb) ||
    /let\s+delete_local\s*=\s*parse_delete_local/.test(hb)
  const parseFn = src.match(/fn\s+parse_delete_local[\s\S]*?\n\}/)
  const pb = parseFn ? parseFn[0] : ''
  const invalid422 = /invalid[- ]deleteLocal|非法 deleteLocal/.test(pb) &&
    /StatusCode::UNPROCESSABLE_ENTITY/.test(pb)
  const refs422 = /item_episode_ref_count/.test(hb) && /StatusCode::UNPROCESSABLE_ENTITY/.test(hb) &&
    /still referenced by/.test(hb)
  const frontend = /deleteLocal=1/.test(api)
  return {
    stringField, defaulted, renamed, hasParse, usesParse, invalid422, refs422, frontend,
    ok: stringField && defaulted && renamed && hasParse && usesParse && invalid422 && refs422 && frontend,
  }
}

function staticGate() {
  const src = read('download-engine/crates/orig-media/src/routes.rs')
  const api = read('tauri-shell/src/api/media.ts')
  const c = staticContract(src, api)
  ok('S1 query 字段是 String（不再让 axum 裸 bool 400）', c.stringField && c.defaulted && c.renamed, JSON.stringify(c))
  ok('S2 存在 parse_delete_local 且 handler 调用', c.hasParse && c.usesParse)
  ok('S3 非法值 422 分支保留', c.invalid422)
  ok('S4 BUG-1087 refs>1 拒绝仍在', c.refs422)
  ok('S5 前端仍按契约发 deleteLocal=1', c.frontend)
  return { src, api }
}

function teethGate({ src, api }) {
  const m1 = src.replace('pub delete_local: Option<String>', 'pub delete_local: bool')
  ok('T1 字段退回裸 bool 必红', !staticContract(m1, api).ok)
  const m2 = src.replace(/let\s+delete_local\s*=\s*parse_delete_local\([\s\S]{0,120}?\)\?/, 'let delete_local = req.delete_local;')
  ok('T2 去掉 parse 调用必红', !staticContract(m2, api).ok)
  const m3 = src.replace(/StatusCode::UNPROCESSABLE_ENTITY,\s*\n\s*"invalid-delete-local"/, 'StatusCode::BAD_REQUEST, "invalid-delete-local"')
  ok('T3 非法值改回 400 必红', !staticContract(m3, api).ok)
  ok('T4 未突变源码复绿', staticContract(src, api).ok)
}

/* ---------- L4 真 daemon ---------- */
async function liveGate() {
  const url = `${DAEMON}/api/media/episodes/0/sources/0`
  for (const [q, label] of [['?deleteLocal=1', 'deleteLocal=1'], ['?deleteLocal=true', 'deleteLocal=true']]) {
    try {
      const r = await fetch(url + q, { method: 'DELETE', signal: AbortSignal.timeout(8000) })
      const text = await r.text()
      ok(`L4 ${label} 进入业务分支（422，不是 400）`, r.status === 422, `status=${r.status} body=${text.slice(0, 180)}`)
    } catch (e) {
      ok(`L4 ${label} 可达`, false, e.message)
    }
  }
  try {
    const r = await fetch(url + '?deleteLocal=2', { method: 'DELETE', signal: AbortSignal.timeout(8000) })
    const text = await r.text()
    ok('L5 非法值 2 回 422', r.status === 422, `status=${r.status} body=${text.slice(0, 180)}`)
  } catch (e) { ok('L5 非法值 2 可达', false, e.message) }
}

async function main() {
  if (SELF) { selfTest(); console.log(`RESULT ${pass}/${pass + fail}`); if (fail) process.exitCode = 1; return }
  const gates = staticGate()
  if (TEETH) { teethGate(gates); console.log(`RESULT ${pass}/${pass + fail}`); if (fail) process.exitCode = 1; return }
  if (!STATIC_ONLY) await liveGate()
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error('FATAL', e); process.exitCode = 1 })
