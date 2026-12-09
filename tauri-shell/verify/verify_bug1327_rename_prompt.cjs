#!/usr/bin/env node
'use strict'
/**
 * BUG-1327 判据：新建下载任务时，目标文件已存在必须**提交前用户可见**，
 * 并给出「覆盖 / 自动改名」的显式选择，禁止静默改名后不告知。
 *
 * 静态 S1–S6 / 反向 T1–T6。判据锚在契约与用户可见分支，不随写法漂移。
 * Run: node tauri-shell/verify/verify_bug1327_rename_prompt.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '../..')
const ROUTES = path.join(REPO, 'download-engine/crates/orig-daemon/src/routes.rs')
const API = path.join(REPO, 'tauri-shell/src/api/daemon.ts')
const DIALOG = path.join(REPO, 'tauri-shell/src/domains/download/AddDownloadDialog.tsx')

const [routes, api, dialog] = [ROUTES, API, DIALOG].map((f) => fs.readFileSync(f, 'utf8'))

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

function fn(src, sig) {
  const s = src.indexOf(sig)
  if (s < 0) return ''
  const b = src.indexOf('{', s)
  let d = 0
  for (let i = b; i < src.length; i++) {
    if (src[i] === '{') d += 1
    if (src[i] === '}') { d -= 1; if (d === 0) return src.slice(s, i + 1) }
  }
  return ''
}

// S1：后端有 probe-path 端点处理函数 + 路由注册。
const s1 = (r) => /async fn probe_path\s*\(/.test(r) &&
  /\.route\("\/api\/downloads\/probe-path"/.test(r)
// S2：probe-path 复用与 add 同一套落点解析（resolve_output / resolve_output_classified）。
const s2 = (r) => {
  const body = fn(r, 'async fn probe_path')
  return /resolve_output(_classified)?\s*\(/.test(body)
}
// S3：probe-path 复用 next_free_path 给出改名建议，返回 exists / resolved / suggested。
const s3 = (r) => {
  const body = fn(r, 'async fn probe_path')
  return /next_free_path\s*\(/.test(body) &&
    /"exists"/.test(body) && /"suggested"/.test(body) && /"resolved"/.test(body)
}
// S4：前端 API 有 probeDownloadPath 函数。
const s4 = (a) => /export function probeDownloadPath\s*\(/.test(a) &&
  /\/api\/downloads\/probe-path/.test(a)
// S5：弹窗引入 probe 调用并存 probe 结果状态。
const s5 = (d) => /probeDownloadPath\s*\(/.test(d) &&
  /probeResult|pathProbe|setProbe/.test(d)
// S6：弹窗在目标存在且未覆盖时渲染可见提示，且提示含建议名。
const s6 = (d) => {
  const existsBranch = /probe[^\n]*exists|exists[^\n]*probe/i.test(d)
  const hint = /suggested|改名|rename|覆盖|overwrite/i.test(d)
  const testid = /data-testid="add-dialog-rename-hint"/.test(d)
  return existsBranch && hint && testid
}

check('S1 后端有 probe-path 端点并注册路由', s1(routes))
check('S2 probe-path 复用 add 的落点解析', s2(routes))
check('S3 probe-path 给出 exists/resolved/suggested 且复用 next_free_path', s3(routes))
check('S4 前端有 probeDownloadPath API', s4(api))
check('S5 弹窗调用 probe 并存结果', s5(dialog))
check('S6 弹窗目标存在时渲染改名/覆盖提示（可见）', s6(dialog))

if (process.argv.includes('--teeth')) {
  check('T1 去掉路由注册必红', s1(routes.replace('.route("/api/downloads/probe-path", axum::routing::post(probe_path))', '')) === false)
  check('T2 probe 不复用落点解析必红', s2(routes.replace(/resolve_output(_classified)?\s*\([^;]*;/, '')) === false)
  check('T3 probe 不返回建议名必红', s3(routes.replace('"suggested"', '"renamed"')) === false)
  check('T4 去掉前端 API 必红', s4(api.replace(/export function probeDownloadPath[\s\S]*?\n}\n/, '')) === false)
  check('T5 去掉弹窗 probe 调用必红', s5(dialog.replace(/probeDownloadPath\s*\([^;]*;?/g, '')) === false)
  check('T6 去掉可见提示必红', s6(dialog.replace('data-testid="add-dialog-rename-hint"', 'data-testid="add-dialog-hint-old"')) === false)
}

summary()
