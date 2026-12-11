//! PP-OCRv5（PaddleOCR）后端：det 出文本框 → 逐行 rec → CTC 解码。
//!
//! 为什么不用 tesseract / 系统 OCR（2026-12-11 实测，同一批真实 720p 帧）：
//!
//! | 引擎 | `野果短剧` 那帧 | `黄豆短剧` 那帧 |
//! |---|---|---|
//! | tesseract 5 | 碎片（`蓄{` / `\‘U`） | 碎片，20 余种预处理全失败 |
//! | Windows.Media.Ocr | `》野《剧`（缺字） | `hddi41 工 0 m` |
//! | **PP-OCRv5** | **`野果短剧` 0.98** | **`hddj41.comb` 0.88 + `黄豆愿改短剧` 0.95** |
//!
//! 模型随仓库 `download-engine/models/ppocr/`（det 4.8MB + rec 16.6MB + dict），
//! onnxruntime 由 `ort` 静态链接，运行时不需要额外 DLL。
//!
//! 线程契约：`ort` 的 Session 不保证 `Sync` 跨线程安全，这里用 `Mutex` 串行化，
//! 并由调用方放进 `spawn_blocking`，不阻塞 tokio worker。

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use ort::session::Session;
use ort::value::Tensor;

const DET_MAX_SIDE: usize = 960;
const DET_THRESH: f32 = 0.3;
const REC_H: usize = 48;
const REC_W: usize = 320;

/// 一行识别结果。bbox 是**图内**像素坐标，置信度 0..1。
#[derive(Debug, Clone)]
pub struct PpLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub confidence: f32,
}

struct Engine {
    det: Session,
    rec: Session,
    dict: Vec<String>,
}

static ENGINE: OnceLock<Result<Mutex<Engine>, String>> = OnceLock::new();

/// 模型目录解析顺序：`ORIG_PPOCR_DIR` → `<exe 同目录>/models` → `<exe 上级>/models`
/// → 仓库内 `download-engine/models/ppocr`（dev 栈直接跑 target 产物时用）。
pub fn resolve_models_dir() -> Option<PathBuf> {
    if let Ok(d) = std::env::var("ORIG_PPOCR_DIR") {
        let p = PathBuf::from(d);
        if p.join("ch_PP-OCRv5_det_mobile.onnx").is_file() {
            return Some(p)
        }
    }
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    for cand in [dir.join("models"), dir.join("models/ppocr"), dir.parent()?.join("models/ppocr")] {
        if cand.join("ch_PP-OCRv5_det_mobile.onnx").is_file() {
            return Some(cand)
        }
    }
    None
}

fn build() -> Result<Mutex<Engine>, String> {
    let dir = resolve_models_dir().ok_or_else(|| {
        "ppocr models missing (set ORIG_PPOCR_DIR or place models/ next to the plugin binary; \
         run scripts/fetch-ppocr-models.py)"
            .to_string()
    })?;
    let det_p = dir.join("ch_PP-OCRv5_det_mobile.onnx");
    let rec_p = dir.join("ch_PP-OCRv5_rec_mobile.onnx");
    let dict_p = dir.join("ppocrv5_dict.txt");
    let dict: Vec<String> = std::fs::read_to_string(&dict_p)
        .map_err(|e| format!("read dict {}: {e}", dict_p.display()))?
        .lines()
        .map(|l| l.trim_end_matches(['\r', '\n']).to_string())
        .collect();
    let det = Session::builder()
        .and_then(|b| b.commit_from_file(&det_p))
        .map_err(|e| format!("load det {}: {e}", det_p.display()))?;
    let rec = Session::builder()
        .and_then(|b| b.commit_from_file(&rec_p))
        .map_err(|e| format!("load rec {}: {e}", rec_p.display()))?;
    Ok(Mutex::new(Engine { det, rec, dict }))
}

fn engine() -> Result<&'static Mutex<Engine>, String> {
    match ENGINE.get_or_init(build) {
        Ok(e) => Ok(e),
        Err(e) => Err(e.clone()),
    }
}

