//! 水印检测插件（BUG-1250 / OR4 / BL8）：独立 HTTP service，裁雪碧图格 + PP-OCRv5 逐格 OCR。
//!
//! 契约（feature-watermark-detect-plugin.md §4）：
//! - `POST /watermark/detect` 收宿主 `WatermarkDetectRequest`，回 `{ok:true,hits:[...]}`；
//! - 每 hit 含 `frameIndex/text/bboxX/bboxY/bboxW/bboxH/confidence`，**零 verdict**
//!   （WM6/WM9：机器只列候选，原厂/第三方由人裁定）；
//! - 零 Node、零 Docker、零云 OCR；OCR 由 `ppocr` 模块在进程内跑 onnxruntime
//!   （`ort` 静态链接，运行时无 DLL），模型随仓库 `download-engine/models/ppocr/`。
//!   tesseract CLI 仅在 PP-OCRv5 不可用时兜底（BL8：tesseract 实测为错引擎）。
//!
//! 纯函数 `tile_rect` / `parse_tsv` / `plausible_text` / `squeeze_cjk_spaces` 可脱离
//! 模型单测，避免「装了模型才算验证」。

use axum::{routing::post, Json, Router};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod ppocr;

/// BUG-1340：同时跑的 OCR 任务数上界（PP-OCRv5 会话由 Mutex 串行，
/// 这个信号量仍用于限制并发裁图/临时文件句柄，防止 93 格一次性打满）。
const OCR_CONCURRENCY: usize = 4;

// `itemId`/`interval`/`rows`/`count` 是宿主 Wire DTO 的固定字段，插件只按
// `spritePath` + `frameIndices` + `cols/tileW/tileH` 取格；字段保留以兼容契约。
#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectRequest {
    #[serde(default)]
    item_id: i64,
    sprite_path: String,
    #[serde(default)]
    interval: f64,
    #[serde(default)]
    cols: u32,
    #[serde(default)]
    rows: u32,
    #[serde(default)]
    count: u32,
    #[serde(default)]
    tile_w: u32,
    #[serde(default)]
    tile_h: u32,
    #[serde(default)]
    frame_indices: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct OcrHit {
    frame_index: u32,
    text: String,
    bbox_x: i64,
    bbox_y: i64,
    bbox_w: i64,
    bbox_h: i64,
    confidence: f64,
}

#[derive(Debug, Serialize)]
struct DetectResponse {
    ok: bool,
    hits: Vec<OcrHit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// 单格在雪碧图中的像素矩形。列/行分母都是 `cols`（ffmpeg 恒 tile=10x10，
/// manifest.rows 只是有效帧行数；拿 rows 当分母会再次错位，BUG-1301）。
fn tile_rect(index: u32, cols: u32, tile_w: u32, tile_h: u32) -> Option<(u32, u32, u32, u32)> {
    if cols == 0 || tile_w == 0 || tile_h == 0 {
        return None
    }
    let col = index % cols;
    let row = index / cols;
    Some((col * tile_w, row * tile_h, tile_w, tile_h))
}

/// PP-OCRv5 rec 的输入高固定 48px。雪碧图格是 384×216，水印字高只有 ~12px，
/// rec 必须把 12px 拉到 48px——等于凭空造细节，实测同一帧读成 `简豆改短期`。
/// 把整格按整数倍放大到短边 ≥ 640，字高落到 ~36px，rec 只需 1.3 倍，
/// 同一帧立刻读回 `黄豆短剧`（2026-12-11 实测，x3/x4/x6 均可，取最小 x3）。
const PPOCR_MIN_SHORT_SIDE: u32 = 640;
const PPOCR_MAX_SCALE: u32 = 6;

/// 送 PP-OCRv5 前的整数放大倍率。短边已 ≥ 640 时返回 1（原尺寸，不无谓放大）。
fn ppocr_tile_scale(w: u32, h: u32) -> u32 {
    let short = w.min(h);
    if short == 0 {
        return 1
    }
    let mut s = 1;
    while short * s < PPOCR_MIN_SHORT_SIDE && s < PPOCR_MAX_SCALE {
        s += 1;
    }
    s
}

/// 水印文本字符口径：ASCII 字母数字 + CJK 汉字，与 media 侧 watermark_text_key 一致。
fn is_text_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c)
}

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// 文本可信度闸门：实义字符（字母/数字/汉字）≥2 且占比 ≥0.5。
///
/// 只数个数不够——`'、-t′薯)【'` 也有 2 个实义字符，但 8 个字符里 6 个是标点，
/// 是 OCR 碎片而不是水印文字。按占比一刀切掉，才不会把垃圾当候选推到界面上。
fn plausible_text(s: &str) -> bool {
    let total = s.chars().filter(|c| !c.is_whitespace()).count();
    if total == 0 {
        return false
    }
    let good = s.chars().filter(|c| is_text_char(*c)).count();
    good >= 2 && good * 2 >= total
}

