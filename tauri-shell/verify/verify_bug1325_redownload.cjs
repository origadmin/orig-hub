#!/usr/bin/env node
'use strict'
/**
 * BUG-1325 判据：已完成 / 损坏文件可「重新下载」（作废旧字节 + 清身份票 + 从头重下）。
 *
 * 与「重试」正交：retry 复活同一任务并靠长度/身份票续传；redownload 显式丢弃旧字节，
 * 禁止在损坏文件上续传（BUG-1323 身份票机制不能被 retry 之外的新动作绕过）。
 *
 * 静态 S1–S7 / 反向 T1–T7。判据锚在语义契约，不随实现写法漂移。
 * Run: node tauri-shell/verify/verify_bug1325_redownload.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '../..')
const ACTIVITY = path.join(REPO, 'download-engine/crates/orig-daemon/src/activity.rs')
const ROUTES = path.join(REPO, 'download-engine/crates/orig-daemon/src/routes.rs')
const API = path.join(REPO, 'tauri-shell/src/api/daemon.ts')
const STORE = path.join(REPO, 'tauri-shell/src/store/useStore.ts')
const ITEM = path.join(REPO, 'tauri-shell/src/domains/download/DownloadItem.tsx')
const ENGINE = path.join(REPO, 'download-engine/crates/orig-core/src/engine.rs')

// 判据锚在具体声明/代码行（pub enum / async fn / vec![...]），不受注释影响；
// 不做 strip —— 块注释的跨行非贪婪匹配会误吞大段源码（曾导致假红）。
const [activity, routes, api, store, item, engine] = [ACTIVITY, ROUTES, API, STORE, ITEM, ENGINE]
  .map((f) => fs.readFileSync(f, 'utf8'))

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// 取 actions_for 里 Download 分支（到 Cache 分支前），不依赖注释锚点。
function actionsForDownload(src) {
  const d = src.indexOf('TaskKind::Download => match status')
  const c = src.indexOf('TaskKind::Cache => match status')
  return d >= 0 && c > d ? src.slice(d, c) : ''
}

// S1：Action 枚举有 Redownload。
const s1 = (a) => /pub enum Action[\s\S]*?Redownload/.test(a)
// S2：action_word 映射 redownload。
const s2 = (a) => /Action::Redownload\s*=>\s*"redownload"/.test(a)
// S3：completed 行下发 redownload 动词。
const s3 = (a) => {
  const dl = actionsForDownload(a)
  const m = dl.match(/"completed"[^=]*=>\s*vec!\[([^\]]*)\]/)
  return !!m && /Redownload/.test(m[1])
}
// S4：后端有 redownload 端点处理函数并注册到路由（锚 .route 注册行，不受文档注释里的路径串干扰）。
const s4 = (r) => /async fn redownload_one\s*\(/.test(r) &&
  /\.route\("\/api\/downloads\/:id\/redownload"/.test(r)
// S5：重下路径删旧字节（remove_file(output)）+ 调 core 公开的清票函数（单一真源，
// 路径规则不在此重复）+ 重建任务。清票可由 clear_resume_ticket 调用表达。
const s5 = (r) => {
  const start = r.indexOf('async fn redownload_one')
  const end = r.indexOf('\nasync fn ', start + 10)
  const body = start >= 0 && end > start ? r.slice(start, end) : ''
  return /remove_file\([^)]*output/.test(body) &&
    /clear_resume_ticket\s*\(/.test(body) &&
    /requeue\(/.test(body)
}
// S5b：core 暴露清票函数，路径规则仍只在 core 一处。
const s5b = (e) => /pub async fn clear_resume_ticket\s*\(/.test(e) &&
  /resume_ticket_path\(/.test(e)
// S6：前端 API 与 store 有 redownload 通道。
const s6 = (apiSrc, storeSrc) =>
  /export function redownloadDownload\s*\(/.test(apiSrc) &&
  /redownload:\s*async\s*\(id\)/.test(storeSrc) &&
  /apiRedownloadDownload/.test(storeSrc)
// S7：completed 行渲染重下按钮（can('redownload')，testid 稳定）。
const s7 = (it) => /can\('redownload'\)/.test(it) &&
  /download-redownload/.test(it) &&
  /item\.status === 'completed'/.test(it)

check('S1 Action 枚举含 Redownload', s1(activity))
check('S2 action_word 映射 redownload', s2(activity))
check('S3 completed 行下发 redownload 动词', s3(activity))
check('S4 后端有 redownload 端点', s4(routes))
check('S5 重下删旧字节 + 清身份票 + 重建任务', s5(routes))
check('S5b core 暴露清票函数（路径规则单一真源）', s5b(engine))
check('S6 前端 API + store 有 redownload 通道', s6(api, store))
check('S7 completed 行渲染重下按钮', s7(item))

if (process.argv.includes('--teeth')) {
  check('T1 去掉 completed 的 Redownload 动词必红',
    s3(activity.replace('"completed" => vec![Action::Redownload]', '"completed" => vec![]')) === false)
  check('T2 去掉后端端点注册必红',
    s4(routes.replace('.route("/api/downloads/:id/redownload", axum::routing::post(redownload_one))', '')) === false)
  check('T3 重下不清身份票必红', s5(routes.replace(/clear_resume_ticket\s*\([^)]*\)/, '')) === false)
  check('T4 重下不删旧字节必红', s5(routes.replace(/remove_file\([^)]*output\)/, 'true')) === false)
  check('T5 去掉前端 API 必红', s6(api.replace(/export function redownloadDownload[\s\S]*?\n}\n/, ''), store) === false)
  check('T6 去掉 store 通道必红', s6(api, store.replace(/redownload:\s*async\s*\(id\)\s*=>\s*\{[\s\S]*?\n\s*\},\n/, '')) === false)
  check('T7 去掉 completed 重下按钮必红', s7(item.replace(/can\('redownload'\)/, "can('__none__')")) === false)
}

summary()
