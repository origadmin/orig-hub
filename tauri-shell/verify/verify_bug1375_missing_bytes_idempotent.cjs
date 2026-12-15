#!/usr/bin/env node
/**
 * BUG-1375：摘除来源时本地字节已不存在（NotFound / os error 2）必须视为幂等成功。
 *
 * 判据（静态 + 反向变异）：
 *   B1 remove_file 错误分支区分 ErrorKind::NotFound
 *   B2 NotFound 不写 bytes_error、不弹 bytesError
 *   B3 非 NotFound 仍写 bytes_error 并 warn（真实 IO 错误如实上报）
 *   ST 装回「所有错误都报失败」旧实现必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const ROUTES = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs')
let pass = 0
const fails = []
const ok = (n, c, d) => { if (c) { pass++; console.log(`  PASS ${n}`) } else { fails.push(n); console.log(`  FAIL ${n}${d ? ' :: ' + d : ''}`) } }
function block(src) {
  const i = src.indexOf('pub(crate) async fn delete_media_item_core')
  if (i < 0) return ''
  return src.slice(i, i + 9000)
}
function judge(src) {
  const b = block(src)
  const nf = b.indexOf('if e.kind() != std::io::ErrorKind::NotFound')
  const errAt = b.indexOf('if let Err(e) = std::fs::remove_file')
  const assignAt = b.indexOf('bytes_error = Some(e.to_string())')
  return {
    b1: nf > errAt,
    b2: nf > errAt && assignAt > nf,
    b3: assignAt > nf && /tracing::warn!/.test(b.slice(nf, nf + 900)),
  }
}
function staticGates() {
  console.log('\n[S] 静态契约')
  const j = judge(fs.readFileSync(ROUTES, 'utf8'))
  ok('B1 区分 ErrorKind::NotFound', j.b1)
  ok('B2 NotFound 不写 bytesError', j.b2)
  ok('B3 真实 IO 错误仍写 bytesError 且 warn', j.b3)
}
function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const oldImpl = `
    if let Err(e) = std::fs::remove_file(&absolute) {
      bytes_removed = false;
      bytes_error = Some(e.to_string());
      tracing::warn!("failed: {e}");
    }`
  const newImpl = `
    if let Err(e) = std::fs::remove_file(&absolute) {
      if e.kind() != std::io::ErrorKind::NotFound {
        bytes_removed = false;
        bytes_error = Some(e.to_string());
        tracing::warn!("failed: {e}");
      }
    }`
  ok('ST0 新实现全绿', Object.values(judge('pub(crate) async fn delete_media_item_core() {' + newImpl)).every(Boolean))
  ok('ST1 旧实现（所有错误都报失败）必红',
    !judge('pub(crate) async fn delete_media_item_core() {' + oldImpl).b1
    && !judge('pub(crate) async fn delete_media_item_core() {' + oldImpl).b2)
}
function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