pub fn available() -> bool {
    engine().is_ok()
}

fn round32(v: usize) -> usize {
    ((v + 31) / 32) * 32
}

fn det_input(img: &image::RgbImage) -> (Vec<f32>, usize, usize) {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let scale = (DET_MAX_SIDE as f32 / w.max(h) as f32).min(1.0);
    let nw = round32(((w as f32) * scale) as usize).max(32);
    let nh = round32(((h as f32) * scale) as usize).max(32);
    let resized =
        image::imageops::resize(img, nw as u32, nh as u32, image::imageops::FilterType::Triangle);
    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let mut data = vec![0f32; 3 * nh * nw];
    for y in 0..nh {
        for x in 0..nw {
            let p = resized.get_pixel(x as u32, y as u32);
            for c in 0..3 {
                data[c * nh * nw + y * nw + x] = (p[c] as f32 / 255.0 - mean[c]) / std[c];
            }
        }
    }
    (data, nw, nh)
}

#[derive(Debug, Clone, Copy)]
struct Box2 {
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
}

/// 概率图 → 4 连通域 → 行框。DB 的 unclip 用「按行高外扩」近似：
/// 水印是横向文本行，不需要像素级多边形贴合，能整行裁给 rec 就够。
fn boxes_from_prob(prob: &[f32], w: usize, h: usize, sx: f32, sy: f32) -> Vec<Box2> {
    let mut seen = vec![false; w * h];
    let mut out = Vec::new();
    for sy0 in 0..h {
        for sx0 in 0..w {
            let i = sy0 * w + sx0;
            if seen[i] || prob[i] < DET_THRESH {
                continue;
            }
            let mut q = VecDeque::new();
            q.push_back((sx0, sy0));
            seen[i] = true;
            let (mut x0, mut y0, mut x1, mut y1, mut n) = (sx0, sy0, sx0, sy0, 0usize);
            while let Some((x, y)) = q.pop_front() {
                n += 1;
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x);
                y1 = y1.max(y);
                for (dx, dy) in [(1i32, 0i32), (-1, 0), (0, 1), (0, -1)] {
                    let nx = x as i32 + dx;
                    let ny = y as i32 + dy;
                    if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
                        continue;
                    }
                    let ni = ny as usize * w + nx as usize;
                    if !seen[ni] && prob[ni] >= DET_THRESH {
                        seen[ni] = true;
                        q.push_back((nx as usize, ny as usize));
                    }
                }
            }
            if n < 8 {
                continue
            }
            let pad = (y1 - y0 + 1) as f32 * 0.5;
            out.push(Box2 {
                x0: (x0 as f32 - pad).max(0.0) * sx,
                y0: (y0 as f32 - pad).max(0.0) * sy,
                x1: (x1 as f32 + 1.0 + pad) * sx,
                y1: (y1 as f32 + 1.0 + pad) * sy,
            });
        }
    }
    out
}

fn rec_input(img: &image::RgbImage, b: Box2) -> Vec<f32> {
    let iw = img.width() as f32;
    let ih = img.height() as f32;
    let x0 = b.x0.max(0.0).min(iw - 1.0);
    let y0 = b.y0.max(0.0).min(ih - 1.0);
    let x1 = b.x1.max(x0 + 1.0).min(iw);
    let y1 = b.y1.max(y0 + 1.0).min(ih);
    let cw = (x1 - x0) as u32;
    let ch = (y1 - y0) as u32;
    let crop = image::imageops::crop_imm(img, x0 as u32, y0 as u32, cw, ch).to_image();
    let nw = (((cw as f32) * (REC_H as f32) / (ch as f32)).ceil() as usize).clamp(16, REC_W);
    let resized =
        image::imageops::resize(&crop, nw as u32, REC_H as u32, image::imageops::FilterType::Triangle);
    let mut canvas =
        image::RgbImage::from_pixel(REC_W as u32, REC_H as u32, image::Rgb([255, 255, 255]));
    image::imageops::overlay(&mut canvas, &resized, 0, 0);
    let mut data = vec![0f32; 3 * REC_H * REC_W];
    for y in 0..REC_H {
        for x in 0..REC_W {
            let p = canvas.get_pixel(x as u32, y as u32);
            for c in 0..3 {
                data[c * REC_H * REC_W + y * REC_W + x] = p[c] as f32 / 255.0 * 2.0 - 1.0;
            }
        }
    }
    data
}

