#!/usr/bin/env node
'use strict'
/**
 * BUG-1127（孤儿条目重归报 500）+ BUG-1128（日志可回溯）反向证伪。
 * 纯静态检查 + 牙齿变异：把修复点改回旧实现必须判红，证明判据不是摆设。
 * 不依赖 dev 栈。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

const mediaRs = read('download-engine/crates/orig-media/src/routes.rs')
const mediaTs = read('tauri-shell/src/api/media.ts')
const panelTs = read('tauri-shell/src/components/TgFilterPanel.tsx')
const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
const en = read('tauri-shell/src/i18n/locales/en-US.json')
const forensicDoc = read('docs/design/decisions/log-first-forensics-six-issues-2026-11-21.md')

// 截取 handler 函数体
const handler = mediaRs.slice(
  mediaRs.indexOf('pub async fn move_item_to_slot_handler'),
  mediaRs.indexOf('/// `POST /api/media/item/:itemId/move-to-slot` 的请求体'),
)

console.log('== 后端：业务错误分类 + code + 日志 ==')
check('B1 Misuse 孤儿条目映射为 409（非 500）',
  /StatusCode::CONFLICT/.test(handler) && /item-not-in-any-episode/.test(handler))
check('B2 稳定 code 随响应输出（with_code）',
  /with_code\(/.test(handler) && /code: Some\(/.test(mediaRs) &&
  /"code": code/.test(mediaRs))
check('B3 用户可读中文提示，不外抛 API misuse 原文',
  /尚未归入任何剧集分集/.test(handler) && !/ApiError::new\(StatusCode::INTERNAL_SERVER_ERROR, &e\.to_string\(\)\)/.test(handler))
check('B4 成功/失败/409 全分支落 daemon 日志',
  /\[move-to-slot\] 409/.test(handler) && /\[move-to-slot\] 500/.test(handler) && /\[move-to-slot\] 200/.test(handler))

console.log('== 前端：错误 code 传递 + trace + 友好文案 ==')
check('F1 request 把后端 code 附到 Error',
  /err\.code = apiCode/.test(mediaTs) && /body\.code/.test(mediaTs))
check('F2 moveItemToSlot 带 reqId 且 trace 请求/成功/失败',
  /mvslot-/.test(mediaTs) && /move-slot\.request/.test(mediaTs) &&
  /move-slot\.ok/.test(mediaTs) && /move-slot\.fail/.test(mediaTs))
check('F3 失败 trace 含 status/code/message（可检索）',
  /status: err\.status \?\? null, code: err\.code \?\? null/.test(mediaTs))
check('F4 confirmReingest 按 code 收敛为可操作提示',
  /err\?\.code === 'item-not-in-any-episode'/.test(panelTs) && /tg\.filterReingestOrphan/.test(panelTs))
check('F5 中英双语文案齐备',
  /"tg.filterReingestOrphan"/.test(zh) && /"tg.filterReingestOrphan"/.test(en))

console.log('== 取证档 + 调查 runbook ==')
check('D1 六点逐条取证台账存在',
  /## 讨论节点台账/.test(forensicDoc) && /§3 调查 runbook/.test(forensicDoc))
check('D2 先查日志再下结论的纪律落文档',
  /日志优先取证/.test(forensicDoc) && /后端问题第一从日志查/.test(forensicDoc))

console.log('== 牙齿变异（把修复改回旧实现必须判红）==')
const orphanWithCode = /with_code\([\s\S]{0,120}item-not-in-any-episode/
const brokenHandler = handler
  .replace(/return ApiError::with_code\(\s*StatusCode::CONFLICT,\s*"item-not-in-any-episode",\s*&msg,\s*\);/,
    'return ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "API misuse: item not in any episode");')
check('T1 后端改回 500 原文必判红',
  orphanWithCode.test(handler) && !orphanWithCode.test(brokenHandler))

const brokenPanel = panelTs
  .replace("if (err?.code === 'item-not-in-any-episode') {", 'if (false) {')
check('T2 前端删掉 code 识别必判红',
  /err\?\.code === 'item-not-in-any-episode'/.test(panelTs) &&
  !/err\?\.code === 'item-not-in-any-episode'/.test(brokenPanel))

const brokenTrace = mediaTs.replace(/await emit\('move-slot\.fail'[^)]*\)/, '')
check('T3 删掉失败 trace 必判红',
  /move-slot\.fail/.test(mediaTs) && !/move-slot\.fail/.test(brokenTrace))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
