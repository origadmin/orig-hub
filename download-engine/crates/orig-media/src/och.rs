//! `.ohc` 合集容器（OrigHub Collection）—— 多短视频打包为单文件，前端按段 byte-range 当单视频播。
//!
//! 设计真源：BUG-851（剧集合集专有格式）+ 用户 2026-11-08 裁定（不压缩、切片零转码、模式 B 流畅度轴）。
//!
//! 二进制布局：**header(16B) → index → data 拼接段**，全字节对齐、无外部依赖：
//! ```text
//! [magic "OHC1" 4B][version u8][flags u8][segment_count u16 LE][index_offset u32 LE = 16]
//! [index block @ index_offset]:
//!   每 entry = offset u64 LE | length u64 LE | duration_ms u32 LE |
//!             video_codec u8 | audio_codec u8 | width u16 LE | height u16 LE |
//!             title_len u16 LE | title UTF-8
//! [data block @ 16 + index_size]: 各段 GOP 对齐、自含 moov 的 mp4 顺序拼接
//! ```
//! 前端：Range 读 header(16B) → 再 Range 读 index(数 KiB) → 播放列表按段序推进 `<video src={range}>`；
//! 沿用 time-domain 跳过区间，**禁 MSE/HLS 重栈**（BUG-850 基线 E）。

use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};

/// 容器魔数（ASCII，首字节即校验）。
pub const OHC_MAGIC: &[u8; 4] = b"OHC1";
/// 当前格式版本。
pub const OHC_VERSION: u8 = 1;
/// header 固定 16 字节；index 紧跟其后，故 `index_offset` 恒为 16。
pub const OHC_HEADER_SIZE: u32 = 16;
/// flags bit0：每段各自带 faststart（moov 前置）。
pub const FLAG_SEGMENT_FASTSTART: u8 = 1;

/// 单段索引条目（段序 = 播放序）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OhcSegmentEntry {
    /// 段在 `.ohc` 文件内的绝对字节偏移。
    pub offset: u64,
    /// 段字节长度。
    pub length: u64,
    /// 段时长（毫秒）。
    pub duration_ms: u32,
    /// 视频编码：0=h264, 1=h265/hevc, 2=av1, 3=vp9, 255=unknown。
    pub video_codec: u8,
    /// 音频编码：0=aac, 1=opus, 255=none/unknown。
    pub audio_codec: u8,
    /// 宽（像素）。
    pub width: u16,
    /// 高（像素）。
    pub height: u16,
    /// 段标题（如集名）。
    pub title: String,
}

/// 整个 `.ohc` 的索引（读 header 后解析 index block 得到）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OhcIndex {
    pub version: u8,
    pub flags: u8,
    pub segments: Vec<OhcSegmentEntry>,
}

fn video_codec_to_u8(name: &str) -> u8 {
    match name {
        "h264" | "avc" => 0,
        "hevc" | "h265" => 1,
        "av1" => 2,
        "vp9" => 3,
        _ => 255,
    }
}

fn u8_to_video_codec(c: u8) -> &'static str {
    match c {
        0 => "h264",
        1 => "h265",
        2 => "av1",
        3 => "vp9",
        _ => "unknown",
    }
}

fn audio_codec_to_u8(name: &str) -> u8 {
    match name {
        "aac" => 0,
        "opus" => 1,
        _ => 255,
    }
}

fn u8_to_audio_codec(c: u8) -> &'static str {
    match c {
        0 => "aac",
        1 => "opus",
        _ => "none",
    }
}

/// 视频编码名 → 索引字节值（供端点/UI 反查）。
pub fn video_codec_name(codec: u8) -> &'static str {
    u8_to_video_codec(codec)
}
/// 音频编码名 → 索引字节值（供端点/UI 反查）。
pub fn audio_codec_name(codec: u8) -> &'static str {
    u8_to_audio_codec(codec)
}

/// 校验文件魔数是否为合法 `.ohc`。
pub fn validate_ohc_magic(path: &Path) -> bool {
    match std::fs::File::open(path).and_then(|mut f| {
        let mut b = [0u8; 4];
        f.read_exact(&mut b).map(|_| b)
    }) {
        Ok(b) => &b == OHC_MAGIC,
        Err(_) => false,
    }
}

