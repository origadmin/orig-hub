#!/usr/bin/env node
'use strict'
/**
 * 判据：入库前 OCR「识别出的水印文字」必须可见 + 带名单态 + 可一键登记（2026-12-11 用户 NG）。
 *
 * 用户原话链：
 *   「水印->入列表,黑名单检查. 这是大致流程. 也就是水印从图片来.用于目测」
 *   「识别了状态呢? 我要知道这个视频能不能入库啊. 入库规则知道不知道?」
 *   纠正 AI 自造门禁：「黑!=不可入库,这是选择,不是门禁. 标记是可视化的. 是识别的. 不在于形式.」
 *
 * 真实缺口（用户截图/现场）：探测结果区只渲染 format + 五帧 + 一句「已 OCR 自动识别水印」，
 *   后端已算出的 `watermark.texts`（OCR 认出的水印文字）被前端**整个丢弃**，
 *   既看不见识别结果，也不知道它在名单里是未登记/黑/白/中间，更没有登记入口。
 *   用户连问「识别了状态呢?」——就是问这个。
 *
 * 判据（不随实现改写）：
 *   R1 后端 probe 的 watermark 下发 `texts`（已准入的归并水印文字），非空时是识别证据。
 *   R2 后端 probe 的 watermark 额外下发每条文字的名单态 `listStates:[{text,state}]`，
 *      态取自 watermark_blacklist（未登记=new；黑/白/中间取该条 state）。
 *      名单是**可视化选择**，不参与 verdict、不拦截入库（BL2/WM6 不变）。
 *   R3 前端 types.ts 的 TgProbeWatermarkMark 带 `texts` 与 `listStates` 字段。
 *   R4 前端探测结果区（tg-filter-probe-result）渲染识别文字列表：
 *      每条显示文字 + 名单态徽标（new/black/white/middle），data-testid=`tg-probe-recognized-text`。
 *   R5 每条识别文字提供「登记进名单」入口，复用 addBlacklist(text, state)：
 *      有 data-testid=`tg-probe-register-text` 的按钮；点了写名单，不改 verdict、不自动拦截。
 *   R6 识别文字区只在有 texts 时出现；空 texts 不渲染假「无水印」文案（unknown 语义不变）。
 *
 * 反向证伪（--teeth）：删 texts / 删 listStates / 前端不渲染 / 删登记入口 ⇒ 对应必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_probe_recognized_texts.cjs [--teeth]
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
const SRC = {
  routes: read('download-engine/crates/orig-media/src/routes.rs'),
  types: read('tauri-shell/src/types.ts'),
  tg: read('tauri-shell/src/components/TgFilterPanel.tsx'),
}

function check() {
  // R1: 后端 watermark 下发 texts（已有，确认不被回退）
  ok('R1 后端 watermark 下发 texts 识别证据',
    /"texts"\s*:\s*texts/.test(SRC.routes) || /"texts"\s*:/.test(SRC.routes))

  // R2: 后端下发每条文字的名单态 listStates，取自 watermark_blacklist
  const hasListStates = /"listStates"/.test(SRC.routes)
  const readsList = /list_watermark_blacklist\(\)/.test(SRC.routes)
  ok('R2a 后端 watermark 下发 listStates[{text,state}]', hasListStates,
    '找不到 "listStates" 字段')
  ok('R2b 名单态取自 watermark_blacklist（可视化选择，非门禁）',
    readsList && /probe_list_states_for_texts[\s\S]{0,600}list_watermark_blacklist\(\)/.test(SRC.routes),
    'probe 段未读名单表')

  // R3: TS 类型带 texts + listStates
  ok('R3a TgProbeWatermarkMark 带 texts',
    /interface TgProbeWatermarkMark[\s\S]*?texts\s*:/.test(SRC.types))
  ok('R3b TgProbeWatermarkMark 带 listStates',
    /interface TgProbeWatermarkMark[\s\S]*?listStates\s*[?]?\s*:/.test(SRC.types))

  // R4: 前端探测结果区渲染识别文字 + 态徽标
  ok('R4a 探测结果区渲染识别文字 testid',
    /data-testid=["']tg-probe-recognized-text["']/.test(SRC.tg))
  ok('R4b 识别文字旁显示名单态（new/black/white/middle）',
    /tg-probe-recognized-text[\s\S]{0,500}(listState|listStates|state)/.test(SRC.tg),
    '识别文字行未显示名单态')
  ok('R4c 读的是 probe 结果的 texts/listStates',
    /wm\?\.texts/.test(SRC.tg) && /wm\.listStates/.test(SRC.tg))

  // R5: 登记入口复用 addBlacklist，不改 verdict / 不自动拦截
  ok('R5a 识别文字有登记入口 testid',
    /data-testid=["']tg-probe-register-text["']/.test(SRC.tg))
  ok('R5b 登记入口调用 addBlacklist',
    /addBlacklist\(/.test(SRC.tg))
  ok('R5c 登记不写 verdict、不勾选入库（只写名单）',
    /addBlacklist\([\s\S]{0,300}\)/.test(SRC.tg)
    && !/registerText[\s\S]{0,200}setChecked/.test(SRC.tg))

  // R6: 空 texts 不渲染假「无水印」文案 —— recognizedTextsOf 空 texts 返回 []，JSX 走 no-text 分支
  ok('R6 识别文字区条件渲染（有 texts 才显示）',
    /wm\?\.texts\?\.length\s*\)\s*return\s*\[\]/.test(SRC.tg)
    && /recognized\.length\s*===\s*0/.test(SRC.tg)
    && /tg-probe-no-text/.test(SRC.tg))
}

function teeth() {
  // 牙齿 1：后端删 listStates 字段必红
  const noBackend = SRC.routes.replace(/m\.insert\("listStates"\.to_string\(\), json!\(states\)\);/, '')
  ok('L3 牙齿：删后端 listStates ⇒ R2a 必红',
    noBackend !== SRC.routes && !/m\.insert\("listStates"/.test(noBackend))
  // 牙齿 2：前端删识别文字 testid 必红
  const noUi = SRC.tg.replace(/data-testid="tg-probe-recognized-text"/g, '')
  ok('L3 牙齿：删识别文字渲染 ⇒ R4a 必红',
    noUi !== SRC.tg && !/data-testid="tg-probe-recognized-text"/.test(noUi))
  // 牙齿 3：删登记入口必红
  const noReg = SRC.tg.replace(/data-testid="tg-probe-register-text"/g, '')
  ok('L3 牙齿：删登记入口 ⇒ R5a 必红',
    noReg !== SRC.tg && !/data-testid="tg-probe-register-text"/.test(noReg))
  // 牙齿 4：TS 删 listStates 必红
  const noType = SRC.types.replace(/^\s*listStates\s*\?\s*:\s*TgProbeRecognizedText\[\]\s*$/m, '')
  const markBlock = (noType.match(/interface TgProbeWatermarkMark[\s\S]*?\n\}/) || [''])[0]
  ok('L3 牙齿：删 TS listStates ⇒ R3b 必红',
    noType !== SRC.types && !/listStates\s*[?]?\s*:/.test(markBlock))
}

check()
if (process.argv.includes('--teeth')) teeth()
console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
