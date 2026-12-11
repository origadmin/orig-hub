#!/usr/bin/env node
'use strict'
/**
 * 判据：水印 OCR 必须支持「半透明浅灰水印叠在复杂暗背景」的亮色通行预处理。
 *
 * 用户截图 2026-12-11：画面有明显水印 `2048ai.vip` / `万部短剧，免费观看` /
 *   `观看完整视频` / `TG搜：@MXvip5`，界面却显示「本帧未识别出水印文字」。
 *
 * 真实实验（本地 tesseract 5 + chi_sim+eng，用户实际帧）：
 *   - 原图 / 灰度 / 对比度放大：只出垃圾碎片（叶 / 4831 / IV / \/*p）；
 *   - 亮色通行 = 灰度图减去高斯模糊背景，隔离叠加的亮色描边后：
 *     放大后 psm11 只回 `2048a!` 等碎片；**原生尺寸 r12 gain5 base100 + psm6**
 *     读出 `2048ai.vip` / `观看完整视频` / `maxyips`(@MXvip5)。
 *   结论：半透明亮水印必须在放大**之前**做局部亮色差分，再用单行块 psm6 OCR；
 *   单纯放大或在 4× 图上做差分都不够。
 *
 * 判据（不随实现改写）：
 *   P1 插件有 bright-pass 预处理函数：灰度 − 高斯模糊背景，保留亮于局部背景的笔画。
 *   P2 每格 OCR 跑两条路径：原放大图(psm11) + 原生亮色通行图(psm6)，两路 hits 合并。
 *   P3 高斯半径按原生格宽取比例（实测 1/107），有界且可用环境变量覆盖。
 *   P4 每路 TSV 自带 bbox 倍率：放大图=upsample，亮色通行图=1（原生未放大）。
 *   P5 正确文案：识别不出时不能武断说「未识别出水印文字」，要说「OCR 未读出（不代表无水印）」。
 *   P6 OCR 碎片过滤：纯符号词不得进 hits（否则 probe.texts 全是 ‖ / 「 / '_' 乱码标记）。
 *
 * 反向证伪（--teeth）：删 bright-pass / 只跑单路 / bbox 用错倍率 / 文案回退 ⇒ 必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_brightpass_preprocess.cjs [--teeth]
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
const PLUGIN = read('download-engine/crates/orig-watermark-detect/src/main.rs')
const ZH = read('tauri-shell/src/i18n/locales/zh-CN.json')
const EN = read('tauri-shell/src/i18n/locales/en-US.json')

// 判据谓词抽出来给常态与牙齿共用，避免牙齿只测「字符串变了」而没测需求。
// 注意：饱和减的合法写法包括 saturating_sub / `.max(0)` / map 闭包，不锁死某一种语法。
function p1(src) {
  const fn = (src.match(/fn\s+bright_pass[\s\S]{0,1200}/) || [''])[0]
  return /fn\s+bright_pass/.test(src)
    && /grayscale|luma|to_luma/.test(fn)
    && /blur/.test(fn)
    && /subtract|saturating_sub|map\(|\(\s*g\s*-\s*b\s*\)\s*\.max\(0\)/.test(fn)
}
function p1b(src) {
  return /0\.299/.test(src) && /0\.587/.test(src) && /0\.114/.test(src)
    && !/\blet\s+(?:mut\s+)?luma\s*=\s*tile\.to_luma8\(\)/.test(src)
}
function p4(src) {
  // 每路 TSV 自带倍率：放大图 ups、亮色通行图 1；parse_tsv 必须解引用该倍率，
  // 不能两路都套 upsample（亮色通行在原生尺寸做，bbox 会整体放大 4 倍错位）。
  const prod = src.split('#[cfg(test)]')[0]
  const calls = prod.split('\n').filter(l => /parse_tsv\(/.test(l) && !/fn\s+parse_tsv/.test(l))
  const paths = prod.match(/tsvs\.push\(\(t,\s*[^)]+\)\)/g) || []
  return calls.length >= 1
    && calls.every(l => /parse_tsv\(tsv,.*,\s*\*scale\)/.test(l))
    && paths.some(s => /tsvs\.push\(\(t,\s*upsample\)\)/.test(s))
    && paths.some(s => /tsvs\.push\(\(t,\s*1\)\)/.test(s))
    && !/tsvs\.push\(\(t,\s*upsample\s*\*\s*2\)\)/.test(src)
}

function check(src = PLUGIN, zh = ZH, en = EN) {
  // P1: bright-pass 函数存在（灰度减模糊背景，隔离亮笔画）
  ok('P1 有 bright-pass 亮色通行预处理函数', p1(src))
  // BT.601 是实测有效口径；image::to_luma8 的 BT.709 会把 2048ai.vip 读成 48:]?。
  ok('P1b 灰度换算显式 BT.601（不用 to_luma8 的 BT.709）', p1b(src))

  // P2: 每格跑两条 OCR 路径并合并
  ok('P2a 原放大图 OCR 路径仍在',
    /ocr_tile|parse_tsv/.test(src))
  ok('P2b 亮色通行图也送 OCR',
    /bright_pass[\s\S]{0,1000}(ocr_tile|tesseract|parse_tsv)|(?:ocr_tile|tesseract|parse_tsv)[\s\S]{0,1000}bright_pass/.test(src))
  ok('P2c 两路 hits 合并（extend 两次）',
    (src.match(/\.extend\(/g) || []).length >= 2)
  ok('P2d 亮色通行用实测有效的单行块 psm6（原图路径 psm11）',
    /BRIGHT_PASS_PSM:\s*u32\s*=\s*6/.test(src)
    && /ocr_tile\(&png,\s*11\)/.test(src)
    && /ocr_tile\(&png_bright,\s*BRIGHT_PASS_PSM\)/.test(src))

  // P3: 高斯半径有界 + 环境覆盖 + 按原生格宽取比例
  ok('P3a 高斯半径可由环境变量覆盖',
    /ORIG_WATERMARK_BRIGHTPASS_RADIUS|BRIGHTPASS_RADIUS/.test(src))
  ok('P3b 高斯半径有界（clamp）',
    /clamp\(/.test(src) && /radius/i.test(src))
  ok('P3c 默认半径按原生格宽比例（实测 1/107，非放大图 1/27）',
    /BRIGHT_PASS_WIDTH_RATIO:\s*f32\s*=\s*10[0-9](\.\d+)?/.test(src))

  // P4: 每路 TSV 自带倍率，亮色通行图不放大
  ok('P4 每路 bbox 倍率正确（upsample / 1）', p4(src))

  // P5: 文案不再武断「未识别出水印文字」
  ok('P5a 中文文案不含绝对化「未识别出水印文字」',
    !zh.includes('本帧未识别出水印文字') && /OCR\s*未读出|未读出/.test(zh))
  ok('P5b 英文文案标注不代表无水印',
    /not.{0,20}without|does not mean|not.{0,10}no watermark/i.test(en))

  // P6: 纯符号碎片不能进 hits。口径可以是「数个数 <2」也可以是「占比闸门」
  // （`plausible_text`），两者都满足「‖/「/标点碎片被挡掉」，不锁死某一种写法。
  const gate = /filter\(\|c\|\s*is_text_char\(\*c\)\)\.count\(\)\s*<\s*2/.test(src)
    || (/fn\s+plausible_text/.test(src) && /plausible_text\(/.test(src))
  ok('P6 只保留至少 2 个字母/数字/汉字的词，过滤 ‖/「/标点碎片',
    /fn\s+is_text_char/.test(src)
    && /is_ascii_alphanumeric/.test(src)
    && /4e00/.test(src)
    && gate)
}

check()
if (process.argv.includes('--teeth')) {
  const noFn = PLUGIN.replace(/fn\s+bright_pass[\s\S]{0,1200}/, '')
  ok('L3 牙齿：删 bright-pass ⇒ P1 必红',
    noFn !== PLUGIN && !p1(noFn))
  // 退回 to_luma8(BT.709) ⇒ P1b 必红（实测 2048ai.vip 退化为 48:]?）。
  const wrongLuma = PLUGIN.replace(/let mut luma = image::GrayImage::new\(w, h\);[\s\S]{0,260}?\}/, 'let luma = tile.to_luma8();')
  ok('L3 牙齿：灰度退回 BT.709 ⇒ P1b 必红',
    wrongLuma !== PLUGIN && !p1b(wrongLuma))
  // 减法改成加法后仍有 to_luma/blur，但不再隔离「亮于背景」的笔画 ⇒ P1 必红。
  const noSubtract = PLUGIN.replace(/\(\s*g\s*-\s*b\s*\)\s*\.max\(0\)/, '(g + b).max(0)')
  ok('L3 牙齿：亮差分改成加法 ⇒ P1 必红', noSubtract !== PLUGIN && !p1(noSubtract))
  // 亮色通行图若套用放大倍率，bbox 会整体错位 ⇒ P4 必红。
  const wrongScale = PLUGIN.replace('tsvs.push((t, 1))', 'tsvs.push((t, upsample))')
  ok('L3 牙齿：亮色通行图套用放大倍率 ⇒ P4 必红', wrongScale !== PLUGIN && !p4(wrongScale))
  // 亮色通行退回 psm11 ⇒ P2d 必红（实测只剩碎片）。
  const wrongPsm = PLUGIN.replace('BRIGHT_PASS_PSM: u32 = 6', 'BRIGHT_PASS_PSM: u32 = 11')
  ok('L3 牙齿：亮色通行退回 psm11 ⇒ P2d 必红',
    wrongPsm !== PLUGIN && !/BRIGHT_PASS_PSM:\s*u32\s*=\s*6/.test(wrongPsm))
  // 半径比例退回放大图口径 1/27 ⇒ P3c 必红。
  const wrongRatio = PLUGIN.replace('BRIGHT_PASS_WIDTH_RATIO: f32 = 107.0', 'BRIGHT_PASS_WIDTH_RATIO: f32 = 27.0')
  ok('L3 牙齿：半径退回放大图口径 ⇒ P3c 必红',
    wrongRatio !== PLUGIN && !/BRIGHT_PASS_WIDTH_RATIO:\s*f32\s*=\s*10[0-9]/.test(wrongRatio))
  const noEnv = PLUGIN.replace(/ORIG_WATERMARK_BRIGHTPASS_RADIUS/g, 'X')
  ok('L3 牙齿：删半径环境覆盖 ⇒ P3a 必红',
    noEnv !== PLUGIN && !/ORIG_WATERMARK_BRIGHTPASS_RADIUS/.test(noEnv))
  // 去掉碎片过滤 ⇒ P6 必红（纯符号重新变成水印证据）。定义与调用一起改名，
  // 才算真的没有这道闸门。
  const noFilter = PLUGIN.replace(/plausible_text/g, 'identity_pass')
  ok('L3 牙齿：删碎片过滤 ⇒ P6 必红',
    noFilter !== PLUGIN
    && !/plausible_text/.test(noFilter)
    && !/filter\(\|c\|\s*is_text_char\(\*c\)\)\.count\(\)\s*<\s*2/.test(noFilter))
  const oldZh = ZH.replace(/"tg.probeNoText":\s*"[^"]*"/, '"tg.probeNoText": "本帧未识别出水印文字"')
  ok('L3 牙齿：文案回退绝对化 ⇒ P5a 必红',
    oldZh !== ZH && /本帧未识别出水印文字/.test(oldZh) && !(/OCR\s*未读出|未读出/.test(oldZh)))
}
console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
