#!/usr/bin/env node
'use strict'
/**
 * BUG-1250 判据：OCR 运行时闭环（OR1–OR4，规格 feature-watermark-ocr-runtime.md）。
 *
 * 死结：宿主链完整（provides 拾取 / 候选落库 / UI 裁定），但仓库与 bin 里没有任何
 * 提供 watermark-detect 的插件 ⇒ 检测端点恒 503，用户体感「做了一半」。
 *
 * 契约：
 *  S1 installer 接受 tesseract id（URL 常量 + match 分支 + 功能性自检 + sha 预留）；
 *  S2 tessdata 子目录落位（chi_sim/eng traineddata 随包），未知 id 仍 error；
 *  S3 独立 service 插件 crate：provides=["watermark-detect"]、[service] base_url 回环、
 *     POST /watermark/detect、裁格后逐格 OCR（不整图直接送）；
 *  S4 插件响应含 ok=true + hits[].{frameIndex,text,bboxX,bboxY,bboxW,bboxH,confidence}，
 *     **零 verdict**（WM6/WM9 机器不判）；
 *  S5 宿主不按插件名分支（仍按 provides 找），daemon 不改 detector 选择逻辑；
 *  S6 随包注册：清单落插件目录且 enabled=true（安装后按 provides 现读）；
 *  S7 无插件时 503 code 稳定，UI 不写「无水印」。
 *
 * Run: node tauri-shell/verify/verify_bug1250_ocr_runtime.cjs [--static-only|--self-test|--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const exists = (p) => fs.existsSync(path.join(ROOT, p))

let pass = 0; let fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) } }

const PLUGIN = 'download-engine/crates/orig-watermark-detect'
const INSTALLER = 'download-engine/crates/orig-media/src/installer.rs'
const DAEMON_MAIN = 'download-engine/crates/orig-daemon/src/main.rs'
const MANIFEST = PLUGIN + '/plugin.toml'
const CARGO = PLUGIN + '/Cargo.toml'
const MAIN_RS = PLUGIN + '/src/main.rs'

/** 剥掉行/块注释与 #[cfg(test)] 测试模块，只看生产代码。 */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/#[\[]cfg\(test\)[\]][\s\S]*$/m, '')
}
/** 可注入源码的纯判定，便于反向变异与自测，不依赖文件是否存在。 */
function judge(src) {
  const { inst, manifest, plugin, dm, routes, zh } = src
  const plugCode = codeOnly(plugin)
  const s1 =
    /pub const TESSERACT_URL:\s*&str\s*=/.test(inst) &&
    /tessexe-win64|tesseract-ocr-w64-setup/.test(inst) &&
    /"tesseract"\s*=>/.test(inst) &&
    /ORIG_TESSERACT_SHA256/.test(inst) &&
    /fn verify_tool[\s\S]{0,1200}?tesseract/.test(inst) &&
    /id == "tesseract"[^\n]*--version/.test(inst)
  const s1b = /tesseract\\\\tesseract\.exe/.test(plugCode)
  const s2 =
    /TESSDATA_CHI_SIM_URL/.test(inst) &&
    /@tessdata\/chi_sim/.test(inst) &&
    /TESSDATA_ENG_URL/.test(inst) &&
    /@tessdata\/eng/.test(inst) &&
    /tessdata/.test(inst) &&
    /\{lang\}\.traineddata/.test(inst)
  const s3 =
    /provides\s*=\s*\[[^\]]*"watermark-detect"/.test(manifest) &&
    /\[service\]/.test(manifest) &&
    /base_url\s*=\s*"http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+"/.test(manifest) &&
    /kind\s*=\s*"service"/.test(manifest) &&
    /\/watermark\/detect/.test(plugCode) &&
    /(crop|tile|frame_index|frameIndex)/.test(plugCode)
  const s4 =
    /["\"]?ok["\"]?\s*:\s*true/.test(plugCode) &&
    /(frameIndex|frame_index)/.test(plugCode) &&
    /(bboxX|bbox_x)/.test(plugCode) &&
    !/\bverdict\b/.test(plugCode)
  const s5 =
    /\.provides\s*[\s\S]{0,160}?watermark-detect/.test(dm) &&
    !/manifest\.id\s*==\s*"watermark/.test(dm)
  const s6 =
    /enabled\s*=\s*true/.test(src.reg || '') &&
    /\[\[plugins\]\]/ .test(src.reg || '') &&
    /root\s*\/\s*"plugins"\s*\/\s*PLUGIN_ID/.test(src.reg || '') &&
    /target\s*\/\s*args\.exe\.name/.test(src.reg || '')
  const s7 =
    /watermark-ocr-engine-unavailable/.test(routes) &&
    /(未找到候选|unavailable|未自动检测)/.test(zh)
  return { s1, s1b, s2, s3, s4, s5, s6, s7,
    all: s1 && s1b && s2 && s3 && s4 && s5 && s6 && s7 }
}

function snapshot() {
  return {
    inst: read(INSTALLER),
    manifest: exists(MANIFEST) ? read(MANIFEST) : '',
    plugin: exists(MAIN_RS) ? read(MAIN_RS) : '',
    dm: read(DAEMON_MAIN),
    reg: exists('scripts/install-watermark-plugin.py')
      ? read('scripts/install-watermark-plugin.py') : '',
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    zh: read('tauri-shell/src/i18n/locales/zh-CN.json'),
  }
}

function staticGate() {
  const c = judge(snapshot())
  ok('S1 installer 接受 tesseract id + 功能性自检 + sha 位', c.s1)
  ok('S1b 插件解析 NSIS 嵌套安装路径', c.s1b)
  ok('S2 tessdata 子目录（chi_sim/eng）落位', c.s2)
  ok('S3 独立 service 插件：provides + 回环 base_url + 裁格', c.s3)
  ok('S4 响应 ok+hits 且零 verdict', c.s4)
  ok('S5 宿主按 provides 拾取不按插件名分支', c.s5)
  ok('S6 随包清单 enabled=true', c.s6)
  ok('S7 无插件 503 code 稳定且 UI 不写无水印', c.s7)
}

/** 纯函数自测：用夹具证明每条判据能被对应缺陷判红（牙齿自身有效）。 */
function selfTest() {
  const good = {
    inst: 'pub const TESSERACT_URL: &str = "https://x/tessexe-win64.zip";\n' +
      'pub const TESSDATA_CHI_SIM_URL: &str = "https://x/@tessdata/chi_sim/-/chi_sim.tgz";\n' +
      'pub const TESSDATA_ENG_URL: &str = "https://x/@tessdata/eng/-/eng.tgz";\n' +
      '"tesseract" => { tessdata join(format!("{lang}.traineddata")) }\n' +
      'ORIG_TESSERACT_SHA256\nfn verify_tool(..) { id == "tesseract" { "--version" } tesseract }',
    manifest: 'kind = "service"\nprovides = ["watermark-detect"]\n[service]\n' +
      'base_url = "http://127.0.0.1:19832"\nenabled = true',
    plugin: 'POST /watermark/detect "ok": true frameIndex bboxX crop(...) ' +
      'base.join("OrigHub\\\\bin\\\\tesseract\\\\tesseract.exe")',
    dm: 'e.manifest\n  .provides\n  .any(|p| p == "watermark-detect")',
    reg: '[[plugins]]\nenabled = true\nreturn root / "plugins" / PLUGIN_ID\nshutil.copy2(args.exe, target / args.exe.name)',
    routes: 'watermark-ocr-engine-unavailable',
    zh: '未自动检测',
  }
  ok('ST0 夹具基线全绿', judge(good).all, JSON.stringify(judge(good)))
  ok('ST1 去 tesseract 分支必红', !judge({ ...good, inst: good.inst.replace('"tesseract" =>', '"bad" =>') }).s1)
  ok('ST1b 去嵌套安装路径必红', !judge({ ...good, plugin: good.plugin.replace(/tesseract\\\\tesseract\.exe/, 'tesseract.exe') }).s1b)
  ok('ST2 去 provides 必红', !judge({ ...good, manifest: good.manifest.replace('watermark-detect', 'bad') }).s3)
  ok('ST2b 去 tessdata 落位必红', !judge({ ...good, inst: good.inst.replace('join(format!("{lang}.traineddata"))', '') }).s2)
  ok('ST3 响应写 verdict 必红', !judge({ ...good, plugin: good.plugin + ' verdict' }).s4)
  ok('ST4 宿主按 id 分支必红', !judge({ ...good, dm: 'manifest.id == "watermark-detect-plugin"' }).s5)
  ok('ST5 清单 disabled 必红', !judge({ ...good, reg: good.reg.replace('enabled = true', 'enabled = false') }).s6)
  ok('ST5b 插件目录漏 plugins 层必红', !judge({ ...good, reg: good.reg.replace('root / "plugins" / PLUGIN_ID', 'root / PLUGIN_ID') }).s6)
}

/** 反向变异：真实源码上改坏任一契约必须判红。 */
function teeth() {
  const base = snapshot()
  ok('T1 installer 去 tesseract 分支必红',
    !judge({ ...base, inst: base.inst.replace('"tesseract" =>', '"tessBAD" =>') }).s1)
  ok('T2 插件去 provides 必红',
    !judge({ ...base, manifest: base.manifest.replace(/provides = \[[^\]]*\]/, 'provides = ["wm-nope"]') }).s3)
  ok('T3 插件响应 ok=false 必红',
    !judge({ ...base, plugin: base.plugin.replace(/ok: true/, 'ok: false') }).s4)
  ok('T4 插件响应写 verdict 必红',
    !judge({ ...base, plugin: base.plugin.replace(/ok: true/, 'ok: true, verdict: 2') }).s4)
}

async function main() {
  if (process.argv.includes('--self-test')) selfTest()
  else if (process.argv.includes('--teeth')) teeth()
  else staticGate()
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exitCode = fail ? 1 : 0
}
void main().catch((e) => { console.error(e); process.exitCode = 1 })