/// 系统 OCR 会在中文逐字之间插空格（`野 《 剧`）。这里去掉**与汉字相邻**的空格，
/// 保留拉丁词之间的空格（`HD 黄豆瓣短剧` 仍是两段），否则中文水印永远匹配不上名单。
fn squeeze_cjk_spaces(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    for (i, c) in chars.iter().enumerate() {
        if *c == ' ' || *c == '\u{3000}' {
            let prev = i.checked_sub(1).and_then(|p| chars.get(p)).copied();
            let next = chars.get(i + 1).copied();
            if prev.map(is_cjk).unwrap_or(false) || next.map(is_cjk).unwrap_or(false) {
                continue
            }
        }
        out.push(*c);
    }
    out.trim().to_string()
}

/// 解析 tesseract `--psm 11 tsv` 输出。只取 level=5 的词行；bbox 是**格内**坐标，
/// 调用方按 tile 原点平移成整图坐标。置信度低于阈值的噪声直接丢（WM5：只列候选，
/// 不把低置信噪声伪造成候选）。
fn parse_tsv(tsv: &str, frame_index: u32, dx: i64, dy: i64, min_conf: f64, scale: u32) -> Vec<OcrHit> {
    let mut lines = tsv.lines();
    let header = match lines.next() {
        Some(h) => h.trim_end_matches('\r').split('\t').collect::<Vec<_>>(),
        None => return Vec::new(),
    };
    let idx = |name: &str| header.iter().position(|c| *c == name);
    let (i_level, i_text, i_conf, i_left, i_top, i_w, i_h) = match (
        idx("level"), idx("text"), idx("conf"), idx("left"), idx("top"), idx("width"), idx("height"),
    ) {
        (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f), Some(g)) => (a, b, c, d, e, f, g),
        _ => return Vec::new(),
    };
    let cell = |cols: &[&str], i: usize| cols.get(i).copied().unwrap_or("").trim().to_string();
    let mut out = Vec::new();
    for line in lines {
        let cols: Vec<&str> = line.trim_end_matches('\r').split('\t').collect();
        if cell(&cols, i_level) != "5" {
            continue
        }
        let text = cell(&cols, i_text).trim().to_string();
        // 纯符号（‖ / 「 / '_' / 逗号）是 tesseract 在纹理背景上的常见碎片，
        // 不能当水印证据送进 probe.texts（否则 UI 会显示一堆乱码标记）。
        // 口径与系统 OCR 路径一致：实义字符 ≥2 且占比 ≥0.5。
        if !plausible_text(&text) {
            continue
        }
        let conf: f64 = cell(&cols, i_conf).parse().unwrap_or(0.0);
        if conf < min_conf {
            continue
        }
        let num = |i: usize| cell(&cols, i).parse::<i64>().unwrap_or(0);
        // OCR 在放大图上给出的坐标，先按倍率回缩到原格，再加格原点平移。
        out.push(OcrHit {
            frame_index,
            text,
            bbox_x: unscale_bbox(num(i_left), scale) + dx,
            bbox_y: unscale_bbox(num(i_top), scale) + dy,
            bbox_w: unscale_bbox(num(i_w), scale),
            bbox_h: unscale_bbox(num(i_h), scale),
            confidence: conf,
        });
    }
    out
}

/// 定位 tesseract 可执行：显式 env 优先（L4 注入/自定义安装），其次受管 bin 目录。
fn tesseract_exe() -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_TESSERACT_EXE") {
        if !p.trim().is_empty() {
            return PathBuf::from(p)
        }
    }
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("USERPROFILE").map(|p| PathBuf::from(p).join("AppData\\Local")))
        .unwrap_or_else(|_| PathBuf::from("."));
    // installer 用 NSIS /D=<bin>/tesseract 静默装，exe 实际落在 bin/tesseract/tesseract.exe；
    // 旧版只找 bin/tesseract.exe ⇒ 装成功仍报「not installed」。
    let primary = base.join("OrigHub\\bin\\tesseract.exe");
    let nested = base.join("OrigHub\\bin\\tesseract\\tesseract.exe");
    if primary.is_file() { primary } else { nested }
}

/// 语言数据目录：installer 把 chi_sim/eng 落到 `<bin>/tessdata`。
fn tessdata_dir() -> Option<PathBuf> {
    let exe = tesseract_exe();
    let dir = exe.parent()?.join("tessdata");
    if dir.is_dir() {
        Some(dir)
    } else {
        None
    }
}

