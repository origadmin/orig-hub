#!/usr/bin/env node
'use strict'
/**
 * 判据（BL9）：入库前探测（orig-tg）与入库后检测（orig-daemon）必须共用同一个
 * 水印插件 provider；探测路径不得再回 `watermark-ocr-engine-unavailable`。
 *
 * 现场证据（2026-12-11 20:47 用户截图）：截图里 `黄豆魔改短剧` / `hddj42.com` /
 * `黄豆短剧` / `hddi48.com` 肉眼清晰，界面仍显示「OCR 未读出文字」。
 * 真 `POST /api/tg/monitor/probe` 返回：
 *   `watermark: {ocrOk:false, reason:"watermark-ocr-engine-unavailable", texts:[], verdict:0}`
 * 同一帧直连部署插件 `--ocr-file` 读出全部水印文字 ⇒ 不是引擎问题，是 provider
 * 只注入了 daemon、没注入 orig-tg。
 *
 * 判据（不随实现改写）：
 *   D1 orig-tg 的 AppState 装配必须 `.with_watermark_detector(...)`，不是 None。
 *   D2 provider 唯一实现在 orig-media::watermark_plugin，lib.rs 显式导出。
 *   D3 选插件只看 `provides` 含 `watermark-detect`，不得按插件名/id 分支。
 *   D4 daemon 也用同一个 provider，不留第二份私有实现。
 *   D5 探测 handler 从 `st.watermark_detector` 取能力，缺失时真报错不静默空候选。
 *   D6 注册表真源是 `<data_root>/plugins/plugins.toml`；数据根从 db_path 去掉 `tg/`。
 *   D7 回环服务基址校验存在（禁远程/路径/query/userinfo）。
 *
 * Run: node tauri-shell/verify/verify_probe_detector_wiring.cjs [--teeth]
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

const TG = read('download-engine/crates/orig-tg/src/main.rs')
const DAEMON = read('download-engine/crates/orig-daemon/src/main.rs')
const PROV = read('download-engine/crates/orig-media/src/watermark_plugin.rs')
const LIB = read('download-engine/crates/orig-media/src/lib.rs')
const ROUTES = read('download-engine/crates/orig-media/src/routes.rs')

const prod = (s) => s.split('#[cfg(test)]')[0]

function d1(tg) {
  const body = prod(tg)
  const i = body.indexOf('AppState::new(')
  if (i < 0) return false
  const seg = body.slice(i, i + 900)
  return /with_watermark_detector\s*\(/.test(seg)
    && /HttpPluginWatermarkDetector::new/.test(seg)
}

function d2(prov, lib) {
  return /pub\s+struct\s+HttpPluginWatermarkDetector/.test(prov)
    && /impl\s+WatermarkDetectProvider\s+for\s+HttpPluginWatermarkDetector/.test(prov)
    && /pub\s+mod\s+watermark_plugin\s*;/.test(lib)
}

function d3(prov) {
  const body = prod(prov)
  return /provides\.iter\(\)\.any\(\|p\|\s*p\s*==\s*"watermark-detect"\)/.test(body)
    && !/id\s*==\s*"watermark-detect"|entry\.id\s*==/.test(body)
}

function d4(daemon, prov) {
  const body = prod(daemon)
  return /HttpPluginWatermarkDetector::new\(\s*crate::state::tg_data_dir\(\),\s*\)/.test(body)
    && !/struct\s+PluginWatermarkDetector/.test(body)
    && /impl\s+WatermarkDetectProvider\s+for\s+HttpPluginWatermarkDetector/.test(prov)
}

function d5(routes) {
  // routes.rs 前部就有 #[cfg(test)] 模块，不能按它截断——探测 handler 在文件后段。
  const body = routes
  const i = body.indexOf('async fn probe_frames_watermark_mark')
  if (i < 0) return false
  const end = body.indexOf('\n/// 2026-12-11', i + 10)
  const seg = body.slice(i, end > 0 ? end : i + 5000)
  return /st\.watermark_detector\.as_ref\(\)/.test(seg)
    && /watermark-ocr-engine-unavailable/.test(seg)
    && /detector\.detect\(req\)/.test(seg)
}

function d6(prov) {
  const body = prod(prov)
  return /join\("plugins"\)\.join\("plugins\.toml"\)/.test(body)
    && /fn\s+data_root_from_db_path/.test(body)
    && /parent\.file_name\(\)\.map\(\|n\|\s*n\s*==\s*"tg"\)/.test(body)
}

function d7(prov) {
  return /pub\s+fn\s+validate_service_base_url/.test(prov)
    && /strip_prefix\("http:\/\/"\)/.test(prov)
    && /"127\.0\.0\.1"\s*\|\s*"localhost"\s*\|\s*"\[::1\]"/.test(prov)
}

ok('D1 orig-tg 探测路径注入水印 provider', d1(TG))
ok('D2 provider 唯一实现在 orig-media 且显式导出', d2(PROV, LIB))
ok('D3 按 provides 选插件，不按插件名分支', d3(PROV))
ok('D4 daemon 共用同一 provider，无第二份实现', d4(DAEMON, PROV))
ok('D5 探测取 st.watermark_detector，缺失真报错', d5(ROUTES))
ok('D6 注册表真源 + 数据根去 tg/ 纯函数', d6(PROV))
ok('D7 回环服务基址校验', d7(PROV))

if (process.argv.includes('--teeth')) {
  const noInject = TG.replace(/with_watermark_detector\s*\([\s\S]{0,220}?\)\s*,/m, '')
  ok('L3 牙齿：orig-tg 去掉注入 ⇒ D1 必红', noInject !== TG && !d1(noInject))

  const noneInject = TG.replace(/HttpPluginWatermarkDetector::new/, 'Option::None')
  ok('L3 牙齿：注入的不是 provider ⇒ D1 必红', noneInject !== TG && !d1(noneInject))

  const noExport = LIB.replace(/pub\s+mod\s+watermark_plugin\s*;/, '')
  ok('L3 牙齿：lib 不导出模块 ⇒ D2 必红', noExport !== LIB && !d2(PROV, noExport))

  const byName = PROV.replace(/provides\.iter\(\)\.any\(\|p\|\s*p\s*==\s*"watermark-detect"\)/, 'e.id == "watermark-detect"')
  ok('L3 牙齿：改成按插件名选 ⇒ D3 必红', byName !== PROV && !d3(byName))

  const privateAgain = DAEMON.replace(
    /orig_media::watermark_plugin::HttpPluginWatermarkDetector::new\(\s*crate::state::tg_data_dir\(\),\s*\)/,
    'PluginWatermarkDetector',
  ) + '\nstruct PluginWatermarkDetector;\n'
  ok('L3 牙齿：daemon 回到私有实现 ⇒ D4 必红', !d4(privateAgain, PROV))

  const silentEmpty = ROUTES.replace('watermark-ocr-engine-unavailable', 'watermark-ocr-engine-optional')
  ok('L3 牙齿：探测缺 provider 不报真错 ⇒ D5 必红', silentEmpty !== ROUTES && !d5(silentEmpty))

  const wrongRoot = PROV.replace(/join\("plugins"\)\.join\("plugins\.toml"\)/, 'join("other").join("plugins.toml")')
  ok('L3 牙齿：注册表换路径 ⇒ D6 必红', wrongRoot !== PROV && !d6(wrongRoot))

  const remoteOk = PROV.replace(/"127\.0\.0\.1"\s*\|\s*"localhost"\s*\|\s*"\[::1\]"/, '"0.0.0.0"')
  ok('L3 牙齿：放开非回环地址 ⇒ D7 必红', remoteOk !== PROV && !d7(remoteOk))
}

console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