/// 读 header（前 16 字节），校验魔数，返回 (version, flags, segment_count, index_offset)。
pub fn read_ohc_header(path: &Path) -> Result<(u8, u8, u16, u32), String> {
    let mut f = std::fs::File::open(path).map_err(|e| format!("open {path:?}: {e}"))?;
    let mut h = [0u8; 16];
    f.read_exact(&mut h).map_err(|e| format!("read header: {e}"))?;
    if &h[0..4] != OHC_MAGIC {
        return Err("not an .ohc file (bad magic)".to_string());
    }
    let version = h[4];
    let flags = h[5];
    let count = u16::from_le_bytes([h[6], h[7]]);
    let index_offset = u32::from_le_bytes([h[8], h[9], h[10], h[11]]);
    Ok((version, flags, count, index_offset))
}

/// 打包：把若干「段文件 + 段元数据」拼接为单文件 `.ohc`（header + index + data）。
///
/// `segments` 顺序即播放序，每段文件内容按序写入 data block；`offset/length` 由此函数计算并回写。
/// 纯 I/O，不调用 ffmpeg；ffmpeg 切片由 [`build_collection`] 在外层完成。
pub fn pack_ohc(out: &Path, segments: &mut [OhcSegmentEntry], files: &[PathBuf]) -> Result<(), String> {
    if segments.len() != files.len() {
        return Err(format!(
            "segments({}) / files({}) length mismatch",
            segments.len(),
            files.len()
        ));
    }
    // 1. 计算每段字节长度与 data 区起点。
    let mut sizes = Vec::with_capacity(files.len());
    for fpath in files {
        let len = std::fs::metadata(fpath)
            .map_err(|e| format!("stat {fpath:?}: {e}"))?
            .len();
        sizes.push(len);
    }
    let mut index_size: u32 = 0;
    for i in 0..segments.len() {
        let title_bytes = segments[i].title.as_bytes();
        index_size += 26 + 2 + title_bytes.len() as u32;
    }
    let data_start = OHC_HEADER_SIZE as u64 + index_size as u64;
    let mut cur = data_start;
    for i in 0..segments.len() {
        segments[i].offset = cur;
        segments[i].length = sizes[i];
        cur += sizes[i];
    }

    // 2. header。
    let mut header = [0u8; 16];
    header[0..4].copy_from_slice(OHC_MAGIC);
    header[4] = OHC_VERSION;
    header[5] = FLAG_SEGMENT_FASTSTART; // 初版固定：每段带 faststart
    header[6..8].copy_from_slice(&(segments.len() as u16).to_le_bytes());
    header[8..12].copy_from_slice(&OHC_HEADER_SIZE.to_le_bytes());

    // 3. index block（小，整块入内存）。
    let mut index_buf = Vec::with_capacity(index_size as usize);
    for seg in segments.iter() {
        index_buf.extend_from_slice(&seg.offset.to_le_bytes());
        index_buf.extend_from_slice(&seg.length.to_le_bytes());
        index_buf.extend_from_slice(&seg.duration_ms.to_le_bytes());
        index_buf.push(seg.video_codec);
        index_buf.push(seg.audio_codec);
        index_buf.extend_from_slice(&seg.width.to_le_bytes());
        index_buf.extend_from_slice(&seg.height.to_le_bytes());
        let tb = seg.title.as_bytes();
        index_buf.extend_from_slice(&(tb.len() as u16).to_le_bytes());
        index_buf.extend_from_slice(tb);
    }

    // 4. 写入 header + index，再流式追加每段（避免大文件整块入内存）。
    let mut out_f = std::fs::File::create(out).map_err(|e| format!("create {out:?}: {e}"))?;
    out_f
        .write_all(&header)
        .and_then(|_| out_f.write_all(&index_buf))
        .map_err(|e| format!("write header/index: {e}"))?;
    for fpath in files {
        let mut seg_f = std::fs::File::open(fpath).map_err(|e| format!("open {fpath:?}: {e}"))?;
        std::io::copy(&mut seg_f, &mut out_f).map_err(|e| format!("copy {fpath:?}: {e}"))?;
    }
    out_f.flush().map_err(|e| format!("flush: {e}"))?;
    Ok(())
}

