#!/usr/bin/env node
'use strict'
/**
 * 判据：水印 OCR 主后端必须是 PP-OCRv5（PaddleOCR）且输入分辨率满足中文识别门槛。
 *
 * 背景（2026-12-11 用户 NG + BL8 实测）：
 *   截图里水印 `黄豆短剧` / `hddj41.com` 肉眼一眼可见，界面却报「OCR 未读出文字」。
 *   同一批真实帧上三引擎对比：tesseract 20 余种预处理全回碎片；Windows.Media.Ocr
 *   给 `》野《剧` / `hddi41 工 0 m`（缺字）；PP-OCRv5 给 `野果短剧` 0.98 /
 *   `黄豆魔改短剧` + `hddj30.com`。
 *
 * 分辨率门槛（同一帧 1920×1080 逐级下采样，ffmpeg q4 真产物）：
 *   1920 / 960 / 768 → `黄豆魔改短剧` 原文；640 → `黄豆廣改短剧`；
 *   512 → `黄豆改短剧`；384（旧雪碧图格）→ `简豆隔改短期`。
 *   rec 输入高固定 48px，字高只有 ~12px 时等于凭空造细节 ⇒ 引擎再强也没用。
 *
 * 判据（不随实现改写）：
 *   P1 主后端是 PP-OCRv5：进程内 det→行框→rec→CTC，真加载 det/rec/dict 三件模型。
 *   P2 系统 OCR 后端已移除（用户裁定「Paddle 好就移除系统的」），Cargo 无 Media_Ocr。
 *   P3 det 用连通域取行、rec 走 CTC 贪心解码 + 字典，不是词级系统 OCR。
 *   P4 中文逐字空格必须压掉，拉丁词间空格保留。
 *   P5 送 OCR 前按整数倍把小格放大到短边 ≥ 640（有界，且短边够大时不放大）。
 *   P6 放大后 bbox 必须除以倍率还原成格内坐标，否则界面框位错。
 *   P7 模型不可用时才回 tesseract；两者都没有必须真报错，不静默空候选。
 *   P8 雪碧图默认 tile_long = 768（768 是允许档位中满足 OCR 的最小档）。
 *   P9 det/rec/dict 三个模型文件随仓库落盘，运行时不需要外部下载或 DLL。
 *
 * 反向证伪（--teeth）：每条改坏一个必需件，对应判据必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_ppocr_engine.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const DIR = 'download-engine/crates/orig-watermark-detect/src/'
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const MAIN = read(DIR + 'main.rs')
const PPOCR = read(DIR + 'ppocr.rs')
const TOML = read('download-engine/crates/orig-watermark-detect/Cargo.toml')
const ROUTES = read('download-engine/crates/orig-media/src/routes.rs')
const MODEL_DIR = 'download-engine/models/ppocr/'

// 生产段：排除 #[cfg(test)] 之后的单测代码，避免单测字符串冒充实现。
const prod = (src) => src.split('#[cfg(test)]')[0]

function p1(main, pp, toml) {
  return /mod\s+ppocr/.test(main)
    && /mod\s+ppocr/.test(prod(main))
    && /ort::session::Session/.test(pp)
    && /commit_from_file/.test(pp)
    && /ch_PP-OCRv5_det_mobile\.onnx/.test(pp)
    && /ch_PP-OCRv5_rec_mobile\.onnx/.test(pp)
    && /ort\s*=/.test(toml)
}

function p2(main, toml) {
  return !fs.existsSync(path.join(ROOT, DIR + 'winocr.rs'))
    && !/mod\s+winocr/.test(main)
    && !/windows::Media::Ocr|Media_Ocr/.test(toml)
}

function p3(pp) {
  return /fn\s+ocr_rgb/.test(pp)
    && /struct\s+PpLine/.test(pp)
    && /dict/.test(pp)
    && /CTC|ctc/.test(pp)
    && /VecDeque/.test(pp) // 连通域洪泛，不是系统 OCR 的 Words() 遍历
}

function p4(main) {
  return /fn\s+squeeze_cjk_spaces/.test(main)
    && /squeeze_cjk_spaces\(&ln\.text\)/.test(prod(main))
}

function p5(main) {
  const body = prod(main)
  return /fn\s+ppocr_tile_scale/.test(body)
    && /PPOCR_MIN_SHORT_SIDE/.test(body)
    && /ppocr_tile_scale\(w,\s*h\)/.test(body)
    && /image::imageops::resize/.test(body)
    && /while\s+short\s*\*\s*s\s*<\s*PPOCR_MIN_SHORT_SIDE/.test(body)
}

function p6(main) {
  const body = prod(main)
  return /f64::from\(ln\.x\)\s*\/\s*inv/.test(body)
    && /f64::from\(ln\.y\)\s*\/\s*inv/.test(body)
    && /f64::from\(ln\.w\)\s*\/\s*inv/.test(body)
    && /f64::from\(ln\.h\)\s*\/\s*inv/.test(body)
}

function p7(main, pp) {
  const body = prod(main)
  const iGuard = body.indexOf('if !ppocr::available()')
  const iErr = body.indexOf('tesseract not installed')
  // 「tesseract 未安装」这条错误必须在降级守卫**之后**：PP-OCRv5 可用时不该依赖它。
  return /if\s*ppocr::available\(\)/.test(body)
    && iGuard > 0
    && iErr > iGuard
    && /OnceLock/.test(pp)
    && /no OCR engine/.test(body)
}

function p8(routes) {
  return /tile_long:\s*768,/.test(routes)
    && /default tile long edge must be 768/.test(routes)
}

function p9() {
  return ['ch_PP-OCRv5_det_mobile.onnx', 'ch_PP-OCRv5_rec_mobile.onnx', 'ppocrv5_dict.txt']
    .every((f) => fs.existsSync(path.join(ROOT, MODEL_DIR + f)))
}

ok('P1 主后端 PP-OCRv5：det→行框→rec→CTC，真加载三件模型', p1(MAIN, PPOCR, TOML))
ok('P2 系统 OCR 已移除（用户裁定），Cargo 无 Media_Ocr', p2(MAIN, TOML))
ok('P3 det 连通域取行 + rec CTC 解码 + 字典', p3(PPOCR))
ok('P4 中文空格压缩、拉丁词间空格保留', p4(MAIN))
ok('P5 小格按整数倍放大到短边 ≥ 640（有界）', p5(MAIN))
ok('P6 bbox 除以放大倍率还原格内坐标', p6(MAIN))
ok('P7 模型不可用才回 tesseract；两者皆无真报错', p7(MAIN, PPOCR))
ok('P8 雪碧图默认 tile_long = 768（OCR 分辨率门槛）', p8(ROUTES))
ok('P9 det/rec/dict 三件模型随仓库落盘', p9())

if (process.argv.includes('--teeth')) {
  // 每条都改坏一个必需件，对应判据必须变红。
  const noPp = MAIN.replace(/mod\s+ppocr/g, 'mod gone')
  ok('L3 牙齿：删 ppocr 模块 ⇒ P1 必红', noPp !== MAIN && !p1(noPp, PPOCR, TOML))

  const noOrt = TOML.replace(/ort\s*=/, 'ort_x =')
  ok('L3 牙齿：Cargo 去掉 ort 依赖 ⇒ P1 必红', noOrt !== TOML && !p1(MAIN, PPOCR, noOrt))

  const withWin = MAIN + '\nmod winocr;\n'
  ok('L3 牙齿：把系统 OCR 后端加回来 ⇒ P2 必红', !p2(withWin, TOML))

  const noDict = PPOCR.replace(/dict/g, 'lexicon')
  ok('L3 牙齿：去掉 CTC 字典 ⇒ P3 必红', noDict !== PPOCR && !p3(noDict))

  // 定义与调用一起改名，才算真的「没有压缩这一步」。
  const noSqueeze = MAIN.replace(/squeeze_cjk_spaces/g, 'identity_pass')
  ok('L3 牙齿：删中文空格压缩 ⇒ P4 必红', noSqueeze !== MAIN && !p4(noSqueeze))

  const noScale = MAIN.replace(/ppocr_tile_scale\(w,\s*h\)/, '1')
  ok('L3 牙齿：不按格尺寸放大 ⇒ P5 必红', noScale !== MAIN && !p5(noScale))

  const noUnscale = MAIN.replace(/f64::from\(ln\.x\)\s*\/\s*inv/g, 'f64::from(ln.x)')
  ok('L3 牙齿：bbox 不还原倍率 ⇒ P6 必红', noUnscale !== MAIN && !p6(noUnscale))

  const noGuard = MAIN.replace(/if\s*!\s*ppocr::available\(\)/, 'if false')
  ok('L3 牙齿：去掉降级守卫 ⇒ P7 必红', noGuard !== MAIN && !p7(noGuard, PPOCR))

  const tile384 = ROUTES.replace(/tile_long:\s*768,/g, 'tile_long: 384,')
  ok('L3 牙齿：默认格退回 384 ⇒ P8 必红', tile384 !== ROUTES && !p8(tile384))
}

console.log(`\nRESULT pass=${pass} fail=${fail}`)
process.exit(fail === 0 ? 0 : 1)