fn ctc_decode(logits: &[f32], steps: usize, classes: usize, dict: &[String]) -> (String, f32) {
    let mut prev = usize::MAX;
    let mut s = String::new();
    let mut conf = 0.0f32;
    let mut cnt = 0usize;
    for t in 0..steps {
        let row = &logits[t * classes..(t + 1) * classes];
        let mut best = 0usize;
        for (i, v) in row.iter().enumerate() {
            if *v > row[best] {
                best = i
            }
        }
        let p = row[best];
        if best != 0 && best != prev {
            if let Some(ch) = dict.get(best - 1) {
                s.push_str(ch);
                conf += p;
                cnt += 1;
            }
        }
        prev = best;
    }
    (s, if cnt == 0 { 0.0 } else { conf / cnt as f32 })
}

/// 对整张 RGB 图跑一次 PP-OCRv5，返回行级结果。
pub fn ocr_rgb(img: &image::RgbImage) -> Result<Vec<PpLine>, String> {
    let lock = engine()?;
    let mut eng = lock.lock().map_err(|e| format!("ppocr engine poisoned: {e}"))?;
    let (data, nw, nh) = det_input(img);
    let input = Tensor::from_array((vec![1i64, 3, nh as i64, nw as i64], data))
        .map_err(|e| format!("det input: {e}"))?;
    let outs = eng
        .det
        .run(ort::inputs!["x" => input].map_err(|e| format!("det inputs: {e}"))?)
        .map_err(|e| format!("det run: {e}"))?;
    let arr = outs[0].try_extract_tensor::<f32>().map_err(|e| format!("det out: {e}"))?;
    let shape = arr.shape().to_vec();
    if shape.len() != 4 {
        return Err(format!("unexpected det output shape {shape:?}"))
    }
    let (oh, ow) = (shape[2], shape[3]);
    let prob: Vec<f32> = arr.iter().copied().collect();
    let mut boxes =
        boxes_from_prob(&prob, ow, oh, img.width() as f32 / nw as f32, img.height() as f32 / nh as f32);
    boxes.sort_by(|a, b| a.y0.partial_cmp(&b.y0).unwrap().then(a.x0.partial_cmp(&b.x0).unwrap()));

    let mut out = Vec::new();
    for b in boxes {
        let data = rec_input(img, b);
        let input = Tensor::from_array((vec![1i64, 3, REC_H as i64, REC_W as i64], data))
            .map_err(|e| format!("rec input: {e}"))?;
        let ro = eng
            .rec
            .run(ort::inputs!["x" => input].map_err(|e| format!("rec inputs: {e}"))?)
            .map_err(|e| format!("rec run: {e}"))?;
        let ra = ro[0].try_extract_tensor::<f32>().map_err(|e| format!("rec out: {e}"))?;
        let s = ra.shape().to_vec();
        if s.len() != 3 {
            return Err(format!("unexpected rec output shape {s:?}"))
        }
        let (steps, classes) = (s[1], s[2]);
        let logits: Vec<f32> = ra.iter().copied().collect();
        let (text, conf) = ctc_decode(&logits, steps, classes, &eng.dict);
        if text.trim().is_empty() {
            continue
        }
        out.push(PpLine {
            text,
            x: b.x0,
            y: b.y0,
            w: (b.x1 - b.x0).max(0.0),
            h: (b.y1 - b.y0).max(0.0),
            confidence: conf,
        });
    }
    Ok(out)
}
