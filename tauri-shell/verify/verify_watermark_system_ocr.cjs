#!/usr/bin/env node
'use strict'
/**
 * 判据：水印 OCR 必须用「系统 OCR（Windows.Media.Ocr）」作主后端，tesseract 只做兜底。
 *
 * 背景（2026-12-11 用户 NG）：
 *   截图里水印 `黄豆短剧` / `hddj41.com` 肉眼一眼可见，界面却报「OCR 未读出文字」。
 *   实测 tesseract 在这类 720p 半透明中文水印上是**硬上限**：灰度 / BT.601 /
 *   亮色通行 r2–r40 / 暗描边 / Otsu / 自适应阈值 / 单通道与通道差 / 颜色距离掩膜 /
 *   3–8 倍放大 / psm 6/7/11 共 20 余种组合全部只回碎片。
 *
 * 实测证据（同一张真实 720p 探测帧 orig-probe-4332-50.jpg，1280×720）：
 *   - tesseract：`蓄{` / `\‘U` / `手` 等碎片，读不出水印；
 *   - Windows.Media.Ocr：`野 《 剧` + `yeguodj.com` + 整行字幕，水印文字与域名都出。
 *   真实 5 帧雪碧图端到端：第 1/2/3/4 帧稳定给出 `野 果 短 剧` / `yeguodj.com`。
 *   系统 OCR 的语言包随系统（本机 `%SystemRoot%\OCR\zh-cn` 存在），零额外下载。
 *
 * 判据（不随实现改写）：
 *   W1 存在系统 OCR 后端模块，且真的调 `Windows.Media.Ocr`（不是自己又写一套阈值）。
 *   W2 主路径顺序：系统 OCR 先跑；tesseract 两路只在**系统 OCR 不可用**时兜底
 *      （可用即不跑——同格 tesseract 只产汉字密集的噪声，过得了占比闸门却不是水印）。
 *   W3 输出是**行级**（系统 OCR 对中文逐字成词，按词过滤会把中文水印整条丢掉）。
 *   W4 中文逐字空格必须压掉（`野 果 短 剧` → `野果短剧`），否则永远匹配不上名单。
 *   W5 送识别用**原生格尺寸**，不做放大（实测放大后 2278×978 回 0 行）。
 *   W6 无语言包 / 非 Windows 时优雅降级：能力探测缓存 + 非 Windows 空实现，不 panic。
 *
 * 反向证伪（--teeth）：拆掉系统 OCR / 反过来让 tesseract 优先 / 按词不按行 /
 *   不压中文空格 / 先放大再识别 / 去掉降级桩 ⇒ 对应判据必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_system_ocr.cjs [--teeth]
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

const MAIN = read('download-engine/crates/orig-watermark-detect/src/main.rs')
const WIN = read('download-engine/crates/orig-watermark-detect/src/winocr.rs')
const TOML = read('download-engine/crates/orig-watermark-detect/Cargo.toml')

// 生产段：排除 #[cfg(test)] 之后的单测代码，避免单测字符串冒充实现。
const prod = (src) => src.split('#[cfg(test)]')[0]

function w1(main, win, toml) {
  return /mod\s+winocr/.test(main)
    && /windows::Media::Ocr::OcrEngine/.test(win)
    && /RecognizeAsync/.test(win)
    && /Media_Ocr/.test(toml)
}

function w2(main) {
  const body = prod(main)
  // 只看 detect 主流程：`ocr_tile(` 的定义在文件前部，不能拿定义位置当调用位置。
  const iWin = body.indexOf('winocr::ocr_rgb')
  const iTess = body.indexOf('ocr_tile(&png')
  // 系统 OCR 必须出现，且调用位置在 tesseract 调用之前；tesseract 只在
  // **系统 OCR 不可用**时兜底（`if !winocr::available()`），不是「无结果就退回」。
  return iWin > 0 && iTess > iWin
    && /if\s*!\s*winocr::available\(\)\s*\{/.test(body)
}

function w3(win) {
  // 行级：遍历 Lines()，并取 line.Text()；不能只遍历 Words() 当输出。
  return /\.Lines\(\)/.test(win) && /line\.Text\(\)|\.Text\(\)/.test(win)
    && /struct\s+WinLine/.test(win)
}

function w4(main) {
  return /fn\s+squeeze_cjk_spaces/.test(main)
    && /squeeze_cjk_spaces\(&ln\.text\)|squeeze_cjk_spaces\(/.test(prod(main))
}

function w5(main) {
  const body = prod(main)
  // 系统 OCR 走原生裁切：crop_imm(&img, x, y, w, h) —— 不带 upsample 倍率。
  return /crop_imm\(&img,\s*x,\s*y,\s*w,\s*h\)/.test(body)
    && !/crop_imm\(&img,\s*x[^)]*upsample/.test(body)
}

function w6(main, toml) {
  return /OnceLock/.test(read('download-engine/crates/orig-watermark-detect/src/winocr.rs'))
    && /#\[cfg\(not\(windows\)\)\]\s*\nmod\s+winocr/.test(main)
    && /cfg\(windows\)/.test(toml)
}

ok('W1 系统 OCR 后端存在且真调 Windows.Media.Ocr', w1(MAIN, WIN, TOML))
ok('W2 系统 OCR 先跑，tesseract 仅在其无结果时兜底', w2(MAIN))
ok('W3 输出按行聚合（不按词，中文逐字会丢整条）', w3(WIN))
ok('W4 中文逐字空格被压掉', w4(MAIN))
ok('W5 系统 OCR 用原生格尺寸，不先放大', w5(MAIN))
ok('W6 无语言包/非 Windows 优雅降级', w6(MAIN, TOML))

if (process.argv.includes('--teeth')) {
  // 反向证伪：每条都改坏一个必需件，对应判据必须变红。
  const noWin = MAIN.replace(/mod\s+winocr/g, 'mod gone')
  ok('L3 牙齿：删 winocr 模块（含降级桩）⇒ W1 必红', noWin !== MAIN && !w1(noWin, WIN, TOML))

  const noEngine = WIN.replace(/windows::Media::Ocr::OcrEngine/g, 'SomeEngine')
  ok('L3 牙齿：后端不调 Windows.Media.Ocr ⇒ W1 必红',
    noEngine !== WIN && !w1(MAIN, noEngine, TOML))

  const noOcrFeature = TOML.replace(/Media_Ocr/, 'X')
  ok('L3 牙齿：Cargo 缺 Media_Ocr feature ⇒ W1 必红',
    noOcrFeature !== TOML && !w1(MAIN, WIN, noOcrFeature))

  // 让 tesseract 先跑：把 win 调用挪到 ocr_tile 之后 ⇒ W2 必红。
  const tessFirst = MAIN.replace(
    /if\s*!\s*winocr::available\(\)\s*\{/,
    'if true {',
  )
  ok('L3 牙齿：去掉「系统 OCR 不可用才兜底」守卫 ⇒ W2 必红',
    tessFirst !== MAIN && !w2(tessFirst))

  const wordsOnly = WIN.replace(/\.Lines\(\)/g, '.Words()')
  ok('L3 牙齿：只遍历 Words 不遍历 Lines ⇒ W3 必红',
    wordsOnly !== WIN && !w3(wordsOnly))

  // 定义与调用一起改名，才算真的「没有压缩这一步」。
  const noSqueeze = MAIN.replace(/squeeze_cjk_spaces/g, 'identity_pass')
  ok('L3 牙齿：删中文空格压缩 ⇒ W4 必红', noSqueeze !== MAIN && !w4(noSqueeze))

  const upscaled = MAIN.replace(
    /crop_imm\(&img,\s*x,\s*y,\s*w,\s*h\)/,
    'crop_imm(&img, x, y, w * upsample, h * upsample)',
  )
  ok('L3 牙齿：系统 OCR 先放大 ⇒ W5 必红', upscaled !== MAIN && !w5(upscaled))

  const noCfg = MAIN.replace(/#\[cfg\(not\(windows\)\)\]\s*\nmod\s+winocr/, 'mod winocr_stub')
  ok('L3 牙齿：去掉非 Windows 降级桩 ⇒ W6 必红', noCfg !== MAIN && !w6(noCfg))
}

console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