/// 读 index block（仅读 index 区，不加载 data）。返回 [`OhcIndex`]。
pub fn read_ohc_index(path: &Path) -> Result<OhcIndex, String> {
    let (version, flags, count, index_offset) = read_ohc_header(path)?;
    let mut f = std::fs::File::open(path).map_err(|e| format!("open {path:?}: {e}"))?;
    f.seek(std::io::SeekFrom::Start(index_offset as u64))
        .map_err(|e| format!("seek index: {e}"))?;
    let mut segments = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let mut fixed = [0u8; 26];
        f.read_exact(&mut fixed)
            .map_err(|e| format!("read segment entry: {e}"))?;
        let offset = u64::from_le_bytes(fixed[0..8].try_into().unwrap());
        let length = u64::from_le_bytes(fixed[8..16].try_into().unwrap());
        let duration_ms = u32::from_le_bytes(fixed[16..20].try_into().unwrap());
        let video_codec = fixed[20];
        let audio_codec = fixed[21];
        let width = u16::from_le_bytes([fixed[22], fixed[23]]);
        let height = u16::from_le_bytes([fixed[24], fixed[25]]);
        let mut tl = [0u8; 2];
        f.read_exact(&mut tl)
            .map_err(|e| format!("read title_len: {e}"))?;
        let title_len = u16::from_le_bytes(tl) as usize;
        let mut tb = vec![0u8; title_len];
        f.read_exact(&mut tb)
            .map_err(|e| format!("read title: {e}"))?;
        let title = String::from_utf8(tb).map_err(|e| format!("title utf8: {e}"))?;
        segments.push(OhcSegmentEntry {
            offset,
            length,
            duration_ms,
            video_codec,
            audio_codec,
            width,
            height,
            title,
        });
    }
    Ok(OhcIndex {
        version,
        flags,
        segments,
    })
}

// ───────────────────────── ffmpeg 编排（模式 B 切片 + 可选模式 A 压缩） ─────────────────────────

use crate::transcode::{SliceParams, TranscodeParams, build_args, build_slice_args};
use tokio::process::Command;

/// 单个合集输入项。
#[derive(Clone, Debug)]
pub struct CollectionItem {
    pub source_path: PathBuf,
    pub title: String,
}

/// 合集打包输入。
#[derive(Clone, Debug)]
pub struct CollectionInput {
    pub items: Vec<CollectionItem>,
    pub slice: SliceParams,
    pub compress: Option<TranscodeParams>,
    /// 产物 `.ohc` 绝对路径。
    pub output_path: PathBuf,
    /// 中间产物（切片临时段）落盘目录；调用方负责清理。
    pub work_dir: PathBuf,
}

