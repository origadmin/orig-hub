#!/usr/bin/env node
'use strict'
/**
 * BUG-1250 黑名单标识判据（规格 docs/design/specs/feature-watermark-blacklist.md）。
 *
 * 黑名单 = 可编辑水印文字列表；OCR 候选读出时逐条比对、给「命中/未命中」标识；
 * 裁定权仍在人（命中不写 verdict、不自动标脏）。
 * 静态 S1–S8 / 反向 T1–T8。
 * Run: node tauri-shell/verify/verify_bug1250_watermark_blacklist.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const F = {
  schema: 'download-engine/crates/orig-media/src/schema.rs',
  routes: 'download-engine/crates/orig-media/src/routes.rs',
  daemon: 'download-engine/crates/orig-daemon/src/routes.rs',
  api: 'tauri-shell/src/api/media.ts',
  item: 'tauri-shell/src/components/media/ItemEditDialog.tsx',
  settings: 'tauri-shell/src/components/SettingsPanel.tsx',
}
const src = {}
for (const [k, rel] of Object.entries(F)) {
  const p = path.join(ROOT, rel)
  src[k] = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// S1：独立黑名单表（不与 media_mark / media_tag 共享）。
const s1 = (s) => /CREATE TABLE IF NOT EXISTS watermark_blacklist/.test(s)
// S2：三端点在 engine 注册（GET list / POST create / DELETE）。
const s2 = (s) => /\/api\/media\/watermark-blacklist/.test(s) && /fn\s+\w*blacklist\w*/.test(s)
// S3：daemon 侧把黑名单路由挂进 router。
const s3 = (s) => /watermark[-_]blacklist/.test(s)
// S4：候选 view 新增 blacklisted / matchedText 字段。
const s4 = (s) => /pub\s+blacklisted\s*:\s*bool/.test(s) && /matched_text|matchedText/.test(s)
// S5：命中是查询时实时派生（候选读取处引用 blacklist 表），不是落库列。
const s5 = (s) => /watermark_blacklist/.test(s) && /blacklisted/.test(s)
// S6：候选面板显示命中标识（testid 锚点）。
const s6 = (s) => /watermark-candidate-blacklist-hit/.test(s)
// S7：前端 API 暴露黑名单端点。
const s7 = (s) => /watermark-blacklist/.test(s) && /listBlacklist|addBlacklist|deleteBlacklist|fetchBlacklist/.test(s)
// S8：命中只做标识——候选查询函数体内不得把 verdict 写成脏(2)/不得自动标脏。
const candidateBody = (s) => {
  const i = s.indexOf('pub async fn media_watermark_candidates')
  if (i < 0) return ''
  const seg = s.slice(i)
  const end = seg.indexOf('\npub async fn ', 10)
  return end < 0 ? seg.slice(0, 2500) : seg.slice(0, end)
}
const s8 = (s) => !/(verdict\s*=\s*2|WATERMARK_VERDICT_DIRTY|markDirty)/.test(candidateBody(s))

check('S1 独立 watermark_blacklist 表', s1(src.schema))
check('S2 engine 三端点', s2(src.routes))
check('S3 daemon 注册黑名单路由', s3(src.daemon))
check('S4 候选 view 带 blacklisted/matchedText', s4(src.routes))
check('S5 命中实时派生（候选读引用黑名单表）', s5(src.routes))
check('S6 候选面板显示命中徽标', s6(src.item))
check('S7 前端 API 暴露黑名单端点', s7(src.api))
check('S8 命中不写 verdict（裁定权在人）', s8(src.routes))

if (process.argv.includes('--teeth')) {
  check('T1 删表必红', s1(src.schema.replace('CREATE TABLE IF NOT EXISTS watermark_blacklist', 'CREATE TABLE IF NOT EXISTS watermark_mark')) === false)
  check('T2 删端点必红', s2(src.routes.replace(/\/api\/media\/watermark-blacklist/g, '/api/media/old')) === false)
  check('T3 删 daemon 注册必红', s3(src.daemon.replace(/watermark[-_]blacklist/g, 'oldpath')) === false)
  check('T4 删 blacklisted 字段必红', s4(src.routes.replace('pub blacklisted: bool', 'pub ignored: bool')) === false)
  check('T5 命中不派生（改写死 false）必红', s5(src.routes.replace(/watermark_blacklist/g, 'nothing_here')) === false)
  check('T6 删命中徽标必红', s6(src.item.replace('watermark-candidate-blacklist-hit', 'old-badge')) === false)
  check('T7 删前端 API 必红', s7(src.api.replace(/watermark-blacklist/g, 'old-api')) === false)
  check('T8 命中写 verdict 必红', s8(src.routes.replace(
    'pub async fn media_watermark_candidates',
    'pub async fn media_watermark_candidates_MUT\n// verdict = 2; markDirty auto on blacklist hit\npub async fn media_watermark_candidates',
  )) === false)
}

summary()
