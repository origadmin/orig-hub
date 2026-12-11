//! Windows 系统 OCR 后端（`Windows.Media.Ocr`）。
//!
//! 为什么需要第二个后端：tesseract 在 720p 视频帧上的小字号 / 半透明中文水印上
//! 是硬上限——实测 20 余种预处理（灰度、BT.601、亮色通行 r2–r40、暗描边、Otsu、
//! 自适应阈值、单通道与通道差、颜色距离掩膜、3–8 倍放大、psm 6/7/11）全部只回
//! 碎片。系统 OCR 由 Windows 自带识别模型 + 语言包驱动，对这类叠加文字明显更强，
//! 且零额外下载（语言包随系统；`%SystemRoot%\OCR\zh-cn` 存在即可用）。
//!
//! 契约：输入 RGB 图，输出词级 `text + bbox`；**不猜、不补全**，读不出就返回空。
//! 没有语言包 / 引擎创建失败时返回 `Err`，由调用方回落 tesseract。
//!
//! 线程契约：WinRT 对象与公寓绑定，因此整段流程必须跑在**同一个线程**上。
//! 用 `pollster::block_on` 在调用线程内同步等待，绝不跨 await 迁移。

use std::future::IntoFuture;

use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapDecoder, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

#[derive(Debug, Clone, PartialEq)]
pub struct WinLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 系统 OCR 是否可用（有引擎 = 装了对应语言包）。只探一次并缓存：
/// 逐格重复建引擎是纯浪费（93 格 × WinRT 初始化）。
pub fn available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| engine().is_ok())
}

fn engine() -> Result<OcrEngine, String> {
    // WinRT 要求线程先初始化；MTA 可重复调用（已初始化时返回 S_FALSE，忽略即可）。
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    // 先试简中（水印绝大多数是中文 + 域名），再退回用户配置语言。
    for tag in ["zh-Hans", "zh-CN"] {
        if let Ok(lang) = Language::CreateLanguage(&HSTRING::from(tag)) {
            if let Ok(e) = OcrEngine::TryCreateFromLanguage(&lang) {
                return Ok(e)
            }
        }
    }
    OcrEngine::TryCreateFromUserProfileLanguages().map_err(|e| format!("no ocr engine: {e}"))
}

/// 对整张 RGB 图做一次系统 OCR，返回**行级**结果。
///
/// 为什么按行而不是按词：系统 OCR 对中文是**逐字成词**（`野` / `剧` 各是一个 word），
/// 按词过滤会把中文水印整条丢掉；按行才能拿到连续文本。行 bbox 由该行各词的
/// 包围盒求并集得到，坐标是图像像素坐标。
pub fn ocr_rgb(img: &image::RgbImage) -> Result<Vec<WinLine>, String> {
    let engine = engine()?;
    // 走 PNG 内存流：避免自己拼 BGRA buffer（WinRT 的 IBuffer 需要 COM 内存访问接口）。
    let mut png = Vec::new();
    {
        use image::ImageEncoder;
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(
                img.as_raw(),
                img.width(),
                img.height(),
                image::ExtendedColorType::Rgb8,
            )
            .map_err(|e| format!("encode png failed: {e}"))?;
    }
    let stream = InMemoryRandomAccessStream::new().map_err(|e| format!("stream: {e}"))?;
    let writer =
        DataWriter::CreateDataWriter(&stream).map_err(|e| format!("datawriter: {e}"))?;
    writer
        .WriteBytes(&png)
        .map_err(|e| format!("write bytes: {e}"))?;
    let op = writer.StoreAsync().map_err(|e| format!("store: {e}"))?;
    pollster::block_on(op.into_future()).map_err(|e| format!("store await: {e}"))?;
    let op = writer.FlushAsync().map_err(|e| format!("flush: {e}"))?;
    pollster::block_on(op.into_future()).map_err(|e| format!("flush await: {e}"))?;
    let _ = writer.DetachStream();
    stream.Seek(0).map_err(|e| format!("seek: {e}"))?;
    let op = BitmapDecoder::CreateAsync(&stream).map_err(|e| format!("decoder: {e}"))?;
    let decoder: BitmapDecoder =
        pollster::block_on(op.into_future()).map_err(|e| format!("decoder await: {e}"))?;
    let op = decoder
        .GetSoftwareBitmapAsync()
        .map_err(|e| format!("softwarebitmap: {e}"))?;
    let mut bitmap: SoftwareBitmap =
        pollster::block_on(op.into_future()).map_err(|e| format!("softwarebitmap await: {e}"))?;
    // 识别器只吃 Bgra8（非预乘）；解码器给的常见是 Bgra8/预乘，格式不符时显式转换。
    if bitmap.BitmapPixelFormat().ok() != Some(BitmapPixelFormat::Bgra8) {
        bitmap = SoftwareBitmap::Convert(&bitmap, BitmapPixelFormat::Bgra8)
            .map_err(|e| format!("convert bitmap: {e}"))?;
    }
    let op = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("recognize: {e}"))?;
    let result = pollster::block_on(op.into_future()).map_err(|e| format!("recognize await: {e}"))?;
    let lines = result.Lines().map_err(|e| format!("lines: {e}"))?;
    let n_lines = lines.Size().map_err(|e| format!("lines size: {e}"))?;
    let mut out = Vec::new();
    for i in 0..n_lines {
        let Ok(line) = lines.GetAt(i) else { continue };
        let Ok(text) = line.Text() else { continue };
        let text = text.to_string_lossy();
        if text.trim().is_empty() {
            continue
        }
        let Ok(words) = line.Words() else { continue };
        let Ok(n_words) = words.Size() else { continue };
        let mut box_: Option<(f32, f32, f32, f32)> = None;
        for j in 0..n_words {
            let Ok(word) = words.GetAt(j) else { continue };
            let Ok(r) = word.BoundingRect() else { continue };
            box_ = Some(match box_ {
                None => (r.X, r.Y, r.X + r.Width, r.Y + r.Height),
                Some((x0, y0, x1, y1)) => (
                    x0.min(r.X),
                    y0.min(r.Y),
                    x1.max(r.X + r.Width),
                    y1.max(r.Y + r.Height),
                ),
            });
        }
        // 空行（无词）时退化成零尺寸，交由调用方按文本判定，绝不臆造坐标。
        let (x0, y0, x1, y1) = box_.unwrap_or((0.0, 0.0, 0.0, 0.0));
        out.push(WinLine {
            text: text.trim().to_string(),
            x: x0,
            y: y0,
            w: (x1 - x0).max(0.0),
            h: (y1 - y0).max(0.0),
        });
    }
    Ok(out)
}