/// 运行一次 ffmpeg，等待结束，非 0 退出即失败（stderr 作为真原因）。
async fn run_ffmpeg(ffmpeg: &Path, args: &[String]) -> Result<(), String> {
    let out = Command::new(ffmpeg)
        .args(args)
        .output()
        .await
        .map_err(|e| format!("spawn ffmpeg: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ffmpeg exit {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

/// 用 ffprobe 探一段文件的编码/尺寸/时长，产出 [`OhcSegmentEntry`] 元数据。
async fn probe_segment(path: &Path, ffprobe: &Path) -> Result<OhcSegmentEntry, String> {
    let out = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            &path.to_string_lossy(),
        ])
        .output()
        .await
        .map_err(|e| format!("spawn ffprobe: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ffprobe exit {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let v: serde_json::Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("ffprobe json: {e}"))?;
    let duration_ms = v["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .map(|d| (d * 1000.0).round() as u32)
        .unwrap_or(0);
    let mut video_codec = 255u8;
    let mut audio_codec = 255u8;
    let mut width = 0u16;
    let mut height = 0u16;
    if let Some(streams) = v["streams"].as_array() {
        for s in streams {
            let ctype = s["codec_type"].as_str().unwrap_or("");
            let cname = s["codec_name"].as_str().unwrap_or("");
            match ctype {
                "video" => {
                    video_codec = video_codec_to_u8(cname);
                    width = s["width"].as_u64().unwrap_or(0) as u16;
                    height = s["height"].as_u64().unwrap_or(0) as u16;
                }
                "audio" => audio_codec = audio_codec_to_u8(cname),
                _ => {}
            }
        }
    }
    Ok(OhcSegmentEntry {
        offset: 0, // 由 pack_ohc 计算
        length: 0,
        duration_ms,
        video_codec,
        audio_codec,
        width,
        height,
        title: String::new(), // 由调用方填集名
    })
}

/// 对单个源：可选先压缩（模式 A），再切片（模式 B `-c copy -f segment`），返回各段文件 + 元数据。
pub(crate) async fn slice_source_to_segments(
    src: &Path,
    title: &str,
    slice: &SliceParams,
    compress: &Option<TranscodeParams>,
    ffmpeg: &Path,
    ffprobe: &Path,
    work_dir: &Path,
    item_idx: usize,
) -> Result<Vec<(PathBuf, OhcSegmentEntry)>, String> {
    // 模式 A：先压缩为中间文件，再切片。
    let slice_src = if let Some(params) = compress {
        let compressed = work_dir.join(format!("cmp_{item_idx}.mp4"));
        let args = build_args(src, &compressed, params, &[]);
        run_ffmpeg(ffmpeg, &args).await?;
        compressed
    } else {
        src.to_path_buf()
    };

    // 模式 B：零转码切分为自包含段。
    let seg_dir = work_dir.join(format!("seg_{item_idx}"));
    std::fs::create_dir_all(&seg_dir).map_err(|e| format!("mk seg dir: {e}"))?;
    let pattern = seg_dir.join(format!("out_%03d.{}", slice.format));
    let pattern_str = pattern.to_string_lossy().into_owned();
    let args = build_slice_args(&slice_src, &pattern_str, slice);
    run_ffmpeg(ffmpeg, &args).await?;

    // 收集切片产物（out_000.mp4 ... 顺序）。
    let mut segs: Vec<PathBuf> = std::fs::read_dir(&seg_dir)
        .map_err(|e| format!("read seg dir: {e}"))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("out_") && n.ends_with(&format!(".{}", slice.format)))
                .unwrap_or(false)
        })
        .collect();
    segs.sort();
    if segs.is_empty() {
        return Err(format!("slice produced no segments for {src:?}"));
    }

    let mut out = Vec::with_capacity(segs.len());
    for (i, seg) in segs.iter().enumerate() {
        let mut meta = probe_segment(seg, ffprobe).await?;
        meta.title = if segs.len() > 1 {
            format!("{} · 段{}", title, i + 1)
        } else {
            title.to_string()
        };
        out.push((seg.clone(), meta));
    }
    Ok(out)
}

/// 端到端打包：对 `items` 逐个切片（可选先压缩），把所有段拼接为单文件 `.ohc`。
///
/// 调用方需先解析 `ffmpeg`/`ffprobe` 可执行路径（本函数不依赖 AppState，便于单测/复用）。
/// `work_dir` 用于放中间段，调用方负责其生命周期清理。
pub async fn build_collection(
    input: &CollectionInput,
    ffmpeg: &Path,
    ffprobe: &Path,
) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&input.work_dir).map_err(|e| format!("mk work dir: {e}"))?;
    let mut all: Vec<(PathBuf, OhcSegmentEntry)> = Vec::new();
    for (i, item) in input.items.iter().enumerate() {
        let segs = slice_source_to_segments(
            &item.source_path,
            &item.title,
            &input.slice,
            &input.compress,
            ffmpeg,
            ffprobe,
            &input.work_dir,
            i,
        )
        .await?;
        all.extend(segs);
    }
    if all.is_empty() {
        return Err("no segments produced".to_string());
    }
    let mut entries: Vec<OhcSegmentEntry> = all.iter().map(|(_, m)| m.clone()).collect();
    let files: Vec<PathBuf> = all.iter().map(|(p, _)| p.clone()).collect();
    pack_ohc(&input.output_path, &mut entries, &files)?;
    Ok(input.output_path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join("orig_och_test").join(name);
        let _ = std::fs::create_dir_all(&d);
        d
    }

    fn write_file(path: &Path, bytes: &[u8]) {
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn magic_and_header_roundtrip() {
        let dir = tmp("header");
        let seg = dir.join("s0.bin");
        write_file(&seg, b"AAAA");
        let ohc = dir.join("out.ohc");
        let mut entries = vec![OhcSegmentEntry {
            offset: 0,
            length: 0,
            duration_ms: 1234,
            video_codec: 0,
            audio_codec: 0,
            width: 1920,
            height: 1080,
            title: "E1".into(),
        }];
        let files = vec![seg];
        pack_ohc(&ohc, &mut entries, &files).unwrap();
        assert!(validate_ohc_magic(&ohc));
        let (v, flags, count, idx_off) = read_ohc_header(&ohc).unwrap();
        assert_eq!(v, OHC_VERSION);
        assert_eq!(flags & FLAG_SEGMENT_FASTSTART, FLAG_SEGMENT_FASTSTART);
        assert_eq!(count, 1);
        assert_eq!(idx_off, OHC_HEADER_SIZE);
    }

    #[test]
    fn index_roundtrip_preserves_fields_and_offsets() {
        let dir = tmp("index");
        // 3 段，不同字节内容/长度，标题含中文。
        let data = [
            vec![0x11u8; 100],
            vec![0x22u8; 7],
            vec![0x33u8; 4096],
        ];
        let mut files = Vec::new();
        let mut want = Vec::new();
        for (i, d) in data.iter().enumerate() {
            let p = dir.join(format!("s{i}.bin"));
            write_file(&p, d);
            files.push(p);
            want.push(OhcSegmentEntry {
                offset: 0,
                length: 0,
                duration_ms: (i as u32 + 1) * 1000,
                video_codec: (i % 4) as u8,
                audio_codec: if i == 1 { 255 } else { 0 },
                width: (640 + i * 10) as u16,
                height: (360 + i * 5) as u16,
                title: format!("第{i}集"),
            });
        }
        let ohc = dir.join("out.ohc");
        pack_ohc(&ohc, &mut want, &files).unwrap();

        let idx = read_ohc_index(&ohc).unwrap();
        assert_eq!(idx.version, OHC_VERSION);
        assert_eq!(idx.segments.len(), 3);

        // 偏移须连续、紧接 index 区、且 data 区内容 == 原始段拼接。
        let full = std::fs::read(&ohc).unwrap();
        let data_len: usize = data.iter().map(|d| d.len()).sum();
        // index 区大小 = 总长 - header - data；data 区起点 = 16 + index_size。
        let index_size = full.len() - data_len - (OHC_HEADER_SIZE as usize);
        let mut expected_cursor = OHC_HEADER_SIZE as usize + index_size;
        for (i, seg) in idx.segments.iter().enumerate() {
            assert_eq!(seg.offset, expected_cursor as u64, "seg {i} offset");
            assert_eq!(seg.length, data[i].len() as u64, "seg {i} length");
            assert_eq!(seg.duration_ms, ((i as u32) + 1) * 1000);
            assert_eq!(seg.video_codec, (i % 4) as u8);
            assert_eq!(seg.audio_codec, if i == 1 { 255 } else { 0 });
            assert_eq!(seg.width, (640 + i * 10) as u16);
            assert_eq!(seg.height, (360 + i * 5) as u16);
            assert_eq!(seg.title, format!("第{i}集"));
            // data 区内容核对
            let slice = &full[seg.offset as usize..(seg.offset + seg.length) as usize];
            assert_eq!(slice, &data[i][..], "seg {i} bytes");
            expected_cursor += data[i].len();
        }
        assert_eq!(expected_cursor, full.len(), "consumed all bytes");
    }

    #[test]
    fn non_ohc_rejected() {
        let dir = tmp("bad");
        let f = dir.join("x.mp4");
        write_file(&f, b"not an ohc");
        assert!(!validate_ohc_magic(&f));
        assert!(read_ohc_header(&f).is_err());
    }

    #[test]
    fn codec_mapping_roundtrip() {
        assert_eq!(video_codec_to_u8("h264"), 0);
        assert_eq!(video_codec_to_u8("hevc"), 1);
        assert_eq!(video_codec_to_u8("av1"), 2);
        assert_eq!(video_codec_to_u8("vp9"), 3);
        assert_eq!(video_codec_to_u8("unknown"), 255);
        assert_eq!(u8_to_video_codec(0), "h264");
        assert_eq!(audio_codec_to_u8("aac"), 0);
        assert_eq!(audio_codec_to_u8("opus"), 1);
        assert_eq!(u8_to_audio_codec(255), "none");
    }

    // 真实 ffmpeg 端到端：生成两段不同分辨率/时长的源 → build_collection 切片+打包 →
    // 校验零转码（码流保持 h264）、索引可回读、各段可独立解码、开销 <1%。
    // 仅当环境变量 ORIG_FFMPEG 指向可用 ffmpeg 时运行，否则跳过（CI 无 ffmpeg 时不影响门禁）。
    #[tokio::test]
    async fn build_collection_real_ffmpeg() {
        let ffmpeg = match std::env::var("ORIG_FFMPEG") {
            Ok(p) if !p.is_empty() => PathBuf::from(p),
            _ => {
                eprintln!("ORIG_FFMPEG unset; skipping real ffmpeg e2e");
                return;
            }
        };
        let ffprobe = ffmpeg
            .parent()
            .unwrap()
            .join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" });
        assert!(ffprobe.exists(), "ffprobe missing next to ffmpeg");

        let dir = std::env::temp_dir().join("orig_och_real");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        async fn gen_clip(ffmpeg: &Path, path: &Path, dur: f64, size: &str) {
            let out = Command::new(ffmpeg)
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("testsrc=size={size}:rate=30:duration={dur}"),
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=frequency=440:duration={dur}"),
                    "-c:v",
                    "libx264",
                    "-crf",
                    "23",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    &path.to_string_lossy(),
                ])
                .output()
                .await
                .unwrap();
            assert!(
                out.status.success(),
                "gen clip failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }

        let c1 = dir.join("c1.mp4");
        let c2 = dir.join("c2.mp4");
        gen_clip(&ffmpeg, &c1, 12.0, "1280x720").await;
        gen_clip(&ffmpeg, &c2, 20.0, "1920x1080").await;

        let input = CollectionInput {
            items: vec![
                CollectionItem {
                    source_path: c1.clone(),
                    title: "第1集".into(),
                },
                CollectionItem {
                    source_path: c2.clone(),
                    title: "第2集".into(),
                },
            ],
            slice: SliceParams::default(), // 段长≤10s
            compress: None,               // 模式 B 零转码
            output_path: dir.join("collection.ohc"),
            work_dir: dir.join("work"),
        };
        let res = build_collection(&input, &ffmpeg, &ffprobe).await;
        assert!(res.is_ok(), "build_collection: {:?}", res.err());

        let out = &input.output_path;
        assert!(validate_ohc_magic(out));
        let idx = read_ohc_index(out).unwrap();
        // c1(12s)→2 段, c2(20s)→2 段 ⇒ 共 4 段（切片后的段数，非 item 数）。
        assert!(idx.segments.len() >= 2, "segments = {}", idx.segments.len());
        for (i, s) in idx.segments.iter().enumerate() {
            assert_eq!(s.video_codec, 0, "seg {i} must stay h264 (zero-transcode)");
            assert!(s.length > 0 && s.duration_ms > 0);
        }

        // 抽取每段到临时文件，ffprobe 验证可独立解码且码流未变（零转码铁律）。
        let full = std::fs::read(out).unwrap();
        for (i, s) in idx.segments.iter().enumerate() {
            let seg_bytes = &full[s.offset as usize..(s.offset + s.length) as usize];
            let seg_path = dir.join(format!("extract_{i}.mp4"));
            std::fs::write(&seg_path, seg_bytes).unwrap();
            let pr = Command::new(&ffprobe)
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_name",
                    "-of",
                    "json",
                    &seg_path.to_string_lossy(),
                ])
                .output()
                .await
                .unwrap();
            let v: serde_json::Value = serde_json::from_slice(&pr.stdout).unwrap();
            let codecs: Vec<String> = v["streams"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x["codec_name"].as_str().unwrap().to_string())
                .collect();
            assert!(
                codecs.iter().any(|c| c == "h264"),
                "seg {i} codecs {codecs:?} not zero-transcode"
            );
        }

        // 开销 = header+index 大小，远小于 1%。
        let ohc_size = std::fs::metadata(out).unwrap().len();
        let data_sum: u64 = idx.segments.iter().map(|s| s.length).sum();
        let overhead = (ohc_size - data_sum) as f64 / data_sum as f64 * 100.0;
        assert!(overhead < 1.0, "overhead {overhead:.3}% >= 1%");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
