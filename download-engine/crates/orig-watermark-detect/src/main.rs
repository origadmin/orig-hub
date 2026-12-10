//! 水印检测插件（BUG-1250 / OR4）：独立 HTTP service，裁雪碧图格 + 调 tesseract CLI 逐格 OCR。
//!
//! 契约（feature-watermark-detect-plugin.md §4）：
//! - `POST /watermark/detect` 收宿主 `WatermarkDetectRequest`，回 `{ok:true,hits:[...]}`；
//! - 每 hit 含 `frameIndex/text/bboxX/bboxY/bboxW/bboxH/confidence`，**零 verdict**
//!   （WM6/WM9：机器只列候选，原厂/第三方由人裁定）；
//! - 零 Node、零 Docker、零云 OCR；tesseract 是 installer 落到 `%LocalAppData%\OrigHub\bin`
//!   的独立原生工具，本插件只按可执行路径调用。
//!
//! 纯函数 `tile_rect` / `parse_tsv` 可脱离 tesseract 单测，避免「装了工具才算验证」。

use axum::{routing::post, Json, Router};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// BUG-1340：同时跑的 tesseract 进程数上界。实测单帧 ~1.3s，93 帧串行会撞上
/// 插件 120s 超时；4 路并发把总耗时压到约 1/4，又不把 CPU/进程表打满。
const OCR_CONCURRENCY: usize = 4;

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
        if text.is_empty() {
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

async fn ocr_tile(png: &Path) -> Result<String, String> {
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
    cmd.arg(png).arg("stdout").arg("--psm").arg("11").arg("-l").arg("chi_sim+eng").arg("tsv");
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
    let exe = tesseract_exe();
    if !exe.is_file() {
        return Json(DetectResponse {
            ok: false,
            hits: Vec::new(),
            error: Some(format!(
                "tesseract not installed at {} (no silent empty candidate)",
                exe.display()
            )),
        })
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
        let png_crop = png.clone();
        let sprite = Arc::clone(&sprite);
        let permits = Arc::clone(&permits);
        let idx = *idx;
        tasks.spawn(async move {
            let _permit = permits.acquire().await.expect("OCR semaphore is never closed");
            let crop = tokio::task::spawn_blocking(move || crop_tile_from(&sprite, rect, upsample, &png_crop)).await
                .unwrap_or_else(|e| Err(format!("crop task failed: {e}")));
            let result = match crop {
                Ok(()) => ocr_tile(&png).await,
                Err(e) => Err(e),
            };
            let _ = tokio::fs::remove_file(&png).await;
            (idx, rect, result)
        });
    }
    let mut hits = Vec::new();
    let mut errs = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok((idx, rect, Ok(tsv))) => {
                hits.extend(parse_tsv(&tsv, idx, rect.0 as i64, rect.1 as i64, min_conf, upsample));
            }
            Ok((idx, _, Err(e))) => errs.push(format!("tile {idx}: {e}")),
            Err(e) => errs.push(format!("tile task failed: {e}")),
        }
    }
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
    let port: u16 = std::env::var("ORIG_PLUGIN_PORT")
        .ok().and_then(|v| v.parse().ok()).unwrap_or(19832);
    let app = Router::new().route("/watermark/detect", post(detect));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("bind loopback failed");
    axum::serve(listener, app).await.expect("serve failed");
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

    #[test]
    fn tile_rect_uses_cols_as_both_divisors_bug1301() {
        assert_eq!(tile_rect(0, 10, 384, 216), Some((0, 0, 384, 216)));
        assert_eq!(tile_rect(10, 10, 384, 216), Some((0, 216, 384, 216)));
        assert_eq!(tile_rect(13, 10, 384, 216), Some((3 * 384, 216, 384, 216)));
        assert_eq!(tile_rect(1, 0, 384, 216), None);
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