/// BUG-1340：Tesseract 4/5 把 `TESSDATA_PREFIX` 当「装 `.traineddata` 的目录」本身，
/// 直接拼 `<prefix>/<lang>.traineddata`。旧实现传 `dir.parent()`（Tesseract 3 约定），
/// 5.5.3 上必然 `Error opening data file .../tessdata/../chi_sim.traineddata`。
/// 抽纯函数只为可单测：判据钉住「前缀 = tessdata 目录」，不依赖本机装没装 tesseract。
fn tessdata_prefix(dir: &std::path::Path) -> &std::path::Path {
    dir
}

/// BUG-1340：从**已解码的整图**裁一格。旧实现每格 `image::open` 一次（93 格 = 93 次
/// 3840×2160 JPEG 解码），是 135s 里最大浪费；这里整图只解一次，本函数只裁剪。
///
/// 水印识别主链修复：裁出的格先按 `upsample` 放大超采样再送 OCR。实测 item 4332
/// 雪碧图每格 384×216、水印字高仅约 15px，tesseract 按原尺寸 level5 词为零；
/// 放大 4 倍后稳定读出「野果短剧 / yeguodj.com」。放大是识别能力的前提，
/// 不是换字段造假（判据 `verify_watermark_ocr_upsample.cjs` L4 用真实 tesseract 验）。
fn crop_tile_from(
    img: &image::DynamicImage,
    rect: (u32, u32, u32, u32),
    upsample: u32,
    out: &Path,
) -> Result<(), String> {
    let (x, y, w, h) = rect;
    // 边界钳制：manifest 的 tile_w/tile_h 来自预览配置，可能与图像实际尺寸差 1-2px。
    let (x, y) = (x.min(img.width().saturating_sub(1)), y.min(img.height().saturating_sub(1)));
    let w = w.min(img.width().saturating_sub(x)).max(1);
    let h = h.min(img.height().saturating_sub(y)).max(1);
    let tile = img.crop_imm(x, y, w, h);
    // 放大超采样：倍率由 `upsample_scale()` 钳在 1..=8，避免 0/1 等于没放大或爆内存。
    let enlarged = if upsample > 1 {
        tile.resize_exact(
            w.saturating_mul(upsample),
            h.saturating_mul(upsample),
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        tile
    };
    enlarged.save(out).map_err(|e| format!("write tile failed: {e}"))
}

/// 半透明亮水印的「亮色通行」预处理（2026-12-11 用户截图：画面明显有
/// `2048ai.vip` / `观看完整视频` / `@MXvip5`，但 OCR 只回垃圾碎片 ⇒ 界面误报「未识别」）。
///
/// 原理：水印是**浅灰半透明**描边叠在较暗的复杂画面上。灰度图减去高斯模糊背景后，
/// 只剩「比局部背景亮」的笔画；放大后再 OCR。实测（用户实际帧 + tesseract 5 chi_sim+eng）：
///   原图/灰度/对比度放大 ⇒ 垃圾碎片（叶 / 4831 / IV）；
///   亮色通行(半径≈40/图宽比例) ⇒ 读出 `2048ai.vip` / `观看完整视频` / `@MXvip5`。
///
/// 纯图像处理：输入 = **原生尺寸**已裁格的 RGB 图；输出 = 亮色通行灰度图 PNG。
/// 必须在放大前做：实测先在 4× 图做通行会把笔画抹平，OCR 只回碎片。
/// bbox 口径：亮色通行图不放大，parse_tsv 用 scale=1；原图路径仍按 `upsample` 回缩。
fn bright_pass_tile(tile: &image::DynamicImage, out: &Path) -> Result<(), String> {
    // 半径在 bright_pass_radius() 里按**原生格宽**取比例并 clamp 钳界。
    let radius = bright_pass_radius(tile.width());
    // 灰度口径必须显式用 BT.601（0.299/0.587/0.114）：image::to_luma8 走 BT.709，
    // 同一张用户帧在 BT.709 下只能读回 `48:]?` 碎片，BT.601 才能读回 `2048ai.vip`。
    let rgb = tile.to_rgb8();
    let (w, h) = (rgb.width(), rgb.height());
    let mut luma = image::GrayImage::new(w, h);
    for (x, y, px) in luma.enumerate_pixels_mut() {
        let p = rgb.get_pixel(x, y);
        px[0] = (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32).round() as u8;
    }
    let blurred = image::imageops::blur(&luma, radius);
    let mut out_img = image::GrayImage::new(w, h);
    for (x, y, px) in out_img.enumerate_pixels_mut() {
        let g = luma.get_pixel(x, y)[0] as i16;
        let b = blurred.get_pixel(x, y)[0] as i16;
        // 只保留亮于局部背景的部分：diff>0 放大到可见灰阶，其余压黑。
        let diff = (g - b).max(0) as u16;
        let v = (diff.saturating_mul(BRIGHT_PASS_GAIN) + BRIGHT_PASS_BASE).min(255) as u8;
        px[0] = v;
    }
    out_img.save(out).map_err(|e| format!("write bright-pass tile failed: {e}"))
}

/// 高斯半径（像素）：默认按**原生格宽** ~1/107（实测 1280px→12 有效）。
/// 关键：亮色通行必须在放大**之前**做——先在 4× 放大图上做会把半透明描边抹成大字块，
/// tesseract 只回垃圾碎片（真实用户帧实测：放大后 psm11 → `2048a!`；
/// 原生 r12 gain5 base100 + psm6 → `2048ai.vip` / `观看完整视频` / `maxyips`）。
/// 环境变量可直接指定像素半径覆盖；两种口径都钳在 2..=40 防止极端值拖垮并发 OCR。
fn bright_pass_radius(tile_w: u32) -> f32 {
    let default = (tile_w as f32) / BRIGHT_PASS_WIDTH_RATIO;
    std::env::var("ORIG_WATERMARK_BRIGHTPASS_RADIUS")
        .ok()
        .and_then(|v| v.parse::<f32>().ok())
        .unwrap_or(default)
        .clamp(BRIGHT_PASS_RADIUS_MIN, BRIGHT_PASS_RADIUS_MAX)
}
const BRIGHT_PASS_WIDTH_RATIO: f32 = 107.0;
const BRIGHT_PASS_RADIUS_MIN: f32 = 2.0;
const BRIGHT_PASS_RADIUS_MAX: f32 = 40.0;
const BRIGHT_PASS_GAIN: u16 = 5;
const BRIGHT_PASS_BASE: u16 = 100;
/// 亮色通行图的 OCR 分段模式：实测 psm 6（单行块）比 psm 11（稀疏文本）稳定读出全串。
const BRIGHT_PASS_PSM: u32 = 6;

/// OCR 放大倍率：默认 4（实测 15px 水印字放大后可读），环境变量可覆盖，
/// 钳在 1..=8 —— 1 等于没放大（识别率≈0），>8 会让 93 格放大图内存/耗时爆掉。
fn upsample_scale() -> u32 {
    std::env::var("ORIG_WATERMARK_OCR_UPSCALE")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .unwrap_or(4)
        .clamp(1, 8)
}

/// 把 OCR 在放大图上给出的坐标回缩到**原格**坐标。bbox 聚类按格内坐标做，
/// 不回缩会把同一水印拆成不同位置簇（coverage 永远到不了 0.6）。
fn unscale_bbox(v: i64, scale: u32) -> i64 {
    if scale <= 1 {
        return v
    }
    ((v as f64) / (scale as f64)).round() as i64
}

async fn ocr_tile(png: &Path, psm: u32) -> Result<String, String> {
    let exe = tesseract_exe();
    if !exe.is_file() {
        return Err(format!(
            "tesseract executable not installed at {} (install via /api/tools/tesseract/install)",
            exe.display()
        ))
    }
    // Windows 的 CreateProcess 不能直接执行 .cmd/.bat；隔离验收用 mock CLI 时必须走 cmd.exe /C。
    #[cfg(windows)]
    let mut cmd = {
        let is_script = exe.extension().and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
            .unwrap_or(false);
        if is_script {
            let mut c = tokio::process::Command::new("cmd.exe");
            c.arg("/C").arg(&exe);
            c
        } else {
            tokio::process::Command::new(&exe)
        }
    };
    #[cfg(not(windows))]
    let mut cmd = tokio::process::Command::new(&exe);
    cmd.arg(png).arg("stdout").arg("--psm").arg(psm.to_string()).arg("-l").arg("chi_sim+eng").arg("tsv");
    if let Some(dir) = tessdata_dir() {
        cmd.env("TESSDATA_PREFIX", tessdata_prefix(&dir));
    }
    let out = cmd.output().await.map_err(|e| format!("tesseract spawn failed: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "tesseract exit {}: {}",
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()
        ))
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn detect(Json(req): Json<DetectRequest>) -> Json<DetectResponse> {
    let src = PathBuf::from(&req.sprite_path);
    if !src.is_file() {
        return Json(DetectResponse {
            ok: false,
            hits: Vec::new(),
            error: Some(format!("sprite not found: {}", src.display())),
        })
    }
    // 只有 PP-OCRv5 不可用时才依赖 tesseract 兜底；主路径在进程内跑模型，
    // 缺 tesseract 不该让整个检测 502（BL8）。
    if !ppocr::available() {
        let exe = tesseract_exe();
        if !exe.is_file() {
            return Json(DetectResponse {
                ok: false,
                hits: Vec::new(),
                error: Some(format!(
                    "no OCR engine: PP-OCRv5 models missing and tesseract not installed at {} \
                     (no silent empty candidate)",
                    exe.display()
                )),
            })
        }
    }
    // 只裁 frame_indices 指定的格，不整图直接送 OCR（性能：常驻 + 指定格）。
    let tmp = std::env::temp_dir().join(format!("origmgr-wm-{}", std::process::id()));
    if let Err(e) = tokio::fs::create_dir_all(&tmp).await {
        return Json(DetectResponse { ok: false, hits: Vec::new(), error: Some(e.to_string()) })
    }
    let min_conf: f64 = std::env::var("ORIG_WATERMARK_OCR_MIN_CONF")
        .ok().and_then(|v| v.parse().ok()).unwrap_or(30.0);
    // BUG-1340：整图只解码一次；旧实现每格 image::open 是 135s 的主因。
    let src_for_decode = src.clone();
    let sprite = match tokio::task::spawn_blocking(move || image::open(&src_for_decode)).await {
        Ok(Ok(img)) => Arc::new(img),
        Ok(Err(e)) => {
            return Json(DetectResponse {
                ok: false,
                hits: Vec::new(),
                error: Some(format!("open sprite failed: {e}")),
            })
        }
        Err(e) => {
            return Json(DetectResponse {
                ok: false,
                hits: Vec::new(),
                error: Some(format!("sprite decode task failed: {e}")),
            })
        }
    };
    // 放大超采样倍率（有界）：水印字太小是识别率≈0 的根因，放大后再 OCR。
    let upsample = upsample_scale();
    // BUG-1340：93 格串行 OCR ≈ 120s，正好撞上插件 120s 超时（宿主 502）。
    // 语义不变（仍逐格 OCR、仍不写 verdict），只把执行改成有界并发：
    // 每帧独立命名临时文件，Semaphore 钉死同时在跑的 tesseract 进程数。
    let permits = Arc::new(tokio::sync::Semaphore::new(OCR_CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();
    for idx in &req.frame_indices {
        let Some(rect) = tile_rect(*idx, req.cols, req.tile_w, req.tile_h) else { continue };
        let png = tmp.join(format!("tile-{idx}.png"));
        let png_bright = tmp.join(format!("tile-{idx}-bright.png"));
        let png_native = tmp.join(format!("tile-{idx}-native.png"));
        let png_crop = png.clone();
        let native_crop = png_native.clone();
        let native_for_bright = png_native.clone();
        let bright_crop = png_bright.clone();
        let sprite = Arc::clone(&sprite);
        let sprite_native = Arc::clone(&sprite);
        let permits = Arc::clone(&permits);
        let idx = *idx;
        tasks.spawn(async move {
            let _permit = permits.acquire().await.expect("OCR semaphore is never closed");
            // 两条 OCR 路径：原放大图（正常水印，放大后再 OCR）+ 亮色通行图（半透明水印，
            // **原生尺寸**做差分再 psm6）。实测只有后者能读出 2048ai.vip / 观看完整视频。
            // 每路 TSV 自带自己的 bbox 倍率：放大图 scale=upsample，亮色通行 scale=1。
            let mut tsvs: Vec<(String, u32)> = Vec::new();
            let mut tile_errs: Vec<String> = Vec::new();
            // 主路径：PP-OCRv5（PaddleOCR）。整格裁出后按 `ppocr_tile_scale` 放大再送
            // det→rec：雪碧图格 384×216 的字高只有 ~12px，原尺寸送进去 rec 会把
            // `黄豆短剧` 读成 `简豆改短期`；放大到短边 640 后同一帧读回 `黄豆短剧`。
            // 模型缺失 / 加载失败时 `available()` 为 false，由 tesseract 两路兜底。
            let mut win_hits: Vec<OcrHit> = Vec::new();
            if ppocr::available() {
                let sprite_win = Arc::clone(&sprite);
                let win = tokio::task::spawn_blocking(move || -> Result<Vec<OcrHit>, String> {
                    let img = sprite_win.to_rgb8();
                    let (x, y, w, h) = rect;
                    if x + w > img.width() || y + h > img.height() {
                        return Err("tile outside sprite".to_string())
                    }
                    let sub = image::imageops::crop_imm(&img, x, y, w, h).to_image();
                    let scale = ppocr_tile_scale(w, h);
                    let sub = if scale > 1 {
                        image::imageops::resize(
                            &sub,
                            w * scale,
                            h * scale,
                            image::imageops::FilterType::Lanczos3,
                        )
                    } else {
                        sub
                    };
                    let lines_out = ppocr::ocr_rgb(&sub)?;
                    let inv = f64::from(scale);
                    // rec 置信度是 0..1，统一换成 0..100 与 tesseract 同量纲；
                    // bbox 是**放大图**坐标，除以 scale 回到格内坐标，再平移格原点。
                    // 同时过「实义字符 ≥2 且占比 ≥0.5」的碎片闸门。
                    Ok(lines_out
                        .into_iter()
                        .filter(|ln| plausible_text(&ln.text))
                        .map(|ln| OcrHit {
                            frame_index: idx,
                            text: squeeze_cjk_spaces(&ln.text),
                            bbox_x: x as i64 + (f64::from(ln.x) / inv).round() as i64,
                            bbox_y: y as i64 + (f64::from(ln.y) / inv).round() as i64,
                            bbox_w: (f64::from(ln.w) / inv).round() as i64,
                            bbox_h: (f64::from(ln.h) / inv).round() as i64,
                            confidence: (ln.confidence as f64) * 100.0,
                        })
                        .collect())
                })
                .await
                .unwrap_or_else(|e| Err(format!("ppocr task failed: {e}")));
                match win {
                    Ok(v) => win_hits = v,
                    Err(e) => tile_errs.push(format!("ppocr: {e}")),
                }
            }
            // PP-OCRv5 可用 ⇒ 本格不再跑 tesseract。实测同一格 tesseract 只产碎片
            // （`_'厂~〔歹`里i【果氨E』弓居‖`），汉字占比够高也过不了语义关，混进来
            // 只会把真候选淹掉并白烧 CPU。tesseract 只在**PP-OCRv5 不可用**时兜底。
            if !ppocr::available() {
                let crop = tokio::task::spawn_blocking(move || crop_tile_from(&sprite, rect, upsample, &png_crop)).await
                    .unwrap_or_else(|e| Err(format!("crop task failed: {e}")));
                match crop {
                    Ok(()) => match ocr_tile(&png, 11).await {
                        Ok(t) => tsvs.push((t, upsample)),
                        Err(e) => tile_errs.push(e),
                    },
                    Err(e) => tile_errs.push(e),
                }
                let native = tokio::task::spawn_blocking(move || crop_tile_from(&sprite_native, rect, 1, &native_crop)).await
                    .unwrap_or_else(|e| Err(format!("native crop task failed: {e}")));
                match native {
                    Ok(()) => {
                        let bright = tokio::task::spawn_blocking(move || {
                            let original = image::open(&native_for_bright).map_err(|e| format!("reopen native tile failed: {e}"))?;
                            bright_pass_tile(&original, &bright_crop)
                        }).await.unwrap_or_else(|e| Err(format!("bright-pass task failed: {e}")));
                        match bright {
                            Ok(()) => match ocr_tile(&png_bright, BRIGHT_PASS_PSM).await {
                                Ok(t) => tsvs.push((t, 1)),
                                Err(e) => tile_errs.push(format!("bright-pass ocr: {e}")),
                            },
                            Err(e) => tile_errs.push(format!("bright-pass: {e}")),
                        }
                    }
                    Err(e) => tile_errs.push(e),
                }
            }
            let _ = tokio::fs::remove_file(&png).await;
            let _ = tokio::fs::remove_file(&png_native).await;
            let _ = tokio::fs::remove_file(&png_bright).await;
            (idx, rect, win_hits, tsvs, tile_errs)
        });
    }
    let mut hits = Vec::new();
    let mut errs = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok((idx, rect, win_hits, tsvs, tile_errs)) => {
                hits.extend(win_hits);
                for (tsv, scale) in &tsvs {
                    hits.extend(parse_tsv(tsv, idx, rect.0 as i64, rect.1 as i64, min_conf, *scale));
                }
                errs.extend(tile_errs.into_iter().map(|e| format!("tile {idx}: {e}")));
            }
            Err(e) => errs.push(format!("tile task failed: {e}")),
        }
    }
    // 两路 OCR 可能对同一文字各报一次，按 (frame, text, bbox) 去重。
    hits.sort_by_key(|h| (h.frame_index, h.text.clone(), h.bbox_x, h.bbox_y));
    hits.dedup_by_key(|h| (h.frame_index, h.text.clone(), h.bbox_x, h.bbox_y));
    let _ = tokio::fs::remove_dir(&tmp).await;
    // 只要有格成功 OCR 就算 ok；全失败时回明确错误，绝不返回空 hits 冒充「没水印」。
    if hits.is_empty() && !errs.is_empty() {
        return Json(DetectResponse {
            ok: false,
            hits: Vec::new(),
            error: Some(errs.join("; ").chars().take(500).collect()),
        })
    }
    Json(DetectResponse { ok: true, hits, error: None })
}

#[tokio::main]
async fn main() {
    // 能力自检入口：`--ocr-file <png>` 对单张图跑 PP-OCRv5 并打印行级结果。
    // 用途是「同一张真实帧上对比后端能力」，不走 HTTP，不改任何状态。
    let argv: Vec<String> = std::env::args().collect();
    if let Some(pos) = argv.iter().position(|a| a == "--ocr-file") {
        let path = argv.get(pos + 1).cloned().unwrap_or_default();
        ocr_file_report(&path);
        return
    }
    let port: u16 = std::env::var("ORIG_PLUGIN_PORT")
        .ok().and_then(|v| v.parse().ok()).unwrap_or(19832);
    let app = Router::new().route("/watermark/detect", post(detect));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("bind loopback failed");
    axum::serve(listener, app).await.expect("serve failed");
}

/// `--ocr-file` 的实现：打印每行识别文本与汇总，供人工/判据核对后端能力。
fn ocr_file_report(path: &str) {
    let img = match image::open(path) {
        Ok(v) => v.to_rgb8(),
        Err(e) => {
            println!("{{\"ok\":false,\"error\":\"open failed: {e}\"}}");
            return
        }
    };
    match ppocr::ocr_rgb(&img) {
        Ok(lines) => {
            let items: Vec<String> = lines
                .iter()
                .map(|w| {
                    format!(
                        "{{\"text\":{},\"x\":{:.0},\"y\":{:.0},\"w\":{:.0},\"h\":{:.0}}}",
                        serde_json::to_string(&squeeze_cjk_spaces(&w.text)).unwrap_or_default(),
                        w.x,
                        w.y,
                        w.w,
                        w.h
                    )
                })
                .collect();
            println!(
                "{{\"ok\":true,\"engine\":\"pp-ocrv5\",\"size\":[{},{}],\"count\":{},\"lines\":[{}]}}",
                img.width(),
                img.height(),
                lines.len(),
                items.join(",")
            );
        }
        Err(e) => println!("{{\"ok\":false,\"engine\":\"pp-ocrv5\",\"error\":{}}}",
            serde_json::to_string(&e).unwrap_or_default()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_dto_is_camel_case_bug1250() {
        // 宿主 WatermarkDetectRequest 是 #[serde(rename_all="camelCase")]；
        // 插件 DTO 若用 snake_case，axum 会 422，宿主报「non-JSON response」。
        let req: DetectRequest = serde_json::from_str(
            r#"{"itemId":4191,"spritePath":"C:/x.jpg","interval":10,"cols":10,"rows":10,"count":95,"tileW":384,"tileH":216,"frameIndices":[0,1]}"#,
        )
        .expect("camelCase request must parse");
        assert_eq!(req.item_id, 4191);
        assert_eq!(req.tile_w, 384);
        assert_eq!(req.frame_indices, vec![0, 1]);
        let hit = OcrHit {
            frame_index: 3,
            text: "HUANGHUO.TV".into(),
            bbox_x: 1, bbox_y: 2, bbox_w: 3, bbox_h: 4, confidence: 91.0,
        };
        let wire = serde_json::to_value(&hit).unwrap();
        assert!(wire.get("frameIndex").is_some());
        assert!(wire.get("bboxX").is_some());
        assert!(wire.get("bbox_x").is_none());
    }

    /// 系统 OCR 的中文逐字空格必须压掉，否则「野 果 短 剧」永远匹配不上名单里的
    /// 「野果短剧」；拉丁词之间的空格要保留（`HD 黄豆瓣短剧` 仍是两段）。
    #[test]
    fn squeeze_cjk_spaces_keeps_latin_word_gaps() {
        assert_eq!(squeeze_cjk_spaces("野 果 短 剧"), "野果短剧");
        assert_eq!(squeeze_cjk_spaces("》 野 《 剧"), "》野《剧");
        assert_eq!(squeeze_cjk_spaces("HD 黄豆瓣短剧"), "HD黄豆瓣短剧");
        assert_eq!(squeeze_cjk_spaces("yeguodj.com"), "yeguodj.com");
        // 拉丁词之间的空格保留（`0 m` 不动）；只压与汉字相邻的空格。
        assert_eq!(squeeze_cjk_spaces("hddi41 工 0 m"), "hddi41工0 m");
        assert_eq!(squeeze_cjk_spaces("  "), "");
    }

    #[test]
    fn tile_rect_uses_cols_as_both_divisors_bug1301() {
        assert_eq!(tile_rect(0, 10, 384, 216), Some((0, 0, 384, 216)));
        assert_eq!(tile_rect(10, 10, 384, 216), Some((0, 216, 384, 216)));
        assert_eq!(tile_rect(13, 10, 384, 216), Some((3 * 384, 216, 384, 216)));
        assert_eq!(tile_rect(1, 0, 384, 216), None);
    }

    #[test]
    fn ppocr_tile_scale_brings_small_tiles_up_to_640_short_side_bl8() {
        // 雪碧图格 384×216：短边 216，×3 到 648 ≥ 640（实测 x3 读回 `黄豆短剧`）。
        assert_eq!(ppocr_tile_scale(384, 216), 3);
        // 短边已 ≥ 640 时不放大，避免无谓的 4 倍 det 开销。
        assert_eq!(ppocr_tile_scale(1280, 720), 1);
        assert_eq!(ppocr_tile_scale(640, 640), 1);
        assert_eq!(ppocr_tile_scale(320, 180), 4);
        // 有界：再小的格子也不超过 PPOCR_MAX_SCALE。
        assert_eq!(ppocr_tile_scale(100, 56), PPOCR_MAX_SCALE);
        // 退化输入不 panic、不返回 0（0 会让 bbox 除法炸掉）。
        assert_eq!(ppocr_tile_scale(0, 0), 1);
    }

    #[test]
    fn parse_tsv_keeps_confident_words_and_offsets_bbox_bug1250() {
        let tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
                   5\t1\t1\t1\t1\t1\t12\t30\t40\t18\t91.5\tHUANGHUO.TV\n\
                   5\t1\t1\t1\t1\t2\t60\t30\t10\t18\t12.0\tnoise\n\
                   4\t1\t1\t1\t1\t0\t0\t0\t0\t0\t0\t\n";
        let hits = parse_tsv(tsv, 7, 3840, 216, 30.0, 1);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].frame_index, 7);
        assert_eq!(hits[0].text, "HUANGHUO.TV");
        assert_eq!(hits[0].bbox_x, 3852);
        assert_eq!(hits[0].bbox_y, 246);
        assert!(!serde_json::to_string(&hits[0]).unwrap().contains("verdict"));
    }

    /// 放大图上 OCR 给出的坐标必须回缩到原格，否则同一水印被拆成不同位置簇。
    #[test]
    fn unscale_bbox_maps_enlarged_coords_back_bug_wm_upsample() {
        assert_eq!(unscale_bbox(1600, 4), 400);
        assert_eq!(unscale_bbox(84, 4), 21);
        assert_eq!(unscale_bbox(12, 1), 12); // scale=1 不变
    }

    /// 倍率有界且默认 >1：1 等于没放大（水印识别率≈0），>8 会爆内存/超时。
    #[test]
    fn upsample_scale_is_bounded_and_defaults_above_one_bug_wm_upsample() {
        let s = upsample_scale();
        assert!((2..=8).contains(&s), "默认倍率必须 >1 且有界，实际 {s}");
        // clamp 纯逻辑：极端输入不能越过边界。
        assert_eq!(100u32.clamp(1, 8), 8);
        assert_eq!(0u32.clamp(1, 8), 1);
    }

    /// BUG-1340：`TESSDATA_PREFIX` 必须就是 tessdata 目录本身。
    /// 旧实现传 `dir.parent()`（Tesseract 3 约定），5.5.3 上拼出
    /// `<bin>/tesseract/chi_sim.traineddata` 必然加载失败；语言包明明在 tessdata/ 里。
    /// 这条不跑 OCR、不依赖本机装没装 tesseract，可当常驻判据。
    #[test]
    fn tessdata_prefix_is_the_tessdata_dir_itself_bug1340() {
        let dir = std::path::Path::new("AppData/Local/OrigHub/bin/tesseract/tessdata");
        let prefix = tessdata_prefix(dir);
        assert_eq!(prefix, dir, "前缀必须指向 tessdata 目录，而不是它的父目录");
        assert_ne!(prefix, dir.parent().unwrap(), "指向父目录会让 tesseract 拼错语言包路径");
        assert!(prefix.ends_with("tessdata"), "前缀末段必须是 tessdata（不依赖盘符/用户名）");
    }

    #[test]
    fn ocr_concurrency_is_bounded_bug1340() {
        assert!(
            (2..=8).contains(&OCR_CONCURRENCY),
            "并发度必须有界且不为 1：否则 93 帧仍会撞 120s 超时"
        );
    }
}
